/*
 * ───: el resumen del caso, en la ficha del CRM, al cerrar cada tramo ─────────────────────────────────────
 *
 * (reunión, E1-102, E1-103 y E1-132): un resumen breve y vigente del contexto de la
 * cliente (qué busca, qué se le respondió y en qué quedó), guardado en la ficha y visible en el panel de Chatwoot. Antes
 * solo existía el de la nota de traspaso (`notaDeEscalado`), que se escribe al pasar a una persona.
 *
 * Lo redacta el modelo en el mismo JSON de su respuesta (`resumenCaso`, sin otra llamada): él entiende la conversación. El
 * código solo lo limpia (sin marcadores de la seudonimización ni algo que parezca un documento, un teléfono o un correo),
 * no lo escribe si no cambió y lo guarda en la ficha de quien escribe (`PATCH /api/interno/agente/ficha`, campo
 * `resumenCaso`, fuente «agente», cifrado en el CRM). Con una menor sin registro, en «Probar» o sin la ficha: nada.
 * Lo que va en él lo fija `FORMATO_RESUMEN_CASO`: lo mínimo para atender, sin detalles de salud.
 */
import { createHash } from 'crypto';
import { LIMITES_IA, PARECE_DATO_PERSONAL } from '../comun/contratos';
import type { FuenteFichaCrm, PersonaDeFicha } from './ficha';

/** Lo que se le pide al modelo, junto al formato de su respuesta (mensaje de sistema fijo). */
export const FORMATO_RESUMEN_CASO =
  'Y "resumenCaso": el caso vigente para el equipo, con toda la conversación, en 1 a 3 frases: qué busca, qué se le respondió y en qué quedó. ' +
  'Sin nombres, documentos, teléfonos ni marcadores; de su salud, solo el motivo en general (si es delicado: «tema de salud delicado», sin detalles).';

/** Un marcador de la seudonimización ([NOMBRE_1], [DOC_1], [EDAD_1]…). */
const MARCADOR = /\[[A-ZÁÉÍÓÚÑ]+(?:_[A-ZÁÉÍÓÚÑ]+)*(?:_\d+)?\]/gu;
/** Menos que esto no es un resumen. */
const LARGO_MINIMO = 10;

/**
 * El resumen listo para la ficha, o `null` si no sirve: sin marcadores, con espacios normales, hasta el tope del CRM, y
 * nunca si parece traer un documento, un teléfono o un correo. Pura.
 */
export function resumenCasoLimpio(crudo: unknown): string | null {
  if (typeof crudo !== 'string') return null;
  let t = crudo.replace(MARCADOR, '').replace(/\s+([,.;:])/g, '$1').replace(/\s+/g, ' ').trim();
  if (t.length < LARGO_MINIMO || PARECE_DATO_PERSONAL.test(t)) return null;
  const max = LIMITES_IA.resumenCaso.max;
  if (t.length > max) t = `${t.slice(0, max - 1).trimEnd()}…`;
  return t;
}

/** La huella del resumen (para no escribir el mismo cada turno; no es un dato personal). Pura. */
export function huellaResumenCaso(resumen: string): string {
  return createHash('sha256').update(resumen).digest('hex').slice(0, 16);
}

/**
 * Lo escribe en la ficha de quien escribe si cambió. Devuelve la huella guardada (o la anterior si no hizo falta o si el
 * CRM no lo aceptó). Nunca lanza: el turno ya está decidido.
 */
export async function guardarResumenCaso(p: {
  crudo: unknown;
  huellaAnterior: string | null | undefined;
  persona: PersonaDeFicha | null;
  ficha: FuenteFichaCrm | null | undefined;
  conversacionId: string;
  mensajeId: string | null;
  omitir: boolean;
}): Promise<{ huella: string | null; escrito: boolean }> {
  const anterior = p.huellaAnterior ?? null;
  const resumen = p.omitir ? null : resumenCasoLimpio(p.crudo);
  if (!resumen || !p.persona || !p.ficha?.actualizarFichaIa) return { huella: anterior, escrito: false };
  const huella = huellaResumenCaso(resumen);
  if (huella === anterior) return { huella, escrito: false };
  try {
    const r = (await p.ficha.actualizarFichaIa({
      persona: p.persona,
      campos: [{ campo: 'resumenCaso', valor: resumen, fuente: 'agente', chatwootConversacionId: p.conversacionId, chatwootMensajeId: p.mensajeId, turnoId: null }],
    })) as { rechazados?: { campo: string }[] } | null;
    if (r?.rechazados?.some((x) => x.campo === 'resumenCaso')) return { huella: anterior, escrito: false };
    return { huella, escrito: true };
  } catch {
    return { huella: anterior, escrito: false };
  }
}
