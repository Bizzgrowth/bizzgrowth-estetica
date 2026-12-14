/**
 * Conversiones en Google Ads: la fila «Google Ads» de «Conexiones». La comparten la API
 * (`backend/src/modulos/google-ads/`) y el panel (`frontend-crm/src/app/paginas/panel/conexiones/google-ads/`).
 *
 * El CRM avisa a Google Ads cuando una persona llega a una de cuatro etapas. Si llegó por un anuncio de Google, el
 * aviso lleva su identificador de clic; si no, el correo y el celular con hash. Se envía con la API de Data Manager de
 * Google (https://developers.google.com/google-ads/api/docs/conversions/upload-offline, consultada:
 * desde las integraciones nuevas de conversiones sin conexión «must use the Data Manager API»).
 *
 * El archivo de la cuenta de servicio nunca vuelve al panel: solo su correo, que es el que se agrega en Google Ads.
 */

import type { PasoConector } from './conexiones';
import type { VistaConectorBase } from './conectores';

export const EVENTOS_GOOGLE_ADS = ['lead_calificado', 'asesoria_agendada', 'asesoria_asistida', 'compra'] as const;
export type EventoGoogleAds = (typeof EVENTOS_GOOGLE_ADS)[number];

/** El nombre de cada evento y cuándo sale, en palabras del negocio. */
export const EVENTO_GOOGLE_ADS: Readonly<Record<EventoGoogleAds, { nombre: string; cuando: string }>> = {
  lead_calificado: { nombre: 'Lead calificado', cuando: 'Cuando un contacto pasa a «caliente» en la calificación de leads.' },
  asesoria_agendada: {
    nombre: 'Asesoría agendada',
    cuando: 'Cuando se marca «cita agendada» en Chatwoot, la IA confirma una cita o se crea una cita de asesoría.',
  },
  asesoria_asistida: { nombre: 'Asesoría asistida', cuando: 'Cuando una cita de asesoría queda como «asistió».' },
  compra: { nombre: 'Compra', cuando: 'Cuando los pagos revisados de una orden de servicio cubren su total. Va con el valor de la orden.' },
};

/** Cuántos envíos de un evento en los últimos 30 días, por resultado. */
export interface ConteoEnviosGoogleAds {
  evento: EventoGoogleAds;
  enviados: number;
  pendientes: number;
  /** No salieron a propósito: sin autorización de datos, línea apagada, sin con qué identificarla… */
  omitidos: number;
  fallidos: number;
}

export interface VistaConectorGoogleAds extends VistaConectorBase {
  servicio: 'google_ads';
  datos: {
    /** Los 10 dígitos de la cuenta de Google Ads, como los muestra Google: 123-456-7890. */
    idCliente: string | null;
    /** El id de la acción de conversión de cada evento; null si ese evento no se envía. */
    acciones: Record<EventoGoogleAds, string | null>;
    cuentaServicio: { guardada: boolean; correo: string | null };
    /** Las líneas de WhatsApp (bandejas de Chatwoot) que NO envían. Las demás sí. */
    lineasApagadas: number[];
    envios: ConteoEnviosGoogleAds[];
    /** El último envío que falló (sin datos de la persona). */
    ultimoFallo: { mensaje: string; en: string } | null;
    /** true solo si los avisos salen de verdad (encendida, completa y con una prueba buena). */
    enviosReales: boolean;
  };
}

/**
 * Guardar. Un campo ausente no cambia; `null` lo borra. Subir otra cuenta de servicio pide el segundo factor. Encender
 * exige el id de cliente, la cuenta de servicio, al menos una acción y una prueba buena después del último cambio.
 */
export interface CambioConectorGoogleAds {
  idCliente?: string | null;
  acciones?: Partial<Record<EventoGoogleAds, string | null>>;
  cuentaServicioJson?: string | null;
  encendido?: boolean;
  codigoSegundoFactor?: string;
}

/** `PUT /api/conectores/google-ads/lineas/:bandeja`. */
export interface CambioLineaGoogleAds {
  activo: boolean;
}

/**
 * El id de cliente de Google Ads: 10 dígitos, con o sin guiones o espacios («123-456-7890»). Sale sin guiones, como lo
 * pide la API («your 10-digit Google Ads customer ID, no hyphens»). null si no son 10 dígitos.
 */
export function idClienteGoogleAdsDesde(texto: string | null | undefined): string | null {
  const limpio = (texto ?? '').trim().replace(/[\s-]/gu, '');
  return /^\d{10}$/u.test(limpio) ? limpio : null;
}

/** 1234567890 → «123-456-7890», como lo muestra Google Ads. */
export function idClienteLegible(id: string | null | undefined): string | null {
  return id && /^\d{10}$/u.test(id) ? `${id.slice(0, 3)}-${id.slice(3, 6)}-${id.slice(6)}` : null;
}

/**
 * El id de la acción de conversión: el número, o la dirección de la página de la acción en Google Ads (se toma el valor
 * de `ctId`). null si no se reconoce un número.
 */
export function idAccionConversionDesde(texto: string | null | undefined): string | null {
  const valor = (texto ?? '').trim();
  if (/^\d{1,20}$/u.test(valor)) return valor;
  const enUrl = /[?&#]ctId=(\d{1,20})/iu.exec(valor);
  return enUrl?.[1] ?? null;
}

const ENLACE_ADS = { texto: 'Abrir Google Ads', url: 'https://ads.google.com/' };

/** Los pasos de «¿Cómo se hace?», cortos. */
export const PASOS_GOOGLE_ADS: readonly PasoConector[] = [
  {
    titulo: 'Activa la API en Google Cloud',
    detalle: 'En el proyecto de Google Cloud del negocio, busca «Data Manager API» y pulsa «Habilitar».',
    enlace: { texto: 'Abrir la API', url: 'https://console.cloud.google.com/apis/library/datamanager.googleapis.com' },
  },
  {
    titulo: 'Crea la cuenta de servicio',
    detalle: 'En «Cuentas de servicio», crea una, entra en «Claves › Agregar clave › JSON» y súbela aquí.',
    enlace: { texto: 'Abrir cuentas de servicio', url: 'https://console.cloud.google.com/iam-admin/serviceaccounts' },
  },
  {
    titulo: 'Dale acceso en Google Ads',
    detalle: 'En Google Ads, «Administrador › Acceso y seguridad», agrega el correo de la cuenta de servicio que aparece aquí.',
    enlace: ENLACE_ADS,
  },
  {
    titulo: 'Copia el ID de cliente',
    detalle: 'Son los 10 números que aparecen arriba en Google Ads, junto al nombre de la cuenta (123-456-7890).',
    enlace: ENLACE_ADS,
  },
  {
    titulo: 'Crea una acción por evento',
    detalle: 'En «Objetivos › Resumen › Crear acción de conversión › Conversiones sin conexión». Abre la acción y pega aquí su dirección o su número.',
    enlace: ENLACE_ADS,
  },
];

export const AYUDAS_GOOGLE_ADS = {
  idCliente: 'Los 10 números de la cuenta de Google Ads del negocio. Están arriba, junto al nombre de la cuenta.',
  cuentaServicio: 'El archivo .json de la clave de la cuenta de servicio. Se guarda cifrado y no se vuelve a mostrar.',
  acciones: 'Una acción de conversión por evento. Si dejas un evento vacío, ese evento no se envía.',
  lineas: 'Las conversaciones de una línea apagada no se envían a Google Ads.',
} as const;
