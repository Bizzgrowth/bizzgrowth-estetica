import 'reflect-metadata';
import { AppModule } from '../src/app.module';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { Reflector } from '@nestjs/core';
import { FabricaRol, PERMISO_EXPORTAR } from '../../contratos/src/index';
import { CasosExportacion, COLUMNAS, ENTIDADES, TOPE_FILAS, type ArchivoExportado } from '../src/modulos/ajustes/casos-exportacion';
import { ControladorExportacion } from '../src/modulos/http/controladores';
import { Auditor } from '../src/nucleo/auditor';
import { Cifrador } from '../src/nucleo/cifrador';
import { PERMISO } from '../src/nucleo/decoradores';
import { ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import {
  auditoriaDe,
  baseConTransaccion,
  cifradorTransparente,
  contextoDe,
  crearCitaDirecta,
  crearCuenta,
  crearProfesional,
  crearLead,
  crearCliente,
  crearUsuario,
} from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * «Exportar datos» reducido a lo que pide la política («Exportar
 * información»): clientes, leads y citas en CSV, con rango de fechas
 * opcional; cada exportación en la auditoría; los datos personales cifrados en
 * la base y en claro solo en el archivo; un solo permiso de módulo,
 * `exportar:gestionar` (077), con el mismo alcance que tenía
 * `auditoria:exportar`. Justificación: `analisis-negocio/EXPORTAR-MINIMO.md`.
 * PostgreSQL real (PGlite) con el migrador real; datos inventados.
 */

let pg: PGlite;
const db = () => baseConTransaccion(pg);
const cifrador = new Cifrador({ cifradoClave: randomBytes(32) } as never);
const casos = (c: unknown = cifrador) => new CasosExportacion(db() as never, c as never, new Auditor(db() as never));

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

function lineas(archivo: ArchivoExportado): string[] {
  return archivo.contenido.slice(1).split('\r\n');
}

function cabecera(columnas: readonly string[]): string {
  return columnas.map(c => `"${c}"`).join(',');
}

describe('exportar datos: qué sale', () => {
  it('solo clientes, leads y citas; lo que salió de la pantalla responde 400', async () => {
    assert.deepEqual([...ENTIDADES], ['clientes', 'leads', 'citas']);
    const cuentaId = await crearCuenta(pg);
    const admin = await crearUsuario(pg, cuentaId, 'Gerencia', ['ADMIN']);
    for (const quitada of ['ordenes', 'cortes', 'exclusiones', 'conversaciones', 'auditoria', 'llamadas']) {
      await assert.rejects(casos().exportar(contextoDe(cuentaId, admin), quitada, {}), ErrorValidacion, quitada);
    }
  });

  it('clientes: cifrados en la base, en claro en el CSV, con BOM y la cabecera de sus columnas', async () => {
    const cuentaId = await crearCuenta(pg);
    const admin = await crearUsuario(pg, cuentaId, 'Gerencia', ['ADMIN']);
    await crearCliente(pg, cuentaId, {
      nombres: cifrador.cifrar('María José'),
      primerApellido: cifrador.cifrar('Pérez'),
      documento: cifrador.cifrar('1000000001'),
      telefono: cifrador.cifrar('+573001112233'),
      email: cifrador.cifrar('maria@ejemplo.co'),
    });
    const enBase = await pg.query<{ nombres_cifrado: string }>(`SELECT nombres_cifrado FROM clientes WHERE cuenta_id = $1`, [cuentaId]);
    assert.ok(!enBase.rows[0]!.nombres_cifrado.includes('María'), 'en la base sigue cifrado');

    const archivo = await casos().exportar(contextoDe(cuentaId, admin), 'clientes', {});
    assert.equal(archivo.contenido.charCodeAt(0), 0xfeff);
    assert.match(archivo.nombre, /^clientes-\d{4}-\d{2}-\d{2}\.csv$/);
    assert.equal(archivo.filas, 1);
    const [primera, fila] = lineas(archivo);
    assert.equal(primera, cabecera(COLUMNAS.clientes));
    assert.ok(fila!.includes('"María José","Pérez"'), fila);
    // El «+» del teléfono lleva el apóstrofo que neutraliza fórmulas: Excel lo muestra como texto, sin él.
    assert.ok(fila!.includes(`"1000000001","'+573001112233","maria@ejemplo.co"`), fila);
    assert.deepEqual(archivo.avisos, []);
  });

  it('la respuesta es solo el archivo: sin formato, esquema ni huella', async () => {
    const cuentaId = await crearCuenta(pg);
    const admin = await crearUsuario(pg, cuentaId, 'Gerencia', ['ADMIN']);
    const archivo = await casos(cifradorTransparente).exportar(contextoDe(cuentaId, admin), 'leads', { formato: 'json' });
    assert.deepEqual(Object.keys(archivo).sort(), ['avisos', 'contenido', 'entidad', 'filas', 'nombre']);
    assert.match(archivo.nombre, /\.csv$/, 'siempre CSV, aunque se pida otro formato');
  });

  it('leads y citas con rango: leads por su ingreso, citas por su inicio (días del negocio, «hasta» incluido)', async () => {
    const cuentaId = await crearCuenta(pg);
    const admin = await crearUsuario(pg, cuentaId, 'Gerencia', ['ADMIN']);
    const dentro = await crearLead(pg, cuentaId);
    const fuera = await crearLead(pg, cuentaId);
    await pg.query(`UPDATE leads SET creado_en = '2026-10-31T23:30:00-05:00' WHERE id = $1`, [dentro]);
    await pg.query(`UPDATE leads SET creado_en = '2026-11-01T00:00:00-05:00' WHERE id = $1`, [fuera]);
    const leads = await casos(cifradorTransparente).exportar(contextoDe(cuentaId, admin), 'leads', { desde: '2026-10-01', hasta: '2026-10-31' });
    assert.equal(leads.filas, 1);
    assert.equal(leads.nombre, 'leads-2026-10-01_2026-10-31.csv');
    assert.ok(lineas(leads)[1]!.startsWith(`"${dentro}"`));

    const cliente = await crearCliente(pg, cuentaId);
    const profesional = await crearProfesional(pg, cuentaId);
    const cita = await crearCitaDirecta(pg, { cuentaId, clienteId: cliente, profesionalId: profesional, inicio: '2026-10-15T15:00:00Z', creadoEn: '2026-09-01T15:00:00Z' });
    await crearCitaDirecta(pg, { cuentaId, clienteId: cliente, profesionalId: profesional, inicio: '2026-11-15T15:00:00Z', creadoEn: '2026-10-15T15:00:00Z' });
    const citas = await casos(cifradorTransparente).exportar(contextoDe(cuentaId, admin), 'citas', { desde: '2026-10-01', hasta: '2026-10-31' });
    assert.equal(citas.filas, 1);
    assert.equal(lineas(citas)[0], cabecera(COLUMNAS.citas));
    assert.ok(lineas(citas)[1]!.startsWith(`"${cita}"`));
  });

  it('nunca sale otra cuenta', async () => {
    const cuentaId = await crearCuenta(pg);
    const otra = await crearCuenta(pg);
    const admin = await crearUsuario(pg, cuentaId, 'Gerencia', ['ADMIN']);
    await crearLead(pg, otra);
    const archivo = await casos(cifradorTransparente).exportar(contextoDe(cuentaId, admin), 'leads', {});
    assert.equal(archivo.filas, 0);
  });

  it('el tope de filas corta, se queda con lo más reciente y lo dice', async () => {
    const cuentaId = await crearCuenta(pg);
    const admin = await crearUsuario(pg, cuentaId, 'Gerencia', ['ADMIN']);
    await pg.query(
      `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, creado_en)
       SELECT gen_random_uuid(), $1, 'Lead ' || g, '+57300' || g, md5(g::text), 'whatsapp', 'nuevo', now() - make_interval(secs => g)
       FROM generate_series(1, $2::int) g`,
      [cuentaId, TOPE_FILAS + 5],
    );
    const archivo = await casos(cifradorTransparente).exportar(contextoDe(cuentaId, admin), 'leads', {});
    assert.equal(archivo.filas, TOPE_FILAS);
    assert.ok(lineas(archivo)[1]!.includes('"Lead 1"'), 'la primera fila es la más reciente');
    assert.equal(archivo.avisos.length, 1);
    assert.match(archivo.avisos[0]!, /rango de fechas más corto/);
  });

  it('fechas inválidas: día que no existe, rango al revés y rango de más de 366 días', async () => {
    const cuentaId = await crearCuenta(pg);
    const admin = await crearUsuario(pg, cuentaId, 'Gerencia', ['ADMIN']);
    const ctx = contextoDe(cuentaId, admin);
    await assert.rejects(casos().exportar(ctx, 'leads', { desde: '2026-02-30' }), ErrorValidacion);
    await assert.rejects(casos().exportar(ctx, 'leads', { desde: '2026-10-10', hasta: '2026-10-01' }), ErrorValidacion);
    await assert.rejects(casos().exportar(ctx, 'leads', { desde: '2025-01-01', hasta: '2026-10-01' }), ErrorValidacion);
  });
});

describe('exportar datos: auditoría (protección de datos)', () => {
  it('cada exportación queda con quién, qué, el rango, las filas y el SHA-256 del archivo que salió', async () => {
    const cuentaId = await crearCuenta(pg);
    const admin = await crearUsuario(pg, cuentaId, 'Gerencia', ['ADMIN']);
    await crearLead(pg, cuentaId);
    const archivo = await casos(cifradorTransparente).exportar(contextoDe(cuentaId, admin), 'leads', { desde: '2026-01-01', hasta: '2026-12-31' });
    const registros = (await auditoriaDe(pg, 'datos_exportados')).filter(r => r.actor_id === admin);
    assert.equal(registros.length, 1);
    const despues = registros[0]!.despues as Record<string, unknown>;
    assert.equal(despues['entidad'], 'leads');
    assert.equal(despues['formato'], 'csv');
    assert.equal(despues['filas'], archivo.filas);
    assert.equal(despues['truncado'], false);
    assert.equal(despues['sha256'], createHash('sha256').update(archivo.contenido, 'utf8').digest('hex'));
    assert.deepEqual(despues['filtros'], { desde: '2026-01-01', hasta: '2026-12-31' });
  });

  it('un rango inválido no exporta nada ni deja registro', async () => {
    const cuentaId = await crearCuenta(pg);
    const admin = await crearUsuario(pg, cuentaId, 'Gerencia', ['ADMIN']);
    await assert.rejects(casos().exportar(contextoDe(cuentaId, admin), 'leads', { desde: 'ayer' }), ErrorValidacion);
    assert.equal((await auditoriaDe(pg, 'datos_exportados')).filter(r => r.actor_id === admin).length, 0);
  });
});

describe('exportar datos: un solo permiso de módulo (077)', () => {
  function guardia(usuarioId: string): GuardiaAcceso {
    const tokens = { leerAcceso: () => ({ sub: usuarioId, rol: 'user' }) };
    return new GuardiaAcceso(new Reflector(), tokens as never, comoBaseDatos(pg) as never);
  }
  function peticion(cuentaId: string) {
    const p = {
      method: 'GET',
      header: (nombre: string) => (nombre === 'authorization' ? 'Bearer t' : nombre === 'x-cuenta-id' ? cuentaId : undefined),
    };
    return {
      getHandler: () => ControladorExportacion.prototype.exportar,
      getClass: () => ControladorExportacion,
      switchToHttp: () => ({ getRequest: () => p }),
    } as never;
  }

  it('la ruta exige exportar:gestionar', () => {
    assert.equal(PERMISO_EXPORTAR, 'exportar:gestionar');
    assert.equal(Reflect.getMetadata(PERMISO, ControladorExportacion.prototype.exportar), 'exportar:gestionar');
  });

  it('lo tienen los mismos roles que tenían auditoria:exportar (ADMIN y AUDITORÍA); la plataforma, solo owner', async () => {
    const roles = async (permiso: string) =>
      (
        await pg.query<{ codigo: string }>(
          `SELECT r.codigo FROM rol_permisos rp JOIN roles r ON r.id = rp.rol_id WHERE rp.permiso_codigo = $1 ORDER BY 1`,
          [permiso],
        )
      ).rows.map(f => f.codigo);
    // La 077 lo dio a quien tenía `auditoria:exportar`; la 080 fundió ese código en Auditoría y conserva la fila.
    assert.deepEqual(await roles('exportar:gestionar'), ['ADMIN', 'AUDITORIA']);
    assert.deepEqual(await roles('auditoria:exportar'), []);
    assert.equal(FabricaRol.desde('owner').puede('exportar:gestionar'), true);
    assert.equal(FabricaRol.desde('admin').puede('exportar:gestionar'), false);
    assert.equal(FabricaRol.desde('user').puede('exportar:gestionar'), false);
  });

  it('un ASESOR recibe 403; AUDITORÍA y el ADMIN de negocio pasan', async () => {
    const cuentaId = await crearCuenta(pg);
    const asesora = await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']);
    const auditora = await crearUsuario(pg, cuentaId, 'Auditora', ['AUDITORIA']);
    const gerente = await crearUsuario(pg, cuentaId, 'Gerencia', ['ADMIN']);
    await assert.rejects(guardia(asesora).canActivate(peticion(cuentaId)), (error: unknown) => {
      assert.ok(error instanceof ErrorProhibido);
      assert.equal(error.estadoHttp, 403);
      return true;
    });
    assert.equal(await guardia(auditora).canActivate(peticion(cuentaId)), true);
    assert.equal(await guardia(gerente).canActivate(peticion(cuentaId)), true);
  });


});

describe('inyección en producción (CasosExportacion)', () => {
  it('cada parámetro del constructor lleva su token explícito y AppModule lo provee', () => {
    const proveedores = (Reflect.getMetadata('providers', AppModule) as unknown[]).flat(3);
    const tokens = new Set(proveedores.map(p => (typeof p === 'function' ? p : (p as { provide?: unknown }).provide)));
    const propios = Reflect.getMetadata('self:paramtypes', CasosExportacion) as { index: number; param: unknown }[];
    assert.equal(propios.length, CasosExportacion.length, 'todos los parámetros con @Inject');
    for (const { index, param } of propios) assert.ok(tokens.has(param), `parámetro ${index} sin proveedor`);
    assert.ok(tokens.has(CasosExportacion));
  });
});
