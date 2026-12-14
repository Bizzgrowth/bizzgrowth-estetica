import type { EstadoLead, LeadVista, ClienteVista } from './modelo';

/**
 * Conversaciones de WhatsApp vistas desde el CRM (demo).
 *
 * El CRM no guarda conversaciones: las lee de Chatwoot (bandejas configuradas
 * en `CHATWOOT_BANDEJAS_CRM`) y deriva de ellas lo que la dirección necesita
 * ver. Ningún texto del cliente viaja al panel: solo contadores, fechas,
 * etiquetas, tratamiento y etapa, y las notas privadas del agente.
 */

/** Etapas del embudo, en orden. La etapa de una conversación es la más avanzada que alcanzó. */
export type EtapaEmbudo = 'saludo' | 'informacion' | 'agendar' | 'pago' | 'cita';

export const ETAPAS_EMBUDO: readonly EtapaEmbudo[] = ['saludo', 'informacion', 'agendar', 'pago', 'cita'];

/** Quién contestó en la conversación (mensajes salientes públicos). */
export type QuienResponde = 'agente' | 'asesora' | 'ambos' | 'nadie';

export const QUIENES_RESPONDEN: readonly QuienResponde[] = ['agente', 'asesora', 'ambos', 'nadie'];

/** Estado de la lectura de Chatwoot. */
export interface EstadoSincronizacionVista {
  /** Hay credenciales de Chatwoot en el CRM. Sin ellas, las listas salen solo con la base. */
  configurado: boolean;
  /** Se completó al menos una pasada y la última no falló. */
  disponible: boolean;
  /**
   * la lectura está encendida y todavía no terminó su primera pasada (arranque o actualización), dentro
   * del plazo de arranque. No es una falla: la pantalla lo dice en neutro. Pasado el plazo sin leer, o si falla después
   * de haber leído, es `false` y vale la alarma de siempre.
   */
  conectando?: boolean;
  /** Última pasada completada con éxito (ISO). */
  ultimaSincronizacion: string | null;
  /** Sube cada vez que cambia algo: el panel recarga solo cuando cambia. */
  version: number;
  conversaciones: number;
  /** Bandejas leídas, con su nombre. Vacía = todas las de la cuenta. */
  bandejas: { id: number; nombre: string }[];
  /** Último error (sin datos de clientes), si la última pasada falló. */
  error: string | null;
  /** Cuenta de Chatwoot, para armar el enlace a la conversación. */
  cuentaChatwoot: string | null;
}

/** Resumen de las conversaciones de una persona, para las listas. */
export interface ResumenConversacionesVista {
  conversaciones: number;
  abiertas: number;
  ultimaActividad: string | null;
  etapa: EtapaEmbudo | null;
  /** Identificador del cerebro (`servicio-de-ejemplo`), el más nombrado por el cliente. */
  tratamiento: string | null;
  responde: QuienResponde;
  asesoras: string[];
  etiquetas: string[];
  /**
   * Las líneas de WhatsApp (bandejas de Chatwoot) por las que escribió la persona, la de su última conversación primero
   * y sin repetir, con el nombre corto que se enseña ({@link nombreCortoLinea}). Opcional: un backend anterior no la manda.
   */
  lineas?: LineaConversacion[];
}

/** Una línea de WhatsApp (bandeja de Chatwoot) tal como se enseña: su id y su nombre corto («Línea 304», «UVA»). */
export interface LineaConversacion {
  id: number;
  nombre: string;
}

/**
 * El nombre corto de una línea a partir del nombre de su bandeja en Chatwoot, para una etiqueta pequeña (pura):
 *  - sin «WhatsApp», «QR», «Línea» ni separadores delante («WhatsApp QR · PXNDX» → «PXNDX», «LINEA UVA» → «UVA»);
 *  - un número de teléfono se dice por su prefijo («WhatsApp +57 304 333 4444» → «Línea 304»);
 *  - lo que no es un número queda tal cual («yk»); vacío, «WhatsApp».
 */
export function nombreCortoLinea(nombre: string | null | undefined): string {
  const limpio = (nombre ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  let resto = limpio;
  for (let previo = ''; previo !== resto; ) {
    previo = resto;
    resto = resto.replace(/^(whatsapp|qr|l[ií]nea|linea|n[uú]mero|wa)\b\s*[·:\-–—|]?\s*/iu, '').trim();
  }
  if (!resto) return 'WhatsApp';
  if (/^[+\d\s().-]+$/.test(resto)) {
    let digitos = resto.replace(/\D/g, '');
    if (digitos.length === 12 && digitos.startsWith('57')) digitos = digitos.slice(2);
    if (digitos.length >= 7) return `Línea ${digitos.slice(0, 3)}`;
    if (digitos.length > 0) return `Línea ${digitos}`;
  }
  return resto;
}

export interface NotaConversacionVista {
  autor: string;
  tipo: 'agente' | 'asesora';
  texto: string;
  en: string;
}

export interface RespondioVista {
  quien: 'agente' | 'asesora';
  nombre: string;
  mensajes: number;
}

/** Una conversación de Chatwoot, en la ficha. */
export interface ConversacionVista {
  id: number;
  bandejaId: number;
  bandeja: string;
  estado: string;
  creadaEn: string;
  ultimaActividad: string;
  etiquetas: string[];
  etapa: EtapaEmbudo;
  tratamiento: string | null;
  tratamientos: string[];
  mensajesCliente: number;
  respondieron: RespondioVista[];
  responde: QuienResponde;
  /** Segundos desde el primer mensaje del cliente hasta la primera respuesta del agente / de una asesora. */
  primeraRespuestaAgenteSeg: number | null;
  primeraRespuestaAsesoraSeg: number | null;
  /** Notas privadas, de la más reciente a la más antigua (máx. 10). */
  notas: NotaConversacionVista[];
}

export interface ConversacionesPersonaVista {
  tipo: 'lead' | 'cliente';
  id: string;
  resumen: ResumenConversacionesVista | null;
  conversaciones: ConversacionVista[];
  sincronizacion: EstadoSincronizacionVista;
}

/**
 * En qué pipeline y etapa está el lead (`pipeline_posiciones`; una sola posición por persona, 030). Es la «Etapa» que la
 * negocio puede editar, no el embudo de Chatwoot (`ResumenConversacionesVista.etapa`), que sigue viajando aparte.
 */
export interface PipelineDelLead {
  pipelineId: string;
  pipelineNombre: string;
  etapaId: string;
  etapaNombre: string;
  /** Color de la etapa, `#rrggbb`. */
  color: string;
}

export type LeadConConversacion = LeadVista & {
  creadoEn: string;
  conversacion: ResumenConversacionesVista | null;
  /**
   * `null` si el lead no está en ningún pipeline, si quien mira no tiene `pipeline:leer` (como `temperatura` en
   * `TarjetaPipeline`) o si el pipeline no lo ve quien mira (por equipo o, sin `pipeline:administrar`, desactivado).
   */
  pipeline: PipelineDelLead | null;
  /**
   * La IA le apartó un cupo en la Agenda de la IA y nadie lo ha confirmado ni liberado: explica por qué sigue en una
   * etapa de «faltan datos» aunque ya los dio (la etapa avanza cuando el equipo confirma). Opcional: solo lo manda la
   * página de Leads (`/conversaciones/leads?pagina=`).
   */
  cupoApartado?: boolean;
};
export type ClienteConConversacion = ClienteVista & { conversacion: ResumenConversacionesVista | null };

export interface ListaConSincronizacion<T> {
  items: T[];
  sincronizacion: EstadoSincronizacionVista;
}

/**
 * cuántos leads tiene la cuenta, por estado, contados en la base (`COUNT`) y no en la lista. La
 * lista de Leads llega con un tope (`TOPE_LEADS_LISTA` en `casos-conversaciones.ts`); con más leads que el tope, los
 * contadores de «Todos», «Nuevos»… salían en el tope (producción,: «Todos 1000» con 2.844 leads).
 */
export interface TotalesLeads {
  todos: number;
  porEstado: Record<EstadoLead, number>;
}

/** La lista de Leads con sus totales reales. `totales` es opcional: un backend anterior no lo manda. */
export interface ListaLeadsConSincronizacion extends ListaConSincronizacion<LeadConConversacion> {
  totales?: TotalesLeads;
}

/** Una cifra del tablero con su fórmula: un número que no se puede discutir se deja de mirar. */
export interface CifraTablero {
  codigo: string;
  etiqueta: string;
  valor: number | null;
  unidad: 'cantidad' | 'porcentaje' | 'segundos';
  formula: string;
}

export interface TableroWhatsappVista {
  desde: string;
  hasta: string;
  dias: number;
  bandeja: number | null;
  total: number;
  cifras: CifraTablero[];
  porDia: { dia: string; total: number; agente: number; asesora: number; ambos: number; nadie: number }[];
  porResponde: { responde: QuienResponde; total: number }[];
  porTratamiento: { tratamiento: string | null; total: number }[];
  porEtapa: { etapa: EtapaEmbudo; total: number; alcanzaron: number }[];
  porAsesora: { nombre: string; conversaciones: number; mensajes: number; primeraRespuestaMedianaSeg: number | null }[];
  primeraRespuesta: {
    agente: { conversaciones: number; medianaSeg: number | null; p90Seg: number | null };
    asesora: { conversaciones: number; medianaSeg: number | null; p90Seg: number | null };
  };
  sincronizacion: EstadoSincronizacionVista;
}
