import type { DetalleCampo } from './errores';
import { FORMATO_TITULO_ETIQUETA } from './etiquetas';

/**
 * (reuniones del 18 y, lista única filas 23, 24, 25 y 27): «la bandeja de las asesoras»
 * de Chatwoot configurada desde el CRM. El negocio elige qué listas ven las asesoras debajo de los filtros de Chatwoot
 * (con su número), cómo se llaman, qué explica cada una, en qué orden van, cuántos minutos son «sin responder», el orden
 * de la lista al entrar y si la ficha se abre sola. Chatwoot lo refleja por el script del panel (`botones-ia.js`).
 *
 * Lo comparten la API (`backend/src/modulos/bandeja-asesoras/`) y el panel
 * (`frontend-crm/src/app/paginas/panel/etiquetas/bandeja/`). Va con el permiso de «Etiquetas de Chatwoot»
 * (`etiqueta:administrar`): lo tienen la plataforma y los roles ADMIN y ETIQUETAS.
 *
 * Qué filtra cada lista lo define el CRM (no se escribe a mano): el negocio elige, no programa. Además de las del CRM,
 * puede añadir listas por cualquier etiqueta del catálogo (clave `etiqueta:<nombre>`).
 */

/** Cómo funciona cada lista en Chatwoot. */
export type TipoVistaBandeja =
  /** Una etiqueta: al tocarla, filtra la vista activa (Mías, «La lleva la IA», Todos…) sin soltarla. */
  | 'etiqueta'
  /** Varias condiciones: el número es de todas tus líneas y al tocarla se abre como carpeta de Chatwoot. */
  | 'carpeta'
  /** Las que esperan respuesta hace más de N minutos: al tocarla, la lista se ordena por la que más espera. */
  | 'espera';

/** Los órdenes nativos de Chatwoot que se ofrecen (ConversationFinder::SORT_OPTIONS de v4.17.1). */
export const ORDENES_BANDEJA = [
  { valor: 'last_activity_at_desc', nombre: 'Última actividad (el orden de Chatwoot)' },
  { valor: 'created_at_asc', nombre: 'Hora de llegada: la más antigua primero' },
  { valor: 'created_at_desc', nombre: 'Hora de llegada: la más nueva primero' },
  { valor: 'waiting_since_asc', nombre: 'Sin respuesta: la que más espera primero' },
] as const;
export type OrdenBandeja = (typeof ORDENES_BANDEJA)[number]['valor'];
export const ORDEN_BANDEJA_POR_DEFECTO: OrdenBandeja = 'last_activity_at_desc';

export const NOMBRE_VISTA_MAX = 40;
export const AYUDA_VISTA_MAX = 200;
export const MINUTOS_SIN_RESPONDER_MIN = 1;
export const MINUTOS_SIN_RESPONDER_MAX = 24 * 60;
/** Listas propias del negocio (por etiqueta), además de las del CRM. */
export const VISTAS_PROPIAS_MAX = 10;
/** Tope del total (las del CRM, una por etapa con etiqueta y las propias): una lista mal armada no puede crecer sin fin. */
export const VISTAS_BANDEJA_MAX = 40;
/** Prefijo de la clave de una lista propia: `etiqueta:promo-noviembre`. */
export const PREFIJO_VISTA_PROPIA = 'etiqueta:';
const FORMATO_CLAVE_BASE = /^[a-z][a-z0-9-]{1,39}$/;

/** Si las carpetas de Chatwoot se crean solas (interruptor `carpetas_bandeja`; `simular` solo lo pone el servidor). */
export type ModoCarpetasBandeja = 'apagado' | 'simular' | 'encendido';

/** Una lista de la bandeja como la ve y la edita el panel. */
export interface VistaBandeja {
  /** `sin-responder`, `agendo-ia`… o `etiqueta:<nombre>` en las propias. */
  clave: string;
  tipo: TipoVistaBandeja;
  /** Lo que lee la asesora en Chatwoot. */
  nombre: string;
  /** El (?) en Chatwoot: qué significa, en palabras del negocio. */
  ayuda: string;
  visible: boolean;
  /** Solo en `espera`: desde cuántos minutos sin respuesta cuenta. */
  minutos: number | null;
  /** La etiqueta de Chatwoot que filtra (`etiqueta`), o null. */
  etiqueta: string | null;
  /** Qué filtra, dicho por el CRM (no se edita). */
  queFiltra: string;
  /** Lo que propone el CRM, para «Volver a lo propuesto»; null en las propias. */
  propuesta: { nombre: string; ayuda: string; minutos: number | null } | null;
  /** Usa la temperatura: con la temperatura apagada en el CRM no se ve aunque esté marcada. */
  requiereTemperatura: boolean;
}

export interface EstadoBandeja {
  vistas: VistaBandeja[];
  orden: OrdenBandeja;
  fichaAbierta: boolean;
  /** La temperatura en Chatwoot encendida (interruptor `etiquetas_temperatura`). */
  temperatura: boolean;
  /** Las carpetas (`carpetas_bandeja`): las listas de varias condiciones solo se abren con las carpetas encendidas. */
  carpetas: ModoCarpetasBandeja;
  /** Los minutos del aviso a supervisión (interruptor `aviso_traspasos`), o null si está apagado. */
  avisoMinutos: number | null;
  /** Quién guardó por última vez (nombre visible) y cuándo; null = lo propuesto, nunca se guardó. */
  actualizado: { por: string | null; en: string } | null;
}

export interface EntradaVistaBandeja {
  clave: string;
  nombre: string;
  ayuda: string;
  visible: boolean;
  minutos?: number | null;
}

export interface EntradaBandeja {
  /** Todas las listas, en el orden en que se ven. */
  vistas: EntradaVistaBandeja[];
  orden: OrdenBandeja;
  fichaAbierta: boolean;
}

/** La etiqueta de una lista propia (`etiqueta:<nombre>`), o null si la clave no es de una propia. */
export function etiquetaDeVistaPropia(clave: string): string | null {
  if (!clave.startsWith(PREFIJO_VISTA_PROPIA)) return null;
  const etiqueta = clave.slice(PREFIJO_VISTA_PROPIA.length);
  return FORMATO_TITULO_ETIQUETA.test(etiqueta) ? etiqueta : null;
}

const texto = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : null);

/**
 * Normaliza y valida lo que llega del panel. No sabe qué claves trae el CRM: eso lo comprueba la API con su catálogo.
 * Dos listas visibles no pueden llamarse igual (en Chatwoot cada una es también una carpeta con ese nombre).
 */
export function validarEntradaBandeja(cuerpo: unknown): { valor: EntradaBandeja | null; detalles: DetalleCampo[] } {
  const detalles: DetalleCampo[] = [];
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
    return { valor: null, detalles: [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' }] };
  }
  const o = cuerpo as Record<string, unknown>;
  const orden = ORDENES_BANDEJA.find(x => x.valor === o['orden'])?.valor;
  if (!orden) detalles.push({ campo: 'orden', mensaje: 'Elige uno de los órdenes de la lista.' });
  if (typeof o['fichaAbierta'] !== 'boolean') detalles.push({ campo: 'fichaAbierta', mensaje: 'Debe ser sí o no.' });
  const crudas = o['vistas'];
  const vistas: EntradaVistaBandeja[] = [];
  if (!Array.isArray(crudas) || crudas.length === 0) {
    detalles.push({ campo: 'vistas', mensaje: 'Faltan las listas.' });
  } else if (crudas.length > VISTAS_BANDEJA_MAX) {
    detalles.push({ campo: 'vistas', mensaje: `Como máximo ${VISTAS_BANDEJA_MAX} listas.` });
  } else {
    const claves = new Set<string>();
    let propias = 0;
    crudas.forEach((cruda, i) => {
      const campo = (c: string) => `vistas.${i}.${c}`;
      if (!cruda || typeof cruda !== 'object' || Array.isArray(cruda)) {
        detalles.push({ campo: `vistas.${i}`, mensaje: 'Lista mal formada.' });
        return;
      }
      const v = cruda as Record<string, unknown>;
      const clave = typeof v['clave'] === 'string' ? v['clave'].trim() : '';
      const propia = clave.startsWith(PREFIJO_VISTA_PROPIA);
      if (propia ? etiquetaDeVistaPropia(clave) === null : !FORMATO_CLAVE_BASE.test(clave)) {
        detalles.push({ campo: campo('clave'), mensaje: 'Lista desconocida.' });
        return;
      }
      if (claves.has(clave)) {
        detalles.push({ campo: campo('clave'), mensaje: 'Esa lista está dos veces.' });
        return;
      }
      claves.add(clave);
      if (propia) propias += 1;
      const nombre = texto(v['nombre']) ?? '';
      if (!nombre) detalles.push({ campo: campo('nombre'), mensaje: 'Escribe el nombre que verán las asesoras.' });
      else if (nombre.length > NOMBRE_VISTA_MAX) detalles.push({ campo: campo('nombre'), mensaje: `Como máximo ${NOMBRE_VISTA_MAX} caracteres.` });
      const ayuda = texto(v['ayuda'] ?? '');
      if (ayuda === null) detalles.push({ campo: campo('ayuda'), mensaje: 'Debe ser texto.' });
      else if (ayuda.length > AYUDA_VISTA_MAX) detalles.push({ campo: campo('ayuda'), mensaje: `Como máximo ${AYUDA_VISTA_MAX} caracteres.` });
      if (typeof v['visible'] !== 'boolean') detalles.push({ campo: campo('visible'), mensaje: 'Debe ser sí o no.' });
      const m = v['minutos'];
      let minutos: number | null = null;
      if (m !== undefined && m !== null) {
        if (typeof m !== 'number' || !Number.isInteger(m) || m < MINUTOS_SIN_RESPONDER_MIN || m > MINUTOS_SIN_RESPONDER_MAX) {
          detalles.push({ campo: campo('minutos'), mensaje: `Un número entero de ${MINUTOS_SIN_RESPONDER_MIN} a ${MINUTOS_SIN_RESPONDER_MAX}.` });
        } else {
          minutos = m;
        }
      }
      vistas.push({ clave, nombre, ayuda: ayuda ?? '', visible: v['visible'] === true, minutos });
    });
    if (propias > VISTAS_PROPIAS_MAX) detalles.push({ campo: 'vistas', mensaje: `Como máximo ${VISTAS_PROPIAS_MAX} listas propias.` });
    const vistos = new Map<string, number>();
    vistas.forEach((v, i) => {
      if (!v.visible || !v.nombre) return;
      const k = v.nombre.toLocaleLowerCase('es');
      if (vistos.has(k)) detalles.push({ campo: `vistas.${i}.nombre`, mensaje: 'Ya hay otra lista visible con ese nombre.' });
      else vistos.set(k, i);
    });
  }
  if (detalles.length > 0 || !orden) return { valor: null, detalles };
  return { valor: { vistas, orden, fichaAbierta: o['fichaAbierta'] as boolean }, detalles: [] };
}
