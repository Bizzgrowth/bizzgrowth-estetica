import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { BaseDatos } from './base-datos';
import { trazaActual, type Traza } from './traza';

export interface RegistroAuditoria {
  cuentaId: string | null;
  actorId: string | null;
  accion: string;
  recurso: string;
  recursoId: string | null;
  antes?: Record<string, unknown> | null;
  despues?: Record<string, unknown> | null;
  solicitudId: string;
}

const CLAVES_PROHIBIDAS = ['telefono', 'documento', 'email', 'nombres', 'nombre', 'direccion', 'contenido', 'contrasena', 'precioReferenciaCop'];

@Injectable()
export class Auditor {
  private readonly log = new Logger('Auditor');
  /** Falso tras el primer fallo por falta de la tabla (una base sin la 101, en pruebas): no se vuelve a intentar. */
  private contextoDisponible = true;

  constructor(private readonly db: BaseDatos) {}

  async registrar(registro: RegistroAuditoria): Promise<void> {
    const id = randomUUID();
    await this.db.query(
      `INSERT INTO auditoria (id, cuenta_id, actor_id, accion, recurso, recurso_id, antes, despues, solicitud_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9)`,
      [
        id,
        registro.cuentaId,
        registro.actorId,
        registro.accion,
        registro.recurso,
        registro.recursoId,
        JSON.stringify(this.limpiar(registro.antes ?? null)),
        JSON.stringify(this.limpiar(registro.despues ?? null)),
        registro.solicitudId,
      ],
    );
    const traza = trazaActual();
    if (traza && this.contextoDisponible) await this.contexto(id, traza);
  }

  /**
   * TRAZABILIDAD: la red, el equipo y, si vino de Chatwoot, la persona de allí, del evento recién escrito. Va
   * aparte de `auditoria` (que no cambia y sigue inmutable) porque se borra a los 12 meses. Si falla, el evento ya
   * quedó: se avisa en el registro y la acción sigue.
   */
  private async contexto(auditoriaId: string, t: Traza): Promise<void> {
    try {
      await this.db.query(
        `INSERT INTO auditoria_contexto (auditoria_id, origen, ip, ip_cadena, user_agent, navegador, sistema, equipo, dispositivo,
           chatwoot_usuario_id, chatwoot_nombre, chatwoot_rol, sesion_ref)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          auditoriaId,
          t.origen,
          t.ip,
          t.ipCadena,
          t.userAgent,
          t.navegador,
          t.sistema,
          t.equipo,
          t.dispositivo,
          t.chatwoot?.id ?? null,
          t.chatwoot?.nombre ?? null,
          t.chatwoot?.rol ?? null,
          t.chatwoot?.sesionRef ?? null,
        ],
      );
    } catch (error) {
      const mensaje = (error as Error).message;
      if (/auditoria_contexto/.test(mensaje) && /does not exist|no existe/.test(mensaje)) this.contextoDisponible = false;
      this.log.warn(`No se guardó el contexto del evento ${auditoriaId}: ${mensaje}`);
    }
  }

  private limpiar(valor: Record<string, unknown> | null): Record<string, unknown> | null {
    if (!valor) return null;
    const salida: Record<string, unknown> = {};
    for (const [clave, contenido] of Object.entries(valor)) {
      if (CLAVES_PROHIBIDAS.includes(clave)) continue;
      salida[clave] = contenido;
    }
    return salida;
  }
}
