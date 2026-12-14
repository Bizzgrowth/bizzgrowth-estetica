import type { ResumenListaCampana } from './campanas-segmentos';
import { FORMATO_TITULO_ETIQUETA, TITULO_ETIQUETA_MAX } from './etiquetas';

/**
 * «Cargar base a Chatwoot».
 *
 * El negocio manda campañas de WhatsApp (plantillas) a sus propias listas desde herramientas externas por la 304. Meta no
 * le pasa esos mensajes a Chatwoot: cuando la persona responde, Chatwoot abre un chat nuevo sin historia, las asesoras no
 * saben qué se le mandó y la IA responde sin contexto. (literal): «al enviar una campaña
 * de WhatsApp, en Chatwoot no llegue como conversación nueva, sino que se registre como una nota» y «subir una base de
 * datos que tienen en Excel… que no necesitan que la IA los responda en ese momento, sino agregar esas personas para que
 * se carguen en Chatwoot».
 *
 * Contrato de `/api/carga-base/**` entre el backend (`backend/src/modulos/carga-base/`) y el panel
 * (`frontend-crm/src/app/paginas/panel/campanas/cargar-base.component.ts`), y la marca de la nota de campaña que reconoce
 * el agente (`agente-ia/src/turnos/historial-chatwoot.ts`). Un hecho, un sitio: la marca vive aquí.
 */

/** Filas de datos como máximo en una base (sin el encabezado ni las líneas vacías). */
export const MAXIMO_FILAS_BASE = 10_000;
/** Caracteres como máximo del archivo (teléfono, nombre, etiqueta y nota de 10.000 filas). Cabe en el tope de su ruta. */
export const MAXIMO_CARACTERES_BASE = 1_500_000;
/** Etiquetas distintas como máximo en la columna «etiqueta» (cada una se crea en el catálogo de Chatwoot). */
export const MAXIMO_ETIQUETAS_BASE = 20;
/** Largo máximo del texto de la campaña que queda en la nota. */
export const MAXIMO_TEXTO_CAMPANA = 2_000;
/** Largo máximo de la nota de una fila (columna «nota»). */
export const MAXIMO_NOTA_FILA = 500;

/**
 * Cómo quedan los chats que crea la carga (las conversaciones que ya existían no cambian de estado ni de asignación).
 *
 * - `cerradas` (por defecto, «Solo cargar»): nadie las recibe asignadas y la IA no hace nada hasta que la persona
 *   responda. En una bandeja con bot (la 304) quedan «pendientes» con el bot, como cualquier chat nuevo de esa bandeja; en
 *   una sin bot (la 300), «pospuestas» hasta que responda. NO se dejan «resueltas»: con `lock_to_single_conversation=false`
 *   (la 4 y la 6, medido en producción) la respuesta a una resuelta abre OTRA conversación, sin la nota.
 * `[: estado de los chats de «Solo cargar»]`
 * - `abiertas` («Abiertas para las asesoras»): abiertas y del equipo de la línea; llegan a las asesoras.
 */
export const MODOS_CARGA_BASE = ['cerradas', 'abiertas'] as const;
export type ModoCargaBase = (typeof MODOS_CARGA_BASE)[number];

/**
 * La marca fija de la nota de campaña. La nota es PRIVADA (la persona no la ve) y la escribe el usuario técnico de envío
 * del CRM. El agente solo la usa si la escribió ESE usuario (`CHATWOOT_AUTOR_NOTAS_CAMPANA`) y empieza por esta marca:
 * una asesora que copie la marca no la hace pasar por campaña.
 */
export const MARCA_NOTA_CAMPANA = '📣 Campaña enviada por el negocio';

/** El texto de la nota: «📣 Campaña enviada por el negocio (<nombre>, <fecha>): <texto>». */
export function textoNotaCampana(nombre: string, fecha: string, texto: string): string {
  const datos = [nombre.trim(), fecha.trim()].filter(Boolean).join(', ');
  return `${MARCA_NOTA_CAMPANA}${datos ? ` (${datos})` : ''}: ${texto.trim()}`;
}

/** ¿El texto empieza por la marca? (Solo el texto: quién la escribió lo mira quien la lee.) */
export function tieneMarcaCampana(texto: string): boolean {
  return texto.trimStart().startsWith(MARCA_NOTA_CAMPANA);
}

/** La nota de una fila (columna «nota»): privada, sin la marca de campaña, para las asesoras. */
export const PREFIJO_NOTA_FILA = '📝 Nota de la base';

/** Etiqueta de Chatwoot de una base: `base-<slug>` (minúsculas, cifras, «-» y «_»; hasta 50). */
export const PREFIJO_ETIQUETA_BASE = 'base-';

/** Un texto como etiqueta de Chatwoot: minúsculas, sin tildes, espacios a «-», solo `[a-z0-9_-]`. Vacío si no queda nada. */
export function slugEtiqueta(texto: string, maximo = TITULO_ETIQUETA_MAX): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, maximo)
    .replace(/[-_]+$/g, '');
}

/** La etiqueta de la base por su nombre (`base-black-days`), o `null` si el nombre no da una válida. */
export function etiquetaDeBase(nombre: string): string | null {
  const slug = slugEtiqueta(nombre, TITULO_ETIQUETA_MAX - PREFIJO_ETIQUETA_BASE.length);
  const etiqueta = `${PREFIJO_ETIQUETA_BASE}${slug}`;
  return slug && FORMATO_TITULO_ETIQUETA.test(etiqueta) ? etiqueta : null;
}

/** La etiqueta de una fila (columna «etiqueta»), o `null` si no da una válida. */
export function etiquetaDeFila(texto: string | null | undefined): string | null {
  const slug = slugEtiqueta(texto ?? '');
  return slug && FORMATO_TITULO_ETIQUETA.test(slug) ? slug : null;
}

/** Una línea de Chatwoot que se puede elegir. */
export interface LineaCargaBase {
  /** Id de la bandeja en Chatwoot. */
  bandeja: string;
  nombre: string;
  /** La de campañas (`CRM_ENVIO_CAMPANAS_BANDEJA`): la que viene elegida. */
  porDefecto: boolean;
  /** Id del equipo de Chatwoot al que van las abiertas (`CRM_CARGA_BASE_EQUIPOS`), o `null`. */
  equipo: string | null;
}

/** `GET /api/carga-base/opciones`. */
export interface OpcionesCargaBase {
  /** `CRM_CARGA_BASE=encendido`, con Chatwoot y el token de envío. */
  configurada: boolean;
  /** Por qué no se puede cargar (`null` si se puede). */
  motivo: string | null;
  lineas: LineaCargaBase[];
  maximoFilas: number;
  maximoTextoCampana: number;
  /** Filas por minuto (`CRM_CARGA_BASE_POR_MINUTO`). */
  porMinuto: number;
  /** El CRM ve las conversaciones de Chatwoot (la foto del sincronizador): sin ella, «ya en Chatwoot» no se sabe. */
  conFotoChatwoot: boolean;
}

/** `POST /api/carga-base/revisar`. */
export interface RevisarCargaBaseEntrada {
  contenido: string;
  bandeja?: string;
}

/** Lo que se sabe de la base frente a Chatwoot (de la foto del CRM: nada se pide a Chatwoot al revisar). */
export interface CrucesChatwootCargaBase {
  /** `false`: el CRM no tiene la foto de Chatwoot y las cifras de abajo no se saben. */
  conDato: boolean;
  /** Ya tienen un chat sin resolver en esa línea: solo se les suma la nota y la etiqueta. */
  conChatAbierto: number;
  /** De esos, con una asesora asignada. */
  conAsesora: number;
  /** Tienen chats en esa línea, todos resueltos: se les abre uno nuevo (la respuesta abriría otro igual). */
  soloResueltos: number;
  /** Sin chat en esa línea: se les crea. */
  sinChat: number;
}

/** `POST /api/carga-base/revisar`: sin teléfonos ni nombres. */
export interface ResumenCargaBase {
  lista: ResumenListaCampana;
  chatwoot: CrucesChatwootCargaBase;
  /** Chats nuevos que crearía la carga (sin chat abierto en la línea). Con `abiertas`, los que llegan a las asesoras. */
  chatsNuevos: number | null;
  /** Etiquetas de la columna «etiqueta», ya como etiquetas de Chatwoot, y filas que traen una que no vale. */
  etiquetas: string[];
  etiquetasInvalidas: number;
  /** Filas con nota propia (columna «nota»). */
  conNota: number;
  bandeja: string;
}

/** `POST /api/carga-base`. */
export interface IniciarCargaBaseEntrada {
  /** Nombre de la base (da la etiqueta `base-<slug>`). */
  nombre: string;
  contenido: string;
  bandeja?: string;
  modo?: ModoCargaBase;
  /** «Mensaje que se les envió»: con él, cada chat recibe la nota de campaña. */
  campana?: { nombre?: string; texto: string; fecha?: string } | null;
}

export const ESTADOS_CARGA_BASE = ['en_curso', 'pausada', 'terminada', 'cancelada'] as const;
export type EstadoCargaBase = (typeof ESTADOS_CARGA_BASE)[number];

/** Cifras de una carga (solo cifras: nunca un teléfono ni un nombre). */
export interface CifrasCargaBase {
  total: number;
  pendientes: number;
  hechas: number;
  fallidas: number;
  contactosCreados: number;
  chatsCreados: number;
  /** Chats que ya existían sin resolver: solo nota y etiqueta, sin tocar estado ni asignación. */
  chatsExistentes: number;
  notas: number;
  /** Notas que ya estaban (subir la misma lista otra vez no las repite). */
  notasRepetidas: number;
  leadsCreados: number;
}

export interface CargaBaseVista {
  id: string;
  nombre: string;
  etiqueta: string;
  bandeja: string;
  modo: ModoCargaBase;
  campana: { nombre: string; fecha: string; texto: string } | null;
  estado: EstadoCargaBase;
  /** Por qué espera ahora (Chatwoot pidió esperar, pausa por fallos…), o `null`. */
  espera: string | null;
  cifras: CifrasCargaBase;
  /** Filas por minuto medidas en la última vuelta (`null` si aún no hay). */
  ritmo: number | null;
  creadaPor: string | null;
  creadaEn: string;
  terminadaEn: string | null;
}
