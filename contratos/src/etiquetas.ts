import type { DetalleCampo } from './errores';

/**
 * Catálogo de etiquetas de Chatwoot administrado desde el CRM
 * «Se requiere un permiso específico de Gestionar etiquetas, asignable por el administrador. La persona autorizada
 * podrá crear y eliminar etiquetas desde su propia cuenta»).
 *
 * Administrar el catálogo (crear o eliminar una etiqueta) va con `etiqueta:administrar` y vive en `/panel/etiquetas`.
 * Aplicar o quitar una etiqueta a una conversación sigue como hoy, en Chatwoot y en la ficha: no pasa por aquí.
 *
 * Lo comparten la API (`backend/src/modulos/etiquetas/`) y el panel (`frontend-crm/src/app/paginas/panel/etiquetas/`).
 */

/** El permiso. Lo tienen la plataforma admin/owner y los roles de negocio ADMIN y ETIQUETAS (migración 060). */
export const PERMISO_ETIQUETAS = 'etiqueta:administrar' as const;

/**
 * Formato del nombre al CREAR desde el CRM: minúsculas sin tildes, dígitos, «-» y «_», de 2 a 50 caracteres.
 *
 * Es un subconjunto de lo que admite Chatwoot 4.17.1 (leído en producción: `label.rb` pasa el título a
 * minúsculas y lo valida con `UNICODE_CHARACTER_NUMBER_HYPHEN_UNDERSCORE`, `lib/regex_helper.rb:9`,
 * `\A[\p{L}\p{N}]+[\p{L}\p{N}_-]+\z`; el panel exige al menos 2 caracteres y ningún espacio, `labels/validations.js`).
 * Más estricto a propósito: las acciones de etapa y las reglas por etiqueta del CRM solo aceptan
 * `^[a-z0-9][a-z0-9_-]{0,49}$` (CHECK de las migraciones 032 y 035). Una etiqueta con tilde o ñ existiría en Chatwoot
 * pero ninguna automatización del CRM podría usarla.
 */
export const FORMATO_TITULO_ETIQUETA = /^[a-z0-9][a-z0-9_-]{1,49}$/;
export const TITULO_ETIQUETA_MAX = 50;
/** Color en hexadecimal de 6 cifras, como lo guarda el selector de Chatwoot (`#1f93ff` por defecto, `label.rb`). */
export const FORMATO_COLOR_ETIQUETA = /^#[0-9a-fA-F]{6}$/;
/** Límite del CRM para la descripción (Chatwoot la guarda como `text`); la más larga de producción tenía 162. */
export const DESCRIPCION_ETIQUETA_MAX = 300;

/** Lo que se manda para crear una etiqueta. */
export interface EntradaEtiqueta {
  titulo: string;
  color: string;
  descripcion: string;
}

/** Normaliza y valida lo que llega del formulario o del cuerpo HTTP. El nombre se pasa a minúsculas, como Chatwoot. */
export function validarEntradaEtiqueta(cuerpo: unknown): { valor: EntradaEtiqueta | null; detalles: DetalleCampo[] } {
  const detalles: DetalleCampo[] = [];
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
    return { valor: null, detalles: [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' }] };
  }
  const origen = cuerpo as Record<string, unknown>;
  const titulo = typeof origen['titulo'] === 'string' ? origen['titulo'].trim().toLowerCase() : '';
  const mensajeTitulo = problemaTituloEtiqueta(titulo);
  if (mensajeTitulo) detalles.push({ campo: 'titulo', mensaje: mensajeTitulo });
  const color = typeof origen['color'] === 'string' ? origen['color'].trim() : '';
  if (!FORMATO_COLOR_ETIQUETA.test(color)) detalles.push({ campo: 'color', mensaje: 'Elige un color válido, por ejemplo #1F93FF.' });
  const bruta = origen['descripcion'];
  if (bruta !== undefined && bruta !== null && typeof bruta !== 'string') detalles.push({ campo: 'descripcion', mensaje: 'Debe ser texto.' });
  const descripcion = typeof bruta === 'string' ? bruta.trim() : '';
  if (descripcion.length > DESCRIPCION_ETIQUETA_MAX) {
    detalles.push({ campo: 'descripcion', mensaje: `Como máximo ${DESCRIPCION_ETIQUETA_MAX} caracteres.` });
  }
  if (detalles.length > 0) return { valor: null, detalles };
  return { valor: { titulo, color: color.toUpperCase(), descripcion }, detalles: [] };
}

/** Por qué no sirve un nombre (ya en minúsculas), o `null` si sirve. El panel lo usa mientras se escribe. */
export function problemaTituloEtiqueta(titulo: string): string | null {
  if (titulo === '') return 'Escribe el nombre de la etiqueta.';
  if (/\s/.test(titulo)) return 'Sin espacios: usa guiones (p. ej. «cita-confirmada»).';
  if (titulo.length < 2) return 'Al menos 2 caracteres.';
  if (titulo.length > TITULO_ETIQUETA_MAX) return `Como máximo ${TITULO_ETIQUETA_MAX} caracteres.`;
  if (!FORMATO_TITULO_ETIQUETA.test(titulo)) {
    return 'Solo letras sin tilde ni ñ, números, «-» y «_», empezando por letra o número (las automatizaciones del CRM no aceptan otras).';
  }
  return null;
}

/** Una etiqueta del catálogo de Chatwoot, como la ve el panel. */
export interface EtiquetaVista {
  /** Id de la etiqueta en Chatwoot. */
  id: number;
  titulo: string;
  color: string;
  descripcion: string;
  /**
   * Etiqueta del sistema: la escriben o la leen el CRM o el agente de IA por su nombre. No se puede eliminar desde
   * aquí; `motivos` dice quién la usa. `null` = se puede eliminar (después de ver dónde se usa).
   */
  sistema: { motivos: string[] } | null;
  /**
   * qué significa, en palabras del negocio, propuesto por el CRM para las etiquetas de comportamiento (las que
   * ponen la IA, el CRM o las asesoras). Se ofrece para la descripción si la etiqueta no tiene. `null` si no hay.
   */
  significadoPropuesto: string | null;
}

/** lo que se cambia de una etiqueta existente. El nombre no: lo usan por su nombre reglas, carpetas y la IA. */
export interface EdicionEtiqueta {
  color: string;
  descripcion: string;
}

/** Normaliza y valida el cambio de una etiqueta (mismas reglas de color y descripción que al crear). */
export function validarEdicionEtiqueta(cuerpo: unknown): { valor: EdicionEtiqueta | null; detalles: DetalleCampo[] } {
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
    return { valor: null, detalles: [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' }] };
  }
  const { valor, detalles } = validarEntradaEtiqueta({ ...(cuerpo as Record<string, unknown>), titulo: 'sin-cambio' });
  return valor ? { valor: { color: valor.color, descripcion: valor.descripcion }, detalles: [] } : { valor: null, detalles: detalles.filter(d => d.campo !== 'titulo') };
}

export interface ListaEtiquetas {
  items: EtiquetaVista[];
}

/** Dónde se usa una etiqueta. */
export type LugarUsoEtiqueta =
  | 'accion_etapa'
  | 'regla_etiqueta'
  | 'accion_encolada'
  | 'macro'
  | 'automatizacion'
  | 'carpeta';

export const NOMBRE_LUGAR_USO: Record<LugarUsoEtiqueta, string> = {
  accion_etapa: 'Acción de una etapa del pipeline (CRM)',
  regla_etiqueta: 'Regla «al añadirse la etiqueta» (CRM)',
  accion_encolada: 'Acciones del pipeline por ejecutar (CRM)',
  macro: 'Macro de Chatwoot',
  automatizacion: 'Regla de automatización de Chatwoot',
  carpeta: 'Carpeta de Chatwoot',
};

/** Un uso concreto. Sin datos de clientes: nombres de reglas, pipelines y etapas. */
export interface UsoEtiqueta {
  lugar: LugarUsoEtiqueta;
  /** Nombre de la regla, macro o carpeta. */
  nombre: string;
  /** Qué hace con la etiqueta y qué le pasaría al eliminarla. */
  efecto: string;
  /** Si está activa (`null` cuando no aplica, p. ej. una macro). */
  activa: boolean | null;
}

/** Lo que se enseña antes de eliminar (y lo que devuelve el 409 si se intenta sin confirmar). */
export interface UsosEtiqueta {
  etiqueta: EtiquetaVista;
  usos: UsoEtiqueta[];
  /** Conversaciones de Chatwoot que la llevan hoy: Chatwoot se la quita a todas al eliminarla. `null` = no se pudo contar. */
  conversaciones: number | null;
  /** Lo que la revisión no puede ver (p. ej. las carpetas personales de cada persona). */
  limites: string[];
  /** Lo que hay que mandar en `?confirmar=` para eliminarla: su nombre exacto. */
  confirmacion: string;
}

export interface EtiquetaEliminada {
  eliminada: true;
  titulo: string;
  usos: number;
}
