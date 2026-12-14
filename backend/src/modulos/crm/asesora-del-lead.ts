import { randomUUID } from 'crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { ROLES_SOLO_LECTURA, type AsesoraLeadVista, type AsignarLeadEntrada } from '../../comun/contratos';
import { AdministracionChatwoot, ErrorChatwootAdministracion } from '../../integraciones/chatwoot';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorAplicacion, ErrorConflicto, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { puedeEfectivo } from '../../nucleo/guardia';
import { exigirVisible } from '../../nucleo/ambito-propios';
import { exigirCuenta } from '../exigir';
import type { ConversacionDerivada } from './conversaciones-derivadas';
import { SincronizadorChatwoot } from './sincronizador-chatwoot';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Persona usuaria activa del negocio `$1` (la regla de `CasosEquiposPipeline.candidatos`). */
export const SQL_PERSONA_DE_LA_NEGOCIO = `u.cuenta_id = $1 AND u.rol = 'user' AND u.tipo = 'humano' AND u.estado = 'activo' AND NOT u.es_demo`;

/**
 * A quién se le puede dar un lead: persona activa del negocio que además tiene el módulo Leads por su rol y no es de
 * solo consulta (`ROLES_SOLO_LECTURA`: Auditoría ve los leads, pero no los atiende). Un profesional o una auxiliar no
 * ven Leads: asignarles uno lo dejaba en manos de quien no lo puede abrir.
 */
export const SQL_CON_LEADS = `(EXISTS (SELECT 1 FROM usuario_roles ur JOIN rol_permisos rp ON rp.rol_id = ur.rol_id
               WHERE ur.usuario_id = u.id AND rp.permiso_codigo = 'lead:leer')
  AND NOT EXISTS (SELECT 1 FROM usuario_roles ur JOIN roles r ON r.id = ur.rol_id
                   WHERE ur.usuario_id = u.id AND r.codigo IN (${ROLES_SOLO_LECTURA.map(c => `'${c}'`).join(', ')})))`;
export const SQL_ASESORA_DE_LA_NEGOCIO = `${SQL_PERSONA_DE_LA_NEGOCIO}
  AND ${SQL_CON_LEADS}`;

/** Chatwoot no respondió al asignar la conversación. */
export class ErrorChatwootAsignar extends ErrorAplicacion {
  readonly codigo = 'error_interno' as const;
  readonly estadoHttp = 502;
}

/**
 * La conversación más reciente del lead en la foto del sincronizador, con la regla de `AsignacionDesdeChatwoot` y del
 * pipeline automático: con teléfono, solo el teléfono decide; `ficha_crm`, solo sin identidad. `null` si no tiene.
 */
export function conversacionDelLead(conversaciones: readonly ConversacionDerivada[], leadId: string, telefonoHash: string | null): ConversacionDerivada | null {
  let elegida: ConversacionDerivada | null = null;
  for (const c of conversaciones) {
    const suya = c.identidadHash ? c.identidadHash === telefonoHash : c.ficha?.tipo === 'lead' && c.ficha.id === leadId;
    if (!suya) continue;
    if (!elegida || c.ultimaActividad > elegida.ultimaActividad || (c.ultimaActividad === elegida.ultimaActividad && c.id > elegida.id)) elegida = c;
  }
  return elegida;
}

/**
 * Asignar o reasignar la asesora de un lead desde el CRM (punto 7; pedido).
 *
 * **Una sola fuente, sin pisarse (la regla):**
 * - Un lead **con conversación en Chatwoot** tiene la asesora de su conversación: la asignación vive en Chatwoot.
 *   Asignarlo desde el CRM asigna la conversación en Chatwoot (con el usuario de Chatwoot vinculado a esa persona en
 *   «Asesoras en Chatwoot») y el CRM copia el resultado a `leads.asignado_a` en el acto; `AsignacionDesdeChatwoot`
 *   después solo ve lo mismo. Si la persona no está vinculada, no se asigna (409): sin el vínculo, la vuelta
 *   siguiente lo desharía.
 * - Un lead **sin conversación** (p. ej. creado a mano) no tiene nada en Chatwoot: su asesora vive solo en el CRM y
 *   `AsignacionDesdeChatwoot` no lo toca.
 * - «Ya le respondí» solo pone asesora si el lead no tenía (`detenerRelojSla`); con conversación, manda Chatwoot.
 *
 * **Quién.** Con el módulo Leads (`lead:leer`, un permiso por módulo). Con ámbito «todos» (jefatura), a cualquier
 * persona activa del negocio; con ámbito «propios», solo tomar un lead sin asesora o soltar uno propio. AUDITORÍA es
 * de solo lectura: la guardia ya le niega el PUT.
 */
@Injectable()
export class CasosAsesoraLead {
  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
    @Optional() @Inject(SincronizadorChatwoot) private readonly sincronizador?: Pick<SincronizadorChatwoot, 'todas'> | null,
    @Optional() @Inject(AdministracionChatwoot) private readonly chatwoot?: Pick<AdministracionChatwoot, 'configurada' | 'asignarConversacion'> | null,
  ) {}

  /** Las personas a las que se puede asignar un lead (activas y con el módulo Leads), y si tienen usuario de Chatwoot. */
  async asesoras(contexto: Contexto): Promise<AsesoraLeadVista[]> {
    const cuentaId = await this.exigir(contexto);
    const filas = await this.db.query<{ id: string; nombre_completo: string; chatwoot_user_id: number | null }>(
      `SELECT u.id, u.nombre_completo, v.chatwoot_user_id
       FROM usuarios u LEFT JOIN usuarios_chatwoot v ON v.cuenta_id = u.cuenta_id AND v.usuario_id = u.id
       WHERE ${SQL_ASESORA_DE_LA_NEGOCIO}
       ORDER BY lower(u.nombre_completo)`,
      [cuentaId],
    );
    return filas.rows.map(f => ({ usuarioId: f.id, nombre: f.nombre_completo, enChatwoot: f.chatwoot_user_id !== null }));
  }

  async asignar(contexto: Contexto, leadIdCrudo: string, cuerpo: unknown): Promise<{ leadId: string; asignadoA: { id: string; nombre: string } | null; enChatwoot: boolean }> {
    const cuentaId = await this.exigir(contexto);
    if (!UUID.test(leadIdCrudo)) throw new ErrorNoEncontrado();
    const leadId = leadIdCrudo.toLowerCase();
    // El lead de otra asesora no se ve con ámbito «propios» (`ambito-propios.ts`): 404, como si no existiera.
    const ambito = await exigirVisible(this.db, contexto, cuentaId, 'lead', leadId);
    const entrada = validar(cuerpo);

    const lead = (
      await this.db.query<{ asignado_a: string | null; telefono_hash: string | null; estado: string; cliente_id: string | null }>(
        `SELECT asignado_a, telefono_hash, estado, cliente_id FROM leads WHERE id = $1 AND cuenta_id = $2`,
        [leadId, cuentaId],
      )
    ).rows[0];
    if (!lead) throw new ErrorNoEncontrado();
    if (lead.estado === 'convertido' || lead.cliente_id) throw new ErrorConflicto('Este lead ya es cliente: no se le asigna asesora desde Leads.');

    // Ámbito «propios»: tomar uno sin asesora o soltar uno propio; nada más.
    if (ambito !== 'todos') {
      const tomar = entrada.usuarioId === contexto.actor.id && (lead.asignado_a === null || lead.asignado_a === contexto.actor.id);
      const soltar = entrada.usuarioId === null && lead.asignado_a === contexto.actor.id;
      if (!tomar && !soltar) throw new ErrorProhibido('Solo puedes tomar un lead sin asesora o soltar uno tuyo.');
    }

    let destino: { id: string; nombre: string; chatwoot: number | null } | null = null;
    if (entrada.usuarioId !== null) {
      const fila = (
        await this.db.query<{ id: string; nombre_completo: string; chatwoot_user_id: number | null }>(
          `SELECT u.id, u.nombre_completo, v.chatwoot_user_id
           FROM usuarios u LEFT JOIN usuarios_chatwoot v ON v.cuenta_id = u.cuenta_id AND v.usuario_id = u.id
           WHERE ${SQL_ASESORA_DE_LA_NEGOCIO} AND u.id = $2`,
          [cuentaId, entrada.usuarioId],
        )
      ).rows[0];
      if (!fila) throw new ErrorNoEncontrado('Esa persona no está activa en el negocio o su rol no trabaja con leads.');
      destino = { id: fila.id, nombre: fila.nombre_completo, chatwoot: fila.chatwoot_user_id === null ? null : Number(fila.chatwoot_user_id) };
    }

    const conversacion = conversacionDelLead(this.sincronizador?.todas() ?? [], leadId, lead.telefono_hash);
    // Ámbito «propios»: tomar un lead no le quita la conversación a otra asesora de Chatwoot (eso lo decide quien ve todo).
    if (ambito !== 'todos' && conversacion && conversacion.asignadaA !== null && entrada.usuarioId !== null && conversacion.asignadaA !== destino?.chatwoot) {
      throw new ErrorConflicto('Su conversación ya la tiene otra persona en Chatwoot.');
    }
    if (conversacion) {
      if (destino && destino.chatwoot === null) {
        throw new ErrorConflicto(
          `${destino.nombre} no tiene su usuario de Chatwoot vinculado: la asesora de una conversación se asigna en Chatwoot. Vincúlalo en «Pipeline» → «Equipos» → «Asesoras en Chatwoot».`,
          [{ campo: 'usuarioId', mensaje: 'Sin usuario de Chatwoot.' }],
        );
      }
      if (!this.chatwoot?.configurada()) throw new ErrorChatwootAsignar('Chatwoot no está conectado al CRM: no se puede asignar la conversación.');
      try {
        await this.chatwoot.asignarConversacion(conversacion.id, destino?.chatwoot ?? null);
      } catch (e) {
        throw new ErrorChatwootAsignar(e instanceof ErrorChatwootAdministracion && e.estado !== null ? `Chatwoot respondió con un error (${e.estado}).` : 'Chatwoot no respondió.');
      }
    }

    const nuevo = destino?.id ?? null;
    if (nuevo !== lead.asignado_a) {
      await this.db.query(`UPDATE leads SET asignado_a = $3, actualizado_en = now() WHERE id = $1 AND cuenta_id = $2`, [leadId, cuentaId, nuevo]);
    }
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'lead_asignado',
      recurso: 'lead',
      recursoId: leadId,
      solicitudId: contexto.solicitudId,
      antes: { asignadoA: lead.asignado_a },
      despues: { asignadoA: nuevo, enChatwoot: conversacion !== null, chatwootConversacionId: conversacion?.id ?? null },
    });
    return { leadId, asignadoA: destino ? { id: destino.id, nombre: destino.nombre } : null, enChatwoot: conversacion !== null };
  }

  /**
   * «Asignar a una persona» desde una regla automática del pipeline, con la misma regla de una sola fuente que
   * {@link asignar}: con conversación en Chatwoot, la asigna allí (con el usuario vinculado) y copia a `asignado_a`.
   *
   * `candidatas`, en orden de preferencia (la persona elegida, o las del equipo de menos a más leads): se queda con la
   * primera activa en el negocio que, si el lead tiene conversación, tenga su usuario de Chatwoot vinculado.
   * - Nunca le quita la conversación a otra persona que ya la tiene en Chatwoot.
   * - `soloSinAsesora` (el reparto de un equipo): si el lead ya tiene asesora, no se cambia.
   * Lo que no se hace vuelve con su motivo (`no`); un fallo de Chatwoot lanza (se reintenta). Queda en la auditoría
   * (`lead_asignado_por_regla`, sin actor: lo hizo la regla).
   */
  async asignarPorRegla(
    cuentaId: string,
    leadId: string,
    candidatas: readonly string[],
    regla: { id: string; nombre: string; soloSinAsesora: boolean },
  ): Promise<{ resultado: 'asignada'; asesora: { id: string; nombre: string }; enChatwoot: boolean } | { resultado: 'no'; motivo: string }> {
    const lead = (
      await this.db.query<{ asignado_a: string | null; telefono_hash: string | null; estado: string; cliente_id: string | null; asesora: string | null }>(
        `SELECT l.asignado_a, l.telefono_hash, l.estado, l.cliente_id, u.nombre_completo AS asesora
         FROM leads l LEFT JOIN usuarios u ON u.id = l.asignado_a WHERE l.id = $1 AND l.cuenta_id = $2`,
        [leadId, cuentaId],
      )
    ).rows[0];
    if (!lead) return { resultado: 'no', motivo: 'No encontramos el lead.' };
    if (lead.estado === 'convertido' || lead.cliente_id) return { resultado: 'no', motivo: 'Ya es cliente: la regla asigna asesora solo a leads.' };
    if (regla.soloSinAsesora && lead.asignado_a) return { resultado: 'no', motivo: `Ya tiene asesora (${lead.asesora ?? 'otra persona'}): el reparto solo asigna a quien no tiene.` };
    if (candidatas.length === 0) return { resultado: 'no', motivo: 'El equipo no tiene personas activas.' };

    const filas = await this.db.query<{ id: string; nombre_completo: string; chatwoot_user_id: number | null }>(
      `SELECT u.id, u.nombre_completo, v.chatwoot_user_id
       FROM usuarios u LEFT JOIN usuarios_chatwoot v ON v.cuenta_id = u.cuenta_id AND v.usuario_id = u.id
       WHERE ${SQL_ASESORA_DE_LA_NEGOCIO} AND u.id::text = ANY($2::text[])`,
      [cuentaId, [...candidatas]],
    );
    const porId = new Map(filas.rows.map(f => [String(f.id).toLowerCase(), f]));
    const activas = candidatas.map(id => porId.get(id.toLowerCase())).filter((f): f is NonNullable<typeof f> => Boolean(f));
    if (activas.length === 0) return { resultado: 'no', motivo: 'La persona elegida ya no está activa en el negocio o no tiene el módulo Leads.' };
    const conversacion = conversacionDelLead(this.sincronizador?.todas() ?? [], leadId, lead.telefono_hash);
    const elegibles = conversacion ? activas.filter(f => f.chatwoot_user_id !== null) : activas;
    const fila = elegibles[0];
    if (!fila) {
      return { resultado: 'no', motivo: `${activas[0]!.nombre_completo} no tiene su usuario de Chatwoot vinculado: vincúlalo en Pipeline › Equipos › Asesoras en Chatwoot.` };
    }
    const destino = { id: String(fila.id), nombre: fila.nombre_completo, chatwoot: fila.chatwoot_user_id === null ? null : Number(fila.chatwoot_user_id) };
    if (conversacion && conversacion.asignadaA !== null && conversacion.asignadaA !== destino.chatwoot) {
      return { resultado: 'no', motivo: 'Su conversación ya la tiene otra persona en Chatwoot: la regla no se la quita.' };
    }
    const yaEnChatwoot = !conversacion || conversacion.asignadaA === destino.chatwoot;
    if (lead.asignado_a === destino.id && yaEnChatwoot) return { resultado: 'no', motivo: `Ya la tenía ${destino.nombre}.` };

    if (conversacion && !yaEnChatwoot) {
      if (!this.chatwoot?.configurada()) throw new ErrorChatwootAsignar('Chatwoot no está conectado al CRM: no se puede asignar la conversación.');
      try {
        await this.chatwoot.asignarConversacion(conversacion.id, destino.chatwoot);
      } catch (e) {
        throw new ErrorChatwootAsignar(e instanceof ErrorChatwootAdministracion && e.estado !== null ? `Chatwoot respondió con un error (${e.estado}).` : 'Chatwoot no respondió.');
      }
    }
    if (lead.asignado_a !== destino.id) {
      await this.db.query(`UPDATE leads SET asignado_a = $3, actualizado_en = now() WHERE id = $1 AND cuenta_id = $2`, [leadId, cuentaId, destino.id]);
    }
    await this.auditor.registrar({
      cuentaId,
      actorId: null,
      accion: 'lead_asignado_por_regla',
      recurso: 'lead',
      recursoId: leadId,
      solicitudId: randomUUID(),
      antes: { asignadoA: lead.asignado_a },
      despues: { asignadoA: destino.id, enChatwoot: conversacion !== null, chatwootConversacionId: conversacion?.id ?? null, disparadorId: regla.id },
    });
    return { resultado: 'asignada', asesora: { id: destino.id, nombre: destino.nombre }, enChatwoot: conversacion !== null };
  }

  private async exigir(contexto: Contexto): Promise<string> {
    const cuentaId = exigirCuenta(contexto);
    if (!(await puedeEfectivo(this.db, contexto, 'lead:leer'))) throw new ErrorProhibido();
    return cuentaId;
  }
}

function validar(cuerpo: unknown): AsignarLeadEntrada {
  const crudo = typeof cuerpo === 'object' && cuerpo !== null && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>)['usuarioId'] : undefined;
  if (crudo === null) return { usuarioId: null };
  if (typeof crudo === 'string' && UUID.test(crudo)) return { usuarioId: crudo.toLowerCase() };
  throw new ErrorValidacion('Elige a quién asignar el lead, o «Sin asignar».', [{ campo: 'usuarioId', mensaje: 'Un id de usuario o null.' }]);
}
