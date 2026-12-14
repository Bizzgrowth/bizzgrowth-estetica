import { ZONA_HORARIA, diaEnZona } from '../../nucleo/zona';
import type { CifrasListaGuardada, DefinicionSegmento, FiltrosSegmento, NivelLead } from '../../comun/contratos';
import { MAXIMO_LEADS_MANUAL, MODOS_SEGMENTO } from '../../comun/contratos';
import type { BaseDatos } from '../../nucleo/base-datos';
import { ErrorNoEncontrado, ErrorReglaNegocio, ErrorValidacion } from '../../nucleo/errores-http';
import type { PersonaCampana } from './campanas-exclusiones';

/**
 * Segmentos de las campañas (opción por defecto).
 *
 * «Necesito más opciones de segmentación» [ENT l.741]; «que yo pueda
 * seleccionar por filtros y mandar una difusión» [ENT l.751]; «selecciono tres
 * leads y mando difusión» [ENT l.761]. Tres modos, uno por segmento:
 *
 * - **filtros**: leads por temperatura, etiquetas de su conversación,
 *   interés (servicio o su categoría), origen, fecha de creación y
 *   fecha de último contacto. Se combinan con «y»; al menos uno.
 * - **pipeline**: las personas de un pipeline de las asesoras, de todas sus
 *   etapas o de las elegidas (leads o clientes, según el pipeline).
 * - **manual**: los leads elegidos uno a uno.
 * **lista**: las personas de un archivo que sube el negocio
 *   (`campanas-lista.ts`); los números que no estaban se crean como leads al
 *   guardar. Se guarda por personas (`segmentos_campana_personas`, 107).
 *
 * Las exclusiones (`campanas-exclusiones.ts`) van SIEMPRE encima, también
 * sobre la selección manual. Las personas de demostración nunca entran.
 */

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ES_DIA = /^\d{4}-\d{2}-\d{2}$/;
const NIVELES: readonly NivelLead[] = ['frio', 'tibio', 'caliente'];

/**
 * Orígenes de un lead: la lista cerrada de `leads_utm_origen_check`
 * (`whatsapp_qr` son las líneas por QR).
 */
export const ORIGENES_LEAD = [
  'organico',
  'meta_ads',
  'instagram_bio',
  'referido',
  'whatsapp',
  'instagram',
  'facebook',
  'web',
  'llamada',
  'otro',
  'whatsapp_qr',
] as const;

function diaEnBogota(ms: number): string {
  return diaEnZona(ms);
}

function normalizar(texto: string): string {
  return texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

//****  Validación  ****//

type Detalle = { campo: string; mensaje: string };

function listaDeTextos(valor: unknown, campo: string, detalles: Detalle[], validar?: (x: string) => boolean): string[] | undefined {
  if (valor === undefined || valor === null) return undefined;
  if (!Array.isArray(valor) || valor.length > 50 || valor.some(x => typeof x !== 'string' || !x.trim() || x.length > 120)) {
    detalles.push({ campo, mensaje: 'Una lista de hasta 50 textos.' });
    return undefined;
  }
  const limpia = [...new Set((valor as string[]).map(x => x.trim()))];
  if (validar && limpia.some(x => !validar(x))) {
    detalles.push({ campo, mensaje: 'Hay un valor que no es válido.' });
    return undefined;
  }
  return limpia.length > 0 ? limpia : undefined;
}

function dia(valor: unknown, campo: string, detalles: Detalle[]): string | undefined {
  if (valor === undefined || valor === null || valor === '') return undefined;
  if (typeof valor !== 'string' || !ES_DIA.test(valor) || Number.isNaN(Date.parse(`${valor}T00:00:00Z`))) {
    detalles.push({ campo, mensaje: 'Una fecha AAAA-MM-DD.' });
    return undefined;
  }
  return valor;
}

/**
 * Lee y valida una definición. No consulta la base: que el pipeline, las
 * etapas y los leads sean de la cuenta lo comprueba `EvaluadorSegmentos`.
 */
export function leerDefinicion(valor: unknown): DefinicionSegmento {
  const detalles: Detalle[] = [];
  const origen = valor && typeof valor === 'object' && !Array.isArray(valor) ? (valor as Record<string, unknown>) : null;
  if (!origen || !MODOS_SEGMENTO.includes(origen.modo as never)) {
    throw new ErrorValidacion('Elige cómo se arma el segmento.', [{ campo: 'definicion.modo', mensaje: 'Por filtros, por pipeline y etapa, o a mano.' }]);
  }

  // una lista se sube con su archivo (`POST /api/segmentacion-campanas/lista`), no con una definición.
  if (origen.modo === 'lista') {
    throw new ErrorValidacion('Una lista se sube con su archivo.', [{ campo: 'definicion.modo', mensaje: 'Usa «Desde un archivo» y sube el CSV.' }]);
  }

  if (origen.modo === 'filtros') {
    const crudo = origen.filtros && typeof origen.filtros === 'object' && !Array.isArray(origen.filtros) ? (origen.filtros as Record<string, unknown>) : {};
    const filtros: FiltrosSegmento = {
      temperaturas: listaDeTextos(crudo.temperaturas, 'filtros.temperaturas', detalles, x => NIVELES.includes(x as NivelLead)) as NivelLead[] | undefined,
      etiquetas: listaDeTextos(crudo.etiquetas, 'filtros.etiquetas', detalles),
      servicioIds: listaDeTextos(crudo.servicioIds, 'filtros.servicioIds', detalles, x => ES_UUID.test(x)),
      categoriasInteres: listaDeTextos(crudo.categoriasInteres, 'filtros.categoriasInteres', detalles),
      origenes: listaDeTextos(crudo.origenes, 'filtros.origenes', detalles, x => (ORIGENES_LEAD as readonly string[]).includes(x)),
      creadoDesde: dia(crudo.creadoDesde, 'filtros.creadoDesde', detalles),
      creadoHasta: dia(crudo.creadoHasta, 'filtros.creadoHasta', detalles),
      ultimoContactoDesde: dia(crudo.ultimoContactoDesde, 'filtros.ultimoContactoDesde', detalles),
      ultimoContactoHasta: dia(crudo.ultimoContactoHasta, 'filtros.ultimoContactoHasta', detalles),
    };
    if (filtros.creadoDesde && filtros.creadoHasta && filtros.creadoDesde > filtros.creadoHasta) {
      detalles.push({ campo: 'filtros.creadoHasta', mensaje: 'Va después de «desde».' });
    }
    if (filtros.ultimoContactoDesde && filtros.ultimoContactoHasta && filtros.ultimoContactoDesde > filtros.ultimoContactoHasta) {
      detalles.push({ campo: 'filtros.ultimoContactoHasta', mensaje: 'Va después de «desde».' });
    }
    for (const clave of Object.keys(filtros) as (keyof FiltrosSegmento)[]) if (filtros[clave] === undefined) delete filtros[clave];
    // Sin ningún filtro serían todos los leads: «no puedo mandar una campaña a
    // todos los leads masivamente, porque se vuelve primero spam» [ENT l.428].
    if (detalles.length === 0 && Object.keys(filtros).length === 0) {
      detalles.push({ campo: 'filtros', mensaje: 'Elige al menos un filtro: sin filtros serían todos los leads.' });
    }
    if (detalles.length > 0) throw new ErrorValidacion('Revisa los filtros del segmento.', detalles);
    return { modo: 'filtros', filtros };
  }

  if (origen.modo === 'pipeline') {
    const crudo = origen.pipeline && typeof origen.pipeline === 'object' && !Array.isArray(origen.pipeline) ? (origen.pipeline as Record<string, unknown>) : {};
    const pipelineId = typeof crudo.pipelineId === 'string' && ES_UUID.test(crudo.pipelineId) ? crudo.pipelineId.toLowerCase() : null;
    if (!pipelineId) detalles.push({ campo: 'pipeline.pipelineId', mensaje: 'Elige un pipeline.' });
    const etapaIds = listaDeTextos(crudo.etapaIds, 'pipeline.etapaIds', detalles, x => ES_UUID.test(x));
    if (detalles.length > 0 || !pipelineId) throw new ErrorValidacion('Revisa el pipeline del segmento.', detalles);
    return { modo: 'pipeline', pipeline: etapaIds ? { pipelineId, etapaIds: etapaIds.map(x => x.toLowerCase()) } : { pipelineId } };
  }

  const leadIds = origen.leadIds;
  if (
    !Array.isArray(leadIds) ||
    leadIds.length === 0 ||
    leadIds.some(x => typeof x !== 'string' || !ES_UUID.test(x))
  ) {
    throw new ErrorValidacion('Elige los leads del segmento.', [{ campo: 'leadIds', mensaje: 'Al menos un lead.' }]);
  }
  const unicos = [...new Set((leadIds as string[]).map(x => x.toLowerCase()))];
  if (unicos.length > MAXIMO_LEADS_MANUAL) {
    throw new ErrorValidacion('Demasiados leads para una selección manual.', [{ campo: 'leadIds', mensaje: `Hasta ${MAXIMO_LEADS_MANUAL}; para más, usa filtros.` }]);
  }
  return { modo: 'manual', leadIds: unicos };
}

//****  Lectura de Chatwoot (etiquetas y última actividad)  ****//

export interface ConversacionLeida {
  etiquetas: readonly string[];
  /** ms epoch. */
  ultimaActividad: number;
  /** El lead de su `ficha_crm`, si la tiene. */
  leadId: string | null;
  identidadHash: string | null;
}

/** Lo que el segmento necesita de las conversaciones leídas de Chatwoot (`SincronizadorChatwoot`). */
export interface LecturaConversaciones {
  disponible(): boolean;
  conversaciones(): ConversacionLeida[];
}

export const SIN_LECTURA: LecturaConversaciones = { disponible: () => false, conversaciones: () => [] };

/** Token para dar una lectura distinta del sincronizador (las pruebas). En producción no se registra. */
export const LECTURA_CONVERSACIONES_CAMPANAS = Symbol('LecturaConversacionesCampanas');

/** Conector del sincronizador del frente A (solo lectura; no lo cambia). */
export function lecturaDesde(sincronizador: {
  estado(): { disponible: boolean };
  todas(): { etiquetas: string[]; ultimaActividad: number; identidadHash: string | null; ficha: { tipo: string; id: string } | null }[];
} | null | undefined): LecturaConversaciones {
  if (!sincronizador) return SIN_LECTURA;
  return {
    disponible: () => sincronizador.estado().disponible,
    conversaciones: () =>
      sincronizador.todas().map(c => ({
        etiquetas: c.etiquetas,
        ultimaActividad: c.ultimaActividad,
        leadId: c.ficha?.tipo === 'lead' ? c.ficha.id.toLowerCase() : null,
        identidadHash: c.identidadHash,
      })),
  };
}

/** Lo que dice el CRM si se filtra por etiquetas sin Chatwoot leída. */
export const SIN_ETIQUETAS =
  'Las etiquetas viven en las conversaciones de Chatwoot y ahora no están leídas: no se puede filtrar por etiquetas. Quita ese filtro o inténtalo cuando la lectura de Chatwoot esté disponible.';

//****  Evaluación  ****//

/** Lo único que se usa de `BaseDatos`. */
type Consulta = Pick<BaseDatos, 'query'>;

export interface ResultadoSegmento {
  personas: PersonaCampana[];
  avisos: string[];
}

/**
 * A quién apunta un segmento hoy. No guarda nada: se evalúa al ver la
 * muestra, al preparar la campaña y en cada lote de envío.
 */
export class EvaluadorSegmentos {
  constructor(
    private readonly db: Consulta,
    private readonly lectura: LecturaConversaciones = SIN_LECTURA,
  ) {}

  /** `segmentoId`: el del segmento guardado (una lista solo se evalúa guardada: sus personas van en su tabla). */
  async personas(cuentaId: string, definicion: DefinicionSegmento, segmentoId?: string): Promise<ResultadoSegmento> {
    if (definicion.modo === 'manual') return this.manual(cuentaId, definicion.leadIds);
    if (definicion.modo === 'lista') {
      if (!segmentoId) throw new ErrorReglaNegocio('Una lista se evalúa guardada, por su segmento.');
      return this.lista(cuentaId, segmentoId);
    }
    if (definicion.modo === 'pipeline') return this.pipeline(cuentaId, definicion.pipeline.pipelineId, definicion.pipeline.etapaIds);
    return this.filtros(cuentaId, definicion.filtros);
  }

  /** Comprueba que lo que nombra la definición es de la cuenta. Falla con un error que se puede leer. */
  async validar(cuentaId: string, definicion: DefinicionSegmento): Promise<void> {
    if (definicion.modo === 'pipeline') {
      const pipeline = await this.db.query(`SELECT 1 FROM pipelines WHERE id = $1 AND cuenta_id = $2`, [definicion.pipeline.pipelineId, cuentaId]);
      if (pipeline.rows.length === 0) throw new ErrorNoEncontrado('No encontramos ese pipeline.');
      const etapas = definicion.pipeline.etapaIds ?? [];
      if (etapas.length > 0) {
        const propias = await this.db.query(`SELECT 1 FROM pipeline_etapas WHERE pipeline_id = $1 AND id = ANY($2::uuid[])`, [
          definicion.pipeline.pipelineId,
          etapas,
        ]);
        if (propias.rows.length !== etapas.length) {
          throw new ErrorValidacion('Una de las etapas no es de ese pipeline.', [{ campo: 'pipeline.etapaIds', mensaje: 'Elige etapas del pipeline.' }]);
        }
      }
    } else if (definicion.modo === 'manual') {
      const propios = await this.db.query(`SELECT 1 FROM leads WHERE cuenta_id = $1 AND id = ANY($2::uuid[])`, [cuentaId, definicion.leadIds]);
      if (propios.rows.length !== definicion.leadIds.length) {
        throw new ErrorValidacion('Uno de los leads ya no está en la lista. Vuelve a cargarla.', [{ campo: 'leadIds', mensaje: 'Elige leads de la lista.' }]);
      }
    } else if (definicion.modo === 'filtros' && definicion.filtros.etiquetas && !this.lectura.disponible()) {
      throw new ErrorReglaNegocio(SIN_ETIQUETAS);
    }
  }

  /**
   * las personas de un segmento de lista, en el orden del archivo. Una
   * persona borrada sale sola (clave foránea); una de demostración no cuenta.
   */
  async lista(cuentaId: string, segmentoId: string): Promise<ResultadoSegmento> {
    const filas = await this.db.query<{ lead_id: string | null; cliente_id: string | null }>(
      `SELECT x.lead_id, x.cliente_id
       FROM segmentos_campana_personas x
       LEFT JOIN leads l ON l.id = x.lead_id
       LEFT JOIN clientes pa ON pa.id = x.cliente_id
       WHERE x.segmento_id = $1 AND x.cuenta_id = $2 AND NOT coalesce(l.es_demo, pa.es_demo, false)
       ORDER BY x.linea, x.lead_id, x.cliente_id`,
      [segmentoId, cuentaId],
    );
    return {
      personas: filas.rows.map(fila => (fila.lead_id ? { tipo: 'lead', id: fila.lead_id } : { tipo: 'cliente', id: fila.cliente_id! })),
      avisos: [],
    };
  }

  private async manual(cuentaId: string, leadIds: string[]): Promise<ResultadoSegmento> {
    const filas = await this.db.query<{ id: string }>(
      `SELECT id FROM leads WHERE cuenta_id = $1 AND id = ANY($2::uuid[]) AND NOT es_demo ORDER BY creado_en DESC, id`,
      [cuentaId, leadIds],
    );
    const avisos: string[] = [];
    if (filas.rows.length < leadIds.length) {
      avisos.push(`${leadIds.length - filas.rows.length} de los leads elegidos ya no están en el CRM (o son de demostración) y no cuentan.`);
    }
    return { personas: filas.rows.map(fila => ({ tipo: 'lead', id: fila.id })), avisos };
  }

  private async pipeline(cuentaId: string, pipelineId: string, etapaIds: string[] | undefined): Promise<ResultadoSegmento> {
    const filas = await this.db.query<{ lead_id: string | null; cliente_id: string | null }>(
      `SELECT pos.lead_id, pos.cliente_id
       FROM pipeline_posiciones pos
       JOIN pipelines p ON p.id = pos.pipeline_id
       LEFT JOIN leads l ON l.id = pos.lead_id
       LEFT JOIN clientes pa ON pa.id = pos.cliente_id
       WHERE p.cuenta_id = $1 AND pos.pipeline_id = $2
         AND ($3::uuid[] IS NULL OR pos.etapa_id = ANY($3::uuid[]))
         AND NOT coalesce(l.es_demo, pa.es_demo, false)
       ORDER BY pos.movido_en DESC, pos.id`,
      [cuentaId, pipelineId, etapaIds && etapaIds.length > 0 ? etapaIds : null],
    );
    return {
      personas: filas.rows.map(fila => (fila.lead_id ? { tipo: 'lead', id: fila.lead_id } : { tipo: 'cliente', id: fila.cliente_id! })),
      avisos: [],
    };
  }

  private async filtros(cuentaId: string, filtros: FiltrosSegmento): Promise<ResultadoSegmento> {
    const avisos: string[] = [];
    if (filtros.etiquetas && !this.lectura.disponible()) throw new ErrorReglaNegocio(SIN_ETIQUETAS);

    const filas = await this.db.query<{ id: string; telefono_hash: string; creado_en: Date | string; ultima_gestion: Date | string | null }>(
      `SELECT l.id, l.telefono_hash, l.creado_en,
              (SELECT max(i.creado_en) FROM interacciones i WHERE i.lead_id = l.id) AS ultima_gestion
       FROM leads l
       LEFT JOIN lead_scores s ON s.lead_id = l.id
       LEFT JOIN servicios pr ON pr.id = l.servicio_interes_id
       WHERE l.cuenta_id = $1 AND NOT l.es_demo
         AND ($2::text[] IS NULL OR s.nivel = ANY($2::text[]))
         AND ($3::uuid[] IS NULL OR l.servicio_interes_id = ANY($3::uuid[]))
         AND ($4::text[] IS NULL OR lower(pr.categoria) = ANY($4::text[]))
         AND ($5::text[] IS NULL OR l.utm_origen = ANY($5::text[]))
         AND ($6::date IS NULL OR l.creado_en >= ($6::date::timestamp AT TIME ZONE '${ZONA_HORARIA}'))
         AND ($7::date IS NULL OR l.creado_en < (($7::date + 1)::timestamp AT TIME ZONE '${ZONA_HORARIA}'))
       ORDER BY l.creado_en DESC, l.id`,
      [
        cuentaId,
        filtros.temperaturas ?? null,
        filtros.servicioIds ?? null,
        filtros.categoriasInteres?.map(c => c.toLowerCase()) ?? null,
        filtros.origenes ?? null,
        filtros.creadoDesde ?? null,
        filtros.creadoHasta ?? null,
      ],
    );

    const usaLectura = Boolean(filtros.etiquetas) || Boolean(filtros.ultimoContactoDesde || filtros.ultimoContactoHasta);
    const porLead = new Map<string, ConversacionLeida[]>();
    const porHash = new Map<string, ConversacionLeida[]>();
    if (usaLectura && this.lectura.disponible()) {
      for (const c of this.lectura.conversaciones()) {
        if (c.leadId) porLead.set(c.leadId, [...(porLead.get(c.leadId) ?? []), c]);
        if (c.identidadHash) porHash.set(c.identidadHash, [...(porHash.get(c.identidadHash) ?? []), c]);
      }
    } else if (filtros.ultimoContactoDesde || filtros.ultimoContactoHasta) {
      avisos.push('Chatwoot no está leída: el último contacto sale solo de las gestiones registradas en el CRM y de la fecha de creación.');
    }
    const conversacionesDe = (id: string, hash: string) => {
      const vistas = new Set<ConversacionLeida>([...(porLead.get(id.toLowerCase()) ?? []), ...(porHash.get(hash) ?? [])]);
      return [...vistas];
    };

    const etiquetas = filtros.etiquetas ? new Set(filtros.etiquetas.map(normalizar)) : null;
    const personas: PersonaCampana[] = [];
    for (const fila of filas.rows) {
      const conversaciones = usaLectura ? conversacionesDe(fila.id, fila.telefono_hash) : [];
      if (etiquetas && !conversaciones.some(c => c.etiquetas.some(e => etiquetas.has(normalizar(e))))) continue;
      if (filtros.ultimoContactoDesde || filtros.ultimoContactoHasta) {
        const momentos = [
          new Date(fila.creado_en).getTime(),
          fila.ultima_gestion ? new Date(fila.ultima_gestion).getTime() : 0,
          ...conversaciones.map(c => c.ultimaActividad),
        ];
        const ultimo = diaEnBogota(Math.max(...momentos));
        if (filtros.ultimoContactoDesde && ultimo < filtros.ultimoContactoDesde) continue;
        if (filtros.ultimoContactoHasta && ultimo > filtros.ultimoContactoHasta) continue;
      }
      personas.push({ tipo: 'lead', id: fila.id });
    }
    return { personas, avisos };
  }
}

/** Lee la definición guardada de un segmento (los leads de la selección manual van en su tabla). */
export async function definicionGuardada(db: Consulta, cuentaId: string, segmentoId: string): Promise<DefinicionSegmento> {
  const fila = (
    await db.query<{ modo: string; definicion: unknown }>(`SELECT modo, definicion FROM segmentos_campana WHERE id = $1 AND cuenta_id = $2`, [
      segmentoId,
      cuentaId,
    ])
  ).rows[0];
  if (!fila) throw new ErrorNoEncontrado('No encontramos ese segmento.');
  if (fila.modo === 'lista') {
    const definicion = (typeof fila.definicion === 'string' ? JSON.parse(fila.definicion) : fila.definicion) as { lista?: CifrasListaGuardada };
    return { modo: 'lista', lista: definicion.lista ?? { filas: 0, validas: 0, invalidas: 0, duplicadas: 0, existentes: 0, nuevos: 0, creados: 0 } };
  }
  if (fila.modo === 'manual') {
    const leads = await db.query<{ lead_id: string }>(`SELECT lead_id FROM segmentos_campana_leads WHERE segmento_id = $1 ORDER BY lead_id`, [segmentoId]);
    return { modo: 'manual', leadIds: leads.rows.map(l => l.lead_id) };
  }
  const definicion = typeof fila.definicion === 'string' ? JSON.parse(fila.definicion) : fila.definicion;
  return leerDefinicion({ ...(definicion as object), modo: fila.modo });
}
