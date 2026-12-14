import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { CasosMfa } from '../src/modulos/identidad/casos-mfa';
import { CasosKillSwitch } from '../src/modulos/supervision/casos-kill-switch';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorReglaNegocio, ErrorValidacion } from '../src/nucleo/errores-http';
import { codigoPara, generarSecretoBase32, pasoActual } from '../src/nucleo/totp';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * 2.3 /: el corte del agente desde el CRM con nadie con MFA activa (0 de 7 obligadas en producción).
 *  · con MFA activa: código, como siempre;
 *  · sin MFA activa y con la MFA aún no obligatoria: una administradora (rol ADMIN u owner/admin de la plataforma) corta
 *    y reanuda sin código, y la auditoría lo dice (`segundoFactor: 'sin_mfa_transitorio'`);
 *  · otro rol con permiso (SUPERVISOR) sin MFA: el mismo error de antes, con la salida de Chatwoot;
 *  · el día que la MFA es obligatoria (`CRM_MFA_OBLIGATORIA_DESDE` ya llegó), nadie corta sin código.
 * PostgreSQL de verdad (PGlite); colas falsas. Datos inventados.
 */

let pg: PGlite;
let cuentaId: string;
let adminId: string;
let supervisorId: string;
let conMfaId: string;
let secreto: string;

const colas = { cortar: async () => ({ detenidas: ['wa-outbound', 'campaigns'], descartados: 0 }), reanudar: async () => undefined };
const db = () => baseConTransaccion(pg);
const mfa = () => new CasosMfa(db() as never, cifradorTransparente as never, new Auditor(db() as never));
const corte = () => new CasosKillSwitch(db() as never, colas as never, new Auditor(db() as never), mfa());
const cuerpo = (extra: Record<string, unknown> = {}) => ({ alcance: 'cuenta', motivo: 'Prueba del corte sin MFA', confirmo: true, ...extra });

function conMfaObligatoria<T>(valor: string | undefined, fn: () => Promise<T>): Promise<T> {
  const antes = process.env['CRM_MFA_OBLIGATORIA_DESDE'];
  if (valor === undefined) delete process.env['CRM_MFA_OBLIGATORIA_DESDE'];
  else process.env['CRM_MFA_OBLIGATORIA_DESDE'] = valor;
  return fn().finally(() => {
    if (antes === undefined) delete process.env['CRM_MFA_OBLIGATORIA_DESDE'];
    else process.env['CRM_MFA_OBLIGATORIA_DESDE'] = antes;
  });
}

async function ultimaAuditoria(accion: string): Promise<Record<string, unknown>> {
  const r = await pg.query<{ despues: Record<string, unknown>; actor_id: string }>(
    `SELECT despues, actor_id FROM auditoria WHERE accion = $1 ORDER BY ocurrido_en DESC LIMIT 1`,
    [accion],
  );
  return { ...r.rows[0]!.despues, actor: r.rows[0]!.actor_id };
}

before(async () => {
  delete process.env['CRM_MFA_OBLIGATORIA'];
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  // la 160 enciende la política del panel desde. Aquí se prueba solo el piso del servidor
  // (`CRM_MFA_OBLIGATORIA*`), así que la política queda apagada como la crea la 137 (la cubre politica-mfa.test.ts).
  await pg.query(`UPDATE politica_mfa SET encendida = false, exigida_desde = NULL WHERE id = 1`);
  cuentaId = await crearCuenta(pg);
  adminId = await crearUsuario(pg, cuentaId, 'Administradora inventada', ['ADMIN']);
  supervisorId = await crearUsuario(pg, cuentaId, 'Supervisora inventada', ['SUPERVISOR']);
  conMfaId = await crearUsuario(pg, cuentaId, 'Administradora con MFA inventada', ['ADMIN']);
  secreto = generarSecretoBase32();
  await pg.query(
    `INSERT INTO mfa_totp (usuario_id, secreto_cifrado, estado, ultimo_paso, confirmado_en) VALUES ($1, $2, 'activo', NULL, now())`,
    [conMfaId, secreto],
  );
});

after(async () => {
  await pg?.close();
});

beforeEach(async () => {
  await pg.query(`UPDATE cortes_agente SET reanudado_en = now() WHERE reanudado_en IS NULL`);
  await pg.query(`UPDATE ajustes_cuenta SET bot_pausado = false WHERE cuenta_id = $1`, [cuentaId]);
});

describe('2.3 / : corte del agente sin MFA activa', () => {
  it('una administradora sin MFA corta y vuelve a encender sin código mientras la MFA no es obligatoria; queda auditado', async () => {
    await conMfaObligatoria(undefined, async () => {
      const ctx = contextoDe(cuentaId, adminId, 'user', 'Administradora inventada');
      const estado = await mfa().estado(ctx);
      assert.equal(estado.corteSinCodigo, true);
      const r = await corte().cortar(ctx, cuerpo());
      assert.equal(r.alcance, 'cuenta');
      const pausado = await pg.query<{ bot_pausado: boolean }>(`SELECT bot_pausado FROM ajustes_cuenta WHERE cuenta_id = $1`, [cuentaId]);
      assert.equal(pausado.rows[0]!.bot_pausado, true, 'el corte corta de verdad');
      const a = await ultimaAuditoria('kill_switch_activado');
      assert.equal(a['segundoFactor'], 'sin_mfa_transitorio');
      assert.equal(a['actor'], adminId);
      await corte().reanudar(ctx, r.corteId, { motivo: 'Prueba terminada, se reanuda' });
      assert.equal((await ultimaAuditoria('kill_switch_reanudado'))['segundoFactor'], 'sin_mfa_transitorio');
    });
  });

  it('el owner/admin de la plataforma también (sin MFA y sin obligatoria)', async () => {
    await conMfaObligatoria(undefined, async () => {
      const plataforma = await crearUsuario(pg, cuentaId, 'Plataforma inventada');
      const ctx = contextoDe(cuentaId, plataforma, 'admin', 'Plataforma inventada');
      await corte().cortar(ctx, cuerpo({ esSimulacro: true }));
      assert.equal((await ultimaAuditoria('kill_switch_simulacro'))['segundoFactor'], 'sin_mfa_transitorio');
    });
  });

  it('otro rol con permiso (Supervisión) sin MFA recibe el error de antes, con la salida de Chatwoot', async () => {
    await conMfaObligatoria(undefined, async () => {
      const ctx = contextoDe(cuentaId, supervisorId, 'user', 'Supervisora inventada');
      assert.equal((await mfa().estado(ctx)).corteSinCodigo, false);
      await assert.rejects(corte().cortar(ctx, cuerpo()), (e: unknown) => e instanceof ErrorReglaNegocio && /código de seguridad activo.*Chatwoot/u.test((e as Error).message));
    });
  });

  it('con MFA activa se sigue pidiendo el código (y uno malo no pasa)', async () => {
    await conMfaObligatoria(undefined, async () => {
      const ctx = contextoDe(cuentaId, conMfaId, 'user', 'Administradora con MFA inventada');
      assert.equal((await mfa().estado(ctx)).corteSinCodigo, false);
      await assert.rejects(corte().cortar(ctx, cuerpo()), ErrorValidacion);
      await assert.rejects(corte().cortar(ctx, cuerpo({ codigo: '000000' === codigoPara(secreto, pasoActual()) ? '111111' : '000000' })), ErrorValidacion);
      await corte().cortar(ctx, cuerpo({ codigo: codigoPara(secreto, pasoActual()) }));
      assert.equal((await ultimaAuditoria('kill_switch_activado'))['segundoFactor'], 'codigo');
    });
  });

  it('el día que la MFA es obligatoria, la administradora sin MFA ya no corta sin código', async () => {
    await conMfaObligatoria('2026-01-01', async () => {
      const ctx = contextoDe(cuentaId, adminId, 'user', 'Administradora inventada');
      const estado = await mfa().estado(ctx);
      assert.equal(estado.corteSinCodigo, false);
      assert.equal(estado.accesoRestringido, true, 'la guardia solo le deja el perfil y el enrolamiento');
      await assert.rejects(corte().cortar(ctx, cuerpo()), ErrorReglaNegocio);
    });
  });

  it('con la fecha programada pero aún no llegada, la salida sigue', async () => {
    await conMfaObligatoria('2099-01-01', async () => {
      const ctx = contextoDe(cuentaId, adminId, 'user', 'Administradora inventada');
      const estado = await mfa().estado(ctx);
      assert.equal(estado.corteSinCodigo, true);
      assert.equal(estado.exigidaDesde, '2099-01-01');
    });
  });
});
