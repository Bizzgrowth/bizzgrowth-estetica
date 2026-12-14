/**
 * TRAZABILIDAD: los dos trabajos del worker.
 *
 * 1. Retención (`accesos:retencion`, cada noche a las 3:40 del negocio): borra de `accesos` y de `auditoria_contexto` lo
 *    que tiene más de {@link RETENCION_ACCESOS_MESES} meses. Las filas de `auditoria` no se tocan (son inmutables y
 *    guardan, entre otras cosas, la prueba del consentimiento): se va la red y el equipo, queda qué cambió.
 *
 * 2. Inicios de sesión de Chatwoot (`accesos:chatwoot`, cada minuto), APAGADO salvo que exista
 *    `CRM_CHATWOOT_BD_ACCESOS` (cadena de conexión a la base de Chatwoot con un rol de SOLO LECTURA de columnas;
 * `ops/compose/prod/README.md`). Chatwoot (imagen oficial, sin fork) solo guarda el último inicio de sesión
 *    de cada usuario (`users.current_sign_in_at/ip`, Devise trackable) y el anterior (`last_sign_in_*`), y los
 *    sobrescribe. El worker lee esas columnas y `sign_in_count` y guarda cada cambio como un acceso
 *    (`resultado = 'visto_en_base'`). Con lecturas cada minuto se pierde, como mucho, la hora y la IP de los inicios
 *    que una misma persona haga entre dos lecturas más allá de dos (se anota cuántos en `detalle.inicios_sin_detalle`).
 *    Nunca escribe en Chatwoot. Es la única evidencia que no depende del navegador: vale para la app móvil y para quien
 *    entre sin que corra el script del panel.
 */
import { Inject, Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import { RETENCION_ACCESOS_MESES } from '../../comun/contratos';
import { BaseDatos } from '../../nucleo/base-datos';
import { Colas } from '../../nucleo/colas';
import { Configuracion } from '../../nucleo/configuracion';

export const TRABAJO_RETENCION_ACCESOS = 'accesos:retencion';
export const CRON_RETENCION_ACCESOS = '40 3 * * *';
export const TRABAJO_ACCESOS_CHATWOOT = 'accesos:chatwoot';
export const CRON_ACCESOS_CHATWOOT = '* * * * *';
export const VARIABLE_BD_CHATWOOT = 'CRM_CHATWOOT_BD_ACCESOS';

/** Chatwoot v4.17.1: `AccountUser.roles = { agent: 0, administrator: 1 }`. */
const ROL_CHATWOOT: Record<number, string> = { 0: 'agent', 1: 'administrator' };

/** Lo que se lee de Chatwoot por usuario de la cuenta. */
export interface UsuarioChatwootLeido {
  id: number;
  nombre: string;
  rol: number | null;
  sign_in_count: number;
  actual_en: Date | null;
  actual_ip: string | null;
  anterior_en: Date | null;
  anterior_ip: string | null;
}

/** Cómo se leen los usuarios de Chatwoot (inyectable en pruebas). */
export type LectorUsuariosChatwoot = (cuentaChatwoot: string) => Promise<UsuarioChatwootLeido[]>;
export const LECTOR_USUARIOS_CHATWOOT = Symbol('LECTOR_USUARIOS_CHATWOOT');

/** Solo SELECT de columnas, con un cliente por vuelta (no deja conexiones abiertas en Chatwoot). */
export function lectorDeBase(url: string): LectorUsuariosChatwoot {
  return async (cuentaChatwoot) => {
    const cliente = new Client({ connectionString: url, statement_timeout: 10_000, connectionTimeoutMillis: 10_000 });
    await cliente.connect();
    try {
      // Además del rol de solo lectura: esta sesión no puede escribir aunque el rol pudiera.
      await cliente.query('SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY');
      const r = await cliente.query<UsuarioChatwootLeido>(
        `SELECT u.id, coalesce(nullif(u.display_name, ''), u.name) AS nombre, au.role AS rol, coalesce(u.sign_in_count, 0) AS sign_in_count,
                u.current_sign_in_at AT TIME ZONE 'UTC' AS actual_en, u.current_sign_in_ip AS actual_ip,
                u.last_sign_in_at AT TIME ZONE 'UTC' AS anterior_en, u.last_sign_in_ip AS anterior_ip
           FROM users u JOIN account_users au ON au.user_id = u.id AND au.account_id = $1::bigint`,
        [cuentaChatwoot],
      );
      return r.rows;
    } finally {
      await cliente.end().catch(() => undefined);
    }
  };
}

interface Visto {
  chatwoot_usuario_id: number;
  sign_in_count: number;
  current_sign_in_at: Date | null;
}

@Injectable()
export class TrabajosAccesos implements OnModuleInit {
  private readonly log = new Logger('TrabajosAccesos');
  private enCurso = false;
  private readonly lector: LectorUsuariosChatwoot | null;
  private readonly cuentaChatwoot: string | null;

  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Optional() @Inject(Colas) private readonly colas?: Colas,
    @Optional() @Inject(Configuracion) configuracion?: Configuracion,
    @Optional() @Inject(LECTOR_USUARIOS_CHATWOOT) lector?: LectorUsuariosChatwoot,
  ) {
    const url = (process.env[VARIABLE_BD_CHATWOOT] ?? '').trim();
    this.lector = lector ?? (url ? lectorDeBase(url) : null);
    this.cuentaChatwoot = configuracion?.chatwoot?.cuentaId ?? ((process.env.CHATWOOT_CUENTA_ID ?? '').trim() || null);
  }

  onModuleInit(): void {
    if (!this.colas) return;
    this.colas.registrar(TRABAJO_RETENCION_ACCESOS, () => this.retencion());
    void Promise.resolve(this.colas.programar('scheduled', TRABAJO_RETENCION_ACCESOS, CRON_RETENCION_ACCESOS)).catch((e) =>
      this.log.warn(`No se pudo programar ${TRABAJO_RETENCION_ACCESOS}: ${(e as Error).message}`),
    );
    if (!this.lector || !this.cuentaChatwoot) {
      this.log.log(`Inicios de sesión de Chatwoot desde su base: apagado (sin ${VARIABLE_BD_CHATWOOT} o sin CHATWOOT_CUENTA_ID).`);
      return;
    }
    this.colas.registrar(TRABAJO_ACCESOS_CHATWOOT, () => this.leerChatwoot());
    void Promise.resolve(this.colas.programar('scheduled', TRABAJO_ACCESOS_CHATWOOT, CRON_ACCESOS_CHATWOOT)).catch((e) =>
      this.log.warn(`No se pudo programar ${TRABAJO_ACCESOS_CHATWOOT}: ${(e as Error).message}`),
    );
  }

  /** Borra lo que pasó la retención. Devuelve cuántas filas de cada tabla. */
  async retencion(): Promise<{ accesos: number; contexto: number }> {
    const limite = `${RETENCION_ACCESOS_MESES} months`;
    const a = await this.db.query(`DELETE FROM accesos WHERE ocurrido_en < now() - $1::interval`, [limite]);
    const c = await this.db.query(`DELETE FROM auditoria_contexto WHERE ocurrido_en < now() - $1::interval`, [limite]);
    const hecho = { accesos: a.rowCount ?? 0, contexto: c.rowCount ?? 0 };
    if (hecho.accesos || hecho.contexto) this.log.log(`Retención de ${RETENCION_ACCESOS_MESES} meses: ${hecho.accesos} accesos y ${hecho.contexto} contextos borrados.`);
    return hecho;
  }

  /** Una vuelta: los inicios de sesión de Chatwoot nuevos desde la última. Nunca lanza; nunca dos a la vez. */
  async leerChatwoot(): Promise<{ nuevos: number }> {
    if (!this.lector || !this.cuentaChatwoot || this.enCurso) return { nuevos: 0 };
    this.enCurso = true;
    try {
      const usuarios = await this.lector(this.cuentaChatwoot);
      const vistos = new Map(
        (await this.db.query<Visto>(`SELECT chatwoot_usuario_id, sign_in_count, current_sign_in_at FROM chatwoot_accesos_vistos`)).rows.map((v) => [
          v.chatwoot_usuario_id,
          v,
        ]),
      );
      const cuenta = (await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en, id LIMIT 1`)).rows[0]?.id ?? null;
      let nuevos = 0;
      for (const u of usuarios) {
        const visto = vistos.get(u.id);
        const actual = u.actual_en ? new Date(u.actual_en) : null;
        const anterior = u.anterior_en ? new Date(u.anterior_en) : null;
        const mismo = visto && visto.sign_in_count === u.sign_in_count && (visto.current_sign_in_at?.getTime() ?? null) === (actual?.getTime() ?? null);
        if (mismo) continue;
        const eventos: { en: Date; ip: string | null; detalle: Record<string, unknown> }[] = [];
        if (!visto) {
          // Primera lectura: lo que Chatwoot todavía recuerda (el último y el anterior).
          if (anterior) eventos.push({ en: anterior, ip: u.anterior_ip, detalle: { primera_lectura: true, cual: 'anterior' } });
          if (actual) eventos.push({ en: actual, ip: u.actual_ip, detalle: { primera_lectura: true, cual: 'ultimo' } });
        } else {
          const delta = Math.max(0, u.sign_in_count - visto.sign_in_count);
          const desde = visto.current_sign_in_at?.getTime() ?? 0;
          if (delta >= 2 && anterior && anterior.getTime() > desde) eventos.push({ en: anterior, ip: u.anterior_ip, detalle: { cual: 'anterior' } });
          if (actual) eventos.push({ en: actual, ip: u.actual_ip, detalle: delta > 2 ? { cual: 'ultimo', inicios_sin_detalle: delta - 2 } : { cual: 'ultimo' } });
        }
        for (const e of eventos) {
          const r = await this.db.query(
            `INSERT INTO accesos (id, ocurrido_en, origen, evento, resultado, cuenta_id, chatwoot_usuario_id, chatwoot_nombre, chatwoot_rol, ip, equipo, detalle)
             VALUES ($1, $2, 'chatwoot', 'inicio_sesion', 'visto_en_base', $3, $4, $5, $6, $7, 'desconocido', $8::jsonb)
             ON CONFLICT (chatwoot_usuario_id, ocurrido_en) WHERE origen = 'chatwoot' AND resultado = 'visto_en_base' DO NOTHING`,
            [randomUUID(), e.en.toISOString(), cuenta, u.id, String(u.nombre ?? '').slice(0, 200), u.rol === null ? null : (ROL_CHATWOOT[u.rol] ?? String(u.rol)), e.ip ? String(e.ip).slice(0, 64) : null, JSON.stringify({ ...e.detalle, inicios_totales: u.sign_in_count })],
          );
          nuevos += r.rowCount ?? 0;
        }
        await this.db.query(
          `INSERT INTO chatwoot_accesos_vistos (chatwoot_usuario_id, sign_in_count, current_sign_in_at, leido_en) VALUES ($1, $2, $3, now())
           ON CONFLICT (chatwoot_usuario_id) DO UPDATE SET sign_in_count = EXCLUDED.sign_in_count, current_sign_in_at = EXCLUDED.current_sign_in_at, leido_en = now()`,
          [u.id, u.sign_in_count, actual ? actual.toISOString() : null],
        );
      }
      if (nuevos) this.log.log(`Inicios de sesión de Chatwoot nuevos: ${nuevos}.`);
      return { nuevos };
    } catch (e) {
      this.log.warn(`No se pudieron leer los inicios de sesión de Chatwoot: ${(e as Error).message}`);
      return { nuevos: 0 };
    } finally {
      this.enCurso = false;
    }
  }
}
