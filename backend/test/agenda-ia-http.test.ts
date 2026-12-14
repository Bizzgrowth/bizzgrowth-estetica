import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { Module, type INestApplication, type LoggerService } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import {
  PERMISOS,
  RUTAS_AGENTE_AGENDA_IA,
  erroresRespuestaApartarAgendaIa,
  erroresRespuestaConfirmarAgendaIa,
  erroresRespuestaFranjasAgendaIa,
  erroresRespuestaLiberarAgendaIa,
  erroresRespuestaValidarAgendaIa,
  FabricaRol,
} from '../../contratos/src/index';
import { AppModule } from '../src/app.module';
import { CONTROLADORES_AGENDA_IA, PROVEEDORES_AGENDA_IA } from '../src/modulos/agenda-ia';
import { RELOJ_AGENDA_IA } from '../src/modulos/agenda-ia/casos-agenda-ia';
import { ControladorAgendaIaAgente, ControladorAgendaIaPanel } from '../src/modulos/agenda-ia/controlador-agenda-ia';
import { Auditor } from '../src/nucleo/auditor';
import { BaseDatos } from '../src/nucleo/base-datos';
import { Configuracion } from '../src/nucleo/configuracion';
import { PERMISO, PUBLICO } from '../src/nucleo/decoradores';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { GuardiaServicio } from '../src/nucleo/guardia-servicio';
import { baseConTransaccion, crearCuenta, crearLead, crearServicio, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * de punta a punta por HTTP en 127.0.0.1: el cableado de Nest
 * (los proveedores reales, la guardia de sesiones real, `GuardiaServicio` y el
 * filtro de errores), con PGlite y el reloj fijo en el martes a las
 * 07:00 del negocio. Comprueba los 401 y 403, que las respuestas del agente
 * cumplen `contratos/src/agenda-ia.ts` y la prueba 7 de Andrés de punta a
 * punta. Ninguna llamada sale de la máquina. Los nombres son [EJEMPLO].
 */

const TOKEN = 'token-de-servicio-de-prueba-agenda-ia';
const AHORA = '2026-11-03T12:00:00Z';
const b = (fecha: string, hora: string) => `${fecha}T${hora}:00-05:00`;

let pg: PGlite;
let app: INestApplication;
let base: string;
let cuentaId: string;
const personas: Record<'admin' | 'asesora' | 'auditora' | 'profesional', string> = { admin: '', asesora: '', auditora: '', profesional: '' };
const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined, debug: () => undefined, verbose: () => undefined };

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  await crearServicio(pg, cuentaId, 'Plan');
  personas.admin = await crearUsuario(pg, cuentaId, '[EJEMPLO] Administradora', ['ADMIN']);
  personas.asesora = await crearUsuario(pg, cuentaId, '[EJEMPLO] Asesora', ['ASESOR']);
  personas.auditora = await crearUsuario(pg, cuentaId, '[EJEMPLO] Auditoría', ['AUDITORIA']);
  personas.profesional = await crearUsuario(pg, cuentaId, '[EJEMPLO] Profesional', ['PROFESIONAL']);
  const db = baseConTransaccion(pg);
  const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token, rol: 'user' }) } as never, comoBaseDatos(pg) as never);
  // Bajo tsx (esbuild) no se emiten los tipos de los constructores: se ponen los
  // que emite tsc para `GuardiaServicio`, que Nest instancia por `@UseGuards`
  // con la `Configuracion` de este módulo (en producción los trae el build).
  Reflect.defineMetadata('design:paramtypes', [Configuracion], GuardiaServicio);
  @Module({
    controllers: CONTROLADORES_AGENDA_IA,
    providers: [
      ...PROVEEDORES_AGENDA_IA,
      // El reloj de la prueba sustituye al real (mismo token, registrado después).
      { provide: RELOJ_AGENDA_IA, useValue: () => new Date(AHORA) },
      { provide: BaseDatos, useValue: db },
      { provide: Auditor, useValue: new Auditor(db as never) },
      { provide: Configuracion, useValue: { agenteTokenServicio: TOKEN } },
      GuardiaServicio,
      { provide: APP_GUARD, useValue: guardia },
    ],
  })
  class ModuloPrueba {}
  app = await NestFactory.create(ModuloPrueba, { logger: silencio });
  app.setGlobalPrefix('api');
  app.useGlobalFilters(new FiltroErrores());
  await app.listen(0, '127.0.0.1');
  base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
});

after(async () => {
  await app?.close();
  await pg.close();
});

type Metodo = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

/** Petición del panel: `usuario` es el id que la guardia de prueba lee como sesión. */
async function panel(metodo: Metodo, ruta: string, usuario: string | null, cuerpo?: unknown) {
  const cabeceras: Record<string, string> = { 'Content-Type': 'application/json' };
  if (usuario) cabeceras['Authorization'] = `Bearer ${usuario}`;
  const r = await fetch(`${base}/api/agenda-ia/${ruta}`, { method: metodo, headers: cabeceras, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  const texto = await r.text();
  return { estado: r.status, json: (texto ? JSON.parse(texto) : {}) as any };
}

/** Petición del agente a `/api/interno/agente/<ruta>` con el token de servicio (o el que se le pase). */
async function agente(metodo: 'GET' | 'POST', ruta: string, cuerpo?: unknown, token: string | null = TOKEN) {
  const cabeceras: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token !== null) cabeceras['Authorization'] = `Bearer ${token}`;
  const r = await fetch(`${base}/api/interno/agente/${ruta}`, { method: metodo, headers: cabeceras, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  const texto = await r.text();
  return { estado: r.status, json: (texto ? JSON.parse(texto) : {}) as any, texto };
}

describe('por HTTP', () => {
  it('el registro: AppModule monta los dos controladores; el agente va con token y el panel con permiso en cada ruta', () => {
    const controladores = (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AppModule) ?? []) as unknown[];
    const proveedores = (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AppModule) ?? []) as unknown[];
    for (const c of CONTROLADORES_AGENDA_IA) assert.ok(controladores.includes(c));
    for (const p of PROVEEDORES_AGENDA_IA) assert.ok(proveedores.includes(p));
    assert.ok(proveedores.includes(GuardiaServicio));
    assert.equal(Reflect.getMetadata(PUBLICO, ControladorAgendaIaAgente), true);
    assert.deepEqual(Reflect.getMetadata('__guards__', ControladorAgendaIaAgente), [GuardiaServicio]);
    assert.equal(Reflect.getMetadata(PUBLICO, ControladorAgendaIaPanel), undefined);
    for (const nombre of Object.getOwnPropertyNames(ControladorAgendaIaPanel.prototype).filter(n => n !== 'constructor')) {
      const permiso = Reflect.getMetadata(PERMISO, (ControladorAgendaIaPanel.prototype as any)[nombre]);
      assert.ok((PERMISOS as readonly string[]).includes(permiso), `${nombre}: ${permiso}`);
    }
    assert.ok(FabricaRol.desde('admin').puede('agenda-ia:administrar'));
    assert.ok(!FabricaRol.desde('user').puede('agenda-ia:ver'), 'el rol de plataforma user no la trae: la da el rol de negocio');
  });

  it('agente: sin token o con otro token 401; con el suyo responde, y apagada dice agenda_apagada', async () => {
    assert.equal((await agente('GET', RUTAS_AGENTE_AGENDA_IA.franjas, undefined, null)).estado, 401);
    assert.equal((await agente('GET', RUTAS_AGENTE_AGENDA_IA.franjas, undefined, 'otro-token')).estado, 401);
    assert.equal((await agente('POST', RUTAS_AGENTE_AGENDA_IA.apartar, {}, 'otro-token')).estado, 401);
    // Un usuario del panel no entra por la API interna.
    assert.equal((await agente('GET', RUTAS_AGENTE_AGENDA_IA.franjas, undefined, personas.admin)).estado, 401);
    const r = await agente('GET', RUTAS_AGENTE_AGENDA_IA.franjas);
    assert.equal(r.estado, 200);
    assert.deepEqual(r.json, { activa: false, zona: 'America/Bogota', motivo: 'agenda_apagada', franjas: [] });
  });

  it('panel: sin sesión 401; auditoría ve y no cambia; la asesora ve pero no cambia reglas; la administradora sí', async () => {
    assert.equal((await panel('GET', 'ajustes', null)).estado, 401);
    // la matriz de roles: AUDITORÍA «R» de la agenda; es de solo lectura.
    assert.equal((await panel('GET', 'ajustes', personas.auditora)).estado, 200);
    assert.equal((await panel('PATCH', 'ajustes', personas.auditora, { activo: true })).estado, 403);
    assert.equal((await panel('GET', 'calendario', personas.profesional)).estado, 403);
    for (const ruta of ['ajustes', 'calendario?dias=7', 'bloqueos', 'reservas', 'historial']) {
      assert.equal((await panel('GET', ruta, personas.asesora)).estado, 200, ruta);
    }
    assert.equal((await panel('PATCH', 'ajustes', personas.asesora, { activo: true })).estado, 403);
    assert.equal((await panel('PUT', 'horario/3', personas.asesora, { activo: true, inicio: '08:00', fin: '17:00' })).estado, 403);
    assert.equal((await panel('POST', 'bloqueos', personas.asesora, { fecha: '2026-11-04' })).estado, 403);

    for (const dia of [1, 2, 3, 4, 5, 6]) {
      assert.equal((await panel('PUT', `horario/${dia}`, personas.admin, { activo: true, inicio: '08:00', fin: '17:00' })).estado, 200);
    }
    const encender = await panel('PATCH', 'ajustes', personas.admin, { activo: true });
    assert.equal(encender.estado, 200);
    assert.equal(encender.json.ajustes.activo, true);
    assert.equal((await panel('PATCH', 'ajustes', personas.admin, { capacidadFranja: 0 })).estado, 422);
    // la caducidad de las apartadas, de 1 a 168 h, solo con administrar.
    assert.equal((await panel('PATCH', 'ajustes', personas.asesora, { caducidadHoras: 48 })).estado, 403);
    assert.equal((await panel('PATCH', 'ajustes', personas.admin, { caducidadHoras: 0 })).estado, 422);
    assert.equal((await panel('PATCH', 'ajustes', personas.admin, { caducidadHoras: 169 })).estado, 422);
    const caducidad = await panel('PATCH', 'ajustes', personas.admin, { caducidadHoras: 24 });
    assert.equal(caducidad.estado, 200);
    assert.equal(caducidad.json.ajustes.caducidadHoras, 24);
  });

  it('agente: las cuatro respuestas cumplen el contrato y no llevan datos del cliente', async () => {
    const franjas = await agente('GET', `${RUTAS_AGENTE_AGENDA_IA.franjas}?desde=2026-11-04&dias=2&servicio=Plan`);
    assert.equal(franjas.estado, 200);
    assert.deepEqual(erroresRespuestaFranjasAgendaIa(franjas.json), []);
    assert.equal(franjas.json.franjas[0].inicio, b('2026-11-04', '08:00'));
    assert.equal((await agente('GET', `${RUTAS_AGENTE_AGENDA_IA.franjas}?dias=99`)).estado, 422);

    for (const inicio of [b('2026-11-04', '10:00'), b('2026-11-03', '08:30'), b('2026-11-08', '10:00')]) {
      const v = await agente('POST', RUTAS_AGENTE_AGENDA_IA.validar, { inicio });
      assert.equal(v.estado, 200);
      assert.deepEqual(erroresRespuestaValidarAgendaIa(v.json), [], inicio);
    }
    assert.equal((await agente('POST', RUTAS_AGENTE_AGENDA_IA.validar, { inicio: '2026-11-04 10:00' })).estado, 422);

    const lead = await crearLead(pg, cuentaId);
    const ok = await agente('POST', RUTAS_AGENTE_AGENDA_IA.apartar, {
      inicio: b('2026-11-04', '10:00'),
      conversacionId: '9412736',
      servicio: 'Plan',
      idempotencia: 'cw-9412736-msg-1',
      leadId: lead,
    });
    assert.equal(ok.estado, 200);
    assert.deepEqual(erroresRespuestaApartarAgendaIa(ok.json), []);
    assert.equal(ok.json.ok, true);
    for (const prohibido of ['Lead Prueba', '+57300', lead, 'Plan', '9412736']) assert.ok(!ok.texto.includes(prohibido), prohibido);
    assert.equal((await agente('POST', RUTAS_AGENTE_AGENDA_IA.apartar, { inicio: b('2026-11-04', '10:00'), conversacionId: '9412736', idempotencia: 'cw-9412736-msg-1', servicio: 'Plan', leadId: lead })).json.reservaId, ok.json.reservaId, 'idempotente');

    // Regla: sin el servicio de interés (o con «Asesoría» sola), 422 con `servicioInteres`.
    for (const sin of [{}, { servicio: 'Asesoría' }]) {
      const r = await agente('POST', RUTAS_AGENTE_AGENDA_IA.apartar, { inicio: b('2026-11-04', '11:00'), conversacionId: '414', idempotencia: 'cw-414-msg-1', ...sin });
      assert.equal(r.estado, 422, JSON.stringify(sin));
      assert.equal(r.json.detalles[0].campo, 'servicioInteres', r.texto);
    }
    const escalada = await agente('POST', RUTAS_AGENTE_AGENDA_IA.apartar, { inicio: b('2026-11-03', '08:30'), conversacionId: '413', idempotencia: 'cw-413-msg-1', servicio: 'Plan' });
    assert.deepEqual(erroresRespuestaApartarAgendaIa(escalada.json), []);
    assert.equal(escalada.json.motivo, 'menos_de_margen');

    const liberar = await agente('POST', RUTAS_AGENTE_AGENDA_IA.liberar, { reservaId: ok.json.reservaId });
    assert.equal(liberar.estado, 200);
    assert.deepEqual(erroresRespuestaLiberarAgendaIa(liberar.json), []);
    assert.deepEqual(liberar.json, { ok: true, estado: 'liberada' });
    assert.equal((await agente('POST', RUTAS_AGENTE_AGENDA_IA.apartar, { inicio: b('2026-11-04', '10:00') })).estado, 422);
  });

  it('Marketing bloquea una franja con un clic y la IA deja de ofrecerla al instante; al desbloquearla vuelve (prueba 7)', async () => {
    const consulta = `${RUTAS_AGENTE_AGENDA_IA.franjas}?desde=2026-11-05&dias=1`;
    const antes = (await agente('GET', consulta)).json.franjas.map((f: { inicio: string }) => f.inicio) as string[];
    assert.ok(antes.includes(b('2026-11-05', '11:00')));
    const bloqueo = await panel('POST', 'bloqueos', personas.admin, { fecha: '2026-11-05', desde: '11:00', hasta: '12:00' });
    assert.equal(bloqueo.estado, 201);
    const durante = (await agente('GET', consulta)).json.franjas.map((f: { inicio: string }) => f.inicio) as string[];
    assert.deepEqual(durante, antes.filter(i => i !== b('2026-11-05', '11:00')));
    assert.equal((await panel('DELETE', `bloqueos/${bloqueo.json.id}`, personas.admin)).estado, 200);
    assert.deepEqual((await agente('GET', consulta)).json.franjas.map((f: { inicio: string }) => f.inicio), antes);
    const historial = await panel('GET', 'historial', personas.asesora);
    assert.ok(historial.json.some((h: { accion: string; actor: string }) => h.accion === 'agenda_ia_bloqueo_eliminado' && h.actor === '[EJEMPLO] Administradora'));
  });

  it('confirmar: 401 sin token, 422 con un cuerpo inválido, 200 con cada resultado de negocio (contrato) y sin datos del cliente', async () => {
    const apartar = await agente('POST', RUTAS_AGENTE_AGENDA_IA.apartar, { inicio: b('2026-11-07', '10:00'), conversacionId: '7412', idempotencia: 'cw-7412-msg-1', servicio: 'Plan' });
    assert.equal(apartar.json.ok, true);
    const reservaId = apartar.json.reservaId as string;
    const completa = { reservaId, conversacionId: '7412', perfil: ['nombre', 'documento'] };
    assert.equal((await agente('POST', RUTAS_AGENTE_AGENDA_IA.confirmar, completa, null)).estado, 401);
    assert.equal((await agente('POST', RUTAS_AGENTE_AGENDA_IA.confirmar, completa, 'otro-token')).estado, 401);
    assert.equal((await agente('POST', RUTAS_AGENTE_AGENDA_IA.confirmar, completa, personas.admin)).estado, 401, 'una sesión del panel no entra');
    for (const malo of [{}, { ...completa, perfil: ['telefono'] }, { ...completa, reservaId: 'x' }, { ...completa, nombre: 'Ana' }]) {
      assert.equal((await agente('POST', RUTAS_AGENTE_AGENDA_IA.confirmar, malo)).estado, 422, JSON.stringify(malo));
    }
    const incompleta = await agente('POST', RUTAS_AGENTE_AGENDA_IA.confirmar, { ...completa, perfil: ['nombre'] });
    assert.equal(incompleta.estado, 200);
    assert.deepEqual(erroresRespuestaConfirmarAgendaIa(incompleta.json), []);
    assert.deepEqual(incompleta.json.faltan, ['documento']);
    const ajena = await agente('POST', RUTAS_AGENTE_AGENDA_IA.confirmar, { ...completa, conversacionId: '7413' });
    assert.equal(ajena.estado, 200);
    assert.equal(ajena.json.motivo, 'otra_conversacion');
    const ok = await agente('POST', RUTAS_AGENTE_AGENDA_IA.confirmar, completa);
    assert.equal(ok.estado, 200);
    assert.deepEqual(erroresRespuestaConfirmarAgendaIa(ok.json), []);
    assert.deepEqual(ok.json, { ok: true, reservaId, inicio: b('2026-11-07', '10:00'), fin: b('2026-11-07', '11:00'), estado: 'confirmada' });
    for (const prohibido of ['7412', 'Plan', '@']) assert.ok(!ok.texto.includes(prohibido), prohibido);
    assert.deepEqual((await agente('POST', RUTAS_AGENTE_AGENDA_IA.confirmar, completa)).json, ok.json, 'idempotente');
    const enPanel = await panel('GET', 'reservas?estado=confirmada', personas.asesora);
    assert.equal(enPanel.json.find((r: { id: string }) => r.id === reservaId).decididaPor, 'Agente de IA');
  });

  it('reservas: la asesora confirma (200); la auditora y el profesional, no (403)', async () => {
    const r = await agente('POST', RUTAS_AGENTE_AGENDA_IA.apartar, { inicio: b('2026-11-06', '10:00'), conversacionId: '500', idempotencia: 'cw-500-msg-1', servicio: 'Plan' });
    assert.equal(r.json.ok, true);
    const id = r.json.reservaId as string;
    assert.equal((await panel('POST', `reservas/${id}/confirmar`, null, {})).estado, 401);
    assert.equal((await panel('POST', `reservas/${id}/confirmar`, personas.auditora, {})).estado, 403);
    assert.equal((await panel('POST', `reservas/${id}/confirmar`, personas.profesional, {})).estado, 403);
    const confirmada = await panel('POST', `reservas/${id}/confirmar`, personas.asesora, { nota: 'Confirmó por WhatsApp' });
    assert.equal(confirmada.estado, 200);
    assert.equal(confirmada.json.estado, 'confirmada');
    assert.equal(confirmada.json.decididaPor, '[EJEMPLO] Asesora');
    // una confirmada ya no caduca.
    assert.equal(confirmada.json.caducaEn, null);
    assert.equal(confirmada.json.motivoLiberacion, null);
    assert.equal((await panel('POST', `reservas/${id}/confirmar`, personas.asesora, {})).estado, 409);
  });
});
