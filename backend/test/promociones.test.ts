import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Module, type INestApplication, type LoggerService } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import {
  ACCIONES_RESERVADAS,
  AJUSTES_PROMOCIONES_099,
  AJUSTES_PROMOCIONES_102,
  MATRIZ_ROLES,
  MODULOS,
  ROLES_NEGOCIO,
  estadoPromocion,
  fechaBogota,
  validarEntradaPromocion,
} from '../../contratos/src/index';
import { CuentaDelAgente } from '../src/modulos/modulo-ia/casos-ia-agente';
import { CasosPromociones, promocionesVigentes } from '../src/modulos/promociones/casos-promociones';
import { ControladorPromociones, ControladorPromocionesAgenteInterno } from '../src/modulos/promociones/controlador-promociones';
import { Auditor } from '../src/nucleo/auditor';
import { Configuracion } from '../src/nucleo/configuracion';
import { PERMISO } from '../src/nucleo/decoradores';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { GuardiaServicio } from '../src/nucleo/guardia-servicio';
import { auditoriaDe, baseConTransaccion, contextoDe, crearCuenta, crearServicio, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';
import { codigosDePrueba } from './apoyo-promociones-codigo';

/**
 * Módulo «Promociones»: la tabla y sus permisos, las validaciones, la auditoría, la vigencia en el
 * borde de medianoche del negocio, lo que recibe el agente y la guardia por HTTP (403 sin permiso). Datos inventados.
 */

const SQL_099 = '';
const SQL_102 = '';
const ordenado = (lista: Iterable<string>) => [...new Set(lista)].sort();

describe('contrato: validación y estado', () => {
  const valida = { servicioId: randomUUID(), inicio: '2026-12-01', fin: '2026-12-15', descripcion: 'Asesoría al 50 % para plan en diciembre.', habilitada: true };

  it('acepta una promoción completa y normaliza la descripción', () => {
    const r = validarEntradaPromocion({ ...valida, descripcion: '  Asesoría al 50 %\r\npara plan.  ' });
    assert.deepEqual(r.detalles, []);
    assert.equal(r.valor?.descripcion, 'Asesoría al 50 %\npara plan.');
  });

  it('fin antes de inicio, fechas que no existen, servicio sin elegir y descripción vacía o larga: rechazadas', () => {
    const campos = (cuerpo: unknown) => validarEntradaPromocion(cuerpo).detalles.map(d => d.campo);
    assert.deepEqual(campos({ ...valida, fin: '2026-11-30' }), ['fin']);
    assert.deepEqual(campos({ ...valida, inicio: '2026-02-30' }), ['inicio']);
    assert.deepEqual(campos({ ...valida, servicioId: 'plan' }), ['servicioId']);
    assert.deepEqual(campos({ ...valida, descripcion: '   ' }), ['descripcion']);
    assert.deepEqual(campos({ ...valida, descripcion: 'x'.repeat(601) }), ['descripcion']);
    assert.deepEqual(campos({ ...valida, habilitada: 'si' }), ['habilitada']);
    assert.deepEqual(campos(null), ['cuerpo']);
    assert.equal(validarEntradaPromocion({ ...valida, fin: valida.inicio }).valor?.fin, valida.inicio, 'un solo día vale');
  });

  it('el estado: apagada manda; programada, vigente (bordes incluidos) y terminada', () => {
    const p = { inicio: '2026-12-01', fin: '2026-12-15', habilitada: true };
    assert.equal(estadoPromocion(p, '2026-11-30'), 'programada');
    assert.equal(estadoPromocion(p, '2026-12-01'), 'vigente');
    assert.equal(estadoPromocion(p, '2026-12-15'), 'vigente');
    assert.equal(estadoPromocion(p, '2026-12-16'), 'terminada');
    assert.equal(estadoPromocion({ ...p, habilitada: false }, '2026-12-05'), 'apagada');
  });

  it('fechaBogota: la medianoche del negocio es las 05:00 UTC', () => {
    assert.equal(fechaBogota(new Date('2026-12-01T04:59:59.999Z')), '2026-11-30');
    assert.equal(fechaBogota(new Date('2026-12-01T05:00:00.000Z')), '2026-12-01');
  });

  it('un módulo «Promociones» en el menú; administrar es su acción reservada, de ADMIN y (102) de SUPERVISOR', () => {
    assert.deepEqual(MODULOS.filter(m => m.permiso.startsWith('promociones:')), [{ nombre: 'Promociones', ruta: '/panel/promociones', permiso: 'promociones:ver' }]);
    assert.equal(ACCIONES_RESERVADAS['promociones:administrar'], 'promociones:ver');
    assert.deepEqual(ROLES_NEGOCIO.filter(rol => 'promociones:administrar' in MATRIZ_ROLES[rol]), ['ADMIN', 'SUPERVISOR']);
    assert.deepEqual(AJUSTES_PROMOCIONES_102.map(a => `${a.rol} ${a.permiso} ${a.ambito}`), ['SUPERVISOR promociones:administrar todos']);
    assert.deepEqual(ROLES_NEGOCIO.filter(rol => 'promociones:ver' in MATRIZ_ROLES[rol]), ['ADMIN', 'SUPERVISOR', 'ASESOR', 'RECEPCION', 'AUDITORIA']);
  });
});

describe('099: tabla y permisos', () => {
  let pg: PGlite;
  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
  });
  after(async () => {
    await pg?.close();
  });



  it('la base rechaza fin antes de inicio y una descripción vacía', async () => {
    const cuentaId = await crearCuenta(pg);
    const proc = await crearServicio(pg, cuentaId, 'Servicio de ejemplo');
    const insertar = (inicio: string, fin: string, descripcion: string) =>
      pg.query(`INSERT INTO promociones (id, cuenta_id, servicio_id, descripcion, inicio, fin) VALUES ($1, $2, $3, $4, $5, $6)`, [randomUUID(), cuentaId, proc, descripcion, inicio, fin]);
    await assert.rejects(insertar('2026-12-10', '2026-12-09', 'Descripción suficiente.'), /promociones_fin_desde_inicio/);
    await assert.rejects(insertar('2026-12-10', '2026-12-10', '   '), /check/i);
  });

  it('correrla otra vez no cambia nada', async () => {
    const antes = (await pg.query(`SELECT * FROM rol_permisos WHERE permiso_codigo LIKE 'promociones:%' ORDER BY 1, 2`)).rows;
    await pg.exec(SQL_099);
    await pg.exec(SQL_102);
    assert.deepEqual((await pg.query(`SELECT * FROM rol_permisos WHERE permiso_codigo LIKE 'promociones:%' ORDER BY 1, 2`)).rows, antes);
  });
});

describe('casos: crear, editar, encender, auditoría y vigencia', () => {
  let pg: PGlite;
  let casos: CasosPromociones;
  let cuentaId: string;
  let adminId: string;
  let plan: string;
  let masaje: string;
  let inactivo: string;
  const ctx = () => contextoDe(cuentaId, adminId, 'user', 'Gestión de prueba');

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    cuentaId = await crearCuenta(pg);
    adminId = await crearUsuario(pg, cuentaId, 'Gestión de prueba', ['ADMIN']);
    plan = await crearServicio(pg, cuentaId, 'Servicio de ejemplo');
    masaje = await crearServicio(pg, cuentaId, 'Masaje reductor');
    inactivo = await crearServicio(pg, cuentaId, 'Servicio H retirado', { activo: false });
    const base = baseConTransaccion(pg);
    casos = new CasosPromociones(base as never, new Auditor(base as never), codigosDePrueba.cifrador, codigosDePrueba.sellador, { agenteTokenServicio: null });
    casos.reloj = () => new Date('2026-11-18T15:00:00Z');
  });
  after(async () => {
    await pg?.close();
  });

  it('crea con el nombre del catálogo (sin copiarlo) y deja quién en la auditoría', async () => {
    const p = await casos.crear(ctx(), { servicioId: plan, inicio: '2026-11-18', fin: '2026-11-30', descripcion: 'Asesoría al 50 % para plan.', habilitada: true });
    assert.equal(p.servicio, 'Servicio de ejemplo');
    assert.equal(p.estado, 'vigente');
    assert.equal(p.laConoceElAsistente, true);
    const columnas = (await pg.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'promociones'`)).rows.map(f => f.column_name);
    assert.ok(!columnas.some(c => c.includes('nombre')), 'el nombre del servicio no se guarda en la promoción');
    const [registro] = await auditoriaDe(pg, 'promocion_creada');
    assert.equal(registro?.actor_id, adminId);
    assert.equal(registro?.recurso_id, p.id);
    assert.equal(registro?.despues.servicioId, plan);
  });

  it('rechaza un servicio que no existe, de otra cuenta o inactivo, y fin antes de inicio', async () => {
    const otraCuenta = await crearCuenta(pg);
    const ajeno = await crearServicio(pg, otraCuenta, 'Plan de otro negocio');
    const base = { inicio: '2026-12-01', fin: '2026-12-31', descripcion: 'Una descripción suficiente.', habilitada: true };
    for (const servicioId of [randomUUID(), ajeno, inactivo]) {
      await assert.rejects(casos.crear(ctx(), { ...base, servicioId }), (e: Error & { detalles?: { campo: string }[] }) => e.detalles?.[0]?.campo === 'servicioId');
    }
    await assert.rejects(casos.crear(ctx(), { ...base, servicioId: plan, fin: '2026-11-30' }), (e: Error & { detalles?: { campo: string }[] }) => e.detalles?.[0]?.campo === 'fin');
  });

  it('editar y el interruptor quedan en la auditoría con su acción', async () => {
    const p = await casos.crear(ctx(), { servicioId: masaje, inicio: '2026-12-01', fin: '2026-12-10', descripcion: 'Dos sesiones por el precio de una.', habilitada: false });
    assert.equal(p.estado, 'apagada');
    const editada = await casos.editar(ctx(), p.id, { servicioId: masaje, inicio: '2026-12-01', fin: '2026-12-20', descripcion: 'Dos sesiones por el precio de una.', habilitada: false });
    assert.equal(editada.fin, '2026-12-20');
    assert.equal((await auditoriaDe(pg, 'promocion_editada')).find(r => r.recurso_id === p.id)?.antes.fin, '2026-12-10');
    const encendida = await casos.cambiarInterruptor(ctx(), p.id, { habilitada: true });
    assert.equal(encendida.estado, 'programada');
    assert.equal((await auditoriaDe(pg, 'promocion_encendida')).find(r => r.recurso_id === p.id)?.actor_id, adminId);
    await casos.cambiarInterruptor(ctx(), p.id, { habilitada: false });
    assert.equal((await auditoriaDe(pg, 'promocion_apagada')).filter(r => r.recurso_id === p.id).length, 1);
    await assert.rejects(casos.cambiarInterruptor(ctx(), p.id, { habilitada: 'si' }));
    await assert.rejects(casos.editar(ctx(), randomUUID(), {}), /No encontramos esa promoción/);
  });

  it('el agente recibe solo las encendidas y vigentes, con el servicio activo; nada con el módulo apagado', async () => {
    const otra = await crearCuenta(pg);
    const proc = await crearServicio(pg, otra, 'Hidratación facial');
    const retirado = await crearServicio(pg, otra, 'Servicio I retirado');
    const c = { ...contextoDe(otra, adminId), cuentaId: otra };
    const crear = (servicioId: string, inicio: string, fin: string, habilitada: boolean, descripcion: string) => casos.crear(c, { servicioId, inicio, fin, descripcion, habilitada });
    await crear(proc, '2026-11-01', '2026-11-30', true, 'Vigente y encendida: va.');
    await crear(proc, '2026-11-01', '2026-11-30', false, 'Vigente pero apagada: no va.');
    await crear(proc, '2026-11-19', '2026-11-30', true, 'Empieza mañana: no va.');
    await crear(proc, '2026-11-01', '2026-11-17', true, 'Terminó ayer: no va.');
    await crear(proc, '2026-11-18', '2026-11-18', true, 'Solo hoy: va.');
    await crear(retirado, '2026-11-01', '2026-11-30', true, 'Su servicio queda inactivo: no va.');
    await pg.query(`UPDATE servicios SET activo = false WHERE id = $1`, [retirado]);
    const r = await casos.paraAgente(otra);
    assert.equal(r.hoy, '2026-11-18');
    assert.deepEqual(r.promociones.map(p => p.descripcion), ['Solo hoy: va.', 'Vigente y encendida: va.']);
    // más `ref` (el id de la promoción, para recordar en la conversación cuál se validó con su código).
    assert.deepEqual(Object.keys(r.promociones[0]!).sort(), ['descripcion', 'fin', 'inicio', 'ref', 'servicio'], 'sin datos de personas ni nada más');
  });

  it('borde de medianoche en la zona del negocio: entra a las 00:00 del inicio y sale a las 00:00 del día siguiente al fin', async () => {
    const cuenta = await crearCuenta(pg);
    const proc = await crearServicio(pg, cuenta, 'Servicio de ejemplo');
    await casos.crear({ ...contextoDe(cuenta, adminId), cuentaId: cuenta }, { servicioId: proc, inicio: '2026-11-20', fin: '2026-11-20', descripcion: 'Solo el 20 de noviembre.', habilitada: true });
    const en = async (iso: string) => {
      casos.reloj = () => new Date(iso);
      return (await casos.paraAgente(cuenta)).promociones.length;
    };
    try {
      assert.equal(await en('2026-11-20T04:59:59.999Z'), 0, ' 23:59:59 en la zona del negocio');
      assert.equal(await en('2026-11-20T05:00:00.000Z'), 1, ' 00:00 en la zona del negocio');
      assert.equal(await en('2026-11-21T04:59:59.999Z'), 1, ' 23:59:59 en la zona del negocio (en UTC ya es 21)');
      assert.equal(await en('2026-11-21T05:00:00.000Z'), 0, ' 00:00 en la zona del negocio');
    } finally {
      casos.reloj = () => new Date('2026-11-18T15:00:00Z');
    }
    assert.equal((await promocionesVigentes(comoBaseDatos(pg) as never, cuenta, '2026-11-20')).length, 1);
  });

  it('la configuración trae solo servicios activos y sin precios', async () => {
    const r = await casos.configuracion(ctx());
    assert.deepEqual(r.servicios.map(p => p.nombre), ['Masaje reductor', 'Servicio de ejemplo']);
    // más la categoría (para «¿A qué aplica?» → Categorías); sin precios.
    assert.deepEqual(Object.keys(r.servicios[0]!).sort(), ['categoria', 'id', 'nombre']);
  });
});

//*****************************************************************//
//****  Por HTTP, con la guardia real                           ****//
//*****************************************************************//

const TOKEN_AGENTE = 'token-de-servicio-de-prueba-promociones-0001';
const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined, debug: () => undefined, verbose: () => undefined };

describe('API por HTTP: permisos del módulo', () => {
  let pg: PGlite;
  let app: INestApplication;
  let url: string;
  let cuentaId: string;
  let plan: string;
  const quien: Record<'admin' | 'asesora' | 'auditora' | 'ia' | 'profesional', string> = { admin: '', asesora: '', auditora: '', ia: '', profesional: '' };

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    cuentaId = await crearCuenta(pg);
    plan = await crearServicio(pg, cuentaId, 'Servicio de ejemplo');
    quien.admin = await crearUsuario(pg, cuentaId, 'Gestión', ['ADMIN']);
    quien.asesora = await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']);
    quien.auditora = await crearUsuario(pg, cuentaId, 'Auditora', ['AUDITORIA']);
    quien.ia = await crearUsuario(pg, cuentaId, 'Persona de IA', ['IA']);
    quien.profesional = await crearUsuario(pg, cuentaId, 'Profesional', ['PROFESIONAL']);
    const base = baseConTransaccion(pg);
    const casos = new CasosPromociones(base as never, new Auditor(base as never), codigosDePrueba.cifrador, codigosDePrueba.sellador, { agenteTokenServicio: null });
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token, rol: 'user' }) } as never, comoBaseDatos(pg) as never);
    Reflect.defineMetadata('design:paramtypes', [Configuracion], GuardiaServicio);
    @Module({
      controllers: [ControladorPromociones, ControladorPromocionesAgenteInterno],
      providers: [
        { provide: CasosPromociones, useValue: casos },
        { provide: CuentaDelAgente, useValue: { id: async () => cuentaId } },
        { provide: Configuracion, useValue: { agenteTokenServicio: TOKEN_AGENTE } },
        GuardiaServicio,
        { provide: APP_GUARD, useValue: guardia },
      ],
    })
    class ModuloPrueba {}
    app = await NestFactory.create(ModuloPrueba, { logger: silencio });
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new FiltroErrores());
    await app.listen(0, '127.0.0.1');
    url = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });

  after(async () => {
    await app?.close();
    await pg?.close();
  });

  async function pedir(ruta: string, token: string, metodo = 'GET', cuerpo?: unknown): Promise<{ estado: number; cuerpo: any }> {
    const r = await fetch(`${url}/api/${ruta}`, {
      method: metodo,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'x-cuenta-id': cuentaId },
      ...(cuerpo === undefined ? {} : { body: JSON.stringify(cuerpo) }),
    });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null };
  }

  const nueva = () => ({ servicioId: plan, inicio: fechaBogota(), fin: fechaBogota(), descripcion: 'Asesoría al 50 % solo hoy.', habilitada: true });

  it('cada ruta pide su permiso', () => {
    const p = ControladorPromociones.prototype;
    assert.equal(Reflect.getMetadata(PERMISO, p.listar), 'promociones:ver');
    for (const m of [p.configuracion, p.crear, p.editar, p.interruptor, p.borrar]) assert.equal(Reflect.getMetadata(PERMISO, m), 'promociones:administrar');
  });

  it('ADMIN crea, edita y apaga', async () => {
    const creada = await pedir('promociones', quien.admin, 'POST', nueva());
    assert.equal(creada.estado, 201);
    assert.equal((await pedir(`promociones/${creada.cuerpo.id}`, quien.admin, 'PATCH', { ...nueva(), descripcion: 'Asesoría al 50 % solo hoy, plan.' })).estado, 200);
    assert.equal((await pedir(`promociones/${creada.cuerpo.id}/habilitada`, quien.admin, 'PUT', { habilitada: false })).cuerpo.estado, 'apagada');
    assert.equal((await pedir('promociones', quien.admin, 'POST', { ...nueva(), fin: '2000-01-01' })).estado, 422);
  });

  it('la asesora ve la lista pero no crea ni abre la configuración (403)', async () => {
    assert.equal((await pedir('promociones', quien.asesora)).estado, 200);
    assert.equal((await pedir('promociones', quien.asesora, 'POST', nueva())).estado, 403);
    assert.equal((await pedir('promociones/configuracion', quien.asesora)).estado, 403);
  });

  it('AUDITORÍA solo consulta; la persona de IA y el profesional, sin el módulo: 403', async () => {
    assert.equal((await pedir('promociones', quien.auditora)).estado, 200);
    assert.equal((await pedir('promociones', quien.auditora, 'POST', nueva())).estado, 403);
    assert.equal((await pedir('promociones', quien.ia)).estado, 403);
    assert.equal((await pedir('promociones', quien.profesional)).estado, 403);
  });

  it('la ruta del agente: con el token de servicio; sin él, 401; solo lectura', async () => {
    const r = await pedir('interno/agente/promociones', TOKEN_AGENTE);
    assert.equal(r.estado, 200);
    assert.equal(r.cuerpo.hoy, fechaBogota());
    assert.equal((await pedir('interno/agente/promociones', quien.admin)).estado, 401);
    assert.equal((await pedir('interno/agente/promociones', TOKEN_AGENTE, 'POST', nueva())).estado, 404);
  });
});
