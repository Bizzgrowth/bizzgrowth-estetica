import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Module, NotFoundException, type INestApplication, type Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  agendaDeTurnos,
  avisosDe,
  ControladorSandbox,
  controladoresSandbox,
  esClienteDelSandbox,
  esLoopback,
  ipsDelHostDocker,
  puertaDeEnlace,
  filasDeDatos,
  rafagaDe,
  resumenValidador,
  sandboxEncendido,
  type EstadoSandbox,
  type FilaTurnoSandbox,
} from '../src/http/controlador-sandbox';
import { Historial, MemoriaHistorial } from '../src/llm/historial';
import type { DatosValidados } from '../src/motor/validar-datos';
import { BaseDatos } from '../src/nucleo/base-datos';
import { Configuracion } from '../src/nucleo/configuracion';
import { basePGlite, redisEnMemoria } from './apoyo';

/*
 * R3-C: el controlador del panel del sandbox local. Datos inventados.
 * Lo que se demuestra: (1) sin `AGENTE_SANDBOX=1` las rutas NO existen (producción); (2) solo lee; (3) las 6 filas del
 * panel con su valor y su estado; (4) el estado de la agenda; (5) la ráfaga para la cuenta atrás.
 */

const CONV = '4321';
const T0 = Date.parse('2026-11-16T15:00:00.000Z');
const MARTES_9 = '2026-11-17T09:00:00-05:00';
const MARTES_10 = '2026-11-17T10:00:00-05:00';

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

const datos = (parcial: Partial<DatosValidados> = {}): DatosValidados => ({
  nombres: 'Laura',
  apellidos: 'Gómez Ruiz',
  tipoDocumento: 'CC',
  numeroDocumento: '52123456',
  edad: 34,
  fechaNacimiento: null,
  datosDe: 'ella',
  eleccion: null,
  servicio: 'Plan premium',
  correccion: false,
  ambiguo: false,
  partes: ['nombre', 'documento'],
  rechazados: [],
  ...parcial,
});

/** Base falsa: responde según la consulta y apunta TODO lo que se le pide (para comprobar que solo lee). */
function baseFalsa(estado: { turnos: FilaTurnoSandbox[]; rafaga: unknown; menor?: boolean }) {
  const consultas: string[] = [];
  return {
    consultas,
    async query(texto: string) {
      consultas.push(texto);
      if (/FROM consumo_llm/.test(texto)) return { rows: [{ g: '1234' }] };
      if (/count\(\*\) AS n/.test(texto)) {
        const ultimo = estado.turnos.map((t) => `${t.m}:${t.estado}:`).sort().at(-1) ?? null;
        const activos = [...new Set(estado.turnos.map((t) => t.estado).filter((e) => ['esperando', 'decidido', 'redactando', 'enviando'].includes(e)))];
        return { rows: [{ rafaga_en_espera: estado.rafaga, n: estado.turnos.length, ultimo, activos }] };
      }
      if (/FROM turnos/.test(texto)) return { rows: estado.turnos };
      if (/FROM conversaciones/.test(texto)) return { rows: [{ rafaga_en_espera: estado.rafaga, }] };
      throw new Error(`consulta inesperada: ${texto}`);
    },
  };
}

const CONFIGURACION = { rafaga: { esperaMs: 4000, topeMs: 12000 }, crm: { url: 'http://127.0.0.1:9/api', token: 'token-inventado' }, llm: { tokensDia: 2_000_000 } } as unknown as Configuracion;
const LOCAL = { headers: {}, socket: { remoteAddress: '127.0.0.1' } };

function controlador(estado: Parameters<typeof baseFalsa>[0], entorno: NodeJS.ProcessEnv = { AGENTE_SANDBOX: '1' }) {
  const db = baseFalsa(estado);
  const redis = redisEnMemoria();
  const escrituras: string[] = [];
  const soloLectura = { ...redis, hset: async (k: string) => (escrituras.push(`hset ${k}`), 1), hdel: async (k: string) => (escrituras.push(`hdel ${k}`), 1), expire: async (k: string) => (escrituras.push(`expire ${k}`), 1) };
  const memoria = new MemoriaHistorial(redis);
  const c = new ControladorSandbox(db as unknown as BaseDatos, new MemoriaHistorial(soloLectura) as unknown as Historial, CONFIGURACION);
  c.entorno = entorno;
  c.ahoraMs = () => T0;
  // R3-I (H-L): sin contenedor: el host de Docker no tiene direcciones (solo vale loopback).
  c.ipsDelHost = async () => [];
  return { c, db, memoria, escrituras };
}

describe('R3-C · el sandbox solo existe con AGENTE_SANDBOX=1', () => {
  it('el interruptor: solo el valor exacto «1»', () => {
    assert.equal(sandboxEncendido({}), false);
    for (const v of ['', '0', 'true', 'encendido', 'si', '11']) assert.equal(sandboxEncendido({ AGENTE_SANDBOX: v }), false, v);
    assert.equal(sandboxEncendido({ AGENTE_SANDBOX: '1' }), true);
    assert.deepEqual(controladoresSandbox({}), []);
    assert.deepEqual(controladoresSandbox({ AGENTE_SANDBOX: '1' }), [ControladorSandbox]);
  });

  it('el módulo de la aplicación lo registra solo a través del interruptor', () => {
    const modulo = readFileSync(join(__dirname, '..', 'src', 'app.module.ts'), 'utf8');
    assert.match(modulo, /\.\.\.controladoresSandbox\(\)/);
    assert.doesNotMatch(modulo, /\bControladorSandbox\b/, 'app.module.ts no debe registrar el controlador directamente');
  });

  describe('por HTTP', () => {
    const apps: INestApplication[] = [];
    async function levantar(entorno: NodeJS.ProcessEnv): Promise<string> {
      const db = baseFalsa({ turnos: [turno(1, ['agenda_ia:agendando'])], rafaga: null });
      const controllers: Type<unknown>[] = controladoresSandbox(entorno);
      @Module({
        controllers,
        providers: [
          { provide: BaseDatos, useValue: db },
          { provide: Historial, useValue: new MemoriaHistorial(redisEnMemoria()) },
          { provide: Configuracion, useValue: CONFIGURACION },
        ],
      })
      class ModuloPrueba {}
      const app = await NestFactory.create(ModuloPrueba, { logger: false });
      await app.listen(0, '127.0.0.1');
      apps.push(app);
      return (await app.getUrl()).replace('[::1]', '127.0.0.1');
    }
    let previo: string | undefined;
    before(() => {
      previo = process.env['AGENTE_SANDBOX'];
    });
    after(async () => {
      if (previo === undefined) delete process.env['AGENTE_SANDBOX'];
      else process.env['AGENTE_SANDBOX'] = previo;
      for (const app of apps) await app.close();
    });

    it('como en producción (sin la variable): 404 en todas las rutas', async () => {
      delete process.env['AGENTE_SANDBOX'];
      const base = await levantar({});
      for (const ruta of [`sandbox/conversaciones/${CONV}`, `sandbox/conversaciones/${CONV}/pulso`, 'sandbox/salud']) {
        const r = await fetch(`${base}/${ruta}`);
        assert.equal(r.status, 404, ruta);
        assert.doesNotMatch(await r.text(), /filas|rafaga|consumo/);
      }
    });

    it('con AGENTE_SANDBOX=1 y desde la misma máquina: 200; por un proxy o escribiendo: no', async () => {
      process.env['AGENTE_SANDBOX'] = '1';
      const base = await levantar({ AGENTE_SANDBOX: '1' });
      const r = await fetch(`${base}/sandbox/conversaciones/${CONV}`);
      assert.equal(r.status, 200);
      const cuerpo = (await r.json()) as EstadoSandbox;
      assert.equal(cuerpo.filas.length, 6);
      assert.equal((await fetch(`${base}/sandbox/conversaciones/${CONV}/pulso`)).status, 200);
      assert.equal((await fetch(`${base}/sandbox/conversaciones/${CONV}`, { headers: { 'X-Forwarded-For': '203.0.113.7' } })).status, 404);
      assert.equal((await fetch(`${base}/sandbox/conversaciones/abc`)).status, 404);
      for (const metodo of ['POST', 'PUT', 'PATCH', 'DELETE']) assert.equal((await fetch(`${base}/sandbox/conversaciones/${CONV}`, { method: metodo })).status, 404, metodo);
      // Registrado a mano pero con la variable apagada: la segunda capa también responde 404.
      delete process.env['AGENTE_SANDBOX'];
      assert.equal((await fetch(`${base}/sandbox/conversaciones/${CONV}`)).status, 404);
    });
  });

  // R3-I (H-L de -r4/verificador-r4b.md): antes valía cualquier IP privada (cualquier contenedor de
  // la red de Docker o cualquier equipo de la LAN leía cualquier conversación). Ahora, solo loopback y el host de Docker.
  it('solo esta máquina (loopback) y el host de Docker; ninguna otra IP privada', () => {
    for (const ip of ['127.0.0.1', '127.0.0.2', '::1', '::ffff:127.0.0.1']) assert.equal(esClienteDelSandbox(ip), true, ip);
    for (const ip of ['172.18.0.1', '::ffff:172.20.0.5', '192.168.1.20', '10.0.0.3', 'fd00::1', 'fe80::1', '203.0.113.7', '8.8.8.8', '', null, undefined]) {
      assert.equal(esClienteDelSandbox(ip), false, String(ip));
    }
    // El host de Docker (la puerta de enlace de la red del contenedor): sí; otro contenedor de la misma red: no.
    assert.equal(esClienteDelSandbox('172.18.0.1', ['172.18.0.1']), true);
    assert.equal(esClienteDelSandbox('::ffff:172.18.0.1', ['172.18.0.1']), true);
    assert.equal(esClienteDelSandbox('172.18.0.5', ['172.18.0.1']), false);
    assert.equal(esLoopback('128.0.0.1'), false);
  });

  it('las direcciones del host de Docker: la puerta de enlace, host.docker.internal y AGENTE_SANDBOX_IPS', async () => {
    const rutas = 'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\neth0\t00000000\t010012AC\t0003\t0\t0\t0\t00000000\t0\t0\t0\neth0\t000012AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0\n';
    assert.equal(puertaDeEnlace(rutas), '172.18.0.1');
    assert.equal(puertaDeEnlace('Iface\tDestination\tGateway\n'), null);
    const direccionesIp = await ipsDelHostDocker({ AGENTE_SANDBOX_IPS: ' 192.168.65.1 ,' }, async () => rutas, async () => ['192.168.65.254']);
    assert.deepEqual(direccionesIp.sort(), ['172.18.0.1', '192.168.65.1', '192.168.65.254']);
    // Fuera de un contenedor (sin /proc/net/route ni host.docker.internal): vacía, y solo vale loopback.
    assert.deepEqual(await ipsDelHostDocker({}, async () => Promise.reject(new Error('no existe')), async () => Promise.reject(new Error('no resuelve'))), []);
  });

  it('una petición de fuera de esta máquina: 404 aunque esté encendido; desde el host de Docker, sí', async () => {
    const { c } = controlador({ turnos: [], rafaga: null });
    await assert.rejects(() => c.conversacion(CONV, { headers: {}, socket: { remoteAddress: '203.0.113.7' } }), NotFoundException);
    // Otra IP privada (otro contenedor de la red de Docker, un equipo de la LAN): ya no.
    await assert.rejects(() => c.conversacion(CONV, { headers: {}, socket: { remoteAddress: '172.18.0.7' } }), NotFoundException);
    await assert.rejects(() => c.conversacion(CONV, { headers: {}, socket: { remoteAddress: '192.168.1.20' } }), NotFoundException);
    await assert.rejects(() => c.pulso(CONV, { headers: { 'x-forwarded-for': '10.0.0.1' }, socket: { remoteAddress: '127.0.0.1' } }), NotFoundException);
    await assert.rejects(() => c.salud(undefined), NotFoundException);
    c.ipsDelHost = async () => ['172.18.0.1'];
    assert.equal((await c.conversacion(CONV, { headers: {}, socket: { remoteAddress: '::ffff:172.18.0.1' } })).conversacion, CONV);
    await assert.rejects(() => c.conversacion(CONV, { headers: {}, socket: { remoteAddress: '172.18.0.7' } }), NotFoundException);
  });
});

describe('R3-C · solo lectura', () => {
  it('ninguna consulta escribe en la base ni en la memoria volátil', async () => {
    const { c, db, memoria, escrituras } = controlador({
      turnos: [turno(1, ['agenda_ia:agendando', `agenda_ia:ofrecida=${MARTES_9}`]), turno(2, [], { estado: 'esperando', motivo: null })],
      rafaga: { inicio: T0 - 1000, mensajes: [{ id: '2', en: T0 - 1000 }] },
    });
    await memoria.recordarDatosAgenda(CONV, datos());
    await c.conversacion(CONV, LOCAL);
    await c.pulso(CONV, LOCAL);
    await c.salud(LOCAL);
    assert.ok(db.consultas.length >= 4);
    for (const q of db.consultas) {
      assert.match(q.trim(), /^SELECT\b/i);
      assert.doesNotMatch(q, /\b(INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE|FOR UPDATE)\b/i, q);
    }
    assert.deepEqual(escrituras, []);
  });
});

describe('R3-C · las 6 filas de «Datos para agendar»', () => {
  const sinAgenda = agendaDeTurnos([]);
  const claves = ['nombre', 'tipo_documento', 'numero_documento', 'edad', 'servicio', 'dia_hora'];
  const titulos = ['Nombre y apellido', 'Tipo de documento', 'Número de documento', 'Edad (mayor de 18)', 'Servicio', 'Día y hora'];
});

describe('R3-C · el estado de la agenda', () => {
  it('nada → ofrecidas → apartada → confirmada', () => {
    const t1 = turno(1, ['agenda_ia:agendando', `agenda_ia:ofrecida=${MARTES_9}`, `agenda_ia:ofrecida=${MARTES_10}`]);
    const t2 = turno(2, ['agenda_ia:reserva=r-1', `agenda_ia:inicio=${MARTES_10}`, 'agenda_ia:apartada']);
    const t3 = turno(3, ['agenda_ia:reserva=r-1', `agenda_ia:inicio=${MARTES_10}`], { motivo: 'agenda_ia_confirmada', escalar: true, estado: 'escalado' });
    assert.equal(agendaDeTurnos([]).estado, 'nada');
    const ofrecidas = agendaDeTurnos([t1]);
    assert.equal(ofrecidas.estado, 'ofrecidas');
    assert.deepEqual(ofrecidas.ofrecidas.map((o) => o.inicio), [MARTES_9, MARTES_10]);
    const apartada = agendaDeTurnos([t1, t2]);
    assert.equal(apartada.estado, 'apartada');
    assert.equal(apartada.reserva?.inicio, MARTES_10);
    const confirmada = agendaDeTurnos([t1, t2, t3]);
    assert.equal(confirmada.estado, 'confirmada');
    assert.match(confirmada.texto, /Cita confirmada para el martes, 17 de noviembre/);
  });

  it('pasó a una asesora por datos incompletos; un cupo liberado vuelve a «ofrecidas»', () => {
    const t1 = turno(1, [`agenda_ia:ofrecida=${MARTES_9}`]);
    const t2 = turno(2, ['agenda_ia:reserva=r-1', `agenda_ia:inicio=${MARTES_9}`, 'agenda_ia:apartada']);
    const sinDatos = agendaDeTurnos([t1, t2, turno(3, [], { motivo: 'agenda_ia_sin_datos', escalar: true, estado: 'escalado' })]);
    assert.equal(sinDatos.estado, 'paso_a_asesora');
    assert.match(sinDatos.texto, /asesora/);
    assert.ok(avisosDe([], sinDatos, null).some((a) => /conversación nueva/.test(a)));
    const liberada = agendaDeTurnos([t1, t2, turno(3, ['agenda_ia:liberada=r-1', `agenda_ia:ofrecida=${MARTES_10}`])]);
    assert.equal(liberada.estado, 'ofrecidas');
    assert.equal(liberada.reserva, null);
  });
});

describe('R3-C · la ráfaga, para la cuenta atrás', () => {
  const cfg = { esperaMs: 4000, topeMs: 12000 };
  it('esperando: cuánto falta desde el último mensaje, sin pasar del tope', () => {
    const r = rafagaDe({ inicio: T0 - 1000, mensajes: [{ id: '7', en: T0 - 1000 }] }, ['esperando'], cfg, T0);
    assert.deepEqual({ fase: r.fase, restanteMs: r.restanteMs, mensajes: r.mensajes, esperaS: r.esperaS, topeS: r.topeS }, { fase: 'esperando', restanteMs: 3000, mensajes: 1, esperaS: 4, topeS: 12 });
    const tope = rafagaDe({ inicio: T0 - 11000, mensajes: [{ id: '7', en: T0 - 11000 }, { id: '8', en: T0 - 500 }] }, ['esperando'], cfg, T0);
    assert.equal(tope.restanteMs, 1000);
    assert.equal(tope.mensajes, 2);
  });
  it('trabajando: venció la espera o hay un turno decidiendo, redactando o enviando', () => {
    assert.equal(rafagaDe({ inicio: T0 - 5000, mensajes: [{ id: '7', en: T0 - 5000 }] }, ['esperando'], cfg, T0).fase, 'trabajando');
    for (const e of ['decidido', 'redactando', 'enviando']) assert.equal(rafagaDe(null, ['enviado', e], cfg, T0).fase, 'trabajando', e);
    assert.equal(rafagaDe(null, ['esperando'], cfg, T0).fase, 'trabajando');
  });
  it('libre: nada pendiente; con la espera en 0 nunca hay cuenta atrás', () => {
    assert.equal(rafagaDe(null, ['enviado', 'omitido', 'escalado'], cfg, T0).fase, 'libre');
    assert.equal(rafagaDe('basura', [], cfg, T0).fase, 'libre');
    const sinEspera = rafagaDe({ inicio: T0, mensajes: [{ id: '7', en: T0 }] }, [], { esperaMs: 0, topeMs: 90000 }, T0);
    assert.equal(sinEspera.fase, 'trabajando');
    assert.equal(sinEspera.restanteMs, null);
  });
});

describe('R3-C · el estado completo de una conversación', () => {
  it('une los valores (C3), el nombre, la agenda, el último turno y la ráfaga', async () => {
    const turnos = [
      turno(1, ['agenda_ia:agendando', `agenda_ia:ofrecida=${MARTES_9}`]),
      turno(2, ['agenda_ia:reserva=r-1', `agenda_ia:inicio=${MARTES_9}`, 'agenda_ia:apartada', 'agenda_pregunta:perfil_ia:documento', 'validador:regenerada', 'validador:rechazo:repite+no_responde']),
      turno(3, [], { estado: 'esperando', motivo: null, terminado_en: null }),
    ];
    const { c, memoria } = controlador({ turnos, rafaga: { inicio: T0 - 1500, mensajes: [{ id: '3', en: T0 - 1500 }] } });
    await memoria.recordarDatosAgenda(CONV, datos({ tipoDocumento: null, numeroDocumento: null, rechazados: [{ campo: 'numeroDocumento', motivo: 'es un celular' }] }));
    await memoria.recordarNombre(CONV, 'Laura');
    const e = await c.conversacion(CONV, LOCAL);
    assert.equal(e.conversacion, CONV);
    assert.equal(e.nombreRecordado, 'Laura');
    assert.equal(e.datosValidados?.apellidos, 'Gómez Ruiz');
    assert.equal(e.agenda.estado, 'apartada');
    assert.equal(e.filas.find((f) => f.clave === 'numero_documento')?.estado, 'rechazado');
    assert.equal(e.ultimoTurno?.mensajeId, '2', 'el turno que aún espera no es «el último turno»');
    assert.ok(e.ultimoTurno?.flags.includes('validador:regenerada'));
    assert.equal(e.ultimoTurno?.validador, 'El revisor rechazó la primera respuesta porque repetía algo ya dicho, no respondía lo que preguntó y la IA la volvió a escribir.');
    assert.match(e.ultimoTurno?.extractor ?? '', /es un celular/);
    assert.deepEqual({ fase: e.rafaga.fase, restanteMs: e.rafaga.restanteMs }, { fase: 'esperando', restanteMs: 2500 });
    assert.deepEqual(e.modos, { extraccion: 'reglas', validador: 'apagado' });
    const p = await c.pulso(CONV, LOCAL);
    assert.equal(p.rafaga.fase, 'esperando');
    assert.equal(p.rafaga.restanteMs, 2500);
    assert.match(p.version, /^3\|/);
  });

  it('una conversación que el agente no conoce: todo vacío, sin fallar', async () => {
    const { c } = controlador({ turnos: [], rafaga: null });
    const e = await c.conversacion('999', LOCAL);
    assert.equal(e.ultimoTurno, null);
    assert.equal(e.agenda.estado, 'nada');
    assert.equal(e.rafaga.fase, 'libre');
    assert.equal(e.filas.length, 6);
  });

  it('el resumen del revisor de respuestas, en palabras', () => {
    assert.equal(resumenValidador([]), null);
    assert.equal(resumenValidador(['validador:ok']), 'El revisor aprobó la respuesta.');
    assert.match(resumenValidador(['validador:sombra:inventa']) ?? '', /solo observa.*inventaba información/);
    assert.match(resumenValidador(['validador:plantilla', 'validador:rechazo:cortada']) ?? '', /dos veces \(estaba cortada\).*texto fijo/);
    assert.match(resumenValidador(['validador:sin_respuesta']) ?? '', /sin revisar/);
  });
});

describe('R3-C · las consultas, contra PostgreSQL de verdad (PGlite)', () => {
  let base: Awaited<ReturnType<typeof basePGlite>>;
  before(async () => {
    base = await basePGlite();
    await base.pg.query(`INSERT INTO conversaciones (chatwoot_conversacion_id, rafaga_en_espera) VALUES ($1, $2::jsonb)`, [CONV, JSON.stringify({ inicio: T0 - 1000, mensajes: [{ id: '12', en: T0 - 1000 }] })]);
    const fila = `INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado, motivo, flags, terminado_en) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5::jsonb, $6)`;
    await base.pg.query(fila, [9, CONV, 'enviado', 'agenda_ia', JSON.stringify(['agenda_ia:agendando', `agenda_ia:ofrecida=${MARTES_9}`]), new Date(T0 - 60_000).toISOString()]);
    await base.pg.query(fila, [12, CONV, 'esperando', null, '[]', null]);
  });
  after(async () => {
    await base.pg.close();
  });
  const elControlador = () => {
    const c = new ControladorSandbox(base.db as unknown as BaseDatos, new MemoriaHistorial(redisEnMemoria()) as unknown as Historial, CONFIGURACION);
    c.entorno = { AGENTE_SANDBOX: '1' };
    c.ahoraMs = () => T0;
    return c;
  };

  it('el estado, el pulso y la salud leen de las tablas reales', async () => {
    const c = elControlador();
    const e = await c.conversacion(CONV, LOCAL);
    assert.equal(e.agenda.estado, 'ofrecidas');
    assert.equal(e.ultimoTurno?.mensajeId, '9');
    assert.deepEqual({ fase: e.rafaga.fase, restanteMs: e.rafaga.restanteMs, mensajes: e.rafaga.mensajes }, { fase: 'esperando', restanteMs: 3000, mensajes: 1 });
    const p = await c.pulso(CONV, LOCAL);
    assert.deepEqual(p.rafaga, e.rafaga);
    const s = await c.salud(LOCAL);
    assert.equal(s.consumo.gastado, 0);
    assert.equal(s.consumo.tope, 2_000_000);
    assert.equal(s.crm.ok, false, 'no hay CRM en la prueba');
    const vacia = await c.pulso('777', LOCAL);
    assert.equal(vacia.rafaga.fase, 'libre');
  });

  it('la versión del pulso cambia cuando un turno cambia de estado (también con ids de distinta longitud)', async () => {
    const c = elControlador();
    const antes = (await c.pulso(CONV, LOCAL)).version;
    assert.equal((await c.pulso(CONV, LOCAL)).version, antes, 'sin cambios, la misma versión');
    await base.pg.query(`UPDATE turnos SET estado = 'enviado', terminado_en = now() WHERE chatwoot_mensaje_id = 12`);
    await base.pg.query(`UPDATE conversaciones SET rafaga_en_espera = NULL WHERE chatwoot_conversacion_id = $1`, [CONV]);
    const despues = await c.pulso(CONV, LOCAL);
    assert.notEqual(despues.version, antes);
    assert.equal(despues.rafaga.fase, 'libre');
  });
});
