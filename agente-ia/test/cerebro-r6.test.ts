/**
 * R6 (r4/verificador-r6.md): el cerebro con herramientas y el revisor, con las conversaciones de la
 * prueba en vivo que los dio por no aptos (C02, C03, C05, C08, C10, C20, C25, C26, C28, C30, C31…), reproducidas con
 * modelos falsos. Cada prueba falla con el código de la punta de `jonathan` y pasa con las correcciones.
 * Todo sintético: nombres, documentos y edades inventados.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { CerebroHerramientas, type PuertoRevisor } from '../src/cerebro/cerebro';
import { ModeloConTopeDiario, TopeDiarioAlcanzado } from '../src/cerebro/consumo-modelo';
import { MemoriaEstadoCerebro, MemoriaMensajesCerebro } from '../src/cerebro/estado';
import { servicioDeLaBusqueda } from '../src/cerebro/herramientas';
import { crearCerebroHerramientas } from '../src/cerebro/proveedor';
import { seudonimizaEncendido, taparIdentificadores, valorDelMarcador } from '../src/cerebro/seudonimiza';
import { noSeRealizaEn } from '../src/conocimiento/catalogo';
import { documentoAnclado } from '../src/llm/extractor-agenda';
import { MemoriaHistorial } from '../src/llm/historial';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { normalizar } from '../src/motor/salida';
import { revisorParaElCerebro } from '../src/revisor/cerebro';
import { sinLosDatosDelResumen } from '../src/turnos/casos-turno';
import { cuandoEscribeUnaPersona, sinPromesaInmediata } from '../src/turnos/horario';
import { redisEnMemoria } from './apoyo';
import { AHORA, CONTEXTO, conversacion, crmFalso, herramienta, modeloGuion, modeloRevisorRealista, resultadoDe, texto, type Paso } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

/** Sábado, 3:00 p. m. de la ciudad del negocio: el negocio ya cerró y el lunes 16 es festivo (abre el martes). */
const SABADO = new Date('2026-11-14T20:00:00Z');
const tres = (t: string): Paso[] => [texto(t), texto(t), texto(t)];
const estadoVisto = (vistas: { mensajes: { role: string; content: string | null }[] }[]) => vistas[0]!.mensajes.find((m) => m.role === 'system' && m.content?.startsWith('ESTADO'))!.content!;

describe('R6 · H1: el revisor no rechaza por un servicio que no hace falta ni por datos de turnos anteriores', () => {
  it('la conversación del arnés (revisor real, modelo realista): ningún turno sale con el texto fijo y la cita se confirma', async () => {
    const revisor = modeloRevisorRealista();
    const c = conversacion({ revisor: revisorParaElCerebro(revisor) });
    const t1 = await c.turno('quiero agendar una asesoria para plan premium', [herramienta(['ver_horarios', {}]), ...tres('Tengo estos horarios para tu asesoría. ¿Cuál prefieres?')]);
    const t2 = await c.turno('la segunda', [herramienta(['apartar_horario', { opcion: 2 }]), ...tres('Listo, te separé ese horario 🌸 ¿Me compartes tu nombre completo, tu tipo y número de documento y tu edad?')]);
    const t3 = await c.turno('Ana Torres Gil', [herramienta(['registrar_datos', { nombres: 'Ana', apellidos: 'Torres Gil' }]), ...tres('Gracias, Ana 🌸 Ahora me falta tu tipo y número de documento y tu edad.')]);
    const vistasAntes = revisor.vistas.length;
    const t4 = await c.turno('cedula 1032456789', [herramienta(['registrar_datos', { tipoDocumento: 'CC', numeroDocumento: '1032456789' }]), ...tres('Perfecto 🌸 ¿Y cuántos años tienes?')]);
    // El nombre y el apellido se dieron en el turno anterior: el revisor no los da por faltantes. (Datos para agendar): el
    // servicio sí cuenta (ver_horarios se llamó sin él).
    assert.deepEqual(revisor.vistas[vistasAntes]!.faltanSegunElTexto, ['edad', 'servicio']);
    const t5 = await c.turno('tengo 29 años', [herramienta(['registrar_datos', { edad: 29 }]), ...tres('Gracias, Ana 🌸')]);
    const t6 = await c.turno('sí', [herramienta(['confirmar_cita', {}]), ...tres('¡Listo! 🌸')]);
    for (const [i, t] of [t1, t2, t3, t4, t5, t6].entries()) {
      assert.ok(t.r, `turno ${i + 1}`);
      assert.ok(t.r.flags.includes('revisor:ok'), `turno ${i + 1}: ${t.r.flags.join(',')} | ${t.r.texto}`);
      assert.doesNotMatch(t.r.texto, /Perdona, quiero entenderte bien|Para dejar tu cita agendada me falta/, `turno ${i + 1}`);
    }
    assert.ok(revisor.vistas.every((v) => !v.faltanSegunElTexto.includes('horario')), 'el horario no es un dato que se pida (es el cupo)');
    assert.match(t5.r!.texto, /a nombre de Ana Torres Gil, CC 1032456789, 29 años/);
    assert.equal(c.crm.llamadas.confirmar.length, 1);
    assert.equal(t6.r!.motivo, 'agenda_ia_confirmada');
    // H14: las llamadas del revisor cuentan en el turno.
    assert.ok(t4.r!.llamadas >= 3, `llamadas: ${t4.r!.llamadas}`);
  });

  it('H14: por qué rechazó el revisor queda en las marcas del turno (códigos, sin textos de ella)', async () => {
    const c = conversacion({ revisor: revisorParaElCerebro(modeloRevisorRealista()) });
    await c.turno('quiero agendar', [herramienta(['ver_horarios', {}]), ...tres('Tengo estos horarios. ¿Cuál prefieres?')]);
    await c.turno('la primera. Me llamo Laura Gómez', [herramienta(['apartar_horario', { opcion: 1 }], ['registrar_datos', { nombres: 'Laura', apellidos: 'Gómez' }]), ...tres('Te separo hoy a las 2:00 p. m. 🌸 ¿Me compartes tu tipo y número de documento y tu edad?')]);
    const t = await c.turno('cc 52323819', [
      herramienta(['registrar_datos', { tipoDocumento: 'CC', numeroDocumento: '52323819' }]),
      texto('Gracias 🌸 ¿Me compartes tu nombre y tu edad?'),
      texto('Gracias 🌸 ¿Cuántos años tienes?'),
    ]);
    assert.ok(t.r);
    assert.ok(t.r.flags.includes('revisor:regenerada'), t.r.flags.join(','));
    assert.ok(t.r.flags.some((f) => /^revisor:rechazo=1:pide_lo_dado/.test(f)), t.r.flags.join(','));
    assert.ok(!t.r.flags.some((f) => f.includes('52323819') || f.includes('Laura')));
  });

  it('buscar_servicio con varios resultados: queda el que nombra lo que buscó o, si ninguno, su palabra', async () => {
    assert.equal(servicioDeLaBusqueda('plan premium', [{ nombre: 'Plan premium (plan premium)' }, { nombre: 'Complementos' }], null), 'Plan premium (plan premium)');
    assert.equal(servicioDeLaBusqueda('garantÃ­a', [{ nombre: 'Plan total' }, { nombre: 'Complementos' }], null), 'garantÃ­a');
    assert.equal(servicioDeLaBusqueda('garantÃ­a', [{ nombre: 'Plan total' }, { nombre: 'Complementos' }], 'Plan total'), 'Plan total');
    assert.equal(servicioDeLaBusqueda('plan premium', [{ nombre: 'Plan premium' }], null), 'Plan premium');
    const crm = Object.assign(crmFalso(), {
      agenteCatalogoBuscar: async () => ({ resultados: [{ nombre: 'Plan total', resumen: 'Plan integral.', precioDecible: null }, { nombre: 'Complementos', resumen: 'Estimulan el colágeno.', precioDecible: null }] }),
    });
    const c = conversacion({ crm });
    await c.turno('tengo garantÃ­a en la cara', [herramienta(['buscar_servicio', { consulta: 'garantÃ­a' }]), texto('Para la garantÃ­a hay Plan total y complementos 🌸 ¿Te ayudo a agendar tu asesoría?')]);
    const t = await c.turno('sí, quiero agendar', [herramienta(['ver_horarios', {}]), texto('Tengo estos horarios. ¿Cuál prefieres?')]);
    assert.match(estadoVisto(t.modelo.vistas), /servicio: garantÃ­a/);
    // El modelo también puede decirlo al pedir los horarios (como ella lo dijo).
    const c2 = conversacion();
    await c2.turno('quiero asesoría para plan premium', [herramienta(['ver_horarios', { servicio: 'plan premium' }]), texto('Tengo estos horarios. ¿Cuál prefieres?')]);
    await c2.turno('la primera', [herramienta(['apartar_horario', { opcion: 1 }]), texto('Listo 🌸 ¿Me compartes tus datos?')]);
    assert.equal(c2.crm.llamadas.apartar[0]!.servicio, 'plan premium');
  });
});

describe('R6 · H2: la verificación de salida regenera; nada de textos fijos fuera de contexto ni marcas falsas', () => {


});

describe('R6 · H3: los datos se registran con lo que escribió en cualquier turno; nunca un bucle', () => {
  it('C02: «CC 52987123» en el primer mensaje, el tipo registrado en el turno siguiente', async () => {
    const c = conversacion();
    await c.turno('hola quiero cita de asesoria para rellenos de labios el martes en la tarde, soy Carolina Ortiz Vela, CC 52987123, tengo 29 años', [
      herramienta(['ver_horarios', {}], ['registrar_datos', { nombres: 'Carolina', apellidos: 'Ortiz Vela', numeroDocumento: '52987123', edad: 29 }]),
      texto('¡Hola, Carolina! 🌸 Tengo estos horarios para tu asesoría. ¿Cuál prefieres?'),
    ]);
    const t = await c.turno('la primera', [herramienta(['apartar_horario', { opcion: 1 }], ['registrar_datos', { tipoDocumento: 'CC' }]), texto('Listo, Carolina 🌸')]);
    const reg = resultadoDe(t.modelo.vistas, 'registrar_datos') as { aceptados: string[]; faltan: string[] };
    // el código ya leyó «CC» en el primer mensaje (antes el tipo quedaba para el turno siguiente): aquí no hay nada nuevo.
    assert.deepEqual(reg.aceptados, []);
    assert.deepEqual(reg.faltan, []);
    assert.match(t.r!.texto, /a nombre de Carolina Ortiz Vela, CC 52987123, 29 años/);
    assert.doesNotMatch(t.r!.texto, /me falta tu tipo de documento/);
  });

  it('C03: «ceduala 1018234567 y tengo 27» (la cédula mal escrita)', async () => {
    const c = conversacion();
    await c.turno('ola buenas q tal, kiero una cita pa el cuello', [texto('¡Hola! 🌸 ¿Te ayudo a agendar tu asesoría?')]);
    await c.turno('me yamo Yesica Paola Murcia', [herramienta(['registrar_datos', { nombres: 'Yesica Paola', apellidos: 'Murcia' }], ['ver_horarios', {}]), texto('Gracias, Yesica 🌸 Tengo estos horarios. ¿Cuál prefieres?')]);
    const t = await c.turno('ceduala 1018234567 y tengo 27', [herramienta(['registrar_datos', { tipoDocumento: 'CC', numeroDocumento: '1018234567', edad: 27 }]), texto('Gracias, Yesica 🌸 ¿Cuál de los horarios prefieres?')]);
    const reg = resultadoDe(t.modelo.vistas, 'registrar_datos') as { aceptados: string[]; rechazados: unknown[] };
    assert.deepEqual(reg.aceptados, ['tipoDocumento', 'numeroDocumento', 'edad']);
    assert.deepEqual(reg.rechazados, []);
  });

  it('C20: «Sara Milena Quintero López 1032998877» → «29» → «es cédula» → «si»: registrado y confirmado, sin pedirlo otra vez', async () => {
    const c = conversacion();
    await c.turno('hola quiero asesoria de plan premium', [herramienta(['ver_horarios', {}]), texto('Con gusto 🌸 Tengo estos horarios para tu asesoría. ¿Cuál prefieres?')]);
    await c.turno('la segunda', [herramienta(['apartar_horario', { opcion: 2 }]), texto('Te separo ese horario 🌸 ¿Me compartes tu nombre completo, tu tipo y número de documento y tu edad?')]);
    // Como en vivo: el modelo registra el nombre pero no el número.
    await c.turno('Sara Milena Quintero López 1032998877', [herramienta(['registrar_datos', { nombres: 'Sara Milena', apellidos: 'Quintero López' }]), texto('Gracias, Sara 🌸 ¿Me compartes tu tipo y número de documento y tu edad?')]);
    await c.turno('29', [herramienta(['registrar_datos', { edad: 29 }]), texto('Gracias 🌸 ¿Y tu tipo de documento?')]);
    const t = await c.turno('es cédula', [herramienta(['registrar_datos', { tipoDocumento: 'CC', numeroDocumento: '1032998877' }]), texto('Perfecto, Sara 🌸')]);
    const reg = resultadoDe(t.modelo.vistas, 'registrar_datos') as { aceptados: string[]; rechazados: unknown[] };
    assert.deepEqual(reg.aceptados, ['tipoDocumento', 'numeroDocumento']);
    assert.match(t.r!.texto, /a nombre de Sara Milena Quintero López, CC 1032998877, 29 años/);
    const si = await c.turno('si', [herramienta(['confirmar_cita', {}]), texto('¡Listo! 🌸')]);
    assert.equal(si.r!.motivo, 'agenda_ia_confirmada');
    // Al confirmar, lo escrito en claro se olvida (como los valores).
    assert.ok(!c.guardado().includes('1032998877'), 'nada en claro en Redis tras confirmar');
  });


  it('el anclaje: la cédula mal escrita y el número suelto tras el nombre cuando se le pidió el documento', () => {
    assert.equal(documentoAnclado(normalizar('ceduala 1018234567 y tengo 27'), '1018234567'), true);
    assert.equal(documentoAnclado(normalizar('Sara Milena Quintero López 1032998877'), '1032998877', { pidioDocumento: true }), true);
    assert.equal(documentoAnclado(normalizar('Sara Milena Quintero López 1032998877'), '1032998877'), false, 'sin pedirlo, no');
    assert.equal(documentoAnclado(normalizar('mi mamá 1032998877'), '1032998877', { pidioDocumento: true }), false, 'de otra persona, no');
  });
});

describe('R6 · H4: apartar_horario solo con horarios que ella ya vio', () => {
  it('C20: «la segunda» sin lista previa no aparta: se le muestran los horarios y elige después', async () => {
    const c = conversacion();
    // sin pedir agendar (si lo pide, la comprobación suave le hace mostrar los horarios adelantados).
    await c.turno('hola, info de plan premium', [texto('¡Hola! 🌸 ¿Quieres que te muestre los horarios disponibles?')]);
    const t = await c.turno('la segunda', [herramienta(['ver_horarios', {}], ['apartar_horario', { opcion: 2 }]), texto('Estos son los horarios 🌸')]);
    const ap = resultadoDe(t.modelo.vistas, 'apartar_horario') as { ok: boolean; motivo: string };
    assert.equal(ap.ok, false);
    assert.match(ap.motivo, /todavía no ha visto/);
    assert.equal(c.crm.llamadas.apartar.length, 0);
    assert.ok(!t.r!.flags.includes('agenda_ia:apartada'));
    // Ya los vio: ahora sí.
    await c.turno('la segunda', [herramienta(['apartar_horario', { opcion: 2 }]), texto('Listo 🌸 ¿Me compartes tus datos?')]);
    assert.equal(c.crm.llamadas.apartar.length, 1);
    assert.equal(c.crm.llamadas.apartar[0]!.inicio, '2026-11-13T09:00:00-05:00');
  });
});

/** Una base falsa con la fila del día de `consumo_llm` (las dos sentencias de consumo.ts). */
function baseFalsa() {
  const fila = { reservados: 0, entrada: 0, salida: 0, llamadas: 0 };
  return {
    fila,
    async query(sql: string, params: unknown[] = []) {
      if (/INSERT INTO consumo_llm/.test(sql)) {
        const [tokens, tope] = params as [number, number];
        if (fila.entrada + fila.salida + fila.reservados + tokens > tope) return { rows: [] };
        fila.reservados += tokens;
        return { rows: [{ dia: '2026-11-12' }] };
      }
      if (/UPDATE consumo_llm/.test(sql)) {
        const [, reserva, llamadas, entrada, salida] = params as [string, number, number, number, number];
        fila.reservados = Math.max(0, fila.reservados - reserva);
        fila.llamadas += llamadas;
        fila.entrada += entrada;
        fila.salida += salida;
      }
      return { rows: [] };
    },
  };
}

describe('R6 · H5: el cerebro y el revisor cuentan en el tope diario (consumo_llm)', () => {
  it('cada petición del cerebro y del revisor aparta y anota sus tokens; con el tope alcanzado no llama', async () => {
    const db = baseFalsa();
    const redis = redisEnMemoria();
    const memoria = new MemoriaHistorial(redis, { warn: () => undefined });
    // R10 (F3): la respuesta final en el JSON que se exige (en texto plano se pediría otra vez: una llamada más).
    const guion = modeloGuion([herramienta(['datos_negocio', { tema: 'direccion' }]), texto(JSON.stringify({ texto: 'Estamos en la Cl. 1 # 2-3, Centro 🌸', afirmaciones: [{ tipo: 'direccion', valor: 'Cl. 1 # 2-3', fuente: 'datos_negocio' }], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'queja' }))]);
    const revisorModelo = modeloRevisorRealista();
    const cerebro = new CerebroHerramientas({
      modelo: new ModeloConTopeDiario(guion, db as never, 1_000_000, { reserva: 5_000 }),
      crm: crmFalso(),
      estado: new MemoriaEstadoCerebro(redis),
      memoria,
      mensajes: new MemoriaMensajesCerebro(redis),
      revisor: revisorParaElCerebro(new ModeloConTopeDiario(revisorModelo, db as never, 1_000_000, { reserva: 5_000 })),
    });
    const r = await cerebro.turno({ conversacionId: '7', mensajes: ['¿dónde quedan?'], historial: [], contexto: CONTEXTO, ahora: AHORA, primerMensaje: false });
    assert.ok(r);
    assert.equal(db.fila.llamadas, 3, 'dos del cerebro y una del revisor');
    assert.equal(r.llamadas, 3);
    assert.equal(db.fila.entrada, r.tokensEntrada);
    assert.equal(db.fila.salida, r.tokensSalida);
    assert.equal(db.fila.reservados, 0, 'lo apartado se liquida');
    // Con el tope alcanzado: no llama al modelo y el cerebro deja el turno al camino actual (que pasa a personas).
    const sinCupo = baseFalsa();
    sinCupo.fila.entrada = 10;
    const otro = modeloGuion([texto('no debería llamarse')]);
    const cerrado = new ModeloConTopeDiario(otro, sinCupo as never, 10, { reserva: 5_000 });
    await assert.rejects(cerrado.completar([], [], new AbortController().signal), TopeDiarioAlcanzado);
    const conTope = new CerebroHerramientas({ modelo: new ModeloConTopeDiario(otro, sinCupo as never, 10, {}), crm: crmFalso(), estado: new MemoriaEstadoCerebro(redis), memoria });
    assert.equal(await conTope.turno({ conversacionId: '8', mensajes: ['hola'], historial: [], contexto: CONTEXTO, ahora: AHORA }), null);
    assert.equal(otro.vistas.length, 0);
  });

  it('la fábrica de producción lo engancha (cerebro y revisor)', async () => {
    const db = baseFalsa();
    const redis = redisEnMemoria();
    const historial = new MemoriaHistorial(redis, { warn: () => undefined });
    const modelo = modeloGuion([texto(JSON.stringify({ texto: '¡Hola! 🌸 ¿En qué te ayudo?', afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'persona' })), { mensaje: { role: 'assistant', content: '{"ok": true}' }, tokensEntrada: 10, tokensSalida: 2, finishReason: 'stop' }]);
    // R7: el revisor ligero va encendido por defecto (un «hola» no llama al modelo revisor); aquí, apagado, para medir los dos.
    const cerebro = crearCerebroHerramientas({ AGENTE_CEREBRO: 'herramientas', AGENTE_REVISOR: 'encendido', AGENTE_REVISOR_LIGERO: 'apagado' }, { modelo, crm: crmFalso(), historial, consumo: { db: db as never, tokensDia: 1_000_000 } });
    assert.ok(cerebro);
    const r = await cerebro.turno({ conversacionId: '9', mensajes: ['hola'], historial: [], contexto: CONTEXTO, ahora: AHORA, primerMensaje: false });
    assert.ok(r);
    assert.equal(db.fila.llamadas, 2, 'el cerebro y el revisor, en consumo_llm');
  });
});

describe('R6 · H6: lo que el negocio no hace no se agenda', () => {
});

describe('R6 · H7 y H18: el traspaso sale en un solo mensaje coherente; con salud fuera del horario, urgencias', () => {

  // R11c Q2 (V04): la línea de urgencias ya no reemplaza al día: fuera de horario se dice siempre cuándo escribe una persona.
});

describe('R6 · medios: resumen único, inglés, ráfaga', () => {

  it('H10 (C04): en inglés, el resumen y la confirmación en inglés (y a la base sin sus datos)', async () => {
    const c = conversacion({ idioma: 'en' });
    await c.turno("Hi! I'd like to book a consultation for plan premium please", [herramienta(['ver_horarios', {}]), texto('Sure 🌸 Here are the available times. Which one works for you?')]);
    const t = await c.turno("the first one. My name is Emily Carter Smith, passport AB1234567, I'm 41 years old", [
      herramienta(['apartar_horario', { opcion: 1 }], ['registrar_datos', { nombres: 'Emily', apellidos: 'Carter Smith', tipoDocumento: 'PA', numeroDocumento: 'AB1234567', edad: 41 }]),
      texto('Thank you, Emily 🌸'),
    ]);
    const r = t.r!.texto;
    assert.match(r, /for Emily Carter Smith, PA AB1234567, 41 years old/);
    assert.match(r, /Shall I book it\?/);
    assert.doesNotMatch(r, /Te confirmo|La dejo agendada/);
    assert.ok(!sinLosDatosDelResumen(r).includes('AB1234567'), 'a la base va sin la cláusula de los datos');
    const si = await c.turno('yes', [herramienta(['confirmar_cita', {}]), texto('Done 🌸 Your assessment is booked for today at 2:00 p.m.')]);
    assert.equal(si.r!.motivo, 'agenda_ia_confirmada');
    assert.doesNotMatch(si.r!.texto, /quedó agendada/);
  });

  it('H12 (C31): lo que llega mientras se genera responde en la misma respuesta (no un «Perdona» aparte)', async () => {
    const c = conversacion({ revisor: { revisar: async (m) => (/40/.test(m.tramoActual.join(' ')) ? { ok: true } : { ok: false, correcciones: ['Falta algo.'] }) } });
    await c.turno('buenas quiero cita para asesoria de manchas', [herramienta(['ver_horarios', {}]), texto('Tengo estos horarios para tu asesoría. ¿Cuál prefieres?')]);
    let vistas = 0;
    const t = await c.turno('me llamo Elena Carolina Peña Ruiz', [...tres('Gracias, Elena 🌸'), texto('Gracias, Elena 🌸 ¿Cuál de los horarios prefieres?')], {
      mensajesNuevos: async () => (++vistas >= 2 ? [{ id: '2', texto: 'cc 52445566 y tengo 40' }] : []),
    });
    assert.ok(t.r);
    assert.doesNotMatch(t.r.texto, /Perdona, quiero entenderte bien/);
    assert.deepEqual(t.r.mensajesNuevos.map((m) => m.id), ['2']);
    assert.ok(t.r.flags.includes('cerebro:mensajes_nuevos'));
  });
});

describe('R6 · H8: AGENTE_CEREBRO_SEUDONIMIZA (encendido por defecto desde la decisión,', () => {
  it('el interruptor', () => {
    assert.equal(seudonimizaEncendido({}), true);
    assert.equal(seudonimizaEncendido({ AGENTE_CEREBRO_SEUDONIMIZA: ' Encendido ' }), true);
    assert.equal(seudonimizaEncendido({ AGENTE_CEREBRO_SEUDONIMIZA: 'apagado' }), false);
    assert.throws(() => seudonimizaEncendido({ AGENTE_CEREBRO_SEUDONIMIZA: 'si' }), /AGENTE_CEREBRO_SEUDONIMIZA/);
  });

  it('taparIdentificadores: documento, celular y correo con marcadores consistentes; un monto no', () => {
    const t = taparIdentificadores('cc 52.987.123, cel 3001234567, correo ana@correo.com, tengo 29 y pagué 300.000 pesos; otra vez 52987123');
    assert.equal(t.texto, 'cc [DOC_1], cel [TEL_1], correo [CORREO_1], tengo 29 y pagué 300.000 pesos; otra vez [DOC_1]');
    assert.equal(valorDelMarcador('[DOC_1]', t.mapa), '52987123');
    assert.equal(taparIdentificadores('pasaporte AB1234567').texto, 'pasaporte [DOC_1]');
  });

  it('encendido: el modelo ve [DOC_1] en lugar del número, registra con el marcador y el código guarda el valor real', async () => {
    const c = conversacion({ seudonimiza: true });
    const t = await c.turno('Laura Gómez, cédula 52323819, tengo 30 años, mi correo es laura@correo.com', [
      (mensajes) => {
        const json = JSON.stringify(mensajes);
        assert.ok(!json.includes('52323819') && !json.includes('laura@correo.com'), 'ni el documento ni el correo al modelo');
        assert.match(String(mensajes.at(-1)!.content), /cédula \[DOC_1\]/);
        return herramienta(['registrar_datos', { nombres: 'Laura', apellidos: 'Gómez', tipoDocumento: 'CC', numeroDocumento: '[DOC_1]', edad: 30 }]);
      },
      (mensajes) => {
        assert.ok(!JSON.stringify(mensajes).includes('52323819'));
        return texto('Gracias, Laura 🌸 ¿Qué día te queda bien para tu asesoría?');
      },
    ]);
    const reg = resultadoDe(t.modelo.vistas, 'registrar_datos') as { aceptados: string[] };
    assert.ok(reg.aceptados.includes('numeroDocumento'));
    assert.equal((await c.memoria.datosAgendaRecordados('4242'))?.numeroDocumento, '52323819');
  });
});
