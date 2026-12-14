import { Inject, Injectable } from '@nestjs/common';
import { PERMISO_PIPELINE, type AsesorasChatwootVista, type CodigoPermiso } from '../../comun/contratos';
import { AdministracionChatwoot, type AgenteChatwoot, ErrorChatwootAdministracion } from '../../integraciones/chatwoot';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorAplicacion, ErrorConflicto, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { puedeEfectivo } from '../../nucleo/guardia';
import { exigirCuenta } from '../exigir';
import { idValido } from './validar-pipeline';

/** Chatwoot no respondió o rechazó la credencial del CRM al vincular. */
export class ErrorChatwootAsesoras extends ErrorAplicacion {
  readonly codigo = 'error_interno' as const;
  readonly estadoHttp = 502;
}

function mensajeChatwoot(error: unknown): string {
  if (error instanceof ErrorChatwootAdministracion) {
    if (error.estado === 401 || error.estado === 403) return 'Chatwoot rechazó la credencial de administración del CRM.';
    return error.estado === null ? 'Chatwoot no respondió.' : `Chatwoot respondió con un error (${error.estado}).`;
  }
  return 'Chatwoot no respondió.';
}

/**
 * «Asesoras en Chatwoot» (migración 094): qué usuario de Chatwoot es
 * cada usuario del CRM. La asignación de una conversación vive en Chatwoot;
 * con este vínculo, `AsignacionDesdeChatwoot` (`crm/asignacion-desde-chatwoot.ts`)
 * la copia a `leads.asignado_a`, de donde salen «Carga por asesora», el
 * nombre de la asesora en «Lo más urgente» y el alcance «Tus leads».
 *
 * - Un usuario del CRM, a lo sumo un usuario de Chatwoot, y al revés (la base
 *   lo garantiza).
 * - Las cuentas técnicas de Chatwoot nunca se vinculan (A14).
 * - Solo personas usuarias activas del negocio (las mismas que se pueden
 *   poner en un equipo del pipeline).
 * Todo con `pipeline:administrar` («Pipeline» → «Equipos»).
 * - Se guardan ids; los nombres de Chatwoot se leen en vivo y no se copian.
 */
@Injectable()
export class CasosAsesorasChatwoot {
  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
    @Inject(AdministracionChatwoot) private readonly chatwoot: Pick<AdministracionChatwoot, 'configurada' | 'agentes'>,
  ) {}

  async vista(contexto: Contexto): Promise<AsesorasChatwootVista> {
    const cuentaId = await this.exigir(contexto);
    let agentes: AgenteChatwoot[] = [];
    let error: string | null = null;
    if (!this.chatwoot.configurada()) error = 'Chatwoot no está conectado al CRM.';
    else {
      try {
        agentes = await this.chatwoot.agentes();
      } catch (e) {
        error = mensajeChatwoot(e);
      }
    }
    const usuarios = await this.db.query<{ id: string; nombre_completo: string; email: string | null; chatwoot_user_id: number | null }>(
      `SELECT u.id, u.nombre_completo, u.email::text AS email, v.chatwoot_user_id
       FROM usuarios u
       LEFT JOIN usuarios_chatwoot v ON v.cuenta_id = u.cuenta_id AND v.usuario_id = u.id
       WHERE ${SQL_PERSONA_DE_LA_NEGOCIO}
       ORDER BY lower(u.nombre_completo)`,
      [cuentaId],
    );
    const personas = agentes.filter(a => !a.tecnico);
    const sugeridos = sugerirVinculos(
      usuarios.rows.map(f => ({ usuarioId: f.id, nombre: f.nombre_completo, correo: f.email, chatwootUserId: f.chatwoot_user_id === null ? null : Number(f.chatwoot_user_id) })),
      personas,
    );
    return {
      chatwoot: { conectado: error === null, error },
      agentes: personas
        .map(a => ({ id: a.id, nombre: a.nombre }))
        .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')),
      usuarios: usuarios.rows.map(f => ({
        usuarioId: f.id,
        nombre: f.nombre_completo,
        chatwootUserId: f.chatwoot_user_id === null ? null : Number(f.chatwoot_user_id),
        sugeridoId: sugeridos.get(f.id) ?? null,
      })),
    };
  }

  /** Vincula (o desvincula, con `chatwootUserId: null`) a un usuario del CRM con su usuario de Chatwoot. */
  async vincular(contexto: Contexto, usuarioIdCrudo: string, cuerpo: unknown): Promise<{ usuarioId: string; chatwootUserId: number | null }> {
    const cuentaId = await this.exigir(contexto);
    const usuarioId = idValido(usuarioIdCrudo);
    const crudo = typeof cuerpo === 'object' && cuerpo !== null && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>)['chatwootUserId'] : undefined;
    if (crudo !== null && !(Number.isInteger(crudo) && (crudo as number) > 0)) {
      throw new ErrorValidacion('Elige un usuario de Chatwoot o «Sin vincular».', [{ campo: 'chatwootUserId', mensaje: 'Debe ser un id de Chatwoot o null.' }]);
    }
    const chatwootUserId = crudo as number | null;

    const persona = await this.db.query<{ id: string }>(`SELECT u.id FROM usuarios u WHERE ${SQL_PERSONA_DE_LA_NEGOCIO} AND u.id = $2`, [cuentaId, usuarioId]);
    if (persona.rows.length === 0) throw new ErrorNoEncontrado('Esa persona no es un usuario activo del negocio.');

    if (chatwootUserId !== null) {
      if (!this.chatwoot.configurada()) throw new ErrorChatwootAsesoras('Chatwoot no está conectado al CRM.');
      let agentes: AgenteChatwoot[];
      try {
        agentes = await this.chatwoot.agentes();
      } catch (e) {
        throw new ErrorChatwootAsesoras(mensajeChatwoot(e));
      }
      const agente = agentes.find(a => a.id === chatwootUserId);
      if (!agente) throw new ErrorNoEncontrado('Ese usuario no existe en Chatwoot.');
      if (agente.tecnico) {
        throw new ErrorValidacion('Una cuenta técnica de Chatwoot no es una persona: no se vincula.', [{ campo: 'chatwootUserId', mensaje: 'Cuenta técnica.' }]);
      }
    }

    const antes = await this.db.query<{ chatwoot_user_id: number }>(
      `SELECT chatwoot_user_id FROM usuarios_chatwoot WHERE cuenta_id = $1 AND usuario_id = $2`,
      [cuentaId, usuarioId],
    );
    const previo = antes.rows[0] ? Number(antes.rows[0].chatwoot_user_id) : null;
    if (previo === chatwootUserId) return { usuarioId, chatwootUserId };

    if (chatwootUserId === null) {
      await this.db.query(`DELETE FROM usuarios_chatwoot WHERE cuenta_id = $1 AND usuario_id = $2`, [cuentaId, usuarioId]);
    } else {
      try {
        await this.db.query(
          `INSERT INTO usuarios_chatwoot (cuenta_id, usuario_id, chatwoot_user_id, actualizado_por)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (cuenta_id, usuario_id) DO UPDATE
           SET chatwoot_user_id = EXCLUDED.chatwoot_user_id, actualizado_en = now(), actualizado_por = EXCLUDED.actualizado_por`,
          [cuentaId, usuarioId, chatwootUserId, contexto.actor.id],
        );
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw new ErrorConflicto('Ese usuario de Chatwoot ya está vinculado a otra persona.');
        throw e;
      }
    }
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: chatwootUserId === null ? 'asesora_chatwoot_desvinculada' : 'asesora_chatwoot_vinculada',
      recurso: 'usuario',
      recursoId: usuarioId,
      solicitudId: contexto.solicitudId,
      antes: { chatwootUserId: previo },
      despues: { chatwootUserId },
    });
    return { usuarioId, chatwootUserId };
  }

  private async exigir(contexto: Contexto): Promise<string> {
    const cuentaId = exigirCuenta(contexto);
    const permiso: CodigoPermiso = PERMISO_PIPELINE.administrar;
    if (!(await puedeEfectivo(this.db, contexto, permiso))) throw new ErrorProhibido();
    return cuentaId;
  }
}

/** Nombre comparable: minúsculas, sin tildes ni espacios de más. */
function nombreComparable(nombre: string): string {
  return nombre.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * F5: qué usuario de Chatwoot parece ser cada persona del CRM sin vincular, para vincular con un clic.
 * Primero el mismo correo; si no, el mismo nombre (sin tildes ni mayúsculas) y solo si hay uno. Nunca uno ya vinculado
 * ni uno que dos personas reclaman (se deja elegir a mano). Las cuentas técnicas no llegan aquí.
 */
export function sugerirVinculos(
  usuarios: { usuarioId: string; nombre: string; correo: string | null; chatwootUserId: number | null }[],
  agentes: Pick<AgenteChatwoot, 'id' | 'nombre' | 'correo'>[],
): Map<string, number> {
  const ocupados = new Set(usuarios.map(u => u.chatwootUserId).filter((id): id is number => id !== null));
  const libres = agentes.filter(a => !ocupados.has(a.id));
  const propuesta = new Map<string, number>();
  for (const u of usuarios) {
    if (u.chatwootUserId !== null) continue;
    const correo = (u.correo ?? '').trim().toLowerCase();
    const porCorreo = correo ? libres.filter(a => a.correo && a.correo === correo) : [];
    const nombre = nombreComparable(u.nombre);
    const porNombre = nombre ? libres.filter(a => nombreComparable(a.nombre) === nombre) : [];
    const elegido = porCorreo.length === 1 ? porCorreo[0] : porNombre.length === 1 ? porNombre[0] : null;
    if (elegido) propuesta.set(u.usuarioId, elegido.id);
  }
  // Un usuario de Chatwoot propuesto a dos personas: a ninguna.
  const veces = new Map<number, number>();
  for (const id of propuesta.values()) veces.set(id, (veces.get(id) ?? 0) + 1);
  for (const [usuarioId, id] of propuesta) if ((veces.get(id) ?? 0) > 1) propuesta.delete(usuarioId);
  return propuesta;
}

/** Persona usuaria activa del negocio `$1` (la regla de `CasosEquiposPipeline.candidatos`). */
const SQL_PERSONA_DE_LA_NEGOCIO = `u.cuenta_id = $1 AND u.rol = 'user' AND u.tipo = 'humano' AND u.estado = 'activo' AND NOT u.es_demo`;
