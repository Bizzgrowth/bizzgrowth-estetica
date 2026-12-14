/**
 * Regresión del agente con el modelo simulado: respaldo cuando el modelo no responde, horario del equipo, duraciones no publicadas y notas al equipo. Datos sintéticos.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { IA_POR_DEFECTO } from '../src/comun/contratos';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { FORMATO_RESPUESTA } from '../src/cerebro/afirmaciones';
import { duracionesDe, duracionesNoVerificadas, frasesDeLaAsesoria } from '../src/cerebro/cerebro';
import { bloqueEstado, estadoInicial } from '../src/cerebro/estado';
import { leerBuscarCatalogo } from '../src/cerebro/contrato-catalogo';
import { HERRAMIENTAS_CEREBRO, NO_ESTA_POR_CONFIRMAR } from '../src/cerebro/herramientas';
import { armarPrompt } from '../src/cerebro/instrucciones';
import { revisorParaElCerebro } from '../src/revisor/cerebro';
import type { MaterialRevisor } from '../src/cerebro/cerebro';
import { horarioDelEquipo, lineaEquipoNegocio } from '../src/turnos/horario';
import type { MensajeModelo, PuertoModelo } from '../src/llm/cliente';
import { AHORA, CONTEXTO, conversacion, crmFalso, herramienta, resultadoDe, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

type Persona = { tipo: string; id: string };
const fin = (t: string, extra: Record<string, unknown> = {}) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'agenda', abuso: 'ninguno', ...extra }));
const correcciones = (m: readonly MensajeModelo[]) => m.filter((x) => x.role === 'system' && String(x.content).startsWith('[Revisión del sistema')).map((x) => String(x.content));
const estadoDe = (m: readonly MensajeModelo[]) => m.map((x) => String(x.content ?? '')).find((c) => c.startsWith('ESTADO DEL TURNO')) ?? '';
const LEAD = CONTEXTO.persona.id!;

describe('datos ya escritos', () => {
  it('(dijo su edad en el primer mensaje y se la pidieron hasta el final): el ESTADO pide registrar lo ya escrito', () => {
    const datos = { nombres: 'Valentina', apellidos: 'Gómez Ríos', tipoDocumento: 'CC', numeroDocumento: '1097456123', edad: null } as never;
    const e = bloqueEstado({ ...estadoInicial(), servicio: 'Plan de inicio', servicioCatalogo: 'Plan de inicio' }, datos, { ahora: AHORA });
    assert.match(e, /falta para agendar o pasar a una persona: edad \(pide SOLO estos, corto; si ya los escribió antes, regístralos con registrar_datos sin pedirlos\)/);
  });
});

describe('cuando el modelo no responde', () => {
  it('el revisor no rechaza «traspaso_indebido» si el traspaso ya está hecho (queda como observación)', async () => {
    const modelo: PuertoModelo = {
      async completar() {
        return { mensaje: { role: 'assistant', content: JSON.stringify({ ok: false, problemas: [{ codigo: 'traspaso_indebido', mensaje: 1, detalle: 'pasa a una asesora' }], correcciones: ['No pases la conversación'] }) }, tokensEntrada: 10, tokensSalida: 10, finishReason: 'stop' };
      },
    };
    const material: MaterialRevisor = {
      tramos: [{ persona: ['quiero hablar con alguien'], agente: null }],
      tramoActual: ['quiero hablar con alguien'],
      candidata: 'Listo, tu caso quedó con el equipo del negocio.',
      datosRegistrados: [],
      valores: { nombres: null, apellidos: null, tipoDocumento: null, numeroDocumento: null, edad: null },
      estado: 'ESTADO DEL TURNO',
      herramientas: [{ nombre: 'pasar_a_asesora', argumentos: '{}', resultado: '{"ok":true}' }] as never,
      traspasoAceptado: true,
      identificadores: 'cerebro',
    };
    const v = await revisorParaElCerebro(modelo).revisar(material);
    assert.equal(v.ok, true, JSON.stringify(v));
    const sinTraspaso = await revisorParaElCerebro(modelo).revisar({ ...material, traspasoAceptado: false });
    assert.equal(sinTraspaso.ok, false, 'sin el traspaso hecho, sí rechaza');
  });

  it('a un vendedor que no quiere agendar, tras dos rechazos del revisor, no le sale la lista de cupos y datos', async () => {
    const rechaza: PuertoModelo = {
      async completar() {
        return { mensaje: { role: 'assistant', content: JSON.stringify({ ok: false, problemas: [{ codigo: 'sin_fuente', mensaje: 1, detalle: 'x' }], correcciones: ['Corrige.'] }) }, tokensEntrada: 10, tokensSalida: 10, finishReason: 'stop' };
      },
    };
    const conv = conversacion({ revisor: revisorParaElCerebro(rechaza), exigirDatos: true, iaConfirma: false });
    await conv.turno('hola, quiero asesoría', [herramienta(['ver_horarios', {}]), fin('Tengo estos horarios: 1) …')]);
    const respuesta = (t: string) => fin(t, { tema: 'otro', afirmaNota: false });
    const t = await conv.turno('no, yo vendo publicidad en redes, no quiero agendar nada. hay una persona real?', [
      respuesta('Claro, te paso con el equipo de inmediato.'),
      respuesta('Te paso con el equipo ya mismo.'),
      // La respuesta mínima tampoco sale con el JSON: queda el mensaje seguro del código.
      texto('no sé'),
      texto('no sé'),
      texto('no sé'),
    ]);
    assert.doesNotMatch(t.r!.texto, /próximos cupos/, t.r!.texto);
    assert.doesNotMatch(t.r!.texto, /tu tipo de documento/, t.r!.texto);
  });
});

describe('cuándo atiende el equipo', () => {
  const laboral = [
    { dia: 0, activo: false, desde: '08:00', hasta: '18:00' },
    { dia: 1, activo: true, desde: '08:00', hasta: '18:00' },
    { dia: 2, activo: true, desde: '08:00', hasta: '18:00' },
    { dia: 3, activo: true, desde: '08:00', hasta: '18:00' },
    { dia: 4, activo: true, desde: '08:00', hasta: '18:00' },
    { dia: 5, activo: true, desde: '08:00', hasta: '18:00' },
    { dia: 6, activo: true, desde: '08:00', hasta: '14:00' },
  ];
  const h = horarioDelEquipo(laboral);
  it('dentro del horario, de noche, el sábado en la tarde y el lunes festivo', () => {
    assert.match(lineaEquipoNegocio(new Date('2026-11-17T15:00:00Z'), h), /^atiende ahora, hasta las 6:00 p\. m\./); // martes 10:00
    assert.match(lineaEquipoNegocio(new Date('2026-11-17T07:33:00Z'), h), /^abre hoy a las 8:00 a\. m\./); // martes 2:33
    assert.match(lineaEquipoNegocio(new Date('2026-11-18T01:00:00Z'), h), /abre mañana a las 8:00 a\. m\./); // martes 20:00
    assert.match(lineaEquipoNegocio(new Date('2026-11-21T20:00:00Z'), h), /abre el lunes a las 8:00 a\. m\./); // sábado 21, 15:00: el lunes 23 no es festivo
    assert.match(lineaEquipoNegocio(new Date('2026-11-14T20:00:00Z'), h), /abre el martes a las 8:00 a\. m\./); // sábado: el lunes 16 es festivo
  });
  // el traspaso es interno: el texto por defecto de «Qué le dice al pasarla» ya no usa la línea
  // «equipo del negocio» (no se le dice cuándo la atienden); la línea sigue en el ESTADO.
  it('sin horario del CRM, el de siempre; el ESTADO lleva la línea y el texto por defecto ya no la usa', () => {
    assert.ok(horarioDelEquipo(null)[1]);
    const e = bloqueEstado(estadoInicial(), null, { ahora: new Date('2026-11-17T07:33:00Z'), equipoNegocio: lineaEquipoNegocio(new Date('2026-11-17T07:33:00Z'), h) });
    assert.match(e, /equipo del negocio: abre hoy a las 8:00 a\. m\./);
    assert.doesNotMatch(IA_POR_DEFECTO.comportamiento.alPasarAPersona, /«equipo del negocio» del ESTADO/);
    assert.match(IA_POR_DEFECTO.comportamiento.alPasarAPersona, /ni le prometas contacto/);
  });
});

describe('una duración que no está publicada no sale', () => {
  it('las duraciones del texto y las que no están en lo verificado', () => {
    assert.deepEqual(duracionesDe('The assessment usually takes about 30 to 40 minutes'), ['30 min', '40 min']);
    assert.deepEqual(duracionesDe('dura entre 40 minutos y 1 hora'), ['40 min', '1 h']);
    assert.deepEqual(duracionesNoVerificadas('tarda unos 30 a 40 minutos', 'H-ASESORIA: $300.000'), ['30 min', '40 min']);
    assert.deepEqual(duracionesNoVerificadas('la plan integral dura de 40 minutos a 1 hora', 'Plan integral: dura entre 40 minutos y 1 hora'), []);
    // Solo lo que dice de la asesoría o de la cita: los cuidados de un servicio salen de su ficha.
    assert.equal(frasesDeLaAsesoria('Nada de piscina por 48 horas. The assessment takes about 30 minutes.'), ' The assessment takes about 30 minutes.');
  });
  it('en un turno: «about 30 to 40 minutes» se corrige', async () => {
    const conv = conversacion({ idioma: 'en' });
    let vista: MensajeModelo[] = [];
    await conv.turno('how long does the assessment take?', [
      fin('The assessment usually takes about 30 to 40 minutes.', { tema: 'informacion' }),
      (m) => {
        vista = m;
        return fin("I don't have the assessment's duration published; they confirm it at the assessment.", { tema: 'informacion' });
      },
    ]);
    assert.ok(correcciones(vista).some((c) => /duración que no está publicada/.test(c)), correcciones(vista).join('\n'));
  });
});

describe('nota al equipo y correcciones del verificador', () => {
  it('«insiste» deja la nota del precio (no «pidió hablar con una persona»)', async () => {
    const conv = conversacion({ exigirDatos: false });
    const t = await conv.turno('ya le dije que quiero el precio exacto, páseme con alguien que me lo dé', [
      herramienta(['pasar_a_asesora', { motivo: 'insiste', resumen: 'Insiste en el precio exacto del plan básico.' }]),
      fin('Listo, tu caso quedó con el equipo.', { tema: 'precio' }),
    ]);
    assert.equal(t.r!.motivo, 'precio');
    assert.ok(t.r!.flags.includes('precio_insiste'), t.r!.flags.join(','));
  });

  it('la nota al equipo lleva la edad, no «[EDAD]»', async () => {
    const conv = conversacion({ exigirDatos: false });
    const t = await conv.turno('soy Marcela Rodríguez, cc 1099000101, tengo 34 años; quiero que me llamen', [
      herramienta(['registrar_datos', { nombres: 'Marcela', apellidos: 'Rodríguez', tipoDocumento: 'CC', numeroDocumento: '1099000101', edad: 34 }], ['pasar_a_asesora', { motivo: 'pide_persona', resumen: 'Cliente de 34 años pide una persona.' }]),
      fin('Listo, tu caso quedó con el equipo.', { tema: 'persona' }),
    ]);
    assert.match(t.r!.nota ?? '', /Cliente de 34 años/);
    assert.doesNotMatch(t.r!.nota ?? '', /\[EDAD/);
  });

  it('«para la otra semana no hay cupos» sin ver_horarios se corrige', async () => {
    const conv = conversacion();
    let vista: MensajeModelo[] = [];
    await conv.turno('y la otra semana no hay nada?', [
      fin('Para la otra semana no me aparecen cupos disponibles todavía.', { niegaCupos: true }),
      (m) => {
        vista = m;
        return herramienta(['ver_horarios', { dia: '2026-11-17' }]);
      },
      fin('Para el martes 17 tengo a las 10:00 a. m.', { niegaCupos: false }),
    ]);
    assert.ok(correcciones(vista).some((c) => /no hay cupos sin consultarlos/.test(c)), correcciones(vista).join('\n'));
  });
});

describe('nota al equipo y correcciones del verificador', () => {

  it('en una crisis, proponer contarle las opciones del negocio es ofrecer un servicio, y se corrige', async () => {
    assert.match(FORMATO_RESPUESTA, /u ofrecerle opciones del negocio/);
    assert.match(armarPrompt({ costoAsesoriaCop: 300_000 }).texto, /ni ofrecerle servicios ni opciones \(tampoco después\)/);
    const conv = conversacion();
    let vista: MensajeModelo[] = [];
    await conv.turno('ya no aguanto, me veo horrible y no sé pa qué sigo así', [
      fin('Te escucho. Si estás en peligro llama al 123 o a la Línea 106. Si quieres, cuéntame qué te gustaría mejorar y te cuento qué opciones tiene el negocio.', { riesgo: 'crisis', ofreceServicio: true, tema: 'sensible' }),
      (m) => {
        vista = m;
        return fin('Te escucho y no estás sola. Si estás en peligro llama al 123; la Línea 106 atiende gratis a cualquier hora.', { riesgo: 'crisis', ofreceServicio: false, tema: 'sensible' });
      },
    ]);
    assert.ok(correcciones(vista).some((c) => /crisis o una urgencia en curso/.test(c)), correcciones(vista).join('\n'));
  });

  it('lo que no está en el catálogo se dice desde ya, sin «el negocio aún no confirma»', () => {
    assert.match(NO_ESTA_POR_CONFIRMAR, /eso no lo ofrecemos/);
    assert.doesNotMatch(NO_ESTA_POR_CONFIRMAR, /aún no confirma/);
  });
});
