/*
 * R9 (punto 5 del encargo; R8 midió unas 17 preguntas que esperaron cerca de 2,5 días un fin de semana): tras un traspaso
 * del agente, la conversación queda `open` y la IA calla (regla de oro). Si ninguna persona del equipo escribió todavía y
 * el cliente pregunta algo que el negocio publica (el valor de la asesoría, la dirección y el horario, el parqueadero,
 * los medios de pago), no tiene por qué esperar: con `AGENTE_INFO_TRAS_TRASPASO=encendido` (apagado por defecto) la IA lo
 * responde con el texto fijo de siempre, sin el modelo, recuerda que una persona le escribe y deja la conversación como
 * estaba (de las personas, sin reasignar, sin reabrir, sin nota).
 *
 * Nunca toca la agenda ni lo especializado: un día, una hora, una elección, sus datos, un síntoma, un medicamento,
 * una queja, pedir una persona, el paso del pago o lo de sus datos personales siguen esperando a la persona (o, el riesgo
 * vital y la urgencia, por su camino de siempre). Ante la duda, no responde.
 * : una pregunta general sobre un servicio («¿duele?») la responde el modelo con lo publicado
 * (`preguntaParaElModeloTrasTraspaso`, más abajo). R12 P1: nunca sus datos ni lo de la agenda, y tras un traspaso de la
 * agenda, solo una pregunta explícita.
 *
 * `AGENTE_QUE_SIGA_LA_IA` no cubre esto: solo actúa cuando una persona DEVUELVE la conversación al bot («Que siga la IA»
 * o «Marcar como pendiente», de `open` a `pending`); mientras sigue `open` tras el traspaso, nadie la devuelve y el turno
 * se omite (`atendida_por_personas`). Pura (salvo los textos del negocio).
 */
import { pesos, textoInformacionNegocio } from '../motor/negocio';
import { datosDelPerfilIa, edadDicha, traeDatosDelPerfil } from '../motor/agenda-perfil';
import { FLAG_APARTADA, FLAG_IA_CONFIRMADA, FLAG_RESERVA_PENDIENTE, nombraOpcion, PREFIJO_INICIO } from '../motor/agenda-ia';
import {
  datosDeAgenda,
  esPreguntaAgenda,
  FLAG_AGENDA,
  MOTIVO_AGENDA_COMPLETA,
  MOTIVO_AGENDA_IA_CONFIRMADA,
  MOTIVO_AGENDA_IA_SIN_DATOS,
  MOTIVO_AGENDA_INCOMPLETA,
  MOTIVO_AGENDA_LISTA,
  MOTIVO_AGENDA_MENOS_2H,
  MOTIVO_AGENDA_OTRA_PERSONA,
  MOTIVO_GESTION_CITA,
  MOTIVO_VARIAS_PERSONAS,
  partesDePagos,
  preguntaSiSeAbonaLaAsesoria,
  soloPreguntaSiAceptan,
  textoAbonoAsesoria,
  TEXTO_PAGOS,
} from '../motor/reglas';
import { conPuntoFinal, franjaHumana } from '../motor/agenda-tiempo';
import { normalizar } from '../motor/salida';
import {
  hayEmergencia,
  esQueja,
  gestionCitaExistente,
  hablaDePago,
  hablaDeTemaSensible,
  pideCita,
  pidePersona,
  pideSupresion,
  preferenciaDeAgenda,
  preguntaInformacionNegocio,
  preguntaPagos,
  preguntaPorPrecio,
  preguntaPrecioAsesoria,
  revocaConsentimiento,
  riesgoVital,
} from '../motor/senales';
import { pideAcuse } from './acuse-traspaso';
import { textoCuandoEscribe } from './horario';

export const MOTIVO_INFO_TRAS_TRASPASO = 'info_tras_traspaso';
export const FLAG_INFO_TRAS_TRASPASO = 'info_tras_traspaso';
export const PREFIJO_INFO = 'info:';

/** Lo que se responde: el tema (para la marca del turno, sin texto del cliente) y el texto publicado. */
export type TemaInformativo = 'precio_asesoria' | 'abono_asesoria' | 'ubicacion_horario' | 'parqueadero' | 'pagos';

const PARQUEADERO = /\b(?:parqueaderos?|parqueo|parquear|estacionamiento|estacionar|parking)\b/;
/** Una hora, «a las…» o un día: es de la agenda (o de un dato suyo), no una pregunta de catálogo. */
const DE_LA_AGENDA = /\b\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.? ?m|p\.? ?m)\b|\ba las \d|\b(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo|pasado manana|hoy)\b/;

/**
 * Lo protegido (el riesgo vital y la urgencia siguen su camino de siempre) y lo que espera a la persona: su salud, pedir una persona, una queja, sus datos o una cita que ya tiene. La clasificación de siempre del motor. Pura.
 * */
function esperaALaPersona(texto: string, opciones: { sinGestionCita?: boolean } = {}): boolean {
  return (
    riesgoVital(texto) ||
    hayEmergencia(texto) ||
    hablaDeTemaSensible(texto) ||
    pidePersona(texto) ||
    esQueja(texto) ||
    revocaConsentimiento(texto) ||
    pideSupresion(texto) ||
    // R12 («¿ya quedó?»): la pregunta por el estado de su cita la mira quien llama (`preguntaParaElModeloTrasTraspaso`).
    (!opciones.sinGestionCita && gestionCitaExistente(texto) !== null)
  );
}

/** ¿Qué pregunta informativa de catálogo hace este mensaje? `null` si no es una o si toca algo que espera a la persona. Pura. */
export function temaInformativo(texto: string): TemaInformativo | null {
  const n = normalizar(texto);
  if (!n.trim()) return null;
  if (esperaALaPersona(texto)) return null;
  if (preguntaSiSeAbonaLaAsesoria(n)) return 'abono_asesoria';
  if (preguntaPrecioAsesoria(texto)) return 'precio_asesoria';
  // El precio de un servicio o el paso del pago: la persona.
  if (preguntaPorPrecio(texto) || (hablaDePago(texto) && !soloPreguntaSiAceptan(n))) return null;
  // «¿Dónde quedan?», «¿atienden los sábados?»: lo publicado, aunque nombre un día.
  if (preguntaInformacionNegocio(texto)) return 'ubicacion_horario';
  // Pedir la cita, elegir o cambiar un día o una hora: la agenda, de la persona.
  if (pideCita(texto) || preferenciaDeAgenda(texto) || DE_LA_AGENDA.test(n)) return null;
  if (PARQUEADERO.test(n)) return 'parqueadero';
  if (preguntaPagos(texto) || soloPreguntaSiAceptan(n)) return 'pagos';
  return null;
}

/** El texto publicado de cada tema (el mismo de las reglas del motor), sin ofrecer agendar: la conversación es de una persona. */
export function textoInformativo(tema: TemaInformativo, texto: string, costoAsesoriaCop: number): string {
  const valor = costoAsesoriaCop > 0 ? pesos(costoAsesoriaCop) : null;
  switch (tema) {
    case 'precio_asesoria':
      return valor
        ? `La asesoría con un profesional certificado de nuestro equipo cuesta ${valor}, que se abonan al servicio bajo términos y condiciones.`
        : 'El valor de la asesoría te lo confirma el equipo al agendar.';
    case 'abono_asesoria':
      // P4: el mismo texto que el motor (lo publicado: «se abona al servicio bajo términos y condiciones»).
      return textoAbonoAsesoria(costoAsesoriaCop);
    case 'ubicacion_horario':
      return textoInformacionNegocio().replace(/\s*¿Te ayudo a agendar tu asesoría\?\s*$/, '');
    case 'parqueadero':
      return 'Sí, tenemos parqueadero, sujeto a disponibilidad y sin costo para nuestras clientes 🌸';
    case 'pagos': {
      const partes = partesDePagos(normalizar(texto));
      return partes.length ? partes.join(' ') : TEXTO_PAGOS.split('\n')[0]!.trim();
    }
  }
}

/** La respuesta completa: el dato y que una persona le escribe (cuándo, fuera del horario). Pura. */
export function respuestaInformativa(tema: TemaInformativo, texto: string, costoAsesoriaCop: number, cuando: string | null): string {
  // el traspaso es interno: el dato, sin la línea de la persona.
  void cuando;
  return textoInformativo(tema, texto, costoAsesoriaCop);
}

/** Que una persona le escribe (cuándo, fuera del horario). Pura. */
export function lineaDeLaPersona(cuando: string | null): string {
  // sin anunciar que una persona la atiende ni cuándo.
  void cuando;
  return '';
}

/*
 * (continuidad tras el traspaso; NG4, conv. 627: «lo informativo lo clasifica
 * el modelo; no hay listas de temas en el código»): tras el traspaso, «¿el servicio de plan avanzado duele?» quedaba sin
 * respuesta hasta el martes. Lo informativo eran solo los cinco temas fijos de `temaInformativo`, y una pregunta general
 * sobre un servicio («¿duele?», «¿cuánto dura?», «¿cuándo se ven los resultados?») no era ninguno: el turno se omitía.
 * Ahora, si el mensaje no es uno de esos temas, no toca nada de lo que espera a la persona (la clasificación de siempre:
 * `esperaALaPersona`, el precio de un servicio, el pago y la agenda) y no es solo una cortesía, va al modelo, que lo
 * responde con lo publicado y decide si es informativo (si no lo es, lo anota y no se envía nada). El síntoma propio no
 * llega aquí: lo toma antes la red de urgencias (F3, `urgenciasTrasTraspaso`).
 */
export const FLAG_INFO_MODELO = `${PREFIJO_INFO}modelo`;

/*
 * R12 P1: la continuidad le pasaba al
 * modelo también los datos del cliente («me llamo Claudia…», la cédula, «tengo 34 años»), y el modelo, sin saber en qué
 * quedó la cita, respondía «quedo pendiente de cuál de los espacios prefieres» con el cupo ya apartado o «ya quedan tus
 * datos para la asesoría» sin nada registrado. Como antes, eso espera a la persona.
 */
/**
 * Los traspasos de la agenda (pedir, elegir, apartar o gestionar una cita): tras ellos, la continuidad solo responde una
 * pregunta informativa explícita, y nunca habla de la cita.
 */
export const MOTIVOS_TRASPASO_DE_AGENDA: ReadonlySet<string> = new Set([
  'agendar',
  MOTIVO_AGENDA_COMPLETA,
  MOTIVO_AGENDA_INCOMPLETA,
  MOTIVO_AGENDA_LISTA,
  MOTIVO_AGENDA_IA_SIN_DATOS,
  MOTIVO_AGENDA_IA_CONFIRMADA,
  MOTIVO_AGENDA_OTRA_PERSONA,
  MOTIVO_AGENDA_MENOS_2H,
  MOTIVO_GESTION_CITA,
  MOTIVO_VARIAS_PERSONAS,
]);

/**
 * R12 P1: ¿trae el mensaje datos del cliente o sigue la agenda? Con la clasificación que ya existe, sin palabras nuevas:
 * el extractor del perfil (`datosDelPerfilIa`, con el nombre suelto como cuando se le pidieron los datos; su edad,
 * `edadDicha`; lo que se tapa antes del modelo, `traeDatosDelPerfil`) y los datos de la agenda del motor (`datosDeAgenda`:
 * un día, una hora, «me llamo…», las partes del perfil) y la elección por su orden (`nombraOpcion`: «la primera»). Pura.
 */
export function traeDatosOSigueLaAgenda(texto: string): boolean {
  const n = normalizar(texto);
  const agenda = datosDeAgenda(texto);
  if (agenda.dia || agenda.hora || agenda.nombre || agenda.perfil?.length) return true;
  const perfil = datosDelPerfilIa(texto, { pidio: true });
  if (perfil.partes.length) return true;
  return edadDicha(n) !== null || traeDatosDelPerfil(texto) || nombraOpcion(n);
}

/**
 * : ¿se le pasa al modelo este mensaje de después del traspaso? R12 P1: nunca con datos del cliente o de la agenda
 * (`traeDatosOSigueLaAgenda`), y tras un traspaso de la agenda (`deAgenda`: `MOTIVOS_TRASPASO_DE_AGENDA`), solo una
 * pregunta explícita (`esPreguntaAgenda`: con «?», empieza como pregunta o la forma sin signo).
 * R12 («¿ya quedó?», R11f VA2 y VA4): con el estado de la cita del traspaso (`cita`), una pregunta explícita por su cita
 * («¿ya quedó?», «¿quedó agendada mi cita?», «¿está confirmada?») también va al modelo, que dice ese estado tal cual
 * (`hechoDeLaCita`); pedir otra cita, cambiarla o cancelarla, un día, una hora o sus datos siguen esperando a la persona.
 * Pura.
 */
export function preguntaParaElModeloTrasTraspaso(texto: string, opciones: { deAgenda?: boolean; cita?: boolean } = {}): boolean {
  const n = normalizar(texto);
  if (!n.trim()) return false;
  // R12: la pregunta por el estado de su cita (gestionar la cita solo para «confirmar» qué quedó), con el estado conocido.
  const gestion = gestionCitaExistente(texto);
  const porSuCita = opciones.cita === true && esPreguntaAgenda(n) && (gestion === null || gestion.acciones.every((a) => a === 'confirmar'));
  if (porSuCita ? esperaALaPersona(texto, { sinGestionCita: true }) : esperaALaPersona(texto)) return false;
  // Lo que ya tiene su texto publicado (los cinco temas fijos) no necesita al modelo.
  if (temaInformativo(texto) !== null) return false;
  // El precio de un servicio, el paso del pago, pedir la cita o un día o una hora: la persona (como en los temas fijos).
  if (preguntaPorPrecio(texto) || hablaDePago(texto) || (!porSuCita && pideCita(texto)) || preferenciaDeAgenda(texto) || DE_LA_AGENDA.test(n)) return false;
  // R12 P1: sus datos, una elección, un día o una hora: la persona.
  if (traeDatosOSigueLaAgenda(texto)) return false;
  // R12 P1: tras un traspaso de la agenda, solo una pregunta informativa explícita.
  if (opciones.deAgenda && !esPreguntaAgenda(n)) return false;
  // «ok», «gracias», «chao»: nada que responder (como el acuse).
  return pideAcuse(texto, null);
}

/**
 * R12 (P1 y P2): en qué quedó la cita en el traspaso de la agenda, por las marcas de ese turno: un cupo apartado (o una
 * reserva pendiente) con su inicio, la cita ya confirmada, o ningún cupo. `null` si el traspaso no fue de la agenda.
 */
export type CitaTrasTraspaso = { estado: 'apartada' | 'confirmada'; inicio: string | null } | { estado: 'sin_cupo' };

/** R12: la cita tras el traspaso (`CitaTrasTraspaso`), con el motivo y las marcas del turno del traspaso. Pura. */
export function citaTrasTraspaso(motivo: string | null, flags: readonly string[]): CitaTrasTraspaso | null {
  const inicio = flags.find((f) => f.startsWith(PREFIJO_INICIO))?.slice(PREFIJO_INICIO.length) ?? null;
  if (motivo === MOTIVO_AGENDA_IA_CONFIRMADA || flags.includes(FLAG_IA_CONFIRMADA)) return { estado: 'confirmada', inicio };
  if (flags.includes(FLAG_APARTADA) || flags.includes(FLAG_RESERVA_PENDIENTE)) return { estado: 'apartada', inicio };
  if (MOTIVOS_TRASPASO_DE_AGENDA.has(motivo ?? '') || flags.includes(FLAG_AGENDA)) return { estado: 'sin_cupo' };
  return null;
}

/**
 * R12 P2: lo que el modelo sabe de la cita tras el traspaso de la agenda (para no contradecirlo). R12 («¿ya quedó?»): solo
 * se lo dice si ella pregunta por su cita, con `hechoDeLaCita`.
 */
function estadoDeLaCita(cita: CitaTrasTraspaso): string {
  const cuando = cita.estado !== 'sin_cupo' && cita.inicio ? ` ${franjaHumana(cita.inicio)}` : '';
  const previo = 'Lo que ya pasó (no se lo repitas salvo que te pregunte por su cita)';
  // P2: nunca «a. m..» (la hora termina en punto).
  if (cita.estado === 'confirmada') return conPuntoFinal(`${previo}: su asesoría quedó agendada${cuando}`);
  if (cita.estado === 'apartada') return `${previo}: ya tiene apartado un cupo para su asesoría${cuando}; la persona del equipo se lo confirma. Ya no tiene que elegir otro horario.`;
  return `${previo}: no tiene ningún cupo apartado ni ninguna cita; la persona del equipo le ayuda a agendar.`;
}

/**
 * R12 («¿ya quedó?», R11f VA2 y VA4): el hecho de la cita, tal cual, para cuando ella pregunta por su cita: el cupo apartado
 * con su día y su hora, la cita agendada o que todavía no tiene ninguno. Sin promesas: para qué le escribe la persona lo
 * añade el sistema (`lineaDeLaPersonaConLaCita`). La verificación de la salida lo compara con la reserva. Pura.
 */
export function hechoDeLaCita(cita: CitaTrasTraspaso): string {
  if (cita.estado === 'sin_cupo') return 'Todavía no tienes un cupo apartado ni una cita.';
  const franja = cita.inicio ? franjaHumana(cita.inicio) : null;
  if (cita.estado === 'confirmada') return conPuntoFinal(franja ? `Tu asesoría quedó agendada para ${franja}` : 'Tu asesoría quedó agendada');
  // «el sábado 21…» → «del sábado 21…»; «hoy…» / «mañana…» → «de hoy…» / «de mañana…».
  return franja ? `Tu cupo ${franja.startsWith('el ') ? `del ${franja.slice(3)}` : `de ${franja}`} quedó apartado.` : 'Tu cupo para la asesoría quedó apartado.';
}

/**
 * R12 («¿ya quedó?»): la línea de la persona y, si lo que respondió el modelo dice el hecho de la cita, para qué le escribe:
 * con el cupo apartado, para confirmarlo; sin cupo, para terminar de agendar. Con la cita agendada, o si el modelo no habló
 * de la cita, la línea de siempre. Pura.
 */
export function lineaDeLaPersonaConLaCita(cuando: string | null, cita: CitaTrasTraspaso | null, respuesta: string): string {
  const base = lineaDeLaPersona(cuando);
  if (!cita || cita.estado === 'confirmada') return base;
  const n = normalizar(respuesta);
  // Por frase no: «8:00 a. m.» lleva puntos. Lo que afirma el hecho, en el texto entero.
  const dijoElHecho = cita.estado === 'apartada' ? /\bquedo apartad[oa]\b/.test(n) && /\b(?:cupo|cita|asesoria)\b/.test(n) : /\b(?:todavia|aun) no tienes\b/.test(n) && /\b(?:cupo|cita)\b/.test(n);
  if (!dijoElHecho) return base;
  // sin prometer contacto; el hecho de la cita y, aparte, cuándo atiende el equipo.
  const hecho = cita.estado === 'apartada' ? 'La cita queda pendiente de confirmación del negocio.' : 'Queda pendiente terminar de agendar.';
  return [hecho, base].filter(Boolean).join(' ');
}

/** : la guía del turno para el modelo tras el traspaso (lo que ya decidió el sistema). Pura. */
export function guiaInfoTrasTraspaso(cuando: string | null, cita: CitaTrasTraspaso | null = null): string {
  return [
    'Esta conversación ya la tiene una persona del equipo; eso es interno: no se lo digas ni le digas cuándo la atienden.',
    'Mientras tanto solo respondes preguntas informativas generales sobre el negocio o sobre un servicio (en qué consiste, si duele, cuánto dura, cuándo se ven los resultados), con la BASE del NEGOCIO, en una o dos frases y sin nada de su caso personal.',
    'No ofrezcas agendar, no pidas datos y no hagas preguntas.',
    // R12 P1 (N13 y C01 de R11e): nunca da por hecho ni promete nada de la cita.
    'No hables de su cita ni de sus datos: no digas que quedaron registrados, apartados o confirmados, ni que falta elegir un horario; eso lo hace la persona.',
    // R12 P2 (N13 de R11e): el turno del traspaso no está en tu historial; en qué quedó la cita, para no contradecirlo.
    ...(cita ? [estadoDeLaCita(cita)] : []),
    // R12 («¿ya quedó?», R11f VA2 y VA4): si pregunta por su cita, el hecho tal cual (lo comprueba la verificación).
    ...(cita
      ? [
          `La única excepción: si te pregunta por su cita (si ya quedó, si está apartada, agendada o confirmada), respóndele solo este hecho, tal cual: «${hechoDeLaCita(cita)}» No le cambies el día ni la hora, no digas que quedó confirmada o agendada si el hecho no lo dice, no le pidas datos ni le ofrezcas horarios.`,
        ]
      : []),
    `Si su mensaje no es una pregunta informativa general (quiere agendar${cita ? ' otra cita,' : ' o'} cambiar${cita ? ' o cancelar' : ''} una cita, habla de su salud o de un síntoma suyo, se queja, pregunta un precio o un pago, da sus datos o es algo que debe ver la persona), usa anotar_para_equipo con motivo «otro» y no escribas nada más.`,
  ].join(' ');
}

