import { createHash } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { BaseDatos } from '../nucleo/base-datos';

export interface Fragmento {
  clave: string;
  servicio: string | null;
  titulo: string;
  texto: string;
}

interface Tratamiento {
  slug: string;
  nombre: string;
  area: string;
  /** Cómo lo llama la gente («plan premium»); entran en la búsqueda con el peso del nombre (N7). */
  sinonimos?: string[];
  lema: string;
  destacado: string;
  queEs: string[];
  indicaciones: string[];
  /** `n`: número de la pregunta en la web (generar.mjs excluye algunas; la clave no se corre). */
  faq: { n?: number; pregunta: string; respuesta: string }[];
}

/** Archivo versionado que genera conocimiento/generar.mjs. */
const ARCHIVO = join(process.cwd(), 'conocimiento', 'tratamientos.json');

/** Parte cada servicio en fragmentos pequeños: una pregunta frecuente es un fragmento. */
export function fragmentar(tratamientos: Tratamiento[]): (Fragmento & { area: string; sinonimos: string })[] {
  const salida: (Fragmento & { area: string; sinonimos: string })[] = [];
  for (const t of tratamientos) {
    const base = { servicio: t.nombre, area: t.area, sinonimos: (t.sinonimos ?? []).join(' ') };
    const resumen = [t.lema, t.destacado, ...t.queEs].filter(Boolean).join(' ');
    if (resumen) salida.push({ ...base, clave: `${t.slug}#resumen`, titulo: `${t.nombre}: qué es`, texto: resumen });
    if (t.indicaciones.length) {
      salida.push({ ...base, clave: `${t.slug}#indicaciones`, titulo: `${t.nombre}: para quién`, texto: t.indicaciones.join(' ') });
    }
    t.faq.forEach((f, i) => salida.push({ ...base, clave: `${t.slug}#faq${f.n ?? i + 1}`, titulo: f.pregunta, texto: f.respuesta }));
  }
  return salida;
}

/**
 * Conocimiento del agente: se carga al arrancar desde el archivo
 * versionado si cambió (por hash) y se consulta con búsqueda de texto completo.
 */
@Injectable()
export class Conocimiento implements OnApplicationBootstrap {
  private readonly log = new Logger('Conocimiento');

  constructor(private readonly db: BaseDatos) {}

  /**
   * Después de las migraciones (que corren en onModuleInit). Se compara con
   * la ÚLTIMA versión cargada, no con cualquiera: al volver atrás a un
   * despliegue anterior, su hash ya figura en la tabla y, si bastara con
   * eso, quedaría cargado el conocimiento de la versión retirada.
   */
  async onApplicationBootstrap(): Promise<void> {
    // Sin el archivo (instalación sin conocimiento cargado) el agente sigue sin él.
    if (!existsSync(ARCHIVO)) return;
    const crudo = readFileSync(ARCHIVO, 'utf8');
    const hash = createHash('sha256').update(crudo).digest('hex');
    const ultima = await this.db.query<{ hash: string }>('SELECT hash FROM conocimiento_version ORDER BY cargado_en DESC LIMIT 1');
    if (ultima.rows[0]?.hash === hash) return;
    const { fuente, tratamientos } = JSON.parse(crudo) as { fuente: string; tratamientos: Tratamiento[] };
    const fragmentos = fragmentar(tratamientos);
    await this.db.transaccion(async (c) => {
      await c.query('DELETE FROM conocimiento');
      for (const f of fragmentos) {
        await c.query(
          'INSERT INTO conocimiento (clave, fuente, servicio, area, sinonimos, titulo, texto) VALUES ($1,$2,$3,$4,$5,$6,$7)',
          [f.clave, fuente, f.servicio, f.area, f.sinonimos, f.titulo, f.texto],
        );
      }
      await c.query(
        `INSERT INTO conocimiento_version (hash, fuente, fragmentos) VALUES ($1,$2,$3)
         ON CONFLICT (hash) DO UPDATE SET cargado_en = now(), fuente = EXCLUDED.fuente, fragmentos = EXCLUDED.fragmentos`,
        [hash, fuente, fragmentos.length],
      );
    });
    this.log.log(`Conocimiento cargado: ${fragmentos.length} fragmentos de ${tratamientos.length} tratamientos (${fuente})`);
  }

  /**
   * Los fragmentos más pertinentes para una consulta. Une los términos con O
   * (no con Y): una pregunta natural tiene palabras que ningún fragmento
   * contiene todas a la vez, y con Y no volvería nada.
   */
  async buscar(consulta: string, limite = 5): Promise<Fragmento[]> {
    const filas = await this.db.query<Fragmento>(CONSULTA_BUSQUEDA, [consulta, limite]);
    return filas.rows;
  }
}

/**
 * La consulta de `buscar`. Los lexemas se sacan con la misma configuración
 * (`spanish` sobre `f_unaccent`) con la que se genera `conocimiento.tsv` en
 * sql/002: si una cambia y la otra no, la búsqueda deja de encontrar.
 */
export const CONSULTA_BUSQUEDA = `WITH q AS (
         SELECT to_tsquery('simple', string_agg(quote_literal(lexeme), ' | ')) AS q
         FROM unnest(to_tsvector('spanish', f_unaccent($1)))
       )
       SELECT c.clave, c.servicio, c.titulo, c.texto
       FROM conocimiento c, q
       WHERE q.q IS NOT NULL AND c.tsv @@ q.q
       ORDER BY ts_rank_cd(c.tsv, q.q) DESC
       LIMIT $2`;
