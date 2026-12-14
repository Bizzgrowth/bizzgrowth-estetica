import type { CodigoPermiso } from '../comun/contratos';
import type { BaseDatos } from './base-datos';
import type { Contexto } from './contexto';
import { ErrorNoEncontrado, ErrorProhibido } from './errores-http';
import { ambitoEfectivo } from './guardia';

/**
 * El ámbito «propios» de la matriz de roles (`MATRIZ_ROLES`, 080): la única regla del CRM que dice qué lead, qué
 * cliente, qué cita y qué conversación son «de» una persona. Toda ruta que lee o escribe uno de esos recursos (o algo
 * que cuelga de ellos: tareas, llamadas, conversaciones, fichas, contadores) pasa por aquí; nadie la reescribe.
 *
 * Qué es «propio» para cada recurso (`usuario` es quien pregunta):
 * - **Lead**: asignado a él (`leads.asignado_a`, que copia la asesora de su conversación en Chatwoot) o sin asesora,
 *   para poder tomarlo (`PUT /leads/:id/asesora`: con «propios» solo se toma uno sin asesora o se suelta uno propio).
 * - **Cliente**: la creó él (`clientes.creado_por`: «Nuevo cliente», «Pasar a cliente», la carga de clientes);
 *   tiene o tuvo una cita con un profesional cuyo usuario es él (su agenda); él agendó una cita suya
 *   (`citas.creada_por`); un lead asignado a él se convirtió en ella; o él emitió una orden suya o ejecutó uno de sus
 *   ítems (la auxiliar de aplicaciones).
 * - **Cita**: es de su agenda (el profesional es él), la agendó él, o es de un cliente que llegó por un lead suyo.
 * - **Conversación de Chatwoot**: asignada a su usuario de Chatwoot (`usuarios_chatwoot`) o sin asignar, la misma
 *   regla que el lead.
 *
 * Lo ajeno se responde 404, como lo que no existe, para no confirmar que existe. Las listas lo filtran y los contadores
 * cuentan solo lo propio. Con ámbito «todos» (o el rol de plataforma admin/owner) no se filtra nada.
 */

type Consultable = Pick<BaseDatos, 'query'>;

/** Quien pregunta: lo mismo que pide `ambitoEfectivo` (un `Contexto` sirve). */
export interface QuienAmbito {
  actor: { id: string };
  rol: Contexto['rol'];
}

export type Ambito = 'todos' | 'propios';
export type RecursoPropio = 'lead' | 'cliente' | 'cita';

/** El permiso de módulo de cada recurso. */
export const PERMISO_RECURSO: Readonly<Record<RecursoPropio, CodigoPermiso>> = {
  lead: 'lead:leer',
  cliente: 'cliente:leer',
  cita: 'cita:leer',
};

/**
 * Los módulos con que una persona ve a un cliente en Clientes (`GET /clientes`, `GET /clientes/:id`): quien
 * agenda, cobra o arma una orden también busca al cliente. Con varios, manda el más amplio (ver {@link ambitoDe}).
 * Seguimiento usa la misma regla: el cliente que alguien ve en Clientes es la que puede seguir.
 */
export const PERMISOS_VER_CLIENTE: readonly CodigoPermiso[] = ['cliente:leer', 'cita:leer', 'pago:leer', 'orden:leer'];

const TABLA: Readonly<Record<RecursoPropio, string>> = { lead: 'leads', cliente: 'clientes', cita: 'citas' };

const NO_ENCONTRADO: Readonly<Record<RecursoPropio, string>> = {
  lead: 'No encontramos ese lead.',
  cliente: 'No encontramos ese cliente.',
  cita: 'No encontramos esa cita.',
};

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * El ámbito de quien pregunta sobre lo que abren `permisos` (los de la ruta). Con varios, manda el más amplio: una ruta
 * que se abre con Clientes o con Agenda deja ver a todos los clientes a quien tiene la Agenda de todos. `null` si no
 * tiene ninguno.
 */
export async function ambitoDe(db: Consultable, quien: QuienAmbito, permisos: readonly CodigoPermiso[]): Promise<Ambito | null> {
  const ambitos = await Promise.all(permisos.map(permiso => ambitoEfectivo(db, quien, permiso)));
  if (ambitos.includes('todos')) return 'todos';
  if (ambitos.includes('propios')) return 'propios';
  return null;
}

/**
 * El ámbito en una ruta que la guardia ya abrió con `permisos`: el de {@link ambitoDe}. Si no sale ninguno y la persona
 * no tiene roles de negocio, `todos`: es la regla de `alcanceClientes` (el rol `user` sin roles no pasa la guardia de
 * ningún módulo; solo llega aquí quien llama al caso de uso directamente). Con roles y sin ninguno de `permisos`,
 * `null`.
 */
async function ambitoEnRuta(db: Consultable, quien: QuienAmbito, permisos: readonly CodigoPermiso[]): Promise<Ambito | null> {
  const ambito = await ambitoDe(db, quien, permisos);
  if (ambito) return ambito;
  const roles = await db.query<{ n: number | string }>(`SELECT count(*) AS n FROM usuario_roles WHERE usuario_id = $1`, [quien.actor.id]);
  return Number(roles.rows[0]?.n ?? 0) === 0 ? 'todos' : null;
}

/** {@link ambitoEnRuta} para filtrar una lista o un contador: sin ninguno de `permisos`, lo más estrecho («propios»). */
export async function ambitoDeRuta(db: Consultable, quien: QuienAmbito, permisos: readonly CodigoPermiso[]): Promise<Ambito> {
  return (await ambitoEnRuta(db, quien, permisos)) ?? 'propios';
}

/** El ámbito con que quien pregunta ve a los clientes: el de la lista de Clientes ({@link PERMISOS_VER_CLIENTE}). */
export async function ambitoClientes(db: Consultable, quien: QuienAmbito): Promise<Ambito> {
  return ambitoDeRuta(db, quien, PERMISOS_VER_CLIENTE);
}

/**
 * La condición SQL «es propio de `usuario`» para la fila `alias` del recurso. `cuenta` y `usuario` son los marcadores
 * de los parámetros (`'$1'`, `'$2::uuid'`…).
 */
export function sqlPropio(recurso: RecursoPropio, alias: string, cuenta: string, usuario: string): string {
  switch (recurso) {
    case 'lead':
      return `(${alias}.asignado_a = ${usuario} OR ${alias}.asignado_a IS NULL)`;
    case 'cliente':
      return `(${alias}.creado_por = ${usuario}
           OR EXISTS (SELECT 1 FROM citas ap_c JOIN profesionales ap_e ON ap_e.id = ap_c.profesional_id
                        WHERE ap_c.cuenta_id = ${cuenta} AND ap_c.cliente_id = ${alias}.id AND ap_e.usuario_id = ${usuario})
           OR EXISTS (SELECT 1 FROM citas ap_c WHERE ap_c.cuenta_id = ${cuenta} AND ap_c.cliente_id = ${alias}.id AND ap_c.creada_por = ${usuario})
           OR EXISTS (SELECT 1 FROM leads ap_l WHERE ap_l.cuenta_id = ${cuenta} AND ap_l.cliente_id = ${alias}.id AND ap_l.asignado_a = ${usuario})
           OR EXISTS (SELECT 1 FROM ordenes_servicio ap_o WHERE ap_o.cuenta_id = ${cuenta} AND ap_o.cliente_id = ${alias}.id
                        AND (ap_o.emitida_por = ${usuario}
                             OR EXISTS (SELECT 1 FROM items_orden ap_i WHERE ap_i.orden_id = ap_o.id AND ap_i.ejecutado_por = ${usuario}))))`;
    case 'cita':
      return `(EXISTS (SELECT 1 FROM profesionales ap_e WHERE ap_e.id = ${alias}.profesional_id AND ap_e.usuario_id = ${usuario})
           OR ${alias}.creada_por = ${usuario}
           OR EXISTS (SELECT 1 FROM clientes ap_p WHERE ap_p.id = ${alias}.cliente_id AND ap_p.creado_por = ${usuario})
           OR EXISTS (SELECT 1 FROM leads ap_l WHERE ap_l.cuenta_id = ${cuenta} AND ap_l.cliente_id = ${alias}.cliente_id AND ap_l.asignado_a = ${usuario}))`;
  }
}

/**
 * `' AND <propio>'` con ámbito «propios», para pegar a un `WHERE`. Con «todos» no filtra, pero nombra igual el
 * parámetro de `usuario` (que debe llevar su tipo, p. ej. `'$2::uuid'`): la consulta lleva los mismos parámetros con
 * cualquier ámbito.
 */
export function filtroPropios(recurso: RecursoPropio, ambito: Ambito, alias: string, cuenta: string, usuario: string): string {
  return ambito === 'todos' ? ` AND ${usuario} IS NOT NULL` : ` AND ${sqlPropio(recurso, alias, cuenta, usuario)}`;
}

/** La regla del lead para lo que ya está en memoria (la lista de Leads en caché, la asesora de una conversación). */
export function leadPropio(asignadoA: string | null, usuarioId: string): boolean {
  return asignadoA === null || asignadoA === usuarioId;
}

/** De `ids`, los que `usuarioId` ve con `ambito` (todos los de la cuenta con «todos»). Una consulta. */
export async function idsVisibles(
  db: Consultable,
  cuentaId: string,
  usuarioId: string,
  recurso: RecursoPropio,
  ids: readonly string[],
  ambito: Ambito,
): Promise<Set<string>> {
  const unicos = [...new Set(ids.filter(id => ES_UUID.test(id)))];
  if (unicos.length === 0) return new Set();
  const filas = await db.query<{ id: string }>(
    `SELECT x.id FROM ${TABLA[recurso]} x WHERE x.cuenta_id = $1 AND x.id = ANY($2::uuid[])${filtroPropios(recurso, ambito, 'x', '$1', '$3::uuid')}`,
    [cuentaId, unicos, usuarioId],
  );
  return new Set(filas.rows.map(f => f.id));
}

/**
 * El recurso existe en la cuenta y quien pregunta lo ve; si no, 404 (lo ajeno no se distingue de lo que no existe).
 * Sin el módulo (ninguno de `permisos`), 403, como la guardia: eso no dice nada del recurso. `permisos`: los que abren
 * la ruta (por defecto, el del módulo del recurso). Devuelve el ámbito con que lo ve.
 */
export async function exigirVisible(
  db: Consultable,
  quien: QuienAmbito,
  cuentaId: string,
  recurso: RecursoPropio,
  id: string,
  permisos: readonly CodigoPermiso[] = [PERMISO_RECURSO[recurso]],
): Promise<Ambito> {
  const ambito = await ambitoEnRuta(db, quien, permisos);
  if (!ambito) throw new ErrorProhibido();
  if (typeof id !== 'string' || !ES_UUID.test(id)) throw new ErrorNoEncontrado(NO_ENCONTRADO[recurso]);
  const visibles = await idsVisibles(db, cuentaId, quien.actor.id, recurso, [id], ambito);
  if (!visibles.has(id.toLowerCase())) throw new ErrorNoEncontrado(NO_ENCONTRADO[recurso]);
  return ambito;
}

/** El usuario de Chatwoot vinculado a `usuarioId` (`usuarios_chatwoot`), o `null`. */
async function chatwootDe(db: Consultable, cuentaId: string, usuarioId: string): Promise<number | null> {
  const fila = (
    await db.query<{ chatwoot_user_id: number | string }>(
      `SELECT chatwoot_user_id FROM usuarios_chatwoot WHERE cuenta_id = $1 AND usuario_id = $2 LIMIT 1`,
      [cuentaId, usuarioId],
    )
  ).rows[0];
  return fila ? Number(fila.chatwoot_user_id) : null;
}

/**
 * Una conversación de Chatwoot (de la foto del sincronizador) con el ámbito de `conversacion:leer`: con «propios»,
 * asignada a su usuario de Chatwoot o sin asignar. 404 si no.
 */
export async function exigirConversacionVisible(
  db: Consultable,
  quien: QuienAmbito,
  cuentaId: string,
  conversacion: { asignadaA: number | null },
): Promise<void> {
  const ambito = await ambitoDe(db, quien, ['conversacion:leer']);
  if (ambito === 'todos') return;
  if (ambito === 'propios') {
    if (conversacion.asignadaA === null) return;
    const propio = await chatwootDe(db, cuentaId, quien.actor.id);
    if (propio !== null && propio === conversacion.asignadaA) return;
  }
  throw new ErrorNoEncontrado('No encontramos esa conversación entre las que lee el CRM. Vuelve a cargar la lista.');
}
