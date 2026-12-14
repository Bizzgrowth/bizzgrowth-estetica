import { ZONA_HORARIA } from '../../nucleo/zona';
import { CalendarioZona } from '../../agenda/calendario';
import { interruptorDelPanelEncendido } from '../interruptores/estado';

/**
 * Reglas puras de los avisos de cita al cliente:
 * la confirmación al agendar y los recordatorios, **siempre con plantilla**.
 * Sin base de datos ni red: el servicio (`casos-confirmaciones.ts`) lee, llama
 * aquí y escribe.
 *
 * **Por qué siempre plantilla y no «texto libre si la ventana está abierta».**
 * Documentación de Meta sobre el envío de mensajes de WhatsApp:
 *
 * - Documentación de Meta (enviar mensajes): la ventana de atención son
 *   24 h desde el último mensaje de la persona, y «When the window closes, you
 *   can only send pre-approved template messages». Un recordatorio en texto
 *   libre a quien no escribió en las últimas 24 h falla en Meta, después de
 *   que Chatwoot lo aceptara (el CRM lo daba por enviado y lo contaba como
 *   intento: con tres, liberaba la cita).
 * - Documentación de Meta (precios): una plantilla «can be delivered at any
 *   time»; sirve dentro y fuera de la ventana.
 * - Saber si la ventana está abierta exige la hora del último mensaje de la
 *   cliente, que el CRM solo tiene en la memoria del proceso de la API
 *   (`sincronizador-chatwoot.ts`), no en el worker que manda los avisos; la
 *   ventana puede cerrarse entre la consulta y el envío, que Chatwoot hace en
 *   un trabajo aparte; y Meta avisa de que a veces no se puede responder
 *   dentro de la ventana (documentación de Meta, «Known issue»).
 * Coste: desde Meta cobra también la plantilla de utilidad
 *   enviada con la ventana abierta (documentación de precios de Meta). Con texto libre en
 *   la ventana se ahorraría solo ese caso (mensaje de servicio, 1.000 gratis al
 *   mes por número). Cada recordatorio entregado se cobra
 *   como utility: la tarifa de Colombia no está medida aquí (ESTIMACIÓN
 *   pendiente antes de encender).
 */

//*************************************************//
//****  Configuración                          ****//
//*************************************************//

/**
 * Interruptor de los recordatorios (48, 24 y 3 h antes) con
 * {@link PLANTILLA_RECORDATORIO_CITA}. **Apagado por defecto** (vacío,
 * `apagado` o cualquier otro valor): no se escribe a ningún cliente. Lo
 * enciende el operador cuando lo decide el ADMIN del negocio.
 */
export const INTERRUPTOR_RECORDATORIO_CITA = 'CRM_RECORDATORIO_CITA';

/**
 * Interruptor de la confirmación al agendar con
 * {@link PLANTILLA_CONFIRMACION_CITA}. **Apagado por defecto**, igual que el
 * de los recordatorios; son independientes.
 */
export const INTERRUPTOR_CONFIRMACION_CITA = 'CRM_CONFIRMACION_CITA';

/**
 * Plantillas UTILITY creadas en la WABA de una línea (
 * `PLANTILLAS-META/creadas-.json`). El nombre va en el código y no
 * en una variable de entorno porque el orden de las variables {{n}} que se
 * rellenan aquí es de esta versión: una `_v2` con otras variables es un
 * cambio de código. El conector comprueba en la bandeja que estén APROBADAS
 * y, si no, no escribe nada (`ErrorPlantillaChatwoot`).
 */
export const PLANTILLA_RECORDATORIO_CITA = 'recordatorio_cita_v1';
export const PLANTILLA_CONFIRMACION_CITA = 'confirmacion_cita_v1';
/** Idioma con el que se crearon las dos (`"language": "es"`). */
export const IDIOMA_PLANTILLAS_CITA = 'es';

/**
 * Cuerpo de cada plantilla, para el `content` que Chatwoot muestra en la
 * conversación (lo que recibe el cliente lo arma Meta con la plantilla
 * aprobada). El dueño del texto es la plantilla de Meta: una prueba compara
 * estas copias con lo que se le envió (`creadas-.json`).
 */
export const CUERPO_RECORDATORIO_CITA =
  'Hola {{1}}, te recordamos tu cita de asesoría en Negocio Ejemplo el {{2}} a las {{3}}.\n\n¿Nos confirmas que vienes? Si necesitas cambiarla, avísanos y te ayudamos a buscar otro horario.';
export const CUERPO_CONFIRMACION_CITA =
  'Hola {{1}}, tu cita de asesoría en Negocio Ejemplo quedó agendada para el {{2}} a las {{3}}.\n\nTe esperamos en {{4}}.\n\nSi necesitas cambiar el día o la hora, escríbenos por este mismo chat y te ayudamos.';

/**
 * El nombre del negocio tal como quedó escrito en el cuerpo aprobado de las dos plantillas `_v1` (no es una variable
 * {{n}}: Meta rechaza un parámetro de más). Lo que ve la conversación de Chatwoot lleva el nombre de la cuenta
 * ({@link conNombreDelNegocio}); para que el cliente lo reciba igual, la plantilla de la línea se crea con ese nombre
 * o, si cambia, con una versión nueva que lo lleve como variable.
 */
export const NOMBRE_EN_PLANTILLAS_CITA = 'Negocio Ejemplo';

/** El cuerpo con el nombre de la cuenta (`cuentas.nombre`) en lugar del de ejemplo. Sin nombre, queda como está. */
export function conNombreDelNegocio(texto: string, nombre: string | null | undefined): string {
  const limpio = enUnaLinea(nombre);
  return limpio ? texto.split(NOMBRE_EN_PLANTILLAS_CITA).join(limpio) : texto;
}

/**
 * Las dos plantillas dicen «cita de asesoría»: solo se mandan para citas de
 * tipo `asesoria`. Un servicio o un control no recibe ninguna hasta
 * que haya una plantilla que no lo diga.
 */
export const TIPO_CITA_CON_PLANTILLA = 'asesoria';

/**
 * Horas tras crear la cita en las que todavía se manda la confirmación. Cubre
 * un reinicio del worker o una caída corta de Chatwoot, y evita que encender
 * el interruptor le escriba «quedó agendada» a citas agendadas hace días.
 */
export const HORAS_VENTANA_CONFIRMACION = 2;

/**
 * Minutos que espera el primer recordatorio tras crear la cita o tras la
 * confirmación: la confirmación sale primero y no llegan dos mensajes
 * seguidos. Es el mismo espaciamiento que ya daba el trabajo de cada hora.
 */
export const MINUTOS_ESPERA_TRAS_CONFIRMACION = 60;

/**
 * Hora del negocio antes de la cual no sale ningún recordatorio. Dos decisiones
 * del equipo:
 *
 * - «Espera a las 7:00 a. m.»: ningún recordatorio, de ningún tipo, sale entre
 *   las 0:00 y las 6:59 del negocio. El de 48 h o el de 24 h que toque en ese
 *   rato (una cita creada de noche, o el trabajo que se pone al día tras una
 *   caída) sale en la primera pasada desde las 7:00. Se mira la hora de la
 *   pasada.
 * - «Saltarlo antes de las 7:00»: el de 3 h cuya hora prevista (3 h antes de
 *   la cita) cae antes de las 7:00 a. m. no se envía, ni entonces ni más tarde.
 *   Motivo dado: el cliente ya recibió el de 48 h y el de 24 h. En la
 *   práctica, una cita que empieza de 3:00 a 9:59 a. m. no recibe el de 3 h.
 *
 * La confirmación al agendar no es un recordatorio y no tiene franja: sale a
 * quien acaba de agendar, dentro de {@link HORAS_VENTANA_CONFIRMACION}.
 * Ver {@link caeAntesDeLaHoraMinima} y `casos-confirmaciones.ts` (`intentarAviso`).
 */
export const HORA_MINIMA_RECORDATORIOS = 7;

/**
 * Minutos que tienen que pasar desde que salió un recordatorio de una cita
 * para que salga el siguiente de esa misma cita (auditoría de la 
 * V-10: dos pasadas a la vez, la de cada hora y `POST /api/confirmaciones/procesar`,
 * no mandan dos recordatorios seguidos). Menos que la hora que separa dos
 * pasadas del trabajo programado (`15 * * * *`), para que una cita que entra
 * tarde siga recibiendo uno por pasada.
 */
export const MINUTOS_ENTRE_RECORDATORIOS = 30;

export interface OpcionesAvisosCita {
  recordatorio: boolean;
  confirmacion: boolean;
}

export const OPCIONES_AVISOS_CITA = Symbol('OpcionesAvisosCita');
export type RelojAvisosCita = () => Date;
export const RELOJ_AVISOS_CITA = Symbol('RelojAvisosCita');

/**
 * Los enciende el negocio en Campañas › Plantillas (interruptores `recordatorio_cita` y `confirmacion_cita`, 195); sus
 * variables quedan de freno. Se leen en cada uso: un cambio en el CRM no pide reiniciar nada.
 */
export function opcionesAvisosCitaDesdeEntorno(entorno: NodeJS.ProcessEnv = process.env): OpcionesAvisosCita {
  return {
    get recordatorio() {
      return interruptorDelPanelEncendido('recordatorio_cita', entorno);
    },
    get confirmacion() {
      return interruptorDelPanelEncendido('confirmacion_cita', entorno);
    },
  };
}

//*************************************************//
//****  Variables de la plantilla              ****//
//*************************************************//

const calendario = new CalendarioZona(ZONA_HORARIA);
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'] as const;
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'] as const;

/** «lunes 3 de noviembre», en hora del negocio (sin coma ni año, como el ejemplo aprobado). */
export function diaCita(inicio: Date): string {
  const p = calendario.partes(inicio);
  return `${DIAS[p.diaSemana]} ${p.dia} de ${MESES[p.mes - 1]}`;
}

/**
 * «10:00 a. m.», «3:05 p. m.», «12:30 p. m.», en hora del negocio. A mano y no
 * con `toLocaleString`, que mete espacios especiales (U+202F) según la versión
 * de ICU.
 */
export function horaCita(inicio: Date): string {
  const p = calendario.partes(inicio);
  const doce = p.hora % 12 === 0 ? 12 : p.hora % 12;
  return `${doce}:${String(p.minuto).padStart(2, '0')} ${p.hora < 12 ? 'a. m.' : 'p. m.'}`;
}

/** Meta no acepta saltos de línea, tabuladores ni más de cuatro espacios seguidos en un parámetro. */
function enUnaLinea(texto: string | null | undefined): string {
  return (texto ?? '').replace(/\s+/g, ' ').trim();
}

function comparable(texto: string): string {
  return texto.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/**
 * {{4}} de la confirmación: la dirección de «Inteligencia artificial › Datos
 * del negocio» (la misma que dice la IA: un solo dueño), con la
 * ciudad si se pasa y no la lleva ya. `null` sin dirección: la confirmación no
 * sale.
 */
export function direccionCita(direccion: string | null | undefined, ciudad: string | null | undefined): string | null {
  const calle = enUnaLinea(direccion);
  if (!calle) return null;
  const lugar = enUnaLinea(ciudad);
  if (!lugar || comparable(calle).includes(comparable(lugar))) return calle;
  return `${calle}, ${lugar}`;
}

/**
 * Las dos plantillas cierran la frase con un punto justo después de {{3}}
 * («a las {{3}}.») y la confirmación también después de {{4}} («en {{4}}.»).
 * Con «9:00 a. m.» el cliente leería «a las 9:00 a. m..». Cuando una
 * abreviatura cierra la frase, su punto hace de punto final: la variable va
 * sin el suyo y el texto queda «a las 9:00 a. m.».
 */
export function antesDePunto(valor: string): string {
  return valor.replace(/\.+$/, '');
}

/** {{1}} nombre, {{2}} día, {{3}} hora (sin su punto final: lo pone la plantilla). */
export function variablesRecordatorio(nombre: string, inicio: Date): [string, string, string] {
  return [nombre, diaCita(inicio), antesDePunto(horaCita(inicio))];
}

/** {{1}} nombre, {{2}} día, {{3}} hora y {{4}} dirección (las dos sin punto final: lo pone la plantilla). */
export function variablesConfirmacion(nombre: string, inicio: Date, direccion: string): [string, string, string, string] {
  return [nombre, diaCita(inicio), antesDePunto(horaCita(inicio)), antesDePunto(direccion)];
}

/** El cuerpo con {{n}} sustituido, para el `content` del mensaje en Chatwoot. */
export function cuerpoRelleno(cuerpo: string, valores: readonly string[]): string {
  return cuerpo.replace(/\{\{\s*(\d+)\s*\}\}/g, (entera, n: string) => valores[Number(n) - 1] ?? entera);
}

/**
 * `true` si `momento`, en hora del negocio, cae antes de las
 * {@link HORA_MINIMA_RECORDATORIOS}:00 (de 0:00 a 6:59). Se aplica a la hora
 * de la pasada («Espera a las 7:00 a. m.»: ningún recordatorio sale entonces)
 * y a la hora prevista del recordatorio de 3 h («Saltarlo antes de las 7:00»:
 * depende solo de la hora de la cita y da lo mismo en cada pasada).
 */
export function caeAntesDeLaHoraMinima(momento: Date): boolean {
  return calendario.partes(momento).hora < HORA_MINIMA_RECORDATORIOS;
}

//*************************************************//
//****  Respuestas con los botones             ****//
//*************************************************//

/** Botones de respuesta rápida de {@link PLANTILLA_RECORDATORIO_CITA}, tal como se crearon. */
export const BOTONES_RECORDATORIO_CITA = { confirma: 'Confirmo', pide_cambio: 'Necesito cambiarla' } as const;
export type RespuestaRecordatorio = keyof typeof BOTONES_RECORDATORIO_CITA;

function normalizarBoton(texto: string): string {
  return comparable(texto).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/**
 * Qué botón pulsó el cliente, por el texto que Chatwoot guarda (el del
 * botón). Solo coincidencia exacta, sin mayúsculas ni tildes: «confirmo que
 * no voy» no es «Confirmo». Quien llama exige además que el mensaje responda
 * a algo (`respondeA` o, si la respuesta abrió otra conversación, solo
 * `respondeAExterno`) y lo atribuye a un recordatorio enviado, así que
 * escribir «confirmo» suelto no cuenta. Qué hace cada botón:
 * `casos-confirmaciones.ts`, `registrarRespuestas`.
 */
export function respuestaBoton(texto: string | null | undefined): RespuestaRecordatorio | null {
  const limpio = normalizarBoton(texto ?? '');
  for (const [clave, boton] of Object.entries(BOTONES_RECORDATORIO_CITA) as [RespuestaRecordatorio, string][]) {
    if (limpio === normalizarBoton(boton)) return clave;
  }
  return null;
}
