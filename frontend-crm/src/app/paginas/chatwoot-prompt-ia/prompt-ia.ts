import type { TonoAgente } from '@bizzgrowth-crm/contratos';
import { ZONA } from '../../core/shared/utilidades/formato';

/**
 * Lo que devuelve `GET /api/prompt-agente`: el prompt principal
 * del agente que corre, sus reglas por código, el cerebro y los interruptores
 * que no son secretos. Es `PromptAgenteVista` de
 * `backend/src/modulos/prompt-agente/vista-prompt-agente.ts`, que lo revisa
 * campo a campo antes de mandarlo.
 */
export const ESTADOS_CEREBRO = ['VIGENTE', 'POR CONFIRMAR', 'CONTRADICTORIA'] as const;
export type EstadoCerebro = (typeof ESTADOS_CEREBRO)[number];
export type ConteoCerebro = Record<EstadoCerebro, number>;
export const GRUPOS_CEREBRO = ['piezas', 'reglas', 'preguntas', 'hechos'] as const;
export type GrupoCerebro = (typeof GRUPOS_CEREBRO)[number];

export type OrigenBloquePrompt = 'crm' | 'por_defecto' | 'codigo';

/** Cómo se lee el origen de cada bloque del prompt. */
export const NOMBRE_ORIGEN_BLOQUE: Readonly<Record<OrigenBloquePrompt, string>> = {
  crm: 'Publicado en el CRM',
  por_defecto: 'Valor por defecto de la IA',
  codigo: 'Fijo en la IA (protecciones y estructura): no se cambia en el CRM',
};

export interface PromptIaVista {
  consultadoEn: string;
  generadoEn: string;
  sha: string | null;
  shaMotivo: string | null;
  modelo: { modo: string; nombre: string; nota: string };
  cerebro: {
    cargado: boolean;
    version: string | null;
    huella: string | null;
    motivo: string | null;
    conteo: Record<GrupoCerebro, ConteoCerebro> | null;
  };
  prompt: {
    texto: string;
    /**
     * `origen`: de dónde sale el bloque, cuando el agente lo dice:
     * lo publicado en el CRM, su valor por defecto o su código (salvaguardas y
     * estructura). Sin él, el panel no adivina el origen del bloque.
     */
    secciones: { titulo: string; texto: string; origen?: OrigenBloquePrompt }[];
    ajustes: { tono: TonoAgente; costoAsesoriaCop: number };
    marcadores: { marcador: string; significado: string }[];
    variantes: { condicion: string; anade: string[]; quita: string[] }[];
    despues: string[];
  };
  reglas: { titulo: string; detalle: string; fuente: string; texto: string | null }[];
  cadenaMotor: { codigo: string; descripcion: string }[];
  interruptores: { variable: string; valor: string; porDefecto: boolean; efecto: string }[];
  interruptoresOmitidos: number;
}

/** Cómo se lee cada modo del modelo (`AGENTE_LLM`). */
export const NOMBRE_MODO: Readonly<Record<string, string>> = {
  apagado: 'Apagado: solo responden las reglas fijas',
  pruebas: 'En pruebas: solo en las líneas de prueba',
  produccion: 'En producción: en todas las líneas',
};

/** Cómo se lee cada tono de Ajustes del CRM. */
export const NOMBRE_TONO: Readonly<Record<string, string>> = {
  formal: 'Formal (de usted)',
  calido: 'Cálido (tuteo)',
  personalizado: 'Personalizado (por su nombre)',
};

export const NOMBRE_GRUPO: Readonly<Record<GrupoCerebro, string>> = {
  piezas: 'Piezas que puede usar',
  reglas: 'Reglas',
  preguntas: 'Preguntas y respuestas',
  hechos: 'Hechos',
};

/** Un valor en pesos como en el resto del panel: «$300.000». */
export function pesos(valor: number): string {
  return `$${Math.round(valor).toLocaleString('es-CO').replace(/,/g, '.')}`;
}

/** Fecha y hora del negocio, corta. */
export function horaNegocioCorta(iso: string): string {
  const fecha = new Date(iso);
  if (Number.isNaN(fecha.getTime())) return iso;
  return new Intl.DateTimeFormat('es-CO', { timeZone: ZONA, dateStyle: 'medium', timeStyle: 'short' }).format(fecha);
}
