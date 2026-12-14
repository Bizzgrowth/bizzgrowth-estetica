import { cumplenCondiciones, type CombinarCondiciones, type CondicionExtraValidada, type NivelLead } from '../../comun/contratos';
import type { BaseDatos } from '../../nucleo/base-datos';
import type { ConversacionDerivada } from '../crm/conversaciones-derivadas';

/**
 * A quién le toca una regla de fecha u hora («cada lunes a las 8, a quien está en Seguimiento…»): las personas del
 * pipeline que cumplen sus condiciones. Lo usan el motor (en cada corrida) y la vista previa del editor («hoy serían N
 * personas»), así que las dos cuentan igual.
 *
 * Personas: las que tienen posición en un pipeline activo de la cuenta; leads sin convertir y clientes, sin los de
 * demostración ni los anonimizados. Las etiquetas son las de su conversación más reciente en Chatwoot (la misma regla
 * que `conversacionMasReciente`): solo se leen si alguna condición las mira.
 */

export interface PersonaPoblacion {
  tipo: 'lead' | 'cliente';
  id: string;
  etapaId: string;
  /** ms epoch: desde cuándo está en su etapa. */
  movidoEn: number;
  nivel: NivelLead | null;
  telefonoHash: string | null;
}

type Consultable = Pick<BaseDatos, 'query'>;

/** ¿Alguna condición mira las etiquetas de la conversación? */
export function miraEtiquetas(condiciones: readonly CondicionExtraValidada[]): boolean {
  return condiciones.some(c => c.tipo === 'tiene_etiqueta' || c.tipo === 'no_tiene_etiqueta');
}

/**
 * Busca rápido la conversación más reciente de cada persona: por su ficha o por su teléfono (`identidadHash`). Pura.
 */
export function indiceConversaciones(conversaciones: readonly ConversacionDerivada[]): (p: Pick<PersonaPoblacion, 'tipo' | 'id' | 'telefonoHash'>) => ConversacionDerivada | null {
  const porFicha = new Map<string, ConversacionDerivada>();
  const porTelefono = new Map<string, ConversacionDerivada>();
  const masReciente = (mapa: Map<string, ConversacionDerivada>, clave: string, c: ConversacionDerivada) => {
    const ya = mapa.get(clave);
    if (!ya || c.ultimaActividad > ya.ultimaActividad) mapa.set(clave, c);
  };
  for (const c of conversaciones) {
    if (c.ficha) masReciente(porFicha, `${c.ficha.tipo}:${c.ficha.id.toLowerCase()}`, c);
    if (c.identidadHash) masReciente(porTelefono, c.identidadHash, c);
  }
  return p => {
    const a = porFicha.get(`${p.tipo}:${p.id.toLowerCase()}`) ?? null;
    const b = p.telefonoHash ? (porTelefono.get(p.telefonoHash) ?? null) : null;
    if (!a) return b;
    if (!b) return a;
    return b.ultimaActividad > a.ultimaActividad ? b : a;
  };
}

/** Quien cumple las condiciones (pura). `etiquetasDe`: las de su conversación (sin conversación, ninguna). */
export function filtrarPoblacion(
  personas: readonly PersonaPoblacion[],
  condiciones: readonly CondicionExtraValidada[],
  combinar: CombinarCondiciones,
  etiquetasDe: (p: PersonaPoblacion) => readonly string[],
): PersonaPoblacion[] {
  return personas.filter(p => cumplenCondiciones(condiciones, combinar, { etapaId: p.etapaId, etiquetas: etiquetasDe(p), temperatura: p.tipo === 'lead' ? p.nivel : null }));
}

/** Las personas del pipeline de la cuenta. Si todas las condiciones van con «y» y una pide etapa, solo las de esa etapa. */
export async function personasDelPipeline(db: Consultable, cuentaId: string, condiciones: readonly CondicionExtraValidada[], combinar: CombinarCondiciones): Promise<PersonaPoblacion[]> {
  const etapas = combinar === 'y' ? [...new Set(condiciones.filter(c => c.tipo === 'etapa' && c.etapaId).map(c => c.etapaId!.toLowerCase()))] : [];
  if (etapas.length > 1) return [];
  const r = await db.query<{
    tipo_persona: 'lead' | 'cliente';
    lead_id: string | null;
    cliente_id: string | null;
    etapa_id: string;
    movido_en: Date | string;
    nivel: NivelLead | null;
    telefono_hash: string | null;
  }>(
    `SELECT p.tipo_persona, p.lead_id, p.cliente_id, p.etapa_id, p.movido_en, s.nivel, coalesce(l.telefono_hash, pa.telefono_hash) AS telefono_hash
     FROM pipeline_posiciones p
     JOIN pipelines pl ON pl.id = p.pipeline_id AND pl.activo
     LEFT JOIN leads l ON l.id = p.lead_id
     LEFT JOIN clientes pa ON pa.id = p.cliente_id
     LEFT JOIN lead_scores s ON s.lead_id = p.lead_id
     WHERE p.cuenta_id = $1
       AND (p.lead_id IS NULL OR (l.cliente_id IS NULL AND NOT l.es_demo))
       AND (p.cliente_id IS NULL OR (NOT pa.es_demo AND pa.anonimizada_en IS NULL))
       ${etapas.length === 1 ? 'AND p.etapa_id = $2' : ''}
     ORDER BY p.movido_en, p.id`,
    etapas.length === 1 ? [cuentaId, etapas[0]] : [cuentaId],
  );
  return r.rows.map(f => ({
    tipo: f.tipo_persona,
    id: String(f.lead_id ?? f.cliente_id).toLowerCase(),
    etapaId: String(f.etapa_id).toLowerCase(),
    movidoEn: new Date(f.movido_en).getTime(),
    nivel: f.nivel ?? null,
    telefonoHash: f.telefono_hash ?? null,
  }));
}

/**
 * Quien cumple hoy las condiciones de la regla. `conversaciones`: las que lee el CRM de Chatwoot, o `null` si no las
 * lee; si las condiciones miran etiquetas y no hay lectura, `sinChatwoot` y nadie (no se adivina).
 */
export async function poblacionDeRegla(
  db: Consultable,
  conversaciones: readonly ConversacionDerivada[] | null,
  cuentaId: string,
  condiciones: readonly CondicionExtraValidada[],
  combinar: CombinarCondiciones,
): Promise<{ personas: PersonaPoblacion[]; sinChatwoot: boolean }> {
  const etiquetas = miraEtiquetas(condiciones);
  if (etiquetas && conversaciones === null) return { personas: [], sinChatwoot: true };
  const todas = await personasDelPipeline(db, cuentaId, condiciones, combinar);
  const conversacionDe = etiquetas ? indiceConversaciones(conversaciones ?? []) : null;
  return { personas: filtrarPoblacion(todas, condiciones, combinar, p => conversacionDe?.(p)?.etiquetas ?? []), sinChatwoot: false };
}
