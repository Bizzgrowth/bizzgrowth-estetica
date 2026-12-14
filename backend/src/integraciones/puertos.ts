/**
 * Puertos de las integraciones externas (09-principios ).
 *
 * Mientras no hay credenciales de Meta ni de Mercado Pago, cada integración se define primero como interfaz y se
 * implementa con un conector de prueba. Cuando lleguen las credenciales, se
 * enchufa la implementación real al mismo puerto: la lógica de negocio, las
 * pantallas y los estados no cambian.
 *
 * Ningún caso de uso importa un cliente HTTP concreto; todos dependen de estas
 * interfaces. Eso es lo que hace que cambiar de proveedor sea reescribir un
 * conector y no el CRM.
 */

//*******************************//
//****  MENSAJERÍA (I10/I1)  ****//
//*******************************//

/**
 * Variables de una plantilla de WhatsApp (C16a): por posición (`['Ana',
 * 'asesoría']` → {{1}}, {{2}}) o por nombre (`{ nombre: 'Ana' }` para una
 * plantilla `parameter_format: NAMED`). Cuerpo y encabezado de texto.
 *
 * vivía solo en `integraciones/chatwoot.ts`; pasa al
 * puerto para que una campaña pueda rellenar {{n}} sin conocer el conector.
 */
export interface VariablesPlantilla {
  body?: readonly string[] | Readonly<Record<string, string>>;
  header?: readonly string[] | Readonly<Record<string, string>>;
}

export interface MensajeSaliente {
  /** Teléfono en E.164 (`+57…`). El conector encuentra o abre la conversación. */
  destinatario: string;
  /** Nombre con el que se crea el contacto si aún no existe en el canal. */
  nombre?: string;
  texto: string;
  /** Equipo que atenderá la respuesta del cliente. Solo con `conversacion` `abrir`. */
  equipo?: 'recepcion';
  /**
   * Qué hace el proveedor con la conversación antes de escribir (decisiones
   * del equipo):
   * - `abrir` (por defecto, como hasta hoy): la abre y la pasa a `equipo`; la
   *   respuesta la atiende una persona. Así salen los recordatorios de cita
   *   («Recepción») y el aviso al profesional.
   * - `como_esta`: ni la abre ni la asigna. Si estaba en `pending` con el bot,
   *   sigue así y a la respuesta contesta la IA; una conversación nueva nace
   *   como la crea el canal. Así salen las campañas («La IA») y la
   *   confirmación al agendar («Sigue con la IA»). No admite `equipo`.
   */
  conversacion?: 'abrir' | 'como_esta';
  /** Etiqueta para que el equipo filtre estos hilos en la bandeja. */
  etiqueta?: string;
  /** Plantilla aprobada, obligatoria fuera de la ventana de 24 h de Meta. */
  plantilla?: string;
  /**
   * Idioma exacto de la plantilla (`es`, `es_CO`…). Sin él, el conector elige
   * entre las aprobadas por los idiomas preferidos.
   */
  plantillaIdioma?: string;
  /** Variables {{n}} de la plantilla. */
  variables?: VariablesPlantilla;
  /**
   * Bandeja (canal) por la que sale, si no es la de siempre. Las campañas
   * salen por la bandeja de WhatsApp de la línea que se configura aparte
   *; sin ella, la del conector.
   */
  bandeja?: string;
  /** Referencia del CRM para poder cruzar la respuesta. */
  referencia: string;
}

export interface MensajeEnviado {
  /** Identificador del proveedor (`wamid` en WhatsApp). Sirve de idempotencia. */
  idExterno: string;
  estado: 'encolado' | 'enviado' | 'fallido';
  /** Conversación en la que quedó, si el proveedor la conoce. */
  conversacionId?: string;
}

/**
 * Por qué el proveedor no llegó a intentar el envío.
 *
 * - `configuracion`: falta una credencial o la bandeja; no se tocó el canal.
 * - `plantilla_no_aprobada`: la plantilla no existe en el canal o no está
 *   APROBADA por Meta.
 * - `plantilla_no_enviable`: existe y está aprobada, pero no se puede armar
 *   (falta una variable, encabezado multimedia, botón con parámetro, bandeja
 *   que no es de WhatsApp).
 */
export type MotivoEnvioNoIntentado = 'configuracion' | 'plantilla_no_aprobada' | 'plantilla_no_enviable';

/**
 * El proveedor falló **antes de escribir nada en el canal**: ni contacto, ni
 * conversación, ni mensaje. Quien envía puede devolver el envío a pendiente
 * sin riesgo de que la persona reciba dos mensajes, y debe detenerse: el
 * problema es del envío entero, no de un destinatario.
 *
 * Cualquier otro error significa «no se sabe si salió»: el envío queda
 * fallido y no se reintenta solo.
 */
export class ErrorEnvioNoIntentado extends Error {
  constructor(
    readonly motivo: MotivoEnvioNoIntentado,
    mensaje: string,
  ) {
    super(mensaje);
  }
}

/**
 * el proveedor pidió esperar (HTTP 429) antes de crear el mensaje. El
 * mensaje **no** se escribió (un 429 rechaza la petición entera): el envío
 * vuelve a pendiente y quien envía espera `esperaMs` (o lo que decida) antes
 * de seguir. No es un fallo de la persona ni cuenta para los fallos seguidos.
 */
export class ErrorProveedorSaturado extends Error {
  constructor(
    mensaje: string,
    readonly esperaMs: number | null,
  ) {
    super(mensaje);
  }
}

/** Canal de mensajería saliente (WhatsApp vía Chatwoot, I10). */
export interface ProveedorMensajeria {
  readonly nombre: string;
  disponible(): Promise<boolean>;
  enviar(mensaje: MensajeSaliente): Promise<MensajeEnviado>;
}

//*************************//
//****  PAGOS (I5)     ****//
//*************************//

export interface SolicitudPago {
  pagoId: string;
  montoCop: number;
  descripcion: string;
  /** Referencia externa: `external_reference` en Mercado Pago. */
  referencia: string;
}

export interface EnlacePago {
  idExterno: string;
  url: string;
  expiraEn: string | null;
}

/** Estado que reporta la pasarela. Nunca decide por sí solo si hay cupo. */
export type EstadoPagoExterno = 'pendiente' | 'aprobado' | 'rechazado' | 'reintegrado';

/**
 * Pasarela de pagos (Mercado Pago, I5).
 *
 * Que la pasarela diga «aprobado» **no confirma la cita**: un humano tiene que
 * validar el comprobante antes de reservar el cupo. Por eso
 * este puerto solo informa; la decisión vive en el CRM.
 */
export interface ProveedorPagos {
  readonly nombre: string;
  disponible(): Promise<boolean>;
  crearEnlace(solicitud: SolicitudPago): Promise<EnlacePago>;
  /**
   * El estado del cobro de una referencia (`SolicitudPago.referencia`, el id del pago en el CRM). Una referencia puede
   * tener varios intentos de pago en la pasarela; se responde con el que manda (uno aprobado, si lo hay).
   */
  consultarEstado(referencia: string): Promise<EstadoPagoExterno>;
}

//*********************************//
//****  Testigos de inyección  ****//
//*********************************//
// Las interfaces de TypeScript no existen en tiempo de ejecución, así que Nest
// necesita un símbolo para inyectarlas.

export const PROVEEDOR_MENSAJERIA = Symbol('ProveedorMensajeria');
export const PROVEEDOR_PAGOS = Symbol('ProveedorPagos');
