import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  IA_POR_DEFECTO,
  type DatosRespuestasRapidas,
  type EstadoRespuestaRapida,
  type EstadoSincronizacionRespuestas,
  type ResumenSincronizacionRespuestas,
  type RespuestaRapidaVista,
} from '../../comun/contratos';
import { comparable } from '../catalogo-agente/busqueda';
import { leerDocumento, type Consultable } from '../modulo-ia/repositorio-ia';
import type { FilaPlan } from './plan-respuestas-rapidas';

/** La lista con la que nacen las respuestas: unas pocas respuestas genéricas (`sql/respuestas_rapidas_iniciales.json`). */
export const ARCHIVO_RESPUESTAS_INICIALES = join('sql', 'respuestas_rapidas_iniciales.json');

interface RespuestaInicial {
  estado: 'aprobado' | 'por_confirmar';
  short_code: string;
  grupo: string;
  titulo?: string;
  texto: string | null;
  enlace?: string;
}

/**
 * La lista inicial con los marcadores del CRM: `[[costo_asesoria]]` → `{precio_asesoria}`, `[[texto_al_enviar]]` y
 * `[[url]]` → `{texto_enlace:…}` y `{enlace:…}` del enlace de la respuesta, `{{contact.first_name}}` → `{nombre_cliente}`.
 * Solo las aprobadas: las por confirmar no tienen texto. Pura sobre el JSON.
 */
export function respuestasIniciales(json: string): { codigo: string; grupo: string; titulo: string; texto: string }[] {
  const { respuestas } = JSON.parse(json) as { respuestas: RespuestaInicial[] };
  return respuestas
    .filter(r => r.estado === 'aprobado' && typeof r.texto === 'string')
    .map(r => ({
      codigo: r.short_code,
      grupo: r.grupo,
      titulo: r.titulo ?? r.short_code,
      texto: r
        .texto!.split('[[costo_asesoria]]').join('{precio_asesoria}')
        .split('[[texto_al_enviar]]').join(`{texto_enlace:${r.enlace ?? ''}}`)
        .split('[[url]]').join(`{enlace:${r.enlace ?? ''}}`)
        .split('{{contact.first_name}}').join('{nombre_cliente}'),
    }));
}

/** La fila de la cuenta en `respuestas_rapidas_sincronizacion` (la crea apagada si no existe). */
export async function asegurarEstado(db: Consultable, cuentaId: string): Promise<void> {
  await db.query(`INSERT INTO respuestas_rapidas_sincronizacion (cuenta_id) VALUES ($1) ON CONFLICT (cuenta_id) DO NOTHING`, [cuentaId]);
}

/**
 * Carga la lista inicial una sola vez por cuenta (`sembrada_en`). Cada respuesta de un servicio se une al del
 * catálogo con el mismo nombre, si lo hay. Un código que ya exista no se toca. Devuelve cuántas cargó.
 */
export async function sembrarSiFalta(db: Consultable, cuentaId: string, raiz = process.cwd()): Promise<number> {
  await asegurarEstado(db, cuentaId);
  const tomada = await db.query(`UPDATE respuestas_rapidas_sincronizacion SET sembrada_en = now() WHERE cuenta_id = $1 AND sembrada_en IS NULL`, [cuentaId]);
  if ((tomada.rowCount ?? 0) === 0) return 0;
  const iniciales = respuestasIniciales(readFileSync(join(raiz, ARCHIVO_RESPUESTAS_INICIALES), 'utf8'));
  const servicios = (await db.query<{ id: string; nombre: string }>(`SELECT id, nombre FROM servicios WHERE cuenta_id = $1 AND NOT es_demo`, [cuentaId])).rows;
  const porNombre = new Map(servicios.map(p => [comparable(p.nombre), p.id]));
  let cargadas = 0;
  for (const [orden, r] of iniciales.entries()) {
    const servicioId = r.grupo === 'Secuencia del chat' ? null : (porNombre.get(comparable(r.titulo)) ?? null);
    const hecho = await db.query(
      `INSERT INTO respuestas_rapidas (id, cuenta_id, codigo, titulo, grupo, texto, servicio_id, orden, origen)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'inicial')
       ON CONFLICT (cuenta_id, codigo) WHERE eliminada_en IS NULL DO NOTHING`,
      [randomUUID(), cuentaId, r.codigo, r.titulo, r.grupo, r.texto, servicioId, (orden + 1) * 10],
    );
    cargadas += hecho.rowCount ?? 0;
  }
  return cargadas;
}

/** Los datos del CRM con los que se rellenan los marcadores. */
export async function leerDatosRespuestas(db: Consultable, cuentaId: string): Promise<DatosRespuestasRapidas> {
  const ajustes = await db.query<{ costo_asesoria_cop: number | string }>(`SELECT costo_asesoria_cop FROM ajustes_cuenta WHERE cuenta_id = $1`, [cuentaId]);
  const precio = Number(ajustes.rows[0]?.costo_asesoria_cop ?? 0);
  const publicada = await leerDocumento(db, cuentaId, 'publicada');
  // El mismo enlace que manda el agente: el publicado en «Datos personales» o, sin él, el de siempre.
  const politica = (publicada.contenido.datosPersonales?.enlacePolitica ?? '').trim() || IA_POR_DEFECTO.datosPersonales.enlacePolitica;
  const enlaces = await db.query<{ clave: string; titulo: string; url: string; texto_al_enviar: string | null; activo: boolean; por_confirmar: boolean }>(
    `SELECT clave, titulo, url, texto_al_enviar, activo, por_confirmar FROM material_agente
      WHERE cuenta_id = $1 AND tipo = 'enlace' AND url IS NOT NULL ORDER BY titulo`,
    [cuentaId],
  );
  const servicios = await db.query<{ id: string; nombre: string; activo: boolean }>(
    `SELECT id, nombre, activo FROM servicios WHERE cuenta_id = $1 AND NOT es_demo ORDER BY nombre`,
    [cuentaId],
  );
  return {
    precioAsesoriaCop: precio > 0 ? precio : null,
    politicaDatos: politica || null,
    enlaces: enlaces.rows.map(e => ({ clave: e.clave, titulo: e.titulo, url: e.url, texto: e.texto_al_enviar, encendido: e.activo && !e.por_confirmar })),
    servicios: servicios.rows.map(p => ({ id: p.id, nombre: p.nombre, activo: p.activo })),
  };
}

interface FilaRespuesta {
  id: string;
  codigo: string;
  titulo: string;
  grupo: string;
  texto: string;
  activa: boolean;
  servicio_id: string | null;
  orden: number;
  eliminada_en: Date | string | null;
  chatwoot_id: number | null;
  codigo_publicado: string | null;
  texto_publicado: string | null;
  publicada_en: Date | string | null;
  estado_chatwoot: EstadoRespuestaRapida;
  motivo: string | null;
  reemplazar_ajena: boolean;
  version: number;
  actualizado_en: Date | string;
  actualizado_por: string | null;
}

const iso = (v: Date | string | null): string | null => (v === null ? null : (v instanceof Date ? v : new Date(v)).toISOString());

/** Las respuestas de la cuenta; con `conEliminadas`, también las borradas que faltan por quitar de Chatwoot. */
export async function leerRespuestas(db: Consultable, cuentaId: string, conEliminadas = false): Promise<FilaRespuesta[]> {
  const r = await db.query<FilaRespuesta>(
    `SELECT r.id, r.codigo, r.titulo, r.grupo, r.texto, r.activa, r.servicio_id, r.orden, r.eliminada_en, r.chatwoot_id,
            r.codigo_publicado, r.texto_publicado, r.publicada_en, r.estado_chatwoot, r.motivo, r.reemplazar_ajena, r.version,
            r.actualizado_en, u.nombre_completo AS actualizado_por
       FROM respuestas_rapidas r LEFT JOIN usuarios u ON u.id = r.actualizado_por
      WHERE r.cuenta_id = $1 ${conEliminadas ? '' : 'AND r.eliminada_en IS NULL'}
      ORDER BY r.orden, r.codigo`,
    [cuentaId],
  );
  return r.rows;
}

export function comoVista(f: FilaRespuesta): RespuestaRapidaVista {
  return {
    id: f.id,
    codigo: f.codigo,
    titulo: f.titulo,
    grupo: f.grupo,
    texto: f.texto,
    activa: f.activa,
    servicioId: f.servicio_id,
    orden: Number(f.orden),
    estado: f.estado_chatwoot,
    motivo: f.motivo,
    publicadaEn: iso(f.publicada_en),
    version: Number(f.version),
    actualizadoEn: iso(f.actualizado_en)!,
    actualizadoPor: f.actualizado_por,
  };
}

export function comoFilaPlan(f: FilaRespuesta): FilaPlan {
  return {
    id: f.id,
    codigo: f.codigo,
    texto: f.texto,
    activa: f.activa,
    servicioId: f.servicio_id,
    eliminada: f.eliminada_en !== null,
    chatwootId: f.chatwoot_id === null ? null : Number(f.chatwoot_id),
    codigoPublicado: f.codigo_publicado,
    textoPublicado: f.texto_publicado,
    reemplazarAjena: f.reemplazar_ajena,
  };
}

/** El estado de la sincronización de la cuenta, para el panel. */
export async function leerEstado(db: Consultable, cuentaId: string, conectado: boolean): Promise<EstadoSincronizacionRespuestas> {
  const r = await db.query<{
    activa: boolean;
    estado: 'nunca' | 'ok' | 'error';
    ultima_en: Date | string | null;
    ultimo_intento_en: Date | string | null;
    ultimo_error: string | null;
    en_curso: boolean;
    por_sincronizar: boolean;
    resumen: ResumenSincronizacionRespuestas | null;
  }>(
    `SELECT activa, estado, ultima_en, ultimo_intento_en, ultimo_error, resumen,
            coalesce(en_curso_hasta > now(), false) AS en_curso,
            coalesce(solicitada_en > coalesce(ultimo_intento_en, '-infinity'::timestamptz), false) AS por_sincronizar
       FROM respuestas_rapidas_sincronizacion WHERE cuenta_id = $1`,
    [cuentaId],
  );
  const f = r.rows[0];
  return {
    activa: f?.activa ?? false,
    conectado,
    estado: f?.estado ?? 'nunca',
    ultimaEn: iso(f?.ultima_en ?? null),
    ultimoIntentoEn: iso(f?.ultimo_intento_en ?? null),
    error: f?.ultimo_error ?? null,
    enCurso: f?.en_curso ?? false,
    porSincronizar: f?.por_sincronizar ?? false,
    resumen: f?.resumen ?? null,
  };
}
