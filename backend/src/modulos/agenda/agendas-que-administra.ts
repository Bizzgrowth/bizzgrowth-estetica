import type { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorProhibido } from '../../nucleo/errores-http';
import { ambitoEfectivo } from '../../nucleo/guardia';

/**
 * Las agendas que quien pregunta puede cambiar (bloqueos y horario habitual), o `null` si puede cambiar la de
 * cualquier profesional de su negocio.
 *
 * La regla es una sola y sale del ámbito del módulo Agenda (`cita:leer`) en la matriz de roles:
 * - ámbito «todos» (Gestión del negocio, Supervisión, Auxiliar de aplicaciones, Recepción; Dirección y
 *   Administración por su rol de plataforma): cualquier agenda;
 * - ámbito «propios» (Profesional, Asesor comercial): solo la agenda de la ficha de profesional vinculada a su
 *   usuario. Un Asesor sin ficha de profesional no cambia ninguna;
 * - sin el módulo: ninguna (la guardia ya lo deja fuera con 403).
 *
 * Es distinta de lo que cada uno VE en el calendario: la asesora ve la agenda de todos para poder agendar, pero no la
 * cierra ni cambia el horario de otro.
 */
export async function agendasQueAdministra(db: Pick<BaseDatos, 'query'>, contexto: Contexto): Promise<string[] | null> {
  const ambito = await ambitoEfectivo(db, contexto, 'cita:leer');
  if (ambito === 'todos') return null;
  if (ambito === null || !contexto.cuentaId) return [];
  const propias = await db.query<{ id: string }>(
    `SELECT id FROM profesionales WHERE usuario_id = $1 AND cuenta_id = $2`,
    [contexto.actor.id, contexto.cuentaId],
  );
  return propias.rows.map(fila => fila.id);
}

/** 403 si quien pregunta no puede cambiar la agenda de ese profesional (`agendasQueAdministra`). */
export async function exigirAgendaQueAdministra(
  db: Pick<BaseDatos, 'query'>,
  contexto: Contexto,
  profesionalId: string,
  mensaje: string,
): Promise<void> {
  const propias = await agendasQueAdministra(db, contexto);
  if (propias !== null && !propias.includes(profesionalId)) throw new ErrorProhibido(mensaje);
}
