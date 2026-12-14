/*
 * ─── Material que la IA puede enviar (migración 134) ──────────────────────────────────────────────────────────
 *
 * Lo que las asesoras de la 304 mandan por WhatsApp y la IA no podía mandar: el PDF de términos de la asesoría, el
 * enlace de la política de compra y otros enlaces del negocio, y las fichas de los servicios. Un script lo saca de
 * Chatwoot en solo lectura y lo carga «por confirmar» y apagado; el negocio solo revisa y enciende lo que esté bien.
 * Nada llega a la IA mientras esté apagado. Las fichas con fotos de antes y después NO se cargan por defecto (autorización
 * de uso sin confirmar, `hecho-h-036`).
 */
import type { DetalleCampo } from './errores';

export const TIPOS_MATERIAL_AGENTE = ['pdf', 'imagen', 'enlace'] as const;
export type TipoMaterialAgente = (typeof TIPOS_MATERIAL_AGENTE)[number];

export const MIME_MATERIAL_AGENTE = ['application/pdf', 'image/jpeg', 'image/png'] as const;
export type MimeMaterialAgente = (typeof MIME_MATERIAL_AGENTE)[number];

/** Hasta 5 MB por archivo (las fichas de las asesoras pesan hasta 4 MB). */
export const TAMANO_MAXIMO_MATERIAL = 5 * 1024 * 1024;

export const NOMBRE_TIPO_MATERIAL: Readonly<Record<TipoMaterialAgente, string>> = { pdf: 'Documento PDF', imagen: 'Imagen', enlace: 'Enlace' };

/** Las ayudas (?) de la sección «Material para enviar», en palabras del negocio. */
export const AYUDA_MATERIAL = {
  seccion:
    'Documentos, enlaces e imágenes que la IA manda cuando la conversación lo pide, como hacen las asesoras. Solo manda lo que está encendido.',
  porConfirmar:
    'Lo sacamos de los mensajes de las asesoras. Ábrelo y revísalo: si está vigente y es del negocio, enciéndelo y queda confirmado. Si está viejo o no sirve, déjalo apagado.',
  cuandoEnviar: 'Cuándo lo manda la IA, en palabras sencillas. La IA lo manda una sola vez por conversación y solo si viene al caso.',
  activo: 'Encendido: la IA lo puede mandar desde el siguiente mensaje. Apagado: la IA no lo conoce.',
  conversaciones: 'En cuántas conversaciones de las últimas semanas lo mandaron las asesoras.',
} as const;

/** Dominios desde los que se aceptan enlaces: la web y las redes del negocio. */
export const DOMINIOS_MATERIAL = ['negocioejemplo.com', 'www.negocioejemplo.com', 'negocioejemplo.co', 'www.negocioejemplo.co'] as const;
const REDES = [/^https:\/\/(www\.)?instagram\.com\/negocioejemplo\/?$/i, /^https:\/\/(www\.)?facebook\.com\/negocioejemplo\/?$/i];

/** ¿Es un enlace https del negocio (su web o sus redes)? Nunca un enlace de pago ni de otro sitio. Pura. */
export function esEnlaceDelNegocio(url: unknown): url is string {
  if (typeof url !== 'string' || url.length > 500) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  if ((DOMINIOS_MATERIAL as readonly string[]).includes(u.hostname.toLowerCase())) return true;
  return REDES.some((r) => r.test(url));
}

/** Lo que ve el panel (sin el archivo). */
export interface MaterialAgenteVista {
  id: string;
  clave: string;
  tipo: TipoMaterialAgente;
  titulo: string;
  cuandoEnviar: string;
  textoAlEnviar: string | null;
  servicio: string | null;
  url: string | null;
  nombreArchivo: string | null;
  tipoMime: MimeMaterialAgente | null;
  tamanoBytes: number | null;
  vecesEnviado: number;
  conversaciones: number;
  porConfirmar: boolean;
  activo: boolean;
  fuente: string | null;
  origen: 'panel' | 'carga';
  actualizadoEn: string;
}

export interface ListaMaterialAgente {
  items: MaterialAgenteVista[];
}

/** `PATCH /api/catalogo-agente/material/:id`: encender (lo confirma) o apagar, y corregir cuándo se manda. */
export interface CambioMaterialAgente {
  activo?: boolean;
  cuandoEnviar?: string;
  textoAlEnviar?: string | null;
}

/**
 * `POST /api/catalogo-agente/material`: material nuevo desde el panel. Un enlace del negocio (`url`) o un archivo
 * (`base64` con su `nombreArchivo` y `tipoMime`). Entra confirmado y encendido salvo `activo: false`.
 */
export interface NuevoMaterialAgente {
  tipo: TipoMaterialAgente;
  titulo: string;
  cuandoEnviar: string;
  textoAlEnviar?: string | null;
  url?: string | null;
  nombreArchivo?: string | null;
  tipoMime?: MimeMaterialAgente | null;
  base64?: string | null;
  activo?: boolean;
}

/**
 * Lo que lee el agente (`GET /api/interno/agente/material`): SOLO lo encendido. Además del material, los documentos de
 * Documentos marcados «La IA lo puede enviar» (tipo `documento`, clave `documento-<id>`): de ellos el agente no recibe el
 * archivo, pide al CRM el mensaje con un enlace que vence (`interno/agente/documentos/:id/enlace`).
 */
export interface MaterialAgente {
  id: string;
  clave: string;
  tipo: TipoMaterialAgente | 'documento';
  titulo: string;
  cuandoEnviar: string;
  textoAlEnviar: string | null;
  servicio: string | null;
  url: string | null;
  nombreArchivo: string | null;
  tipoMime: MimeMaterialAgente | null;
}

export interface RespuestaMaterialAgente {
  material: MaterialAgente[];
}

/** `GET /api/interno/agente/material/:id/archivo`: el archivo en base64 (solo si está encendido). */
export interface ArchivoMaterialAgente {
  nombreArchivo: string;
  tipoMime: MimeMaterialAgente;
  base64: string;
}

/** `POST /api/interno/catalogo-agente/carga/material`: lo que manda el script de la carga. */
export interface PeticionCargaMaterial {
  clave: string;
  tipo: TipoMaterialAgente;
  titulo: string;
  cuandoEnviar: string;
  textoAlEnviar?: string | null;
  servicioCodigo?: string | null;
  url?: string | null;
  nombreArchivo?: string | null;
  tipoMime?: MimeMaterialAgente | null;
  base64?: string | null;
  vecesEnviado?: number;
  conversaciones?: number;
  fuente?: string | null;
  simular?: boolean;
}

/** `POST /api/interno/catalogo-agente/carga/promocion-borrador`: un borrador de promoción, apagado y por confirmar. */
export interface PeticionCargaPromocionBorrador {
  clave: string;
  servicioCodigo: string;
  descripcion: string;
  inicio: string;
  fin: string;
  publico?: 'todos' | 'clientes' | 'nuevos';
  simular?: boolean;
}

const CLAVE = /^[a-z0-9][a-z0-9-]{0,79}$/;
const FECHA = /^\d{4}-\d{2}-\d{2}$/;

function objeto(cuerpo: unknown): Record<string, unknown> {
  return cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : {};
}

function texto(valor: unknown, campo: string, min: number, max: number, detalles: DetalleCampo[], opcional = false): string | null {
  if ((valor === undefined || valor === null || valor === '') && opcional) return null;
  if (typeof valor !== 'string' || valor.trim().length < min || valor.trim().length > max) {
    detalles.push({ campo, mensaje: `Entre ${min} y ${max} caracteres.` });
    return null;
  }
  return valor.trim();
}

/** Valida lo que manda la carga. El tamaño y el tipo real del archivo los comprueba el CRM al decodificarlo. Pura. */
export function validarCargaMaterial(cuerpo: unknown): { detalles: DetalleCampo[]; valor: PeticionCargaMaterial | null } {
  const c = objeto(cuerpo);
  const detalles: DetalleCampo[] = [];
  if (typeof c.clave !== 'string' || !CLAVE.test(c.clave)) detalles.push({ campo: 'clave', mensaje: 'Minúsculas, números y guiones (hasta 80).' });
  const tipo = (TIPOS_MATERIAL_AGENTE as readonly unknown[]).includes(c.tipo) ? (c.tipo as TipoMaterialAgente) : null;
  if (!tipo) detalles.push({ campo: 'tipo', mensaje: 'pdf, imagen o enlace.' });
  const titulo = texto(c.titulo, 'titulo', 2, 160, detalles);
  const cuandoEnviar = texto(c.cuandoEnviar, 'cuandoEnviar', 2, 500, detalles);
  const textoAlEnviar = texto(c.textoAlEnviar, 'textoAlEnviar', 2, 300, detalles, true);
  const servicioCodigo = typeof c.servicioCodigo === 'string' && c.servicioCodigo.trim() ? c.servicioCodigo.trim() : null;
  let url: string | null = null;
  let nombreArchivo: string | null = null;
  let tipoMime: MimeMaterialAgente | null = null;
  let base64: string | null = null;
  if (tipo === 'enlace') {
    if (!esEnlaceDelNegocio(c.url)) detalles.push({ campo: 'url', mensaje: 'Solo enlaces https de la web o las redes del negocio.' });
    else url = c.url;
  } else if (tipo) {
    nombreArchivo = texto(c.nombreArchivo, 'nombreArchivo', 1, 200, detalles);
    tipoMime = (MIME_MATERIAL_AGENTE as readonly unknown[]).includes(c.tipoMime) ? (c.tipoMime as MimeMaterialAgente) : null;
    if (!tipoMime || (tipo === 'pdf') !== (tipoMime === 'application/pdf')) detalles.push({ campo: 'tipoMime', mensaje: 'PDF para un documento; JPG o PNG para una imagen.' });
    if (typeof c.base64 !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(c.base64)) detalles.push({ campo: 'base64', mensaje: 'No pudimos leer el archivo. Vuelve a subirlo.' });
    else base64 = c.base64;
  }
  const entero = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0);
  if (detalles.length || !tipo || !titulo || !cuandoEnviar) return { detalles, valor: null };
  return {
    detalles,
    valor: {
      clave: c.clave as string,
      tipo,
      titulo,
      cuandoEnviar,
      textoAlEnviar,
      servicioCodigo,
      url,
      nombreArchivo,
      tipoMime,
      base64,
      vecesEnviado: entero(c.vecesEnviado),
      conversaciones: entero(c.conversaciones),
      fuente: typeof c.fuente === 'string' ? c.fuente.slice(0, 300) : null,
      simular: c.simular === true,
    },
  };
}

/** Valida un borrador de promoción de la carga. Pura. */
export function validarCargaPromocionBorrador(cuerpo: unknown): { detalles: DetalleCampo[]; valor: PeticionCargaPromocionBorrador | null } {
  const c = objeto(cuerpo);
  const detalles: DetalleCampo[] = [];
  if (typeof c.clave !== 'string' || !CLAVE.test(c.clave)) detalles.push({ campo: 'clave', mensaje: 'Minúsculas, números y guiones (hasta 80).' });
  if (typeof c.servicioCodigo !== 'string' || !c.servicioCodigo.trim()) detalles.push({ campo: 'servicioCodigo', mensaje: 'El código del servicio del catálogo.' });
  const descripcion = texto(c.descripcion, 'descripcion', 5, 1000, detalles);
  const inicio = typeof c.inicio === 'string' && FECHA.test(c.inicio) ? c.inicio : null;
  const fin = typeof c.fin === 'string' && FECHA.test(c.fin) ? c.fin : null;
  if (!inicio) detalles.push({ campo: 'inicio', mensaje: 'AAAA-MM-DD.' });
  if (!fin) detalles.push({ campo: 'fin', mensaje: 'AAAA-MM-DD.' });
  if (inicio && fin && fin < inicio) detalles.push({ campo: 'fin', mensaje: 'El fin no puede ser antes del inicio.' });
  const publico = c.publico === 'clientes' || c.publico === 'nuevos' ? c.publico : 'todos';
  if (detalles.length || !descripcion || !inicio || !fin) return { detalles, valor: null };
  return { detalles, valor: { clave: c.clave as string, servicioCodigo: (c.servicioCodigo as string).trim(), descripcion, inicio, fin, publico, simular: c.simular === true } };
}
