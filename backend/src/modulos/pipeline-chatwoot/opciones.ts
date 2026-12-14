/**
 * «Pipeline» dentro de Chatwoot, en el menú de Conversaciones. Las
 * opciones salen del entorno del CRM (`ops/compose/prod/crm.env.example`):
 *
 * - Lo enciende el negocio en Pipeline (interruptor `pipeline_chatwoot`, 195); `CRM_PIPELINE_CHATWOOT`
 *   queda de freno (`apagado` lo frena siempre). Apagado (por defecto), el script de Chatwoot
 *   (`frontend-crm/public/chatwoot/pipeline.js`) no pone la entrada en el menú y las rutas del tablero
 *   contestan 404. Se mira en cada petición.
 * `CRM_PIPELINE_CHATWOOT_EQUIPOS`: qué equipos de Chatwoot abren qué área de pipelines,
 *   `área=equipo` separadas por comas, p. ej. `contact_center=1` o `contact_center=1,recepcion=5`
 *   (un área puede ir con varios equipos repitiéndola). Un AGENTE de Chatwoot solo ve los pipelines
 *   de las áreas de sus equipos (y sin equipos del CRM: `visibleChatwootSql`). Un ADMINISTRADOR de
 *   Chatwoot ve todos. Vacía: los agentes no ven ninguno.
 *
 * Una variable mal escrita NO tumba el CRM (es producción): queda sin equipos y lo dice el log.
 */
import { EQUIPOS_PIPELINE, type EquipoPipeline } from '../../comun/contratos';
import type { Configuracion } from '../../nucleo/configuracion';
import { interruptorDelPanelEncendido } from '../interruptores/estado';

export const INTERRUPTOR_PIPELINE_CHATWOOT = 'CRM_PIPELINE_CHATWOOT';
export const EQUIPOS_PIPELINE_CHATWOOT = 'CRM_PIPELINE_CHATWOOT_EQUIPOS';

/** Un equipo de Chatwoot que abre un área de pipelines. */
export interface AreaDeEquipo {
  area: EquipoPipeline;
  /** Id del equipo en Chatwoot. */
  equipo: number;
}

export interface CuentaChatwootPipeline {
  baseUrl: string;
  accountId: string;
  /** CHATWOOT_TOKEN del CRM (administración): para leer los miembros de los equipos. Nunca sale al navegador. */
  token: string;
}

export interface OpcionesPipelineChatwoot {
  encendido: boolean;
  /** `null` si el CRM no tiene CHATWOOT_URL, CHATWOOT_TOKEN y CHATWOOT_CUENTA_ID. */
  cuenta: CuentaChatwootPipeline | null;
  equipos: AreaDeEquipo[];
}

export const OPCIONES_PIPELINE_CHATWOOT = Symbol('OPCIONES_PIPELINE_CHATWOOT');

/** Lo que decidió el negocio, con el freno del servidor. */
export function pipelineChatwootEncendido(entorno: NodeJS.ProcessEnv = process.env): boolean {
  return interruptorDelPanelEncendido('pipeline_chatwoot', entorno);
}

/** `"contact_center=1,recepcion=5"` → las parejas. Lanza si una entrada está mal; las repetidas cuentan una vez. */
export function leerEquiposPorArea(crudo: string | undefined): AreaDeEquipo[] {
  const texto = (crudo ?? '').trim();
  if (!texto) return [];
  const vistas = new Set<string>();
  const salida: AreaDeEquipo[] = [];
  for (const parte of texto.split(',')) {
    const m = /^\s*([a-z_]+)\s*=\s*(\d+)\s*$/.exec(parte);
    const area = m?.[1];
    const equipo = Number(m?.[2]);
    if (!m || !(EQUIPOS_PIPELINE as readonly string[]).includes(area!) || !Number.isSafeInteger(equipo) || equipo <= 0) {
      throw new Error(`${EQUIPOS_PIPELINE_CHATWOOT}: «${parte.trim()}» no es «área=equipo» (áreas: ${EQUIPOS_PIPELINE.join(', ')})`);
    }
    const clave = `${area}=${equipo}`;
    if (vistas.has(clave)) continue;
    vistas.add(clave);
    salida.push({ area: area as EquipoPipeline, equipo });
  }
  return salida;
}

export function opcionesPipelineChatwoot(
  chatwoot: Configuracion['chatwoot'],
  entorno: NodeJS.ProcessEnv = process.env,
  avisar: (mensaje: string) => void = () => undefined,
): OpcionesPipelineChatwoot {
  let equipos: AreaDeEquipo[] = [];
  try {
    equipos = leerEquiposPorArea(entorno[EQUIPOS_PIPELINE_CHATWOOT]);
  } catch (e) {
    avisar(`${(e as Error).message}: los agentes de Chatwoot no ven ningún pipeline hasta corregirla`);
  }
  return {
    get encendido() {
      return pipelineChatwootEncendido(entorno);
    },
    cuenta: chatwoot ? { baseUrl: chatwoot.url, accountId: chatwoot.cuentaId, token: chatwoot.token } : null,
    equipos,
  };
}
