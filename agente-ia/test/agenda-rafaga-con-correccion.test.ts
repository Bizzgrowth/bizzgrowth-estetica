/**
 * Verificador R6b (`-r4/verificador-r6b.md`): el camino actual en vivo (sin el cerebro nuevo,
 * `AGENTE_EXTRACCION=modelo`, `AGENTE_VALIDADOR=sombra`) quedó «apto en pruebas con condiciones». Cada hallazgo con una
 * prueba que reproduce la conversación del informe (puras y de punta a punta con el montaje de producción, el doble del
 * calendario y modelos FALSOS). Datos inventados.
 *
 *  A1 (crítico, C18): «el de las 10 / no espera / mejor el de la tarde» en ráfaga apartaba las 10:00 (no se ofrecía).
 *  A2 (crítico, C20 y C03): el número junto al nombre, el «29» suelto y los datos ya dados: los volvía a pedir y pasaba a
 *      una asesora «porque no dio los datos».
 *  A3 (alto, C28): «mi hija me recomendó…, es para mí» se tomaba como una cita para varias personas.
 *  A4 (alto, C09): una complicación tras un servicio recibía «¿Quieres que te ayude a agendarla?» en el traspaso.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MensajeModelo, PuertoModelo } from '../src/llm/cliente';
import { contenidoParaElModelo, leerDatosAgenda, respaldoDeLasReglas, type DatosAgendaExtraidos } from '../src/llm/extractor-agenda';
import { preguntaPendienteDeLaAgenda } from '../src/turnos/casos-turno';
import { MemoriaHistorial } from '../src/llm/historial';
import { redisEnMemoria } from './apoyo';
import { TEXTO_TEMA_SENSIBLE, TEXTO_TEMA_SENSIBLE_TRASPASO, textoTemaSensibleDelTraspaso, verificarSalida } from '../src/llm/verificar-salida';
import { instanteSolicitado, seRetracta, tramoVigente, TEXTO_INCIDENCIA_TRAS_SERVICIO } from '../src/motor/reglas';
import { normalizar } from '../src/motor/salida';
import { diceParaMi, mencionaPariente, paraMiYOtra, soloQuienLaAcompana, citaParaOtraPersona, SEPARADOR_RAFAGA } from '../src/motor/senales';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido, modeloRazonable, type SalidaPaso } from './apoyo-agenda';
import { INICIO_MS } from './e-buf-escenario';

const AHORA = new Date(INICIO_MS);
const conAgenda = () => dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA, diasCerrados: { '2026-11-02': 'festivo', '2026-11-16': 'festivo' } });
const pasos = (...textos: string[]) => textos.map((texto) => ({ texto }));
const ofrecidas = (s: SalidaPaso) => s.flags.filter((f) => f.startsWith('agenda_ia:ofrecida=')).map((f) => f.slice('agenda_ia:ofrecida='.length));
const traza = (salidas: readonly SalidaPaso[]) => salidas.map((s, i) => `${i} [${s.estado}/${s.motivo}] ${leido(s)} {${s.flags.join(' ')}}`).join('\n');
/** Como une CasosTurno los mensajes de una ráfaga (casos-turno.ts: el separador de la ráfaga y un salto de línea). */
const rafaga = (...textos: string[]) => textos.join(`${SEPARADOR_RAFAGA}\n`);

describe('A1 · ráfaga con corrección: la última intención entre las ofrecidas, nunca una hora no ofrecida', () => {
  // C18 (conv. 105): el viernes 20 se ofrecieron 9:00, 12:00 y 2:00 p. m.; el «día» ya se había dicho («puede ser el viernes?»).
  const OFRECIDAS = ['2026-11-20T09:00:00-05:00', '2026-11-20T12:00:00-05:00', '2026-11-20T14:00:00-05:00'];
  const ahora = new Date('2026-11-14T19:30:00Z');
  const conDia = { ofrecidasIa: OFRECIDAS, reservaIa: null, dia: 'el viernes', enCurso: true } as never;
  const sinDia = { ofrecidasIa: OFRECIDAS, reservaIa: null, enCurso: true } as never;
  const pedido = (texto: string, agenda: never = conDia) => instanteSolicitado(agenda, texto, [], ahora);

  it('C18: «el de las 10 / no espera / mejor el de la tarde» es las 2:00 p. m. (no las 10:00, ni la primera de la tarde)', () => {
    for (const agenda of [conDia, sinDia]) {
      assert.equal(pedido(rafaga('el de las 10', 'no espera', 'mejor el de la tarde'), agenda), OFRECIDAS[2]);
      assert.equal(pedido('el de las 10\nno espera\nmejor el de la tarde', agenda), OFRECIDAS[2], 'también con saltos de línea');
    }
  });

  it('otras correcciones: la última intención válida entre las ofrecidas', () => {
    assert.equal(pedido(rafaga('el de las 12', 'no espera', 'mejor el de las 2')), OFRECIDAS[2]);
    assert.equal(pedido(rafaga('la primera', 'no, mejor la tercera')), OFRECIDAS[2]);
    assert.equal(pedido('la primera, no mejor la tercera'), OFRECIDAS[2]);
    assert.equal(pedido(rafaga('el de las 10', 'espera', 'el de las 2')), OFRECIDAS[2]);
    assert.equal(pedido(rafaga('la de las 9', 'mejor la del mediodía')), OFRECIDAS[1]);
  });

  it('la corrección sin nada después es retractarse: no se aparta nada', () => {
    for (const t of [rafaga('el de las 10', 'no espera'), rafaga('la primera', 'espera'), 'la de las 9, no espera', rafaga('la de las 2', 'bueno no')]) {
      assert.equal(seRetracta(normalizar(t)), true, t);
      assert.equal(pedido(t), null, t);
    }
  });

  it('una hora no ofrecida dicha DESPUÉS de corregir sí se pide (como siempre); la de antes nunca', () => {
    assert.equal(pedido(rafaga('la primera', 'no espera, mejor a las 4')), '2026-11-20T16:00:00-05:00');
    assert.equal(pedido(rafaga('a las 10', 'no espera', 'déjame ver')), null);
  });

  it('sin corrección, como antes (no se pierde la elección)', () => {
    assert.equal(tramoVigente(normalizar('la primera, espera te mando mis datos')), null);
    assert.equal(pedido('la primera, espera te mando mis datos'), OFRECIDAS[0]);
    assert.equal(pedido('la tercera es mejor'), OFRECIDAS[2]);
    assert.equal(pedido('me queda mejor el de la tarde'), null, '«me queda mejor…» no es una corrección ni se refiere a una opción por sí sola');
    assert.equal(pedido('la de las 2'), OFRECIDAS[2]);
    assert.equal(pedido('el viernes a las 10'), '2026-11-20T10:00:00-05:00', 'pedir otra hora sin corregir nada sigue valiendo');
    // H-N (r4b): las retractaciones de siempre.
    for (const t of ['la de las 3… bueno no, mejor ninguna, déjame pensarlo', 'la primera, ah no, mejor no', 'olvídalo', 'la primera, mejor no']) assert.equal(seRetracta(normalizar(t)), true, t);
  });

  it('de punta a punta (C18): la ráfaga aparta una de las ofrecidas de la tarde, nunca la hora no ofrecida', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos('hola, quiero una asesoria para plan premium, puede ser el viernes?'), { crmExtra: doble.crm });
    try {
      const lista = ofrecidas(salidas[0]!);
      assert.ok(lista.length >= 2, traza(salidas));
      const horas = lista.map((o) => Number(o.slice(11, 13)));
      const noOfrecida = [10, 11, 9, 8].find((h) => !horas.includes(h))!;
      const deLaTarde = lista.filter((o) => Number(o.slice(11, 13)) > 12);
      const t = m.trabajo({ conversacion: '9281', texto: rafaga(`el de las ${noOfrecida}`, 'no espera', 'mejor el de la tarde'), enS: 600 } as never, '79950');
      await m.rafaga.anotar(t.conversacionId, t.mensajeId, t.texto, Date.parse(t.creadoEn ?? '') || Date.now());
      await m.casos.procesar(t);
      const apartar = doble.llamadas.filter((l) => l.ruta === 'apartar').map((l) => (l.cuerpo as { inicio: string }).inicio);
      assert.ok(!apartar.some((i) => Number(i.slice(11, 13)) === noOfrecida), `apartó la hora no ofrecida: ${apartar.join(', ')}`);
      if (deLaTarde.length === 1) assert.deepEqual(apartar, [deLaTarde[0]], `${lista.join(', ')} → ${apartar.join(', ')}`);
      else for (const i of apartar) assert.ok(lista.some((o) => Date.parse(o) === Date.parse(i)), `${i} no es una de las ofrecidas`);
    } finally {
      await m.cerrar();
    }
  });
});

/** El extractor vacío (lo que devolvió el modelo real con «29»: «ningún campo»). */
const VACIO: DatosAgendaExtraidos = {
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
/**
 * Un modelo FALSO para el extractor que responde según el último mensaje del cliente (como en r4c), y anota lo que
 * recibió (para ver qué mensajes le llegan).
 */
function extractorDe(respuestas: Record<string, Partial<DatosAgendaExtraidos>>, recibidos: string[] = []): PuertoModelo {
  return {
    async completar(mensajes) {
      const contenido = String(mensajes[1]?.content ?? '');
      recibidos.push(contenido);
      const ultimo = contenido.split('\n').at(-1)?.replace(/^- /, '') ?? '';
      return { mensaje: { role: 'assistant', content: JSON.stringify({ ...VACIO, ...(respuestas[ultimo] ?? {}) }) }, tokensEntrada: 400, tokensSalida: 60 };
    },
  };
}
const conExtractor = (modelo: PuertoModelo) => (m: { casos: object }) => {
  Object.assign(m.casos, { modoExtraccion: 'modelo', modelo, historial: new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined }) });
};
const pideConfirmar = (s: SalidaPaso) => s.flags.some((f) => f.startsWith('agenda_ia:pide_confirmar='));

describe('A2 · los datos que ya dio no se vuelven a pedir ni se pasa a una asesora «porque no los dio»', () => {
  const QUIERE = 'hola quiero asesoria de plan premium';
  const NOMBRE_Y_NUMERO = 'Sara Milena Quintero López 1032998877';

  it('C20 (conv. 118): el número pegado al nombre se lee, el «29» suelto también (el modelo no lo leyó), «es cédula» completa y el «si» confirma', async () => {
    const doble = conAgenda();
    // Lo que hizo el modelo real: nombre, apellidos y número sin el tipo; con «29» y con «es cédula», ningún campo.
    const ex = extractorDe({ 'la segunda': {}, [NOMBRE_Y_NUMERO]: { nombres: 'Sara Milena', apellidos: 'Quintero López', numeroDocumento: '1032998877', datosDe: 'ella' } });
    const { salidas, m } = await correr(pasos(QUIERE, 'la segunda', NOMBRE_Y_NUMERO, '29', 'es cédula', 'si'), { crmExtra: doble.crm, antes: conExtractor(ex) });
    try {
      const [, separo, nombre, edad, tipo, si] = salidas;
      assert.ok(separo!.flags.includes('agenda_ia:apartada'), traza(salidas));
      // Con el número leído, solo falta el tipo (y la edad): nunca «tu tipo y número de documento».
      assert.doesNotMatch(leido(nombre!), /tipo y número de documento|número de documento/, traza(salidas));
      assert.match(leido(nombre!), /tipo de documento/, traza(salidas));
      // «29»: la edad, leída por las reglas como respaldo del modelo; ya no se pide la edad ni el número.
      assert.doesNotMatch(leido(edad!), /edad|número de documento/, traza(salidas));
      assert.ok(pideConfirmar(tipo!), traza(salidas));
      assert.equal(si!.motivo, 'agenda_ia_confirmada', traza(salidas));
      assert.ok(!salidas.some((s) => s.motivo === 'agenda_ia_sin_datos'), traza(salidas));
    } finally {
      await m.cerrar();
    }
  });

  it('C20 con el número leído en un turno anterior que no pasó: el extractor ve los mensajes recientes y lo recupera', async () => {
    const doble = conAgenda();
    const recibidos: string[] = [];
    // El modelo no leyó nada con el nombre y el número; con «29» (ya con el contexto), el número y la edad.
    const ex = extractorDe({ 'la segunda': {}, [NOMBRE_Y_NUMERO]: { nombres: 'Sara Milena', apellidos: 'Quintero López' }, '29': { numeroDocumento: '1032998877', edad: 29, datosDe: 'ella' } }, recibidos);
    const { salidas, m } = await correr(pasos(QUIERE, 'la segunda', NOMBRE_Y_NUMERO, '29', 'es cédula', 'si'), { crmExtra: doble.crm, antes: conExtractor(ex) });
    try {
      const delVeintinueve = recibidos.find((r) => r.split('\n').at(-1) === '- 29') ?? '';
      assert.match(delVeintinueve, /Mensajes anteriores del cliente[\s\S]*Sara Milena Quintero López 1032998877[\s\S]*Mensajes del cliente en este turno[\s\S]*- 29$/, delVeintinueve);
      assert.ok(pideConfirmar(salidas[4]!), traza(salidas));
      assert.equal(salidas[5]!.motivo, 'agenda_ia_confirmada', traza(salidas));
    } finally {
      await m.cerrar();
    }
  });

  it('C03 (conv. 112): «ceduala 1018234567 y tengo 27» antes de elegir: al elegir no se le vuelve a pedir el documento', async () => {
    const doble = conAgenda();
    const ex = extractorDe({
      'me yamo Yesica Paola Murcia': { nombres: 'Yesica Paola', apellidos: 'Murcia', datosDe: 'ella' },
      // El modelo real solo leyó la edad.
      'ceduala 1018234567 y tengo 27': { edad: 27, datosDe: 'ella' },
      'la ultima porfa': {},
    });
    const { salidas, m } = await correr(pasos('ola buenas q tal, kiero una cita pa el cuello', 'me yamo Yesica Paola Murcia', 'ceduala 1018234567 y tengo 27', 'la ultima porfa', 'sii'), {
      crmExtra: doble.crm,
      antes: conExtractor(ex),
    });
    try {
      const [, , , ultima, sii] = salidas;
      assert.ok(ultima!.flags.includes('agenda_ia:apartada'), traza(salidas));
      assert.doesNotMatch(leido(ultima!), /documento/, traza(salidas));
      assert.ok(pideConfirmar(ultima!), traza(salidas));
      assert.equal(sii!.motivo, 'agenda_ia_confirmada', traza(salidas));
    } finally {
      await m.cerrar();
    }
  });
});

describe('A3 · «mi hija me recomendó…, es para mí» no es una cita para otra persona', () => {
  const C28 = 'hola mi hija me recomendó, quiero asesoría de plan premium para mí';
  it('puras: quien la recomendó, con «para mí», no es otro cliente: la cita es suya y no son varias', () => {
    for (const t of [C28, 'mi mamá me recomendó el negocio, la cita es para mí', 'mi hermana me pasó el número, quiero una asesoría para mí', 'mi amiga me habló de ustedes, es para mí']) {
      const n = normalizar(t);
      assert.equal(paraMiYOtra(n), false, t);
      assert.equal(diceParaMi(n), true, t);
    }
    // Sin «para mí» se sigue preguntando una vez «¿para ti o para otra persona?»: no cambia.
    assert.equal(mencionaPariente(normalizar('mi hija me recomendó el negocio, quiero agendar una asesoría de plan premium')), true);
    assert.equal(diceParaMi(normalizar('mi hija me recomendó el negocio, quiero agendar una asesoría de plan premium')), false);
  });
  it('de punta a punta (C28): «la segunda» aparta y pide sus datos, sin pasar a una asesora por «varias citas»', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(C28, 'la segunda', 'Gloria Inés Rincón, cc 41888999, 58 años'), { crmExtra: doble.crm });
    try {
      assert.ok(!salidas.some((s) => s.motivo === 'varias_personas' || s.flags.includes('agenda_ia:varias_personas')), traza(salidas));
      assert.ok(!salidas[0]!.flags.includes('agenda_ia:menciona_varias'), traza(salidas));
      assert.ok(salidas[1]!.flags.includes('agenda_ia:apartada'), traza(salidas));
      assert.ok(salidas[2]!.flags.some((f) => f.startsWith('agenda_ia:pide_confirmar=')), traza(salidas));
    } finally {
      await m.cerrar();
    }
  });
});

describe('A4 · complicación tras un servicio: el traspaso no ofrece agendar', () => {
  const C09 = 'hola, me hice un servicio con ustedes la semana pasada y me duele mucho y está inflamado desde la aplicación';
  const ESPECIALIZADO = 'Aplica compresas frías en la zona y toma un analgésico cada 8 horas; si aumenta el dolor, consulta. ¿Te ayudo a agendar tu asesoría?';
  it('puras: el texto del traspaso es el del motor; sin él (o si ofreciera agendar), el de salud sin la oferta', () => {
    assert.equal(verificarSalida(ESPECIALIZADO, [], 300_000).motivo, 'especializado');
    assert.match(TEXTO_TEMA_SENSIBLE, /agendarla/);
    assert.equal(textoTemaSensibleDelTraspaso(TEXTO_INCIDENCIA_TRAS_SERVICIO), TEXTO_INCIDENCIA_TRAS_SERVICIO);
    assert.equal(textoTemaSensibleDelTraspaso(''), TEXTO_TEMA_SENSIBLE_TRASPASO);
    assert.equal(textoTemaSensibleDelTraspaso(TEXTO_TEMA_SENSIBLE), TEXTO_TEMA_SENSIBLE_TRASPASO);
    assert.doesNotMatch(TEXTO_TEMA_SENSIBLE_TRASPASO, /agend|asesori/i);
  });
});
