import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import type { ContextoAgente } from '../src/comun/contratos';
import { Conocimiento } from '../src/conocimiento/conocimiento';
import { AgenteLlm, RESERVA_TOKENS_TURNO } from '../src/llm/agente-llm';
import type { PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { MemoriaHistorial, type Historial } from '../src/llm/historial';
import type { BaseDatos } from '../src/nucleo/base-datos';
import { EsperarTurno, type Colas } from '../src/nucleo/colas';
import type { Configuracion } from '../src/nucleo/configuracion';
import { ControladorWebhook } from '../src/http/controladores';
import { CasosTurno, type TrabajoTurno } from '../src/turnos/casos-turno';
import { PodaTurnos } from '../src/turnos/poda';
import type { PuertoChatwoot, PuertoCrm } from '../src/turnos/puertos';
import { MemoriaRafaga } from '../src/turnos/rafaga';
import { basePGlite, redisEnMemoria, redisRafagaEnMemoria, CHATWOOT_DEL_BOT } from './apoyo';

/**
 * Contra PostgreSQL de verdad (PGlite 0.5.8, solo en pruebas), con las
 * migraciones 001 a 003 aplicadas por el Migrador del servicio: las
 * sentencias que los dobles de las otras pruebas solo imitan (reserva del
 * tope, ventana de 24 h, el turno en dos transacciones cortas, el orden de
 * los mensajes que esperan, la ventana de 2 minutos, la poda, la búsqueda).
 */

Logger.overrideLogger(false);

let base: Awaited<ReturnType<typeof basePGlite>>;
before(async () => {
  base = await basePGlite();
});
after(async () => {
  await base.pg.close();
});

const db = () => base.db as unknown as BaseDatos;
/** Sin la espera de la recomprobación de riesgo-vital (H7): las pruebas no la miden aquí. */
const sinEspera = (c: CasosTurno) => Object.assign(c, { recomprobacionVitalMs: 0 });
const sql = async <T = Record<string, unknown>>(texto: string, params: unknown[] = []) => (await base.db.query(texto, params)).rows as T[];

function contexto(): ContextoAgente {
  return {
    cuentaId: 'c1',
    persona: { tipo: 'lead', id: '00000000-0000-0000-0000-0000000000aa', nombre: 'Laura Pérez', nueva: false },
    recurrente: false,
    ajustes: { tono: 'calido', costoAsesoriaCop: 80000, textoIdentificacion: 'Soy el asistente virtual.' },
    servicios: [{ nombre: 'Plan premium', descripcionPublica: 'Plan premium para líneas de expresión.', precioReferenciaCop: 950000 }],
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
  };
}

const texto = (contenido: string): RespuestaModelo => ({ mensaje: { role: 'assistant', content: contenido }, tokensEntrada: 100, tokensSalida: 20 });

function agente(opciones: { tokensDia?: number; modelo?: PuertoModelo } = {}) {
  const llamadas: boolean[] = [];
  const modelo: PuertoModelo = opciones.modelo ?? {
    async completar() {
      llamadas.push(base.db.abierta());
      return texto('El plan premium relaja los músculos.');
    },
  };
  const configuracion = {
    crm: { panelUrl: null },
    chatwoot: { equipoEscaladoId: null },
    llm: { modo: 'pruebas', inboxesPrueba: ['9'], url: 'http://x', clave: 'sk', modelo: 'agente', tokensDia: opciones.tokensDia ?? 1_000_000, turnosConversacion: 20 },
  } as unknown as Configuracion;
  const historial = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined }) as unknown as Historial;
  const conocimiento = { buscar: async () => [] } as unknown as Conocimiento;
  return { agente: new AgenteLlm(db(), configuracion, conocimiento, historial, modelo), configuracion, llamadas };
}

const peticion = (conversacionId: string) => ({ conversacionId, texto: '¿Qué es el plan premium?', contexto: contexto(), respaldo: 'Texto del motor.' });

describe('PostgreSQL: migraciones', () => {
  // AGN 008 (la ráfaga que espera respuesta, aditiva). ANUNCIO: 009 (el anuncio de origen, aditiva).
  it('001 a 013 se aplican con el Migrador; turnos admite «redactando» y «esperando» y rechaza un estado desconocido', async () => {
    assert.deepEqual((await sql<{ version: string }>('SELECT version FROM schema_migraciones ORDER BY version')).map((f) => f.version), ['001', '002', '003', '004', '005', '006', '007', '008', '009', '010', '011', '012', '013', '014', '015', '016', '017']);
    await sql(`INSERT INTO conversaciones (chatwoot_conversacion_id) VALUES (1)`);
    await sql(`INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado) VALUES (gen_random_uuid(), 1, 1, 'redactando')`);
    await sql(`INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado) VALUES (gen_random_uuid(), 3, 1, 'esperando')`);
    await assert.rejects(sql(`INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado) VALUES (gen_random_uuid(), 2, 1, 'inventado')`), /turnos_estado_check/);
  });
});

describe('PostgreSQL: topes del modelo', () => {
  it('un turno aparta tokens antes de llamar y al terminar los libera y suma lo gastado', async () => {
    await sql('DELETE FROM consumo_llm');
    const { agente: a } = agente();
    const r = await a.redactar(peticion('100'));
    assert.equal(r.redactadoPor, 'modelo');
    const [fila] = await sql<{ llamadas: number; tokens_entrada: string; tokens_salida: string; tokens_reservados: string }>('SELECT * FROM consumo_llm');
    assert.equal(Number(fila?.tokens_reservados), 0, 'lo apartado se libera');
    assert.equal(fila?.llamadas, 1);
    assert.equal(Number(fila?.tokens_entrada) + Number(fila?.tokens_salida), 120);
  });

  it('dos turnos a la vez: el segundo no cabe en el último hueco del tope diario', async () => {
    await sql('DELETE FROM consumo_llm');
    const { agente: a } = agente({ tokensDia: RESERVA_TOKENS_TURNO + RESERVA_TOKENS_TURNO / 2 });
    const [uno, dos] = await Promise.all([a.redactar(peticion('101')), a.redactar(peticion('102'))]);
    assert.deepEqual([uno.flags.includes('llm'), dos.flags], [true, ['llm_tope_diario']]);
  });

  it('el tope de la conversación cuenta solo los turnos con modelo de las últimas 24 h', async () => {
    await sql('DELETE FROM consumo_llm');
    await sql(`INSERT INTO conversaciones (chatwoot_conversacion_id) VALUES (103)`);
    await sql(
      `INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado, llamadas_modelo, recibido_en)
       SELECT gen_random_uuid(), 10300 + g, 103, 'enviado', 1, now() - interval '2 days' FROM generate_series(1, 20) g`,
    );
    const { agente: a } = agente();
    assert.equal((await a.redactar(peticion('103'))).redactadoPor, 'modelo', 'hace dos días no cuenta');
    await sql(
      `INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado, llamadas_modelo, recibido_en)
       SELECT gen_random_uuid(), 10400 + g, 103, 'enviado', 1, now() - interval '1 hour' FROM generate_series(1, 20) g`,
    );
    assert.equal((await a.redactar(peticion('103'))).motivo, 'conversacion_larga');
  });
});

describe('PostgreSQL: un turno con el modelo en dos transacciones cortas (N6)', () => {
  function casos() {
    const enviados: string[] = [];
    const { agente: a, configuracion, llamadas } = agente();
    const chatwoot: PuertoChatwoot = {
      async enviar(_c, t) {
        enviados.push(t);
        return '9001';
      },
      async nota() {},
      async abrir() {},
      async asignarEquipo() {},
      async sumarEtiquetas() {},
      async atributos() {},
      ...CHATWOOT_DEL_BOT,
    };
    const crm: PuertoCrm = {
      contexto: async () => contexto(),
      pausa: async () => contexto().pausa,
      registrarConsentimiento: async () => undefined,
      marcarReferente: async () => undefined,
      registrarPrimeraRespuesta: async () => undefined,
    };
    const redisRafaga = redisRafagaEnMemoria();
    const rafaga = new MemoriaRafaga(redisRafaga.cliente, { warn: () => undefined });
    return { casos: sinEspera(new CasosTurno(db(), {} as Colas, configuracion, chatwoot, crm, a, rafaga as never)), enviados, llamadas, rafaga, redisRafaga };
  }
  const trabajo = (mensajeId: string, conversacionId: string): TrabajoTurno => ({
    mensajeId, conversacionId, texto: 'quiero saber del plan premium', estadoChatwoot: 'pending', telefono: '+573001112233', contactoId: '7', nombre: 'Laura', inboxId: '9',
  });
  const aceptada = (conversacionId: string) =>
    sql(`INSERT INTO conversaciones (chatwoot_conversacion_id, consentimiento, identificada) VALUES ($1, 'aceptado', true)`, [conversacionId]);

  it('el modelo redacta sin transacción abierta y el turno termina enviado con lo redactado', async () => {
    await aceptada('200');
    const c = casos();
    const r = await c.casos.procesar(trabajo('2001', '200'));
    assert.equal(r.estado, 'enviado');
    assert.deepEqual(c.llamadas, [false], 'ninguna transacción abierta mientras el modelo redacta');
    assert.deepEqual(c.enviados, ['El plan premium relaja los músculos.']);
    const [fila] = await sql<{ estado: string; redactado_por: string; llamadas_modelo: number }>(
      'SELECT estado, redactado_por, llamadas_modelo FROM turnos WHERE chatwoot_mensaje_id = 2001',
    );
    assert.deepEqual(fila, { estado: 'enviado', redactado_por: 'modelo', llamadas_modelo: 1 });
  });

  it('un mensaje que llega con el anterior redactando espera y deja su turno «esperando», sin texto', async () => {
    await aceptada('201');
    await sql(`INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado) VALUES (gen_random_uuid(), 2010, 201, 'redactando')`);
    await assert.rejects(casos().casos.procesar(trabajo('2011', '201')), EsperarTurno);
    assert.deepEqual(await sql('SELECT estado, respuesta_pendiente FROM turnos WHERE chatwoot_mensaje_id = 2011'), [{ estado: 'esperando', respuesta_pendiente: null }]);
  });

  it('un turno redactando de hace 3 minutos (el proceso murió) ya no bloquea; uno de hace 30 s, sí', async () => {
    await aceptada('203');
    await sql(
      `INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado, recibido_en) VALUES (gen_random_uuid(), 2030, 203, 'redactando', now() - interval '30 seconds')`,
    );
    await assert.rejects(casos().casos.procesar(trabajo('2031', '203')), EsperarTurno);
    await sql(`UPDATE turnos SET recibido_en = now() - interval '3 minutes' WHERE chatwoot_mensaje_id IN (2030, 2031)`);
    const c = casos();
    assert.equal((await c.casos.procesar(trabajo('2031', '203'))).estado, 'enviado');
    // Uno sin fecha límite bloquearía para siempre: también el siguiente pasa.
    assert.equal((await c.casos.procesar(trabajo('2032', '203'))).estado, 'enviado');
  });

  it('con dos mensajes esperando, se responden en el orden en que llegaron', async () => {
    await aceptada('204');
    await sql(`INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado) VALUES (gen_random_uuid(), 2040, 204, 'redactando')`);
    const c = casos();
    await assert.rejects(c.casos.procesar(trabajo('2041', '204')), EsperarTurno, 'B espera a A');
    await assert.rejects(c.casos.procesar(trabajo('2042', '204')), EsperarTurno, 'C espera a A');
    await sql(`UPDATE turnos SET estado = 'enviado', terminado_en = now() WHERE chatwoot_mensaje_id = 2040`);
    // C despierta antes que B: antes pasaba y se respondía C, luego B.
    await assert.rejects(c.casos.procesar(trabajo('2042', '204')), EsperarTurno, 'C espera a B, que llegó antes');
    assert.equal((await c.casos.procesar(trabajo('2041', '204'))).estado, 'enviado');
    assert.equal((await c.casos.procesar(trabajo('2042', '204'))).estado, 'enviado');
    const filas = await sql<{ chatwoot_mensaje_id: string; terminado_en: string }>(
      `SELECT chatwoot_mensaje_id::text, terminado_en FROM turnos WHERE chatwoot_conversacion_id = 204 AND chatwoot_mensaje_id > 2040 ORDER BY terminado_en`,
    );
    assert.deepEqual(filas.map((f) => f.chatwoot_mensaje_id), ['2041', '2042']);
  });

  it('b: la ráfaga se usa y su texto no llega a PostgreSQL (ninguna tabla); en Redis caduca a los 5 minutos', async () => {
    await aceptada('205');
    const c = casos();
    // Frases enteras (en crudo y normalizadas): una palabra suelta podría estar en el conocimiento publicado.
    const marcas = ['le escribo por mi tía', 'le escribo por mi tia', 'le hicieron el plan integral aquí', 'le hicieron el plan integral aqui', 'lagrimea todo el tiempo'];
    await c.rafaga.anotar('205', '2050', 'Hola le escribo por mi tía', Date.now());
    await c.rafaga.anotar('205', '2051', 'a ella le hicieron el plan integral aquí', Date.now());
    await c.rafaga.anotar('205', '2052', 'y le lagrimea todo el tiempo', Date.now());
    const r = await c.casos.procesar({ ...trabajo('2052', '205'), texto: 'y le lagrimea todo el tiempo', inboxId: null });
    // la salud era una marca para el equipo. SALUD-TRASPASO: pasa a una persona del
    // equipo especializado; la nota dice los temas, nunca el texto (lo comprueba el volcado de abajo).
    assert.deepEqual(r, { estado: 'escalado', motivo: 'especializado' }, 'decidido con la ráfaga');
    const tablas = await sql<{ tablename: string }>(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`);
    assert.ok(tablas.length >= 4);
    for (const { tablename } of tablas) {
      const volcado = JSON.stringify(await sql(`SELECT * FROM "${tablename}"`));
      for (const marca of marcas) assert.ok(!volcado.toLowerCase().includes(marca), `${tablename} contiene «${marca}»`);
    }
    assert.equal(Object.keys(c.redisRafaga.contenido()).length, 4, '3 textos y el índice');
    c.redisRafaga.pasar(5 * 60_000 + 1);
    assert.deepEqual(c.redisRafaga.contenido(), {});
  });

  it('un turno que quedó redactando se cierra con la respuesta del motor al reintentarse', async () => {
    await aceptada('202');
    await sql(
      `INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado, respuesta_pendiente, flags)
       VALUES (gen_random_uuid(), 2020, 202, 'redactando', 'Plan premium para líneas de expresión.', '["servicio"]')`,
    );
    const c = casos();
    assert.equal((await c.casos.procesar(trabajo('2020', '202'))).estado, 'enviado');
    assert.deepEqual(c.enviados, ['Plan premium para líneas de expresión.']);
    assert.deepEqual(c.llamadas, []);
    const [fila] = await sql<{ flags: string[] }>('SELECT flags FROM turnos WHERE chatwoot_mensaje_id = 2020');
    assert.ok(fila?.flags.includes('llm_interrumpido'));
  });
});

describe('PostgreSQL: poda de turnos', () => {
  it('cierra los turnos atascados de más de una hora sin dejar la respuesta guardada, y borra los terminados viejos', async () => {
    await sql(`INSERT INTO conversaciones (chatwoot_conversacion_id) VALUES (300)`);
    const insertar = (mensaje: number, estado: string, hace: string, respuesta: string | null) =>
      sql(
        `INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado, respuesta_pendiente, recibido_en)
         VALUES (gen_random_uuid(), $1, 300, $2, $3, now() - $4::interval)`,
        [mensaje, estado, respuesta, hace],
      );
    await insertar(3001, 'redactando', '2 hours', 'Laura, respuesta del motor');
    await insertar(3002, 'enviando', '2 hours', 'Laura, otra respuesta');
    await insertar(3003, 'esperando', '2 hours', null);
    await insertar(3004, 'decidido', '10 minutes', 'Laura, aún puede salir');
    const poda = new PodaTurnos(db(), { retencionTurnosDias: 90 } as unknown as Configuracion);
    const r = await poda.podar();
    assert.equal(r.cerrados, 3);
    const filas = await sql<{ m: string; estado: string; motivo: string | null; respuesta_pendiente: string | null }>(
      `SELECT chatwoot_mensaje_id::text AS m, estado, motivo, respuesta_pendiente FROM turnos WHERE chatwoot_conversacion_id = 300 ORDER BY chatwoot_mensaje_id`,
    );
    assert.deepEqual(filas, [
      { m: '3001', estado: 'fallido', motivo: 'atascado', respuesta_pendiente: null },
      { m: '3002', estado: 'incierto', motivo: 'atascado', respuesta_pendiente: null },
      { m: '3003', estado: 'fallido', motivo: 'atascado', respuesta_pendiente: null },
      { m: '3004', estado: 'decidido', motivo: null, respuesta_pendiente: 'Laura, aún puede salir' },
    ]);
    await sql(`UPDATE turnos SET terminado_en = now() - interval '200 days' WHERE chatwoot_mensaje_id = 3001`);
    assert.equal((await poda.podar()).borrados, 1);
    assert.deepEqual(await sql('SELECT 1 FROM turnos WHERE chatwoot_mensaje_id = 3001'), []);
  });
});

describe('PostgreSQL: riesgo vital fuera del modo bot y aviso que sobrevive a los fallos', () => {
  function montar(fallosNota = 0) {
    const notas: string[] = [];
    const abiertas: string[] = [];
    let pendientes = fallosNota;
    const { agente: a, configuracion } = agente();
    const chatwoot: PuertoChatwoot = {
      enviar: async () => '9001',
      async nota(_c, t) {
        if (pendientes > 0 && pendientes--) throw new Error('Chatwoot 502');
        notas.push(t);
      },
      async abrir(c) {
        abiertas.push(c);
      },
      async asignarEquipo() {},
      async sumarEtiquetas() {},
      async atributos() {},
      ...CHATWOOT_DEL_BOT,
    };
    const crm: PuertoCrm = {
      contexto: async () => contexto(),
      pausa: async () => contexto().pausa,
      registrarConsentimiento: async () => undefined,
      marcarReferente: async () => undefined,
      registrarPrimeraRespuesta: async () => undefined,
    };
    const rafaga = new MemoriaRafaga(redisRafagaEnMemoria().cliente, { warn: () => undefined });
    return { casos: sinEspera(new CasosTurno(db(), {} as Colas, configuracion, chatwoot, crm, a, rafaga as never)), notas, abiertas, rafaga };
  }
  const trabajo = (mensajeId: string, conversacionId: string, texto: string, estadoChatwoot = 'open'): TrabajoTurno => ({
    mensajeId, conversacionId, texto, estadoChatwoot, telefono: '+573001112233', contactoId: '7', nombre: 'Laura', inboxId: '9',
  });

  it('el episodio dura 30 minutos desde el último aviso CONFIRMADO: uno escrito hace 10 minutos calla la nota; uno de hace 40, o uno sin nota escrita, no', async () => {
    for (const [conversacion, hace, flags, notasEsperadas] of [
      ['400', '10 minutes', '["riesgo_vital", "nota_escrita"]', 0],
      ['401', '40 minutes', '["riesgo_vital", "nota_escrita"]', 1],
      ['404', '1 minute', '["riesgo_vital"]', 1],
    ] as const) {
      await sql(`INSERT INTO conversaciones (chatwoot_conversacion_id, consentimiento, identificada, estado) VALUES ($1, 'aceptado', true, 'escalada')`, [conversacion]);
      await sql(
        `INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado, motivo, escalar, flags, recibido_en)
         VALUES (gen_random_uuid(), $1, $2, 'enviando', 'riesgo_vital', true, $4::jsonb, now() - $3::interval)`,
        [`${conversacion}0`, conversacion, hace, flags],
      );
      const m = montar();
      const r = await m.casos.procesar(trabajo(`${conversacion}1`, conversacion, 'ya no quiero vivir'));
      assert.equal(m.notas.length, notasEsperadas, `${conversacion}: ${hace}`);
      assert.equal(r.estado, notasEsperadas ? 'escalado' : 'omitido');
    }
  });

  it('la nota falla una vez con una persona atendiendo: el reintento la escribe, guarda los pasos y no reabre', async () => {
    await sql(`INSERT INTO conversaciones (chatwoot_conversacion_id, consentimiento, identificada, estado) VALUES (402, 'aceptado', true, 'escalada')`);
    const m = montar(1);
    await m.rafaga.anotar('402', '4019', 'ya no quiero', Date.now() - 10_000);
    await assert.rejects(m.casos.procesar(trabajo('4020', '402', 'seguir viviendo')));
    const r = await m.casos.procesar(trabajo('4020', '402', 'seguir viviendo'));
    assert.deepEqual(r, { estado: 'escalado', motivo: 'riesgo_vital' });
    assert.equal(m.notas.length, 1);
    assert.deepEqual(m.abiertas, []);
    const [fila] = await sql<{ estado: string; motivo: string; flags: string[] }>('SELECT estado, motivo, flags FROM turnos WHERE chatwoot_mensaje_id = 4020');
    assert.deepEqual([fila?.estado, fila?.motivo], ['escalado', 'riesgo_vital']);
    assert.ok(fila?.flags.includes('nota_escrita') && fila.flags.includes('reanudado'), JSON.stringify(fila?.flags));
  });

  it('la poda cierra un turno de riesgo vital atascado y lo dice como URGENTE en el log', async () => {
    await sql(`INSERT INTO conversaciones (chatwoot_conversacion_id) VALUES (403)`);
    await sql(
      `INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado, motivo, escalar, flags, recibido_en)
       VALUES (gen_random_uuid(), 4030, 403, 'enviando', 'riesgo_vital', true, '["riesgo_vital"]', now() - interval '2 hours')`,
    );
    const errores: string[] = [];
    Logger.overrideLogger({ error: (msj: string) => errores.push(String(msj)), warn: () => undefined, log: () => undefined, debug: () => undefined, verbose: () => undefined, fatal: () => undefined });
    try {
      await new PodaTurnos(db(), { retencionTurnosDias: 90 } as unknown as Configuracion).podar();
    } finally {
      Logger.overrideLogger(false);
    }
    assert.ok(errores.some((e) => /URGENTE: turnos de riesgo vital atascados.*403/.test(e)), errores.join(' | '));
  });
});

describe('PostgreSQL: devolución al bot por el webhook real', () => {
  const SECRETO = 'secreto-del-bot';
  const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));
  function montar() {
    const enviados: string[] = [];
    const notas: string[] = [];
    const { agente: a, configuracion } = agente();
    const chatwoot: PuertoChatwoot = {
      async enviar(_c, t) { enviados.push(t); return '9001'; },
      async nota(_c, t) { notas.push(t); },
      async abrir() {},
      async asignarEquipo() {},
      async sumarEtiquetas() {},
      async atributos() {},
      ...CHATWOOT_DEL_BOT,
    };
    const crm: PuertoCrm = {
      contexto: async () => contexto(),
      pausa: async () => contexto().pausa,
      registrarConsentimiento: async () => undefined,
      marcarReferente: async () => undefined,
      registrarPrimeraRespuesta: async () => undefined,
    };
    const rafaga = new MemoriaRafaga(redisRafagaEnMemoria().cliente, { warn: () => undefined });
    const cola: { tipo: string; datos: Record<string, unknown> }[] = [];
    const colas = { encolar: async (tipo: string, datos: Record<string, unknown>) => { cola.push({ tipo, datos }); } };
    const casos = sinEspera(new CasosTurno(db(), colas as unknown as Colas, configuracion, chatwoot, crm, a, rafaga as never));
    const controlador = new ControladorWebhook({ chatwoot: { secretoBot: SECRETO } } as unknown as Configuracion, colas as unknown as Colas, casos, rafaga as never);
    /** Un evento firmado como Chatwoot, y los turnos que encoló, procesados como el worker. */
    const webhook = async (cuerpo: Record<string, unknown>) => {
      const crudo = JSON.stringify(cuerpo);
      const ts = String(Math.floor(Date.now() / 1000));
      const firma = createHmac('sha256', SECRETO).update(`${ts}.${crudo}`).digest('hex');
      await controlador.recibir({ rawBody: Buffer.from(crudo), headers: { 'x-chatwoot-signature': `sha256=${firma}`, 'x-chatwoot-timestamp': ts } }, JSON.parse(crudo));
      while (cola.length) {
        const job = cola.shift()!;
        if (job.tipo === 'turno') await casos.procesar(job.datos as unknown as TrabajoTurno);
      }
    };
    const mensaje = (conversacion: number, id: number, texto: string) => ({
      event: 'message_created', id, content: texto, message_type: 'incoming', private: false, created_at: new Date().toISOString(),
      conversation: { id: conversacion, status: 'pending' }, inbox: { id: 9 }, sender: { id: 7, name: 'Laura', phone_number: '+573001112233', type: 'contact' },
    });
    return { webhook, mensaje, enviados, notas };
  }

  it('lo escrito antes de que una persona resuelva no cuenta; el «pending» con que Chatwoot reabre no borra lo que la reabrió', async () => {
    const m = montar();
    await sql(`INSERT INTO conversaciones (chatwoot_conversacion_id, consentimiento, identificada) VALUES (410, 'aceptado', true), (411, 'aceptado', true)`);
    // 410: «ya no quiero» antes de que una persona resuelva; «seguir viviendo» después: no se unen.
    await m.webhook(m.mensaje(410, 4101, 'ya no quiero'));
    await espera(30);
    await m.webhook({ event: 'conversation_resolved', id: 410, status: 'resolved' });
    await espera(30);
    await m.webhook(m.mensaje(410, 4102, 'seguir viviendo'));
    assert.equal(m.notas.length, 0, 'sin aviso con lo de antes de la resolución');
    // 411: resuelta; «ya no quiero» la reabre (Chatwoot la pasa a pending y avisa con conversation_status_changed); «seguir viviendo».
    await m.webhook({ event: 'conversation_resolved', id: 411, status: 'resolved' });
    await espera(30);
    await m.webhook(m.mensaje(411, 4111, 'ya no quiero'));
    await espera(30);
    await m.webhook({ event: 'conversation_status_changed', id: 411, status: 'pending' });
    await m.webhook(m.mensaje(411, 4112, 'seguir viviendo'));
    assert.equal(m.notas.filter((n) => n.includes('URGENTE')).length, 1, 'la ráfaga que reabrió la conversación sigue contando');
  });
});

describe('PostgreSQL: plan de Chatwoot, tanda 1 (H3 omitido, H5 envío rechazado, H13 adjunto)', () => {
  function montar(relectura: { estado: string; asignada: { tipo: string; id: string } | null } = { estado: 'pending', asignada: null }) {
    const enviados: string[] = [];
    const notas: string[] = [];
    const etiquetas: string[] = [];
    let siguiente = 9500;
    const { agente: a, configuracion } = agente();
    const chatwoot: PuertoChatwoot = {
      async enviar(_c, t) { enviados.push(t); return String(siguiente++); },
      async nota(_c, t) { notas.push(t); },
      async abrir() {},
      async asignarEquipo() {},
      async sumarEtiquetas(_c, e) { etiquetas.push(...e); },
      async atributos() {},
      conversacion: async () => ({ ...relectura, recientes: [] }),
      leerMensajes: async () => null,
    };
    const crm: PuertoCrm = {
      contexto: async () => contexto(),
      pausa: async () => contexto().pausa,
      registrarConsentimiento: async () => undefined,
      marcarReferente: async () => undefined,
      registrarPrimeraRespuesta: async () => undefined,
    };
    const rafaga = new MemoriaRafaga(redisRafagaEnMemoria().cliente, { warn: () => undefined });
    return { casos: sinEspera(new CasosTurno(db(), {} as Colas, configuracion, chatwoot, crm, a, rafaga as never)), enviados, notas, etiquetas };
  }
  const trabajo = (mensajeId: string, conversacionId: string, cambios: Partial<TrabajoTurno> = {}): TrabajoTurno => ({
    mensajeId, conversacionId, texto: 'quiero saber del plan premium', estadoChatwoot: 'pending', telefono: '+573001112233', contactoId: '7', nombre: 'Laura', inboxId: '3', ...cambios,
  });
  const aceptada = (conversacionId: string) =>
    sql(`INSERT INTO conversaciones (chatwoot_conversacion_id, consentimiento, identificada) VALUES ($1, 'aceptado', true)`, [conversacionId]);

  it('H3: una persona la tomó → turno «omitido» con su flag y sin respuesta guardada', async () => {
    await aceptada('700');
    const m = montar({ estado: 'open', asignada: { tipo: 'User', id: '3' } });
    assert.equal((await m.casos.procesar(trabajo('7001', '700'))).estado, 'omitido');
    const [fila] = await sql<{ estado: string; motivo: string; respuesta_pendiente: string | null; omitido: boolean }>(
      `SELECT estado, motivo, respuesta_pendiente, flags ? 'omitido_estado_open' AS omitido FROM turnos WHERE chatwoot_mensaje_id = 7001`,
    );
    assert.deepEqual(fila, { estado: 'omitido', motivo: 'tomada_por_persona', respuesta_pendiente: null, omitido: true });
    assert.deepEqual(m.enviados, []);
  });

  it('H5: el turno enviado se encuentra por el id de su respuesta y pasa a fallido una sola vez', async () => {
    await aceptada('701');
    const m = montar();
    assert.equal((await m.casos.procesar(trabajo('7011', '701'))).estado, 'enviado');
    const respuesta = (await sql<{ respuesta: string }>(`SELECT respuesta_chatwoot_id::text AS respuesta FROM turnos WHERE chatwoot_mensaje_id = 7011`))[0]?.respuesta ?? '';
    const aviso = { mensajeId: respuesta, conversacionId: '701', estadoChatwoot: 'pending', error: '131047: Re-engagement message' };
    assert.deepEqual(await m.casos.envioRechazado(aviso), { estado: 'fallido', motivo: 'envio_rechazado' });
    assert.deepEqual(await m.casos.envioRechazado(aviso), { estado: 'repetido', motivo: 'rechazo ya avisado' });
    const [fila] = await sql<{ estado: string; motivo: string; n: number }>(
      `SELECT estado, motivo, (SELECT count(*)::int FROM jsonb_array_elements_text(flags) f WHERE f = 'envio_rechazado') AS n FROM turnos WHERE chatwoot_mensaje_id = 7011`,
    );
    assert.deepEqual(fila, { estado: 'fallido', motivo: 'envio_rechazado', n: 1 });
    const [conv] = await sql<{ estado: string; motivo_escalado: string }>(`SELECT estado, motivo_escalado FROM conversaciones WHERE chatwoot_conversacion_id = 701`);
    assert.deepEqual(conv, { estado: 'escalada', motivo_escalado: 'envio_rechazado' });
    assert.equal(m.notas.length, 1);
    // El mismo id de mensaje en OTRA conversación no es este turno.
    await assert.rejects(m.casos.envioRechazado({ ...aviso, conversacionId: '702' }), /ningún turno/);
  });

  it('H13: un adjunto sin texto deja su motivo y no guarda texto (el agradecimiento y el paso a contact center)', async () => {
    await aceptada('703');
    const m = montar();
    assert.deepEqual(await m.casos.procesar(trabajo('7031', '703', { texto: '', adjunto: ['audio'] })), { estado: 'escalado', motivo: 'adjunto_archivo' });
    const [fila] = await sql<{ estado: string; motivo: string; adjunto: boolean; marca: boolean }>(
      `SELECT estado, motivo, flags ? 'adjunto_audio' AS adjunto, flags ? 'marca_equipo' AS marca FROM turnos WHERE chatwoot_mensaje_id = 7031`,
    );
    assert.deepEqual(fila, { estado: 'escalado', motivo: 'adjunto_archivo', adjunto: true, marca: false });
    assert.deepEqual(m.etiquetas, ['adjunto-sin-texto']);
  });

  it('E8: contenido sexual explícito, la primera vez texto neutro y marca; la segunda, sin respuesta ni otra nota (solo la etiqueta), en PostgreSQL de verdad', async () => {
    await aceptada('704');
    await aceptada('705');
    const m = montar();
    assert.deepEqual(await m.casos.procesar(trabajo('7041', '704', { texto: 'mándame fotos desnuda' })), { estado: 'enviado', motivo: 'contenido_sexual' });
    assert.deepEqual(await m.casos.procesar(trabajo('7042', '704', { texto: 'quiero ver tus tetas' })), { estado: 'omitido', motivo: 'contenido_sexual' });
    // Otra conversación no hereda el silencio.
    assert.deepEqual(await m.casos.procesar(trabajo('7051', '705', { texto: 'quiero ver tus tetas' })), { estado: 'enviado', motivo: 'contenido_sexual' });
    assert.equal(m.enviados.length, 2);
    assert.equal(m.notas.length, 2, 'una nota por conversación');
    assert.deepEqual(m.etiquetas, ['filtro-contenido', 'filtro-contenido', 'filtro-contenido']);
    const filas = await sql<{ id: string; estado: string; motivo: string; repetido: boolean; respuesta_pendiente: string | null }>(
      `SELECT chatwoot_mensaje_id::text AS id, estado, motivo, flags ? 'contenido_sexual_repetido' AS repetido, respuesta_pendiente FROM turnos WHERE chatwoot_mensaje_id IN (7041, 7042, 7051) ORDER BY chatwoot_mensaje_id`,
    );
    assert.deepEqual(filas, [
      { id: '7041', estado: 'enviado', motivo: 'contenido_sexual', repetido: false, respuesta_pendiente: null },
      { id: '7042', estado: 'omitido', motivo: 'contenido_sexual', repetido: true, respuesta_pendiente: null },
      { id: '7051', estado: 'enviado', motivo: 'contenido_sexual', repetido: false, respuesta_pendiente: null },
    ]);
    const [conv] = await sql<{ estado: string }>(`SELECT estado FROM conversaciones WHERE chatwoot_conversacion_id = 704`);
    assert.equal(conv?.estado, 'bot');
  });
});
