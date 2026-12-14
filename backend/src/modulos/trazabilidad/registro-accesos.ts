/**
 * TRAZABILIDAD: escribe el historial de accesos (`accesos`, migración 101). La red y el equipo
 * salen de la traza de la petición (`nucleo/traza.ts`); quien llama solo dice qué pasó y de quién.
 *
 * Nunca lanza: un acceso que no se pudo guardar queda en el registro del proceso y el inicio de sesión sigue (que la
 * persona no pueda entrar porque falló el historial sería peor). Sin datos de clientes: solo personas del equipo.
 */
import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { EventoAcceso, OrigenAcceso } from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { trazaActual } from '../../nucleo/traza';

export interface NuevoAcceso {
  origen: OrigenAcceso;
  evento: EventoAcceso;
  resultado?: string | null;
  cuentaId?: string | null;
  usuario?: { id: string; nombre: string | null; correo: string | null } | null;
  /** Un intento sin usuario: el correo que se escribió. */
  correoIntentado?: string | null;
  /** Si no viene, la persona de Chatwoot de la traza (la que verificó `quienEnChatwoot`). */
  chatwoot?: { id: number; nombre: string; rol: string } | null;
  solicitudId?: string | null;
  detalle?: Record<string, unknown> | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class RegistroAccesos {
  private readonly log = new Logger('Accesos');
  private cuenta: { id: string | null; hasta: number } | null = null;

  constructor(@Inject(BaseDatos) private readonly db: BaseDatos) {}

  async registrar(a: NuevoAcceso): Promise<void> {
    const t = trazaActual();
    const chatwoot = a.chatwoot ?? (t?.chatwoot ? { id: t.chatwoot.id, nombre: t.chatwoot.nombre, rol: t.chatwoot.rol } : null);
    try {
      const cuentaId = a.cuentaId !== undefined ? a.cuentaId : a.origen === 'chatwoot' ? await this.cuentaDelNegocio() : null;
      await this.db.query(
        `INSERT INTO accesos (id, origen, evento, resultado, cuenta_id, usuario_id, usuario_nombre, usuario_correo,
           chatwoot_usuario_id, chatwoot_nombre, chatwoot_rol, ip, ip_cadena, user_agent, navegador, sistema, equipo,
           dispositivo, sesion_ref, solicitud_id, detalle)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb)`,
        [
          randomUUID(),
          a.origen,
          a.evento,
          a.resultado ?? null,
          cuentaId,
          a.usuario?.id ?? null,
          a.usuario?.nombre?.slice(0, 200) ?? null,
          (a.usuario?.correo ?? a.correoIntentado ?? null)?.slice(0, 254) ?? null,
          chatwoot?.id ?? null,
          chatwoot?.nombre.slice(0, 200) ?? null,
          chatwoot?.rol.slice(0, 30) ?? null,
          t?.ip ?? null,
          t?.ipCadena ?? null,
          t?.userAgent ?? null,
          t?.navegador ?? null,
          t?.sistema ?? null,
          t?.equipo ?? 'desconocido',
          t?.dispositivo ?? null,
          t?.chatwoot?.sesionRef ?? null,
          a.solicitudId && UUID.test(a.solicitudId) ? a.solicitudId : null,
          a.detalle ? JSON.stringify(a.detalle) : null,
        ],
      );
    } catch (error) {
      this.log.error(`No se guardó el acceso ${a.origen}/${a.evento}: ${(error as Error).message}`);
    }
  }

  /**
   * La cuenta del negocio para lo que llega de Chatwoot (una sola cuenta de Chatwoot, un negocio): la primera activa,
   * como `ia-continua.ts`. Un minuto en memoria.
   */
  async cuentaDelNegocio(): Promise<string | null> {
    const ahora = Date.now();
    if (!this.cuenta || this.cuenta.hasta <= ahora) {
      const fila = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en, id LIMIT 1`);
      this.cuenta = { id: fila.rows[0]?.id ?? null, hasta: ahora + 60_000 };
    }
    return this.cuenta.id;
  }
}

/**
 * Una acción hecha desde Chatwoot, en la auditoría del CRM (la persona de Chatwoot y su equipo los pega el `Auditor`
 * desde la traza). Nunca lanza: si falla, queda en el registro del proceso y la acción ya hecha se queda.
 */
export async function auditarDesdeChatwoot(
  auditor: Auditor | undefined,
  accesos: RegistroAccesos | undefined,
  datos: { accion: string; recurso: string; despues: Record<string, unknown> },
  log: Logger,
): Promise<void> {
  if (!auditor) return;
  try {
    await auditor.registrar({
      cuentaId: accesos ? await accesos.cuentaDelNegocio() : null,
      actorId: null,
      accion: datos.accion,
      recurso: datos.recurso,
      recursoId: null,
      solicitudId: randomUUID(),
      despues: datos.despues,
    });
  } catch (e) {
    log.error(`No se pudo auditar ${datos.accion}: ${(e as Error).message}`);
  }
}
