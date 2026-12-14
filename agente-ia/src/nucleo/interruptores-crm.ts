/**
 * Lo que decide el negocio en el CRM («Inteligencia artificial», migración 195) para lo que aplica el agente: el
 * seguimiento a quien dejó de responder, el de la agenda que quedó a medias y «que siga la IA» al devolver la
 * conversación. El CRM lo manda en la configuración publicada (`interruptores`); este módulo lo guarda al leerla (también
 * la de la caché) y lo resuelve con la variable del servidor del agente, que queda de freno:
 * - `apagado`: apagado aunque el CRM diga otra cosa;
 * - vacía o `panel`: manda el CRM; sin decisión, apagado;
 * - `encendido`: manda el CRM; sin decisión, encendido (lo de antes);
 * - `sombra` (solo los seguimientos): lo deja el servidor en sombra.
 * Desplegar no cambia nada: sin decisión del CRM, cada variable hace lo de siempre.
 */

export type ModoServidorInterruptor = 'panel' | 'apagado' | 'encendido' | 'sombra';

export interface DecisionesDelCrm {
  seguimiento: boolean | null;
  seguimientoAgenda: boolean | null;
  queSigaLaIa: boolean | null;
}

const NINGUNA: DecisionesDelCrm = { seguimiento: null, seguimientoAgenda: null, queSigaLaIa: null };
let decisiones: DecisionesDelCrm = { ...NINGUNA };

/** Lo que mandó el CRM en la última configuración leída (`null`/ausente: nada decidido). */
export function aplicarDecisionesDelCrm(valor: Partial<DecisionesDelCrm> | null | undefined): void {
  const b = (v: unknown) => (typeof v === 'boolean' ? v : null);
  decisiones = valor ? { seguimiento: b(valor.seguimiento), seguimientoAgenda: b(valor.seguimientoAgenda), queSigaLaIa: b(valor.queSigaLaIa) } : { ...NINGUNA };
}

export function decisionesDelCrm(): Readonly<DecisionesDelCrm> {
  return decisiones;
}

/** El modo que vale ahora. Pura. */
export function modoEfectivo(servidor: ModoServidorInterruptor, decision: boolean | null): 'apagado' | 'sombra' | 'encendido' {
  if (servidor === 'apagado' || servidor === 'sombra') return servidor;
  if (servidor === 'encendido') return decision === false ? 'apagado' : 'encendido';
  return decision === true ? 'encendido' : 'apagado';
}

/**
 * La variable de un interruptor del agente: vacía o `panel` (manda el CRM), `apagado`, `encendido` y, si se admite,
 * `sombra`. Un valor raro hace fallar el arranque (como siempre en el agente).
 */
export function modoServidor(entorno: Record<string, string | undefined>, variable: string, admiteSombra: boolean): ModoServidorInterruptor {
  const valor = (entorno[variable] ?? '').trim().toLowerCase() || 'panel';
  const validos = admiteSombra ? ['panel', 'apagado', 'encendido', 'sombra'] : ['panel', 'apagado', 'encendido'];
  if (!validos.includes(valor)) throw new Error(`${variable} debe ser ${validos.map((v) => `«${v}»`).join(', ')}, no «${valor.slice(0, 20)}».`);
  return valor as ModoServidorInterruptor;
}
