/**
 * Lo visto EN VIVO en la Agenda de la IA (modelo real, `AGENTE_EXTRACCION=modelo`, flags de la tabla `turnos`),
 * reproducido de punta a punta con el montaje de producción, el doble del calendario y un modelo FALSO para el extractor
 * (nunca el real). En los dos modos de extracción cuando aplica. Todo sintético: ningún dato de un cliente real.
 *  A. Pasaba a una asesora aunque cada mensaje traía un dato nuevo (el tope contaba peticiones, no turnos sin avance), y
 *     «me llamo maria jose» (sin apellido) no se reconocía.
 *  B. Faltaba solo el TIPO de documento y la IA pedía «tipo y número»; «cédula» como respuesta no se entendía.
 *  C. «la de las 9» con dos ofrecidas a las 9:00: otra lista sin explicar y, con los datos en el turno siguiente, a una asesora.
 *  D. La guarda de la menor dejaba el cupo apartado en la Agenda de la IA.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PuertoModelo } from '../src/llm/cliente';
import type { DatosAgendaExtraidos } from '../src/llm/extractor-agenda';
import { MemoriaHistorial } from '../src/llm/historial';
import { FLAG_SIN_ELECCION, FLAG_SIN_RESERVA, PREFIJO_LIBERADA, textoFaltanDatos } from '../src/motor/agenda-ia';
import { normalizar } from '../src/motor/salida';
import { tipoDocumentoSuelto, validarDatosAgenda } from '../src/motor/validar-datos';
import { sinLosDatosDelResumen } from '../src/turnos/casos-turno';
import { redisEnMemoria } from './apoyo';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido, type FranjaDoble, type SalidaPaso } from './apoyo-agenda';
import { INICIO_MS } from './e-buf-escenario';

const AHORA = new Date(INICIO_MS);
const conAgenda = (franjas: FranjaDoble[] = franjasDeLaSemana('2026-10-26', 30)) =>
  dobleAgendaIa({ franjas, ahora: () => AHORA, diasCerrados: { '2026-11-02': 'festivo', '2026-11-16': 'festivo' } });
const pasos = (...textos: string[]) => textos.map((texto) => ({ texto }));
const QUIERE = 'quiero agendar una asesoría de plan premium';
/** La primera de la oferta del lunes 26 a las 10:00 (hoy a las 12). */
const PRIMERA = '2026-10-26T12:00:00-05:00';
const vacio: DatosAgendaExtraidos = {
  nombres: null,
  apellidos: null,
  tipoDocumento: null,
  numeroDocumento: null,
  edad: null,
  fechaNacimiento: null,
  datosDe: 'incierto',
  eleccion: null,
  servicio: null,
  correccion: false,
  ambiguo: false,
};

/** Un modelo FALSO para el extractor: responde según el último mensaje del cliente. */
function extractorDe(respuestas: Record<string, Partial<DatosAgendaExtraidos> | Error>) {
  const vistos: string[] = [];
  const modelo: PuertoModelo = {
    async completar(mensajes) {
      const ultimo = String(mensajes[1]?.content ?? '').split('\n').at(-1)?.replace(/^- /, '') ?? '';
      vistos.push(ultimo);
      const r = respuestas[ultimo];
      if (r instanceof Error) throw r;
      return { mensaje: { role: 'assistant', content: JSON.stringify({ ...vacio, ...(r ?? {}) }) }, tokensEntrada: 400, tokensSalida: 60 };
    },
  };
  return { modelo, vistos };
}
const conExtractor = (modelo: PuertoModelo, redis = redisEnMemoria()) => (m: { casos: object }) => {
  Object.assign(m.casos, { modoExtraccion: 'modelo', modelo, historial: new MemoriaHistorial(redis, { warn: () => undefined }) });
};
const pideConfirmar = (s: SalidaPaso) => s.flags.some((f) => f.startsWith('agenda_ia:pide_confirmar='));
const ofrecidasDe = (s: SalidaPaso) => s.flags.filter((f) => f.startsWith('agenda_ia:ofrecida=')).map((f) => f.slice('agenda_ia:ofrecida='.length));
const traza = (salidas: readonly SalidaPaso[]) => salidas.map((s, i) => `${i} [${s.motivo}] ${leido(s)} · ${s.flags.join(' ')}`).join('\n');

/*
 * ─── A. Mientras cada mensaje aporte un dato nuevo y válido, no se traspasa ─────────────────────────────────────────
 */
describe('En vivo A · el tope de los datos cuenta solo los turnos sin avance', () => {

  it('sin avance sigue habiendo tope: «ok» dos veces tras apartar pasa a una asesora (como antes)', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la primera', 'ok', 'ok'), { crmExtra: doble.crm });
    try {
      assert.equal(salidas[3]!.motivo, 'agenda_ia_sin_datos', traza(salidas));
    } finally {
      await m.cerrar();
    }
  });
});

/*
 * ─── B. Solo falta el tipo: se pide solo el tipo y «cédula» lo completa ────────────────────────────────────────────
 */
describe('En vivo B · el tipo de documento como respuesta corta', () => {
  it('tipoDocumentoSuelto (pura): «cédula», «cc», «ciudadanía», «ti», «extranjería», «pasaporte», «ppt»; una frase no', () => {
    const casos: [string, string | null][] = [
      ['cédula', 'CC'],
      ['Cédula de ciudadanía', 'CC'],
      ['cc', 'CC'],
      ['C.C.', 'CC'],
      ['ciudadanía', 'CC'],
      ['es cédula', 'CC'],
      ['sí, cédula', 'CC'],
      ['ti', 'TI'],
      ['tarjeta de identidad', 'TI'],
      ['extranjería', 'CE'],
      ['cédula de extranjería', 'CE'],
      ['pasaporte', 'PA'],
      ['ppt', 'PPT'],
      ['registro civil', 'RC'],
      ['si', null],
      ['¿qué es eso?', null],
      ['no tengo cédula a la mano', null],
      ['la cédula se la doy allá', null],
    ];
    for (const [texto, tipo] of casos) assert.equal(tipoDocumentoSuelto(normalizar(texto)), tipo, texto);
  });

  it('validar: un tipo sin número se conserva (para unirlo al número ya dado), pero no cuenta como documento', () => {
    const r = validarDatosAgenda({ ...vacio, tipoDocumento: 'CC' }, '2026-10-26');
    assert.equal(r.tipoDocumento, 'CC');
    assert.ok(!r.partes.includes('documento'));
  });

  it('el texto cuando solo falta el tipo pregunta solo el tipo', () => {
    assert.match(textoFaltanDatos(['documento'], { documento: 'tipo' }), /^¡Gracias! Solo me falta tu tipo de documento: ¿es cédula de ciudadanía, cédula de extranjería, pasaporte o PPT\?$/);
  });

  for (const [caso, lectura] of [
    ['el modelo lee el tipo', { tipoDocumento: 'CC' as const, datosDe: 'ella' as const }],
    ['el modelo no lee el tipo', {}],
    ['el extractor no responde', new Error('plazo vencido')],
  ] as const) {
    it(`modo modelo (${caso}): «Carolina Pérez, documento 52323819, tengo 30» → solo el tipo → «cédula» → el resumen`, async () => {
      const doble = conAgenda();
      const datos = 'Carolina Pérez, documento 52323819, tengo 30';
      const ex = extractorDe({
        'la primera': { eleccion: PRIMERA },
        [datos]: { nombres: 'Carolina', apellidos: 'Pérez', numeroDocumento: '52323819', edad: 30, datosDe: 'ella' },
        cédula: lectura,
      });
      const { salidas, m } = await correr(pasos(QUIERE, 'la primera', datos, 'cédula'), { crmExtra: doble.crm, antes: conExtractor(ex.modelo) });
      try {
        const [, , pide, tipo] = salidas;
        assert.match(leido(pide!), /Solo me falta tu tipo de documento: ¿es cédula de ciudadanía/, traza(salidas));
        assert.doesNotMatch(leido(pide!), /número/);
        assert.notEqual(tipo!.motivo, 'agenda_ia_sin_datos', traza(salidas));
        assert.ok(pideConfirmar(tipo!), traza(salidas));
        assert.match(leido(tipo!), /a nombre de Carolina Pérez, CC 52323819, 30 años/);
      } finally {
        await m.cerrar();
      }
    });
  }

  it('modo reglas: «Carolina Pérez, documento 52323819, tengo 30» → el resumen (sin pedir otra vez el documento)', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la primera', 'Carolina Pérez, documento 52323819, tengo 30'), { crmExtra: doble.crm });
    try {
      assert.ok(pideConfirmar(salidas[2]!), traza(salidas));
    } finally {
      await m.cerrar();
    }
  });
});

/*
 * ─── C. Ambigüedad entre las ofrecidas: una pregunta corta sobre las MISMAS ─────────────────────────────────────────
 */
describe('En vivo C · «la de las 9» con dos ofrecidas a las 9:00', () => {
  const franja = (inicio: string): FranjaDoble => ({ inicio, fin: inicio.replace(/T(\d{2})/, (_m, h: string) => `T${String(Number(h) + 1).padStart(2, '0')}`), capacidad: 4, ocupacion: 0 });
  const MARTES_9 = '2026-10-27T09:00:00-05:00';
  const MIERCOLES_9 = '2026-10-28T09:00:00-05:00';
  const JUEVES_3 = '2026-10-29T15:00:00-05:00';
  const franjas = () => [franja(MARTES_9), franja(MIERCOLES_9), franja(JUEVES_3)];
  const DATOS = 'Andrea López Mora cc 43567890 27 años';

  for (const modo of ['modelo', 'reglas'] as const) {
    it(`modo ${modo}: la pregunta que desambigua; los datos sin elegir se guardan y se vuelve a preguntar; «la del miércoles» aparta`, async () => {
      const doble = conAgenda(franjas());
      const ex = extractorDe({
        'la de las 9': { ambiguo: true },
        [DATOS]: { nombres: 'Andrea', apellidos: 'López Mora', tipoDocumento: 'CC', numeroDocumento: '43567890', edad: 27, datosDe: 'ella' },
        'la del miércoles': { eleccion: MIERCOLES_9, datosDe: 'ella' },
      });
      const { salidas, m } = await correr(pasos(QUIERE, 'la de las 9', DATOS, 'la del miércoles'), {
        crmExtra: doble.crm,
        ...(modo === 'modelo' ? { antes: conExtractor(ex.modelo) } : {}),
      });
      try {
        const [oferta, ambigua, datos, eleccion] = salidas;
        assert.deepEqual(ofrecidasDe(oferta!), [MARTES_9, MIERCOLES_9, JUEVES_3]);
        assert.match(leido(ambigua!), /^¿La de mañana \(martes 27 de octubre\) a las 9:00 a\. m\. o la del miércoles 28 de octubre a las 9:00 a\. m\.\? 🌸$/, traza(salidas));
        assert.deepEqual(ofrecidasDe(ambigua!), [MARTES_9, MIERCOLES_9], 'las mismas ofrecidas, sin otras');
        assert.ok(!doble.llamadas.some((l) => l.ruta === 'apartar' && (l.cuerpo as { inicio: string }).inicio === JUEVES_3));
        // Los datos sin elegir: no pasa a una asesora en ese turno; se guardan y se vuelve a preguntar por el horario.
        assert.notEqual(datos!.motivo, 'agendar_incompleto', traza(salidas));
        assert.ok(!datos!.flags.includes(FLAG_SIN_ELECCION), traza(salidas));
        assert.ok(datos!.flags.some((f) => f.startsWith('agenda:perfil=') && f.includes('documento')), datos!.flags.join(' '));
        assert.match(leido(datos!), /9:00 a\. m\./, traza(salidas));
        assert.deepEqual(ofrecidasDe(datos!), [MARTES_9, MIERCOLES_9]);
        // Elige: se aparta la del miércoles.
        const apartar = doble.llamadas.find((l) => l.ruta === 'apartar');
        assert.equal((apartar?.cuerpo as { inicio: string } | undefined)?.inicio, MIERCOLES_9, traza(salidas));
        assert.notEqual(eleccion!.motivo, 'agendar_incompleto');
        if (modo === 'modelo') {
          assert.ok(pideConfirmar(eleccion!), traza(salidas));
          assert.match(leido(eleccion!), /a nombre de Andrea López Mora, CC 43567890, 27 años/);
        } else {
          assert.match(leido(eleccion!), /^Te separo|^Te confirmo/, traza(salidas));
          assert.doesNotMatch(leido(eleccion!), /documento/, 'el documento ya lo dio');
        }
      } finally {
        await m.cerrar();
      }
    });
  }
});
