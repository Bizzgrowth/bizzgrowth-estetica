import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { Migrador } from '../src/nucleo/migrador';

/**
 * PostgreSQL de verdad para las pruebas de migraciones, sin servidor.
 *
 * PGlite es PostgreSQL compilado a WebAssembly: ejecuta el mismo SQL, con el
 * mismo planificador, los mismos catálogos y las mismas transacciones. Una
 * prueba que solo mira el texto de los `.sql` con expresiones regulares se
 * deja engañar por `ADD llm_x text` (sin `COLUMN`) o por un `CREATE TABLE`;
 * una que aplica el SQL y lee el catálogo, no.
 *
 * Diferencias medidas con producción (PostgreSQL 16 de `pgvector/pgvector`):
 * - PGlite 0.5.8 es PostgreSQL 18.3 (`select version()`).
 * - No trae la extensión `vector`. Ninguna migración usa el tipo `vector`
 *   (solo la crea la 001), así que aquí se omite esa línea. Si una migración
 *   llega a usarlo, PGlite fallará al aplicarla: no se salta en silencio.
 * - Es una sola sesión: no aplica los ajustes de `ALTER DATABASE … SET` al
 *   abrir una sesión nueva (los guarda en `pg_db_role_setting`, pero no los
 *   carga). Las pruebas de la puerta de la 023 usan `SET` de sesión.
 */
export async function baseNueva(): Promise<PGlite> {
  return PGlite.create({ extensions: { pgcrypto, pg_trgm } });
}

const EXTENSION_VECTOR = /CREATE EXTENSION IF NOT EXISTS vector;/;

function paraPglite(sql: string): string {
  return sql.replace(EXTENSION_VECTOR, '-- (vector omitida en PGlite: ver apoyo-pglite.ts)');
}

/**
 * Lo que el migrador necesita de `BaseDatos`, sobre PGlite.
 *
 * Sin parámetros va por el protocolo simple (`exec`), igual que `pg` con
 * `pool.query(texto)`: varias sentencias en una sola transacción implícita.
 * Es lo que hace que la puerta de la 023 no deje nada a medias.
 */
export function comoBaseDatos(pg: PGlite) {
  return {
    async query(texto: string, params: unknown[] = []) {
      if (params.length === 0) {
        const resultados = await pg.exec(paraPglite(texto));
        const ultimo = resultados[resultados.length - 1];
        const filas = ultimo?.rows ?? [];
        return { rows: filas, rowCount: filas.length > 0 ? filas.length : (ultimo?.affectedRows ?? 0) };
      }
      const resultado = await pg.query(texto, params);
      const filas = resultado.rows;
      return { rows: filas, rowCount: filas.length > 0 ? filas.length : (resultado.affectedRows ?? 0) };
    },
    /**
     * Como `BaseDatos.transaccion`. El cliente acepta también la forma de objeto de `pg` (`{ text, values, query_timeout }`),
     * que usa la siembra del módulo IA del migrador desde 0bb94d45: sin esto, esa siembra fallaba aquí en silencio (el
     * migrador avisa y sigue) y las pruebas que la esperan no la veían. `query_timeout` es del driver: aquí no aplica.
     */
    async transaccion<T>(trabajo: (cliente: { query: (consulta: string | { text: string; values?: unknown[] }, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number }> }) => Promise<T>): Promise<T> {
      return pg.transaction(async (tx) =>
        trabajo({
          async query(consulta, params = []) {
            const texto = typeof consulta === 'string' ? consulta : consulta.text;
            const valores = typeof consulta === 'string' ? params : (consulta.values ?? []);
            if (valores.length === 0) {
              // Sin parámetros puede ser un archivo entero de varias sentencias (la migración): `exec`, como arriba.
              const resultados = await tx.exec(paraPglite(texto));
              const ultimo = resultados[resultados.length - 1];
              const filasExec = (ultimo?.rows ?? []) as any[];
              return { rows: filasExec, rowCount: filasExec.length > 0 ? filasExec.length : (ultimo?.affectedRows ?? 0) };
            }
            const resultado = await tx.query(texto, valores);
            const filas = resultado.rows as any[];
            return { rows: filas, rowCount: filas.length > 0 ? filas.length : (resultado.affectedRows ?? 0) };
          },
        }),
      );
    },
  };
}

/** El migrador real, sobre PGlite, sin semillas: solo migraciones. */
export function migradorSobre(pg: PGlite): Migrador {
  const sinSemilla = { aplicar: async () => undefined };
  return new Migrador(comoBaseDatos(pg) as never, sinSemilla as never, {
    modoProceso: 'api',
  } as never);
}

export interface Migracion {
  version: string;
  sql: string;
}

/**
 * Las migraciones que aplica el migrador, en su orden y con su texto.
 *
 * Se obtienen ejecutándolo contra una base falsa que dice que ninguna está
 * aplicada: así la lista es la de `migrador.ts`, no la de la carpeta `sql/`
 * (un archivo que no figura en la lista no se ejecuta nunca).
 */
export async function migracionesDelMigrador(): Promise<Migracion[]> {
  const lista: Migracion[] = [];
  let pendiente: string | null = null;
  const falsa = {
    query: async (texto: string, params: unknown[] = []) => {
      if (/^SELECT version FROM schema_migraciones/.test(texto)) {
        pendiente = String(params[0]);
      } else if (pendiente !== null && params.length === 0) {
        lista.push({ version: pendiente, sql: texto });
        pendiente = null;
      }
      return { rowCount: 0, rows: [] };
    },
    // La siembra del módulo IA del arranque: aquí no hay base; sin esto el migrador avisa en cada prueba.
    // La migración corre dentro de una transacción con su propio tope: su texto llega como `{ text }` mientras hay una pendiente.
    transaccion: async (trabajo: (cliente: { query: (c: string | { text: string }) => Promise<unknown> }) => Promise<unknown>) =>
      trabajo({
        query: async (consulta) => {
          if (pendiente !== null && typeof consulta !== 'string') {
            lista.push({ version: pendiente, sql: consulta.text });
            pendiente = null;
          }
          return { rowCount: 0, rows: [] };
        },
      }),
  };
  const sinSemilla = { aplicar: async () => undefined };
  await new Migrador(falsa as never, sinSemilla as never, { modoProceso: 'api' } as never)
    .onModuleInit();
  return lista;
}

/**
 * Las migraciones del migrador hasta `version` (incluida), en su orden: la base tal como estaba en ese punto de la
 * historia. Para repetir una migración vieja y ver que es idempotente sin volver a correr las de después, que en
 * producción nunca se repiten (la 080 retira permisos y el rol BASE_ANTERIOR que las anteriores vuelven a crear).
 */
export function hasta(lista: Migracion[], version: string): Migracion[] {
  const indice = lista.findIndex(m => m.version === version);
  if (indice < 0) throw new Error(`la ${version} no está en el migrador`);
  return lista.slice(0, indice + 1);
}

/** Aplica migraciones a mano, cada una en su transacción implícita. */
export async function aplicar(pg: PGlite, migraciones: Migracion[]): Promise<void> {
  for (const migracion of migraciones) {
    try {
      await pg.exec(paraPglite(migracion.sql));
    } catch (error) {
      throw new Error(`la migración ${migracion.version} falló en PGlite: ${(error as Error).message}`);
    }
  }
}

async function filas(pg: PGlite, sql: string): Promise<string[]> {
  const resultado = await pg.query<{ f: string }>(sql);
  return resultado.rows.map(fila => fila.f);
}

/**
 * Fotografía del esquema `public`: lo que una migración puede añadir o quitar.
 *
 * Todo va ordenado por nombre y sin OID ni posiciones de columna: dos bases
 * con el mismo esquema dan la misma fotografía aunque hayan llegado a él por
 * caminos distintos (una columna borrada deja un hueco en `attnum`).
 */
export async function esquema(pg: PGlite) {
  return {
    relaciones: await filas(
      pg,
      `SELECT relname || ' (' || relkind::text || ')' AS f
         FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
        ORDER BY 1`,
    ),
    columnas: await filas(
      pg,
      `SELECT c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
              || CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE '' END
              || coalesce(' DEFAULT ' || pg_get_expr(d.adbin, d.adrelid), '') AS f
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
          AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY 1`,
    ),
    restricciones: await filas(
      pg,
      `SELECT conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS f
         FROM pg_constraint
        WHERE connamespace = 'public'::regnamespace
        ORDER BY 1`,
    ),
    indices: await filas(pg, `SELECT indexdef AS f FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1`),
    disparadores: await filas(
      pg,
      `SELECT pg_get_triggerdef(t.oid) AS f
         FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        WHERE c.relnamespace = 'public'::regnamespace AND NOT t.tgisinternal
        ORDER BY 1`,
    ),
    funciones: await filas(
      pg,
      `SELECT p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') ' || md5(p.prosrc) AS f
         FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace
        ORDER BY 1`,
    ),
    comentarios: await filas(
      pg,
      `SELECT c.relname || coalesce('.' || a.attname, '') || ': ' || d.description AS f
         FROM pg_description d
         JOIN pg_class c ON c.oid = d.objoid AND d.classoid = 'pg_class'::regclass
         LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = d.objsubid AND d.objsubid > 0
        WHERE c.relnamespace = 'public'::regnamespace
        ORDER BY 1`,
    ),
    tipos: await filas(
      pg,
      `SELECT t.typname || ' ' || coalesce(string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder), '') AS f
         FROM pg_type t LEFT JOIN pg_enum e ON e.enumtypid = t.oid
        WHERE t.typnamespace = 'public'::regnamespace AND t.typtype IN ('e', 'd')
        GROUP BY t.typname
        ORDER BY 1`,
    ),
    permisos: await filas(
      pg,
      `SELECT codigo || ' [' || dominio || '] ' || descripcion AS f FROM permisos ORDER BY 1`,
    ),
    rolPermisos: await filas(
      pg,
      `SELECT r.codigo || ' → ' || rp.permiso_codigo || ' (' || rp.ambito || ')' AS f
         FROM rol_permisos rp JOIN roles r ON r.id = rp.rol_id
        ORDER BY 1`,
    ),
  };
}

export type Esquema = Awaited<ReturnType<typeof esquema>>;

/** Lo que está en una fotografía y no en la otra, para que el fallo se lea. */
export function diferencias(a: Record<string, string[]>, b: Record<string, string[]>): string[] {
  const salida: string[] = [];
  for (const parte of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const enA = new Set(a[parte] ?? []);
    const enB = new Set(b[parte] ?? []);
    for (const x of enA) if (!enB.has(x)) salida.push(`${parte}: solo en la primera → ${x}`);
    for (const x of enB) if (!enA.has(x)) salida.push(`${parte}: solo en la segunda → ${x}`);
  }
  return salida;
}
