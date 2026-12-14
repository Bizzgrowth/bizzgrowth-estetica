/**
 * R4c · Cinco fallos vistos EN VIVO en la Agenda de la IA (modelo real, `AGENTE_EXTRACCION=modelo`,
 * `AGENTE_VALIDADOR=sombra`), cada uno con una prueba de punta a punta que fallaba antes del arreglo, en los dos modos de
 * extracción cuando aplica. Montaje de producción, doble del calendario y modelos FALSOS (nunca el real). Datos inventados.
 *
 *  1. Tras el resumen, «¿cuánto dura la asesoría?»: la respuesta del modelo se cortaba en «p.» de «p. m.».
 * 2. «kiero una asesoria d labios» como primer mensaje no entraba a la Agenda de la IA (iba al camino).
 *  3. Datos sin elegir el horario: al tercer mensaje pasaba a una asesora con una nota falsa.
 *  4. «si» con tres horarios ofrecidos: pasaba a una asesora; ahora «¿Cuál de los tres…?».
 *  5. Panel del sandbox tras confirmar con el extractor por modelo: decía «extracción por reglas».
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { agendaDeTurnos, filasDeDatos, type FilaTurnoSandbox } from '../src/http/controlador-sandbox';
import type { MensajeModelo, PuertoModelo } from '../src/llm/cliente';
import type { DatosAgendaExtraidos } from '../src/llm/extractor-agenda';
import { MemoriaHistorial } from '../src/llm/historial';
import { pideCita, sinFaltasDeLaCita } from '../src/motor/senales';
import { conPeticionDeConfirmar, sinPedirElegir } from '../src/turnos/casos-turno';
import { redisEnMemoria } from './apoyo';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido, modeloRazonable, type SalidaPaso } from './apoyo-agenda';
import { INICIO_MS } from './e-buf-escenario';

const AHORA = new Date(INICIO_MS);
const conAgenda = (lleno: string[] = []) => {
  const franjas = franjasDeLaSemana('2026-10-26', 30).map((f) => (lleno.includes(f.inicio) ? { ...f, ocupacion: f.capacidad } : f));
  return dobleAgendaIa({ franjas, ahora: () => AHORA, diasCerrados: { '2026-11-02': 'festivo', '2026-11-16': 'festivo' } });
};
const pasos = (...textos: string[]) => textos.map((texto) => ({ texto }));
const QUIERE = 'quiero agendar una asesoría de plan premium';
/** La oferta del lunes 26 a las 10:00: hoy a las 12, mañana (martes 27) a las 8 y mañana a las 12. */
const TERCERA = '2026-10-27T12:00:00-05:00';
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
function extractorDe(respuestas: Record<string, Partial<DatosAgendaExtraidos>>): PuertoModelo {
  return {
    async completar(mensajes) {
      const ultimo = String(mensajes[1]?.content ?? '').split('\n').at(-1)?.replace(/^- /, '') ?? '';
      return { mensaje: { role: 'assistant', content: JSON.stringify({ ...vacio, ...(respuestas[ultimo] ?? {}) }) }, tokensEntrada: 400, tokensSalida: 60 };
    },
  };
}
const conExtractor = (modelo: PuertoModelo, redis = redisEnMemoria()) => (m: { casos: object }) => {
  Object.assign(m.casos, { modoExtraccion: 'modelo', modelo, historial: new MemoriaHistorial(redis, { warn: () => undefined }) });
};
const MODOS = ['reglas', 'modelo'] as const;
const pideConfirmar = (s: SalidaPaso) => s.flags.some((f) => f.startsWith('agenda_ia:pide_confirmar='));
const ofrecidas = (s: SalidaPaso) => s.flags.filter((f) => f.startsWith('agenda_ia:ofrecida='));
const traza = (salidas: readonly SalidaPaso[]) => salidas.map((s, i) => `${i} [${s.estado}/${s.motivo}] ${leido(s)} {${s.flags.join(' ')}}`).join('\n');
const ultimoDelCliente = (m: MensajeModelo[]) => String([...m].reverse().find((x) => x.role === 'user')?.content ?? '').toLowerCase();

describe('R4c-1 · tras el resumen, la respuesta del modelo no se corta en «p. m.»', () => {
  const RESPUESTA_DURA =
    'La asesoría dura unos 40 minutos e incluye las fotografías del antes y el después. ¿Te dejo confirmada la cita del martes 27 a las 12:00 p. m.?';
  const modelo = (m: MensajeModelo[]) => (/cuanto dura|cuánto dura/.test(ultimoDelCliente(m)) ? RESPUESTA_DURA : modeloRazonable(m));

  for (const modo of MODOS) {
    it(`[${modo}] «¿cuánto dura la asesoría?»: la respuesta entera, sin su pregunta, y la petición de confirmar; el «sí» confirma`, async () => {
      const doble = conAgenda();
      const ex = extractorDe({ 'la tercera': { eleccion: TERCERA }, 'Laura Gómez, CC 52323819, tengo 23': { nombres: 'Laura', apellidos: 'Gómez', tipoDocumento: 'CC', numeroDocumento: '52323819', edad: 23, datosDe: 'ella' } });
      const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', 'Laura Gómez, CC 52323819, tengo 23', '¿cuánto dura la asesoría?', 'sí'), {
        crmExtra: doble.crm,
        modelo,
        ...(modo === 'modelo' ? { antes: conExtractor(ex) } : {}),
      });
      try {
        const [, , resumen, dura, si] = salidas;
        assert.ok(pideConfirmar(resumen!), traza(salidas));
        const texto = leido(dura!);
        assert.match(texto, /e incluye las fotografías del antes y el después\.\n\n/, texto);
        assert.doesNotMatch(texto, /12:00 p\.\s*\n|p\.$|¿Te dejo confirmada/m, texto);
        assert.match(texto, /Responde sí para confirmar/, texto);
        assert.equal(si!.motivo, 'agenda_ia_confirmada', traza(salidas));
      } finally {
        await m.cerrar();
      }
    });
  }

  it('pura: el separador único (no parte en «a. m.»/«p. m.») y quita la pregunta entera, también con un emoji detrás', () => {
    const agenda = { servicio: null, dia: null, hora: null, nombre: false, enCurso: true, ofrecida: false, reservaIa: { id: 'r-1', inicio: TERCERA }, pideConfirmarIa: TERCERA };
    const decision = { respuesta: 'x', escalar: false, marca: false, motivo: null, flags: [] } as unknown as Parameters<typeof conPeticionDeConfirmar>[1];
    for (const r of [
      'Dura unos 40 minutos. ¿Te dejo confirmada la cita a las 8:00 a. m.? 🌸',
      'Dura unos 40 minutos. ¿Te la dejo a las 12:00 p. m.?',
      'Dura unos 40 minutos.\n\n¿Algo más en lo que te ayude? 🌸',
    ]) {
      const salida = conPeticionDeConfirmar(agenda as never, decision, { ...decision, respuesta: r });
      assert.match(salida.respuesta ?? '', /^Dura unos 40 minutos\.\n\n¿Te dejo agendada/, salida.respuesta ?? '');
    }
  });
});

describe('R4c-2 · el primer mensaje con faltas entra a la Agenda de la IA', () => {
  it('pura: «kiero», «qiero», «asesoria», «d», «sita», «ajendar» se reconocen como pedir la cita', () => {
    for (const t of [
      'kiero una asesoria d labios',
      'qiero una asesoria',
      'kisiera una asesoría d nariz',
      'quiero una sita',
      'me gustaria ajendar',
      'necesito agndar una asesoria',
      'kiero sacar sita para plan premium',
    ]) {
      assert.ok(pideCita(t), t);
    }
    // Lo que no es pedir una cita sigue sin serlo; «queremos» (bien escrito) no cambia.
    for (const t of ['kiero saber el precio', 'qiero informacion de labios', 'nos queremos informar']) assert.ok(!pideCita(t), t);
    assert.equal(sinFaltasDeLaCita('queremos una asesoría'), 'queremos una asesoría');
    assert.equal(sinFaltasDeLaCita('kiero una balorasion d nariz'), 'quiero una asesoria de nariz');
  });

  for (const modo of MODOS) {
    it(`[${modo}] «kiero una asesoria d labios» como primer mensaje: los horarios de la Agenda de la IA, no «¿Qué día…?»`, async () => {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos('kiero una asesoria d labios'), { crmExtra: doble.crm, ...(modo === 'modelo' ? { antes: conExtractor(extractorDe({})) } : {}) });
      try {
        const [primero] = salidas;
        assert.ok(!primero!.flags.includes('agenda_d196'), traza(salidas));
        assert.equal(ofrecidas(primero!).length, 3, traza(salidas));
        assert.doesNotMatch(leido(primero!), /Qué día te queda mejor/, traza(salidas));
      } finally {
        await m.cerrar();
      }
    });
  }
});

describe('R4c-3 · datos sin elegir el horario: mientras aporte datos, no pasa a una asesora', () => {
  const MENSAJES = ['me llamo maria jose', 'perez', 'cc 52 123 456'];
  const ex = () =>
    extractorDe({
      'me llamo maria jose': { nombres: 'Maria Jose', datosDe: 'ella' },
      perez: { apellidos: 'Perez', datosDe: 'ella' },
      'cc 52 123 456': { tipoDocumento: 'CC', numeroDocumento: '52123456', datosDe: 'ella' },
    });
  for (const modo of MODOS) {
    it(`[${modo}] nombre, apellido y documento sin elegir: cada vez vuelve a preguntar el horario, sin traspaso`, async () => {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos(QUIERE, ...MENSAJES), { crmExtra: doble.crm, ...(modo === 'modelo' ? { antes: conExtractor(ex()) } : {}) });
      try {
        const tras = salidas.slice(1);
        for (const s of tras) {
          assert.ok(!s.flags.includes('agenda_ia:sin_eleccion'), traza(salidas));
          assert.notEqual(s.motivo, 'agendar_incompleto', traza(salidas));
          assert.equal(s.equipo.length, 0, traza(salidas));
        }
        // El último vuelve a preguntar por el horario (las mismas ofrecidas).
        assert.match(leido(tras.at(-1)!), /prefieres|Cuál/, traza(salidas));
        assert.equal(ofrecidas(tras.at(-1)!).length, 3, traza(salidas));
      } finally {
        await m.cerrar();
      }
    });
  }

  it('[modelo] si al final pasa (ya sin datos nuevos), la nota dice la verdad y al cliente no se le pide que elija', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, ...MENSAJES, 'ok', 'ok', 'ok'), { crmExtra: doble.crm, antes: conExtractor(ex()) });
    try {
      const paso = salidas.find((s) => s.flags.includes('agenda_ia:sin_eleccion'));
      assert.ok(paso, traza(salidas));
      const nota = paso!.notas.join('\n');      assert.doesNotMatch(nota, /no ofreció días ni horas|no entendió todos los datos/, nota);
      assert.match(nota, /ofreci/i, nota);
      assert.match(nota, /nombre/i, nota);
      assert.doesNotMatch(leido(paso!), /cuál de estos|Cuál de estos|elige|escoge/i, leido(paso!));
    } finally {
      await m.cerrar();
    }
  });

  it('pura: en el traspaso de la agenda, la frase que le pide elegir y la lista de horarios se quitan', () => {
    const texto =
      'Ya tengo tus datos, Maria 🌸 Solo me falta que me digas cuál de estos espacios quieres:\n\n• Lunes 26 de octubre, 12:00 p. m.\n• Martes 27 de octubre, 8:00 a. m.\n\nUna asesora te ayuda a terminar.';
    const limpio = sinPedirElegir(texto);
    assert.ok(limpio !== null);
    assert.doesNotMatch(limpio!, /cuál de estos|12:00 p\. m\.|8:00 a\. m\./, limpio!);
    assert.match(limpio!, /Una asesora te ayuda a terminar\./);
    assert.equal(sinPedirElegir('Te comunico con una asesora para buscarte otro horario 🌸'), null);
  });
});

describe('R4c-4 · «si» con tres horarios ofrecidos: «¿Cuál de los tres…?», sin traspaso', () => {
  // La oferta y después «el miércoles 28 a las 9» (lleno): «Ese horario ya está lleno. Te puedo ofrecer: …» con tres.
  const LLENO = '2026-10-28T09:00:00-05:00';
  for (const modo of MODOS) {
    it(`[${modo}] «si» tras «Ese horario ya está lleno…»: pregunta corta, sin pasar; después «la segunda» aparta`, async () => {
      const doble = conAgenda([LLENO]);
      const ex = extractorDe({});
      const { salidas, m } = await correr(pasos(QUIERE, 'el miércoles 28 a las 9', 'si', 'la segunda'), { crmExtra: doble.crm, ...(modo === 'modelo' ? { antes: conExtractor(ex) } : {}) });
      try {
        const [, lleno, si, segunda] = salidas;
        assert.match(leido(lleno!), /Ese horario ya está lleno/, traza(salidas));
        assert.equal(ofrecidas(lleno!).length, 3, traza(salidas));
        assert.ok(!si!.flags.includes('agenda_ia:sin_eleccion'), traza(salidas));
        assert.notEqual(si!.motivo, 'agendar_incompleto', traza(salidas));
        assert.equal(si!.equipo.length, 0, traza(salidas));
        assert.match(leido(si!), /Cuál de los tres/, traza(salidas));
        assert.ok(segunda!.flags.includes('agenda_ia:apartada'), traza(salidas));
      } finally {
        await m.cerrar();
      }
    });
  }
});

describe('R4c-5 · panel del sandbox tras confirmar con el extractor por modelo', () => {
  const T0 = Date.parse('2026-11-16T15:00:00.000Z');
  const MARTES_9 = '2026-11-17T09:00:00-05:00';
  const turno = (m: number, flags: string[], extra: Partial<FilaTurnoSandbox> = {}): FilaTurnoSandbox => ({
    m,
    estado: 'enviado',
    motivo: 'agenda_ia',
    flags,
    escalar: false,
    redactado_por: 'llm',
    llamadas_modelo: 1,
    recibido_en: new Date(T0 + m * 1000),
    terminado_en: new Date(T0 + m * 1000 + 500),
    ...extra,
  });
  const turnos = [
    turno(1, ['agenda_ia:agendando', `agenda_ia:ofrecida=${MARTES_9}`]),
    turno(2, ['agenda_ia:reserva=r-1', `agenda_ia:inicio=${MARTES_9}`, 'agenda_ia:apartada', 'agenda:perfil=nombre+documento+mayor_de_edad', 'agenda:mayor']),
    turno(3, ['agenda_ia:reserva=r-1', `agenda_ia:inicio=${MARTES_9}`], { motivo: 'agenda_ia_confirmada', escalar: true, estado: 'escalado' }),
  ];
});
