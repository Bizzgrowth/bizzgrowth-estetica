import { createHash } from 'crypto';
import { estadoDelInterruptor, modoDelInterruptor } from '../interruptores/estado';
import { bandejasDePlantillas } from '../../integraciones/chatwoot-plantillas';
import type { ConversacionDelContacto } from './chatwoot-carga-base';

/**
 * Reglas puras de «Cargar base a Chatwoot»: la configuración del entorno, qué conversación usa cada fila y la
 * huella de una nota. Sin red ni base: se prueban solas.
 */

/** Freno del servidor. La enciende el negocio en Campañas › Cargar base (interruptor `carga_base`, 195). */
export const INTERRUPTOR_CARGA_BASE = 'CRM_CARGA_BASE';
/** Filas por minuto (cada fila son 3 a 6 llamadas a Chatwoot). */
export const VARIABLE_POR_MINUTO_CARGA = 'CRM_CARGA_BASE_POR_MINUTO';
/** Filas en curso a la vez. */
export const VARIABLE_EN_PARALELO_CARGA = 'CRM_CARGA_BASE_EN_PARALELO';
/** El equipo de Chatwoot de cada línea para el modo «abiertas»: `6:3,4:2` (bandeja:equipo). */
export const VARIABLE_EQUIPOS_CARGA = 'CRM_CARGA_BASE_EQUIPOS';

/**
 * 60 filas por minuto por defecto. Cada fila son unas 5 llamadas a Chatwoot (medido contra el Chatwoot falso: 5,02), o
 * sea ≈ 300 por minuto, una décima del tope por IP de rack-attack de v4.17.1 (`RACK_ATTACK_LIMIT`, 3000/min por defecto,
 * `config/initializers/rack_attack.rb`; que esté encendido en producción `[VERIFICAR]`): 800 personas en unos 14
 * minutos, 10.000 en menos de 3 horas. Máximo 300 (≈ 1.500 llamadas por minuto, la mitad del tope): a 600 se midieron
 * 2.743 llamadas por minuto, casi el tope.
 */
export const POR_MINUTO_CARGA_POR_DEFECTO = 60;
export const EN_PARALELO_CARGA_POR_DEFECTO = 4;
export const POR_MINUTO_CARGA_MAXIMO = 300;
const EN_PARALELO_CARGA_MAXIMO = 8;

/** Espera tras un 429 o un 5xx de Chatwoot sin `Retry-After`: 15 s, 30 s, 60 s… hasta 2 min (como el envío de campañas). */
export const ESPERA_CARGA_BASE_MS = 15_000;
export const ESPERA_CARGA_MAXIMA_MS = 120_000;
/** Intentos de una fila ante errores que no son de Chatwoot saturado (un 4xx raro, un fallo nuestro). */
export const INTENTOS_FILA = 3;
/** Lo que dura una vuelta como mucho (para que el turno de 6 min sobre la carga sobre). */
export const SEGUNDOS_POR_VUELTA = 45;

export interface ConfigCargaBase {
  encendida: boolean;
  /** Por qué no carga (`null` si puede). */
  motivo: string | null;
  /** Las bandejas que se pueden elegir: la de campañas primero (`CRM_ENVIO_CAMPANAS_BANDEJA`) y `CRM_PLANTILLAS_BANDEJAS`. */
  bandejas: string[];
  equipos: Record<string, string>;
  porMinuto: number;
  enParalelo: number;
  avisos: string[];
}

function entero(entorno: NodeJS.ProcessEnv, nombre: string, porDefecto: number, minimo: number, maximo: number, avisos: string[]): number {
  const crudo = (entorno[nombre] ?? '').trim();
  if (!crudo) return porDefecto;
  const n = Number(crudo);
  if (!Number.isInteger(n) || n < minimo || n > maximo) {
    avisos.push(`${nombre}=«${crudo.slice(0, 20)}» no vale (entre ${minimo} y ${maximo}): se usa ${porDefecto}.`);
    return porDefecto;
  }
  return n;
}

/** La configuración de la carga leída del entorno. Nunca lanza: lo que no se entiende va a `avisos` y queda el valor por defecto. */
export function configuracionCargaBase(entorno: NodeJS.ProcessEnv = process.env): ConfigCargaBase {
  const avisos: string[] = [];
  const estado = modoDelInterruptor('carga_base', entorno);
  if (estado === 'desconocido') avisos.push('El interruptor de la carga a Chatwoot tiene un valor que no entendemos: queda apagado.');
  const { bandejas } = bandejasDePlantillas(entorno);
  const equipos: Record<string, string> = {};
  for (const parte of (entorno[VARIABLE_EQUIPOS_CARGA] ?? '').split(',').map(x => x.trim()).filter(Boolean)) {
    const m = /^(\d+):(\d+)$/.exec(parte);
    if (m) equipos[m[1]!] = m[2]!;
    else avisos.push(`En el reparto de equipos de la carga, «${parte.slice(0, 20)}» no se entiende: no se usa.`);
  }
  const faltaChatwoot = !(entorno.CHATWOOT_URL ?? '').trim() || !(entorno.CHATWOOT_TOKEN ?? '').trim() || !(entorno.CHATWOOT_CUENTA_ID ?? '').trim();
  const faltaEnvio = !(entorno.CHATWOOT_TOKEN_ENVIO ?? '').trim();
  let motivo: string | null = null;
  // el apagado lo lee el negocio (sin la variable); lo que falta de configuración, quien la arregla.
  if (estado !== 'encendido') {
    motivo =
      estadoDelInterruptor('carga_base', entorno).origen === 'freno'
        ? 'La carga a Chatwoot está apagada desde el servidor por seguridad.'
        : 'La carga a Chatwoot está apagada. Enciéndela arriba, en «Cargar bases a Chatwoot».';
  }
  else if (faltaChatwoot) motivo = 'Chatwoot no está conectado al CRM.';
  else if (faltaEnvio) motivo = 'Falta el usuario con el que el CRM escribe en Chatwoot (firma las notas).';
  else if (bandejas.length === 0) motivo = 'Falta elegir la línea de WhatsApp de la carga.';
  return {
    encendida: motivo === null,
    motivo,
    bandejas,
    equipos,
    porMinuto: entero(entorno, VARIABLE_POR_MINUTO_CARGA, POR_MINUTO_CARGA_POR_DEFECTO, 1, POR_MINUTO_CARGA_MAXIMO, avisos),
    enParalelo: entero(entorno, VARIABLE_EN_PARALELO_CARGA, EN_PARALELO_CARGA_POR_DEFECTO, 1, EN_PARALELO_CARGA_MAXIMO, avisos),
    avisos,
  };
}

export type EleccionConversacion = { tipo: 'existente'; conversacion: ConversacionDelContacto } | { tipo: 'crear' };

/**
 * Qué conversación de la línea recibe la nota.
 *
 *  - Una SIN RESOLVER (abierta, pendiente o pospuesta) de esa bandeja, la de actividad más reciente: es donde cae la
 *    respuesta de WhatsApp (`whatsapp/incoming_message_base_service.rb#set_conversation`: con
 *    `lock_to_single_conversation=false`, «la última no resuelta»). No se le cambia el estado ni la asignación.
 *  - Con `lock_to_single_conversation=true`, la última de la bandeja aunque esté resuelta (la respuesta va ahí).
 *  - Si no: se crea una. Con la bandeja en `false` (las bandejas oficiales), una resuelta no sirve: la
 *    respuesta abriría otra, sin la nota.
 */
export function elegirConversacion(conversaciones: readonly ConversacionDelContacto[], bandeja: string, unaSola: boolean): EleccionConversacion {
  const deLaBandeja = conversaciones.filter(c => c.bandeja === bandeja).sort((a, b) => b.ultimaActividad - a.ultimaActividad || b.id - a.id);
  const viva = deLaBandeja.find(c => c.estado !== 'resolved');
  if (viva) return { tipo: 'existente', conversacion: viva };
  if (unaSola && deLaBandeja[0]) return { tipo: 'existente', conversacion: deLaBandeja[0] };
  return { tipo: 'crear' };
}

/** La huella de una nota en una conversación: sha256 del texto que la identifica (sin la fecha de la carga). */
export function huellaNota(...partes: string[]): string {
  return createHash('sha256').update(partes.map(p => p.trim()).join('\n')).digest('hex');
}

/** La espera ante Chatwoot saturado: lo que pidió (`Retry-After`) o 15 s, 30 s, 60 s… hasta 2 min. */
export function esperaSaturado(veces: number, pedida: number | null): number {
  const creciente = Math.min(ESPERA_CARGA_MAXIMA_MS, ESPERA_CARGA_BASE_MS * 2 ** Math.max(0, veces - 1));
  return Math.max(pedida ?? 0, creciente);
}
