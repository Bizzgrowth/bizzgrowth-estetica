/**
 * La IA agenda la asesoría de principio a fin con la Agenda de la IA encendida
 *: N1 la oferta de 3 horarios con
 * `ia-agendando` y sin nota; N2 la elección («la tercera», también tras una pregunta en medio) o solo el día y la parte del
 * día; N3 al apartar, los datos de en el mismo mensaje; N4 los datos en 1 o 2 mensajes, por código; N5 `confirmar`
 * (sin valores personales) y «¡Listo!… quedó agendada» con `agendar-asesoria`. Ramas: sin datos, reserva caducada, cambio
 * de hora, menor de edad, `confirmar` caído y la vuelta atrás `AGENTE_AGENDA_IA_CONFIRMA=apagado`. 
 * (decisión del coordinador): con los datos completos, un resumen fijo y solo un «sí» en el turno siguiente confirma
 * (los escenarios del informe, en agenda-franjas-nuevas-y-si-explicito.test.ts). Montaje de producción
 * de e-buf-escenario.ts con el doble del calendario de apoyo-agenda.ts. Todo sintético: ningún dato de un cliente real.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CrmInterno } from '../src/integraciones/crm';
import { conOfertaDeAgendaIa, type Redaccion } from '../src/llm/agente-llm';
import {
  claveApartar,
  FLAG_IA_AGENDANDO,
  modoAgendaIaConfirma,
  nombraLaFranja,
  textoApartadaPideDatos,
  textoOfrecer,
} from '../src/motor/agenda-ia';
import { datosDelPerfilIa, textoSinElPerfil } from '../src/motor/agenda-perfil';
import { normalizar } from '../src/motor/salida';
import type { Configuracion } from '../src/nucleo/configuracion';
import { etiquetaDeMotivo, etiquetasDelPaso, ETIQUETAS_DEL_AGENTE } from '../src/turnos/decidir';
import { anunciaTraspaso } from '../src/turnos/sin-anunciar';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido, type SalidaPaso } from './apoyo-agenda';
import { INICIO_MS } from './e-buf-escenario';

/** El escenario empieza el lunes a las 10:00 de la ciudad del negocio (INICIO_MS): la primera franja libre es hoy a las 12. */
const AHORA = new Date(INICIO_MS);
const conAgenda = () => dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA, diasCerrados: { '2026-11-02': 'festivo', '2026-11-16': 'festivo' } });
const pasos = (...textos: string[]) => textos.map((texto) => ({ texto }));
const etiquetas = (s: SalidaPaso) => s.etiquetas.flat();
const ofrecidas = (s: SalidaPaso) => s.flags.filter((f) => f.startsWith('agenda_ia:ofrecida=')).map((f) => f.slice('agenda_ia:ofrecida='.length));
const QUIERE = 'quiero agendar una asesoría de plan premium';
/** Las tres de la oferta del lunes 26 a las 10:00: hoy a las 12, mañana a las 8 y mañana a las 12. */
const TERCERA = '2026-10-27T12:00:00-05:00';
const DATOS = 'Laura Gómez Pérez, CC 52323819, tengo 34 años';

describe('puras', () => {

  it('el verificador de la oferta: si no nombra los tres horarios (día y hora), sale el texto del código', () => {
    const inicios = ['2026-10-26T12:00:00-05:00', '2026-10-27T08:00:00-05:00', TERCERA];
    assert.equal(nombraLaFranja('hoy a las 12:00 p. m.', inicios[0]!, AHORA), true);
    assert.equal(nombraLaFranja('mañana a las 8 am', inicios[1]!, AHORA), true);
    assert.equal(nombraLaFranja('el martes 27 a las 12 m', TERCERA, AHORA), true, '«a las 12 m» (mediodía)');
    assert.equal(nombraLaFranja('el martes 27 al mediodía', TERCERA, AHORA), false, 'sin la hora escrita: mejor el texto del código');
    assert.equal(nombraLaFranja('mañana a las 8:00 a. m.', TERCERA, AHORA), false, 'otra hora');
    assert.equal(nombraLaFranja('Déjame revisar la agenda', inicios[0]!, AHORA), false);
    const r = (texto: string): Redaccion => ({ texto, escalar: false, motivo: null, flags: [], redactadoPor: 'modelo' }) as unknown as Redaccion;
    const oferta = { texto: 'TEXTO DEL CÓDIGO', inicios, ahora: AHORA };
    const mala = conOfertaDeAgendaIa({ ofertaAgendaIa: oferta }, r('Déjame revisar la agenda y te cuento 🌸'));
    assert.equal(mala.texto, 'TEXTO DEL CÓDIGO');
    assert.ok(mala.flags.includes('llm_oferta_agenda_por_codigo'));
    const buena = r('¡Claro! Tengo hoy a las 12:00 p. m., mañana a las 8:00 a. m. y mañana a las 12:00 p. m. ¿Cuál prefieres?');
    assert.equal(conOfertaDeAgendaIa({ ofertaAgendaIa: oferta }, buena), buena);
    assert.equal(conOfertaDeAgendaIa({}, mala), mala, 'sin oferta, nada');
    // Punto 11 (e2e con el modelo real): nombra los tres horarios pero inventa que no hay espacios o cambia el día.
    const inventa = r('Para el viernes en la tarde no tengo espacios, pero tengo hoy a las 12:00 p. m., mañana a las 8:00 a. m. y mañana a las 12:00 p. m. ¿Cuál prefieres?');
    assert.equal(conOfertaDeAgendaIa({ ofertaAgendaIa: oferta }, inventa).texto, 'TEXTO DEL CÓDIGO');
    const ofertaConDia = { texto: 'Tengo estos tres espacios:\n- Hoy (lunes 26 de octubre) a las 12:00 p. m.\n- Mañana (martes 27 de octubre) a las 8:00 a. m.\n- Mañana (martes 27 de octubre) a las 12:00 p. m.', inicios, ahora: AHORA };
    const otroDia = r('¡Claro! Tengo hoy a las 12:00 p. m., mañana a las 8:00 a. m. y mañana a las 12:00 p. m.; el sábado también hay. ¿Cuál prefieres?');
    assert.equal(conOfertaDeAgendaIa({ ofertaAgendaIa: ofertaConDia }, otroDia).texto, ofertaConDia.texto);
    const conDia = r('¡Claro! Tengo hoy lunes a las 12:00 p. m., y mañana martes 27 de octubre a las 8:00 a. m. o a las 12:00 p. m. en la mañana. ¿Cuál prefieres?');
    assert.equal(conOfertaDeAgendaIa({ ofertaAgendaIa: ofertaConDia }, conDia), conDia, 'los días del código sí se pueden nombrar');
  });

  it('etiquetas: ia-agendando mientras la IA agenda; agendar-asesoria solo confirmada; agenda-asesora cuando sigue una asesora', () => {
    assert.deepEqual(etiquetasDelPaso('agendar', [FLAG_IA_AGENDANDO]), ['ia-agendando']);
    // sin la agenda por código activa, la etiqueta visible; `agendar-asesoria` solo
    // con la cita confirmada.
    assert.deepEqual(etiquetasDelPaso('agendar', []), ['agenda-asesora']);
    assert.equal(etiquetaDeMotivo('agenda_ia_confirmada'), 'agendar-asesoria');
    for (const m of ['agenda_ia_sin_datos', 'agendar_completo', 'agendar_incompleto', 'gestion_cita', 'agenda_menos_2h', 'agenda_lista', 'varias_personas', 'pago_abono', 'cita_inventada']) {
      assert.equal(etiquetaDeMotivo(m), 'agenda-asesora', m);
    }
    for (const e of ['ia-agendando', 'agenda-asesora', 'agendar-asesoria']) assert.ok((ETIQUETAS_DEL_AGENTE as readonly string[]).includes(e), e);
    assert.deepEqual(etiquetasDelPaso('pide_humano', ['agenda_ia:reserva_pendiente']), ['pide-humano', 'agenda-asesora']);
  });

  it('la clave de un nuevo intento de la misma hora y el interruptor AGENTE_AGENDA_IA_CONFIRMA', () => {
    assert.equal(claveApartar('9281', TERCERA), 'ia-9281-202610271200');
    assert.equal(claveApartar('9281', TERCERA, 2), 'ia-9281-202610271200-r2');
    assert.equal(modoAgendaIaConfirma({}), 'encendido');
    assert.equal(modoAgendaIaConfirma({ AGENTE_AGENDA_IA_CONFIRMA: ' Apagado ' }), 'apagado');
    assert.throws(() => modoAgendaIaConfirma({ AGENTE_AGENDA_IA_CONFIRMA: 'si' }), /AGENTE_AGENDA_IA_CONFIRMA/);
  });
});

describe('de punta a punta con el calendario de la IA (casos del diseño)', () => {
  it('N1 oferta: tres horarios con el texto del código (el modelo no los nombró), ia-agendando, sin nota, sigue pending', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE), { crmExtra: doble.crm, quitarEtiqueta: true });
    try {
      const s = salidas[0]!;
      assert.equal(s.motivo, 'agendar');
      assert.equal(s.estado, 'enviado');
      assert.equal(s.abrir, 0);
      assert.deepEqual(s.notas.filter((n) => /sigue atendiendo|para el equipo/.test(n)), [], 'sin la nota «sigue atendiendo… para el equipo»');
      assert.ok(etiquetas(s).includes('ia-agendando'));
      assert.ok(!etiquetas(s).includes('agendar-asesoria'));
      assert.equal(ofrecidas(s).length, 3);
      assert.ok(s.flags.includes('llm_oferta_agenda_por_codigo'), 'el doble del modelo no nombra los horarios: sale el texto del código');
      assert.match(leido(s), /Tengo estos tres espacios para tu asesoría:/);
      assert.match(leido(s), /Hoy \(lunes 26 de octubre\) a las 12:00 p\. m\.[\s\S]*Mañana \(martes 27 de octubre\) a las 8:00 a\. m\.[\s\S]*Mañana \(martes 27 de octubre\) a las 12:00 p\. m\.[\s\S]*¿Cuál prefieres\?/);
    } finally {
      await m.cerrar();
    }
  });

  it('N1: si el modelo nombra los tres horarios, sale lo suyo', async () => {
    const doble = conAgenda();
    const modelo = () => '¡Claro! Tengo hoy a las 12:00 p. m., mañana a las 8:00 a. m. y mañana a las 12:00 p. m. ¿Cuál prefieres?';
    const { salidas, m } = await correr(pasos(QUIERE), { crmExtra: doble.crm, modelo });
    try {
      assert.ok(!salidas[0]!.flags.includes('llm_oferta_agenda_por_codigo'));
      assert.match(leido(salidas[0]!), /Tengo hoy a las 12:00 p\. m\./);
    } finally {
      await m.cerrar();
    }
  });

  it('sin datos tras 2 peticiones: a una asesora con agenda-asesora; la reserva sigue apartada', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la segunda', 'ok', 'ok'), { crmExtra: doble.crm, quitarEtiqueta: true });
    try {
      const [, , otraVez, traspaso] = salidas;
      assert.equal(otraVez!.estado, 'enviado');
      assert.match(leido(otraVez!), /^Para dejar tu cita agendada necesito tu nombre completo/);
      assert.equal(traspaso!.motivo, 'agenda_ia_sin_datos');
      assert.ok(traspaso!.abrir >= 1);
      assert.ok(etiquetas(traspaso!).includes('agenda-asesora'));
      assert.ok(!etiquetas(traspaso!).includes('agendar-asesoria'));
      assert.deepEqual(traspaso!.quitadas, ['ia-agendando']);
      // el traspaso es interno (nota y asignación); a ella, que el espacio sigue separado, sin anunciarle el traspaso.
      assert.match(leido(traspaso!), /queda separado; quedó anotado para terminar de agendarlo/);
      assert.ok(!anunciaTraspaso(leido(traspaso!)), leido(traspaso!));
      assert.ok(!doble.llamadas.some((l) => l.ruta === 'liberar' || l.ruta === 'confirmar'));
      assert.deepEqual([...doble.estados.values()], ['apartada']);
      assert.match(traspaso!.notas.join('\n'), /No dio los datos tras pedírselos 2 veces/);
      const resumen = traspaso!.notas.join('\n').split('\n').find((l) => l.startsWith('Resumen del agente:')) ?? '';
      assert.doesNotMatch(resumen, /m\.\./, 'sin el punto doble tras «a. m.»');
    } finally {
      await m.cerrar();
    }
  });

  it('no los quiere dar: primero para qué sirven; si insiste, a una asesora', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la segunda', 'prefiero no dar mis datos por aquí', 'mejor no, prefiero no dar mis datos'), { crmExtra: doble.crm });
    try {
      const [, , explica, traspaso] = salidas;
      assert.match(leido(explica!), /solo para crear tu perfil y dejar tu cita agendada/);
      // la alternativa a darlos por aquí ya no es «paso la conversación a una asesora» (traspaso interno).
      assert.match(leido(explica!), /Si prefieres no darlos por aqu., d.melo y lo resolvemos de otra forma/);
      assert.ok(!anunciaTraspaso(leido(explica!)), leido(explica!));
      assert.equal(explica!.estado, 'enviado');
      assert.equal(traspaso!.motivo, 'agenda_ia_sin_datos');
      assert.match(traspaso!.notas.join('\n'), /No quiso dar sus datos/);
    } finally {
      await m.cerrar();
    }
  });

  it('reserva caducada antes de confirmar: la misma hora sigue libre → se aparta con una clave nueva y se confirma en el turno del «sí»', async () => {
    const doble = conAgenda();
    doble.antesDeConfirmar = () => {
      for (const id of [...doble.estados.keys()]) doble.cambiarEstado(id, 'liberada');
    };
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS, 'sí'), { crmExtra: doble.crm });
    try {
      const apartados = doble.llamadas.filter((l) => l.ruta === 'apartar').map((l) => (l.cuerpo as { idempotencia: string }).idempotencia);
      assert.deepEqual(apartados, ['ia-9281-202610271200', 'ia-9281-202610271200-r2']);
      assert.equal(doble.llamadas.filter((l) => l.ruta === 'confirmar').length, 2);
      assert.equal(salidas[3]!.motivo, 'agenda_ia_confirmada');
      assert.match(leido(salidas[3]!), /quedó agendada para mañana a las 12:00 p\. m\./);
    } finally {
      await m.cerrar();
    }
  });

  it('reserva caducada y la hora ya no está: alternativas; al elegir, aparta y pide el «sí» (ya dio los datos); con el «sí», confirma', async () => {
    const doble = conAgenda();
    doble.antesDeConfirmar = () => {
      for (const id of [...doble.estados.keys()]) doble.cambiarEstado(id, 'liberada');
      doble.franjas.find((f) => f.inicio === TERCERA)!.bloqueada = true;
    };
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS, 'sí', 'la primera', 'sí'), { crmExtra: doble.crm });
    try {
      const [, , , caida, elige, si] = salidas;
      assert.match(leido(caida!), /^Ese espacio ya no está disponible\. Te puedo ofrecer:/);
      assert.ok(caida!.flags.includes('agenda_ia:sin_reserva'));
      assert.equal(caida!.estado, 'enviado');
      assert.match(leido(elige!), /^Te confirmo tu asesoría para/, 'con los datos ya dados: el resumen, no la confirmación');
      assert.equal(si!.motivo, 'agenda_ia_confirmada');
      assert.equal(doble.llamadas.filter((l) => l.ruta === 'confirmar').length, 2);
    } finally {
      await m.cerrar();
    }
  });

  it('cambio de hora: aparta la nueva y LIBERA la anterior', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', 'mejor el miércoles a las 10 am'), { crmExtra: doble.crm });
    try {
      const anterior = (doble.llamadas.find((l) => l.ruta === 'apartar')!.cuerpo as { inicio: string }).inicio;
      assert.equal(anterior, TERCERA);
      const liberar = doble.llamadas.filter((l) => l.ruta === 'liberar');
      assert.equal(liberar.length, 1);
      const idAnterior = (liberar[0]!.cuerpo as { reservaId: string }).reservaId;
      assert.equal(doble.estados.get(idAnterior), 'liberada');
      const s = salidas[2]!;
      assert.match(leido(s).replace(/\s+/g, ' '), /^Te separo el miércoles 28 de octubre a las 10:00 a\. m\. 🌸 Para dejar la cita agendada a tu nombre/);
      assert.ok(s.flags.includes(`agenda_ia:liberada=${idAnterior}`));
      assert.equal([...doble.estados.values()].filter((e) => e === 'apartada').length, 1);
    } finally {
      await m.cerrar();
    }
  });

  it('elige tras una pregunta en medio: las ofrecidas se guardan aunque el último turno no las tenga', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, '¿cuánto dura la asesoría?', 'la tercera'), { crmExtra: doble.crm });
    try {
      assert.ok(!salidas[1]!.flags.includes('agenda'), 'la pregunta la responde el modelo, no la agenda');
      assert.equal((doble.llamadas.find((l) => l.ruta === 'apartar')!.cuerpo as { inicio: string }).inicio, TERCERA);
      assert.match(leido(salidas[2]!), /^Te separo mañana a las 12:00 p\. m\./);
    } finally {
      await m.cerrar();
    }
  });

  it('«El viernes 20, en lo posible, que citas habría» y «En horario de la tarde, por favor»: las franjas de ese día y de esa parte', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos('El viernes 20, en lo posible, que citas habría', 'En horario de la tarde, por favor'), { crmExtra: doble.crm });
    try {
      const franjas = doble.llamadas.filter((l) => l.ruta === 'franjas').map((l) => l.cuerpo);
      assert.deepEqual(franjas[franjas.length - 1], { desde: '2026-11-20', dias: 7 }, 'las franjas desde el día que dijo');
      const dia = ofrecidas(salidas[0]!);
      assert.equal(dia.length, 3);
      assert.ok(dia.every((i) => i.startsWith('2026-11-20T')), dia.join(', '));
      assert.match(leido(salidas[0]!), /El viernes 20 de noviembre a las/);
      const tarde = ofrecidas(salidas[1]!);
      assert.equal(tarde.length, 3);
      assert.ok(tarde.every((i) => i.startsWith('2026-11-20T') && Number(i.slice(11, 13)) >= 12), tarde.join(', '));
    } finally {
      await m.cerrar();
    }
  });

  it('vuelta atrás AGENTE_AGENDA_IA_CONFIRMA=apagado: aparta y pasa a la asesora como antes, ahora con agenda-asesora', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera'), { crmExtra: doble.crm, extra: { agendaIaConfirma: 'apagado' } });
    try {
      const s = salidas[1]!;
      assert.equal(s.motivo, 'agendar_completo');
      assert.equal(leido(s), 'Te aparto el cupo de mañana a las 12:00 p. m. 🌸 La cita queda pendiente de confirmación del negocio.');
      assert.ok(etiquetas(s).includes('agenda-asesora'));
      assert.ok(!doble.llamadas.some((l) => l.ruta === 'confirmar'));
    } finally {
      await m.cerrar();
    }
  });
});

/*
 * ─── Auditoría independiente (NO_APTO): los casos reproducibles del informe ───────────────────────────
 */
describe('', () => {

  it('B1: «Laura Gómez Pérez, no tengo el documento a la mano, soy mayor de edad» ×6: a una asesora antes de la cuarta petición', async () => {
    const doble = conAgenda();
    const d = 'Laura Gómez Pérez, no tengo el documento a la mano, soy mayor de edad';
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', d, d, d, d, d, d), { crmExtra: doble.crm });
    try {
      const datos = salidas.slice(2);
      const traspaso = datos.findIndex((s) => s.motivo === 'agenda_ia_sin_datos');
      assert.ok(traspaso >= 0 && traspaso <= 2, `traspaso en el turno ${traspaso}`);
      assert.equal(datos.slice(0, traspaso).filter((s) => /Solo me falta|necesito/.test(leido(s))).length, traspaso);
      for (const s of datos.slice(traspaso + 1)) assert.equal(s.motivo, 'ya_escalada');
    } finally {
      await m.cerrar();
    }
  });

  it('B3: los datos con «Pero mejor el viernes»: no confirma la de antes; ofrece las franjas del viernes', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', 'Laura Gómez Pérez CC 52323819, 34 años. Pero mejor el viernes'), { crmExtra: doble.crm });
    try {
      const s = salidas[2]!;
      assert.ok(!doble.llamadas.some((l) => l.ruta === 'confirmar'), 'no confirma la que acaba de rechazar');
      assert.deepEqual([...doble.estados.values()], ['apartada']);
      assert.ok(ofrecidas(s).length > 0 && ofrecidas(s).every((i) => i.startsWith('2026-10-30T')), ofrecidas(s).join(', '));
      assert.equal(s.modelo, false, 'trae sus datos: no va al modelo');
      assert.doesNotMatch(leido(s), /quedó agendada/);
    } finally {
      await m.cerrar();
    }
  });

  it('B3: los datos con «a las 3 pm salgo del trabajo»: ofrece desde las 3 (está libre desde esa hora, no se adivina cuál); elige → resumen; la espera no confirma; solo un «sí» al resumen confirma', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', 'Laura Gómez Pérez, CC 52323819, 34 años, a las 3 pm salgo del trabajo', 'la primera', 'ok gracias, déjame pensarlo', 'sí', 'sí'), {
      crmExtra: doble.crm,
    });
    try {
      const [, , desde, cambio, duda, otraVez, si] = salidas;
      // «a las 3 pm salgo del trabajo» = libre desde las 3: la oferta empieza a las 3 y nada se separa todavía.
      assert.ok(ofrecidas(desde!).length > 0 && ofrecidas(desde!).every((i) => Number(i.slice(11, 13)) >= 15), ofrecidas(desde!).join(', '));
      assert.equal(ofrecidas(desde!)[0], '2026-10-27T15:00:00-05:00');
      assert.notEqual(desde!.motivo, 'agenda_ia_confirmada');
      assert.match(leido(cambio!), /^Te confirmo tu asesoría para mañana a las 3:00 p\. m\.[\s\S]*Responde sí para confirmar\. Si la cita es para otra persona, avísame 🌸$/); // : sin «paso la conversación a una asesora»
      assert.equal(cambio!.estado, 'enviado');
      assert.ok(cambio!.flags.includes('agenda_pregunta:confirmar_ia'));
      assert.notEqual(cambio!.motivo, 'agenda_ia_confirmada');
      assert.ok(duda!.motivo !== 'agenda_ia_confirmada', 'un «ok gracias, déjame pensarlo» no confirma');
      assert.match(leido(duda!), /^Listo, no la dejo agendada por ahora/);
      // Tras la espera, el «sí» no responde al resumen (la última respuesta fue la espera): el resumen otra vez.
      assert.match(leido(otraVez!), /^Te confirmo tu asesoría para mañana a las 3:00 p\. m\./);
      assert.equal(si!.motivo, 'agenda_ia_confirmada');
      assert.match(leido(si!), /quedó agendada para mañana a las 3:00 p\. m\./);
      // Una sola confirmación, la de las 3 y en el turno del «sí»; la de las 12, liberada al separar la nueva.
      const apartadas = doble.llamadas.filter((l) => l.ruta === 'apartar').map((l) => l.cuerpo as { inicio: string });
      assert.deepEqual(apartadas.map((a) => a.inicio), [TERCERA, '2026-10-27T15:00:00-05:00']);
      const confirmar = doble.llamadas.filter((l) => l.ruta === 'confirmar');
      assert.equal(confirmar.length, 1, 'ni la anterior ni la nueva antes del «sí» al resumen');
      const nueva = [...doble.apartadas.values()].find((r) => r.ok && r.inicio === '2026-10-27T15:00:00-05:00')!;
      assert.equal((confirmar[0]!.cuerpo as { reservaId: string }).reservaId, nueva.ok ? nueva.reservaId : '');
      const anterior = [...doble.apartadas.values()].find((r) => r.ok && r.inicio === TERCERA)!;
      assert.equal(doble.estados.get(anterior.ok ? anterior.reservaId : ''), 'liberada');
    } finally {
      await m.cerrar();
    }
  });

  it('B4: «ninguno me sirve»: otras franjas (no las ya ofrecidas); tras dos ofertas sin elegir, a una asesora con agenda-asesora', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'ninguno me sirve', 'ninguno me sirve', 'ninguno me sirve'), { crmExtra: doble.crm, quitarEtiqueta: true });
    try {
      const [oferta, otra, traspaso, despues] = salidas;
      const primeras = new Set(ofrecidas(oferta!));
      assert.equal(ofrecidas(otra!).length, 3);
      assert.ok(ofrecidas(otra!).every((i) => !primeras.has(i)), 'otras franjas');
      assert.equal(traspaso!.motivo, 'agendar_incompleto');
      assert.ok(traspaso!.flags.includes('agenda_ia:sin_eleccion'));
      assert.ok(etiquetas(traspaso!).includes('agenda-asesora'));
      assert.deepEqual(traspaso!.quitadas, ['ia-agendando']);
      assert.ok(traspaso!.abrir >= 1);
      assert.equal(despues!.motivo, 'ya_escalada');
    } finally {
      await m.cerrar();
    }
  });

  it('B4: «¿tienes otros?» tras la oferta también es de la agenda (no se la contesta el modelo con otra cosa)', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'no me queda bien ninguno, ¿tienes otros?'), { crmExtra: doble.crm });
    try {
      assert.ok(salidas[1]!.flags.includes('agenda'), salidas[1]!.flags.join(','));
      assert.ok(ofrecidas(salidas[1]!).every((i) => !ofrecidas(salidas[0]!).includes(i)));
    } finally {
      await m.cerrar();
    }
  });
});

describe('observaciones', () => {
  it('O1: si una persona tomó la conversación antes de confirmar, no se confirma (la reserva sigue apartada)', async () => {
    const doble = conAgenda();
    let tomada = false;
    let franjas = 0;
    const crm = {
      ...doble.crm,
      agendaIaFranjas: async (q: Parameters<NonNullable<typeof doble.crm.agendaIaFranjas>>[0]) => {
        franjas += 1;
        if (franjas === 4) tomada = true;
        return doble.crm.agendaIaFranjas!(q);
      },
    };
    const releer = () => ({ estado: tomada ? 'open' : 'pending', asignada: tomada ? { tipo: 'User', id: '5' } : null, recientes: [] });
    // la confirmación llega con el «sí» al resumen (turno 4); una persona la tomó justo antes.
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS, 'sí'), { crmExtra: crm, releer });
    try {
      assert.ok(salidas[2]!.flags.includes('agenda_pregunta:confirmar_ia'));
      assert.ok(!doble.llamadas.some((l) => l.ruta === 'confirmar'), 'no confirma');
      assert.deepEqual([...doble.estados.values()], ['apartada']);
      assert.notEqual(salidas[3]!.motivo, 'agenda_ia_confirmada');
      assert.doesNotMatch(leido(salidas[3]!), /quedó agendada/);
    } finally {
      await m.cerrar();
    }
  });

  it('O4: con el calendario apagado nadie agenda por código: la marca agendar va con nota y agenda-asesora (visible), no ia-agendando', async () => {
    const doble = dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA, activa: false });
    const { salidas, m } = await correr(pasos(QUIERE), { crmExtra: doble.crm });
    try {
      assert.equal(salidas[0]!.motivo, 'agendar');
      assert.deepEqual(etiquetas(salidas[0]!), ['agenda-asesora']);
      assert.equal(salidas[0]!.notas.length, 1, 'una nota para que la asesora la vea');
    } finally {
      await m.cerrar();
    }
  });
});
