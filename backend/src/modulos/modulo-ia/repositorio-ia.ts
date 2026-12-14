import {
  CLAVES_SECCION_IA,
  TIPOS_ELEMENTO_IA,
  type CambioIa,
  type DocumentoIa,
  type EstadoConfiguracionIa,
  type FilaElementoIa,
  type TipoElementoIa,
} from '../../comun/contratos';
import type { QueryResultRow } from 'pg';
import { ErrorConflicto } from '../../nucleo/errores-http';

/**
 * Acceso a las tablas del módulo IA (069): el documento corto (`ia_configuracion`) y las listas (`ia_elementos`), en
 * borrador y publicada. Funciones sueltas sobre algo que tenga `query` (la base o el cliente de una transacción), para
 * que los casos de uso las usen dentro y fuera de una transacción.
 */

export type Consultable = { query<T extends QueryResultRow = any>(texto: string, params?: unknown[]): Promise<{ rows: T[]; rowCount: number | null }> };

export interface EstadoDocumentoIa {
  contenido: DocumentoIa;
  version: number;
  revision: number;
  restauradaDe: number | null;
  actualizadoEn: string | null;
  actualizadoPor: string | null;
}

/** Una foto completa de un estado: documento y listas. Es lo que se publica, se compara y se guarda en versiones. */
export interface FotoIa {
  documento: DocumentoIa;
  elementos: FilaElementoIa[];
}

function iso(valor: Date | string | null | undefined): string | null {
  if (!valor) return null;
  return new Date(valor).toISOString();
}

/** El documento de un estado. Sin fila: vacío, versión 0 (todo por defecto). */
export async function leerDocumento(db: Consultable, cuentaId: string, estado: EstadoConfiguracionIa): Promise<EstadoDocumentoIa> {
  const r = await db.query<{
    contenido: DocumentoIa;
    version: number;
    revision: number;
    restaurada_de: number | null;
    actualizado_en: Date | null;
    nombre: string | null;
  }>(
    `SELECT c.contenido, c.version, c.revision, c.restaurada_de, c.actualizado_en, u.nombre_completo AS nombre
       FROM ia_configuracion c LEFT JOIN usuarios u ON u.id = c.actualizado_por
      WHERE c.cuenta_id = $1 AND c.estado = $2`,
    [cuentaId, estado],
  );
  const fila = r.rows[0];
  if (!fila) return { contenido: {}, version: 0, revision: 0, restauradaDe: null, actualizadoEn: null, actualizadoPor: null };
  return {
    contenido: fila.contenido ?? {},
    version: Number(fila.version),
    revision: Number(fila.revision),
    restauradaDe: fila.restaurada_de === null ? null : Number(fila.restaurada_de),
    actualizadoEn: iso(fila.actualizado_en),
    actualizadoPor: fila.nombre,
  };
}

/** Las filas de las listas de un estado (de un tipo, o de todos). */
export async function leerElementos(db: Consultable, cuentaId: string, estado: EstadoConfiguracionIa, tipo?: TipoElementoIa): Promise<FilaElementoIa[]> {
  const r = await db.query<{ tipo: TipoElementoIa; clave: string; datos: any; activo: boolean; orden: number }>(
    `SELECT tipo, clave, datos, activo, orden FROM ia_elementos
      WHERE cuenta_id = $1 AND estado = $2 AND ($3::text IS NULL OR tipo = $3)
      ORDER BY tipo, orden, clave`,
    [cuentaId, estado, tipo ?? null],
  );
  return r.rows.map(f => ({ tipo: f.tipo, clave: f.clave, datos: f.datos ?? {}, activo: f.activo, orden: Number(f.orden) }));
}

export async function leerFoto(db: Consultable, cuentaId: string, estado: EstadoConfiguracionIa): Promise<FotoIa> {
  const documento = (await leerDocumento(db, cuentaId, estado)).contenido;
  return { documento, elementos: await leerElementos(db, cuentaId, estado) };
}

/** Crea las dos filas del documento si faltan (al primer cambio). */
export async function asegurarDocumentos(db: Consultable, cuentaId: string): Promise<void> {
  await db.query(
    `INSERT INTO ia_configuracion (cuenta_id, estado) VALUES ($1, 'borrador'), ($1, 'publicada')
     ON CONFLICT (cuenta_id, estado) DO NOTHING`,
    [cuentaId],
  );
}

/**
 * Concurrencia optimista del borrador: bloquea su fila, compara la revisión que mandó el panel con la actual y, si
 * coincide, la sube. Devuelve la revisión nueva. Debe llamarse dentro de una transacción.
 */
export async function tomarRevision(db: Consultable, cuentaId: string, revision: unknown, actorId: string): Promise<number> {
  await asegurarDocumentos(db, cuentaId);
  const r = await db.query<{ revision: number }>(
    `SELECT revision FROM ia_configuracion WHERE cuenta_id = $1 AND estado = 'borrador' FOR UPDATE`,
    [cuentaId],
  );
  const actual = Number(r.rows[0]?.revision ?? 0);
  if (typeof revision !== 'number' || !Number.isInteger(revision) || revision !== actual) {
    throw new ErrorConflicto('Otra persona cambió el borrador mientras lo editabas. Recarga para ver la versión actual.', [
      { campo: 'revision', mensaje: `La revisión actual es ${actual}.` },
    ]);
  }
  await db.query(
    `UPDATE ia_configuracion SET revision = revision + 1, actualizado_por = $2, actualizado_en = now()
      WHERE cuenta_id = $1 AND estado = 'borrador'`,
    [cuentaId, actorId],
  );
  return actual + 1;
}

/** Reemplaza todas las listas de un estado por las dadas (publicar, descartar, restaurar). */
export async function reemplazarElementos(db: Consultable, cuentaId: string, estado: EstadoConfiguracionIa, filas: readonly FilaElementoIa[], actorId: string | null): Promise<void> {
  await db.query(`DELETE FROM ia_elementos WHERE cuenta_id = $1 AND estado = $2`, [cuentaId, estado]);
  for (const f of filas) {
    await db.query(
      `INSERT INTO ia_elementos (cuenta_id, estado, tipo, clave, datos, activo, orden, actualizado_por)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8)`,
      [cuentaId, estado, f.tipo, f.clave, JSON.stringify(f.datos ?? {}), f.activo, f.orden, actorId],
    );
  }
}

function distintos(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) !== JSON.stringify(b ?? null);
}

/**
 * Lo que cambia de `publicada` a `borrador`: en el documento, campo a campo; en las listas, elemento a elemento
 * (`seccion` = tipo, `campo` = clave). Una sección ausente y una en `null` son lo mismo.
 */
export function diferenciasIa(publicada: FotoIa, borrador: FotoIa): CambioIa[] {
  const cambios: CambioIa[] = [];
  for (const seccion of CLAVES_SECCION_IA) {
    const a = (publicada.documento[seccion] ?? null) as Record<string, unknown> | null;
    const b = (borrador.documento[seccion] ?? null) as Record<string, unknown> | null;
    const campos = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
    for (const campo of campos) {
      const va = a?.[campo] ?? null;
      const vb = b?.[campo] ?? null;
      if (distintos(va, vb)) cambios.push({ seccion, campo, publicada: va, borrador: vb });
    }
  }
  for (const tipo of TIPOS_ELEMENTO_IA) {
    const de = (foto: FotoIa) => new Map(foto.elementos.filter(e => e.tipo === tipo).map(e => [e.clave, { datos: e.datos, activo: e.activo, orden: e.orden }]));
    const a = de(publicada);
    const b = de(borrador);
    for (const clave of new Set([...a.keys(), ...b.keys()])) {
      const va = a.get(clave) ?? null;
      const vb = b.get(clave) ?? null;
      if (distintos(va, vb)) cambios.push({ seccion: tipo, campo: clave, publicada: va, borrador: vb });
    }
  }
  return cambios;
}
