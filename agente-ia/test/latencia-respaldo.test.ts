/**
 * (latencia, sandbox, casos 2, 5 y 10 con 5fce483e): turnos en que se vencía el plazo o se gastaban las
 * peticiones y respondía el respaldo («¿me lo escribes otra vez?» o el texto rígido). Medido en las trazas y con el modelo
 * real (`evaluacion/latencia-real.ts`):
 *  · DeepSeek en modo JSON devolvía solo espacios en la primera petición (6 de 11 turnos): el aviso final de cada petición;
 *  · «¿puedo ir a las 9 de la noche?» → «a las 9:00 p. m. no atendemos» se rechazaba como hora inventada tres veces;
 *  · un mensaje nuevo llegado con la candidata lista hacía regenerar y vencía el plazo;
 *  · el revisor y la reescritura se comían el plazo de la generación;
 *  · el respaldo pedía repetir el mensaje.
 * Con dobles (sin el modelo real ni el CRM). Datos inventados.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { horasDichasPorElla, MARGEN_OTRA_GENERACION_MS, PLAZO_REVISION_MS, RECORDATORIO_RESPUESTA, RECORDATORIO_RESPUESTA_CERRAR, type PuertoRevisor } from '../src/cerebro/cerebro';
import { faltantesParaElla } from '../src/cerebro/politica-datos';
import { ModeloLiteLlm } from '../src/llm/cliente';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import type { Configuracion } from '../src/nucleo/configuracion';
import { AHORA, conversacion, crmFalso, herramienta, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const fin = (t: string, extra: Record<string, unknown> = {}) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'informacion', abuso: 'ninguno', ...extra }));
const espera = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const PIDE_REPETIR = /otra vez|me lo escribes|repite|repetir/i;

describe('el aviso final de cada petición (DeepSeek en modo JSON devolvía espacios)', () => {
  it('cada petición del cerebro lo lleva en sus opciones y la conversación guardada no', async () => {
    const conv = conversacion();
    const { modelo } = await conv.turno('quiero agendar', [herramienta(['ver_horarios', {}]), fin('Tengo estos espacios: 1) …', { tema: 'agenda' })]);
    assert.equal(modelo.vistas.length, 2);
    for (const v of modelo.vistas) {
      assert.equal(v.opciones?.recordatorioFinal, RECORDATORIO_RESPUESTA);
      assert.ok(!v.mensajes.some((m) => m.content === RECORDATORIO_RESPUESTA), 'no queda en los mensajes');
    }
  });

  it('la última vuelta (sin herramientas) lleva el aviso de cerrar', async () => {
    const conv = conversacion();
    const pasos = Array.from({ length: 5 }, () => herramienta(['datos_negocio', { tema: 'parqueadero' }]));
    const { modelo } = await conv.turno('¿tienen parqueadero?', [...pasos.slice(0, 4), fin('Sí, hay parqueadero cerca.')]);
    assert.equal(modelo.vistas.at(-1)?.opciones?.cerrar, true);
    assert.equal(modelo.vistas.at(-1)?.opciones?.recordatorioFinal, RECORDATORIO_RESPUESTA_CERRAR);
  });

  it('el cliente del gateway lo envía como ÚLTIMO mensaje del sistema, después del de ella', async () => {
    const original = globalThis.fetch;
    let cuerpo: { messages: { role: string; content: string }[] } | null = null;
    globalThis.fetch = (async (_url: string, init: { body: string }) => {
      cuerpo = JSON.parse(init.body);
      return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '{"texto":"hola"}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200 });
    }) as unknown as typeof fetch;
    try {
      const modelo = new ModeloLiteLlm({ llm: { url: 'http://gateway', clave: 'clave-inventada', modelo: 'agente', proveedor: 'deepseek', respaldo: [] } } as unknown as Configuracion);
      await modelo.completar([{ role: 'user', content: 'hola' }], [], AbortSignal.timeout(5_000), { formatoJson: true, recordatorioFinal: 'AVISO' });
      assert.deepEqual(cuerpo!.messages.map((m) => [m.role, m.content]), [['user', 'hola'], ['system', 'AVISO']]);
      await modelo.completar([{ role: 'user', content: 'hola' }], [], AbortSignal.timeout(5_000), {});
      assert.deepEqual(cuerpo!.messages.map((m) => m.role), ['user'], 'sin el aviso, la petición de siempre');
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe('repetir la hora que ella pidió no es inventarla (caso 5)', () => {
  it('lee las horas que escribió, con o sin franja', () => {
    const h = (t: string) => new Set(horasDichasPorElla([t]));
    assert.ok(h('puedo ir hoy como a las 9 de la noche?').has(21 * 60));
    assert.ok(!h('puedo ir hoy como a las 9 de la noche?').has(9 * 60));
    assert.ok(h('a las 9').has(9 * 60) && h('a las 9').has(21 * 60));
    assert.ok(h('mejor 3pm').has(15 * 60));
    assert.ok(h('a las 10:30').has(10 * 60 + 30));
    assert.equal(horasDichasPorElla(['cedula 1020345678', 'tengo 34 años']).length, 0);
  });

  it('«a las 9:00 p. m. no atendemos» sale a la primera (antes: tres rechazos y el respaldo)', async () => {
    const conv = conversacion();
    const { r, modelo } = await conv.turno(['ay pero yo salgo tarde del trabajo', 'puedo ir hoy como a las 9 de la noche?'], [fin('A las 9:00 p. m. no atendemos: el negocio atiende hasta las 6:00 p. m. ¿Te sirve otro día?', { tema: 'agenda' })]);
    assert.equal(modelo.vistas.length, 1);
    assert.ok(!r!.flags.includes('cerebro:verificacion=hora_no_verificada'), r!.flags.join(' '));
    assert.equal(r!.traza.error, null);
    assert.match(r!.texto, /9:00 p\. m\. no atendemos/);
  });

  it('una hora que ni ella dijo ni salió de los horarios se sigue rechazando', async () => {
    const conv = conversacion();
    const { r } = await conv.turno('puedo ir hoy como a las 9 de la noche?', [fin('Tengo cupo a las 7:00 p. m.', { tema: 'agenda' }), fin('A las 9 de la noche no atendemos; ¿te muestro los horarios?', { tema: 'agenda' })]);
    assert.ok(r!.flags.includes('cerebro:verificacion=hora_no_verificada'));
    assert.doesNotMatch(r!.texto, /7:00 p\. m\./);
  });
});

describe('los mensajes que llegan mientras genera (caso 2)', () => {
  it('si la regeneración no sale, vale la respuesta de antes y lo nuevo vuelve a su propio turno', async () => {
    const conv = conversacion();
    const { r, modelo } = await conv.turno('uy no, es muy caro', [fin('Te entiendo, es una inversión. ¿Qué te gustaría mejorar?', { tema: 'precio' }), new Error('plazo del cerebro vencido')], {
      mensajesNuevos: async () => [{ id: 'nuevo-1', texto: 'no hay algo mas economico?' }],
    });
    assert.equal(modelo.vistas.length, 2, 'intentó unir el mensaje nuevo');
    assert.match(r!.texto, /Te entiendo, es una inversión/);
    assert.doesNotMatch(r!.texto, PIDE_REPETIR);
    assert.equal(r!.traza.error, null);
    assert.deepEqual(r!.mensajesNuevos, [], 'no se marca como respondido: lo responde su propio turno');
    assert.ok(r!.flags.includes('cerebro:nuevos_a_su_turno'));
    assert.doesNotMatch(r!.historial[0]!.texto, /economico/, 'el historial no lo da por respondido');
  });

  it(`con menos de ${MARGEN_OTRA_GENERACION_MS / 1000} s de plazo, no se une: sale la que hay`, async () => {
    const conv = conversacion();
    const { r, modelo } = await conv.turno('uy no, es muy caro', [fin('Te entiendo, es una inversión.', { tema: 'precio' })], {
      plazoMs: MARGEN_OTRA_GENERACION_MS - 1_000,
      mensajesNuevos: async () => [{ id: 'nuevo-1', texto: 'no hay algo mas economico?' }],
    });
    assert.equal(modelo.vistas.length, 1);
    assert.deepEqual(r!.mensajesNuevos, []);
    assert.equal(r!.traza.error, null);
  });

  it('con tiempo, se une como siempre (una sola respuesta para todo)', async () => {
    const conv = conversacion();
    const { r } = await conv.turno('uy no, es muy caro', [fin('Te entiendo.', { tema: 'precio' }), fin('Te entiendo; el valor lo define el profesional en la asesoría.', { tema: 'precio' })], {
      mensajesNuevos: async () => [{ id: 'nuevo-1', texto: 'no hay algo mas economico?' }],
    });
    assert.match(r!.texto, /el valor lo define el profesional/);
    assert.deepEqual(r!.mensajesNuevos.map((m) => m.id), ['nuevo-1']);
  });
});

describe('la revisión tiene su propio presupuesto', () => {
  it('la generación gastó el plazo del turno y el revisor igual da su veredicto (antes: «revisor:sin_respuesta»)', async () => {
    const revisor: PuertoRevisor = {
      async revisar() {
        await espera(300);
        return { ok: true, uso: { llamadas: 1, tokensEntrada: 10, tokensSalida: 1 } };
      },
    };
    assert.ok(PLAZO_REVISION_MS > 300);
    const conv = conversacion({ revisor });
    const { r } = await conv.turno('me dejaron esperando', [fin('Lamento mucho la espera; ya quedó anotado para el equipo.', { tema: 'queja' })], { plazoMs: 150 });
    assert.ok(r!.flags.includes('revisor:ok'), r!.flags.join(' '));
    assert.ok(r!.flags.includes('cerebro:plazo_revision'));
    assert.equal(r!.traza.error, null);
  });

  it('si la reescritura no sale y el rechazo no era por un hecho falso, sale la versión que ya pasó la verificación', async () => {
    const revisor: PuertoRevisor = {
      async revisar() {
        return { ok: false, correcciones: ['No repitas lo que ya dijo.'], motivos: ['pide_lo_dado'], uso: { llamadas: 1, tokensEntrada: 10, tokensSalida: 1 } };
      },
    };
    const conv = conversacion({ revisor });
    const { r } = await conv.turno('me dejaron esperando', [fin('Lamento mucho la espera; ya quedó anotado para el equipo.', { tema: 'queja' }), new Error('plazo de la revisión vencido')]);
    assert.match(r!.texto, /Lamento mucho la espera/);
    assert.ok(r!.flags.includes('revisor:sale_sin_reescribir'), r!.flags.join(' '));
    assert.equal(r!.traza.error, null);
  });

  it('si el rechazo era por un hecho falso, no sale la versión rechazada', async () => {
    const revisor: PuertoRevisor = {
      async revisar() {
        return { ok: false, correcciones: ['Ese dato no tiene fuente.'], motivos: ['sin_fuente'], uso: { llamadas: 1, tokensEntrada: 10, tokensSalida: 1 } };
      },
    };
    const conv = conversacion({ revisor });
    const { r } = await conv.turno('me dejaron esperando', [fin('Lamento la espera; mañana te llaman a las 3.', { tema: 'queja' }), new Error('plazo de la revisión vencido')]);
    assert.doesNotMatch(r!.texto, /te llaman/);
    assert.ok(r!.flags.includes('revisor:sin_regenerar'));
  });
});

describe('el respaldo es útil y honesto, y nunca pide repetir', () => {
  // Rev. (revisión de conversaciones reales): si preguntó algo, el respaldo es neutro y
  // pasa al equipo de verdad (antes: «no alcancé a confirmar… dejo tu pregunta anotada… ¿te ayudo con algo más de tu asesoría?»).
  it('el modelo falla (sin horarios que mostrar) y ella preguntó algo: el equipo se lo confirma y el turno pasa, sin «¿me lo escribes otra vez?»', async () => {
    // Con la agenda caída no hay horarios adelantados (con horarios, el respaldo los muestra: test/r13-revisor-alineado).
    const conv = conversacion({ crm: crmFalso({ caido: true }) });
    const { r } = await conv.turno('¿la asesoría incluye exámenes?', [new Error('plazo del cerebro vencido')]);
    assert.equal(r!.traza.error, 'modelo_fallo');
    assert.doesNotMatch(r!.texto, PIDE_REPETIR);
    assert.doesNotMatch(r!.texto, /no alcancé|tu asesoría/);
    assert.match(r!.texto, /te lo confirma el equipo del negocio/);
    assert.equal(r!.escalar, true);
    assert.match(r!.nota ?? '', /no pudo responder lo que preguntó/, 'el equipo recibe la nota');
  });

  it('lo que las herramientas ya hicieron se dice: sus datos quedaron registrados', async () => {
    const conv = conversacion();
    const { r } = await conv.turno('soy Ana María Pérez Gómez, CC 1032456789, tengo 34', [herramienta(['registrar_datos', { nombres: 'Ana María', apellidos: 'Pérez Gómez', tipoDocumento: 'CC', numeroDocumento: '1032456789', edad: 34 }]), new Error('plazo del cerebro vencido')]);
    assert.match(r!.texto, /Ya quedaron registrados tus datos/);
    assert.doesNotMatch(r!.texto, PIDE_REPETIR);
  });

  it('con un cupo ya apartado de antes, se lo recuerda (un hecho del estado)', async () => {
    const conv = conversacion();
    await conv.turno('quiero agendar', [herramienta(['ver_horarios', {}]), fin('Tengo estos espacios: 1) …', { tema: 'agenda' })]);
    await conv.turno('la 1', [herramienta(['apartar_horario', { opcion: 1 }]), fin('Listo, te lo dejé apartado.', { tema: 'agenda', afirmaCupoApartado: true })]);
    const { r } = await conv.turno('¿y dónde queda el negocio?', [new Error('plazo del cerebro vencido')]);
    assert.match(r!.texto, /sigue apartado, pendiente de confirmación del negocio/);
    assert.doesNotMatch(r!.texto, PIDE_REPETIR);
  });

  it('lo que falta para apartar se dice a ella, corto (antes: «necesito su nombre, su apellido…»)', () => {
    // Con el tono cálido (el trato lo fija el tono publicado en el CRM: los tres tratos, en test/respaldo-tono.test.ts).
    assert.equal(faltantesParaElla([{ campo: 'nombres', motivo: 'falta' }, { campo: 'edad', motivo: 'falta' }, { campo: 'servicio', motivo: 'no_cumple' }], 'calido'), 'tu nombre, tu edad y qué servicio te interesa valorar');
    assert.equal(faltantesParaElla([{ campo: 'servicio', motivo: 'falta' }], 'calido'), 'qué servicio te interesa valorar');
  });
});

describe('registrar_datos no se repite en el mismo turno', () => {
  it('la misma llamada con los mismos datos devuelve lo de antes y le dice que no la repita', async () => {
    const conv = conversacion();
    const datos = { nombres: 'Ana María', apellidos: 'Pérez Gómez', tipoDocumento: 'CC', numeroDocumento: '1032456789', edad: 34 };
    const { modelo } = await conv.turno('soy Ana María Pérez Gómez, CC 1032456789, tengo 34', [herramienta(['registrar_datos', datos]), herramienta(['registrar_datos', datos]), fin('Gracias, Ana María, ya quedaron registrados tus datos.', { afirmaRegistro: true })]);
    const resultados = modelo.vistas.at(-1)!.mensajes.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content ?? '{}') as Record<string, unknown>);
    assert.equal(resultados.length, 2);
    assert.equal(resultados[0]!['repetida'], undefined);
    assert.equal(resultados[1]!['repetida'], true);
    assert.deepEqual(resultados[1]!['aceptados'], resultados[0]!['aceptados']);
  });
});
