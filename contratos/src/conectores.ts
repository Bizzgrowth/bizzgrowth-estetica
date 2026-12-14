/**
 * Conectores de servicios: la copia externa en Google Cloud, Mercado Pago y Google Ads. Cada uno es una tarjeta del módulo «Conexiones» con un formulario corto: lo que el negocio escribe, el
 * estado en palabras simples y «Probar conexión». Lo comparten la API (`backend/src/modulos/conectores-servicios/`) y
 * el panel (`frontend-crm/src/app/paginas/panel/conexiones/{copia-externa,mercadopago}/`).
 *
 * Ningún secreto viaja de vuelta al panel: de la clave JSON de la cuenta de servicio y de la
 * clave de API de cada servicio solo se enseña si está guardada y sus 4 últimos caracteres.
 */

import type { EstadoConector } from './conexiones';
import type { VistaConectorGoogleAds } from './google-ads';

export const SERVICIOS_CONECTOR = ['copia_externa', 'mercadopago', 'google_ads'] as const;
export type ServicioConector = (typeof SERVICIOS_CONECTOR)[number];

/** El último «Probar conexión» o el último uso real. `mensaje` es un texto para el negocio, sin datos del servicio. */
export interface ResultadoConector {
  ok: boolean;
  mensaje: string;
  en: string;
}

export interface VistaConectorBase {
  servicio: ServicioConector;
  estado: EstadoConector;
  /** Una línea para la tarjeta («Conectado a producción como recepcion», «Falta el nombre del bucket»…). */
  resumen: string;
  encendido: boolean;
  /** De dónde sale la configuración que se usa: el panel, las variables del servidor o ninguna. */
  origen: 'panel' | 'servidor' | 'ninguno';
  /** Qué falta, en palabras simples (vacío si nada). */
  faltan: string[];
  ultimaPrueba: ResultadoConector | null;
  actualizadoEn: string | null;
  actualizadoPor: string | null;
}

/**
 * Mercado Pago, los cobros en línea. Lo mínimo para conectar: el Access Token de producción de la aplicación de la
 * negocio y la clave secreta de sus avisos (webhooks), las dos cifradas; solo se enseñan sus 4 últimos caracteres.
 * Apagado o sin datos, el CRM sigue con los enlaces de prueba (simulados): no se cobra nada de verdad. Encendido, crea el
 * enlace de pago real y recibe los avisos firmados; aun así, un pago aprobado solo pasa a la cola de validación: lo
 * confirma una persona.
 */
export interface VistaConectorMercadoPago extends VistaConectorBase {
  servicio: 'mercadopago';
  datos: {
    tokenGuardado: boolean;
    huellaToken: string | null;
    claveAvisosGuardada: boolean;
    huellaClaveAvisos: string | null;
    /** La dirección que se pega en Mercado Pago para los avisos; null si el CRM no sabe su dirección pública. */
    direccionAvisos: string | null;
    /** true solo si los cobros salen de verdad por Mercado Pago (encendido, con datos y con una prueba buena). */
    cobrosReales: boolean;
  };
}

export type VistaConector = VistaConectorMercadoPago | VistaConectorGoogleAds;

/**
 * Lo que se manda al guardar. Un campo ausente no cambia; `null` lo borra. Cambiar un secreto (`clave`,
 * `cuentaServicio`) exige el código del segundo factor (`codigo`): es la excepción escrita de las claves.
 */
/**
 * Copia externa en Google Cloud: `GET|PUT /api/conexiones/copia-externa` y `POST …/probar` (permiso de
 * «Conexiones»). Cada noche, a `hora` (Bogotá), si `activa`, sube la copia cifrada del servidor y borra en el bucket lo
 * que sobra según `retencion` (diarias, semanales y mensuales). La clave de la cuenta de servicio solo se escribe.
 */
export interface RetencionCopiaExterna {
  diarias: number;
  semanales: number;
  mensuales: number;
}

/**
 * los topes y mínimos de la retención, en un solo lugar para el panel (los campos) y la API (`retencion-gfs.ts`,
 * que los aplica). Como mucho 31 + 12 + 24 copias; al menos una diaria.
 */
export const TOPES_RETENCION_COPIA: Readonly<RetencionCopiaExterna> = { diarias: 31, semanales: 12, mensuales: 24 };
export const MINIMOS_RETENCION_COPIA: Readonly<RetencionCopiaExterna> = { diarias: 1, semanales: 0, mensuales: 0 };

export interface VistaCopiaExterna {
  activa: boolean;
  bucket: string | null;
  cuentaServicio: { guardada: boolean; correo: string | null };
  /** HH:MM, hora de Bogotá. */
  hora: string;
  retencion: RetencionCopiaExterna;
  ultima: { fecha: string; estado: 'ok' | 'error' | 'en-curso'; tamanoBytes: number | null; mensaje: string } | null;
}

/**
 * Lo que se manda al guardar: un campo ausente no cambia. `cuentaServicioJson` (el archivo JSON, tal cual) solo se
 * escribe; `null` desconecta la cuenta (y apaga la copia). Cambiar la cuenta o el bucket pide `codigoSegundoFactor`.
 * Encender exige cuenta, bucket y una prueba de conexión buena con ese destino.
 */
export interface CambioCopiaExterna {
  activa?: boolean;
  bucket?: string | null;
  cuentaServicioJson?: string | null;
  hora?: string;
  retencion?: Partial<RetencionCopiaExterna>;
  codigoSegundoFactor?: string;
}

export interface ResultadoPruebaCopiaExterna {
  ok: boolean;
  mensaje: string;
}

/** Guardar Mercado Pago. Un campo ausente no cambia; `null` lo borra. Un secreto nuevo pide el segundo factor. */
export interface CambioConectorMercadoPago {
  accessToken?: string | null;
  claveAvisos?: string | null;
  encendido?: boolean;
  codigoSegundoFactor?: string;
}

//*********************************************//
//****  Atajos: pegar y extraer lo necesario ****//
//*********************************************//

/** El mismo patrón que exige `ops/compose/prod/backup/externo.sh` para el nombre del bucket. */
export const PATRON_BUCKET = /^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/u;

/**
 * El nombre del bucket a partir de lo que pegue el negocio: el nombre, `gs://nombre/…`, el enlace de la consola
 * (`https://console.cloud.google.com/storage/browser/nombre;tab=objects?project=…`) o el enlace público
 * (`https://storage.googleapis.com/nombre/…`). null si no se reconoce un nombre válido.
 */
export function bucketDesde(texto: string | null | undefined): string | null {
  let valor = (texto ?? '').trim();
  if (!valor) return null;
  const gs = /^gs:\/\/([^/]+)/iu.exec(valor);
  if (gs?.[1]) valor = gs[1];
  else if (/^https?:\/\//iu.test(valor)) {
    let url: URL;
    try {
      url = new URL(valor);
    } catch {
      return null;
    }
    const partes = url.pathname.split('/').filter(Boolean).map(p => decodeURIComponent(p.split(';')[0] ?? ''));
    const host = url.hostname.toLowerCase();
    if (host === 'console.cloud.google.com') {
      const i = partes.indexOf('browser');
      valor = i >= 0 ? (partes[i + 1] ?? '') : '';
    } else if (host === 'storage.googleapis.com' || host === 'storage.cloud.google.com') {
      valor = partes[0] ?? '';
    } else if (host.endsWith('.storage.googleapis.com')) {
      valor = host.slice(0, -'.storage.googleapis.com'.length);
    } else {
      return null;
    }
  }
  valor = valor.toLowerCase();
  return PATRON_BUCKET.test(valor) ? valor : null;
}

export type CuentaServicioLeida =
  | { ok: true; proyecto: string; correo: string; idClave: string }
  | { ok: false; motivo: string };

/**
 * Lee el archivo JSON de la cuenta de servicio que descarga Google Cloud y saca lo que se enseña: el proyecto y el
 * correo. No guarda nada. La clave privada no se devuelve.
 */
export function leerCuentaServicio(texto: string | null | undefined): CuentaServicioLeida {
  const crudo = (texto ?? '').trim();
  if (!crudo) return { ok: false, motivo: 'Falta el archivo de la clave. Súbelo para seguir.' };
  if (crudo.length > 20_000) return { ok: false, motivo: 'Ese archivo no es la clave: es demasiado grande. Sube el archivo .json de la clave.' };
  let datos: unknown;
  try {
    datos = JSON.parse(crudo);
  } catch {
    return { ok: false, motivo: 'Ese archivo no es la clave. Descárgala otra vez en formato JSON y súbela.' };
  }
  if (!datos || typeof datos !== 'object' || Array.isArray(datos)) return { ok: false, motivo: 'Ese archivo no es la clave de una cuenta de servicio. Descárgala otra vez y súbela.' };
  const d = datos as Record<string, unknown>;
  if (d['type'] !== 'service_account') return { ok: false, motivo: 'Ese archivo no es la clave de una cuenta de servicio. Descárgala otra vez y súbela.' };
  const correo = typeof d['client_email'] === 'string' ? d['client_email'].trim() : '';
  const proyecto = typeof d['project_id'] === 'string' ? d['project_id'].trim() : '';
  const privada = typeof d['private_key'] === 'string' ? d['private_key'] : '';
  const idClave = typeof d['private_key_id'] === 'string' ? d['private_key_id'].trim() : '';
  if (!/^[^@\s]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/iu.test(correo)) {
    return { ok: false, motivo: 'Al archivo le falta el correo de la cuenta de servicio. Descarga una clave nueva y súbela.' };
  }
  if (!proyecto) return { ok: false, motivo: 'Al archivo le falta el proyecto. Descarga una clave nueva y súbela.' };
  // Solo se mira que haya un bloque PEM: el CRM usa esta llave para FIRMAR la prueba de conexión (createSign), nunca
  // para descifrar (que vigila claves-api.test.ts, sigue: el CRM no tiene con qué descifrar).
  if (!/-----BEGIN [A-Z ]+-----/u.test(privada)) return { ok: false, motivo: 'Al archivo le falta la clave privada. Descarga una clave nueva y súbela.' };
  if (!idClave) return { ok: false, motivo: 'Al archivo le falta el identificador de la clave. Descarga una clave nueva y súbela.' };
  return { ok: true, proyecto, correo, idClave };
}

/** Clave PÚBLICA de `age` (bech32: «age1» y 58 caracteres del alfabeto bech32). La que acepta `externo.sh`. */
export const PATRON_CLAVE_CUSTODIA = /^age1[02-9ac-hj-np-z]{58}$/u;

export function claveCustodiaDesde(texto: string | null | undefined): string | null {
  const valor = (texto ?? '').trim().toLowerCase();
  return PATRON_CLAVE_CUSTODIA.test(valor) ? valor : null;
}

/**
 * El Access Token de Mercado Pago. La documentación de credenciales (mercadopago.com.co/developers/es/docs/
 * your-integrations/credentials, consultada) dice que el de prueba empieza por «APP_USR»; la forma
 * completa no está documentada `[VERIFICAR]`: se exigen 20 a 300 caracteres sin espacios (letras, números, «-» y «_»).
 */
export function tokenMercadoPagoDesde(texto: string | null | undefined): string | null {
  const valor = (texto ?? '').trim().replace(/^Bearer\s+/iu, '');
  return /^[A-Za-z0-9_-]{20,300}$/u.test(valor) ? valor : null;
}

/**
 * La clave secreta de los avisos (webhooks) de Mercado Pago: la que se revela en «Webhooks › Configurar notificación».
 * Su forma no está documentada `[VERIFICAR]`: se exigen 16 a 200 letras, números, «-» o «_».
 */
export function claveAvisosMercadoPagoDesde(texto: string | null | undefined): string | null {
  const valor = (texto ?? '').trim();
  return /^[A-Za-z0-9_-]{16,200}$/u.test(valor) ? valor : null;
}
