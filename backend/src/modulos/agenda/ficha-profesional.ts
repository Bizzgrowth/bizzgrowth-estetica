/**
 * («en la agenda solo aparece Negocio Ejemplo»): la ficha de profesional (`profesionales`) de cada
 * persona del equipo con el rol de negocio PROFESIONAL.
 *
 * Por qué hace falta: la Agenda (columnas del calendario, horario de los profesionales), la Agenda de la IA y el
 * módulo de IA leen `profesionales`, y esa ficha solo la creaba la semilla (el profesional responsable) o `POST /profesionales`, que
 * no tiene pantalla. Quien Gestión del negocio daba de alta en «Usuarios» con el rol Profesional no tenía ficha y no
 * salía en ningún lado. Ahora la ficha nace sola al darle el rol (crear la persona o cambiarle el rol), con su nombre
 * completo como nombre visible; la 153 la crea para quienes ya tenían el rol.
 *
 * Nunca borra ni cambia una ficha: si a alguien se le quita el rol, su ficha y sus citas se quedan (el calendario solo
 * muestra a quien tiene el usuario activo). Idempotente: con ficha, o sin el rol, no hace nada.
 */

/** Lo único que hace falta: un cliente con `query` (la base o el de una transacción). */
export interface ConsultaFicha {
  query(texto: string, valores?: unknown[]): Promise<unknown>;
}

/** La persona con el rol PROFESIONAL y sin ficha. La 153 aplica el mismo criterio a toda la base. */
const SQL_SIN_FICHA = `INSERT INTO profesionales (id, cuenta_id, usuario_id, nombre_visible)
  SELECT gen_random_uuid(), u.cuenta_id, u.id, left(u.nombre_completo, 200)
    FROM usuarios u
    JOIN usuario_roles ur ON ur.usuario_id = u.id
    JOIN roles r ON r.id = ur.rol_id AND r.codigo = 'PROFESIONAL'
   WHERE u.id = $1 AND u.rol = 'user' AND u.tipo = 'humano' AND u.cuenta_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM profesionales e WHERE e.usuario_id = u.id)
  ON CONFLICT (usuario_id) DO NOTHING`;

/** Crea la ficha de profesional de `usuarioId` si tiene el rol PROFESIONAL y aún no la tiene. Va en la transacción que da el rol. */
export async function asegurarFichaProfesional(db: ConsultaFicha, usuarioId: string): Promise<void> {
  await db.query(SQL_SIN_FICHA, [usuarioId]);
}

/**
 * (ampliación): cuándo un profesional está vigente, en un solo sitio. Muchos profesionales de la
 * negocio no usan el CRM: su ficha no tiene usuario (`usuario_id` NULL desde la 153). Vigente = el negocio no lo
 * desactivó y, si tiene un usuario vinculado, ese usuario está activo (un retirado del CRM no recibe citas). Lo usan
 * la agenda, la agenda de la IA y el módulo de IA, en vez de unirse a `usuarios` cada uno por su cuenta.
 */
export function profesionalVigente(alias = 'e'): string {
  return `(${alias}.activo AND (${alias}.usuario_id IS NULL OR EXISTS (SELECT 1 FROM usuarios uv WHERE uv.id = ${alias}.usuario_id AND uv.estado = 'activo')))`;
}
