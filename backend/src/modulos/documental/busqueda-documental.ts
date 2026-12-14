import { ZONA_HORARIA } from '../../nucleo/zona';
import { Inject, Injectable } from '@nestjs/common';
import {
  RESULTADOS_BUSQUEDA,
  type DetalleCampo,
  type ResultadoBusquedaDocumental,
  type ResultadoBusquedaItem,
} from '../../comun/contratos';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { exigirCuenta } from '../exigir';
import { categoriasVisibles, registrarAcceso } from './acceso-documental';
import { ES_UUID, diaBogota, esFecha, terminosDeConsulta } from './reglas-documental';
import { SQL_DOCUMENTO, vistasDocumentos, type FilaDocumento } from './vista-documental';

/** Parecido mínimo del título (pg_trgm `word_similarity`) para entrar sin coincidir en texto completo. */
export const PARECIDO_MINIMO_TITULO = 0.5;

/**
 * Búsqueda en lenguaje natural con el texto completo de PostgreSQL
 * (diccionario `spanish`) y trigramas (`pg_trgm`, creada por la 001), sin
 * embeddings ni proveedor externo: la opción de embeddings queda como decisión
 * propuesta (design.md de P7; ADR-014).
 *
 * Cómo se lee «búsqueme la cámara de comercio»: se quitan las palabras de
 * relleno («búsqueme», «la», «de»), se normaliza sin tildes y cada palabra que
 * queda suma (O lógico, no Y): `cam | comerci`. El vector del documento lleva
 * el título (peso A), la categoría con sus sinónimos (B), la descripción (C) y
 * el texto de los .txt (D). El orden suma: 1 si están todas las palabras, 0,5
 * si además van seguidas como en la consulta («cámara de comercio»), el rango
 * de texto completo (0–1) y el parecido del título (0–1), para que una errata
 * («camra») también encuentre.
 *
 * Nunca devuelve texto generado: solo documentos existentes con su enlace
 *. Las categorías negocios no tienen vector (043): no salen nunca.
 * Solo busca en las categorías que quien pregunta puede ver.
 */
@Injectable()
export class BusquedaDocumental {
  constructor(@Inject(BaseDatos) private readonly db: BaseDatos) {}

  async buscar(contexto: Contexto, consulta: Record<string, unknown> = {}, origen: string | null = null): Promise<ResultadoBusquedaDocumental> {
    const cuentaId = exigirCuenta(contexto);
    const hoy = diaBogota(new Date());
    const texto = typeof consulta.q === 'string' ? consulta.q : '';
    const terminos = terminosDeConsulta(texto);
    const modo = consulta.modo === 'exacta' ? 'exacta' : 'natural';
    const detalles: DetalleCampo[] = [];
    if (!terminos) detalles.push({ campo: 'q', mensaje: 'Escribe qué documento buscas (por ejemplo, «cámara de comercio»).' });
    if (consulta.modo !== undefined && consulta.modo !== '' && consulta.modo !== 'natural' && consulta.modo !== 'exacta') {
      detalles.push({ campo: 'modo', mensaje: 'natural o exacta.' });
    }
    const desde = consulta.desde === undefined || consulta.desde === '' ? null : consulta.desde;
    const hasta = consulta.hasta === undefined || consulta.hasta === '' ? null : consulta.hasta;
    if (desde !== null && !esFecha(desde)) detalles.push({ campo: 'desde', mensaje: 'Fecha AAAA-MM-DD.' });
    if (hasta !== null && !esFecha(hasta)) detalles.push({ campo: 'hasta', mensaje: 'Fecha AAAA-MM-DD.' });
    const personaId = typeof consulta.personaId === 'string' && consulta.personaId ? consulta.personaId : null;
    if (personaId !== null && !ES_UUID.test(personaId)) detalles.push({ campo: 'personaId', mensaje: 'Identificador inválido.' });
    if (detalles.length > 0) throw new ErrorValidacion('Revisa la búsqueda.', detalles);

    const visibles = await categoriasVisibles(this.db, contexto, cuentaId);
    const categoria = typeof consulta.categoria === 'string' && consulta.categoria ? consulta.categoria : null;
    if (categoria !== null && !visibles.has(categoria)) {
      const sensible = (await this.db.query<{ sensible: boolean }>(`SELECT sensible FROM documental_categorias WHERE codigo = $1`, [categoria])).rows[0]?.sensible ?? false;
      await registrarAcceso(this.db, contexto, cuentaId, { accion: 'denegado', categoria, sensible, consulta: texto, origen });
      throw new ErrorProhibido('Tu rol no tiene acceso a esa categoría de documentos.');
    }

    const parametros: unknown[] = [cuentaId, categoria !== null ? [categoria] : [...visibles], terminos];
    let filtros = '';
    if (personaId !== null) {
      parametros.push(personaId);
      filtros += ` AND EXISTS (SELECT 1 FROM documental_documento_personas dp WHERE dp.documento_id = d.id AND dp.persona_id = $${parametros.length})`;
    }
    if (desde !== null) {
      parametros.push(desde);
      filtros += ` AND coalesce(d.fecha_expedicion, (d.creado_en AT TIME ZONE '${ZONA_HORARIA}')::date) >= $${parametros.length}::date`;
    }
    if (hasta !== null) {
      parametros.push(hasta);
      filtros += ` AND coalesce(d.fecha_expedicion, (d.creado_en AT TIME ZONE '${ZONA_HORARIA}')::date) <= $${parametros.length}::date`;
    }
    parametros.push(RESULTADOS_BUSQUEDA);
    const limite = `$${parametros.length}`;

    // `plainto_tsquery` deja solo lexemas entre comillas unidos por « & »; cambiar
    // « & » por « | » da el O lógico sin dejar que la consulta escriba operadores.
    const sql =
      modo === 'natural'
        ? `WITH q AS (
             SELECT CASE WHEN numnode(plainto_tsquery('spanish', $3)) = 0 THEN NULL
                         ELSE replace(plainto_tsquery('spanish', $3)::text, ' & ', ' | ')::tsquery END AS consulta,
                    CASE WHEN numnode(plainto_tsquery('spanish', $3)) = 0 THEN NULL ELSE plainto_tsquery('spanish', $3) END AS todas,
                    CASE WHEN numnode(phraseto_tsquery('spanish', $3)) = 0 THEN NULL ELSE phraseto_tsquery('spanish', $3) END AS frase
           ),
           candidatos AS (
             SELECT d.id,
                    (CASE WHEN q.todas IS NOT NULL AND d.busqueda @@ q.todas THEN 1 ELSE 0 END)
                    + (CASE WHEN q.frase IS NOT NULL AND d.busqueda @@ q.frase THEN 0.5 ELSE 0 END)
                    + coalesce(ts_rank_cd(d.busqueda, q.consulta, 32), 0)
                    + word_similarity($3, documental_normalizar(d.titulo)) AS puntaje
               FROM documental_documentos d, q
              WHERE d.cuenta_id = $1 AND d.busqueda IS NOT NULL AND d.categoria = ANY($2::text[])
                AND ((q.consulta IS NOT NULL AND d.busqueda @@ q.consulta)
                     OR word_similarity($3, documental_normalizar(d.titulo)) >= ${PARECIDO_MINIMO_TITULO})
                ${filtros}
           )
           SELECT doc.*, c.puntaje FROM candidatos c
             JOIN (${SQL_DOCUMENTO}) doc ON doc.id = c.id
            ORDER BY c.puntaje DESC, doc.creado_en DESC, doc.id
            LIMIT ${limite}`
        : `SELECT doc.*, 1::float AS puntaje FROM (${SQL_DOCUMENTO}) doc
             JOIN documental_documentos d ON d.id = doc.id
            WHERE d.cuenta_id = $1 AND d.busqueda IS NOT NULL AND d.categoria = ANY($2::text[])
              AND documental_normalizar(d.titulo) LIKE '%' || replace(replace(replace($3, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%'
              ${filtros}
            ORDER BY d.creado_en DESC, d.id
            LIMIT ${limite}`;
    const filas = await this.db.query<FilaDocumento & { puntaje: number }>(sql, parametros);
    const vistas = await vistasDocumentos(this.db, filas.rows, hoy);
    const items: ResultadoBusquedaItem[] = vistas.map((vista, i) => ({ ...vista, puntaje: Math.round(Number(filas.rows[i]!.puntaje) * 1000) / 1000 }));

    let sugerencias: string[] = [];
    if (items.length === 0) {
      const parecidas = await this.db.query<{ nombre: string }>(
        `SELECT nombre FROM documental_categorias
          WHERE codigo = ANY($1::text[]) AND NOT negocio
            AND similarity($2, documental_normalizar(nombre || ' ' || sinonimos)) > 0.05
          ORDER BY similarity($2, documental_normalizar(nombre || ' ' || sinonimos)) DESC, orden LIMIT 3`,
        [[...visibles], terminos],
      );
      sugerencias = parecidas.rows.map(f => f.nombre);
    }

    // Trazabilidad de consultas sensibles.
    const sensibles = items.filter(item => item.sensible).length;
    if (sensibles > 0) {
      await registrarAcceso(this.db, contexto, cuentaId, {
        accion: 'buscar',
        categoria,
        sensible: true,
        consulta: texto,
        resultados: items.length,
        origen,
      });
    }
    return { consulta: texto, terminos, modo, items, sugerencias, hoy };
  }
}
