import { randomUUID } from 'crypto';
import type { AccionAccesoDocumental, CodigoPermiso } from '../../comun/contratos';
import type { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorProhibido } from '../../nucleo/errores-http';
import { puedeEfectivo } from '../../nucleo/guardia';

/**
 * Quién ve qué categoría y el log de accesos.
 *
 * La ruta exige `documento:leer` (o `documento:administrar` en la configuración);
 * esto decide, además, sobre qué categorías: ADMIN y AUDITORÍA de negocio ven
 * todas por regla (desde la 080 AUDITORÍA no tiene Documentos), igual que la
 * plataforma owner/admin; los demás roles, solo las categorías que la matriz
 * `documental_rol_categorias` les asigna en la cuenta. Sin asignación, nada:
 * mínimo privilegio por defecto.
 */

type Consultable = Pick<BaseDatos, 'query'>;

/** Roles de negocio que ven todas las categorías sin pasar por la matriz. */
export const ROLES_CON_TODAS_LAS_CATEGORIAS = ['ADMIN', 'AUDITORIA'] as const;

/** Roles de negocio que se configuran en la matriz (los de la configuración menos ADMIN, AUDITORÍA y SISTEMA). */
export const ROLES_CONFIGURABLES = ['SUPERVISOR', 'ASESOR', 'PROFESIONAL', 'AUXILIAR', 'RECEPCION'] as const;

/**
 * Segunda llave: la guardia ya exige el permiso en la ruta; el caso de uso lo
 * vuelve a mirar para que una ruta nueva mal decorada no abra la escritura
 * (la ruta y el caso piden el mismo permiso de módulo).
 */
export async function exigirPermiso(db: Consultable, contexto: Contexto, permiso: CodigoPermiso): Promise<void> {
  if (!(await puedeEfectivo(db, contexto, permiso))) throw new ErrorProhibido();
}

/** Las categorías que puede ver (y descargar) quien pregunta en su cuenta. */
export async function categoriasVisibles(db: Consultable, contexto: Contexto, cuentaId: string): Promise<Set<string>> {
  if (contexto.actor.rol === 'owner' || contexto.actor.rol === 'admin') {
    const todas = await db.query<{ codigo: string }>(`SELECT codigo FROM documental_categorias`);
    return new Set(todas.rows.map(fila => fila.codigo));
  }
  const filas = await db.query<{ codigo: string }>(
    `SELECT c.codigo
       FROM documental_categorias c
      WHERE EXISTS (
        SELECT 1 FROM usuario_roles ur JOIN roles r ON r.id = ur.rol_id
         WHERE ur.usuario_id = $1
           AND (r.codigo = ANY($3::text[])
                OR EXISTS (SELECT 1 FROM documental_rol_categorias rc
                            WHERE rc.cuenta_id = $2 AND rc.rol_id = r.id AND rc.categoria = c.codigo)))`,
    [contexto.actor.id, cuentaId, [...ROLES_CON_TODAS_LAS_CATEGORIAS]],
  );
  return new Set(filas.rows.map(fila => fila.codigo));
}

export interface DatosAcceso {
  accion: AccionAccesoDocumental;
  documentoId?: string | null;
  categoria?: string | null;
  sensible: boolean;
  consulta?: string | null;
  resultados?: number | null;
  origen?: string | null;
}

/**
 * Una fila en el log append-only de accesos. Se escribe fuera de cualquier
 * transacción de la petición: una denegación queda registrada aunque la
 * respuesta sea un 403.
 */
export async function registrarAcceso(db: Consultable, contexto: Contexto, cuentaId: string, datos: DatosAcceso): Promise<void> {
  await db.query(
    `INSERT INTO documental_accesos
       (id, cuenta_id, usuario_id, usuario_nombre, accion, documento_id, categoria, sensible, consulta, resultados, origen, solicitud_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [
      randomUUID(),
      cuentaId,
      contexto.actor.id,
      contexto.actor.nombreCompleto.slice(0, 200),
      datos.accion,
      datos.documentoId ?? null,
      datos.categoria ?? null,
      datos.sensible,
      datos.consulta ? datos.consulta.slice(0, 300) : null,
      datos.resultados ?? null,
      datos.origen ? datos.origen.slice(0, 64) : null,
      esUuid(contexto.solicitudId) ? contexto.solicitudId : null,
    ],
  );
}

function esUuid(valor: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(valor);
}

/**
 * Origen de la petición para el log: la cadena de `X-Forwarded-For` tal cual
 * (recortada a 64 caracteres) o, sin ella, `req.ip`. En producción la petición
 * pasa por Caddy y por el nginx del panel (`frontend-crm/nginx.conf`, que añade
 * `$proxy_add_x_forwarded_for`), así que la última entrada es la de un proxy y
 * no la de quien pide; cuál es la del cliente depende de cómo Caddy trata esa
 * cabecera [VERIFICAR]. Por eso se guarda la cadena entera y no se elige una.
 */
export function origenDe(peticion: { ip?: string; headers?: Record<string, string | string[] | undefined> }): string | null {
  const reenviado = peticion.headers?.['x-forwarded-for'];
  const cadena = (Array.isArray(reenviado) ? reenviado.join(',') : reenviado ?? '')
    .split(',')
    .map(parte => parte.trim())
    .filter(Boolean)
    .join(', ');
  return (cadena || peticion.ip || '').slice(0, 64) || null;
}
