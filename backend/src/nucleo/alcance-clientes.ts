import type { Rol } from '../comun/contratos';
import { sqlPropio } from './ambito-propios';
import type { BaseDatos } from './base-datos';

/**
 * Sobre qué clientes tiene `cliente:leer` quien pregunta (protección de datos: el nombre
 * de un cliente es un dato personal y solo lo ve quien tiene para qué).
 *
 * - `todas`: el rol de plataforma admin/owner; un rol de negocio con
 *   `cliente:leer` de ámbito «todos» (ADMIN, SUPERVISOR, RECEPCIÓN, SISTEMA).
 *   Sin `cliente:leer` la guardia ya respondió 403 antes de llegar aquí.
 * - `propias`: solo roles de negocio con ámbito «propios» (ASESOR,
 *   PROFESIONAL, AUXILIAR en `MATRIZ_ROLES`): ve las suyas, ver
 *   {@link clientesPropias}.
 * - `ninguna`: tiene roles de negocio y ninguno le da `cliente:leer`. La
 *   matriz de roles manda sobre el rol de plataforma `user`, que todo el
 *   personal tiene.
 */
export type AlcanceClientes = 'todas' | 'propias' | 'ninguna';

interface QuienPregunta {
  actor: { id: string };
  rol: Pick<Rol, 'nombre'>;
}

export async function alcanceClientes(db: Pick<BaseDatos, 'query'>, quien: QuienPregunta): Promise<AlcanceClientes> {
  if (quien.rol.nombre !== 'user') return 'todas';
  const consulta = await db.query<{ roles: number; todos: boolean | null; propios: boolean | null }>(
    `SELECT count(DISTINCT ur.rol_id)::int AS roles,
            bool_or(rp.ambito = 'todos') AS todos,
            bool_or(rp.ambito = 'propios') AS propios
       FROM usuario_roles ur
      LEFT JOIN rol_permisos rp ON rp.rol_id = ur.rol_id AND rp.permiso_codigo = 'cliente:leer'
      WHERE ur.usuario_id = $1`,
    [quien.actor.id],
  );
  const fila = consulta.rows[0];
  if (!fila || Number(fila.roles) === 0) return 'todas';
  if (fila.todos) return 'todas';
  if (fila.propios) return 'propias';
  return 'ninguna';
}

/**
 * De `clienteIds`, las que son «suyas» para `usuarioId` (ámbito «propios» de
 * `cliente:leer`: «sus leads, su agenda, sus clientes»). La regla
 * es `sqlPropio('cliente')` de `ambito-propios.ts`, la única del CRM:
 *
 * - él la creó (`clientes.creado_por`, 179);
 * - tiene o tuvo una cita con un profesional cuyo usuario es él (su agenda);
 * - él creó una cita de ese cliente (`citas.creada_por`, 024: la asesora que
 *   la agendó);
 * - un lead asignado a él se convirtió en ese cliente (`leads.asignado_a`);
 * - emitió una orden de servicio de ese cliente o ejecutó uno de sus ítems
 *   (`ordenes_servicio.emitida_por`, `items_orden.ejecutado_por`, 005: la
 * auxiliar de aplicaciones).
 *
 * Las conversaciones viven en Chatwoot (la tabla del CRM se retiró
 * en la 022), así que no cuentan aquí. Todo dentro de la cuenta. Una sola
 * consulta para toda la lista.
 */
export async function clientesPropias(
  db: Pick<BaseDatos, 'query'>,
  cuentaId: string,
  usuarioId: string,
  clienteIds: readonly string[],
): Promise<Set<string>> {
  const unicas = [...new Set(clienteIds)];
  if (unicas.length === 0) return new Set();
  const consulta = await db.query<{ id: string }>(
    `SELECT p.id FROM clientes p WHERE p.cuenta_id = $1 AND p.id = ANY($3::uuid[]) AND ${sqlPropio('cliente', 'p', '$1', '$2::uuid')}`,
    [cuentaId, usuarioId, unicas],
  );
  return new Set(consulta.rows.map(fila => fila.id));
}
