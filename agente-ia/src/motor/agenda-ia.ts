/**
 * (fase 2 de;.3): la agenda con el calendario propio de la IA en el CRM
 * (`contratos/src/agenda-ia.ts`,). Lo puro: qué franjas se ofrecen, cuál eligió el cliente y qué se le dice.
 * Las llamadas a la API (franjas, validar, apartar) las hace CasosTurno, que vuelve a decidir con su resultado.
 *
 * Con el calendario encendido (la API dice `activa`):
 * se ofrecen TRES franjas válidas («3 opciones de agenda óptimas para que
 *    elija»): la más pronta y, si las hay, otra en otra parte del día o en otro día, separadas al menos 2 h, en hora
 *    de la ciudad del negocio y en lenguaje humano (`tresOpciones`);
 *  · la que pida el cliente se valida (`validar`); si no vale, se explica según el motivo y se ofrecen alternativas;
 *  · al elegir, se aparta (`apartar`, idempotente por conversación + inicio) y pasa a contact center con la reserva:
 *    «Te aparto el cupo del <día> a las <hora> 🌸 Una asesora te confirma en breve.»;
 *  · `lleno` al apartar: las alternativas; `menos_de_margen` o `escalarAPersona`: a una persona, urgente.
 * Apagado (`agenda_apagada`) o si la API falla, la agenda de siempre (la asesora confirma), con C-10 y C-11.
 *
 * la IA agenda de principio a fin.
 *  · N1: la oferta de 3 horarios con texto fijo («Tengo estos tres espacios…»), etiqueta `ia-agendando` sin nota;
 *  · N2: la elección (también tras una pregunta en medio), una propuesta propia o solo el día y la parte del día;
 * N3: al apartar, en el mismo mensaje los datos de (nombre y documento);
 *  · N4: los datos en 1 o 2 mensajes, por código (nunca al modelo): «Solo me falta…»;
 *  · N5: `confirmar` en el CRM (sin los valores: solo qué partes dio) y «¡Listo! Tu asesoría quedó agendada…», a una
 *    asesora con `agendar-asesoria` para que la confirme. Si no se puede, a una asesora con `agenda-asesora`.
 * Vuelta atrás: `AGENTE_AGENDA_IA_CONFIRMA=apagado` (aparta y pasa a la asesora, como antes, con `agenda-asesora`).
 */
import {
  PARTES_REQUERIDAS_AGENDA_IA,
  type FranjaAgendaIa,
  type MotivoAgendaIa,
  type ParteDelPerfilAgendaIa,
  type RespuestaApartarAgendaIa,
  type RespuestaConfirmarAgendaIa,
  type RespuestaValidarAgendaIa,
} from '../comun/contratos';
import { DATOS_NEGOCIO } from './negocio';
import { deInstante, delDia, diaHumano, aLaHora, franjaHumana, relojAgenda } from './agenda-tiempo';
import { normalizar } from './salida';

/** Lo que CasosTurno trae del calendario para decidir otra vez (solo con la agenda de la IA encendida). */
export interface ResultadoAgendaIa {
  /** Las franjas válidas y con cupo (GET franjas), en orden cronológico. */
  franjas: FranjaAgendaIa[];
  /** El instante que pidió o eligió el cliente y lo que respondió el calendario. */
  pedida?: { inicio: string; validar: RespuestaValidarAgendaIa | null; apartar: RespuestaApartarAgendaIa | null } | null;
  /**
   * lo que respondió `confirmar` para la reserva apartada (la de antes o la de este turno), si se llamó: con la
   * hora apartada y los datos completos. `respuesta: null`: falló, venció el plazo o el CRM no tiene la ruta (404).
   */
  confirmar?: { reservaId: string; inicio: string; respuesta: RespuestaConfirmarAgendaIa | null } | null;
  /** la reserva anterior que se liberó en este turno porque cambió de hora (ya apartó la nueva). */
  liberada?: string | null;
  /**
   *: el calendario no respondió (o se apagó) a mitad de una agenda de la IA. El paso pasa a
   * una asesora con `agenda-asesora` y nota; nunca se queda solo con `ia-agendando`.
   */
  caida?: boolean;
}

/** Una franja ofrecida en este turno (`agenda_ia:ofrecida=<inicio>`): la respuesta siguiente puede elegirla. */
export const PREFIJO_OFRECIDA = 'agenda_ia:ofrecida=';
export const PREFIJO_RESERVA = 'agenda_ia:reserva=';
export const PREFIJO_INICIO = 'agenda_ia:inicio=';
export const FLAG_APARTADA = 'agenda_ia:apartada';
/** El cliente liberó (canceló) su cupo apartado con liberar_horario (la marca del turno). */
export const FLAG_LIBERADA_POR_ELLA = 'agenda_ia:liberada_por_ella';
/**
 * Medido en producción (conversación 3462): la IA liberó un cupo que ya había pasado al equipo para confirmarlo
 * y la única nota seguía diciendo «confírmalo». Con esta marca el turno deja la nota de la cancelación y quita
 * `agenda-asesora`, para que nadie confirme una cita cancelada.
 */
export const FLAG_LIBERADA_TRAS_ENTREGA = 'agenda_ia:liberada_tras_entrega';
/** El motivo de esa nota (una marca: la IA sigue atendiendo). */
export const MOTIVO_CUPO_LIBERADO = 'cupo_liberado';
/**
 * el servicio no tiene ningún cupo porque ninguno de sus profesionales tiene horario cargado en «Agenda» y la
 * negocio apagó «contarlo como disponible» («Reglas de la agenda de la IA»). La IA no inventa horarios: traspaso interno
 * con nota «sin horario cargado para <servicio>», sin anunciárselo al cliente.
 */
export const MOTIVO_SIN_HORARIO_PROFESIONALES = 'agenda_sin_horario_profesionales';
export const FLAG_SIN_HORARIO_PROFESIONALES = 'agenda:sin_horario_profesionales';
/** la nota interna del traspaso (sin datos del cliente). Pura. */
export function notaSinHorarioProfesionales(servicio: string, profesionales: readonly string[]): string {
  const quienes = profesionales.filter(Boolean).slice(0, 6).join(', ');
  return `Sin horario cargado para ${servicio}${quienes ? ` (profesionales sin horario en «Agenda»: ${quienes})` : ''}. La IA no le ofreció horarios: cárgalo en «Agenda» o escríbele con un día y una hora.`;
}
/**
 * `apartar` es idempotente por conversación + inicio y, al repetir la misma clave, el CRM devuelve
 * `ok: true` con el estado ACTUAL de la reserva. Si se liberó (caducó, la soltó la asesora o el agente), se rechazó o se
 * escaló, no hay cupo apartado: el agente no dice «Te aparto…» (`agenda_ia:no_apartada=<estado>`).
 */
export const PREFIJO_NO_APARTADA = 'agenda_ia:no_apartada=';
const ESTADOS_CON_CUPO: ReadonlySet<string> = new Set(['apartada', 'confirmada']);
/** ¿El cupo quedó de verdad apartado? `ok: true` con estado `apartada` o `confirmada`; cualquier otro estado, no. Pura. */
export function cupoApartado(ap: RespuestaApartarAgendaIa | null | undefined): boolean {
  return ap?.ok === true && ESTADOS_CON_CUPO.has(ap.estado);
}
/** La API del calendario falló: la agenda siguió como si estuviera apagada (la asesora confirma). */
export const FLAG_ERROR_AGENDA_IA = 'agenda_ia:error';
/** El calendario respondió `agenda_apagada` (para medir). */
export const FLAG_AGENDA_IA_APAGADA = 'agenda_ia:apagada';

/*
 * ───: la IA agenda de principio a fin ─────────────────────────────────────────────────────────
 */

/**
 * La IA está agendando: el motivo `agendar` de este turno es una marca con la etiqueta `ia-agendando` (no
 * `agendar-asesoria`) y sin nota para el equipo; la conversación sigue en `pending` (decidir.ts, `etiquetasDelPaso`).
 */
export const FLAG_IA_AGENDANDO = 'agenda_ia:agendando';
/** La etiqueta de Chatwoot mientras la IA agenda. */
export const ETIQUETA_IA_AGENDANDO = 'ia-agendando';
/** La etiqueta cuando la IA no puede cerrar y sigue una asesora (decisión 3). */
export const ETIQUETA_AGENDA_ASESORA = 'agenda-asesora';
/** La etiqueta, solo con la cita confirmada y los datos completos (decisión 3). */
export const ETIQUETA_AGENDAR_ASESORIA = 'agendar-asesoria';
/** El CRM confirmó la reserva (`confirmar` → `ok: true`): la cita quedó agendada. */
export const FLAG_IA_CONFIRMADA = 'agenda_ia:confirmada';
/** Lo que respondió `confirmar` (`ok`, `error` o el motivo de no confirmar), para medir. */
export const PREFIJO_CONFIRMAR = 'agenda_ia:confirmar=';
/**
 * Este turno pide los datos de (o los que faltan) con un texto del código: es una guarda (decidir.ts), el modelo
 * no lo redacta (su guía de la agenda dice «no pidas cédula»).
 */
export const FLAG_IA_PIDE_DATOS = 'agenda_ia:pide_datos';
/** (a): ya se le explicó para qué son los datos; si vuelve a negarse, a una asesora. */
export const FLAG_IA_EXPLICO_DATOS = 'agenda_ia:explico_datos';
/** La reserva que se liberó en este turno (cambio de hora): `agenda_ia:liberada=<id>`. */
export const PREFIJO_LIBERADA = 'agenda_ia:liberada=';
/** La reserva de antes ya no está apartada (caducó, se liberó o pasó la hora): desde aquí no hay reserva vigente. */
export const FLAG_SIN_RESERVA = 'agenda_ia:sin_reserva';
/**
 * Un traspaso por otro motivo (pide una persona, un pago…) con una reserva apartada sin confirmar: suma la etiqueta
 * `agenda-asesora` y la nota lo dice (decidir.ts, ADICIONALES).
 */
export const FLAG_RESERVA_PENDIENTE = 'agenda_ia:reserva_pendiente';
/** La clave de la petición de los datos (`agenda_pregunta:perfil_ia:<lo que falta>`): si da algo, cambia y la cuenta vuelve a 1. */
export const CLAVE_PIDE_DATOS_IA = 'perfil_ia';

/** `AGENTE_AGENDA_IA_CONFIRMA`: «encendido» (por defecto: la IA confirma) o «apagado» (aparta y pasa a la asesora). */
export type ModoAgendaIaConfirma = 'encendido' | 'apagado';

/**
 * `AGENTE_AGENDA_IA_CONFIRMA` («encendido» por defecto, vacío o ausente; o «apagado»). Un valor raro hace fallar el
 * arranque, como los demás interruptores. Apagado es la vuelta atrás que nombra («IA aparta, asesora confirma»). Puro.
 */
export function modoAgendaIaConfirma(entorno: Readonly<Record<string, string | undefined>>): ModoAgendaIaConfirma {
  const valor = (entorno['AGENTE_AGENDA_IA_CONFIRMA'] ?? '').trim().toLowerCase() || 'encendido';
  if (valor !== 'encendido' && valor !== 'apagado') throw new Error(`AGENTE_AGENDA_IA_CONFIRMA debe ser «encendido» o «apagado», no «${valor.slice(0, 20)}».`);
  return valor;
}

/** Cómo se pide cada parte requerida. */
const PIDE_PARTE: Readonly<Record<ParteDelPerfilAgendaIa, string>> = {
  nombre: 'tu nombre completo',
  documento: 'tu tipo y número de documento',
  fecha: 'tu fecha de nacimiento',
  correo: 'tu correo',
};
/** Cómo se nombra cada parte en la nota para la asesora (nunca su valor). */
const NOMBRE_PARTE: Readonly<Record<ParteDelPerfilAgendaIa, string>> = {
  nombre: 'nombre',
  documento: 'documento',
  fecha: 'fecha de nacimiento',
  correo: 'correo',
};

function enLista(partes: readonly string[]): string {
  return partes.length <= 1 ? (partes[0] ?? '') : `${partes.slice(0, -1).join(', ')} y ${partes.at(-1)}`;
}

/** Las partes requeridas que faltan (contrato: `PARTES_REQUERIDAS_AGENDA_IA`), en orden. Pura. */
export function faltanParaConfirmar(partes: readonly ParteDelPerfilAgendaIa[]): ParteDelPerfilAgendaIa[] {
  return PARTES_REQUERIDAS_AGENDA_IA.filter((p) => !partes.includes(p));
}

/**
 * En vivo B: de un documento a medias, qué falta. `tipo`: dio el número y falta el tipo («Carolina Pérez,
 * documento 52323819»); `numero`: dio el tipo y falta el número. Ausente: el documento entero.
 */
export interface DetalleDePeticion {
  documento?: 'tipo' | 'numero' | null;
}
/** Los tipos que se le ofrecen al pedir solo el tipo. */
export const TIPOS_QUE_SE_OFRECEN = 'cédula de ciudadanía, cédula de extranjería, pasaporte o PPT';
function pideParte(p: ParteDelPerfilAgendaIa, detalle: DetalleDePeticion): string {
  if (p === 'documento' && detalle.documento === 'tipo') return `tu tipo de documento (${TIPOS_QUE_SE_OFRECEN})`;
  if (p === 'documento' && detalle.documento === 'numero') return 'tu número de documento';
  return PIDE_PARTE[p];
}

/**
 * «tu nombre completo, tu tipo y número de documento». Pura.
 */
export function loQueSePide(faltan: readonly ParteDelPerfilAgendaIa[], falta = false, detalle: DetalleDePeticion = {}): string {
  return enLista(faltan.map((p) => pideParte(p, detalle)));
}

/** En vivo B: solo falta el tipo del documento (el número ya lo dio): se pregunta solo el tipo, con las opciones. */
function soloElTipo(faltan: readonly ParteDelPerfilAgendaIa[], detalle: DetalleDePeticion): boolean {
  return faltan.length === 1 && faltan[0] === 'documento' && detalle.documento === 'tipo';
}
/** En vivo B: «tu tipo de documento: ¿es cédula de ciudadanía, cédula de extranjería, pasaporte o PPT?». */
const PREGUNTA_TIPO = `tu tipo de documento: ¿es ${TIPOS_QUE_SE_OFRECEN}?`;

/** «nombre y documento» (para la nota; nunca los valores). Pura. */
export function partesLegiblesIa(partes: readonly ParteDelPerfilAgendaIa[]): string {
  return enLista(partes.map((p) => NOMBRE_PARTE[p]));
}

/** «el martes 3 de noviembre a las 9:00 a. m.», «mañana a las 3:00 p. m.». */
function cuandoEs(inicio: string, ahora: Date): string | null {
  const b = deInstante(inicio);
  return b ? `${diaHumano(b.fecha, ahora)} ${aLaHora(b.minutos)}` : null;
}

/**
 * N3 (texto del diseño): «Te separo el <día> a las <hora> 🌸 Para dejar la cita agendada a tu nombre, compárteme en un solo
 * mensaje tu nombre completo, tu tipo y número de documento.» Si ya dio alguna parte, «solo me falta
 * …». dice que la cita queda a nombre de quien escribe.
 */
export function textoApartadaPideDatos(inicio: string, faltan: readonly ParteDelPerfilAgendaIa[], ahora: Date = relojAgenda.ahora()): string {
  const cuando = cuandoEs(inicio, ahora);
  const separo = cuando ? `Te separo ${cuando} 🌸` : 'Te separo ese espacio 🌸';
  const pide = faltan.length >= PARTES_REQUERIDAS_AGENDA_IA.length
    ? `Para dejar la cita agendada a tu nombre, compárteme en un solo mensaje ${loQueSePide(faltan)}.`
    : `Para dejar la cita agendada a tu nombre, solo me falta ${loQueSePide(faltan, true)}.`;
  return `${separo} ${pide}`;
}

/** N4: dio una parte y falta otra: «¡Gracias! Solo me falta …». En vivo B: si solo falta el tipo, solo el tipo. */
export function textoFaltanDatos(faltan: readonly ParteDelPerfilAgendaIa[], detalle: DetalleDePeticion = {}): string {
  if (soloElTipo(faltan, detalle)) return `¡Gracias! Solo me falta ${PREGUNTA_TIPO}`;
  return `¡Gracias! Solo me falta ${loQueSePide(faltan, true, detalle)}.`;
}

/** N4: la petición otra vez, con otras palabras (no dio nada). En vivo B: si solo falta el tipo, solo el tipo. */
export function textoPideDatosOtraVez(faltan: readonly ParteDelPerfilAgendaIa[], detalle: DetalleDePeticion = {}): string {
  if (soloElTipo(faltan, detalle)) return `Para dejar tu cita agendada solo me falta ${PREGUNTA_TIPO}`;
  return `Para dejar tu cita agendada necesito ${loQueSePide(faltan, true, detalle)}. ¿Me ${faltan.length > 1 ? 'los' : 'lo'} compartes?`;
}

/**
 * En vivo A: dio su nombre sin el apellido («me llamo maria jose»). Antes no se reconocía y se le volvía a
 * pedir todo. `nombres`: el nombre leído (modo modelo, ya validado); sin él (modo reglas: el valor no se guarda), sin
 * nombrarla. Lo demás que falta va detrás. Pura.
 */
export function textoPideApellido(nombres: string | null, faltan: readonly ParteDelPerfilAgendaIa[], detalle: DetalleDePeticion = {}): string {
  const resto = faltan.filter((p) => p !== 'nombre');
  const gracias = nombres ? `Gracias, ${nombres}.` : '¡Gracias!';
  return `${gracias} ¿Me compartes también tu apellido${resto.length ? `, ${loQueSePide(resto, false, detalle)}` : ''}?`;
}

/** En vivo A: el mensaje de este turno trajo un dato nuevo y válido (la petición que sigue no cuenta para el tope). */
export const FLAG_IA_AVANCE_DATOS = 'agenda_ia:avance_datos';
/** En vivo B: la petición pregunta solo el tipo del documento (el número ya lo dio). */
export const FLAG_IA_PIDE_TIPO = 'agenda_ia:pide_tipo_documento';
/** En vivo C: la pregunta que desambigua entre ofrecidas iguales («la de las 9» con dos a las 9:00). */
export const FLAG_IA_DESAMBIGUA = 'agenda_ia:desambigua';
/** En vivo C: dio sus datos sin elegir el horario: se guardan y se vuelve a preguntar por las mismas ofrecidas. */
export const FLAG_IA_DATOS_SIN_ELEGIR = 'agenda_ia:datos_sin_elegir';

/**
 * (a): no quiere dar sus datos. La primera vez se le explica para qué sirven y se le ofrece una asesora, sin marcar
 * la agenda como lista; si vuelve a negarse, pasa a una asesora (MOTIVO_AGENDA_IA_SIN_DATOS, reglas.ts).
 */
export function textoExplicaDatos(faltan: readonly ParteDelPerfilAgendaIa[]): string {
  return `Entiendo 🌸 Te los pido solo para crear tu perfil y dejar tu cita agendada a tu nombre. Si prefieres no darlos por aquí, dímelo y lo resolvemos de otra forma. Para dejar tu cita agendada necesito ${loQueSePide(faltan, true)}. ¿Me ${faltan.length > 1 ? 'los' : 'lo'} compartes?`;
}

/** N5 (texto del diseño): «¡Listo! 🌸 Tu asesoría quedó agendada para el <día> a las <hora> en <dirección>…». */
export function textoConfirmada(inicio: string, ahora: Date = relojAgenda.ahora()): string {
  const cuando = cuandoEs(inicio, ahora);
  return `¡Listo! 🌸 Tu asesoría quedó agendada${cuando ? ` para ${cuando}` : ''} en la ${DATOS_NEGOCIO.direccion}. Te esperamos; si necesitas algo más, escríbenos por aquí.`;
}

/** `confirmar` falló o no se pudo: el cupo sigue separado y una asesora confirma la cita. */
export function textoSinConfirmar(inicio: string | null, ahora: Date = relojAgenda.ahora()): string {
  const b = inicio ? deInstante(inicio) : null;
  return b ? `¡Gracias! Tu espacio ${delDia(b.fecha, ahora)} ${aLaHora(b.minutos)} queda separado 🌸 La cita queda pendiente de confirmación del negocio.` : '¡Gracias! Tu espacio queda separado 🌸 La cita queda pendiente de confirmación del negocio.';
}

/** Sin los datos tras dos peticiones o no los quiso dar: la reserva sigue apartada y una asesora termina de agendar. */
export function textoSinDatosIa(inicio: string | null, ahora: Date = relojAgenda.ahora()): string {
  const b = inicio ? deInstante(inicio) : null;
  return b
    ? `Entiendo, sin problema 🌸 Tu espacio ${delDia(b.fecha, ahora)} ${aLaHora(b.minutos)} queda separado; quedó anotado para terminar de agendarlo.`
    : 'Entiendo, sin problema 🌸 Quedó anotado para terminar de agendar tu asesoría.';
}

/** La reserva caducó o se liberó y esa hora ya no está: lo que se le dice antes de las alternativas. */
export const TEXTO_RESERVA_CAIDA = 'Ese espacio ya no está disponible.';

/*
 * ───, la cita es para otra persona ────────────────────
 * Quien escribe no es quien se valora (la hija, la mamá, la hermana): la IA no le pregunta su edad ni confirma con sus
 * datos. Pasa a una asesora (`agenda-asesora`) con la reserva apartada, si la hay. El flag queda en el turno y vale para
 * toda esta agenda (casos-turno.ts, `agendaDeTurnos`).
 */
export const FLAG_OTRA_PERSONA = 'agenda_ia:otra_persona';
/** «Te dejo separado el cupo del <día>… una asesora te ayuda a terminar de agendarla con sus datos». */
export function textoOtraPersona(inicio: string | null, ahora: Date = relojAgenda.ahora()): string {
  const b = inicio ? deInstante(inicio) : null;
  const cupo = b ? `Te dejo separado el espacio ${delDia(b.fecha, ahora)} ${aLaHora(b.minutos).replace(/\.$/, '')}. ` : '';
  return `${cupo}Como la asesoría es para otra persona, quedó anotado para terminar de agendarla con sus datos 🌸`;
}

/*
 * ───, topes y preguntas antes de confirmar ──────────────────────────────────
 */

/**
 *: un tope duro de peticiones de los datos con la reserva apartada (la del cupo separado
 * cuenta); después, a una asesora.
 *
 * En vivo A: el tope de 3 contaba TODAS las peticiones, también las que respondían a un mensaje con un dato
 * nuevo («maria jose» → «perez» → «cc 52 123 456» pasaba a una asesora con «Entiendo, sin problema»). Ahora el tope de los
 * turnos SIN avance es TOPE_PETICIONES_SIN_AVANCE_IA (la del cupo cuenta como la primera); los turnos que traen un dato nuevo
 * y válido no cuentan. Este tope duro queda solo como red (nunca un bucle): los datos son pocos (nombre, apellido, tipo,
 * número, edad), así que con cada mensaje aportando uno se llega al resumen antes.
 */
export const TOPE_PETICIONES_DATOS_IA = 6;
/** En vivo A: peticiones de los datos SIN avance (la del cupo separado cuenta) antes de pasar a una asesora. */
export const TOPE_PETICIONES_SIN_AVANCE_IA = 2;

/*
 * ─── la confirmación es SIEMPRE explícita ──────
 * La IA nunca confirma en el mismo turno en que llegan datos, un día o una hora. Con la reserva apartada y los datos
 * completos envía un resumen fijo («Te confirmo tu asesoría para… ¿La dejo agendada? Responde sí para confirmar.») con
 * el inicio exacto en el flag; solo confirma en el turno siguiente si el mensaje entero es un «sí» corto, sin negación ni
 * espera, y la reserva vigente es la del resumen. Tras TOPE_RESUMENES_IA resúmenes sin «sí», a una asesora.
 */

/** El resumen de este turno pide confirmar la reserva de este inicio (`agenda_ia:pide_confirmar=<inicio>`). Es una guarda. */
export const FLAG_IA_PIDE_CONFIRMAR = 'agenda_ia:pide_confirmar';
export const PREFIJO_PIDE_CONFIRMAR = 'agenda_ia:pide_confirmar=';
/** La clave de la pregunta del resumen (`agenda_pregunta:confirmar_ia`). */
export const CLAVE_CONFIRMAR_IA = 'confirmar_ia';
/** Resúmenes sin «sí» antes de pasar a una asesora. */
export const TOPE_RESUMENES_IA = 2;

/** «Te confirmo tu asesoría para el <día> a las <hora> en <dirección>. ¿La dejo agendada a tu nombre? Responde sí para confirmar.» */
export function textoResumenConfirmar(inicio: string, ahora: Date = relojAgenda.ahora()): string {
  const cuando = cuandoEs(inicio, ahora);
  // el vocabulario de «para otra persona» nunca será completo. 
  //: dice que la cita queda a nombre de quien escribe.
  return `Te confirmo tu asesoría para ${cuando ?? 'ese horario'} en la ${DATOS_NEGOCIO.direccion}. ¿La dejo agendada a tu nombre? Responde sí para confirmar. Si la cita es para otra persona, avísame 🌸`;
}

/*
 * ─── los textos fijos del seguimiento de la agenda (turnos/seguimiento.ts) ───────────────────
 */
/** Tras la oferta de horarios, con alguno aún disponible. */
export const TEXTO_SEGUIMIENTO_OFERTA = '¿Pudiste ver los horarios? Si alguno te sirve, dime cuál y te lo separo 🌸';
/** Tras la oferta, si los horarios ofrecidos ya pasaron o están a menos de 2 h. */
export const TEXTO_SEGUIMIENTO_OFERTA_VENCIDA = 'Si quieres, te busco otros espacios para tu asesoría 🌸 ¿Te los muestro?';
/** horas en que caduca una reserva apartada y sin confirmar, las de siempre.: el agente usa las de «Reglas de la agenda de la IA» (`operacionNegocio().caducidadHoras`); esta es solo el valor inicial. */
export const CADUCIDAD_RESERVA_HORAS = 24;
/** Tras la petición de los datos: el cupo sigue separado y lo que falta. */
export function textoSeguimientoDatos(inicio: string | null, faltan: readonly ParteDelPerfilAgendaIa[], ahora: Date = relojAgenda.ahora()): string {
  const b = inicio ? deInstante(inicio) : null;
  const falta = faltan.length ? loQueSePide(faltan, true) : 'tus datos';
  // E2E del seguimiento (S2): sin afirmar que «sigue separado» (una persona pudo liberarlo).
  return `${b ? `Para dejar agendada tu asesoría ${delDia(b.fecha, ahora).replace(/^de /, 'de ')} ${aLaHora(b.minutos)}` : 'Para dejar agendada tu asesoría'} solo me falta ${falta} 🌸`;
}
/** Tras el resumen: el mismo «sí» confirma (el último turno sigue siendo el resumen con su PIDE_CONFIRMAR). */
export function textoSeguimientoResumen(inicio: string, ahora: Date = relojAgenda.ahora()): string {
  return `¿Te dejo agendada tu asesoría para ${cuandoEs(inicio, ahora) ?? 'ese horario'}? Responde sí para confirmar 🌸`;
}

/** A una negativa o una espera tras el resumen: no se confirma y la reserva sigue apartada (caduca sola). */
export const TEXTO_ESPERA_CONFIRMAR =
  'Listo, no la dejo agendada por ahora 🌸 Tu espacio queda separado unas horas; cuando quieras confirmarla o buscar otro horario, me escribes por aquí.';
/** El turno que respondió una negativa o una espera al resumen (texto fijo: es una guarda). */
export const FLAG_ESPERA_CONFIRMAR = 'agenda_ia:espera_confirmar';

/**
 * Un «sí» corto y entero («sí», «sí señora», «dale», «confirmo», «claro que sí»…), anclado al principio y al final
 *. Normalizado.
 */
// S3d: también «yes», «yeah», «yep», «sure» (y «yes please», «ok thanks»): en modo modelo la respuesta en
// inglés al resumen no confirmaba (iba al modelo, que no puede confirmar).
const AFIRMA =
  /^[^\w?¿]*(?:si+|sip|dale|ok|okay|listo|perfecto|claro|de una|confirmo|confirmala|confirmado|correcto|exacto|de acuerdo|hagale|me sirve|claro que si|yes|yeah|yep|sure)(?:[^\w?¿]+(?:si|claro|gracias|senora?|senorita|porfa|por favor|de una|dale|confirmala|confirmo|perfecto|listo|yes|please|thanks|thank you|ok|okay|sure))*[^\w?¿]*$/;
/** Una negación o una espera en cualquier parte del mensaje. Normalizado. */
// también «déjame ver», «déjame revisar mi agenda», «un momento», «ahorita te
// digo», «si me toca reprogramar», «nop», «tampoco», «tal vez».
const NIEGA_O_ESPERA =
  /\b(?:no|nop|nope|nel|tampoco|nunca|cancel\w*|espera\w*|esperame|despues|luego|pens\w*|consult\w*|aviso|decid\w*|si puedo|ya no|ahorita|te digo|te confirmo|otro dia|otra hora|mejor|momento|momentico|momentito|segundito|(?:dejame|dejeme) (?:ver|mirar|revisar)|revisar mi agenda|reviso|reprogram\w*|quiza\w*|talvez|tal vez|aunque)\b/;
/*
 * la afirmación también se reconoce POR PALABRAS, con
 * listas cerradas: sin «?» ni negación, espera o cambio, con al menos una palabra afirmativa y todas afirmativas o de
 * cortesía («sí, agéndala», «Sí señora, muchas gracias», «jajaja sí», «si está bien», «bueno, sí»). Y nunca confirma con las
 * dudas de producción («creo que sí», «sí pero…», «puedo…», «déjame ver»).
 */
/** Frases de dos o más palabras que cuentan como una sola («de acuerdo», «claro que sí», «por favor», «está bien»). */
const FRASES_DE_UNA_PALABRA: readonly [RegExp, string][] = [
  [/\bclaro que si+\b/g, ' si '],
  [/\bde acuerdo\b/g, ' deacuerdo '],
  [/\bme sirve\b/g, ' mesirve '],
  [/\bde una\b/g, ' deuna '],
  [/\bpor favor\b/g, ' porfavor '],
  [/\bpor supuesto\b/g, ' porsupuesto '],
  [/\besta bien\b/g, ' estabien '],
  [/\basi es\b/g, ' asies '],
];
/** Palabras afirmativas: al menos una tiene que estar. «bueno» no: solo, es ambiguo. */
const AFIRMATIVA =
  /^(?:si+|sip|sipi|ok|okk?|okay|okey|oki|okis|dale|listo|lista|perfecto|perfecta|claro|confirmo|confirmado|confirmada|confirmala|confirmela|confirmamela|vale|correcto|exacto|hagale|agendala|agendela|agendamela|agendalo|deacuerdo|mesirve|deuna|porsupuesto|obvio|afirmativo|asies|estabien)$/;
/** Palabras de cortesía que pueden acompañar a la afirmación (y nada más). */
const CORTESIA = /^(?:senora|senorita|senor|muchas|muchisimas|mil|gracias|porfa|porfis|porfavor|esta|bien|bueno|buenisimo|super|genial|excelente|muy|amable|pues|entonces|ya|(?:ja|je|ji|jo)+j?)$/;
/** Las dudas y los cambios de producción: en cualquier parte del mensaje, nunca confirma. */
const DUDA_O_CAMBIO =
  /\b(?:esper\w*|momento|momentico|momentito|segundito|despues|luego|ahorita|pens\w*|pienso|consult\w*|avis\w*|decid\w*|revis\w*|mir[ao]r?|miro|ver|veo|dejame|dejeme|pero|aunque|mejor|otro|otra|cambi\w*|reprogram\w*|mover|muevo|quiza\w*|talvez|tal vez|creo|supongo|segur[oa]|puedo|pueda|podria|toca|todavia|aun)\b/;
function afirmaPorPalabras(textoNormalizado: string): boolean {
  let t = ` ${textoNormalizado} `;
  for (const [frase, palabra] of FRASES_DE_UNA_PALABRA) t = t.replace(frase, palabra);
  const palabras = t.split(/[^a-zñ]+/).filter(Boolean);
  return palabras.some((p) => AFIRMATIVA.test(p)) && palabras.every((p) => AFIRMATIVA.test(p) || CORTESIA.test(p));
}
/**
 * E2E con el modelo real: «listo, ya lo pensé, sí quiero» tras la espera se tomaba como otra espera
 * («pens\w*»). «Ya lo pensé», «ya lo decidí», «ya me decidí», «ya lo consulté» dicen lo contrario: se quitan antes.
 */
const YA_DECIDIO = /\bya (?:lo |la |me )?(?:pense|pensamos|decidi|decidimos|consulte|consultamos|hable|hablamos|converse)\b/g;
/**
 * Un «sí» corto y entero («sí», «sí señora», «dale», «confirmo», «claro que sí»…), anclado al principio y al final
 *. 
 * (observación 1): nunca en forma de pregunta («¿sí?», «¿ok?», «¿confirmo?»). Normalizado.
 */
export function afirmaConfirmar(textoNormalizado: string): boolean {
  if (/[?¿]/.test(textoNormalizado)) return false;
  const sinDecidido = textoNormalizado.replace(YA_DECIDIO, ' ');
  if (NIEGA_O_ESPERA.test(sinDecidido) || DUDA_O_CAMBIO.test(sinDecidido)) return false;
  return AFIRMA.test(textoNormalizado) || afirmaPorPalabras(textoNormalizado);
}
/** ¿Dice que no o que espera («no», «déjame pensarlo», «después te confirmo», «cancélala»)? No «ya lo pensé». Normalizado. */
export function niegaOEspera(textoNormalizado: string): boolean {
  return NIEGA_O_ESPERA.test(textoNormalizado.replace(YA_DECIDIO, ' '));
}

/**: tras TOPE_PREGUNTAS_AGENDA ofertas seguidas sin elegir, a una asesora (`agenda-asesora`). */
export const FLAG_SIN_ELECCION = 'agenda_ia:sin_eleccion';
/** esta oferta respondió a un día, una franja o una hora nuevos (no cuenta para el tope). */
export const FLAG_AGENDA_IA_AFINA = 'agenda_ia:afina';
export const TEXTO_SIN_ELECCION = 'Entendido 🌸 Quedó anotado que buscas otro horario y lo estamos revisando.';
/** nombró una opción («la primera o la segunda») y no se supo cuál: las mismas ofrecidas otra vez. */
export const FLAG_OPCION_SIN_LEER = 'agenda_ia:opcion_sin_leer';
/**
 * lo que aportó el cliente en cada oferta (`agenda_ia:aporte=<fecha>|<parte>|<minutos>`). Una
 * oferta solo se libra del tope si lo aportado no se había dado antes en esa agenda.
 */
export const PREFIJO_APORTE = 'agenda_ia:aporte=';
/** ofertas por agenda como mucho; al llegar, a una asesora (`agenda-asesora` y nota), pase lo que pase. */
export const TOPE_OFERTAS_IA = 4;
/** el calendario no respondió a mitad de la agenda: a una asesora (`agenda-asesora` y nota). */
export const FLAG_AGENDA_IA_CAIDA = 'agenda_ia:caida';
export const TEXTO_AGENDA_IA_CAIDA = 'En este momento no puedo terminar de agendar por aquí 🌸 Quedó anotado lo que me contaste para tu asesoría.';

/** «Ninguno me sirve», «no puedo en esos horarios», «¿tienes otros?»: no le sirve lo ofrecido. Sobre el texto normalizado. */
const RECHAZA_LO_OFRECIDO =
  /\b(?:ningun[oa]s?|no me (?:sirve|sirven|queda|quedan|funciona|funcionan)|no puedo (?:en )?(?:esos?|esas?|ese|esa|ninguno|ninguna)|tienes? otr[oa]s?|hay otr[oa]s?|otr[oa]s? (?:horarios?|espacios?|opciones?|dias?|horas?|fechas?)|otro horario|otra hora|otro dia)\b/;
export function rechazaLoOfrecido(textoNormalizado: string): boolean {
  return RECHAZA_LO_OFRECIDO.test(textoNormalizado);
}

/** Separación mínima entre las franjas que se ofrecen. [SUPUESTO ] */
export const SEPARACION_FRANJAS_MIN = 120;

/** Cuántas franjas se ofrecen («3 opciones de agenda óptimas para que elija»; antes, dos). */
export const OPCIONES_AGENDA = 3;

/** Lo que se le dice al cliente por cada motivo (no es la explicación interna del contrato). */
export const TEXTO_MOTIVO_AGENDA_IA: Readonly<Record<MotivoAgendaIa, string>> = {
  agenda_apagada: 'En este momento no tengo la agenda disponible.',
  pasado: 'Esa hora ya pasó.',
  menos_de_margen: 'Para tan pronto no puedo apartarlo por aquí; quedó anotado.',
  // sin un horario escrito aquí (el de las asesorías es el del CRM y puede no coincidir). Fuera del
  // horario publicado o a una hora con minutos, `pasoConCalendario` da la explicación precisa (`explicacionFueraDeHorario`).
  fuera_de_horario: 'A esa hora no tengo espacio para asesorías.',
  dia_off: 'Ese día no tenemos atención.',
  festivo: 'Ese día es festivo y no atendemos.',
  cierre: 'Ese día el negocio está cerrado.',
  bloqueado: 'Ese horario no está disponible.',
  lleno: 'Ese horario ya está lleno.',
  fuera_de_horizonte: 'Por ahora solo puedo apartar citas para las próximas semanas.',
};

/** «manana» antes de las 12, «tarde» desde las 12 (como `franjasDe`). */
function parteDeMinutos(minutos: number): 'manana' | 'tarde' {
  return minutos < 12 * 60 ? 'manana' : 'tarde';
}

/**
 * Hasta OPCIONES_AGENDA franjas para que elija, en orden cronológico. La primera es la más pronta. Cada siguiente es la
 * más pronta que cumpla, por este orden de preferencia:
 *  1. otro día u otra parte del día (mañana/tarde) que todas las ya elegidas, y a SEPARACION_FRANJAS_MIN de ellas;
 *  2. solo la separación;
 *  3. la siguiente que quede.
 * Así, con agenda libre, sale «hoy a las 5 p. m., mañana a las 8 a. m. y mañana a las 12 m.» y no tres horas seguidas. Pura.
 */
export function tresOpciones(franjas: readonly FranjaAgendaIa[]): FranjaAgendaIa[] {
  const [primera] = franjas;
  if (!primera) return [];
  const elegidas: FranjaAgendaIa[] = [primera];
  const conTodas = (f: FranjaAgendaIa, regla: (a: { fecha: string; minutos: number }, b: { fecha: string; minutos: number }) => boolean): boolean => {
    const b = deInstante(f.inicio);
    return b !== null && elegidas.every((e) => {
      const a = deInstante(e.inicio);
      return a !== null && regla(a, b);
    });
  };
  const separada = (f: FranjaAgendaIa) => conTodas(f, (a, b) => a.fecha !== b.fecha || Math.abs(b.minutos - a.minutos) >= SEPARACION_FRANJAS_MIN);
  const variada = (f: FranjaAgendaIa) => conTodas(f, (a, b) => a.fecha !== b.fecha || parteDeMinutos(a.minutos) !== parteDeMinutos(b.minutos));
  while (elegidas.length < OPCIONES_AGENDA) {
    const resto = franjas.filter((f) => !elegidas.includes(f));
    const siguiente = resto.find((f) => variada(f) && separada(f)) ?? resto.find(separada) ?? resto[0];
    if (!siguiente) break;
    elegidas.push(siguiente);
  }
  return elegidas.sort((x, y) => Date.parse(x.inicio) - Date.parse(y.inicio));
}

/** Las franjas de una fecha (y de una parte del día, si la dijo: «en la mañana» antes de las 12, «en la tarde» después). */
export function franjasDe(franjas: readonly FranjaAgendaIa[], fecha: string | null, parte: 'manana' | 'tarde' | null = null): FranjaAgendaIa[] {
  const delDia = franjasDeLaParte(franjas, fecha, parte);
  // R9 (verificación en vivo: «entre semana en la tarde» recibió tres veces las 12:00 p. m.): las
  // 12:00 son el mediodía. «En la tarde» ofrece primero desde la 1:00 p. m.; el mediodía, solo si no hay nada más tarde.
  if (parte !== 'tarde') return delDia;
  const despuesDelMediodia = delDia.filter((f) => (deInstante(f.inicio)?.minutos ?? 0) >= 13 * 60);
  return despuesDelMediodia.length ? despuesDelMediodia : delDia;
}
function franjasDeLaParte(franjas: readonly FranjaAgendaIa[], fecha: string | null, parte: 'manana' | 'tarde' | null): FranjaAgendaIa[] {
  return franjas.filter((f) => {
    const b = deInstante(f.inicio);
    if (!b) return false;
    if (fecha && b.fecha !== fecha) return false;
    if (parte === 'manana' && b.minutos >= 12 * 60) return false;
    if (parte === 'tarde' && b.minutos < 12 * 60) return false;
    return true;
  });
}

/**
 * «en la mañana» / «en la tarde» en la hora que dijo, o `null`. («En horario de la tarde»): también «en la
 * mañanita», «en las tardes», «en horario de la tarde».
 */
export function parteDelDia(hora: string | null | undefined): 'manana' | 'tarde' | null {
  const t = normalizar(hora ?? '');
  if (/\bmanan(?:a|as|ita|itas)\b|\btemprano\b|\bprimera hora\b|\bmorning\b/.test(t)) return 'manana';
  if (/\btard(?:e|es|ecita|ecitas)\b|\btade\b|\bdespues del almuerzo\b|\bafternoon\b/.test(t)) return 'tarde';
  return null;
}

/**
 * (punto 7): «después de las 4», «desde las 3», «a partir de las 2» (desde) y «antes de las 11» (hasta), en
 * minutos del negocio; las horas de 1 a 7 sin «am» son de la tarde (como resolverHora). `null` si no dice un rango. Pura.
 */
export function rangoDeHora(hora: string | null | undefined): { desde: number | null; hasta: number | null } | null {
  const t = normalizar(hora ?? '').replace(/\b([ap])\.? ?m\.?(?=\s|$|[,.!?])/g, '$1m');
  const aMinutos = (h: string, sufijo: string | undefined) => {
    let n = Number(h);
    if (sufijo === 'pm' && n < 12) n += 12;
    else if (!sufijo && n >= 1 && n <= 7) n += 12;
    return n >= 0 && n <= 23 ? n * 60 : null;
  };
  // «entre 2 y 4» (desde y hasta) y «hasta las 11».
  const entre = /\bentre (?:las )?(\d{1,2})(?:[:.]\d{2})? ?(am|pm)? (?:y|a) (?:las )?(\d{1,2})(?:[:.]\d{2})? ?(am|pm)?\b/.exec(t);
  if (entre) return { desde: aMinutos(entre[1]!, entre[2] ?? entre[4]), hasta: aMinutos(entre[3]!, entre[4]) };
  const desde = /\b(?:despues|luego|desde|a partir) de las? (\d{1,2})(?:[:.]\d{2})? ?(am|pm)?\b|\bdesde las? (\d{1,2})(?:[:.]\d{2})? ?(am|pm)?\b/.exec(t);
  const hasta = /\b(?:antes de|hasta) (?:las? )?(\d{1,2})(?:[:.]\d{2})? ?(am|pm)?\b/.exec(t);
  if (!desde && !hasta) return null;
  return {
    desde: desde ? aMinutos(desde[1] ?? desde[3]!, desde[2] ?? desde[4]) : null,
    hasta: hasta ? aMinutos(hasta[1]!, hasta[2]) : null,
  };
}

/** Las franjas dentro del rango (el inicio desde `desde` y antes de `hasta`). Pura. */
export function franjasEnRango(franjas: readonly FranjaAgendaIa[], rango: { desde: number | null; hasta: number | null } | null): FranjaAgendaIa[] {
  if (!rango) return [...franjas];
  return franjas.filter((f) => {
    const b = deInstante(f.inicio);
    if (!b) return false;
    return (rango.desde === null || b.minutos >= rango.desde) && (rango.hasta === null || b.minutos < rango.hasta);
  });
}

/**
 * «- El martes 3 de noviembre a las 9:00 a. m.». (e2e con el modelo real, punto 11): «hoy» y «mañana» llevan
 * también el día de la semana y la fecha («- Mañana (viernes 13 de noviembre) a las 12:00 p. m.»), para que ni el cliente
 * ni el modelo confundan «mañana» con otro día.
 */
function lista(franjas: readonly FranjaAgendaIa[], ahora: Date): string {
  return franjas.map((f) => {
    const b = deInstante(f.inicio);
    if (!b) return `- ${f.inicio}`;
    const rel = diaHumano(b.fecha, ahora);
    const dia = rel === 'hoy' || rel === 'mañana' ? `${rel} (${diaHumano(b.fecha, new Date(0)).replace(/^el /, '')})` : rel;
    const h = `${dia} ${aLaHora(b.minutos)}`;
    return `- ${h.charAt(0).toUpperCase()}${h.slice(1)}`;
  }).join('\n');
}

/** (punto 11): lo que niega la disponibilidad («no tengo espacios», «no hay cupos», «sin disponibilidad»). */
const NIEGA_DISPONIBILIDAD =
  /\bno (?:tengo|tenemos|hay|habria|queda|quedan|encuentro|encontre|me quedan|nos quedan)\b[^.?!\n]{0,40}\b(?:espacios?|cupos?|disponibilidad|citas?|horarios?|agenda|turnos?)\b|\bsin (?:espacios?|cupos?|disponibilidad)\b|\bno (?:esta|estan) disponibles?\b|\bya no (?:hay|tengo|quedan?)\b|\b(?:esta|estan) (?:llen[oa]s?|ocupad[oa]s?)\b/;
const DIAS_SEMANA_RE = /\b(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo|hoy|manana|pasado manana)\b/g;
const FECHA_RE = /\b\d{1,2} de (?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)\b/g;
/**
 * (punto 11, e2e con el modelo real: «Para el viernes en la tarde no tengo espacios, pero tengo estos para
 * mañana…» cuando mañana ERA el viernes): lo redactado en un turno de oferta no puede decir que no hay disponibilidad si el
 * texto del código no lo dice, ni nombrar un día o una fecha que el código no nombra. Puro, sobre los textos sin normalizar.
 */
export function ofertaInventa(redactado: string, delCodigo: string): boolean {
  const r = normalizar(redactado);
  const c = normalizar(delCodigo);
  if (NIEGA_DISPONIBILIDAD.test(r) && !NIEGA_DISPONIBILIDAD.test(c)) return true;
  const enCodigo = new Set([...(c.match(DIAS_SEMANA_RE) ?? []), ...(c.match(FECHA_RE) ?? [])]);
  // Un texto del código sin días (solo en pruebas) no permite comparar.
  if (!enCodigo.size) return false;
  // «mañana en la mañana»: «mañana» como parte del día no es un día.
  const sinFranja = r.replace(/\b(?:en|por|de|a) la manana\b|\bmananas\b/g, ' ');
  return [...(sinFranja.match(DIAS_SEMANA_RE) ?? []), ...(sinFranja.match(FECHA_RE) ?? [])].some((d) => !enCodigo.has(d));
}

/**
 * Ofrecer las franjas. (texto fijo del diseño): «Tengo estos tres espacios para tu asesoría: … ¿Cuál prefieres?»
 * (con dos, «estos dos espacios»; con una, «este espacio… ¿Te queda bien?»).
 */
export function textoOfrecer(franjas: readonly FranjaAgendaIa[], ahora: Date = relojAgenda.ahora(), entrada: string | null = null, otraPersona = false): string {
  const para = otraPersona ? 'su asesoría' : 'tu asesoría';
  const intro = franjas.length >= 3 ? `Tengo estos tres espacios para ${para}:` : franjas.length === 2 ? `Tengo estos dos espacios para ${para}:` : `Tengo este espacio para ${para}:`;
  const pregunta = franjas.length > 1 ? '¿Cuál prefieres?' : '¿Te queda bien?';
  // (punto 16): para otra persona, al elegir una asesora ayuda con sus datos (sin políticas inventadas).
  // sin anunciar el traspaso.: tampoco «quedan anotados sus datos», que aún no dio: lo que pasa al elegir
  // (`textoOtraPersona`: queda anotado para terminar de agendarla con sus datos).
  const cierre = otraPersona ? `${pregunta} Con el que elijas, queda anotado para terminar de agendarla con sus datos 🌸` : pregunta;
  return [entrada ? `${entrada} ${intro}` : intro, lista(franjas, ahora), cierre].join('\n\n');
}

/**
 * R4c (en vivo): a un «sí» con VARIAS ofrecidas (ambiguo), la pregunta corta «¿Cuál de los tres? 🌸» (o «de los
 * dos»), con las mismas franjas debajo para que pueda elegir sin subir en el chat.
 */
export function textoCualDeLasOfrecidas(franjas: readonly FranjaAgendaIa[], ahora: Date = relojAgenda.ahora()): string {
  const cuantas = franjas.length === 2 ? 'los dos' : franjas.length === 3 ? 'los tres' : 'estos';
  return [`¿Cuál de ${cuantas}? 🌸`, lista(franjas, ahora)].join('\n\n');
}

/** R4c: el «sí» ambiguo con varias ofrecidas recibió «¿Cuál de los tres?» (la oferta sigue en pie). */
export const FLAG_IA_SI_AMBIGUO = 'agenda_ia:si_ambiguo';

/**
 * R4c: las franjas que se le habían ofrecido y no eligió, en el traspaso por no elegir (`agenda_ia:no_eligio=<inicio>`), solo
 * para la nota (otro prefijo que `agenda_ia:ofrecida=`: no cuentan como una oferta vigente).
 */
export const PREFIJO_NO_ELIGIO = 'agenda_ia:no_eligio=';

/** R4c: una franja para la nota del equipo, con la fecha completa («el martes 27 de octubre a las 12:00 p. m.»). Pura. */
export function franjaParaLaNota(inicio: string): string {
  const b = deInstante(inicio);
  return b ? `${diaHumano(b.fecha, new Date(0))} ${aLaHora(b.minutos)}` : inicio;
}

/** a un «sí» sin elegir tras la oferta, las mismas franjas: «¿Cuál de estos prefieres? 🌸 …». */
export function textoCualPrefieres(franjas: readonly FranjaAgendaIa[], ahora: Date = relojAgenda.ahora()): string {
  return ['¿Cuál de estos prefieres? 🌸', lista(franjas, ahora)].join('\n\n');
}

/**
 * (punto 17): el texto del código explica por qué no se puede lo pedido (el motivo, la reserva caída o «ese día
 * no tengo espacios»): el modelo no lo redacta (se perdía la explicación).
 */
export function ofertaConExplicacion(textoDelCodigo: string): boolean {
  return (
    [...Object.values(TEXTO_MOTIVO_AGENDA_IA), TEXTO_RESERVA_CAIDA].some((m) => textoDelCodigo.includes(m)) ||
    // R4c: también «¿Cuál de los tres?» (el «sí» ambiguo con varias ofrecidas).
    /no tengo espacios disponibles|no tenemos atención|¿Cuál de estos prefieres\?|^¿Cuál de (?:los dos|los tres|estos)\?/.test(textoDelCodigo) ||
    // En vivo C: la pregunta que desambigua (y la que sigue a los datos sin elegir) sale con el texto del código.
    /^(?:¡Gracias! )?¿La del? /.test(textoDelCodigo)
  );
}
/*
 * con la mención de un pariente y sin un «para mí» claro, antes de pedir los datos
 * (o del resumen) se pregunta UNA vez para quién es la asesoría. «Para mí» sigue; cualquier otra respuesta, a una asesora.
 */
export const FLAG_MENCIONA_PARIENTE = 'agenda_ia:menciona_pariente';
export const FLAG_PARA_MI = 'agenda_ia:para_mi';
export const FLAG_PREGUNTA_PARA_QUIEN = 'agenda_ia:pregunta_para_quien';
export const CLAVE_PARA_QUIEN = 'para_quien';
export const TEXTO_PARA_QUIEN = '¿La asesoría es para ti o para otra persona? 🌸';
/** con los datos como respuesta y sin la edad en primera persona: ¿son suyos? (una vez). */
export const FLAG_MENCIONA_OTRO = 'agenda_ia:menciona_otro';
/** en esta agenda dijo que la cita es de un pariente («la asesoría es de mi mamá»). */
export const FLAG_CITA_DE_PARIENTE = 'agenda_ia:cita_de_pariente';
export const FLAG_PREGUNTA_DATOS_TUYOS = 'agenda_ia:pregunta_datos_tuyos';
export const CLAVE_DATOS_TUYOS = 'datos_tuyos';
/** la misma pregunta cuando lo que dio fue SOLO un nombre (datos en partes). */
export const CLAVE_DATOS_TUYOS_PARCIAL = 'datos_tuyos_parcial';
export const TEXTO_DATOS_TUYOS = '¿Esos datos son tuyos? 🌸';
/** el cierre de otra respuesta cuando ya hay horarios ofrecidos (falta elegir). */
export const TEXTO_CUAL_DE_LOS_HORARIOS = '¿Cuál de los horarios prefieres? 🌸';
/** «Te separo el <día> a las <hora> 🌸 ¿La asesoría es para ti o para otra persona?» */
export function textoApartadaParaQuien(inicio: string, ahora: Date = relojAgenda.ahora()): string {
  const b = deInstante(inicio);
  return b ? `Te separo ${delDia(b.fecha, ahora).replace(/^de /, '').replace(/^del /, 'el ')} ${aLaHora(b.minutos)} 🌸 ¿La asesoría es para ti o para otra persona?` : TEXTO_PARA_QUIEN;
}

/** al pasar sin saber para quién es: texto neutro (no «como es para otra persona»). */
export function textoAsesoraNeutra(inicio: string | null, ahora: Date = relojAgenda.ahora()): string {
  const b = inicio ? deInstante(inicio) : null;
  const cupo = b ? `Te dejo separado el espacio ${delDia(b.fecha, ahora)} ${aLaHora(b.minutos).replace(/\.$/, '')}. ` : '';
  return `${cupo}Quedó anotado para terminar de agendar 🌸`;
}
/** varias citas («para mí y mi hija»): una asesora las coordina; la reserva sigue separada. */
export function textoVariasIa(inicio: string | null, ahora: Date = relojAgenda.ahora()): string {
  const b = inicio ? deInstante(inicio) : null;
  const cupo = b ? ` Tu espacio ${delDia(b.fecha, ahora)} ${aLaHora(b.minutos).replace(/\.$/, '')} queda separado.` : '';
  return `Con gusto 🌸 Como son varias citas, quedó anotado y estamos coordinándolas.${cupo}`;
}
export const FLAG_VARIAS_IA = 'agenda_ia:varias_personas';
/** El mensaje dijo «para mí y mi hija» / «para las dos» (por turno; no es una guarda). */
export const FLAG_MENCIONA_VARIAS = 'agenda_ia:menciona_varias';

/** Punto 16: la oferta para otra persona sale con el texto del código (es una guarda). */
export const FLAG_OFERTA_OTRA_PERSONA = 'agenda_ia:oferta_otra_persona';

/**
 * (verificador de la oferta, agente-llm.ts): ¿nombra el texto esta franja, con su hora y su día? La hora como
 * «9:00», «9 a. m.», «las 9» o «09:00»; el día como «hoy», «mañana», el día de la semana o el número del día. Pura.
 */
export function nombraLaFranja(texto: string, inicio: string, ahora: Date = relojAgenda.ahora()): boolean {
  const b = deInstante(inicio);
  if (!b) return true;
  const t = normalizar(texto).replace(/\b([ap])\.? ?m\.?/g, '$1m');
  const h = Math.floor(b.minutos / 60);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const mm = String(b.minutos % 60).padStart(2, '0');
  const sufijo = h < 12 ? 'am' : 'pm';
  const hora = new RegExp(
    [
      String.raw`\b0?${h12}:${mm}\b`,
      String.raw`\b${h}:${mm}\b`,
      ...(mm === '00' ? [String.raw`\b${h12} ?${sufijo}\b`, String.raw`\blas? ${h12}\b(?![:.]\d)`] : [String.raw`\b${h12}[.]${mm}\b`]),
    ].join('|'),
  ).test(t);
  if (!hora) return false;
  const dia = normalizar(diaHumano(b.fecha, ahora));
  if (dia === 'hoy' || dia === 'manana') return new RegExp(String.raw`\b${dia}\b`).test(t) || new RegExp(String.raw`\b${Number(b.fecha.slice(8, 10))}\b`).test(t);
  const semana = /^el (\S+)/.exec(dia)?.[1] ?? '';
  return (semana !== '' && new RegExp(String.raw`\b${semana}\b`).test(t)) || new RegExp(String.raw`\b${Number(b.fecha.slice(8, 10))}\b`).test(t);
}

/** El cupo apartado (texto del encargo): «Te aparto el cupo del <día> a las <hora> 🌸 Una asesora te confirma en breve.» */
export function textoApartada(inicio: string, ahora: Date = relojAgenda.ahora()): string {
  const b = deInstante(inicio);
  if (!b) return 'Te aparto el cupo 🌸 La cita queda pendiente de confirmación del negocio.';
  return `Te aparto el cupo ${delDia(b.fecha, ahora)} ${aLaHora(b.minutos)} 🌸 La cita queda pendiente de confirmación del negocio.`;
}

/** Lo que no se pudo y las alternativas: «Ese horario ya está lleno. Te puedo ofrecer: … ¿Cuál te queda mejor?». */
export function textoAlternativas(motivo: MotivoAgendaIa | null, alternativas: readonly FranjaAgendaIa[], ahora: Date = relojAgenda.ahora(), otra: string | null = null): string {
  const explicacion = otra ?? (motivo ? TEXTO_MOTIVO_AGENDA_IA[motivo] : 'Ese horario no está disponible.');
  const pregunta = alternativas.length > 1 ? '¿Cuál te queda mejor?' : '¿Te queda bien?';
  return [`${explicacion} Te puedo ofrecer:`, lista(alternativas, ahora), pregunta].join('\n\n');
}

/** Sin franjas que ofrecer: a una persona para buscarle un espacio. */
export const TEXTO_SIN_FRANJAS = 'En este momento no tengo espacios disponibles en la agenda 🌸 Quedó anotado que quieres tu asesoría.';

const PRIMERA = /\b(?:la primera|el primero|primera opcion|opcion (?:1|uno|una)|(?:la )?(?:numero|#) ?(?:1|uno)|la (?:1|uno)|1ra|first)\b|^\W*(?:1|uno|primera|primero)\W*$/;
const SEGUNDA = /\b(?:la segunda|el segundo|segunda opcion|opcion (?:2|dos)|(?:la )?(?:numero|#) ?(?:2|dos)|la (?:2|dos)|2da|second)\b|^\W*(?:2|dos|segunda|segundo)\W*$/;
/** con tres ofrecidas. */
const TERCERA = /\b(?:la tercera|el tercero|tercera opcion|opcion (?:3|tres)|(?:la )?(?:numero|#) ?(?:3|tres)|la (?:3|tres)|3ra|third)\b|^\W*(?:3|tres|tercera|tercero)\W*$/;
const ULTIMA = /\b(?:la ultima|el ultimo|ultima opcion|the last)\b|^\W*(?:ultima|ultimo)\W*$/;
/** «la del medio» con tres ofrecidas es la segunda. */
const DEL_MEDIO = /\b(?:la|el) del medio\b/;
/** «la otra» solo dice cuál si se ofrecieron dos. */
const OTRA = /\b(?:la otra|el otro|the other)\b/;
const ACEPTA = /^\W*(?:si+|sip|dale|ok|okay|listo|perfecto|claro|de una|esa|esa misma|me sirve|me queda bien|yes|sure)\b/;

/**
 * las formas de escribir día y hora unificadas antes de leer nada (puro): «9a.m» y «1p.m.» → «9 am» y
 * «1 pm»; «ma;ana», «mñana», «mañna» → «manana» (sin esto el «;» partía la frase en dos cláusulas); «sabdo» → «sabado»;
 * «15h» → «15:00». Recibe y devuelve texto ya normalizado (sin tildes, minúsculas).
 */
export function unificarAgenda(t: string): string {
  return t
    .replace(/(\d)\s*([ap])\.?\s?m\b\.?/g, '$1 $2m')
    .replace(/\b([ap])\.? ?m\.?(?=\s|$|[,.!?])/g, '$1m')
    .replace(/\bma[;:,.]ana\b|\bmnana\b|\bmanna\b|\bmaana\b/g, 'manana')
    .replace(/\bsabdo\b|\bsbado\b/g, 'sabado')
    .replace(/\b(\d{1,2}) ?h(?:rs?)?\b/g, '$1:00');
}

/** Frases con «no» que no niegan nada («no hay problema», «¿por qué no?»). */
const NO_ES_NEGACION = /\bno (?:hay (?:problema|lio|drama|afan)|importa|tengo (?:problema|lio|afan)|me importa)\b|\bpor que no\b|\bcomo no\b|\bsi o no\b/g;
/** Una pregunta por el motivo («¿por qué el lunes no?») no rechaza nada. */
const PREGUNTA_POR_QUE = /\bpor ?que\b/;
/**
 * lo que dice que a esa hora TERMINA de estar ocupada («salgo del trabajo a las 5», «a las 3 pm salgo», «termino
 * a las 4», «quedo libre a las 2»): está libre DESDE esa hora. Se lee como «después de las N» (no la hora exacta, que
 * no eligió, ni una hora prohibida).
 */
const LIBRE_DESDE = /\b(?:salgo|sale|salimos|salen|termino|termina|terminamos|me desocupo|se desocupa|quedo libre|estoy libre|salgo libre)\b/;
const HORA_DE_SALIDA = /\b(?:a|como a|tipo a) las? (\d{1,2}(?:[:.]\d{2})?(?: ?[ap]m)?)\b|\b(\d{1,2}(?:[:.]\d{2})? ?[ap]m)\b/;
const NEGACION = /\b(?:no|ni|tampoco|nunca|jamas|imposible|negativo)\b/;
/**
 * Lo que dice que a esa hora o ese día está ocupada («salgo del trabajo a las 5», «a la 1 tengo almuerzo», «mi hija sale
 * del colegio a las 3»): no es lo que pide.
 */
const OCUPADA = /\b(?:salgo|sale|salimos|salen|termino|termina|trabajo|trabaja|trabajando|estudio|estudia|estudiando|almuerzo|almuerza|almorzando|ocupad[oa]s?|tengo (?:clase|reunion|cita|turno|otra cita|un compromiso|compromiso|trabajo))\b/;
/** Donde termina una cláusula: puntuación o un «pero», «sino», «mejor», «aunque», «porque». */
const SEPARADOR_CLAUSULA = /[,;!?\n]+|\.(?=\s|$)|\s(?:pero|sino|mejor|aunque|porque)\s/;

/**
 * El mensaje en cláusulas, cada una marcada si niega o dice que está ocupada (pura). (
 * a de PENDIENTES.md): una hora, un día o una opción que el cliente rechaza («a las 10 no puedo», «la
 * primera no, la segunda», «no a las 8 sino a las 10», «a la 1 tengo almuerzo») se tomaba como lo que pidió y se
 * reservaba. Lo que pide sale SOLO de las cláusulas afirmadas; lo negado sirve para no volver a ofrecerlo.
 */
export function clausulas(textoNormalizado: string): { texto: string; negada: boolean }[] {
  return textoNormalizado
    .split(SEPARADOR_CLAUSULA)
    .map((x) => x.trim())
    .filter(Boolean)
    .map((original) => {
      const limpio = original.replace(NO_ES_NEGACION, ' ');
      if (PREGUNTA_POR_QUE.test(limpio)) return { texto: original, negada: false };
      if (LIBRE_DESDE.test(limpio) && HORA_DE_SALIDA.test(limpio)) {
        const texto = original.replace(HORA_DE_SALIDA, (_m, a?: string, b?: string) => `despues de las ${a ?? b}`);
        return { texto, negada: NEGACION.test(limpio) };
      }
      return { texto: original, negada: NEGACION.test(limpio) || OCUPADA.test(limpio) };
    });
}

/** Solo lo afirmado del mensaje (las cláusulas sin negación), separado por « , ». Pura. */
export function textoAfirmado(textoNormalizado: string): string {
  return clausulas(textoNormalizado)
    .filter((c) => !c.negada)
    .map((c) => c.texto)
    .join(' , ');
}

/** Solo lo negado del mensaje. Pura. */
export function textoNegado(textoNormalizado: string): string {
  return clausulas(textoNormalizado)
    .filter((c) => c.negada)
    .map((c) => c.texto)
    .join(' , ');
}

/** ¿Nombra una de las opciones por su orden («la primera», «la del medio», «la última»), en lo que afirma? Pura. */
export function nombraOpcion(textoNormalizado: string): boolean {
  const t = textoAfirmado(unificarAgenda(textoNormalizado)).replace(HORA_CON_CONTEXTO, ' ');
  return PRIMERA.test(t) || SEGUNDA.test(t) || TERCERA.test(t) || ULTIMA.test(t) || DEL_MEDIO.test(t);
}

/**
 * Una hora dicha con su contexto («a la 1», «de la 1», «la de las 11», «1 de la tarde», «1 pm», «la una de la tarde»),
 * que NO es el número de una opción. Se quita del texto antes de buscar «la 1», «la 2»… como orden.
 */
const HORA_CON_CONTEXTO =
  /\b(?:a|de) las? (?:\d{1,2}(?:[:.]\d{2})?|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce)\b(?: ?(?:a\.? ?m|p\.? ?m)\.?)?(?: (?:de|en|por) la (?:manana|tarde|noche))?|\b(?:\d{1,2}(?:[:.]\d{2})?|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce) ?(?:(?:a\.? ?m|p\.? ?m)\b\.?|de la (?:manana|tarde|noche)\b)|\b\d{1,2}[:.]\d{2}\b/g;
/** «la 1», «la 2», «la 3» o el número solo: puede ser el orden de la opción o una hora. */
const ORDEN_CON_CIFRA = /\bla ([123])\b|^\W*([123])\W*$/;

/**
 * La franja del día dicha EXPLÍCITAMENTE: «en/por/de la tarde», «mañana tarde», «el sábado en la tarde», «temprano».
 * «mañana» sola es el día, no la franja. Pura.
 */
const FRANJA_TARDE = /\b(?:en|por|de|a) la tard(?:e|ecita)\b|\b(?:manana|hoy|lunes|martes|miercoles|jueves|viernes|sabado)\s+(?:en la |por la |a la )?tard(?:e|ecita)\b/;
const FRANJA_MANANA = /\b(?:en|por|de|a) la manan(?:a|ita)\b|\btemprano\b|\bprimera hora\b/;

/**
 * (sandbox): ¿la opción encaja con la franja o el rango que pide el mismo mensaje? «para mañana en la
 * tarde» no puede elegir la única de mañana si es a las 9:00 a. m. Sin franja ni rango, encaja. Pura.
 */
function encajaConLoPedido(iso: string, afirmado: string): boolean {
  const m = deInstante(iso)?.minutos;
  if (m === undefined) return true;
  if (FRANJA_TARDE.test(afirmado) && m < 12 * 60) return false;
  if (FRANJA_MANANA.test(afirmado) && m >= 12 * 60) return false;
  const rango = rangoDeHora(afirmado);
  if (rango && ((rango.desde !== null && m < rango.desde) || (rango.hasta !== null && m >= rango.hasta))) return false;
  return true;
}

/**
 * ¿Cuál de las franjas ofrecidas eligió? `null` si no se sabe (la IA vuelve a preguntar; nunca adivina). Pura.
 *
 * (prueba del equipo en el sandbox): ofrecidas 11:00, 1:00 p. m. y sábado 9:00, «la de la 1 de la
 * tarde» apartaba y confirmaba las 11:00, porque «la 1» casaba con «la primera». Ahora, en este orden:
 *  1. una hora o un día dichos que coinciden con UNA sola ofrecida mandan sobre cualquier orden;
 *  2. el orden («la primera», «la segunda», «la tercera», «la última»; «la otra» solo si fueron dos), buscado en el texto
 *     SIN las horas con contexto («a la 1», «1 de la tarde», «1 pm»);
 *  3. «la 1», «la 2», «la 3» o el número solo, cuando una ofrecida es a esa hora y no está en esa posición, es ambiguo:
 *     `null`;
 *  4. «sí» si solo se ofreció una.
 * el día o el orden no eligen una opción que contradice la franja o el rango pedidos en el mismo mensaje.
 */
/*
 * R9 (C31, verificación en vivo: con el miércoles 25 ofrecido, «la del miercoles» recibió «El miércoles 18
 * no tengo espacios» y una lista sin el 25): un día de la semana dicho solo, sin número ni «la otra semana», mientras hay
 * una lista ofrecida, es el de la lista. Si el próximo de ese día no está en la lista y la lista tiene ese día de la
 * semana en UNA sola fecha, es esa fecha. Con el número («el miércoles 18») o «el de la otra semana», lo que dijo. Pura.
 */
const DIA_SEMANA_SOLO = /\b(lunes|martes|miercoles|jueves|viernes|sabado|domingo)\b(?!\s+(?:\d{1,2}\b|de la (?:otra|proxima|siguiente) semana|que viene|siguiente|proximo|entrante))/;
const DIA_CON_NUMERO_O_SEMANA = /\b(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo)\s+\d{1,2}\b|\b(?:otra|proxima|siguiente|esta) semana\b|\bque viene\b|\bentrante\b|\bde hoy en (?:8|ocho|quince|15)\b/;
/*
 * R9 (N13, verificación en vivo, igual en producción: con el sábado 10:00 ofrecido, «¿tienes algo el sábado
 * en la mañana?» apartó el sábado a las 10:00 sin preguntar): una pregunta por la disponibilidad («¿tienes algo…?», «¿hay
 * espacio…?», «¿qué tienen para…?», «¿te queda algo…?») no es una elección: se le muestran los horarios que cumplen y
 * ella elige. Con faltas y sin signos de pregunta («tienes algo el sabado»).
 */
const PREGUNTA_DISPONIBILIDAD =
  /\b(?:tienes|tienen|tiene|tendras|tendran|tendria|tendrias|hay|habra|habria|queda|quedan|te queda|les queda|manejas|manejan)\b(?: \w+){0,2}? (?:algo|algun\w*|espacio\w*|cupo\w*|turno\w*|citas?|horario\w*|disponib\w*|libre\w*|hueco\w*|chance)\b|\bque (?:tienes|tienen|hay|horarios? (?:tienes|tienen|hay))\b|\b(?:hay|tienen|tienes) (?:para|el|la|los|en)\b[^?]*\?|\bestara disponible\b|\bse puede (?:el|en|para)\b[^?]*\?/;
export function preguntaDisponibilidad(textoNormalizado: string): boolean {
  return PREGUNTA_DISPONIBILIDAD.test(textoNormalizado);
}
const diaDeLaSemana = (fecha: string): number => new Date(`${fecha}T12:00:00Z`).getUTCDay();
export function fechaDeLaListaOfrecida(textoNormalizado: string, ofrecidas: readonly string[], fecha: string | null): string | null {
  if (fecha === null || !DIA_SEMANA_SOLO.test(textoNormalizado) || DIA_CON_NUMERO_O_SEMANA.test(textoNormalizado)) return fecha;
  const fechas = [...new Set(ofrecidas.map((iso) => deInstante(iso)?.fecha).filter((f): f is string => Boolean(f)))];
  if (fechas.includes(fecha)) return fecha;
  const mismas = fechas.filter((f) => diaDeLaSemana(f) === diaDeLaSemana(fecha));
  return mismas.length === 1 ? mismas[0]! : fecha;
}

export function eleccionEntreOfrecidas(textoNormalizado: string, ofrecidas: readonly string[], fecha: string | null, minutos: number | null): string | null {
  if (!ofrecidas.length) return null;
  fecha = fechaDeLaListaOfrecida(textoNormalizado, ofrecidas, fecha);
  // R9 (N13): «¿tienes algo el sábado en la mañana?» pregunta qué hay; no elige (salvo que nombre una opción por su orden).
  if (preguntaDisponibilidad(textoNormalizado) && !PRIMERA.test(textoNormalizado) && !SEGUNDA.test(textoNormalizado) && !TERCERA.test(textoNormalizado) && !ULTIMA.test(textoNormalizado)) return null;
  // a: solo cuenta lo afirmado. Si todo el mensaje niega («ni la primera ni la segunda», «claro que no»), nada.
  const partes = clausulas(unificarAgenda(textoNormalizado));
  const afirmado = partes.filter((c) => !c.negada).map((c) => c.texto).join(' , ');
  if (!afirmado.trim()) return null;
  const coinciden = ofrecidas.filter((iso) => {
    const b = deInstante(iso);
    if (!b) return false;
    if (minutos !== null && b.minutos !== minutos) return false;
    if (fecha !== null && b.fecha !== fecha) return false;
    return minutos !== null || fecha !== null;
  });
  if (minutos !== null && coinciden.length === 1) return coinciden[0]!;

  const t = afirmado.replace(HORA_CON_CONTEXTO, ' ');
  const cifra = ORDEN_CON_CIFRA.exec(t);
  if (cifra) {
    const n = Number(cifra[1] ?? cifra[2]);
    const enEsaPosicion = ofrecidas[n - 1];
    const aEsaHora = ofrecidas.filter((iso) => {
      const h = deInstante(iso)?.minutos;
      return h === n * 60 || h === (n + 12) * 60;
    });
    if (aEsaHora.some((iso) => iso !== enEsaPosicion)) return null;
  }
  const porOrden = [
    PRIMERA.test(t) ? ofrecidas[0] : undefined,
    SEGUNDA.test(t) || (ofrecidas.length === 3 && DEL_MEDIO.test(t)) ? (ofrecidas[1] ?? ofrecidas[0]) : undefined,
    TERCERA.test(t) ? ofrecidas[2] : undefined,
    ULTIMA.test(t) ? ofrecidas[ofrecidas.length - 1] : undefined,
    OTRA.test(t) && ofrecidas.length === 2 ? ofrecidas[1] : undefined,
  ].filter((x): x is string => typeof x === 'string');
  const distintas = [...new Set(porOrden)];
  // Dos opciones a la vez («la primera o la segunda») o una opción con una hora que no se ofreció («la primera, a las
  // 4»): no se adivina.
  if (distintas.length > 1) return null;
  if (distintas.length === 1) return (minutos !== null && coinciden.length === 0) || !encajaConLoPedido(distintas[0]!, afirmado) ? null : distintas[0]!;
  // el día solo («para mañana») elige su única opción si la franja o el rango pedidos no la contradicen.
  if (coinciden.length === 1) return encajaConLoPedido(coinciden[0]!, afirmado) ? coinciden[0]! : null;
  // por la hora sola («11», «las 11», «13», «1 pm») o por la franja o un rango («en la tarde», «la de la tarde»,
  // «antes de las 12»), si solo una ofrecida cumple (y el día, si lo dijo). «1», «2» y «3» solos los resuelve el orden.
  if (minutos === null) {
    const delDia = fecha ? ofrecidas.filter((iso) => deInstante(iso)?.fecha === fecha) : [...ofrecidas];
    const unica = (cumple: (m: number) => boolean) => {
      const r = delDia.filter((iso) => {
        const b = deInstante(iso);
        return b ? cumple(b.minutos) : false;
      });
      return r.length === 1 ? r[0]! : null;
    };
    const sola = /^\W*(?:(?:a|la|de) )?(?:las? )?(\d{1,2})(?::00)?(?: ?([ap]m))?\W*$/.exec(afirmado);
    if (sola && (Number(sola[1]) > 3 || sola[2])) {
      const n = Number(sola[1]);
      const horas = sola[2] === 'pm' && n < 12 ? [n + 12] : sola[2] === 'am' ? [n] : [n, n + 12];
      const r = unica((m) => horas.some((h) => m === h * 60));
      if (r) return r;
    }
    // Solo si se refiere a una opción («la de la tarde», «esa de antes de las 12»). «en la tarde» o «después de las 12»
    // solos son una preferencia: se ofrecen las franjas que cumplen (no se elige la única ofrecida que cumple).
    const refiereOpcion = /^\W*(?:(?:mejor|entonces)\s+)?(?:la|esa|el|ese)\s+(?:que es\s+)?(?:de|del)\b/.test(afirmado);
    const rango = refiereOpcion ? rangoDeHora(afirmado) : null;
    const franja = refiereOpcion && !rango ? /\b(?:en |por |de )?la (manana|mananita|tarde|tardecita)\b/.exec(afirmado)?.[1] : null;
    if (rango) {
      const r = unica((m) => (rango.desde === null || m >= rango.desde) && (rango.hasta === null || m < rango.hasta));
      if (r) return r;
    } else if (franja) {
      // A1 (verificador R6b, C18): ofrecidas 9:00, 12:00 y 2:00 p. m., «el de la tarde» es las 2:00 (las 12:00 son el
      // mediodía); solo si así queda UNA.
      const r = unica((m) => (franja.startsWith('manan') ? m < 12 * 60 : m >= 12 * 60)) ?? (franja.startsWith('tard') ? unica((m) => m > 12 * 60) : null);
      if (r) return r;
    }
  }
  // con una sola ofrecida, «sí» la elige solo si no trae nada más: ni negación, ni «pero», ni otra hora u otro día.
  if (ofrecidas.length === 1 && ACEPTA.test(afirmado) && partes.every((c) => !c.negada) && minutos === null && fecha === null && !/\b(?:pero|mejor|otr[oa]s?|cambi\w*|aunque)\b/.test(textoNormalizado)) return ofrecidas[0]!;
  return null;
}

/**
 * En vivo C: «la de las 9» con dos ofrecidas a las 9:00 (hoy sábado y el martes). Antes la IA ofrecía otra
 * lista (las 9:00 de otros días) sin explicar nada y, si en el turno siguiente daba sus datos sin elegir, pasaba a una
 * asesora. Las ofrecidas que encajan con lo que dijo cuando son DOS o más (la hora, o el día si se refiere a una opción:
 * «la del martes»), en el orden en que se ofrecieron; si no hay ambigüedad, `[]`. Lo negado no cuenta. Pura.
 */
export function ambiguasEntreOfrecidas(textoNormalizado: string, ofrecidas: readonly string[], fecha: string | null, minutos: number | null): string[] {
  if (ofrecidas.length < 2 || (minutos === null && fecha === null)) return [];
  const afirmado = textoAfirmado(unificarAgenda(textoNormalizado));
  if (!afirmado.trim() || rechazaLoOfrecido(afirmado)) return [];
  // Solo el día: si se refiere a una opción («la del martes», «esa del martes»); «el martes» solo es una preferencia.
  if (minutos === null && !/^\W*(?:la|el|esa|ese)\s+(?:que es\s+)?(?:de|del)\b/.test(afirmado)) return [];
  const encajan = ofrecidas.filter((iso) => {
    const b = deInstante(iso);
    return Boolean(b) && (minutos === null || b!.minutos === minutos) && (fecha === null || b!.fecha === fecha);
  });
  return encajan.length >= 2 ? encajan : [];
}

/**
 * En vivo C: la pregunta corta que desambigua, sobre las mismas ofrecidas: «¿La de mañana (martes 27 de octubre) a las
 * 9:00 a. m. o la del miércoles 28 de octubre a las 9:00 a. m.? 🌸». Pura.
 */
export function textoDesambigua(franjas: readonly string[], ahora: Date = relojAgenda.ahora()): string {
  const partes = franjas.map((iso) => {
    const b = deInstante(iso);
    if (!b) return iso;
    const rel = diaHumano(b.fecha, ahora);
    const dia = rel === 'hoy' || rel === 'mañana' ? `la de ${rel} (${diaHumano(b.fecha, new Date(0)).replace(/^el /, '')})` : `la del ${rel.replace(/^el /, '')}`;
    return `${dia} ${aLaHora(b.minutos)}`;
  });
  const lista = partes.length > 1 ? `${partes.slice(0, -1).join(', ')} o ${partes.at(-1)}` : (partes[0] ?? '');
  return `¿${lista.charAt(0).toUpperCase()}${lista.slice(1)}? 🌸`;
}

/** Las franjas ofrecidas en unos flags (`agenda_ia:ofrecida=…`), en orden. */
export function ofrecidasDeFlags(flags: readonly string[]): string[] {
  return flags.filter((f) => f.startsWith(PREFIJO_OFRECIDA)).map((f) => f.slice(PREFIJO_OFRECIDA.length));
}

/** Los flags de unas franjas ofrecidas. */
export function flagsDeOfrecidas(franjas: readonly FranjaAgendaIa[]): string[] {
  return franjas.map((f) => `${PREFIJO_OFRECIDA}${f.inicio}`);
}

/**
 * La clave de idempotencia de `apartar`: conversación + inicio (8 a 100 caracteres de `[A-Za-z0-9:_.-]`).: con
 * `intento` > 1 (la misma hora se vuelve a apartar después de que la reserva anterior caducó o se liberó), `-r<intento>`:
 * con la clave de antes el CRM devolvería la reserva liberada. El primer intento, la clave de siempre.
 */
export function claveApartar(conversacionId: string, inicio: string, intento = 1): string {
  const b = deInstante(inicio);
  const sello = b ? `${b.fecha.replace(/-/g, '')}${String(Math.floor(b.minutos / 60)).padStart(2, '0')}${String(b.minutos % 60).padStart(2, '0')}` : inicio.replace(/[^0-9]/g, '').slice(0, 12);
  return `ia-${conversacionId.replace(/[^0-9]/g, '')}-${sello}${intento > 1 ? `-r${Math.floor(intento)}` : ''}`.slice(0, 100);
}

/** ¿Son el mismo instante? (Los dos ISO con zona.) Pura. */
export function mismoInstante(a: string | null | undefined, b: string | null | undefined): boolean {
  return Boolean(a && b) && Date.parse(a!) === Date.parse(b!);
}

/** La reserva vigente y sus datos en unos flags de un turno (`agenda_ia:reserva=`, `agenda_ia:inicio=`), o `null`. Pura. */
export function reservaDeFlags(flags: readonly string[]): { id: string; inicio: string } | null {
  const id = flags.find((f) => f.startsWith(PREFIJO_RESERVA))?.slice(PREFIJO_RESERVA.length);
  const inicio = flags.find((f) => f.startsWith(PREFIJO_INICIO))?.slice(PREFIJO_INICIO.length);
  return id && inicio ? { id, inicio } : null;
}
