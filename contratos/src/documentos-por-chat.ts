import { ZONA_HORARIA } from './zona';
/**
 * Documentos › «Enviar por chat»: un documento del repositorio del negocio (un consentimiento para firmar, unas
 * indicaciones, la política de datos) le llega al cliente en su conversación como un enlace que vence.
 *
 * - El enlace lo sirve el CRM (`/api/d/<código>`): abre una página con el título y un botón «Abrir el documento»; el
 *   archivo se descifra en ese momento. El código es aleatorio y largo; el CRM solo guarda su huella.
 * - Vence a las horas que diga la configuración (24 por defecto) y se abre un número limitado de veces.
 * - Solo se envían documentos con archivo de las categorías marcadas «Se envía a clientes» (nunca los negocios ni las
 *   sensibles). La IA solo envía los documentos marcados «La IA lo puede enviar» (apagado por defecto).
 * - Cada envío y cada apertura quedan en Auditoría.
 *
 * Rutas (`documento:leer`, con la categoría visible para quien envía):
 *   GET  /api/documentos/envio/ajustes            → {@link AjustesEnvioDocumento}
 *   POST /api/documentos/:id/enviar               {@link PeticionEnviarDocumento} → {@link EnvioDocumentoVista}
 *   GET  /api/documentos/:id/envios               → {@link ListaEnviosDocumento}
 *   POST /api/documentos/envios/:envioId/anular   → {@link EnvioDocumentoVista}
 * Desde la ficha de Chatwoot (la sesión de Chatwoot de quien mira, con el permiso y las categorías de su usuario del CRM
 * vinculado; ver `backend/src/modulos/chatwoot-botones/ficha-contacto.ts`):
 *   GET  /api/chatwoot-botones/ficha/documentos?conversacion=N              → {@link DocumentosParaEnviar}
 *   POST /api/chatwoot-botones/ficha/documentos/:id/enviar  {conversacion, texto?} → {@link EnvioDocumentoVista}
 * Rutas de configuración (`documento:administrar`):
 *   PUT  /api/documentos/envio/ajustes            {@link CambioAjustesEnvioDocumento} → {@link AjustesEnvioDocumento}
 *   PUT  /api/documentos/:id/ia                   {@link CambioIaDocumento} → {@link EnvioChatDocumento}
 */

/** Horas que sirve un enlace, por defecto y como mucho (una semana). */
export const HORAS_ENLACE_DEFECTO = 24;
export const HORAS_ENLACE_MAXIMO = 168;
/** Veces que se puede abrir un enlace, por defecto y como mucho. */
export const APERTURAS_ENLACE_DEFECTO = 3;
export const APERTURAS_ENLACE_MAXIMO = 10;
/** Largo del texto del mensaje. */
export const LARGO_TEXTO_ENVIO_MINIMO = 5;
export const LARGO_TEXTO_ENVIO_MAXIMO = 600;
/** Largo de «Cuándo lo envía la IA». */
export const LARGO_CUANDO_IA_MINIMO = 5;
export const LARGO_CUANDO_IA_MAXIMO = 300;

/** Marcas del texto del mensaje: el título del documento, el enlace y hasta cuándo sirve. */
export const MARCAS_TEXTO_ENVIO = ['{documento}', '{enlace}', '{vence}'] as const;

/** El texto con el que sale el mensaje si el negocio no escribe otro. */
export const TEXTO_ENVIO_DEFECTO = 'Hola, te compartimos «{documento}». Ábrelo aquí: {enlace}\nEl enlace sirve hasta el {vence}.';

/** Lo que dice la página cuando el enlace ya no sirve. */
export const PAGINA_ENLACE_VENCIDO = 'Este enlace venció: pide uno nuevo al negocio.';
export const PAGINA_ENLACE_USADO = 'Este enlace ya se abrió todas las veces permitidas: pide uno nuevo al negocio.';
export const PAGINA_ENLACE_NO_DISPONIBLE = 'Este enlace ya no está disponible: pide uno nuevo al negocio.';
export const PAGINA_ENLACE_INVALIDO = 'Este enlace no es válido: pide uno nuevo al negocio.';
export const PAGINA_DEMASIADOS_INTENTOS = 'Hiciste demasiados intentos. Espera unos minutos y vuelve a abrir el enlace.';

/**
 * El mensaje que recibe el cliente: las marcas con sus valores. Si el texto no trae `{enlace}`, el enlace va al final
 * en su propia línea (nunca sale un mensaje sin enlace). Pura: la usan el CRM al enviar y el panel en la vista previa.
 */
export function textoDelEnvio(plantilla: string, valores: { documento: string; enlace: string; vence: string }): string {
  const base = plantilla.trim() || TEXTO_ENVIO_DEFECTO;
  const conEnlace = base.includes('{enlace}') ? base : `${base}\n{enlace}`;
  // «… a las 3:40 p. m.» ya termina en punto: «{vence}.» no deja dos.
  const sinDoblePunto = valores.vence.endsWith('.') ? conEnlace.split('{vence}.').join('{vence}') : conEnlace;
  return sinDoblePunto
    .split('{documento}').join(valores.documento)
    .split('{vence}').join(valores.vence)
    .split('{enlace}').join(valores.enlace);
}

/** «29 de noviembre a las 3:40 p. m.» en hora de Bogotá. Pura. */
export function venceEnPalabras(instante: string | Date): string {
  const fecha = new Date(instante);
  const dia = new Intl.DateTimeFormat('es-CO', { timeZone: ZONA_HORARIA, day: 'numeric', month: 'long' }).format(fecha);
  const hora = new Intl.DateTimeFormat('es-CO', { timeZone: ZONA_HORARIA, hour: 'numeric', minute: '2-digit', hour12: true }).format(fecha);
  return `${dia} a las ${hora.replace(/\s+/g, ' ')}`;
}

/** Lo del envío por chat de un documento (en `DocumentoVista.envioChat`). */
export interface EnvioChatDocumento {
  /** Su categoría se envía a clientes, tiene archivo y no está anulado. */
  permitido: boolean;
  /** La IA lo puede enviar (solo cuenta si `permitido`). */
  ia: boolean;
  /** Cuándo lo envía la IA, en palabras del negocio. */
  iaCuando: string | null;
}

/** La configuración del envío por chat. */
export interface AjustesEnvioDocumento {
  horasVigencia: number;
  aperturas: number;
  /** El texto del mensaje, con sus marcas ({@link MARCAS_TEXTO_ENVIO}). */
  texto: string;
  /** Las categorías que se envían a clientes. */
  categorias: string[];
  /** Las que se pueden marcar (ni negocios ni sensibles), con su nombre. */
  categoriasPosibles: { codigo: string; nombre: string }[];
  /** El CRM sabe su dirección pública (sin ella no hay enlace que mandar). */
  direccionPublica: boolean;
  /** Chatwoot está conectado al CRM (sin él no hay por dónde mandar). */
  chatwootConectado: boolean;
  actualizadoPor: string | null;
  actualizadoEn: string | null;
}

export interface CambioAjustesEnvioDocumento {
  horasVigencia: number;
  aperturas: number;
  texto: string;
  categorias: string[];
}

export interface PeticionEnviarDocumento {
  /** El número de la conversación en Chatwoot. */
  conversacionId: number;
  /** El texto de este envío; vacío o ausente, el de la configuración. */
  texto?: string | null;
}

/** Un documento que quien mira puede enviar por chat: de una categoría que se envía, con archivo, sin anular y visible para su rol. */
export interface DocumentoEnviable {
  id: string;
  titulo: string;
  /** El nombre de su categoría, como lo ve el negocio. */
  categoria: string;
}

/** Lo que necesita «Enviar documento» de la ficha de Chatwoot: la lista y lo de la configuración para la vista previa. */
export interface DocumentosParaEnviar {
  documentos: DocumentoEnviable[];
  /** El texto de la configuración, con sus marcas ({@link MARCAS_TEXTO_ENVIO}). */
  texto: string;
  horasVigencia: number;
  aperturas: number;
}

export interface CambioIaDocumento {
  ia: boolean;
  iaCuando?: string | null;
}

export type OrigenEnvioDocumento = 'panel' | 'ia';
export type EstadoEnlaceDocumento = 'vigente' | 'vencido' | 'usado' | 'anulado' | 'no_salio';

export const NOMBRE_ESTADO_ENLACE: Readonly<Record<EstadoEnlaceDocumento, string>> = {
  vigente: 'Vigente',
  vencido: 'Vencido',
  usado: 'Ya se usó',
  anulado: 'Anulado',
  no_salio: 'No salió',
};

/** Un enlace enviado (nunca su código: solo lo tiene quien lo recibió). */
export interface EnvioDocumentoVista {
  id: string;
  documentoId: string | null;
  titulo: string;
  origen: OrigenEnvioDocumento;
  /** Quién lo envió; `null` si fue la IA o la persona ya no existe. */
  enviadoPor: string | null;
  conversacionId: number;
  enviadoEn: string;
  venceEn: string;
  aperturas: number;
  aperturasMaximas: number;
  ultimaApertura: string | null;
  estado: EstadoEnlaceDocumento;
  anuladoPor: string | null;
  anuladoEn: string | null;
}

export interface ListaEnviosDocumento {
  items: EnvioDocumentoVista[];
}

/** `POST /api/interno/agente/documentos/:id/enlace` (el agente, con su token): el mensaje listo para mandar. */
export interface PeticionEnlaceAgente {
  conversacionId: number;
}

export interface RespuestaEnlaceAgente {
  texto: string;
  venceEn: string;
}

/** El estado de un enlace por sus datos, a la hora `ahora`. Pura. */
export function estadoEnlace(
  e: { venceEn: string; aperturas: number; aperturasMaximas: number; anuladoEn: string | null; fallido: boolean },
  ahora: Date = new Date(),
): EstadoEnlaceDocumento {
  if (e.fallido) return 'no_salio';
  if (e.anuladoEn) return 'anulado';
  if (e.aperturas >= e.aperturasMaximas) return 'usado';
  if (new Date(e.venceEn).getTime() <= ahora.getTime()) return 'vencido';
  return 'vigente';
}
