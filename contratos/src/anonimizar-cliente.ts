/**
 * «Anonimizar cliente»: lo que comparten la API y el panel. La acción reservada es `cliente:anonimizar`.
 */

/** La palabra que hay que escribir para confirmar. Se compara sin mayúsculas ni espacios de más. */
export const PALABRA_ANONIMIZAR = 'ANONIMIZAR';

/** Largo del motivo, que queda en la auditoría. */
export const MOTIVO_ANONIMIZAR_MIN = 10;
export const MOTIVO_ANONIMIZAR_MAX = 500;

/** Cómo se ve un cliente anonimizada en el CRM. */
export const NOMBRES_ANONIMIZADA = 'Cliente';
export const APELLIDO_ANONIMIZADA = 'anonimizada';

/** ¿Escribió la palabra? */
export function confirmaAnonimizar(texto: unknown): boolean {
  return typeof texto === 'string' && texto.trim().toUpperCase() === PALABRA_ANONIMIZAR;
}

/** Lo que dice la ficha de un cliente ya anonimizada (va dentro de `ClienteVista`). */
export interface AnonimizacionClienteVista {
  /** ISO. */
  en: string;
  /** Contactos de Chatwoot que no se pudieron borrar: se reintentan o se borran a mano en Chatwoot. */
  chatwootPendientes: number[];
}

/** Cuántos de cada cosa: lo que se conserva sin datos personales y lo que se borra. */
export interface ConteoAnonimizar {
  pagos: number;
  comprobantes: number;
  ordenes: number;
  /** Todas sus citas: las pasadas y las canceladas (las que están por venir impiden anonimizar). */
  citas: number;
  /** Documentos de categorías negocios: son referencias externas y se conservan. */
  documentosReservados: number;
}

export interface BorradoAnonimizar {
  leads: number;
  /** Documentos no reservados que eran solo de ella (con su archivo). */
  documentos: number;
  cotizaciones: number;
  /** Tareas, llamadas registradas, encuestas, seguimientos, lista de espera y su lugar en los pipelines. */
  seguimientos: number;
}

/** `GET /clientes/:id/anonimizacion`: qué va a pasar, antes de confirmar. */
export interface VistaPreviaAnonimizar {
  clienteId: string;
  /** Ya anonimizada: la ficha lo dice y no se vuelve a hacer. */
  anonimizacion: AnonimizacionClienteVista | null;
  /** Lo que impide anonimizar hoy, en palabras (citas por venir). `null`: se puede. */
  bloqueo: string | null;
  conserva: ConteoAnonimizar;
  borra: BorradoAnonimizar;
  /** Chatwoot está conectado al CRM: sus contactos se borran. Si no, se dice y se hace a mano. */
  chatwootConectado: boolean;
}

/** Lo que pasó en Chatwoot al anonimizar (o al reintentar). */
export interface ResultadoChatwootAnonimizar {
  conectado: boolean;
  /** Contactos borrados con sus conversaciones. */
  borrados: number;
  /** Contactos que no se pudieron borrar (se les quitó el nombre, el teléfono y el correo si se pudo). */
  pendientes: number[];
}

/** `POST /clientes/:id/anonimizar` y `POST /clientes/:id/anonimizar/chatwoot`. */
export interface ResultadoAnonimizar {
  clienteId: string;
  anonimizacion: AnonimizacionClienteVista;
  conserva: ConteoAnonimizar;
  borra: BorradoAnonimizar;
  chatwoot: ResultadoChatwootAnonimizar;
}
