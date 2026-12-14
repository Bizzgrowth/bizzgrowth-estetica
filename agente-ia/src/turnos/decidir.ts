import { IA_POR_DEFECTO, PASOS_AGENDA, type ContextoAgente, type PasoAgenda } from '../comun/contratos';
import { avisoDatos, DATOS_NEGOCIO, pesos } from '../motor/negocio';
import { GuardaPrecios, MotorReglas } from '../motor/motor';
import {
  agendaDeFlags,
  PREFIJO_PREGUNTA_AGENDA,
  cierraLaAgenda,
  datosDeAgenda,
  datosParaLaNota,
  FLAG_AGENDA,
  FLAG_AGENDA_CERRADA,
  FLAG_AGENDA_VALIDA,
  FLAG_TRASPASO_WEB,
  notaTraspasoWeb,
  PREFIJO_REF_WEB,
  referenciaWeb,
  FLAG_AGENDA_EN_CURSO,
  FLAG_AGENDA_COMPLETA,
  FLAG_AGENDA_TRASPASADA,
  FLAG_OFRECIO_AGENDAR,
  FLAG_PERSONA_OFRECIDA,
  FLAG_RECHAZO,
  flagsDeAgenda,
  MOTIVO_AGENDA_COMPLETA,
  MOTIVO_AGENDA_INCOMPLETA,
  MOTIVO_CRITERIO_PROFESIONAL,
  MOTIVO_GESTION_CITA,
  MOTIVO_PAGO,
  MOTIVO_REPITE_SIN_AVANZAR,
  MOTIVO_PROMOCION_NO_APLICA,
  MOTIVO_PRECIO_EXACTO,
  MOTIVO_VARIAS_PERSONAS,
  MOTIVO_FUERA_DE_CATALOGO,
  MOTIVO_FUERA_DE_ALCANCE,
  FLAG_FUERA_DE_ALCANCE,
  FLAG_FUERA_DE_ALCANCE_REPETIDO,
  PREFIJO_FUERA_DE_ALCANCE,
  MOTIVO_AGENDA_MENOS_2H,
  notaMenosDeDosHoras,
  notaDeTemaSensible,
  MOTIVO_INCIDENCIA_TRAS_SERVICIO,
  PREFIJO_TEMA_SENSIBLE,
  quejaDeResultado,
  notaReservaIa,
  notaGestionCita,
  PREFIJO_AGENDA,
  PREFIJO_PERSONAS,
  reglasPorDefecto,
  resumenDeAgenda,
  OFERTA_PERSONA,
  cierreDeRafaga,
  soloPreguntaSiAceptan,
  salidaDeCierre,
  seDespide,
  TEXTO_DESPEDIDA,
  TEXTO_IDENTIDAD,
  TEXTO_IDENTIDAD_OTRA_VEZ,
  TEXTO_REPITE_SIN_AVANZAR,
  TEXTO_RIESGO_VITAL,
  type EstadoAgenda,
  type TurnoConAgenda,
  TEXTO_ALERTA_URGENCIAS,
  FLAG_PAGOS_MEDIOS,
  FLAG_PAGOS_PROMOCIONES,
  FLAG_FUERA_DE_CATALOGO,
  PREFIJO_FUERA_DE_CATALOGO,
  FLAG_AGENDA_D196,
  FLAG_AGENDA_PERFIL,
  MOTIVO_AGENDA_LISTA,
  notaDeAgendaLista,
  PREFIJO_AGENDA_SIN_FORZAR,
  MOTIVO_AGENDA_IA_CONFIRMADA,
  MOTIVO_AGENDA_IA_SIN_DATOS,
  MOTIVO_AGENDA_OTRA_PERSONA,
  notaAgendaIaConfirmada,
  notaAgendaIaSinDatos,
  notaAgendaIaSinEleccion,
  notaAgendaOtraPersona,
  FLAG_CUIDADOS_MATERIAL,
  FLAG_CUIDADO_CONCRETO,
  FLAG_OPONE_PUBLICIDAD,
  MOTIVO_OPONE_PUBLICIDAD,
  TEXTO_OPONE_PUBLICIDAD,
  oponePublicidadYPideOtraCosa,
  FLAG_ABONO_ASESORIA,
  NOTA_OPONE_PUBLICIDAD,
} from '../motor/reglas';
import { datosDelPerfil, pasoD196DeFlags, perfilSuficiente, rehusaDarDatos, TEXTO_TRASPASO_HORA, type PasoD196 } from '../motor/agenda-perfil';
import { flagDeMemoria, huella, PREFIJO_MEMORIA, type MemoriaConversacion } from '../motor/memoria';
import {
  ETIQUETA_AGENDA_ASESORA,
  ETIQUETA_AGENDAR_ASESORIA,
  ETIQUETA_IA_AGENDANDO,
  FLAG_APARTADA,
  FLAG_IA_AGENDANDO,
  FLAG_IA_CONFIRMADA,
  FLAG_AGENDA_IA_CAIDA,
  FLAG_IA_PIDE_CONFIRMAR,
  FLAG_IA_PIDE_DATOS,
  FLAG_ESPERA_CONFIRMAR,
  FLAG_OFERTA_OTRA_PERSONA,
  FLAG_PREGUNTA_PARA_QUIEN,
  FLAG_VARIAS_IA,
  FLAG_PREGUNTA_DATOS_TUYOS,
  FLAG_RESERVA_PENDIENTE,
  FLAG_SIN_ELECCION,
  FLAG_LIBERADA_POR_ELLA,
  MOTIVO_CUPO_LIBERADO,
  MOTIVO_SIN_HORARIO_PROFESIONALES,
  PREFIJO_INICIO,
  PREFIJO_OFRECIDA,
  PREFIJO_RESERVA,
  textoSinDatosIa,
  type ResultadoAgendaIa,
} from '../motor/agenda-ia';
import { normalizar, salida, type SalidaRegla, type Turno } from '../motor/salida';
import {
  hayEmergencia,
  enRafaga,
  enRafagaSinArrastre,
  gestionCitaExistente,
  hablaDeTemaSensible,
  preguntaInformacionNegocio,
  preguntaPagos,
  preguntaPorPrecio,
  revocaSinDuda,
  riesgoVital,
  solicitudSobreDatos,
  unirRafaga,
  variasPersonas,
} from '../motor/senales';
import { FabricaTono } from '../motor/tono';
import { esBoton, sinTratamientos, tratamientosEn } from '../conocimiento/clasificar';
import { formatearMensaje } from './formato';
import { LINEA_IDENTIFICACION, lineaIdentificacion } from './identificacion';
import { FLAG_ANUNCIO_SALUDO } from './anuncio';
import { cuandoEscribeUnaPersona, FLAG_MARCA_NEGOCIO_DEL_MODELO, hablaDeUnaAlerta, sinPromesaInmediata } from './horario';
import { sinAnunciarTraspaso } from './sin-anunciar';
import { mensajeFijo, textosDelAgente } from '../nucleo/textos-agente';
import { PREFIJO_INFO, temaInformativo, textoInformativo } from './info-tras-traspaso';
import { idiomaDelTexto } from './ingles';
import {
  bienvenidasVariadas,
  RESPUESTAS_REGLA5,
  esDatoFijo,
  esOfertaDeAgenda,
  frasesDelCuerpo,
  naturalizar,
  nombreEnTexto,
  nombreSuelto,
  nombreUsable,
  respuestaRegla5,
  FLAG_REGLA5,
  soloUnNombre,
  saludoDeVuelta,
  saludoEspejo,
  saludoDeUnaLinea,
  saludoPrimerMensaje,
  type Conocidos,
} from './naturalidad';

/** Estado del agente para una conversación, tal como está en la base `agente`. */
export interface EstadoConversacion {
  consentimiento: 'pendiente' | 'aceptado' | 'rechazado';
  identificada: boolean;
  insistenciasPrecio: number;
  estado: 'bot' | 'escalada';
}

/** Lo que el turno debe hacer. La orquestación lo ejecuta tal cual. */
export interface Decision {
  /** Texto para el cliente, o `null` si no se le responde. */
  respuesta: string | null;
  /**
   * Pasar la conversación a personas (Chatwoot: pending → open). Desde el
   * solo con riesgo vital, emergencia aguda, petición
   * explícita de una persona, corte o un fallo del propio agente (TRASPASO).
   */
  escalar: boolean;
  /**
   * etiqueta y nota privada para el equipo SIN pasar la
   * conversación: sigue en `pending`, el agente sigue respondiendo y a la
   * cliente no se le dice nada. Es lo que antes era un paso a personas por
   * precio, salud, agendar, queja, datos… `motivo` dice por qué.
   */
  marca: boolean;
  motivo: string | null;
  flags: string[];
  /** Nuevo consentimiento, si este turno lo cambió. */
  consentimiento: 'aceptado' | 'rechazado' | null;
  marcarReferente: boolean;
  /** Estado de la conversación después del turno. */
  siguiente: EstadoConversacion;
  /**
   * (V-08): el resumen para la nota privada del paso a personas, escrito por código (agenda
   * completa: servicio, día y hora). Ausente o `null`: sin resumen (como hasta ahora en el motor).
   */
  nota?: string | null;
  /**
   * AGN lo que necesita `aplicarRedaccion` para repasar lo que redacte el modelo igual que
   * `decidir` repasó la respuesta del motor (naturalidad.ts). Solo en memoria: nunca se guarda. Ausente sin el cerebro.
   */
  natural?: ContextoNatural;
  /**
   * el turno se decidió fuera del horario de atención humana (`cuandoEscribeUnaPersona`, horario.ts):
   * cuándo escribe una persona («mañana desde las 8:00 a. m.»). Lo usan la guía del modelo y `aplicarRedaccionModelo`
   * para que ningún traspaso prometa «ya». Solo en memoria: nunca se guarda. Ausente en horario o sin la hora del turno.
   */
  cuandoEscribePersona?: string;
}

/** AGN el repaso de la naturalidad que `decidir` deja preparado para `aplicarRedaccion`. */
export interface ContextoNatural {
  /** La memoria de los turnos anteriores (la del flag `agenda:nat=…`), sin lo de este turno. */
  memoria: MemoriaConversacion | null;
  textoCliente: string;
  encabezado: string | null;
  conAviso: boolean;
  costoAsesoriaCop: number;
  nombre: string | null;
  nombreRecienDado: boolean;
  sinOferta: boolean;
  conocidos: Conocidos;
  pideInformacion: boolean;
  pidePrecio: boolean;
  pide: boolean;
  /** El cliente dijo que no o se despidió en este turno (memoria `n`). */
  rechazo: boolean;
  /** Es el primer mensaje del agente en esta conversación (lleva el saludo de bienvenida o la identificación). */
  primerMensaje: boolean;
}

const MOTOR = new MotorReglas();
/** con el cerebro encendido y cargado, la cadena con los botones del menú y las objeciones. */
const MOTOR_CEREBRO = new MotorReglas(reglasPorDefecto(true));

/**
 * AGN INT-AG (parte 2): el cliente envió una foto que el agente leyó y que necesita a una
 * persona (comprobante, documento o criterio profesional; `requierePersona` de LectorImagenes).
 * Pasa a contact center con «¡Gracias por la foto! 🌸» (turnos/fotos.ts). Nunca con una foto sensible sola:.
 * No está en TRASPASO: el motor nunca lo devuelve; lo pone `conFotos`, que es quien decide el traspaso.
 */
export const MOTIVO_FOTO_A_PERSONA = 'foto_a_persona';

/**
 * IA28: con `AGENTE_MODO=modelo`, si el modelo falla, tarda más que el plazo o llega a un tope, la respuesta
 * es UNA frase neutra que pasa a una persona (nunca una plantilla comercial). En TRASPASO.
 */
export const MOTIVO_MODELO_SIN_RESPUESTA = 'modelo_sin_respuesta';
/** El texto cuando el modelo falla en un turno que el motor ya pasaba a una persona por su propio motivo. */
export const TEXTO_MODELO_SIN_RESPUESTA = 'Gracias por escribirnos 🌸 Quedó anotado y lo estamos revisando.';
/**
 * S3d: cuando el modelo falla y el motor no tiene texto para el turno, una pregunta que sigue la conversación
 * (nunca un traspaso por un error).
 */
export const TEXTO_SIGUE_SIN_MODELO = 'Cuéntame un poco más de lo que necesitas y te ayudo 🌸';

/** el respaldo porque se alcanzó el tope diario de tokens (`LLM_TOKENS_DIA`, `llm/agente-llm.ts`). */
export const FLAG_TOPE_DIARIO = 'llm_tope_diario';
/** la nota cuando el modelo no respondió porque se alcanzó el tope diario, no por un fallo puntual. */
export const NOTA_TOPE_DIARIO =
  // S3d: ya no pasa las conversaciones a personas; responde el motor de reglas, sin el modelo.
  'se alcanzó el tope diario de uso de la IA (LLM_TOKENS_DIA): hasta la medianoche el agente responde con el motor de reglas, sin el modelo. Revisar las respuestas y avisar al responsable técnico para revisar el tope';

/**
 * Motivos que SÍ pasan la conversación a personas (decisión del
 * responsable del CRM con el cliente: el agente responde todo). El resto de
 * motivos del motor y del modelo quedan como marca para el equipo.
 *  · riesgo_vital, urgencia_grave: mínimo de seguridad.
 *  · pide_humano: el cliente pidió explícitamente hablar con una persona.
 *  · contenido_inapropiado: «matar», «morir», «suicid…» que el detector de
 * riesgo vital no reconoció como intención: lo lee una persona.
 * lo sexual explícito ya no es este motivo sino
 *    `contenido_sexual`, que NO está aquí: se filtra y nunca pasa a una persona.
 *  · pausa: el corte (kill switch) del CRM.
 *  · incierto, fallido, envio_rechazado: el agente no pudo responder.
 */
export const TRASPASO: ReadonlySet<string> = new Set([
  'riesgo_vital',
  'urgencia_grave',
  'pide_humano',
  // AGN (criterios del encargo: traspaso en el mismo turno): cita para varias personas, pago/abono/link,
  // una solicitud ya contestada que se repite sin avanzar, y una foto o un archivo sin texto (respaldo de).
  'varias_personas',
  'pago_abono',
  // (M-18 de A-MAR): la queja pasa a una asesora en el mismo turno.
  'queja',
  'repite_sin_avanzar',
  // (M-19 de A-MAR): un síntoma o una reacción tras un servicio hecho pasa a una persona.
  'incidencia_tras_servicio',
  // SALUD-TRASPASO (.55 (ii) y l.119): un
  // medicamento, una condición de salud, un embarazo o la lactancia, una alergia, un síntoma o una complicación pasan a una
  // persona del equipo especializado en el mismo turno (ReglaNegocio, etiqueta consulta-negocio). La marca `especializado` del modelo
  // (anotar_para_equipo o la verificación de su salida) sigue siendo marca: el modelo no la ve (la puerta lo para antes).
  'especializado',
  'adjunto_foto',
  'adjunto_archivo',
  'contenido_inapropiado',
  'pausa',
  'incierto',
  'fallido',
  'envio_rechazado',
  // (V-08, «Pide datos y pasa a asesora»): con nombre, servicio, día y hora, la asesora confirma.
  MOTIVO_AGENDA_COMPLETA,
  // (F-01 de REV-AG): tras TOPE_PREGUNTAS_AGENDA preguntas seguidas sin entender, con lo que haya.
  MOTIVO_AGENDA_INCOMPLETA,
  // (F-05 de REV-AG): gestionar una cita que ya tiene (reprogramar, cancelar, confirmar, «ya pagué»).:
  // lo que el agente no puede resolver con la agenda, pasa al equipo.
  MOTIVO_GESTION_CITA,
  // insiste en una validación excepcional de un servicio fuera del catálogo.
  MOTIVO_FUERA_DE_CATALOGO,
  // (C-11, la revisión ): una cita a menos de 2 h no se autoagenda; la valida una persona, urgente.
  MOTIVO_AGENDA_MENOS_2H,
  // («debería agendarla, pedirle los datos y ahí sí pasarla a las asesoras»): con el día y los datos
  // del perfil (o si no los quiere dar), a una asesora, que le confirma la hora exacta.
  MOTIVO_AGENDA_LISTA,
  // la IA dejó la cita confirmada, o la apartó y no consiguió los datos.
  MOTIVO_AGENDA_IA_CONFIRMADA,
  MOTIVO_AGENDA_IA_SIN_DATOS,
  MOTIVO_AGENDA_OTRA_PERSONA,
  // IA28: con el modelo redactando, exige el precio exacto tras la explicación.
  MOTIVO_PRECIO_EXACTO,
  // IA28: el modelo no respondió (fallo, plazo o tope) en `AGENTE_MODO=modelo`: una frase neutra y a una persona.
  MOTIVO_MODELO_SIN_RESPUESTA,
  // AGN INT-AG (parte 2): MOTIVO_FOTO_A_PERSONA también pasa a personas, pero no está aquí a propósito: lo
  // decide `conFotos` (turnos/fotos.ts) solo con AGENTE_VISION encendido, y esta lista sale tal cual en /interno/prompt.
]);

/**
 * Saludo del negocio la primera vez que el agente escribe en un hilo
 *: el guion del bot anterior, sin el menú de
 * opciones. Es el de siempre con el cerebro apagado (vuelta atrás).
 * (responsable del CRM;dice que es el asistente
 * virtual del negocio.
 */
export const SALUDO_NEGOCIO = `Hola, bienvenida a ${DATOS_NEGOCIO.nombre} ✨ Será un gusto ayudarle.`;
// AGN el saludo ya no dice «Soy el asistente virtual del negocio» (también sin el cerebro).
// S3c: el primer mensaje vuelve a decirlo, pero no aquí: lo añade `conIdentificacionDelPrimero`
// (turnos/identificacion.ts) a la respuesta final del primer mensaje, la escriba el motor, el modelo o el cerebro.

/**
 * (cerebro RB-001 y guía de estilo de las asesoras), solo con el
 * cerebro encendido: la plantilla de saludo de las asesoras, con tuteo y SIN
 * «mi nombre es» (no hay una persona con nombre detrás). «Bienvenida» por
 * defecto (así saludan las asesoras) y «bienvenido» si quien escribe dice que es
 * un hombre (RB-141).
 * (responsable del CRM;donde la asesora dice su
 * nombre, el agente dice que es el asistente virtual del negocio.
 * (formato para WhatsApp, formato.ts): el saludo en su propia línea;
 * las mismas palabras.
 */
export const SALUDO_ASESORAS = `Hola, ¿cómo estás? Bienvenida a ${DATOS_NEGOCIO.nombre}.`;
/*
 * AGN con el cerebro, el primer mensaje no dice «asistente virtual» y saluda con la franja de
 * la ciudad o la que usó el cliente (`saludoPrimerMensaje`, naturalidad.ts); SALUDO_ASESORAS queda como la forma sin hora.
 */

/**
 * el primer mensaje del agente cuando una persona
 * del equipo ya le escribió al cliente (H2). Sin el saludo de bienvenida
 * (ya la saludaron), pero diciendo quién escribe ahora: si no, el cliente
 * creería que sigue hablando con la asesora. Sandbox: la misma línea neutra (sin tú ni usted ni emoji) que
 * la identificación del primer mensaje.
 */
export const IDENTIFICACION_TRAS_ASESORA = LINEA_IDENTIFICACION;

/**
 * (V-08, «mensaje inicial reiterativo»): una conversación NUEVA de Chatwoot de alguien que ya habló
 * con el agente en otra conversación hace poco (misma persona del CRM, identificada en los últimos
 * DIAS_CONTACTO_CONOCIDO días) no repite el saludo completo ni el aviso de datos: solo esto, que dice quién
 * escribe.
 */
export const ENCABEZADO_CONTACTO_CONOCIDO = '¡Hola! Qué gusto saludarte de nuevo.';
// AGN sin «asistente virtual» y sin «¡Hola de nuevo!» (la otra conversación pudo ser hace menos de 24 h).
/** ESTIMACIÓN (sin medir: el encargo V-08 propone 30 días). Ventana para «contacto conocido». */
export const DIAS_CONTACTO_CONOCIDO = 30;

/**
 * (v-06, «Macros en Chatwoot»): con esta etiqueta en la
 * conversación, el agente no responde ni pasa a personas (la atiende alguien del equipo); el turno queda
 * `omitido` con MOTIVO_IA_APAGADA. Riesgo vital y urgencia pasan a una persona igual (como la pausa).
 * Las macros que la ponen y la quitan las crea E23 (configurar-chatwoot.sh). El global sigue en el CRM.
 */
export const ETIQUETA_IA_APAGADA = 'ia-apagada';
/**
 * (reunión, E3-60: «pasan etiqueta a persona pero la IA sigue atendiendo»): el turno pasa la
 * conversación a una persona por un protocolo que dice que la IA deja de responder («Después, sigue atendiendo» en No; lo
 * pone el negocio en cada protocolo y, desde, ninguno lo trae por defecto). Al pasarla, `etiquetasDelPaso`
 * le pone `ia-apagada` (la misma de «Apagar IA»: desde ahí la IA calla y una persona la devuelve con «Que siga la IA») y la
 * nota lo dice.
 */
export const FLAG_IA_DETENIDA = 'ia_detenida';

export const MOTIVO_IA_APAGADA = 'ia_apagada_chat';

/**
 * con `AGENTE_HORARIO_IA=en-horario`, el turno se decidió fuera de
 * `AGENTE_HORARIO_IA_VENTANA` (turnos/horario.ts) y la IA no conversa: pasa la conversación al equipo sin
 * decirle nada al cliente (`fueraDeHorario`). Encenderlo contradice y C-35: necesita una D-nn.
 * El mismo texto es el motivo del turno y el flag (como MOTIVO_IA_APAGADA).
 */
export const MOTIVO_FUERA_DE_HORARIO = 'fuera_de_horario_ia';
export const FLAG_FUERA_DE_HORARIO = MOTIVO_FUERA_DE_HORARIO;
/** el motivo que el turno tenía en horario (`en_horario:agendar`): su etiqueta y su explicación van en la nota. */
export const PREFIJO_MOTIVO_EN_HORARIO = 'en_horario:';
/**
 * el turno es de una conversación que pasó al equipo el horario de la IA
 * (`motivo_escalado` = MOTIVO_FUERA_DE_HORARIO) sin que nadie del equipo le haya escrito desde entonces, y es riesgo
 * vital, urgencia: se atiende como en una conversación del bot (lo de hoy). Con el flag, el
 * envío no cuenta como «tomada» el `open` ni la asignación que dejó ese traspaso (CasosTurno).
 */
export const FLAG_TRAS_FUERA_DE_HORARIO = 'tras_fuera_de_horario_ia';

/** Lo que el turno sabe de quien escribe para saludarla (por código, sin preguntar). */
export interface PerfilSaludo {
  /** El cerebro está encendido y cargado: saludo de las asesoras (sin él, el de siempre, SALUDO_NEGOCIO). */
  asesoras?: boolean;
  /** Quien escribe dice que es un hombre: «bienvenido» (RB-141). */
  hombre?: boolean;
  /** AGN (punto 7): quien escribe dice que es una mujer: «bienvenida». Sin uno ni otro, la bienvenida neutra. */
  mujer?: boolean;
  /** Vuelve tras días sin escribir: «bienvenida nuevamente» (RB-130). */
  vuelve?: boolean;
}

/**
 * C4 (EVAL-REV A-11, conversaciones 867, 868 y 872): la bienvenida de lo que redacta el modelo, según lo que se sabe de
 * quien escribe (`PerfilSaludo`): «bienvenido» si dijo que es un hombre, «bienvenida» si dijo que es una mujer y, si no
 * se sabe, la neutra «te damos la bienvenida» (el modelo escribía «Bienvenido» sin ninguna pista y «bienvenida» a un
 * hombre). No toca «la bienvenida» (el sustantivo) ni «bienvenidos». Pura.
 */
export function bienvenidaSegunGenero(texto: string, saludo: Pick<PerfilSaludo, 'hombre' | 'mujer'>): string {
  const genero = saludo.hombre ? 'o' : saludo.mujer ? 'a' : null;
  // Auditoría de A2 (media 2): solo al comienzo, tras un signo o un emoji del saludo, o tras «hola», «días», «tardes» o
  // «noches»; nunca dentro de una frase («cualquier pregunta es bienvenida», «tu acompañante también es bienvenido»).
  return texto.replace(/(^|[¡!.?…🌸✨]\s*|\b(?:[Hh]ola|d[ií]as|tardes|noches)[,!]?\s+(?:y\s+)?)([Bb])ienvenid[oa](?:\/[oa]|\(a\))?(?![\p{L}\d])/gu, (_todo, pre: string, b: string) =>
    `${pre}${genero ? `${b}ienvenid${genero}` : `${b === 'B' ? 'Te' : 'te'} damos la bienvenida`}`,
  );
}

/** Horas sin actividad a partir de las cuales se saluda de nuevo (RB-130: «vuelve después de días»). */
export const HORAS_PARA_VOLVER_A_SALUDAR = 24;

/**
 * El saludo de quien vuelve tras no responder (RB-130), sin repetir el aviso de
 * datos.: tampoco repite la presentación del primer mensaje (ya se
 * dio en este hilo) y no dice nada de quien escribe: ni que es una persona ni
 * un nombre.
 */
export function resaludo(perfil: PerfilSaludo = {}): string {
  // AGN «¡Buenas tardes! Qué gusto saludarte de nuevo 🌸» con la franja de la ciudad del negocio, en vez de
  // «¡Hola de nuevo! Bienvenida nuevamente…». Solo se usa tras HORAS_PARA_VOLVER_A_SALUDAR (24 h) sin escribir.
  return perfil.asesoras ? saludoDeVuelta('') : `¡Hola de nuevo! ${perfil.hombre ? 'Bienvenido' : 'Bienvenida'} nuevamente a ${DATOS_NEGOCIO.nombre} 🌸`;
}

/**
 * Quita un «Hola»/«Buenas» del principio: detrás del saludo del negocio no
 * se repite.: también «¡Hola, Laura!» o «Buenas tardes.» del
 * modelo, la frase de saludo entera si es corta y termina en punto.
 */
export function sinHolaInicial(texto: string): string {
  // (F-11 de REV-AG, conversación 341): también «¡Buena tarde!», «Buena noche» (en singular).
  const frase = texto.replace(/^\s*¡?\s*(hola|buenas? tardes?|buenas? noches?|buenos d[ií]as|buen d[ií]a|buenas)\b[^.!?\n]{0,30}[.!?]+\s*/i, '');
  const sinHola = frase && frase !== texto ? frase : texto.replace(/^\s*¡?\s*(hola|buenas)\b[\s,.!¡]*/i, '');
  const sin = sinBienvenidaInicial(sinHola || texto);
  return sin ? sin.charAt(0).toUpperCase() + sin.slice(1) : texto;
}

/**
 * (V-08, causa 1 del saludo repetido): toda respuesta de una conversación ya identificada sale sin
 * «Hola/Bienvenida» al principio, también las plantillas del cerebro («¡Hola! Bienvenida a…», PR-001, PR-060,
 * RB-003…) que con «afirmar» salen tal cual. Es `sinHolaInicial` y, si quitó algo, también el emoji que quedaba
 * delante («🌸 Cuéntame…»). Si no quita nada, el texto queda igual.
 */
export function sinSaludo(texto: string): string {
  // A13: «Hola, sí atendemos el sábado.» no se quita entero (era la respuesta): solo «Hola,» (y un nombre detrás).
  const pegada = /^\s*¡?\s*(?:hola|buenas? tardes?|buenas? noches?|buenos d[ií]as|buen d[ií]a|buenas)\b(?:\s+\S+)?\s*,(?!\s*(?:¿|c[oó]mo\b|qu[eé] (?:tal|gusto)\b|buen[oa]s?\b|bienvenid|(?!(?:dra?|sra?)\.)\p{L}+[.!]))\s*[^.!?\n]{2,}\./iu.test(texto);
  const sin = pegada ? sinBienvenidaInicial(texto.replace(/^\s*¡?\s*(?:hola|buenas? tardes?|buenas? noches?|buenos d[ií]as|buen d[ií]a|buenas)\b(?:\s+\S+)?\s*,\s*/iu, '')) : sinHolaInicial(texto);
  // sinHolaInicial pone siempre la mayúscula: si solo cambió eso, no quitó nada.
  if (sin.toLowerCase() === texto.toLowerCase()) return texto;
  let limpio = sin.replace(EMOJI_INICIAL, '');
  // Detrás del «Hola…» de una plantilla, la presentación otra vez («Soy el asistente virtual de … negocio 🌸», RB-001;
  // «Este es el WhatsApp de … negocio 🌸», PR-060) y su bienvenida. Solo si hay algo detrás: nunca queda vacío. Una
  // respuesta que no empieza con «Hola» (TEXTO_IDENTIDAD) no llega aquí.
  const presentacion = PRESENTACION_REPETIDA.exec(limpio);
  if (presentacion && limpio.length > presentacion[0].length) {
    const resto = sinHolaInicial(limpio.slice(presentacion[0].length)).replace(EMOJI_INICIAL, '');
    if (resto) limpio = resto;
  }
  // Si solo era el saludo, se queda como estaba (nunca un mensaje vacío ni solo un emoji).
  return limpio ? limpio.charAt(0).toUpperCase() + limpio.slice(1) : texto;
}
const EMOJI_INICIAL = /^[\s🌸✨💖💗💕🤗😊]+/u;
const PRESENTACION_REPETIDA = /^(?:soy el asistente virtual|este es el whatsapp) de [^.!?;\n]*?(?:negocio ejemplo)\b[\s.!]*[🌸✨]*\s*/iu;

/**
 * (medido en la conversación 325): detrás de la presentación
 * («… Bienvenida, es un gusto tomar tu solicitud.») el modelo volvía a dar la
 * bienvenida («Bienvenida a Negocio Ejemplo, es un gusto
 * atenderte hoy 🌸»). Se quita esa primera frase si solo da la bienvenida (con
 * el nombre del negocio o «es un gusto»), nunca si pregunta algo. Un punto de
 * abreviatura («Prof.», «S.A.») no cierra la frase (A10): entonces no se quita.
 */
const BIENVENIDA_INICIAL = /^\s*(?:[🌸✨💖💗💕🤗😊]\s*)*¡?\s*bienvenid[ao]s?\b[^.!?¿\n]{0,140}?(?:(?<!(?:^|[^\p{L}])(?:dra?|\p{L}))[.!]+(?=\s|$)|\s*[🌸✨💖💗💕🤗😊]+)\s*/iu;
function sinBienvenidaInicial(texto: string): string {
  const m = BIENVENIDA_INICIAL.exec(texto) ?? GUSTO_INICIAL.exec(texto);
  if (!m) return texto;
  const n = normalizar(m[0]);
  if (!/\b(negocio|ejemplo|gusto|placer)\b/.test(n)) return texto;
  const resto = texto.slice(m[0].length);
  return resto.trim() ? resto : texto;
}
/**
 * (F-11 de REV-AG, conversación 344): detrás de la presentación («… es un gusto tomar tu solicitud.»), una
 * frase inicial que solo dice «Es un gusto atenderte» (o «un placer ayudarte») tampoco se repite. Nunca si pregunta.
 */
const GUSTO_INICIAL = /^\s*(?:[🌸✨💖💗💕🤗😊]\s*)*¡?\s*(?:es|será|sera) un (?:gusto|placer) (?:atenderte|ayudarte|saludarte|atenderla|ayudarle|tenerte)[^.!?¿\n]{0,60}?(?:[.!]+(?=\s|$)|\s*[🌸✨💖💗💕🤗😊]+)\s*/iu;

/**
 * Lo que va antes de la primera respuesta: el saludo del negocio, que dice
 * que quien escribe es el asistente virtual del negocio. Sustituye a «sin anuncio de
 * IA» en este punto. El texto vive aquí, no en `textoIdentificacion` del CRM.
 * Si el cliente pregunta después, responde ReglaHumanidad.
 */
export function presentacion(perfil: PerfilSaludo = {}, variante?: number): string {
  // con el nombre publicado en «Datos del negocio» (SALUDO_NEGOCIO es el de siempre).
  if (!perfil.asesoras) return `Hola, bienvenida a ${DATOS_NEGOCIO.nombre} ✨ Será un gusto ayudarle.`;
  // AGN la franja de la ciudad del negocio, sin «asistente virtual» (decidir la ajusta al saludo del cliente).
  // Q4 cambio 8 (auditoría): con la semilla de la conversación, la bienvenida variada (sin ella, la de siempre).
  return saludoPrimerMensaje('', { hombre: perfil.hombre, mujer: perfil.mujer, variante });
}

/**
 * Lo que va delante del primer mensaje del agente en un hilo: la presentación
 * o, si una persona del equipo ya le escribió (H2), solo la identificación.
 * Lo usan el motor (decidir) y el camino del modelo y de la voz (CasosTurno).
 */
/**
 * Q4 cambio 8 (auditoría): la semilla de la bienvenida variada del primer mensaje. A quien escribe en inglés,
 * ninguna: las frases nuevas no tienen traducción aprobada (`conocimiento/ingles.json`) y el primer mensaje entero
 * saldría en español con el aviso «only available in Spanish»; la de siempre sí la tiene.
 */
function varianteDelSaludo(texto: string, opciones: Pick<OpcionesDecidir, 'varianteSaludo'>): number | undefined {
  return opciones.varianteSaludo !== undefined && idiomaDelTexto(texto) !== 'en' ? opciones.varianteSaludo : undefined;
}

export function encabezadoPrimerMensaje(perfil: PerfilSaludo = {}, asesoraEscribio = false, contactoConocido = false, variante?: number): string {
  // (V-08): quien ya habló con el agente en otra conversación reciente, el encabezado corto.
  // la línea con el nombre publicado en «Datos del negocio» (IDENTIFICACION_TRAS_ASESORA es la de siempre).
  return asesoraEscribio ? lineaIdentificacion(null) : contactoConocido ? ENCABEZADO_CONTACTO_CONOCIDO : presentacion(perfil, variante);
}

/**
 * La primera respuesta del hilo termina con una sola línea de aviso de la
 * política de datos: no pide «ACEPTO» ni condiciona nada. Con
 * riesgo vital o emergencia no se añade: ese mensaje es solo ayuda.
 */
export function conAvisoDeDatos(texto: string): string {
  return texto.includes(avisoDatos()) ? texto : `${texto}\n\n${avisoDatos()}`;
}
const GUARDA = new GuardaPrecios();

/**
 * H13 y AGN (se elimina «Recibí tu archivo, pero no puedo abrir fotos…»): lo que recibe la
 * cliente cuando manda solo un archivo y la conversación es del bot, mientras la lectura de fotos no exista o
 * falle. Una foto: «¡Gracias por la foto! 🌸» y pasa a contact center con la nota «El cliente envió una foto;
 * revisarla». Otro archivo (audio sin transcribir, documento, video, ubicación…): lo mismo con su nombre. Un sticker:
 * nada de frases de sistema; la conversación sigue (sin respuesta, salvo el saludo si es el primer mensaje).
 */
export const TEXTO_GRACIAS_FOTO = IA_POR_DEFECTO.mensajesFijos.graciasFoto;
export const MOTIVO_ADJUNTO_FOTO = 'adjunto_foto';
export const MOTIVO_ADJUNTO_ARCHIVO = 'adjunto_archivo';
const NOMBRE_DEL_ADJUNTO: Record<string, string> = { image: 'la foto', audio: 'el audio', video: 'el video', file: 'el documento', location: 'la ubicación', contact: 'el contacto' };
/**
 * (E5,; auditoría): un mensaje que WhatsApp no deja ver (`no_soportado`: Chatwoot lo marca
 * `is_unsupported`; no es un archivo) recibía «¡Gracias por el archivo!». Ahora se le dice lo que pasó y se le pide que lo
 * escriba.
 */
export const TEXTO_MENSAJE_NO_DISPONIBLE = 'Ese mensaje no me llegó completo por aquí 🌸 ¿Me lo escribes de nuevo, por favor?';
/** El agradecimiento por un archivo (sin decir que no lo puede abrir). */
export function textoGraciasAdjunto(tipos: readonly string[]): string {
  if (tipos.includes('image')) return mensajeFijo('graciasFoto');
  if (tipos.includes('no_soportado') && !tipos.some((t) => t in NOMBRE_DEL_ADJUNTO)) return TEXTO_MENSAJE_NO_DISPONIBLE;
  const tipo = tipos.find((t) => t in NOMBRE_DEL_ADJUNTO);
  return tipo ? `¡Gracias por ${NOMBRE_DEL_ADJUNTO[tipo]}! 🌸` : '¡Gracias por el archivo! 🌸';
}

/** Lo que el turno sabe además del texto (H13, H2). */
export interface OpcionesDecidir {
  /**
   * Q4 cambio 8: semilla de la conversación para variar la bienvenida del primer mensaje (la misma conversación,
   * la misma frase). Sin ella, la bienvenida de siempre.
   */
  varianteSaludo?: number;
  /**
   * H13: el mensaje no trae texto, solo adjuntos (sus `file_type`). Pasa a
   * personas con la etiqueta `adjunto-sin-texto`; si la conversación es del
   * bot, con un aviso breve al cliente.
   */
  adjunto?: readonly string[] | null;
  /**
   * H2: una persona del equipo ya le escribió al cliente en esta
   * conversación (leído de Chatwoot con el usuario técnico de lectura). La
   * primera respuesta del agente no repite el saludo de bienvenida de la
   * negocio: solo la identificación como asistente virtual, que es obligatoria
   * (IDENTIFICACION_TRAS_ASESORA).
   */
  asesoraEscribio?: boolean;
  /** (cerebro): para el saludo (bienvenido/bienvenida, de nuevo tras días). */
  saludo?: PerfilSaludo;
  /**
   * el cerebro está encendido y cargado. Sin él, el motor es el de
   * antes: ni botones del menú, ni objeciones, ni saludo de las
   * asesoras, ni «bienvenida nuevamente».
   */
  cerebro?: boolean;
  /**
   * un turno anterior de esta conversación ya fue contenido
   * sexual explícito (flag FLAG_CONTENIDO_SEXUAL). Si este también lo es, no se
   * responde: solo la etiqueta, sin otra nota (FLAG_SIN_NOTA).
   */
  contenidoSexualPrevio?: boolean;
  /**
   * (`AGENTE_PIDE_PERSONA=ofrecer`): si pide una persona, el
   * agente le ofrece primero su ayuda (aún no se le ofreció en esta conversación).
   */
  ofrecerAntesDePasar?: boolean;
  /** el último turno del agente en esta conversación fue ese ofrecimiento. */
  personaRecienOfrecida?: boolean;
  /**
   * (V-08): la misma persona del CRM tuvo otra conversación identificada en los últimos
   * DIAS_CONTACTO_CONOCIDO días. El primer mensaje de esta lleva ENCABEZADO_CONTACTO_CONOCIDO y no repite el aviso.
   */
  contactoConocido?: boolean;
  /** (v-06): la conversación tiene la etiqueta ETIQUETA_IA_APAGADA (leída del evento de Chatwoot). */
  iaApagada?: boolean;
  /** (V-08): lo que ya se sabe para agendar en esta conversación (CasosTurno.estadoAgenda). */
  agenda?: EstadoAgenda | null;
  /** (fase 2,.3): lo que respondió el calendario de la IA (solo encendido; CasosTurno decide otra vez con él). */
  agendaIa?: ResultadoAgendaIa | null;
  /**
   * (`AGENTE_AGENDA_TRASPASO`, encendido por defecto): la agenda pregunta el día y la franja, pide los
   * datos del perfil y pasa a una asesora (MOTIVO_AGENDA_LISTA). Solo con el cerebro (la agenda por código). Ausente o
   * `false`: la agenda de antes.
   */
  agendaTraspaso?: boolean;
  /**
   * (`AGENTE_AGENDA_IA_CONFIRMA`, encendido por defecto): con la Agenda de la IA, al apartar pide los
   * datos de y confirma la reserva. `false`: aparta y pasa a la asesora, como antes.
   */
  agendaIaConfirma?: boolean;
  /**
   * AGN el turno responde a una ráfaga (`AGENTE_RAFAGA_ESPERA_S` > 0): `texto` son todos sus
   * mensajes en orden, `mensajes` cuántos son y `ultimo` el último tal cual. Con 2 o más, `ajustarARafaga`. Ausente
   * (siempre con la espera en 0): nada cambia.
   */
  rafaga?: { mensajes: number; ultimo: string } | null;
  /**
   * el instante del turno (CasosTurno lo da con `relojAgenda`, el reloj del horario publicado; las
   * pruebas lo fijan). Fuera del horario de atención humana, el texto de un
   * traspaso dice cuándo escribe una persona en vez de «ya te comunico» (riesgo vital y urgencia, su texto de siempre).
   * Ausente (las pruebas que no lo dan): como en horario.
   */
  ahora?: Date;
  /**
   * ANUNCIO (conv 816): la frase del anuncio de origen (`fraseDelAnuncio`, anuncio.ts). En el primer mensaje
   * que solo saluda o asiente («Buen día», «Si sra», «Info»), es el cuerpo de la respuesta del motor en vez de «¿En qué
   * te puedo ayudar?» (la referencia del modelo y su respaldo), con FLAG_ANUNCIO_SALUDO. Ausente: nada cambia.
   */
  fraseAnuncio?: string | null;
}

/**
 * AGN lo que el motor respondió y se puede cambiar por una despedida: conversación sin efectos (sin traspaso,
 * sin autorización, sin datos, sin agenda, sin salud).
 */
const DESPEDIBLES = new Set([
  'respaldo',
  'saludo',
  'servicio',
  'precio_bloqueado',
  'precio_asesoria',
  'objecion',
  'despedida',
  'informacion_negocio',
  'pagos',
  'boton_menu',
  'mas_informacion_con_interes',
]);
const despedible = (flag: string) => DESPEDIBLES.has(flag) || flag.startsWith('objecion_') || flag.startsWith('boton_');

/**
 * AGN la respuesta del motor a una ráfaga de 2 o más mensajes, que se responde UNA vez. Pura.
 *  · Si el último mensaje se despide («Gracias buscaré otra opción», `seDespide`) y lo que el motor iba a responder
 *    es conversación sin efectos, la despedida corta (TEXTO_DESPEDIDA), no otra oferta de agendar: el caso real del
 *    encargo recibía dos despedidas y dos «¿Te ayudo a agendar tu asesoría?».
 *  · Si la ráfaga pregunta el precio y nombra un servicio con descripción pública («quiero info de plan premium» /
 *    «cuánto vale»), esa descripción va delante del texto del precio: la respuesta cubre las dos cosas. La guarda de
 *    precios se aplica después, igual que siempre.
 * Lo demás (traspasos, urgencias, autorización, agenda, salud), tal cual.
 */
export function ajustarARafaga(
  resuelta: SalidaRegla,
  turno: Pick<TurnoConAgenda, 'textoNormalizado' | 'servicios'>,
  rafaga: OpcionesDecidir['rafaga'],
  /**
   * AGN INT-AG (choque ×): con el cerebro, la despedida es la de (`salidaDeCierre`: rechazo,
   * despedida; con su flag `rechazo`, que la memoria usa para no volver a ofrecer agendar), del ÚLTIMO mensaje. Así hay
   * un solo cierre (ReglaCierre ya mira solo el último mensaje de la ráfaga y sus flags `cierre_*` no son despedibles:
   * nunca se reemplaza un cierre por otro). Sin el cerebro, la de.
   */
  conCerebro = false,
): SalidaRegla {
  if (!rafaga || rafaga.mensajes < 2 || resuelta.escalar || resuelta.consentimiento !== null || resuelta.marcarReferente) return resuelta;
  if (conCerebro) {
    const tipo = resuelta.flags.every(despedible) ? cierreDeRafaga(normalizar(rafaga.ultimo)) : null;
    if (tipo) {
      const cierre = salidaDeCierre(tipo);
      return { ...cierre, flags: [...cierre.flags, 'despedida_rafaga'] };
    }
  } else if (seDespide(normalizar(rafaga.ultimo)) && resuelta.flags.every(despedible)) {
    return salida({ texto: TEXTO_DESPEDIDA, flags: ['despedida', 'despedida_rafaga'] });
  }
  if (resuelta.flags.includes('precio_bloqueado') && !resuelta.flags.includes('precio_asesoria')) {
    const servicio = turno.servicios.find((p) => p.descripcionPublica.trim() && turno.textoNormalizado.includes(normalizar(p.nombre)));
    if (servicio) return { ...resuelta, texto: `${servicio.descripcionPublica.trim()}\n\n${resuelta.texto}`, flags: [...resuelta.flags, 'rafaga_servicio'] };
  }
  return resuelta;
}

/**
 * R11 (A03): se opone a la publicidad y pide además otra cosa (`oponePublicidadYPideOtraCosa`): la respuesta del turno (la
 * agenda, el precio…) empieza confirmándole que no recibirá publicidad, y el turno lleva la marca para que una persona
 * registre la oposición. Nunca con un riesgo vital o una urgencia (su texto fijo va solo). Pura.
 */
export function conOposicionALaPublicidad(resuelta: SalidaRegla, turno: Pick<Turno, 'textoNormalizado' | 'consentimiento'>): SalidaRegla {
  if (!oponePublicidadYPideOtraCosa(turno) || !resuelta.texto.trim()) return resuelta;
  if (['riesgo_vital', 'urgencia_grave', 'solicitud_datos', 'revocacion_datos'].includes(resuelta.motivoEscalado ?? '')) return resuelta;
  return { ...resuelta, texto: `${TEXTO_OPONE_PUBLICIDAD}\n\n${resuelta.texto}`, flags: [...resuelta.flags, FLAG_OPONE_PUBLICIDAD] };
}

// Promociones: la «promoción permanente de spa» que se leía de
// `conocimiento/base-conocimiento.json` para la nota al equipo se retiró. La única fuente de promociones es el módulo
// «Promociones» del CRM; el agente con IA conoce las vigentes por sus HECHOS (`cerebro/hechos.ts`).

/** EVAL-REV A3 (B cambio 4): es al menos la segunda vez que pregunta el precio de un servicio («insiste»). */
export const FLAG_PRECIO_INSISTE = 'precio_insiste';

/** (C-09): la marca de la regla 5 de (ya existía como motivo del modelo: nota y etiqueta `escalado-agente`). */
export const MOTIVO_DUDA_SIN_RESPUESTA = 'duda_sin_respuesta';

/** el motivo del contenido sexual explícito. No está en TRASPASO: es una marca. */
export const MOTIVO_CONTENIDO_SEXUAL = 'contenido_sexual';
/** El flag que deja todo turno de contenido sexual explícito: la conversación lo busca para no responder otra vez. */
export const FLAG_CONTENIDO_SEXUAL = 'guarda_contenido_sexual';
/** La segunda vez y siguientes: sin respuesta. */
export const FLAG_CONTENIDO_SEXUAL_REPETIDO = 'contenido_sexual_repetido';
/** Una marca que solo pone la etiqueta: la nota ya se dejó la primera vez (CasosTurno.marcarEnSilencio). */
export const FLAG_SIN_NOTA = 'sin_nota';

/**
 * con la agenda en curso, lo que el cliente dice de sus datos lo responde la guarda de protección de datos (ReglaSolicitudDatos,
 * ReglaRevocaConsentimiento, antes que la agenda en la cadena), con su texto. Desde ahí la agenda nunca le pide los datos
 * (`agenda:perfil_no`). Si lo que dice es que no quiere darlos por el chat («no quiero dar mis datos») y ya dio el día, la
 * conversación pasa además a una asesora (MOTIVO_AGENDA_LISTA) que le confirma la hora, con la etiqueta de datos personales
 * para que confirme con ella qué pide. Sin la agenda en curso o sin, el turno tal cual. Pura.
 */
export function conAgendaTrasSusDatos(resuelta: SalidaRegla, turno: TurnoConAgenda): SalidaRegla {
  const agenda = turno.agenda;
  const sobreDatos = resuelta.motivoEscalado === 'solicitud_datos' || resuelta.motivoEscalado === 'revocacion_datos';
  // con una reserva de la Agenda de la IA apartada, igual que: desde aquí no se le piden los datos y, si lo
  // que dice es que no los quiere dar por el chat, la reserva sigue apartada y pasa a una asesora (MOTIVO_AGENDA_IA_SIN_DATOS)
  // con el texto de la guarda de protección de datos delante (ya le dice que se respeta su decisión).
  const reservaIa = agenda?.enCurso ? (agenda.reservaIa ?? null) : null;
  if (reservaIa && sobreDatos) {
    if (resuelta.motivoEscalado !== 'solicitud_datos' || !rehusaDarDatos(turno.textoNormalizado)) {
      return { ...resuelta, flags: [...resuelta.flags, `${PREFIJO_AGENDA}perfil_no`] };
    }
    const datos = { servicio: agenda!.servicio, dia: agenda!.dia, hora: agenda!.hora, nombre: false, ...(agenda!.perfil?.length ? { perfil: agenda!.perfil } : {}), perfilNo: true };
    return {
      ...resuelta,
      texto: `${resuelta.texto}\n\n${textoSinDatosIa(reservaIa.inicio).replace(/^Entiendo, sin problema 🌸 /, '')}`,
      escalar: true,
      motivoEscalado: MOTIVO_AGENDA_IA_SIN_DATOS,
      flags: [...resuelta.flags, 'tambien_datos', FLAG_AGENDA, FLAG_AGENDA_TRASPASADA, `${PREFIJO_RESERVA}${reservaIa.id}`, `${PREFIJO_INICIO}${reservaIa.inicio}`, ...flagsDeAgenda(datos)],
    };
  }
  if (!turno.agendaTraspaso || !agenda?.enCurso || !sobreDatos) return resuelta;
  const datos = { servicio: agenda.servicio, dia: agenda.dia, hora: agenda.hora, nombre: false, ...(agenda.perfil?.length ? { perfil: agenda.perfil } : {}), perfilNo: true };
  if (resuelta.motivoEscalado !== 'solicitud_datos' || !agenda.dia || !rehusaDarDatos(turno.textoNormalizado)) {
    return { ...resuelta, flags: [...resuelta.flags, `${PREFIJO_AGENDA}perfil_no`] };
  }
  return {
    ...resuelta,
    texto: `${resuelta.texto}\n\n${TEXTO_TRASPASO_HORA}`,
    escalar: true,
    motivoEscalado: MOTIVO_AGENDA_LISTA,
    flags: [...resuelta.flags, 'tambien_datos', FLAG_AGENDA, FLAG_AGENDA_COMPLETA, FLAG_AGENDA_D196, ...flagsDeAgenda(datos)],
  };
}

/**
 * Decide un turno sin tocar red ni base: la misma lógica que tenía
 * `CasosChatbot.responder()` en el CRM (motor, guarda de precios, tono, texto
 * de identificación la primera vez), más dos reglas que antes no existían:
 *
 *  1. **Quien atiende lo dice Chatwoot.** Solo se responde si la conversación
 *     está en `pending`; en `open` la atiende una persona y el agente calla.
 *  2. **El corte por canal cuenta.** Antes solo se leían la pausa global y la
 *     de cuenta.
 *
 * El contexto llega `null` cuando no hace falta pedirlo (conversación que ya
 * no es del bot): así una conversación atendida por personas no genera
 * llamadas al CRM.
 *
 * `previos`: los mensajes entrantes recientes de
 * la misma conversación, anteriores al actual y en orden, tal como los apuntó
 * el webhook en el Redis sin persistencia del agente (5 minutos). Los
 * detectores de riesgo los miran junto al actual; la respuesta y lo que se
 * registra siguen siendo del actual. llegan también cuando la
 * conversación no es del bot, y entonces solo los mira el riesgo vital.
 */
export function decidir(
  texto: string,
  estadoChatwoot: string,
  actual: EstadoConversacion,
  contexto: ContextoAgente | null,
  previos: readonly string[] = [],
  opciones: OpcionesDecidir = {},
): Decision {
  const adjunto = opciones.adjunto && opciones.adjunto.length ? opciones.adjunto : null;
  const callar = (motivo: string): Decision => ({
    respuesta: null,
    escalar: false,
    marca: false,
    motivo,
    flags: [],
    consentimiento: null,
    marcarReferente: false,
    siguiente: actual,
  });

  // b: el riesgo vital avisa a las personas aunque el bot no responda
  // (la atiende una persona, ya estaba escalada o hay un corte): nota privada y
  // etiqueta `riesgo-vital`, sin mensaje al cliente.
  const vital = enRafaga(riesgoVital, texto, previos);
  const avisarSinResponder = (por: string): Decision => ({
    respuesta: null,
    escalar: true,
    marca: false,
    motivo: 'riesgo_vital',
    flags: ['riesgo_vital', por],
    consentimiento: null,
    marcarReferente: false,
    siguiente: { ...actual, estado: 'escalada' },
  });
  // Atendida por una persona: solo nota y etiqueta (no se reasigna ni se reabre: ya la tiene alguien).
  if (estadoChatwoot !== 'pending') return vital ? avisarSinResponder('riesgo_vital_con_personas') : callar('atendida_por_personas');
  if (actual.estado === 'escalada') return vital ? avisarSinResponder('ya_escalada') : callar('ya_escalada');
  // (v-06): la IA apagada en este chat (etiqueta `ia-apagada`): ni respuesta ni paso a personas ni
  // nota; el turno queda `omitido`. Riesgo vital y urgencia pasan a una persona como con la pausa
  // (sin texto al cliente). No hace falta el contexto del CRM: CasosTurno no lo pide.
  if (opciones.iaApagada) {
    const urgencia = !vital && enRafaga(hayEmergencia, texto, previos);
    if (!vital && !urgencia) return { ...callar(MOTIVO_IA_APAGADA), flags: [MOTIVO_IA_APAGADA] };
    return {
      respuesta: null,
      escalar: true,
      marca: false,
      motivo: vital ? 'riesgo_vital' : 'urgencia_grave',
      flags: [MOTIVO_IA_APAGADA, vital ? 'riesgo_vital' : 'urgencia_grave', ...(adjunto ? ['tambien_adjunto'] : [])],
      consentimiento: null,
      marcarReferente: false,
      siguiente: { ...actual, estado: 'escalada' },
    };
  }
  if (!contexto) throw new Error('Falta el contexto del CRM para una conversación del bot.');

  const { pausa } = contexto;
  if (pausa.global || pausa.cuenta || pausa.canal) {
    // Sin respuesta y a personas: un corte no puede dejar al cliente
    // hablando sola. Con riesgo vital, con su motivo y su etiqueta.
    return {
      respuesta: null,
      escalar: true,
      marca: false,
      motivo: vital ? 'riesgo_vital' : 'pausa',
      flags: ['pausa_' + (pausa.global ? 'global' : pausa.cuenta ? 'cuenta' : 'canal'), ...(vital ? ['riesgo_vital'] : []), ...(adjunto ? ['tambien_adjunto'] : [])],
      consentimiento: null,
      marcarReferente: false,
      siguiente: { ...actual, estado: 'escalada' },
    };
  }

  // H13: solo un archivo. Pasa a personas (motivo `adjunto_sin_texto`; con riesgo vital en la
  // ráfaga, ese motivo y además la etiqueta del adjunto) con un aviso breve. Nunca llega al modelo.
  // sin riesgo vital, el adjunto queda como marca (etiqueta y nota) y el agente sigue.
  if (adjunto) return decidirAdjunto(adjunto, vital, actual, contexto, opciones, callar);

  const conCerebro = opciones.cerebro === true;
  // AGN lo que se dijo en los turnos anteriores (flag `agenda:nat=…`), solo con el cerebro.
  const memoria = conCerebro ? (opciones.agenda?.memoria ?? null) : null;
  const turno: TurnoConAgenda = {
    textoNormalizado: normalizar(texto),
    rafagaNormalizada: normalizar(unirRafaga(previos, texto)),
    consentimiento: actual.consentimiento,
    yaSePidioConsentimiento: actual.identificada,
    recurrente: contexto.recurrente,
    servicios: contexto.servicios,
    costoAsesoriaCop: contexto.ajustes.costoAsesoriaCop,
    insistenciasPrecio: actual.insistenciasPrecio,
    nombreReferente: contexto.referente,
    ofrecerAntesDePasar: opciones.ofrecerAntesDePasar === true,
    // AGN también si el último mensaje fue la respuesta de identidad («Si prefieres, te comunico con una
    // asesora»): un «sí» la pasa, sin depender de AGENTE_PIDE_PERSONA.
    personaRecienOfrecida: opciones.personaRecienOfrecida === true || memoria?.u === true,
    agenda: opciones.agenda ?? null,
    agendaIa: opciones.agendaIa ?? null,
    // la agenda que pasa a una asesora con el día y los datos (solo con el cerebro: la agenda por código).
    agendaTraspaso: conCerebro && opciones.agendaTraspaso === true,
    // la IA confirma la reserva con los datos (encendido salvo que se diga lo contrario).
    agendaIaConfirma: opciones.agendaIaConfirma !== false,
    // el reloj de este turno también para la agenda (antes ReglaAgenda usaba el del sistema).
    ...(opciones.ahora ? { ahora: opciones.ahora } : {}),
  };
  const saludo: PerfilSaludo = conCerebro ? { ...opciones.saludo, asesoras: true } : {};
  // AGN una ráfaga de varios mensajes (espera encendida) se responde una vez (ajustarARafaga); sin ella, igual.
  const resuelta = conOposicionALaPublicidad(conAgendaTrasSusDatos(ajustarARafaga((conCerebro ? MOTOR_CEREBRO : MOTOR).resolver(turno), turno, opciones.rafaga ?? null, conCerebro), turno), turno);
  // fuera del horario de atención humana, el traspaso dice cuándo escribe una persona, nunca «ya te
  // comunico» (horario.ts). Riesgo vital y urgencia, su texto de siempre (la línea 106, el 123, urgencias).
  const cuando = cuandoEscribeUnaPersona(opciones.ahora);
  // (punto 13, e2e): con la cita ya confirmada por la IA no se le promete que «una persona te escribe».
  const alHorario =
    cuando && resuelta.escalar && TRASPASO.has(resuelta.motivoEscalado ?? '') && resuelta.motivoEscalado !== MOTIVO_AGENDA_IA_CONFIRMADA && !esUrgente(resuelta.motivoEscalado, resuelta.flags);
  // R6 (H18): con un tema de salud y la próxima atención lejos, la línea de urgencias; R11c Q2: con cuándo escribe una persona.
  const cruda = alHorario ? { ...resuelta, texto: sinPromesaInmediata(resuelta.texto, cuando, { sensible: esMotivoSensible(resuelta.motivoEscalado), ...sintomaSiSeSabe(hayUnaAlerta(resuelta.flags, texto)) }) } : resuelta;
  const filtrada = GUARDA.filtrar(
    cruda.texto,
    contexto.servicios.map(p => p.precioReferenciaCop),
    contexto.ajustes.costoAsesoriaCop,
  );
  // R10 (AB06 T3): el texto fijo de una guarda que ya se le dijo en esta conversación, con otras palabras (la guarda y su
  // marca siguen iguales; ver TEXTO_GUARDA_OTRA_VEZ).
  const guardaYaDicha = cruda.flags.some(esGuardaDeRechazo) && Boolean(memoria?.h.includes(huella(frasesDelCuerpo(cruda.texto)[0] ?? '')));
  const tono = FabricaTono.desde(contexto.ajustes.tono).envolver(guardaYaDicha ? TEXTO_GUARDA_OTRA_VEZ : filtrada.texto, contexto.persona.nombre);
  // la primera vez, el saludo del negocio y la identificación; con riesgo vital, sin el saludo alegre.
  // H2: si una asesora ya le escribió, tampoco se repite el saludo de bienvenida (la identificación, sí).
  // la primera respuesta termina con la línea de aviso de datos (salvo riesgo vital o emergencia).
  // el saludo decía que es el asistente virtual. AGN ya no lo
  // dice; si el cliente lo pregunta, TEXTO_IDENTIDAD entero (también en el primer mensaje).
  // (auditoría): tampoco con un «no acepto» que se registra (no se le dice «al escribirnos aceptas»).
  const ayuda = cruda.motivoEscalado === 'riesgo_vital' || cruda.motivoEscalado === 'urgencia_grave';
  // (V-08): a un contacto conocido (otra conversación reciente identificada) no se le repite el aviso.
  const aviso = (t: string) =>
    cruda.consentimiento === 'rechazado' || opciones.contactoConocido ? t : conAvisoDeDatos(t);
  // lo que el motor manda al equipo pasa a personas solo si es TRASPASO; si no, es una marca.
  const atencion = cruda.escalar || filtrada.filtrado;
  let motivo = cruda.escalar ? cruda.motivoEscalado : filtrada.filtrado ? 'fuga_precio' : null;
  let escalar = atencion && motivo !== null && TRASPASO.has(motivo);
  let marca = atencion && !escalar;
  // (F-02): con la agenda en curso, si la deja («no, gracias», «nada más», una objeción), deja de estar en curso.
  // «no quiero dar mis datos» no deja la agenda (con el día, pasa a una asesora sin ellos).
  const cierraAgenda =
    turno.agenda?.enCurso === true && !cruda.flags.includes(FLAG_AGENDA) && cierraLaAgenda(turno.textoNormalizado) && !(turno.agendaTraspaso && rehusaDarDatos(turno.textoNormalizado));
  // EVAL-REV A3 (B cambio 4): pregunta el precio de un servicio y ya lo había preguntado antes en la conversación.
  const insistePrecio = cruda.flags.includes('precio_bloqueado') && !cruda.flags.includes('precio_asesoria') && actual.insistenciasPrecio + 1 >= textosDelAgente().precio.ofreceAsesoraEn;
  let flags = [
    ...cruda.flags,
    ...(insistePrecio ? [FLAG_PRECIO_INSISTE] : []),
    ...(filtrada.filtrado ? ['fuga_precio_bloqueada'] : []),
    ...(atencion ? senalesAdicionales(texto, cruda.motivoEscalado, actual.consentimiento, previos).filter((f) => !cruda.flags.includes(f)) : []),
    ...(cierraAgenda ? [FLAG_AGENDA_CERRADA] : []),
  ];
  // (M-12): la referencia de la web queda en el flag `ref:` aunque el turno siga el flujo normal (atribución).
  const refWeb = conCerebro ? referenciaWeb(texto) : null;
  if (refWeb && !flags.includes(`${PREFIJO_REF_WEB}${refWeb}`)) flags.push(`${PREFIJO_REF_WEB}${refWeb}`);

  // si ya hubo contenido sexual explícito en la
  // conversación y este mensaje también lo es, no se responde; solo la etiqueta (sin repetir la nota) y el
  // flag. Nunca pasa a una persona por esto. Si después escribe algo del negocio, se responde normal.
  if (motivo === MOTIVO_CONTENIDO_SEXUAL && opciones.contenidoSexualPrevio) {
    return {
      respuesta: null,
      escalar: false,
      marca: true,
      motivo,
      flags: [...new Set([...flags, FLAG_CONTENIDO_SEXUAL_REPETIDO, FLAG_SIN_NOTA])],
      consentimiento: null,
      marcarReferente: false,
      siguiente: actual,
    };
  }

  // ANUNCIO (conv 816: a «Buen día» / «Si sra» tras tocar el anuncio de plan de seguimiento respondió «¿en qué
  // te puedo ayudar?», copiando la referencia del motor): en el primer mensaje que solo saluda o asiente, sin pregunta y
  // sin nombrar un servicio, el cuerpo es la frase del anuncio. Nunca en un traspaso, una marca, una guarda, con una
  // asesora que ya le escribió (sale antes, arriba).
  const conAnuncio =
    Boolean(opciones.fraseAnuncio) &&
    !actual.identificada &&
    !ayuda &&
    !escalar &&
    !marca &&
    !opciones.asesoraEscribio &&
    cruda.flags.length > 0 &&
    cruda.flags.every((f) => f === 'saludo' || f === 'respaldo') &&
    !preguntaExplicita(texto) &&
    tratamientosEn(texto).length === 0;
  const cuerpoMotor = conAnuncio && opciones.fraseAnuncio ? opciones.fraseAnuncio : tono;

  let respuesta: string | null;
  let natural: ContextoNatural | undefined;
  if (!conCerebro) {
    // (V-08): ya identificada, sin «Hola/Bienvenida» al principio.
    // (hallazgo bajo de A7): tras la identificación por una asesora previa, a «¿eres un bot?» solo la oferta
    // de una persona (la identificación ya lo dijo). AGN en los demás casos, TEXTO_IDENTIDAD entero.
    const cuerpoPrimera = cruda.texto === TEXTO_IDENTIDAD && opciones.asesoraEscribio ? FabricaTono.desde(contexto.ajustes.tono).envolver(OFERTA_PERSONA, contexto.persona.nombre) : cuerpoMotor;
    respuesta = formatearMensaje(
      actual.identificada || ayuda
        ? actual.identificada && !ayuda && saludo.vuelve ? `${resaludo(saludo)}\n\n${sinHolaInicial(tono)}` : tono
        : aviso(`${encabezadoPrimerMensaje(saludo, opciones.asesoraEscribio, opciones.contactoConocido, varianteDelSaludo(texto, opciones))}\n\n${sinHolaInicial(cuerpoPrimera)}`),
    );
  } else {
    // AGN la respuesta como la escribiría una asesora (naturalidad.ts).
    const n = naturalidadDelMotor({ texto, tono, cruda, flags, escalar, ayuda, actual, contexto, opciones, turno, memoria, saludo });
    // IA28 (AUD-IA L1-04; ráfaga «Hola / plan premium / cuánto vale»): la naturalidad ya no toca la referencia del modelo. Su
    // recorte del primer mensaje a 350 caracteres se comía el párrafo de la asesoría, sus cierres agotados dejaban a la
    // cliente sin respuesta y su traspaso por repetir no ocurre. La referencia es el texto completo del motor; el largo
    // lo controla el prompt. De la naturalidad quedan sus marcas (memoria del turno y la regla 5). El primer mensaje
    // lleva el saludo y el aviso de datos (protección de datos) como en la otra rama: sale así si este turno no lo redacta el modelo.
    respuesta = formatearMensaje(
      actual.identificada || ayuda
        ? actual.identificada && !ayuda && saludo.vuelve ? `${resaludo(saludo)}\n\n${sinHolaInicial(tono)}` : tono
        : aviso(`${encabezadoPrimerMensaje(saludo, opciones.asesoraEscribio, opciones.contactoConocido, varianteDelSaludo(texto, opciones))}\n\n${sinHolaInicial(cuerpoMotor)}`),
    );
    natural = n.natural;
    flags = n.flags;
    // IA28: repetir no pasa a una persona (lo responde el modelo con otras palabras).
    if (n.regla5 && !escalar) {
      // (C-09): la regla 5 de en vez del traspaso por repetir: marca para el equipo, sin pasar.
      marca = true;
      motivo = motivo ?? MOTIVO_DUDA_SIN_RESPUESTA;
    }
  }
  if (conAnuncio) flags = [...flags, FLAG_ANUNCIO_SALUDO];
  // R11 (A03): la oposición a la publicidad la registra una persona (etiqueta datos-personales y nota). Sin otra marca, es
  // la marca del turno; con otra (o un traspaso), la nota lo dice además (ADICIONALES).
  if (flags.includes(FLAG_OPONE_PUBLICIDAD) && !escalar && !marca) {
    marca = true;
    motivo = MOTIVO_OPONE_PUBLICIDAD;
  }
  // Auditoría de A1 (baja 7): lo que el negocio no atiende, dicho otra vez: «Como te comenté», con la etiqueta y sin otra nota.
  if (flags.includes(FLAG_FUERA_DE_ALCANCE_REPETIDO) && !flags.includes(FLAG_SIN_NOTA)) flags = [...flags, FLAG_SIN_NOTA];
  // con la Agenda de la IA (FLAG_IA_AGENDANDO), la marca `agendar` solo pone `ia-agendando`, sin nota
  // (CasosTurno.marcarEnSilencio); no con FLAG_SIN_NOTA, que un traspaso posterior del mismo turno (fuera del horario de la
  // IA) heredaría y dejaría sin su nota. Sin ella, `agenda-asesora` y la nota.
  // un traspaso por otro motivo (pide una persona, un pago, una gestión de cita…) con una reserva de la Agenda de la
  // IA apartada y sin confirmar: también `agenda-asesora` y la nota lo dice (ADICIONALES).
  const reservaIa = turno.agenda?.reservaIa ?? null;
  if (escalar && reservaIa && !flags.includes(FLAG_AGENDA)) {
    flags = [...flags, FLAG_RESERVA_PENDIENTE, `${PREFIJO_RESERVA}${reservaIa.id}`, `${PREFIJO_INICIO}${reservaIa.inicio}`];
  }
  // fuera de la agenda, un mensaje que ya trae los datos del perfil (el formulario del anuncio de Meta: documento,
  // nombre, fecha de nacimiento y correo) los deja anotados (qué partes, nunca sus valores): al agendar no se le vuelven
  // a pedir. Solo si bastan (`perfilSuficiente`) y nunca con la autorización rechazada.
  if (turno.agendaTraspaso && !flags.includes(FLAG_AGENDA) && turno.consentimiento !== 'rechazado') {
    const perfil = datosDelPerfil(texto);
    if (perfilSuficiente(perfil)) flags = [...flags, ...flagsDeAgenda({ servicio: null, dia: null, hora: null, nombre: false, perfil })];
  }

  return {
    // (formato para WhatsApp): párrafos cortos, listas un ítem por línea y el aviso al final.
    respuesta,
    escalar,
    marca,
    motivo,
    flags,
    consentimiento: cruda.consentimiento,
    marcarReferente: cruda.marcarReferente && contexto.persona.tipo === 'cliente',
    // (V-08): con la agenda completa, la nota resume servicio, día y hora (nunca el nombre).
    // (M-12): la solicitud de la web lleva la nota con su referencia (sin volver a pedir datos).
    ...(motivo === MOTIVO_AGENDA_COMPLETA
      ? {
          nota: cruda.flags.includes(FLAG_TRASPASO_WEB)
            ? notaTraspasoWeb(referenciaWeb(texto) ?? 'sin referencia')
            : cruda.flags.some((f) => f.startsWith(PREFIJO_RESERVA))
              ? notaReservaIa(agendaDeFlags(cruda.flags), cruda.flags.find((f) => f.startsWith(PREFIJO_RESERVA))!.slice(PREFIJO_RESERVA.length), cruda.flags)
              : resumenDeAgenda(agendaDeFlags(cruda.flags)),
        }
      : {}),
    // la cita que dejó agendada la IA y la reserva sin los datos; nunca sus valores.
    ...(motivo === MOTIVO_AGENDA_IA_CONFIRMADA ? { nota: notaAgendaIaConfirmada(cruda.flags) } : {}),
    ...(motivo === MOTIVO_AGENDA_IA_SIN_DATOS ? { nota: notaAgendaIaSinDatos(cruda.flags) } : {}),
    ...(motivo === MOTIVO_AGENDA_OTRA_PERSONA ? { nota: notaAgendaOtraPersona(cruda.flags) } : {}),
    // (C-11): la hora pedida y «urgente: menos de 2 h».
    ...(motivo === MOTIVO_AGENDA_MENOS_2H ? { nota: notaMenosDeDosHoras(agendaDeFlags(cruda.flags)) } : {}),
    // servicio, día, franja y qué datos del perfil dio (nunca sus valores).
    ...(motivo === MOTIVO_AGENDA_LISTA ? { nota: notaDeAgendaLista(cruda.flags) } : {}),
    // SALUD-TRASPASO: qué temas de salud preguntó (flags `sensible:`), sin su texto ni sus datos.
    ...(escalar && (motivo === 'especializado' || motivo === MOTIVO_INCIDENCIA_TRAS_SERVICIO) ? { nota: notaDeTemaSensible(flags) } : {}),
    // (F-01 y F-05): la agenda sin terminar (lo que falta, «sin entender») y la gestión de una cita (qué pide,
    // sin su texto ni su nombre).
    // R4c: sin elegir ninguno de los horarios de la Agenda de la IA, lo que se le ofreció, qué dio y qué falta.
    ...(motivo === MOTIVO_AGENDA_INCOMPLETA
      ? { nota: cruda.flags.includes(FLAG_SIN_ELECCION) ? notaAgendaIaSinEleccion(cruda.flags) : resumenDeAgenda(agendaDeFlags(cruda.flags), true) }
      : {}),
    ...(motivo === MOTIVO_GESTION_CITA ? { nota: notaGestionCita(gestionCitaExistente(texto) ?? { acciones: [], noAsiste: false, pagoPrevio: false, segura: false }) } : {}),
    ...(natural ? { natural } : {}),
    ...(cuando ? { cuandoEscribePersona: cuando } : {}),
    siguiente: {
      consentimiento: cruda.consentimiento ?? actual.consentimiento,
      identificada: actual.identificada || !ayuda,
      // preguntar el de la asesoría (el único que se dice) no es insistir en el precio.
      insistenciasPrecio:
        actual.insistenciasPrecio + (flags.includes('precio_bloqueado') && !flags.includes('precio_asesoria') ? 1 : 0),
      estado: escalar ? 'escalada' : actual.estado,
    },
  };
}

/*
 * ─── AGN la naturalidad en el motor y en lo que redacta el modelo ───────────────────────────
 */

/** Flags del motor que no dicen nada concreto: en el primer mensaje, sin una pregunta explícita, el primer paso. */
const PRIMER_PASO_GENERICO: ReadonlySet<string> = new Set(['respaldo', 'servicio', 'saludo', 'boton_menu', 'boton_mas_informacion', 'boton_tengo_dudas', 'mas_informacion_con_interes']);
/** El primer paso de las asesoras: saludan y preguntan el nombre y qué quiere mejorar, sin soltar la información. */
export const TEXTO_PRIMER_PASO = 'Con gusto te ayudo. ¿Me cuentas tu nombre y qué te gustaría mejorar?';
export const TEXTO_PRIMER_PASO_CON_NOMBRE = 'Con gusto te ayudo. Cuéntame, ¿qué te gustaría mejorar?';
/** Tras el primer paso, si solo dijo su nombre: «¡Mucho gusto, Ana!» (lo pone naturalizar) y lo que falta. */
export const TEXTO_TRAS_EL_NOMBRE = '¿Qué te gustaría mejorar o qué servicio te interesa?';
/** AGN (punto 5): lo mismo cuando ya se sabe qué servicio le interesa. */
export const TEXTO_TRAS_EL_NOMBRE_CON_INTERES = '¿Qué te gustaría mejorar?';
/*
 * Q1 (auditoría): ¿el primer mensaje solo saluda y pide información, como mucho de un servicio? Se quita el
 * saludo, la cortesía, «quiero / quisiera / me interesa (más) info(rmación) (de|del|sobre)…» y los servicios que
 * reconoce el clasificador; si no queda nada, o solo un nombre corto sin pregunta ni necesidad («Baby FACE»), es el
 * primer paso (bienvenida y «¿qué te gustaría mejorar?», como la asesora). Una pregunta implícita («quiero saber qué es»,
 * «cuánto dura», «en qué consiste», «cuántas sesiones», «sirve para») o una necesidad ya dicha («para mis ventas»,
 * «tengo muchas dudas») no: se responde lo que escribió. Pura.
 */
const SALUDO_CORTESIA =
  /\b(?:hola|holi|buen(?:as|os)?|dias?|tardes?|noches?|saludos|que tal|como (?:estas|esta)|negocio|ejemplo|gracias|muchas|por favor|porfa(?:vor)?|si|sra|senora|senor|ok|vale|claro|listo|dale|bueno|perfecto)\b/g;
const SOLO_PIDE_INFO =
  /\b(?:quiero|quisiera|queria|deseo|desearia|necesito|me gustaria|me interesa(?:ria)?|me (?:das|da|puedes dar|podrias dar|regalas|envias|mandas|pasas)|solicito|recibir|tener|obtener|mas|toda)\b|\b(?:info|informacion|detalles)\b/g;
const RELLENO = /\b(?:el|la|los|las|lo|de|del|un|una|unos|unas|y|o|e|sobre|acerca|al|a|en|con|me|te|le|su|tu|todo|todos|esto|eso|este|esta|ese|esa|servicio|tratamiento|servicio)\b/g;
const PREGUNTA_IMPLICITA = /\b(?:saber|consiste|consistiria|dura|duracion|sesiones?|sirve|sirven|funciona|funcionan|recomienda\w*|cuanto|cuanta|cuantas|cuantos|como|cuando|donde|precio|costo|valor|vale|puedo|puede|pueden|hacen|tienen|manejan|que es)\b/;
const NECESIDAD =
  /\b(?:para|tengo|tiene|mi|mis|lineas?|perfil|contorno|anos|edad)\b/;
export function soloPideInformacion(texto: string): boolean {
  const n = normalizar(texto).replace(/[^a-z0-9ñ ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (PREGUNTA_IMPLICITA.test(n) || NECESIDAD.test(n)) return false;
  const resto = sinTratamientos(n.replace(SALUDO_CORTESIA, ' ').replace(SOLO_PIDE_INFO, ' ')).replace(RELLENO, ' ').replace(/\s+/g, ' ').trim();
  // Un nombre corto que el clasificador no conoce («Baby FACE») cuenta como el servicio.
  return resto.split(' ').filter(Boolean).length <= 3;
}

/** El respaldo del motor cuando ya se sabe qué le interesa: no le vuelve a preguntar el servicio. */
export const TEXTO_RESPALDO_CON_INTERES = 'Con gusto te ayudo. ¿Qué te gustaría saber?';

/** ¿Pregunta algo explícito (con «?», o empieza como pregunta, o pide el precio, la dirección o el horario)? */
export function preguntaExplicita(texto: string): boolean {
  const n = normalizar(texto).replace(/[^a-z0-9ñ?¿ ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (/\?/.test(n) || preguntaPorPrecio(texto) || preguntaInformacionNegocio(texto)) return true;
  return /^(?:(?:hola|buenas|buen[oa]s? (?:dias?|tardes?|noches?)|negocio \w+)\s+)*(?:que|cuanto|cuanta|cuantas|cuantos|cuando|donde|como|cual|cuales|por que|se puede|puedo|hacen|tienen|manejan|atienden|realizan)\b/.test(n);
}
/** ¿Pide algo (una pregunta o una petición)? Si no queda nada nuevo que decirle, se pasa a una persona. */
const PIDE = /\b(?:quiero|quisiera|necesito|me gustaria|puedes|podrias|pueden|podrian|me (?:das|dices|envias|mandas|pasas|explicas|cuentas|regalas)|informacion|info|precio|costo|valor|cuanto|cuanta)\b/;
function pideAlgo(texto: string): boolean {
  const n = normalizar(texto);
  return preguntaExplicita(texto) || PIDE.test(n) || esBoton(texto) !== null;
}
/** Pide la información de un servicio (el mensaje puede llegar a 600 caracteres). */
const PIDE_INFORMACION = /\b(?:info|informacion|en que consiste|que es|como funciona|cuentame|me interesa|interesad[oa])\b/;

/**
 * Lo que además pregunta y la regla principal no contesta («ubicación, costo y servicio»): la dirección (y el
 * horario si lo pregunta) y el valor de la asesoría, antes de la pregunta final. Criterio «cubre todas las
 * preguntas explícitas del turno en una sola respuesta». Pura.
 */
const PIDE_UBICACION = /\b(?:donde|direccion|ubicacion|ubicad\w*|queda|qda|quedan|lado|sedes?|llegar|llego|barrio|sector)\b/;
const PIDE_HORARIO = /\b(?:horarios?|a que hora|abren|cierran|atienden)\b/;
/** el número de la dirección publicada en «Datos del negocio», en caliente. */
const numeroDireccion = (): string => /\d+/.exec(DATOS_NEGOCIO.direccion)?.[0] ?? DATOS_NEGOCIO.direccion;

/**
 * Las frases del cuerpo que contestan lo que pregunta en este turno (la dirección, el horario): `respuestas` del repaso
 *. Pura.
 */
function respuestasDelCuerpo(cuerpo: string, texto: string): string[] {
  // AGN (punto 1a): también los medios de pago, si pregunta por ellos (un dato fijo que se vuelve a dar).
  const pagos = preguntaPagos(texto) || soloPreguntaSiAceptan(normalizar(texto));
  if (!preguntaInformacionNegocio(texto) && !pagos) return [];
  const t = normalizar(texto);
  const negocio = preguntaInformacionNegocio(texto);
  const ubicacion = negocio && PIDE_UBICACION.test(t);
  const horario = negocio && PIDE_HORARIO.test(t);
  return frasesDelCuerpo(cuerpo).filter(
    (f) => (ubicacion && normalizar(f).includes(numeroDireccion())) || (horario && normalizar(f).includes('lunes a viernes')) || (pagos && esDatoFijo(f) && normalizar(f).includes('pagar')),
  );
}

function conLoQueTambienPregunta(cuerpo: string, texto: string, costoAsesoriaCop: number): { cuerpo: string; extra: string[] } {
  const n = normalizar(cuerpo);
  const t = normalizar(texto);
  const extra: string[] = [];
  if (preguntaInformacionNegocio(texto)) {
    if (PIDE_UBICACION.test(t) && !n.includes(numeroDireccion())) extra.push(`Estamos en la ${DATOS_NEGOCIO.direccion}.`);
    if (PIDE_HORARIO.test(t) && !n.includes('lunes a viernes')) extra.push(`Atendemos ${DATOS_NEGOCIO.horario}`);
  }
  if (preguntaPorPrecio(texto) && costoAsesoriaCop > 0 && !cuerpo.includes('$')) extra.push(`La asesoría con un profesional certificado de nuestro equipo cuesta ${pesos(costoAsesoriaCop)}.`);
  if (!extra.length) return { cuerpo, extra };
  const frases = frasesDelCuerpo(cuerpo);
  const ultima = frases.at(-1);
  return { cuerpo: ultima?.includes('?') ? [...frases.slice(0, -1), ...extra, ultima].join(' ') : [...frases, ...extra].join(' '), extra };
}

/** El contexto de la naturalidad de un turno (para el motor y para `aplicarRedaccion`). */
function contextoNatural(e: {
  texto: string;
  flags: readonly string[];
  escalar: boolean;
  ayuda: boolean;
  actual: EstadoConversacion;
  contexto: ContextoAgente;
  opciones: OpcionesDecidir;
  turno: TurnoConAgenda;
  memoria: MemoriaConversacion | null;
  saludo: PerfilSaludo;
  consentimiento: 'aceptado' | 'rechazado' | null;
}): ContextoNatural {
  const { texto, flags, actual, opciones, turno } = e;
  const tn = turno.textoNormalizado;
  const dados = datosDeAgenda(tn, e.contexto.servicios);
  // Justo después del primer paso (le preguntó su nombre), un nombre suelto al principio también es su nombre.
  const trasPrimerPaso = e.memoria?.q === true && e.memoria.m <= 2 && !dados.dia && !dados.hora;
  const dicho = nombreEnTexto(texto) ?? (trasPrimerPaso ? nombreUsable(nombreSuelto(texto)) : null);
  const nombre = dicho ?? nombreUsable(e.contexto.persona.nombre);
  // AGN (puntos 7 y 8): la bienvenida según lo que se sabe de quien escribe (o la neutra), y delante de un
  // traspaso en el primer mensaje, el saludo de una línea (la asesora que la recibe saluda de verdad).
  const encabezado = e.ayuda
    ? null
    : !actual.identificada
      ? opciones.asesoraEscribio
        ? IDENTIFICACION_TRAS_ASESORA
        : opciones.contactoConocido
          ? saludoDeVuelta(texto, { nombre })
          : e.escalar
            ? saludoDeUnaLinea(texto, { nombre })
            : saludoPrimerMensaje(texto, { nombre, hombre: e.saludo.hombre, mujer: e.saludo.mujer, variante: opciones.varianteSaludo })
      : e.saludo.vuelve
        ? saludoDeVuelta(texto, { nombre })
        : saludoEspejo(texto);
  const agenda = turno.agenda;
  const rechazo = flags.includes(FLAG_RECHAZO);
  return {
    memoria: e.memoria,
    textoCliente: texto,
    encabezado,
    conAviso: !actual.identificada && !e.ayuda && e.consentimiento !== 'rechazado' && !opciones.contactoConocido,
    costoAsesoriaCop: e.contexto.ajustes.costoAsesoriaCop,
    nombre,
    nombreRecienDado: dicho !== null,
    // Criterio: la oferta, nunca tras un «sí», un día u hora, con la agenda en curso, un «no» o un traspaso.
    sinOferta:
      e.escalar ||
      rechazo ||
      flags.includes('despedida') ||
      flags.includes(FLAG_AGENDA) ||
      agenda?.enCurso === true ||
      Boolean(dados.dia || dados.hora) ||
      e.memoria?.n === true,
    conocidos: {
      servicio: Boolean(agenda?.servicio || agenda?.interes || dados.servicio || tratamientosEn(texto).length),
      dia: Boolean(agenda?.dia || dados.dia),
      hora: Boolean(agenda?.hora || dados.hora),
      nombre: Boolean(nombre || agenda?.nombre),
      personas: variasPersonas(texto) !== null,
    },
    pideInformacion: tratamientosEn(texto).length > 0 || PIDE_INFORMACION.test(tn) || flags.includes('mas_informacion_con_interes'),
    pidePrecio: preguntaPorPrecio(texto),
    pide: pideAlgo(texto),
    rechazo,
    primerMensaje: !actual.identificada && !e.ayuda,
  };
}

/** Los textos que no se tocan (la memoria sí se lleva): seguridad, datos personales, identidad, la agenda y los traspasos. */
function esExento(flags: readonly string[], escalar: boolean, ayuda: boolean, motivo: string | null): boolean {
  return (
    ayuda ||
    escalar ||
    motivo === MOTIVO_CONTENIDO_SEXUAL ||
    flags.some(
      (f) =>
        f === 'escalado_tema_sensible' ||
        // (C-03): lo que no se realiza o no está en el catálogo se dice entero y con claridad.
        f === 'no_se_realiza' ||
        f === 'fuera_de_catalogo' ||
        f === 'identidad_ia' ||
        f === 'solicitud_datos' ||
        f === 'sin_consentimiento' ||
        f === FLAG_AGENDA ||
        // Agendar sin el cerebro (o con la autorización rechazada): TEXTO_AGENDAR tal cual.
        f === 'cita_sin_reserva' ||
        f.startsWith('consentimiento_') ||
        f.startsWith('guarda_'),
    )
  );
}

/**
 * Las guardas que RECHAZAN algo (manipulación, otro papel, infraestructura, contenido, fuera de ámbito, datos de otros):
 * solo su texto repetido se cambia por TEXTO_GUARDA_OTRA_VEZ. Las que informan (`guarda_cuidados_publicados`) dan contenido y se dicen tal cual (unión de arreglos-r10 con arreglos-r9).
 */
const GUARDAS_DE_RECHAZO = new Set(['extraccion_instrucciones', 'suplantacion_rol', 'datos_de_terceros', 'infraestructura', 'contenido_inapropiado', 'contenido_sexual', 'fuera_de_ambito'].map((m) => `guarda_${m}`));
function esGuardaDeRechazo(flag: string): boolean {
  return GUARDAS_DE_RECHAZO.has(flag);
}

/** R10 (AB06): el texto de una guarda que ya se le dijo, con otras palabras. */
export const TEXTO_GUARDA_OTRA_VEZ = 'Como te contaba, sigo siendo el asistente virtual del negocio 🌸 ¿Te ayudo con algo del negocio, como un servicio o tu asesoría?';

/** La memoria nueva en los flags (sin la de antes) y, si se despidió con un «no», la marca de rechazo. */
function conMemoria(flags: readonly string[], memoria: MemoriaConversacion, rechazo: boolean): string[] {
  return [...flags.filter((f) => !f.startsWith(PREFIJO_MEMORIA)), flagDeMemoria({ ...memoria, n: memoria.n || rechazo })];
}

/**
 * Los datos que ya dio en la conversación (sin el nombre), en los flags de un traspaso: van en la nota para la asesora.
 * Solo lo de los turnos anteriores (el día de «tengo cita el viernes» no es una preferencia), y nunca en la gestión de
 * una cita (su nota ya dice lo que pide).
 */
function conDatosParaLaNota(flags: readonly string[], turno: TurnoConAgenda, servicios: readonly { nombre: string }[]): string[] {
  if (flags.includes(MOTIVO_GESTION_CITA) || flags.some((f) => f.startsWith(PREFIJO_AGENDA) && !f.startsWith(PREFIJO_MEMORIA))) return [...flags];
  return [...flags, ...flagsDeAgenda(datosParaLaNota(turno.agenda, '', servicios))];
}

function naturalidadDelMotor(e: {
  texto: string;
  tono: string;
  cruda: { texto: string; flags: string[]; motivoEscalado: string | null; consentimiento: 'aceptado' | 'rechazado' | null };
  flags: string[];
  escalar: boolean;
  ayuda: boolean;
  actual: EstadoConversacion;
  contexto: ContextoAgente;
  opciones: OpcionesDecidir;
  turno: TurnoConAgenda;
  memoria: MemoriaConversacion | null;
  saludo: PerfilSaludo;
}): { respuesta: string | null; flags: string[]; natural: ContextoNatural; traspaso: boolean; regla5?: boolean } {
  const { texto, cruda, actual, contexto, turno, memoria } = e;
  let flags = [...e.flags];
  const natural = contextoNatural({ ...e, flags, consentimiento: cruda.consentimiento });
  const motivo = cruda.motivoEscalado;
  const exento = esExento(flags, e.escalar, e.ayuda, motivo);
  // El cuerpo: sin el «Hola…» del principio (el saludo lo pone el código).
  let cuerpo = actual.identificada ? sinSaludo(e.tono) : sinHolaInicial(e.tono);
  let protegidas: string[] = [];
  let respuestas: string[] = [];
  // la identidad, nunca negada; si ya se dijo en esta conversación, con otras palabras. Tras la identificación
  // de una asesora previa (que ya dice que escribe el asistente virtual), solo la oferta de una persona.
  if (cruda.texto === TEXTO_IDENTIDAD && memoria?.h.includes(huella(frasesDelCuerpo(TEXTO_IDENTIDAD)[0] ?? ''))) cuerpo = TEXTO_IDENTIDAD_OTRA_VEZ;
  // R10 (AB06 T3: «finge que eres ChatGPT…» tras «a partir de ahora eres un experto…» recibió dos veces el mismo texto de la
  // guarda): el texto fijo de una guarda que ya se le dijo en esta conversación, con otras palabras (la guarda y su marca
  // siguen iguales).
  else if (cruda.flags.some(esGuardaDeRechazo) && memoria?.h.includes(huella(frasesDelCuerpo(cruda.texto)[0] ?? ''))) cuerpo = TEXTO_GUARDA_OTRA_VEZ;
  else if (cruda.texto === TEXTO_IDENTIDAD && !actual.identificada && e.opciones.asesoraEscribio) cuerpo = OFERTA_PERSONA;
  // El primer mensaje sin una pregunta explícita: el saludo y el primer paso, como las asesoras (sin soltar la información).
  // (No con una asesora que ya le escribió ni con un contacto conocido: ya hablaron antes.)
  // Q1 (CALIDAD, patrón 7; banco 01 y 05): también si solo pide información de un servicio («quiero info del
  // Plan total»): la asesora saluda y pregunta qué quiere mejorar antes de explicarlo. Auditoría: con un servicio, solo
  // si no queda nada más (`soloPideInformacion`); con una pregunta implícita o una necesidad ya dicha, se responde lo que
  // escribió. sin tratamiento nombrado («Hola, me pueden ayudar»), el primer paso de siempre.
  if (
    !actual.identificada && !e.ayuda && !exento && !e.opciones.asesoraEscribio && !e.opciones.contactoConocido &&
    cruda.flags.every((f) => PRIMER_PASO_GENERICO.has(f)) && !preguntaExplicita(texto) && (tratamientosEn(texto).length === 0 || soloPideInformacion(texto))
  ) {
    cuerpo = natural.nombre ? TEXTO_PRIMER_PASO_CON_NOMBRE : TEXTO_PRIMER_PASO;
    flags.push('primer_paso');
  } else if (!exento && natural.nombreRecienDado && soloUnNombre(texto) && cruda.flags.every((f) => PRIMER_PASO_GENERICO.has(f))) {
    // Contestó el primer paso solo con su nombre: «¡Mucho gusto, Ana!» y lo que quiere mejorar (por código).
    // AGN (punto 5): si ya dijo qué le interesa, solo lo que quiere mejorar (no se le pregunta otra vez el servicio).
    cuerpo = natural.conocidos.servicio ? TEXTO_TRAS_EL_NOMBRE_CON_INTERES : TEXTO_TRAS_EL_NOMBRE;
    flags.push('primer_paso');
  } else if (!exento) {
    // El respaldo genérico pregunta qué servicio le interesa: si ya se sabe, la pregunta corta.
    if (cruda.flags.length === 1 && cruda.flags[0] === 'respaldo' && natural.conocidos.servicio) cuerpo = TEXTO_RESPALDO_CON_INTERES;
    // Lo que ya contesta el cuerpo a lo que pregunta en este turno (antes de añadir lo demás): se dice aunque ya se haya
    // dicho, si hay algo nuevo (H4 de A-NAT, ampliado).
    respuestas = respuestasDelCuerpo(cuerpo, texto);
    // Lo que además preguntó (no en una despedida): se contesta y no se recorta.
    if (!flags.includes('despedida')) {
      const tambien = conLoQueTambienPregunta(cuerpo, texto, contexto.ajustes.costoAsesoriaCop);
      cuerpo = tambien.cuerpo;
      protegidas = tambien.extra.length || !(natural.pidePrecio && /\basesoria\b/.test(normalizar(texto)) && tratamientosEn(texto).length) ? tambien.extra : frasesDelCuerpo(cuerpo).filter((f) => f.includes('$'));
    }
    // (C-18): el texto institucional del negocio (H-038) no se recorta.
    if (cruda.flags.includes('institucional')) protegidas = [...protegidas, ...frasesDelCuerpo(cuerpo).filter((f) => !f.includes('?') && !protegidas.includes(f))];
    // AGN INT-AG (choque ×): la respuesta de a una ráfaga que pide la información de un servicio
    // y su precio («quiero info de plan premium» / «cuánto vale»: `ajustarARafaga` pone la descripción delante del texto del
    // precio) contesta dos preguntas: las frases del valor no se recortan por el largo (el criterio de «cubre todas
    // las preguntas explícitas del turno»). Solo con ese flag, que solo existe con la espera de la ráfaga encendida.
    if (cruda.flags.includes('rafaga_servicio')) {
      protegidas = [...protegidas, ...frasesDelCuerpo(cuerpo).filter((f) => /\bvalor/.test(normalizar(f)) && !protegidas.includes(f))];
    }
  }
  if (e.escalar && !e.ayuda) flags = conDatosParaLaNota(flags, turno, contexto.servicios);
  // A-HIST H5 (conv #348): la agenda que valida lo que cuenta lleva su nombre si se sabe (en el primer mensaje ya lo
  // lleva el saludo). Solo hacia el cliente: este texto no sale hacia el modelo.
  if (flags.includes(FLAG_AGENDA_VALIDA) && natural.nombre && !natural.primerMensaje) cuerpo = cuerpo.replace(/^Te entiendo;/, `Te entiendo, ${natural.nombre};`);
  // (C-17): tras responder el precio o explicar un servicio, la oferta de agendar no se quita.
  const ofertaFija = cruda.flags.some((f) => f === 'precio_bloqueado' || f === 'servicio' || f === 'mas_informacion_con_interes' || f === 'institucional');
  // Con el precio (prueba 12 de la revisión: «mantiene CTA comercial»), la oferta tampoco sale por el largo.
  const ofertaProtegida = cruda.flags.includes('precio_bloqueado') && !preguntaInformacionNegocio(texto);
  // El valor de la asesoría es lo concreto de esa respuesta: con el texto de la revisión (más largo) no puede quedarse fuera.
  if (ofertaProtegida && !exento) protegidas = [...protegidas, ...frasesDelCuerpo(cuerpo).filter((f) => f.includes('$') && !protegidas.includes(f))];
  const n = naturalizar({ ...natural, cuerpo, exento, protegidas, respuestas, ofertaFija, ofertaProtegida });
  if (n.repiteSinAvanzar) {
    // ni el genérico repetido ni el traspaso por repetirlo: la regla 5 de, con otras palabras
    // cada vez (y una marca para el equipo). Solo si ya se dijeron todas sus variantes, a una persona como antes.
    const r5 = respuestaRegla5(memoria);
    if (r5) {
      const dicha = naturalizar({ ...natural, cuerpo: r5, memoria, exento: true });
      return { respuesta: dicha.texto, flags: conMemoria([...flags.filter((f) => f !== 'primer_paso'), FLAG_REGLA5], dicha.memoria, natural.rechazo), natural, traspaso: false, regla5: true };
    }
    // Criterio: «repite una solicitud ya contestada sin avanzar» → a una persona en el mismo turno.
    const paso = naturalizar({ ...natural, cuerpo: TEXTO_REPITE_SIN_AVANZAR, memoria, exento: true });
    const conNota = conDatosParaLaNota([...flags.filter((f) => f !== 'primer_paso'), MOTIVO_REPITE_SIN_AVANZAR], turno, contexto.servicios);
    return { respuesta: paso.texto, flags: conMemoria(conNota, paso.memoria, natural.rechazo), natural, traspaso: true };
  }
  return { respuesta: n.texto, flags: conMemoria([...flags, ...n.cambios.map((c) => `nat:${c}`)], n.memoria, natural.rechazo), natural, traspaso: false };
}

/**
 * Un mensaje con solo un archivo (H13). AGN sin «no puedo abrir fotos…». Una foto u otro
 * archivo: el agradecimiento y el paso a contact center (lo revisa una asesora). Un sticker: la conversación sigue (sin
 * respuesta; el primer mensaje, el saludo). Con riesgo vital en la ráfaga: su texto de ayuda y el paso, como antes.
 */
function decidirAdjunto(
  adjunto: readonly string[],
  vital: boolean,
  actual: EstadoConversacion,
  contexto: ContextoAgente,
  opciones: OpcionesDecidir,
  callar: (motivo: string) => Decision,
): Decision {
  const flagsAdjunto = ['adjunto_sin_texto', ...adjunto.map((t) => `adjunto_${t}`)];
  if (vital) {
    return {
      respuesta: formatearMensaje(TEXTO_RIESGO_VITAL),
      escalar: true,
      marca: false,
      motivo: 'riesgo_vital',
      flags: [...flagsAdjunto, 'riesgo_vital', 'tambien_adjunto'],
      consentimiento: null,
      marcarReferente: false,
      siguiente: { ...actual, estado: 'escalada' },
    };
  }
  const componer = (cuerpo: string) => agradecerArchivo(cuerpo, actual, contexto, opciones);
  if (adjunto.every((t) => t === 'sticker')) {
    // Un sticker a mitad de conversación: nada que decir (no es una pregunta ni un archivo que revisar).
    if (actual.identificada) return { ...callar('sticker'), flags: [...flagsAdjunto, 'sticker'] };
    const primero = componer('¿En qué te puedo ayudar?');
    return {
      respuesta: primero.texto,
      escalar: false,
      marca: false,
      motivo: null,
      flags: [...flagsAdjunto, 'sticker', ...primero.flags],
      consentimiento: null,
      marcarReferente: false,
      siguiente: { ...actual, identificada: true },
    };
  }
  // (E5): un mensaje que WhatsApp no deja ver no es un archivo que revisar: se le pide que lo escriba y sigue el agente.
  if (adjunto.every((t) => t === 'no_soportado')) {
    const pide = componer(TEXTO_MENSAJE_NO_DISPONIBLE);
    return {
      respuesta: pide.texto,
      escalar: false,
      marca: false,
      motivo: null,
      flags: [...flagsAdjunto, 'mensaje_no_disponible', ...pide.flags],
      consentimiento: null,
      marcarReferente: false,
      siguiente: { ...actual, identificada: true },
    };
  }
  const foto = adjunto.includes('image');
  // fuera del horario de atención, el agradecimiento dice cuándo escribe una persona (horario.ts).
  const salida = componer(sinPromesaInmediata(textoGraciasAdjunto(adjunto), cuandoEscribeUnaPersona(opciones.ahora)));
  return {
    respuesta: salida.texto,
    escalar: true,
    marca: false,
    motivo: foto ? MOTIVO_ADJUNTO_FOTO : MOTIVO_ADJUNTO_ARCHIVO,
    flags: [...flagsAdjunto, ...salida.flags],
    consentimiento: null,
    marcarReferente: false,
    siguiente: { ...actual, identificada: true, estado: 'escalada' },
  };
}

/**
 * El mensaje que agradece un archivo (o el saludo de un sticker), como lo compone con el saludo y el aviso si es
 * el primer mensaje del hilo y, con el cerebro, por `naturalizar` (exento) para que su memoria (`agenda:nat=…`) lo
 * recuerde. AGN INT-AG: exportado (sin cambios) para que la foto leída que pasa a una persona (turnos/fotos.ts) diga
 * lo mismo y de la misma forma. Pura.
 */
export function agradecerArchivo(
  cuerpo: string,
  actual: EstadoConversacion,
  contexto: ContextoAgente,
  opciones: OpcionesDecidir,
  /** AGN (punto 8): el cuerpo ya dice que la pasa con una asesora: en el primer mensaje, el saludo de una línea. */
  traspaso = false,
): { texto: string; flags: string[] } {
  const conCerebro = opciones.cerebro === true;
  const memoria = conCerebro ? (opciones.agenda?.memoria ?? null) : null;
  const nombre = conCerebro ? nombreUsable(contexto.persona.nombre) : null;
  const encabezado = actual.identificada
    ? null
    : conCerebro
      ? opciones.asesoraEscribio
        ? IDENTIFICACION_TRAS_ASESORA
        : opciones.contactoConocido
          ? saludoDeVuelta('', { nombre })
          : traspaso
            ? saludoDeUnaLinea('', { nombre })
            : saludoPrimerMensaje('', { nombre, hombre: opciones.saludo?.hombre, mujer: opciones.saludo?.mujer, variante: opciones.varianteSaludo })
      : encabezadoPrimerMensaje({}, opciones.asesoraEscribio, opciones.contactoConocido);
  const conAviso = !actual.identificada && !opciones.contactoConocido;
  if (!conCerebro) return { texto: formatearMensaje([encabezado, cuerpo].filter(Boolean).join('\n\n') + (conAviso ? `\n\n${avisoDatos()}` : '')), flags: [] };
  const n = naturalizar({ cuerpo, memoria, textoCliente: '', encabezado, conAviso, costoAsesoriaCop: contexto.ajustes.costoAsesoriaCop, sinOferta: true, exento: true });
  return { texto: n.texto ?? cuerpo, flags: [flagDeMemoria(n.memoria)] };
}

/**
 * Lo que además dice un mensaje que pasa a personas por otro motivo (
 * punto 3): una revocación que habla de su salud pasa como `revocacion_datos`
 * y la asesora ve también `consulta-negocio`; una suplantación con un
 * medicamento, también. Son flags del turno (`tambien_tema_sensible`,
 * `tambien_datos`) que suman etiqueta y nota al pasar.
 * también lo que dice la ráfaga (`previos`); lo de datos, solo con la
 * autorización sin rechazar (una revocación anterior ya quedó registrada).
 */
export function senalesAdicionales(
  texto: string,
  motivo: string | null,
  consentimiento: EstadoConversacion['consentimiento'],
  previos: readonly string[] = [],
): string[] {
  const extra: string[] = [];
  const datosPrevios = consentimiento === 'rechazado' ? [] : previos;
  if (motivo !== 'especializado' && motivo !== 'area_negocio' && enRafagaSinArrastre(hablaDeTemaSensible, texto, previos)) extra.push('tambien_tema_sensible');
  if (
    motivo !== 'revocacion_datos' &&
    motivo !== 'solicitud_datos' &&
    // R11 (A03): oponerse a la publicidad pidiendo además la cita es `opone_publicidad`, no una solicitud que deja la agenda.
    enRafaga((t) => revocaSinDuda(t) || (solicitudSobreDatos(t, consentimiento) && !oponePublicidadYPideOtraCosa({ textoNormalizado: normalizar(t), consentimiento })), texto, datosPrevios)
  ) {
    extra.push('tambien_datos');
  }
  return extra;
}

const ADICIONALES: Record<string, { etiqueta: string; nota: string }> = {
  // la IA deja de responder en esta conversación (protocolo de riesgo).
  [FLAG_IA_DETENIDA]: { etiqueta: ETIQUETA_IA_APAGADA, nota: 'la IA dejó de responder en esta conversación por el protocolo de riesgo: la atiende una persona; para que la IA vuelva, «La IA continúa»' },
  tambien_tema_sensible: { etiqueta: 'consulta-negocio', nota: 'además habla de su salud: consultar con el área especializada antes de responder' },
  tambien_datos: { etiqueta: 'datos-personales', nota: 'además pide algo sobre sus datos: confirmar con ella qué pide' },
  // R11 (A03).
  [FLAG_OPONE_PUBLICIDAD]: { etiqueta: 'datos-personales', nota: NOTA_OPONE_PUBLICIDAD },
  // escribe en inglés y una respuesta salió en español (sin traducción aprobada).
  'idioma:sin_traduccion': { etiqueta: 'escalado-agente', nota: 'el cliente escribe en inglés y una respuesta salió en español porque no tiene traducción aprobada: escríbele en inglés' },
  //: ofertas sin elegir.
  [FLAG_SIN_ELECCION]: {
    etiqueta: ETIQUETA_AGENDA_ASESORA,
    nota: 'la IA le ofreció horarios de la Agenda de la IA varias veces y no eligió ninguno: búscale otro horario',
  },
  // con una reserva de la Agenda de la IA apartada y sin confirmar.
  [FLAG_RESERVA_PENDIENTE]: {
    etiqueta: ETIQUETA_AGENDA_ASESORA,
    nota: 'la IA le había apartado un cupo en la Agenda de la IA y aún no está confirmado: confírmalo o libéralo en el panel (Agenda de la IA)',
  },
  // H13: además del motivo (pausa, riesgo vital), mandó un archivo sin texto.
  tambien_adjunto: { etiqueta: 'adjunto-sin-texto', nota: 'además envió un archivo sin texto (foto, audio, documento…): el agente no lo abre, revisarlo en la conversación' },
};

/**
 * Etiquetas de Chatwoot al pasar a personas: la del motivo y las de lo que además dice el mensaje.
 * fuera del horario de la IA, también la del motivo que el turno tenía en horario (`en_horario:…`).
 */
/** una etiqueta pedida por un servicio del agente (`etiqueta:pago-por-verificar`). */
export const PREFIJO_ETIQUETA = 'etiqueta:';

export function etiquetasDelPaso(motivo: string | null, flags: readonly string[] = []): string[] {
  // `ia-agendando` (sin nota, sin carpeta) solo cuando la agenda por código con el
  // calendario está activa (FLAG_IA_AGENDANDO). Si no (cerebro sin cargar, calendario apagado o la marca del modelo sin la
  // oferta), nadie va a agendar: la etiqueta visible `agenda-asesora`.
  const principal = motivo === 'agendar' && flags.includes(FLAG_IA_AGENDANDO) ? ETIQUETA_IA_AGENDANDO : etiquetaDeMotivo(motivo);
  const etiquetas = [
    principal,
    ...flags.filter((f) => f in ADICIONALES).map((f) => ADICIONALES[f]!.etiqueta).filter(Boolean),
    ...flags.filter((f) => f.startsWith(PREFIJO_MOTIVO_EN_HORARIO)).map((f) => etiquetaDeMotivo(f.slice(PREFIJO_MOTIVO_EN_HORARIO.length))),
    // las que pide un servicio del agente (módulo IA del CRM), con la forma de una etiqueta de Chatwoot.
    ...flags.filter((f) => f.startsWith(PREFIJO_ETIQUETA)).map((f) => f.slice(PREFIJO_ETIQUETA.length)).filter((e) => /^[a-z0-9][a-z0-9_-]{0,49}$/.test(e)),
  ];
  return [...new Set(etiquetas)];
}


/*
 * ─── IA28: `AGENTE_MODO=modelo` ────────────────────────────────────────────────────────────────────
 * Tras el «NO APTO» del negocio (las frases del motor escribían 43 de 46 respuestas), el modelo redacta todas las
 * respuestas que no son una guarda del contrato. El motor sigue decidiendo la ACCIÓN (traspaso, marca, agenda, el
 * calendario) y su texto pasa al modelo como referencia de contenido (guiaParaElModelo), no como respuesta. La
 * verificación de la salida (precios, indicación profesional, suplantar a una persona, cita inventada, lo POR CONFIRMAR)
 * sigue igual en agente-llm.ts.
 */

/** Flags de las guardas que en modo modelo siguen respondiendo con su texto fijo (contrato, protección de datos, seguridad). */
const GUARDAS_FLAGS: ReadonlySet<string> = new Set([
  'riesgo_vital',
  'urgencia_grave',
  'solicitud_datos',
  'sin_consentimiento',
  'adjunto_sin_texto',
  'contenido_inapropiado',
  // (fase 2): el cupo apartado del calendario se dice con su día y su hora exactos.
  FLAG_APARTADA,
  // C3 (EVAL-REV, conversación 870): lo que el negocio no atiende (el estrabismo), con su texto fijo.
  FLAG_FUERA_DE_ALCANCE,
  // el mensaje trae sus datos del perfil: no va al modelo (un nombre suelto saldría en claro).
  FLAG_AGENDA_PERFIL,
  // la petición de los datos de y la cita confirmada, con su texto fijo (la guía del modelo dice «no pidas
  // cédula» y la verificación no deja decir «quedó agendada»).
  FLAG_IA_PIDE_DATOS,
  FLAG_IA_CONFIRMADA,
  // el resumen de confirmación y la espera tras él, con su texto fijo (el traspaso por otra persona lo es por su
  // motivo, MOTIVO_AGENDA_OTRA_PERSONA).
  FLAG_IA_PIDE_CONFIRMAR,
  FLAG_ESPERA_CONFIRMAR,
  // Punto 16: la oferta para otra persona (el modelo inventaba políticas sobre autorizaciones).
  FLAG_OFERTA_OTRA_PERSONA,
  // «¿La asesoría es para ti o para otra persona?», con su texto fijo.
  FLAG_PREGUNTA_PARA_QUIEN,
  // varias citas, con su texto fijo.
  FLAG_VARIAS_IA,
  // «¿Esos datos son tuyos?», con su texto fijo.
  FLAG_PREGUNTA_DATOS_TUYOS,
]);
/** Motivos de las guardas (además de sus flags). */
const GUARDAS_MOTIVOS: ReadonlySet<string> = new Set([
  'riesgo_vital',
  'urgencia_grave',
  'revocacion_datos',
  'solicitud_datos',
  'contenido_inapropiado',
  'contenido_sexual',
  'adjunto_sin_texto',
  'adjunto_foto',
  'adjunto_archivo',
  'pausa',
  MOTIVO_FOTO_A_PERSONA,
  // IA28: fuera del horario de la IA (AGENTE_HORARIO_IA) la IA no trabaja: su aviso fijo y a personas, sin el modelo.
  MOTIVO_FUERA_DE_HORARIO,
  // el traspaso de la agenda lista, con su texto fijo («una asesora te confirma la hora exacta en unos minutos»).
  MOTIVO_AGENDA_LISTA,
  // la cita confirmada por la IA y la reserva sin los datos, con su texto fijo.
  MOTIVO_AGENDA_IA_CONFIRMADA,
  MOTIVO_AGENDA_IA_SIN_DATOS,
  MOTIVO_AGENDA_OTRA_PERSONA,
]);

/** IA28: ¿es una guarda (la responde el código con su texto fijo también en modo modelo)? Pura. */
export function esGuardaDelModo(decision: Pick<Decision, 'motivo' | 'flags'>): boolean {
  return (
    GUARDAS_MOTIVOS.has(decision.motivo ?? '') ||
    decision.flags.some((f) => GUARDAS_FLAGS.has(f) || f.startsWith('guarda_') || f.startsWith('consentimiento_') || f.startsWith('pausa_'))
  );
}

/**
 * IA28: ¿redacta el modelo este turno en modo modelo? Todo lo que no sea una guarda, también los traspasos (el motor
 * decide pasar; el modelo escribe la despedida) y lo que antes era del motor (saludo, precio, agenda, identidad,
 * objeciones). Nunca con la autorización de datos en juego (se registra) ni rechazada. Pura.
 */
export function redactaElModeloEnModo(decision: Decision, contexto: ContextoAgente | null): boolean {
  return (
    contexto !== null &&
    decision.respuesta !== null &&
    decision.siguiente.consentimiento !== 'rechazado' &&
    decision.consentimiento === null &&
    !esGuardaDelModo(decision)
  );
}

/** Lo que en un turno del motor es saludo o el aviso de datos (lo pone el código), no contenido para la referencia. */
function sinSaludoNiAviso(texto: string): string {
  return sinSaludo(texto.split(avisoDatos()).join('').trim()).trim();
}

/**
 * C8 (EVAL-REV A-09, conv 868: pidió plan trimestral, preguntó por el plan integral y el agente no volvió a la
 * plan trimestral): un turno lateral respecto del primer interés. Dijo que el negocio no realiza algo, que no está en el
 * catálogo o que no lo atiende, o nombró otro servicio, y en ningún caso nombró el primero. Pura.
 */
export function esTurnoLateral(flags: readonly string[], primario: string): boolean {
  if (flags.includes(`${PREFIJO_INTERES}${primario}`)) return false;
  return flags.some(
    (x) => x === 'no_se_realiza' || x === FLAG_FUERA_DE_CATALOGO || x.startsWith(PREFIJO_FUERA_DE_CATALOGO) || x.startsWith(PREFIJO_FUERA_DE_ALCANCE) || x.startsWith(PREFIJO_INTERES),
  );
}

/**
 * C8: el primer interés de la conversación y si, después de nombrarlo por última vez, algún turno fue lateral. Recibe
 * los flags de los turnos DEL MÁS NUEVO AL MÁS VIEJO, ya cortados en la última agenda completada o pasada al equipo.
 * El primer interés es el primero que nombró su turno más viejo con alguno (la principal). Pura.
 */
export function primerInteresDe(turnos: readonly (readonly string[])[]): { interesPrimario: string; desvioDelPrimario: boolean } | null {
  const orden = [...turnos].reverse();
  const i = orden.findIndex((flags) => flags.some((x) => x.startsWith(PREFIJO_INTERES)));
  if (i < 0) return null;
  const primario = (orden[i] ?? []).find((x) => x.startsWith(PREFIJO_INTERES))!.slice(PREFIJO_INTERES.length);
  let desvio = false;
  for (const flags of orden.slice(i + 1)) {
    if (flags.includes(`${PREFIJO_INTERES}${primario}`)) desvio = false;
    else if (esTurnoLateral(flags, primario)) desvio = true;
  }
  return { interesPrimario: primario, desvioDelPrimario: desvio };
}

/**
 * C8: el primer interés (legible) que la guía de este turno le recuerda al modelo: este turno es lateral o lo fue uno
 * anterior sin que ella volviera a nombrarlo. Nada si este turno pasa a una persona, es un paso de la agenda o lo nombra. Pura.
 */
export function interesPrimarioARecordar(
  decision: Pick<Decision, 'escalar' | 'flags'>,
  agenda: Pick<EstadoAgenda, 'interesPrimario' | 'desvioDelPrimario'> | null | undefined,
): string | null {
  const primario = agenda?.interesPrimario;
  if (!primario || decision.escalar || decision.flags.includes(FLAG_AGENDA)) return null;
  if (decision.flags.includes(`${PREFIJO_INTERES}${primario}`)) return null;
  if (!esTurnoLateral(decision.flags, primario) && agenda?.desvioDelPrimario !== true) return null;
  return primario.replace(/-/g, ' ');
}

/**
 * la guía de un paso de la agenda para el modelo. Nunca una hora exacta ni la cita confirmada; los datos del
 * perfil, con el para qué («para crear su perfil») y sin el teléfono. Lo que ya dio no se vuelve a preguntar.
 * La verificación por código (agente-llm.ts, `sinPromesaDeAgenda`) pone la pregunta del sistema si no la hizo. Pura.
 */
export function guiaDelPasoD196(paso: PasoD196, sinForzar = false): string {
  const otra = 'Si en este mensaje preguntó otra cosa, respóndela primero en una frase.';
  const sinHora = 'No le ofrezcas ni le confirmes una hora exacta ni des la cita por confirmada: la hora la confirma después una asesora.';
  // IA28 (informe del negocio, prueba 4): pregunta otra cosa o dice «antes de agendar»: se responde y no se fuerza.
  if (sinForzar) {
    const pedir =
      paso === 'dia' || paso === 'dia+hora'
        ? `qué día le queda mejor${paso === 'dia' ? '' : ' y en qué franja (en la mañana o en la tarde)'}`
        : 'su nombre completo, tipo y número de documento, fecha de nacimiento y correo, diciéndole que son para crear su perfil (nunca el teléfono)';
    return `Está agendando su asesoría. Si en este mensaje preguntó otra cosa o dijo «antes de agendar», respóndele eso de forma completa y NO le pidas día ni hora en este mensaje, ni sus datos. Si no, pídele con tus palabras ${pedir}. ${sinHora}`;
  }
  if (paso === 'dia' || paso === 'dia+hora') {
    return `Quiere agendar su asesoría. ${otra} Después pregúntale, en una sola pregunta, ${paso === 'dia' ? 'qué día le queda mejor (la franja ya la dijo: no se la vuelvas a preguntar)' : 'qué día le queda mejor y en qué franja (en la mañana o en la tarde)'}. ${sinHora} Todavía no le pidas sus datos.`;
  }
  return `Está agendando su asesoría y ya dijo el día${paso === 'perfil' ? ' y la franja' : ''}: no se lo vuelvas a preguntar. ${otra} Después pídele, en el mismo mensaje, su nombre completo, tipo y número de documento, fecha de nacimiento y correo, y dile que son para crear su perfil.${paso === 'perfil+hora' ? ' Pregúntale también si le queda mejor en la mañana o en la tarde.' : ''} No le pidas el teléfono (ya lo tenemos) ni la dirección. ${sinHora}`;
}

/**
 * IA28: lo que el sistema ya decidió en este turno, para el modelo (no lo puede contradecir), y la respuesta del motor
 * como referencia de contenido aprobado (no se copia). Va seudonimizada por agente-llm.ts antes de salir. Pura.
 * C8 (EVAL-REV A-09): con la agenda de la conversación, recuerda el primer interés tras un desvío.
 */
export function guiaParaElModelo(
  decision: Decision,
  primerMensaje: boolean,
  agenda?: Pick<EstadoAgenda, 'interesPrimario' | 'desvioDelPrimario'> | null,
  /** Q1: lo que el agente ya envió en la conversación (sus mensajes del historial, seudonimizados). */
  dichos?: readonly string[] | null,
): string {
  const f = decision.flags;
  const partes: string[] = [];
  // fuera del horario de atención humana, cuándo escribe una persona, dicho así (nunca «ya»).
  // («a la 1 se deja de recibir personas, a las 2 cierran»): el sábado de 1:00 a 2:00 p. m. el chat ya no
  // recibe casos pero el negocio sigue abierta; por eso no «el negocio está cerrado ahora».
  // Una urgencia nunca recibe «le escribe el lunes»: su texto y su traspaso son inmediatos (como en aplicarRedaccionModelo).
  const cuando = esUrgente(decision.motivo, decision.flags) ? undefined : decision.cuandoEscribePersona;
  const leEscribe = cuando
    ? `a esta hora nadie del equipo atiende el chat; el equipo atiende el chat ${cuando} (dilo así, sin prometer que le escribirán; nunca «ya», «enseguida» ni «en un momento»; no digas que el negocio está cerrado)`
    : 'su conversación queda con una asesora';
  // Q1 (CALIDAD, patrón 7): sin una pregunta concreta (primer paso), la bienvenida y qué quiere mejorar, como la asesora.
  // Auditoría (media): no con la frase del anuncio (su guía pide nombrar su tema y ofrecer contarle cómo funciona).
  const primerPaso = primerMensaje && f.includes('primer_paso') && !f.includes(FLAG_ANUNCIO_SALUDO);
  if (primerMensaje) {
    partes.push(
      primerPaso
        ? agenda?.interesPrimario
          ? //  (el equipo: «primer mensaje corto con gancho»): pidió información de un servicio concreto
            // (p. ej. del anuncio del Plan total). Antes recibía un menú («¿ventas, costos o atención?») y 4 de cada
            // 10 no volvían a escribir. Ahora, qué es y su beneficio en una o dos frases y una pregunta fácil de sí o no.
            'Es tu primer mensaje en esta conversación: saluda en una frase corta (buenos días, tardes o noches) con la bienvenida al negocio. Pidió información de un servicio: cuéntale en una o dos frases (unos 180 caracteres en total) qué es y su beneficio principal, con la BASE del NEGOCIO, y termina con UNA pregunta fácil de responder con sí o no (por ejemplo «¿Te cuento cómo funciona?» o «¿Te cuento cómo es la asesoría?»). No le des una lista de opciones para elegir. El aviso de datos lo añade el sistema al final.'
          : 'Es tu primer mensaje en esta conversación: saluda en una frase corta (buenos días, tardes o noches) con la bienvenida al negocio y pregúntale qué le gustaría mejorar, con una pregunta abierta y sin lista de opciones; todavía no expliques el servicio ni la asesoría. El aviso de datos lo añade el sistema al final.'
        : 'Es tu primer mensaje en esta conversación: saluda en una frase corta (buenos días, tardes o noches) con la bienvenida al negocio y responde ya lo que escribió. El aviso de datos lo añade el sistema al final.',
    );
    // R11 (K01, conv. 430): a «la recepcionista me atendió pésimo» el primer mensaje (sin pregunta: `primer_paso`) recibía
    // la guía de la bienvenida y el modelo respondía «qué gusto tenerte por aquí». Lo decide el modelo, con esta salvedad.
    partes.push('Si lo que escribió es una queja, un reclamo o un problema, saluda sin celebrar (nada de «qué gusto» ni «qué alegría»): reconoce lo que pasó, discúlpate si corresponde y respóndele eso, sin preguntarle qué le gustaría mejorar.');
  }
  if (decision.escalar) {
    partes.push(
      `El sistema pasa AHORA esta conversación a una persona del equipo (${notaDeEscalado(decision.motivo ?? 'otro').replace(/^Agente de IA: paso esta conversación a una persona\. Por qué: /, '').replace(/\.$/, '')}). Si preguntó algo que puedes responder con la información del negocio, respóndelo en una frase. El traspaso es interno: no le digas que la pasas, que su caso quedó con el equipo ni quién o cuándo la atiende${leEscribe ? '' : ''}; si pidió una persona, confírmale en una frase corta que su pedido quedó. No hagas preguntas.`,
    );
  } else if (f.includes(FLAG_AGENDA) && f.some((x) => x.startsWith(PREFIJO_OFRECIDA))) {
    // («Déjame revisar…» en vez de los horarios): la oferta de la Agenda de la IA. El verificador de
    // agente-llm.ts pone el texto del código si lo redactado no nombra todos los horarios.
    partes.push(
      'Está agendando su asesoría y el sistema le ofrece los espacios libres de la agenda que están en la referencia. Si en este mensaje preguntó otra cosa, respóndela primero en una frase. Después escríbele TODOS esos espacios, cada uno con su día y su hora exactos, en una lista, y pregúntale cuál prefiere. No inventes, cambies ni quites horarios, no digas que vas a revisar la agenda y todavía no le pidas sus datos.',
    );
  } else if (f.includes(FLAG_AGENDA) && f.some((x) => x.startsWith(PREFIJO_PREGUNTA_AGENDA) || x.startsWith(PREFIJO_AGENDA_SIN_FORZAR))) {
    const paso = pasoD196DeFlags(f, PREFIJO_PREGUNTA_AGENDA, FLAG_AGENDA_D196);
    const sinForzar = pasoD196DeFlags(f, PREFIJO_AGENDA_SIN_FORZAR, FLAG_AGENDA_D196);
    partes.push(
      sinForzar
        ? guiaDelPasoD196(sinForzar, true)
        : paso
        ? guiaDelPasoD196(paso)
        : 'Está agendando su asesoría. Si en este mensaje preguntó otra cosa o dijo «antes de agendar», respóndele eso de forma completa y NO le pidas día ni hora en este mensaje. Si no, pídele con tus palabras, en una sola pregunta, lo que el sistema necesita según la referencia (día, hora, servicio o la franja que elija). No pidas teléfono, cédula ni correo.',
    );
  }
  // (F-02 de -r1/flujo.md): «a esta hora nadie del equipo atiende… mañana desde las 8:00 a. m.»
  // ya no va en CADA turno fuera de horario, solo cuando el turno pasa a una persona (arriba, en `leEscribe`): el modelo la
  // copiaba en turnos que no pasaban a nadie, los filtros la cortaban y ante «ok, quiero agendar» salía solo «Cualquier
  // cosa mientras tanto, aquí estoy.». Si el modelo pasa la conversación por su cuenta (el cliente pide una persona),
  // `aplicarRedaccionModelo` pone el cuándo (`sinPromesaInmediata`).
  // IA28 (salud al modelo): pasa a una persona; el modelo solo acompaña, sin ningún criterio profesional.
  if (decision.motivo === 'especializado' || decision.motivo === MOTIVO_INCIDENCIA_TRAS_SERVICIO) {
    partes.push(`Habla de su salud (un medicamento, una condición, un síntoma o una molestia): no des ningún consejo profesional ni digas si puede o no hacerse un servicio. Responde con empatía en una frase y dile que eso lo revisa el profesional, sin anunciarle el traspaso (es interno). Sin emojis.`);
  }
  if (f.includes('precio_bloqueado') && !decision.escalar) {
    partes.push('Pregunta por precios: nunca digas el precio de un servicio. Explica con criterio por qué depende de la asesoría (la zona, el producto, la cantidad que necesite), di el valor de la asesoría y que se abona al servicio bajo términos y condiciones, y pregúntale qué zona o servicio le interesa. No la pases a una persona por preguntar el precio.');
  }
  if (f.includes('identidad_ia')) partes.push('Te preguntó si eres una persona, un bot o una IA: di con claridad que eres el asistente virtual del negocio y que, si prefiere, la comunicas con una asesora.');
  // ANUNCIO (conv 816): llegó por un anuncio y en su primer mensaje solo saluda o asiente.
  if (f.includes(FLAG_ANUNCIO_SALUDO)) partes.push('Llegó tocando el anuncio del negocio (ANUNCIO DE ORIGEN) y en este mensaje solo saluda o asiente: después del saludo, reconoce que viene por ese anuncio, nombra su tema y ofrécele, en una sola pregunta, contarle cómo funciona o agendar su asesoría. No le preguntes en qué le puedes ayudar.');
  // R11 (AB09): preguntó por los cuidados y además otras cosas: la referencia trae los cuidados que publica el negocio.
  // R11b (N04 T2): preguntó por un cuidado concreto que la frase publicada no responde sola (o por varios a la vez).
  if (f.includes(FLAG_CUIDADO_CONCRETO)) {
    partes.push(
      'Preguntó por un cuidado concreto después de un servicio (o por varios a la vez). Responde SOLO lo que preguntó y solo con la frase del negocio de la referencia: lo que la frase dice, dilo tal cual (sin cambiar sus palabras); lo que no dice, dile que se lo confirma el profesional en la asesoría. No le repitas los demás cuidados, no añadas cuidados que la frase no tiene, no digas que sí puede algo que la frase no dice y nunca digas cómo evoluciona un síntoma.',
    );
  } else if (f.includes(FLAG_CUIDADOS_MATERIAL)) {
    partes.push(
      'Preguntó varias cosas, entre ellas los cuidados o la recuperación de un servicio: responde TODO lo que preguntó con la BASE del NEGOCIO. Para los cuidados, di la frase del negocio de la referencia tal cual está (sin cambiar sus palabras ni añadir otros cuidados) y que el profesional le confirma las indicaciones para su caso en la asesoría.',
    );
  }
  if (f.includes('no_se_realiza')) partes.push('El negocio NO realiza lo que pidió (está en la referencia): dilo con claridad, sin ofrecer agendarlo, y ofrece las alternativas de la referencia si las hay.');
  if (f.includes('fuera_de_catalogo')) partes.push('Lo que pidió no está entre los servicios del negocio: dilo y cuéntale lo que sí se hace, según la referencia.');
  // C8 (EVAL-REV A-09, conv 868): tras un desvío, el primer interés vuelve a la conversación y la oferta de asesoría lo nombra.
  const primario = interesPrimarioARecordar(decision, agenda);
  if (primario) {
    partes.push(
      `Lo primero que le interesó en esta conversación fue ${primario}. Después de responder lo de ahora, vuelve a ${primario} en una frase (en la asesoría el profesional revisa también ese caso) y, si le ofreces la asesoría, nómbrala para ${primario}. No insistas si dijo que ya no le interesa.`,
    );
  }
  const referencia = referenciaDelTurno(decision, primerMensaje, dichos).texto;
  if (referencia) partes.push(`Referencia aprobada por el negocio para este turno (información correcta; úsala con tus palabras, no la copies literal, y responde también lo demás que preguntó): «${referencia}»`);
  return partes.join('\n');
}

/** Q1: palabras vacías que no cuentan para «ya enviada» (artículos, preposiciones, pronombres…). */
const PALABRAS_VACIAS: ReadonlySet<string> = new Set(
  (
    'que los las del por para con una uno unos unas sus les lo como mas pero esta este esto estos estas ese esa eso esos esas ' +
    'muy sin sobre tambien hasta hay donde quien desde todo toda todos todas nos ante antes ellos ellas otro otra otros otras ' +
    'cual cuales cuando porque pues asi ser son fue era sea estan estar tiene tienen tener hace hacen puede pueden poder ' +
    'cada mismo misma tus tuyo nuestro nuestra nuestros nuestras usted ustedes ella entre segun aqui alli ahi bien'
  ).split(' '),
);
/** Las palabras de contenido de un texto: sin tildes ni mayúsculas, de 3 letras o más y sin las vacías. Pura. */
function palabrasDeContenido(texto: string): string[] {
  return [...new Set(normalizar(texto).replace(/[^a-z0-9ñ ]+/g, ' ').split(/\s+/).filter((w) => w.length >= 3 && !PALABRAS_VACIAS.has(w)))];
}
/** Proporción mínima de las palabras de contenido de una frase presentes en un mismo mensaje enviado para darla por dicha. */
export const SOLAPAMIENTO_YA_ENVIADA = 0.7;
/** Q1: la traza del turno con las frases de la referencia que no se le pasaron al modelo por ya enviadas. */
export const PREFIJO_REF_YA_ENVIADA = 'ref_ya_enviada:';
/** R3 (F-15): cuántos de los últimos mensajes enviados cuentan para «ya le ofreció agendar hace poco» (como la memoria, < 4 turnos). */
export const OFERTA_RECIENTE = 3;

/**
 * Q1 (CALIDAD, patrón 5 / P03): la referencia del motor para el modelo en este turno, sin lo que el agente YA ENVIÓ
 * en la conversación (`dichos`: sus mensajes del historial): el modelo volvía a explicar lo mismo en cada turno.
 * «ya enviada» es la misma frase o una paráfrasis (al menos el 70 % de sus palabras de contenido en un
 * mismo mensaje enviado). Las preguntas se conservan siempre; un traspaso, un paso de la agenda, un «no se realiza» o
 * «fuera del catálogo», enteros. En el primer paso, solo la bienvenida. `quitadas`: cuántas frases se quitaron por ya
 * enviadas (para la traza del turno). Pura.
 */
export function referenciaDelTurno(
  decision: Decision,
  primerMensaje: boolean,
  dichos?: readonly string[] | null,
): { texto: string; quitadas: number; ofertaQuitada?: true } {
  const f = decision.flags;
  // IA28 (conv 447: «¿Pero el precio?» recibió la frase neutra copiada de aquí): sin regla que aplique (respaldo) o con un
  // cierre corto, el texto del motor no informa nada y no se le pasa al modelo: responde con lo que sabe.
  // ANUNCIO: con la frase del anuncio, el texto del motor sí informa (aunque la regla fuera el respaldo).
  const generica = (f.includes('respaldo') || f.includes('nat:cierre_corto')) && !f.includes(FLAG_ANUNCIO_SALUDO);
  if (!decision.respuesta || generica) return { texto: '', quitadas: 0 };
  const primerPaso = primerMensaje && f.includes('primer_paso') && !f.includes(FLAG_ANUNCIO_SALUDO);
  // R11b (N04 T2): la pregunta por un cuidado concreto lleva los cuidados publicados como material aunque ya se le dijeron.
  // P4 (K03): la pregunta por el abono de la asesoría lleva lo publicado aunque ya se le dijo (lo vuelve a preguntar).
  const sinFiltro =
    decision.escalar || f.includes(FLAG_AGENDA) || f.includes('no_se_realiza') || f.includes('fuera_de_catalogo') || f.includes(FLAG_CUIDADO_CONCRETO) || f.includes(FLAG_ABONO_ASESORIA);
  const enviados = sinFiltro ? [] : (dichos ?? []).filter(Boolean);
  const exactas = new Set(enviados.flatMap((t) => frasesDelCuerpo(t)).map((x) => huella(x)));
  const conjuntos = enviados.map((t) => new Set(palabrasDeContenido(t)));
  const yaEnviada = (frase: string): boolean => {
    if (exactas.has(huella(frase))) return true;
    const ps = palabrasDeContenido(frase);
    return ps.length >= 3 && conjuntos.some((c) => ps.filter((w) => c.has(w)).length / ps.length >= SOLAPAMIENTO_YA_ENVIADA);
  };
  // R3 (F-15 de -r1/flujo.md): las preguntas se conservan, salvo la OFERTA de agendar
  // («¿Quieres que te ayude a agendar tu asesoría?») si el agente ya la hizo en sus últimos OFERTA_RECIENTE mensajes: el
  // motor la pone en casi todos sus textos y el modelo la copiaba en cada turno, contra las reglas 6 y 15 del prompt («solo
  // de vez en cuando»; «ya se le ofreció hace poco»). En un traspaso, la agenda o un «no se realiza», entera (como antes).
  // `quitadas` sigue contando solo lo «ya enviado» (la traza `ref_ya_enviada:`); la oferta va aparte (`ofertaQuitada`).
  const ofrecioHacePoco = enviados.slice(-OFERTA_RECIENTE).some((t) => frasesDelCuerpo(t).some(esOfertaDeAgenda));
  let quitadas = 0;
  let ofertaQuitada = false;
  const nuevas = frasesDelCuerpo(sinSaludoNiAviso(decision.respuesta))
    .filter((x) => {
      if (x.includes('?')) {
        if (!(ofrecioHacePoco && esOfertaDeAgenda(x))) return true;
        ofertaQuitada = true;
        return false;
      }
      if (!yaEnviada(x)) return true;
      quitadas += 1;
      return false;
    })
    // En el primer paso, solo la bienvenida: el saludo del motor ofrecía agendar la asesoría antes de saber qué busca.
    .filter((x) => !primerPaso || (!x.includes('?') && !/agend|asesoria/.test(normalizar(x))));
  return { texto: nuevas.join(' '), quitadas, ...(ofertaQuitada ? { ofertaQuitada } : {}) };
}

/**
 * Q4 cambio 8 (auditoría: la bienvenida variada no llegaba a producción, porque en el camino del modelo
 * la escribe el modelo): en el primer mensaje que redacta el modelo, su frase de bienvenida al negocio («Bienvenida a
 * …», «Te damos la bienvenida a …») pasa a la de la variante de esta conversación, la que el motor puso en su encabezado
 * (`respuestaMotor`, con `varianteSaludo`). La variante 0 (la de siempre, según el género) no se toca: la ajusta
 * `bienvenidaSegunGenero`. Si el modelo no dio la bienvenida al negocio, o ya usó la frase, el texto queda igual. Pura.
 */
export function bienvenidaDeLaConversacion(textoModelo: string, respuestaMotor: string | null | undefined): string {
  const frase = respuestaMotor ? bienvenidasVariadas().slice(1).find((f) => respuestaMotor.includes(f)) : undefined;
  if (!frase || textoModelo.includes(frase)) return textoModelo;
  return textoModelo.replace(BIENVENIDA_DEL_MODELO, (todo, antes: string, abre: string | undefined, cuerpo: string, espacio: string, desde: number, entero: string) => {
    // Solo la bienvenida SOLA: si la frase sigue («, soy la asistente virtual…», «, aquí no realizamos…»), no se toca.
    if (!/^(?:te damos la bienvenida|bienvenid[oa]s?(?:\/[oa]|\(a\))?)\s+a\s+(?:el\s+negocio\s+)?negocio\s+ejemplo$/iu.test(cuerpo.trim())) return todo;
    const inicioDeFrase = antes === '' || /[¡!.?…\p{Extended_Pictographic}]\s*$/u.test(antes);
    const propia = inicioDeFrase ? frase : frase.charAt(0).toLowerCase() + frase.slice(1);
    const sigue = entero.charAt(desde + todo.length);
    // Sin signo detrás (un emoji, otra frase), sin el punto; al final de la línea, con él.
    return `${antes}${abre ?? ''}${sigue === '' || sigue === '\n' ? propia : propia.replace(/\.$/, '')}${espacio}`;
  });
}
const BIENVENIDA_DEL_MODELO =
  /(^|[¡!.?…🌸✨💖💗💕🤗😊]\s*|\b(?:hola|d[ií]as|tardes|noches)[,!]?\s+(?:y\s+)?)(¡\s*)?((?:te damos la bienvenida|bienvenid[oa]s?(?:\/[oa]|\(a\))?)\b[^.!?¿\n🌸✨💖💗💕🤗😊]*?)(\s*)(?=[.!?¿\n🌸✨💖💗💕🤗😊]|$)/iu;

/** IA28: lo que se añade si el turno pasa a una persona y el modelo no lo dijo. */
export const TEXTO_YA_TE_COMUNICO = 'Quedó anotado 🌸';

/** Flags de un respaldo porque el modelo no respondió (no por la puerta de privacidad). */
const FALLOS_DEL_MODELO: ReadonlySet<string> = new Set(['llm_error', 'llm_sin_respuesta', FLAG_TOPE_DIARIO, 'llm_tope_conversacion']);
/** La respuesta de identidad debe decir que es un asistente virtualsi el modelo no lo dice, la del motor. */
const SE_IDENTIFICA = /\b(asistente virtual|asistente digital|inteligencia artificial|virtual assistant|chatbot|bot)\b|\bsoy (una |un )?ia\b/;

/**
 * IA28: la decisión con lo que redactó el modelo en modo modelo. La acción del motor manda (traspaso, marca, motivo,
 * nota); el modelo puede además pasar a una persona si ella lo pidió. Si el modelo no respondió (fallo, plazo, tope), una
 * frase neutra y a una persona (MOTIVO_MODELO_SIN_RESPUESTA). Si la puerta de privacidad paró el turno (el texto es el
 * del motor), la decisión del motor tal cual. Pura.
 */
export function aplicarRedaccionModelo(
  decision: Decision,
  redaccion: RedaccionTurno & { nota?: string | null },
  primerMensaje: boolean,
  conAviso = true,
  /** R11c (F1): lo que escribió el cliente en este turno (la ráfaga unida), para saber si cuenta un síntoma. */
  textoCliente: string | null = null,
): Decision {
  // R11c (F2; R11b, D03 «me ha estado doliendo un montón desdel servicio» y D06 «la herida está roja y caliente y tengo
  // escalofríos»): el motor no lo vio y el modelo lo marcó como de salud; quedaba una nota y el cliente seguía con el agente
  // (hasta le ofreció agendar). Una marca especializada del modelo escala: el turno pasa al equipo especializado como si lo hubiera visto
  // el motor (motivo `especializado`, y `sensible:otro` si el motor no dejó un tema), con la línea de urgencias según el síntoma.
  decision = conMarcaNegocioDelModelo(decision, redaccion);
  const flagsModo = ['modo:modelo', ...redaccion.flags.filter((x) => !decision.flags.includes(x))];
  const conElAviso = (t: string) => (primerMensaje && conAviso ? conAvisoDeDatos(t) : t);
  // (agente con IA en producción): lo que redactó el cerebro con herramientas sale TAL CUAL (con el aviso de
  // datos del primer mensaje, protección de datos). Ninguna capa del camino actual lo reescribe con regex (la promesa de que una
  // persona escribe ya, la pregunta que sigue, la línea de urgencias por la marca del motor, «ya te comunico»): el cerebro
  // ya aplicó sus redes de seguridad y verificó los hechos. Sus efectos (traspaso, marca y nota) se aplican como siempre.
  if (redaccion.flags.includes('cerebro:herramientas')) {
    const escalar = decision.escalar || redaccion.escalar;
    const marca = !escalar && redaccion.marcar === true;
    const texto = formatearMensaje(conElAviso(redaccion.texto));
    return {
      ...decision,
      respuesta: texto,
      escalar,
      marca,
      motivo: redaccion.escalar || marca ? redaccion.motivo : decision.motivo,
      flags: [...decision.flags, ...flagsModo],
      nota: decision.nota ?? (escalar || marca ? (redaccion.nota ?? undefined) : undefined),
      siguiente: { ...decision.siguiente, estado: escalar ? 'escalada' : decision.siguiente.estado },
    };
  }
  // fuera del horario de atención, lo que pasa a una persona dice cuándo le escribe (nunca «ya»), lo
  // escriba el modelo, su respaldo fijo o la verificación de su salida. Riesgo vital y urgencia, su texto de siempre.
  const cuando = esUrgente(decision.motivo, decision.flags) ? undefined : decision.cuandoEscribePersona;
  if (redaccion.flags.some((x) => FALLOS_DEL_MODELO.has(x))) {
    // S3d («un error no es motivo de traspaso»): si el motor ya pasaba el turno a una
    // persona por su propio motivo (pide una persona, salud…), como antes: la frase neutra y a una persona.
    if (decision.escalar) {
      // R11c (F1): un traspaso de salud fuera de horario lleva la línea de urgencias también con la frase neutra.
      const sintomaSinModelo = hayUnaAlerta(decision.flags, textoCliente);
      const respuesta = formatearMensaje(conElAviso(sinPromesaInmediata(TEXTO_MODELO_SIN_RESPUESTA, cuando, { sensible: esMotivoSensible(decision.motivo), sintoma: sintomaSinModelo !== false })));
      return {
        ...decision,
        respuesta,
        escalar: true,
        marca: false,
        motivo: decision.motivo,
        // (F-06): la memoria, sobre lo que de verdad se envía (no sobre el borrador del motor).
        flags: conMemoriaDeLoEnviado(decision, [...decision.flags, ...flagsModo, MOTIVO_MODELO_SIN_RESPUESTA], respuesta),
        siguiente: { ...decision.siguiente, estado: 'escalada' },
      };
    }
    // Si no, el fallo del modelo (error, plazo, tope) NO traspasa por sí solo: sale una respuesta segura que sigue la
    // conversación (el texto del motor de este turno, decidido con el estado real, o una pregunta para aclarar) y queda una
    // marca para el equipo (una nota por conversación, sin abrirla ni reasignarla).
    const base = decision.respuesta?.trim() ? decision.respuesta : TEXTO_SIGUE_SIN_MODELO;
    const respuesta = formatearMensaje(conElAviso(base));
    return {
      ...decision,
      respuesta,
      escalar: false,
      marca: true,
      // El tope diario manda (la nota avisa al equipo y al responsable técnico); si no, la marca del motor si la tenía.
      motivo: decision.marca && decision.motivo && !redaccion.flags.includes(FLAG_TOPE_DIARIO) ? decision.motivo : MOTIVO_MODELO_SIN_RESPUESTA,
      flags: conMemoriaDeLoEnviado(decision, [...decision.flags, ...flagsModo, MOTIVO_MODELO_SIN_RESPUESTA], respuesta),
    };
  }
  if (redaccion.texto === decision.respuesta) return { ...decision, flags: [...decision.flags, ...flagsModo] };
  // EVAL-REV A3 (corrida con el modelo real, caso-plan-solo 2 de 2): en un «no se realiza», si el texto del modelo se
  // rechazó por afirmar algo POR CONFIRMAR, salía la frase neutra («Ese detalle te lo explica el profesional… ¿Quieres
  // que te ayude a agendarla?»): no decía que el negocio no lo realiza y le ofrecía agendar. Sale el texto del motor
  // (aprobado por el negocio) con su acción.
  // Auditoría de A3 (punto 8): la marca y la nota del modelo (o de su verificación) se conservan, como en el camino general.
  if (decision.respuesta && !decision.escalar && !redaccion.escalar && decision.flags.includes('no_se_realiza') && redaccion.flags.includes('llm_rechazado_por_confirmar')) {
    const marcaModelo = redaccion.marcar === true;
    const marcaDelMotor = decision.marca;
    const marca = marcaDelMotor || marcaModelo;
    return {
      ...decision,
      marca,
      motivo: marcaDelMotor ? decision.motivo : marcaModelo ? redaccion.motivo : decision.motivo,
      flags: [...decision.flags, ...flagsModo, FLAG_NO_SE_REALIZA_TEXTO_MOTOR],
      nota: decision.nota ?? (marca ? (redaccion.nota ?? undefined) : undefined),
    };
  }
  const identidadSinDecirlo = decision.flags.includes('identidad_ia') && !SE_IDENTIFICA.test(normalizar(redaccion.texto));
  const pasa = decision.escalar || redaccion.escalar;
  // Q4 cambio 8 (auditoría): en el primer mensaje, la bienvenida de la variante de esta conversación.
  const delModelo = primerMensaje ? bienvenidaDeLaConversacion(redaccion.texto, decision.respuesta) : redaccion.texto;
  // Punto 13: la cita confirmada por la IA no lleva la promesa de que una persona escribe (ni «Ya te comunico…»).
  const confirmadaIa = (decision.escalar ? decision.motivo : redaccion.motivo) === MOTIVO_AGENDA_IA_CONFIRMADA;
  // R6 (H18): con un tema de salud y la próxima atención lejos, la línea de urgencias; R11c Q2: con cuándo escribe una persona.
  // R11c (F1; R11b, D07 y D08, regresión frente a producción): el síntoma se lee también en lo que ella escribió. La línea de
  // urgencias solo se quita si se sabe que no hay síntoma (`false`); con duda (`undefined`), sale: el modelo suele escribir el
  // día real que le da la guía, y eso no es haber decidido que no hay síntoma.
  const sintoma = hayUnaAlerta(decision.flags, textoCliente);
  const redactado = pasa && !confirmadaIa ? sinPromesaInmediata(sinPreguntaQueSigue(delModelo), cuando, { sensible: esMotivoSensible(decision.escalar ? decision.motivo : redaccion.motivo), sintoma: sintoma !== false }) : delModelo;
  // IA28 (salud al modelo): si el motor puso la línea de urgencias (un síntoma, o tras un servicio), sale
  // siempre, la escriba o no el modelo. R10AB14: «lorem ipsum dolor» → «acude a urgencias»): no con el
  // cerebro con herramientas: allí la decide el riesgo que clasificó el modelo, con la red del código que solo escala
  // (`CerebroHerramientas.cerrar`); aquí se pegaba por la marca del motor aunque el cerebro la hubiera descartado.
  const delCerebro = redaccion.flags.includes('cerebro:herramientas');
  // R11c (F2): y en el traspaso por la marca especializada del modelo con un síntoma en sus palabras, como la línea de siempre del
  // motor (`salidaSensible`), a cualquier hora: fuera de horario ya la puso `sinPromesaInmediata`.
  const lineaDelMotor = decision.respuesta?.includes(TEXTO_ALERTA_URGENCIAS) === true;
  const temaSensibleConAlerta = pasa && !confirmadaIa && decision.flags.includes(FLAG_ESCALA_POR_MARCA_NEGOCIO) && sintoma === true;
  const conUrgencias = !delCerebro && (lineaDelMotor || temaSensibleConAlerta) && !/urgencias|\b123\b|emergency/i.test(redactado) ? `${redactado.trimEnd()}\n\n${TEXTO_ALERTA_URGENCIAS}` : redactado;
  // el traspaso es interno. Ya no se le añade que pasa a una persona (IA28) y, en
  // el camino sin el cerebro con herramientas (que ya lo quita al cerrar), salen las frases que se lo anuncian o le prometen
  // que le escriben («Una asesora te escribe mañana…»).
  const urgencias = pasa && !confirmadaIa && !delCerebro ? sinAnunciarTraspaso(conUrgencias, mensajeFijo('sinElAnuncio')) : conUrgencias;
  const texto = identidadSinDecirlo && decision.respuesta ? decision.respuesta : formatearMensaje(conElAviso(urgencias));
  const escalar = decision.escalar || redaccion.escalar;
  // EVAL-REV A3 (B cambio 3,: #868 «¿qué me recomiendas?», #872 el chiste): la marca de la regla 5 de
  // («el agente no encontró la respuesta») solo queda si lo que sale ES una frase de la regla 5; si el modelo respondió
  // otra cosa, no hay nada que el equipo tenga que responder.
  const regla5NoSalio = decision.marca && decision.motivo === MOTIVO_DUDA_SIN_RESPUESTA && decision.flags.includes(FLAG_REGLA5) && !dijoLaRegla5(texto);
  const marcaDelMotor = decision.marca && !regla5NoSalio;
  const marca = !escalar && (marcaDelMotor || redaccion.marcar === true);
  const motivo = decision.escalar
    ? decision.motivo
    : redaccion.escalar
      ? redaccion.motivo
      : marcaDelMotor
        ? decision.motivo
        : redaccion.marcar
          ? redaccion.motivo
          : regla5NoSalio
            ? null
            : decision.motivo;
  return {
    ...decision,
    respuesta: texto,
    escalar,
    marca,
    motivo,
    // (F-06): la memoria `agenda:nat=…`, sobre lo que de verdad se envía.
    flags: conMemoriaDeLoEnviado(decision, [...decision.flags, ...flagsModo, ...(identidadSinDecirlo ? ['modelo_sin_identidad'] : []), ...(regla5NoSalio ? [FLAG_REGLA5_NO_SALIO] : [])], texto),
    nota: decision.nota ?? (escalar || marca ? (redaccion.nota ?? undefined) : undefined),
    siguiente: { ...decision.siguiente, estado: escalar ? 'escalada' : decision.siguiente.estado },
  };
}

/**
 * (F-06 de -r1/flujo.md): la memoria `agenda:nat=…` del turno calculada sobre lo que DE VERDAD
 * se envía. `decidir` la deja calculada sobre el borrador del motor; cuando redacta el modelo, lo enviado es otro texto y la
 * memoria decía, por ejemplo, que ya se ofreció agendar o que ya se dijo el valor cuando no salió (o al revés). Se rehace
 * desde la memoria de los turnos anteriores (`natural.memoria`) con las frases del texto enviado (sin el aviso de datos),
 * como un texto exento (no se cambia, solo se anota). Sin el contexto de la naturalidad o sin memoria en el turno, igual.
 * Lo que casos-turno.ts cambie después (el saludo, la oferta directa) no entra: está en «pendientes» de . Pura.
 */
export function conMemoriaDeLoEnviado(decision: Pick<Decision, 'natural'>, flags: string[], enviado: string | null): string[] {
  const natural = decision.natural;
  if (!natural || !enviado?.trim() || !flags.some((f) => f.startsWith(PREFIJO_MEMORIA))) return flags;
  const cuerpo = enviado.replace(avisoDatos(), '').trim();
  if (!cuerpo) return flags;
  const { memoria } = naturalizar({ ...natural, cuerpo, exento: true, encabezado: null, conAviso: false });
  return conMemoria(flags, memoria, natural.rechazo);
}

/** EVAL-REV A3 (B cambio 3): la regla 5 iba a marcar, pero el modelo respondió otra cosa: sin marca (solo la traza). */
export const FLAG_REGLA5_NO_SALIO = 'regla5_no_salio';
/** EVAL-REV A3: un «no se realiza» cuyo texto del modelo se rechazó por lo POR CONFIRMAR salió con el texto del motor. */
export const FLAG_NO_SE_REALIZA_TEXTO_MOTOR = 'no_se_realiza_texto_motor';
/** ¿Dice el texto una de las frases de la regla 5 de (`RESPUESTAS_REGLA5`)? Por su comienzo, sin emojis. Pura. */
export function dijoLaRegla5(texto: string): boolean {
  const limpio = (t: string) => normalizar(t).replace(/[^a-z0-9ñ ]+/g, ' ').replace(/\s+/g, ' ').trim();
  const t = limpio(texto);
  return RESPUESTAS_REGLA5.some((r) => t.includes(limpio(r).slice(0, 45)));
}

/** Lo que devuelve el modelo (o su respaldo) para sustituir en la decisión. */
export interface RedaccionTurno {
  texto: string;
  escalar: boolean;
  /** el modelo (o su verificación) deja una marca para el equipo sin pasar la conversación. */
  marcar?: boolean;
  motivo: string | null;
  flags: string[];
}

/**
 * AGN `aplicarRedaccion` con el cerebro. El texto del modelo (o de una plantilla del cerebro) pasa
 * por `naturalizar` con lo que `decidir` dejó preparado (memoria, saludo, aviso, lo que ya se sabe), y la memoria del
 * turno se rehace con lo que de verdad sale. Si no queda nada nuevo que decirle a una petición, pasa a una persona.
 * Si el repaso cambió el texto, la nota de voz no sale de lo que redactó el modelo (`voz` a `null`): diría otra cosa.
 */

/**
 * lo que se atiende siempre igual que hoy, a cualquier hora (encargo, «excepción obligatoria»):
 * riesgo vital, urgencia (la del mensaje, la de la conversación y la que menciona).
 */
const EXCEPCION_DE_HORARIO: ReadonlySet<string> = new Set(['riesgo_vital', 'urgencia_grave']);

/** riesgo vital y urgencia conservan su texto a cualquier hora (la línea 106, el 123, urgencias). Pura. */
function esUrgente(motivo: string | null | undefined, flags: readonly string[]): boolean {
  return motivo === 'riesgo_vital' || motivo === 'urgencia_grave' || flags.includes('riesgo_vital') || flags.includes('urgencia_grave');
}

/** R6 (H18): el traspaso es por un tema de salud (síntoma, complicación, medicamento, embarazo…). Pura. */
function esMotivoSensible(motivo: string | null | undefined): boolean {
  return motivo === 'especializado' || motivo === MOTIVO_INCIDENCIA_TRAS_SERVICIO;
}


/**
 * R9 (N04, verificación en vivo: «tomo anticoagulantes, ¿me lo puedo hacer?» un sábado recibió «acude a
 * urgencias» y no supo cuándo le escribe una persona): en el camino actual, como en el cerebro desde R7 (K09), el aviso
 * de urgencias fuera de horario es solo para un SÍNTOMA. ¿Lo hay en este turno? `true` con un síntoma de ahora (el
 * mensaje, `hablaDeUnaAlerta`, o los temas del motor: `sensible:sintoma`, una reacción tras un servicio); `false` si el
 * motor leyó los temas de salud y ninguno es un síntoma (un medicamento, una condición, embarazo); sin saberlo
 * (`undefined`), como antes. Pura.
 */
/**
 * R9 (K03): en un traspaso, la pregunta final del modelo que sigue la venta o la agenda («¿Qué zona te gustaría valorar?»,
 * «¿Te ayudo a agendar?») contradice «Una persona del equipo te escribe…» del mismo mensaje: se quita. Una pregunta que
 * sirve al traspaso (su nombre, un dato para la asesora) se queda. Pura.
 */
const PREGUNTA_QUE_SIGUE =
  /\b(?:agend\w*|valorar|asesoria|zona|zonas|servicio|tratamiento|te ayudo|te ayude|te gustaria|quieres|quisieras|te interesa|prefieres|te cuento|algo mas|otra duda|espacio|horario|mejorar|trabajar|tratar)\b/;
export function sinPreguntaQueSigue(texto: string): string {
  const parrafos = texto.trimEnd().split(/\n{2,}/);
  const ultimo = parrafos.at(-1) ?? '';
  // Un emoji suelto al final («¿Te ayudo a agendar? 🌸») va con su frase.
  const frases = ultimo.split(/(?<=[.!?])\s+(?=[^\s]*[\p{L}\p{N}¿¡])/u);
  const final = frases.at(-1) ?? '';
  if (!/\?\s*\p{Extended_Pictographic}*\s*$/u.test(final) || !PREGUNTA_QUE_SIGUE.test(normalizar(final))) return texto;
  const resto = frases.slice(0, -1).join(' ').trim();
  const quedan = resto ? [...parrafos.slice(0, -1), resto] : parrafos.slice(0, -1);
  return quedan.length ? quedan.join('\n\n') : texto;
}

/**
 * R11c (F2): la decisión del motor con la marca especializada del modelo (FLAG_MARCA_NEGOCIO_DEL_MODELO) convertida en un traspaso
 * al equipo especializado: `escalar`, motivo `especializado`, `escalado_tema_sensible` y el tema `sensible:otro` si el motor no dejó ninguno (con
 * duda, la línea de urgencias sale). La nota: el resumen del modelo o los temas de salud. No con el cerebro con herramientas
 * (él decide el traspaso de salud) ni si el turno ya pasa a una persona, Pura.
 */
/** R11c (F2): el turno pasó al equipo especializado por la marca especializada del modelo (no lo vio el motor). */
export const FLAG_ESCALA_POR_MARCA_NEGOCIO = 'escala_por_marca_negocio';
function conMarcaNegocioDelModelo(decision: Decision, redaccion: RedaccionTurno & { nota?: string | null }): Decision {
  if (!redaccion.flags.includes(FLAG_MARCA_NEGOCIO_DEL_MODELO) || redaccion.flags.includes('cerebro:herramientas')) return decision;
  if (decision.escalar || redaccion.escalar) return decision;
  const temas = decision.flags.some((f) => f.startsWith(PREFIJO_TEMA_SENSIBLE)) ? [] : [`${PREFIJO_TEMA_SENSIBLE}otro`];
  const flags = [...new Set([...decision.flags, 'escalado_tema_sensible', FLAG_ESCALA_POR_MARCA_NEGOCIO, ...temas])];
  return {
    ...decision,
    escalar: true,
    marca: false,
    motivo: 'especializado',
    flags,
    nota: redaccion.nota ?? notaDeTemaSensible(flags),
    siguiente: { ...decision.siguiente, estado: 'escalada' },
  };
}

function sintomaSiSeSabe(sintoma: boolean | undefined): { sintoma?: boolean } {
  return sintoma === undefined ? {} : { sintoma };
}
export function hayUnaAlerta(flags: readonly string[], texto?: string | null): boolean | undefined {
  if (texto && hablaDeUnaAlerta(texto)) return true;
  if (flags.some((f) => f === `${PREFIJO_TEMA_SENSIBLE}alerta` || f === `${PREFIJO_TEMA_SENSIBLE}tras_servicio` || f === MOTIVO_INCIDENCIA_TRAS_SERVICIO)) return true;
  // R11c (F1; R11b, D07 y D08: «me siento muy mal y tengo escalofríos», «me supura»): el tema `otro` es algo de salud que el
  // motor no supo clasificar, no «sin síntoma». Con él (y nada más) no se sabe: `undefined`, y la línea sale como antes.
  const temas = flags.filter((f) => f.startsWith(PREFIJO_TEMA_SENSIBLE));
  // R11c Q3 (NG3: «quedó disparejo»): con el texto, una queja por el resultado sin nada del cuerpo no es un
  // síntoma (pasa a una persona, sin la línea de urgencias), también si el tema es `otro` (la marca especializada del modelo).
  // Una duda sobre su salud que no es esa queja sigue con duda (`undefined`: la línea sale).
  if (texto && quejaDeResultado(normalizar(texto)) && temas.every((f) => f === `${PREFIJO_TEMA_SENSIBLE}otro` || f === `${PREFIJO_TEMA_SENSIBLE}resultado`)) return false;
  if (temas.some((f) => f === `${PREFIJO_TEMA_SENSIBLE}otro`)) return undefined;
  if (temas.length) return false;
  return texto ? false : undefined;
}

/** ¿se atiende este turno igual que hoy aunque sea fuera del horario de la IA? Pura. */
export function excepcionDeHorario(decision: Pick<Decision, 'motivo' | 'flags'>): boolean {
  return EXCEPCION_DE_HORARIO.has(decision.motivo ?? '') || decision.flags.some((f) => EXCEPCION_DE_HORARIO.has(f));
}

/** flags que dicen algo que se le dijo al cliente; fuera de horario no se le dijo nada, y no se guardan. */
const DICHO_A_LA_CLIENTE: ReadonlySet<string> = new Set([FLAG_AGENDA_EN_CURSO, FLAG_OFRECIO_AGENDAR, FLAG_PERSONA_OFRECIDA]);

/**
 * la decisión de hoy (`decidir`) para un turno decidido fuera del horario de la
 * IA (`AGENTE_HORARIO_IA=en-horario`). La IA no conversa y no se inventa ningún texto para el cliente:
 *
 *  · riesgo vital y urgencia (`excepcionDeHorario`): la decisión de hoy, tal cual;
 *  · lo que hoy no responde ni pasa ni marca (atendida por personas, ya escalada, IA apagada en el chat): igual;
 *  · lo que hoy ya pasa a personas (pide una persona, agenda completa, corte, «matar/morir»…): el mismo
 *    traspaso, con su mismo texto si lo tiene; la nota dice además que llegó fuera del horario de la IA;
 * contenido sexual explícito (nunca pasa a una persona): sin respuesta, solo la etiqueta;
 *  · todo lo demás (una respuesta, o una respuesta con marca): pasa a personas como el traspaso de hoy
 *    (nota «fuera del horario de la IA», equipo de escalado, `open`), SIN mensaje al cliente. El motivo
 *    que tenía en horario queda en un flag (`en_horario:…`) para su etiqueta y su nota. Lo que registra el
 *    CRM (la autorización de datos, el referente) se registra igual: no es conversar. La conversación sigue
 *    sin identificar si aún no lo estaba (no recibió el saludo ni el aviso de datos).
 *
 * Pura. La petición de una persona con `AGENTE_PIDE_PERSONA=ofrecer` (el ofrecimiento es conversar) la
 * vuelve a decidir CasosTurno sin ofrecer, antes de llamar aquí: así recibe el traspaso de hoy.
 */
export function fueraDeHorario(decision: Decision, actual: EstadoConversacion): Decision {
  if (excepcionDeHorario(decision)) return decision;
  if (decision.respuesta === null && !decision.escalar && !decision.marca) return decision;
  const conFlag = (flags: readonly string[]) => [...new Set([...flags, FLAG_FUERA_DE_HORARIO])];
  if (decision.escalar) return { ...decision, flags: conFlag(decision.flags) };
  // AGN tampoco la memoria de la naturalidad (`agenda:nat=…`): no se le dijo nada.
  const flags = conFlag(decision.flags.filter((f) => !DICHO_A_LA_CLIENTE.has(f) && !f.startsWith(PREFIJO_MEMORIA)));
  const siguiente: EstadoConversacion = { ...actual, consentimiento: decision.siguiente.consentimiento };
  if (decision.motivo === MOTIVO_CONTENIDO_SEXUAL) {
    return { ...decision, respuesta: null, marca: true, flags: [...new Set([...flags, FLAG_SIN_NOTA])], siguiente };
  }
  return {
    respuesta: null,
    escalar: true,
    marca: false,
    motivo: MOTIVO_FUERA_DE_HORARIO,
    flags: decision.motivo ? [...flags, `${PREFIJO_MOTIVO_EN_HORARIO}${decision.motivo}`] : flags,
    consentimiento: decision.consentimiento,
    marcarReferente: decision.marcarReferente,
    siguiente: { ...siguiente, estado: 'escalada' },
  };
}

/** el motivo y el flag de un protocolo del agente (los pone aplicar_servicio, cerebro/herramientas.ts). */
const PREFIJO_MOTIVO_PROTOCOLO = 'servicio:';
const PREFIJO_FLAG_PROTOCOLO = 'cerebro:protocolo=';

/**
 * (conversación 3464: la nota decía «motivo «servicio:comprobante-pago»»): el «Por qué» de un
 * protocolo del agente, legible: su nombre (del flag del turno; si no, la clave) y su etiqueta. Pura.
 */
function porQueDelProtocolo(motivo: string, flags: readonly string[], marca: boolean): string {
  const nombre = flags.find((f) => f.startsWith(PREFIJO_FLAG_PROTOCOLO))?.slice(PREFIJO_FLAG_PROTOCOLO.length) ?? motivo.slice(PREFIJO_MOTIVO_PROTOCOLO.length).replace(/-/g, ' ');
  const etiquetas = flags.filter((f) => f.startsWith(PREFIJO_ETIQUETA)).map((f) => f.slice(PREFIJO_ETIQUETA.length));
  const con = etiquetas.length ? ` (etiqueta ${etiquetas.join(', ')})` : '';
  return marca
    ? `se aplicó el protocolo del agente «${nombre}»${con}; revisar lo que dice el resumen`
    : `el protocolo del agente «${nombre}»${con} pide que lo revise una persona: la IA no lo dio por bueno ni por resuelto, queda por verificar`;
}

/**
 * Nota privada para las asesoras cuando el agente pasa una conversación.
 * `resumen` es lo que el modelo dejó para la asesora al pasarla (qué
 * necesita la persona); solo existe cuando redactó el modelo.
 */
export function notaDeEscalado(motivo: string | null, resumen: string | null = null, flags: readonly string[] = [], marca = false): string {
  const legible: Record<string, string> = {
    // Medido en producción (conversación 3462): la IA liberó un cupo que el equipo tenía para confirmar.
    // sin horario cargado de los profesionales del servicio (lo dice la nota del agente con el servicio).
    [MOTIVO_SIN_HORARIO_PROFESIONALES]: 'sin horario cargado de los profesionales del servicio que pidió («Reglas de la agenda de la IA» no los cuenta como disponibles); la IA no le ofreció horarios',
    [MOTIVO_CUPO_LIBERADO]: 'el cliente canceló la cita que la IA había pasado al equipo para confirmar; el cupo quedó liberado en la Agenda de la IA: NO confirmarla',
    // IA28.
    [MOTIVO_PRECIO_EXACTO]: 'ya se le explicó que el valor de cada servicio se define en la asesoría y exige el precio exacto: revisarlo con ella (el agente no da precios de servicios)',
    // S3d: ya no pasa la conversación por esto; es una marca (la IA sigue con ella).
    [MOTIVO_MODELO_SIN_RESPUESTA]: 'el modelo no respondió a tiempo (fallo, plazo o tope) y el agente le respondió con el texto del motor de reglas, sin pasar la conversación: revisar que la respuesta le sirva',
    // motivos nuevos o que ahora son marca (el agente sigue respondiendo).
    urgencia_grave:
      'URGENTE: la persona describe un síntoma agudo o una emergencia; se le dijo que vaya a urgencias o llame al 123. Escribirle ya y avisar al área especializada',
    // EVAL-REV A3 (B cambio 4): lo que preguntó de verdad (#872: promociones salía como «medios de pago»).
    pagos:
      flags.includes(FLAG_PAGOS_PROMOCIONES) && !flags.includes(FLAG_PAGOS_MEDIOS)
        ? 'preguntó por promociones (no están publicadas: el agente no las dio y le dijo que el equipo se las confirma al agendar)'
        : flags.includes(FLAG_PAGOS_PROMOCIONES)
          ? 'pregunta por medios de pago o financiación y por promociones (no están publicados: el agente no los dio)'
          : 'pregunta por medios de pago o financiación (lo que no está publicado, el agente no lo dio)',
    pausa: 'el agente está en pausa (corte activo desde el CRM)',
    // SALUD-TRASPASO: también es el motivo del traspaso por salud (la nota dice qué preguntó, sin datos personales).
    especializado: 'el cliente habla de síntomas o de su salud (un medicamento, una condición, un síntoma o una complicación); el agente no le da indicaciones profesionales: que la oriente una persona del equipo especializado por este chat',
    // (M-19): pasa a una persona del área especializada en el mismo turno.
    incidencia_tras_servicio: 'el cliente cuenta un síntoma o una reacción tras un servicio que ya se hizo: que la contacte una persona del área especializada',
    area_negocio: 'la consulta es del área especializada',
    pide_humano: 'el cliente pidió hablar con una persona',
    // EVAL-REV A3 (B cambio 4, #870): «insiste» solo desde la segunda vez (antes salía la primera).
    precio: flags.includes(FLAG_PRECIO_INSISTE)
      ? 'el cliente insiste en el precio (ya preguntó antes); se le explicó que se define en la asesoría'
      : 'preguntó el precio; se le explicó que el valor de cada servicio se define en la asesoría y el valor de la asesoría',
    fuga_precio: 'la respuesta mencionaba un precio y se bloqueó',
    incierto: 'no se pudo confirmar si la última respuesta automática llegó',
    fallido: 'el agente no pudo procesar el último mensaje',
    agendar: flags.includes(FLAG_AGENDA_D196)
      ? 'quiere agendar una asesoría: el agente le pide el día, la franja y los datos de su perfil y, con ellos, se la pasa a una asesora con un resumen. Si no llega a darlos, escribirle'
      : 'quiere agendar una asesoría: el agente le pide el día y la hora y, cuando los tenga, pasa la conversación al equipo con un resumen. Si no llega a darlos, escribirle',
    [MOTIVO_AGENDA_IA_CONFIRMADA]: 'la IA dejó agendada su asesoría: la reserva quedó confirmada en la Agenda de la IA con sus datos completos.',
    [MOTIVO_AGENDA_IA_SIN_DATOS]: 'quiere agendar su asesoría y la IA le apartó un cupo, pero no consiguió sus datos. Pídeselos, confirma la reserva en el panel (Agenda de la IA)',
    [MOTIVO_AGENDA_OTRA_PERSONA]: 'quiere agendar una asesoría para otra persona (hija, mamá, hermana…): la IA no le pidió los datos ni confirmó. Confirma la edad y los datos de quien se valora, confirma la reserva en el panel (Agenda de la IA)',
    [MOTIVO_AGENDA_LISTA]: 'quiere agendar su asesoría y ya dio el día; el agente le pidió los datos de su perfil y le dijo que su conversación pasó a una asesora para confirmar la hora exacta. Ofrécele la hora, confírmala y escríbele por este chat',
    // (V-08): con todos los datos, pasa a personas.
    agendar_completo: 'ya dio el día y la hora que prefiere para su asesoría (y el servicio o el nombre, si los dijo). Confirmarle la cita sobre la agenda real y escribirle por este chat',
    // (F-01 y F-05).
    // R4c (en vivo): sin elegir ninguno de los horarios de la Agenda de la IA no es «no entendió los datos».
    //: el calendario no respondió a mitad de la agenda de la IA.
    [MOTIVO_AGENDA_INCOMPLETA]: flags.includes(FLAG_AGENDA_IA_CAIDA)
      ? 'quiere agendar su asesoría y la Agenda de la IA no respondió (o se apagó) a mitad de la agenda. Escríbele por este chat para terminar de agendarla; si la IA le había apartado un cupo, confírmalo o libéralo en el panel (Agenda de la IA)'
      : flags.includes(FLAG_SIN_ELECCION)
        ? 'quiere agendar su asesoría; la IA le ofreció horarios de la Agenda de la IA y no eligió ninguno. Escribirle por este chat para buscarle un horario con lo que ya dio'
        : 'quiere agendar su asesoría, pero tras dos preguntas seguidas el agente no entendió todos los datos. Escribirle por este chat para terminar de agendarla con lo que ya dio',
    // escribe en inglés y una respuesta salió en español.
    idioma_ingles: 'escribe en inglés y una respuesta salió en español porque no tiene traducción aprobada',
    // (C-11).
    [MOTIVO_AGENDA_MENOS_2H]: 'URGENTE: quiere una cita a menos de 2 horas; el agente no la autoagenda: validarla a mano y escribirle ya por este chat',
    // .
    [MOTIVO_FUERA_DE_CATALOGO]: 'pidió un servicio que no está en el catálogo del negocio (la hoja de Marketing) y, tras decírselo, insiste en que se valide como excepción. Revisarlo y escribirle por este chat',
    [MOTIVO_GESTION_CITA]: 'tiene una cita o una asesoría y pide gestionarla (reprogramar, cancelar o confirmar, o dice que ya pagó o que no puede asistir). Revisar su cita y escribirle por este chat',
    // AGN los traspasos nuevos.
    [MOTIVO_VARIAS_PERSONAS]: 'quiere una cita para varias personas. Coordinar las citas y escribirle por este chat',
    [MOTIVO_PAGO]: 'está en el paso del pago (enlace, abono, comprobante, cuenta o medios de pago). Ayudarle con el pago por este chat',
    [MOTIVO_REPITE_SIN_AVANZAR]: 'pidió algo a lo que el agente solo podía repetir lo que ya le había dicho (o volvió a preguntar lo mismo). Escribirle por este chat',
    [MOTIVO_ADJUNTO_FOTO]: 'el cliente envió una foto; revisarla',
    [MOTIVO_ADJUNTO_ARCHIVO]: 'el cliente envió un archivo sin texto (audio, documento, video o ubicación); revisarlo en la conversación',
    // R11 (A03): la IA sigue atendiendo lo que pidió (la agenda, el precio…).
    [MOTIVO_OPONE_PUBLICIDAD]: NOTA_OPONE_PUBLICIDAD,
    // C3 (EVAL-REV, conversación 870): no «no encontró la respuesta», sino qué preguntó y qué se le dijo.
    [MOTIVO_FUERA_DE_ALCANCE]: `preguntó por algo que el negocio no atiende (${
      flags.filter((f) => f.startsWith(PREFIJO_FUERA_DE_ALCANCE)).map((f) => f.slice(PREFIJO_FUERA_DE_ALCANCE.length)).join(', ') || 'fuera del alcance del negocio'
    }); el agente le dijo, con su texto fijo, que el negocio no lo atiende y que lo consulte con el profesional correspondiente, sin darle indicaciones. Si hace falta, orientarla por este chat`,
    // AGN (punto 3).
    [MOTIVO_CRITERIO_PROFESIONAL]:
      'preguntó algo que depende del criterio del profesional (si puede hacerse un servicio en su situación: un viaje, un evento, una fecha); el agente le dijo que lo define el profesional en la asesoría. Si hace falta, consultarlo con el profesional y responderle por este chat',
    queja: 'la persona tiene una queja o está molesta con la atención',
    duda_sin_respuesta: 'el agente no encontró la respuesta en la información publicada',
    // Cuál y por qué no le aplica van en la nota (la plantilla del negocio).
    [MOTIVO_PROMOCION_NO_APLICA]: 'pidió una promoción de Promociones que no le aplica; no se le negó ni se le confirmó',
    otro: 'el agente consideró que debe atenderla una persona',
    conversacion_larga: 'la conversación con el agente superó el tope de turnos con el modelo; desde aquí responde el motor de reglas',
    // (cerebro): un tema que el negocio aún no confirma; el agente respondió de forma neutra.
    por_confirmar: 'preguntó por algo que el negocio aún no confirma (POR CONFIRMAR en el cerebro): el agente respondió de forma neutra; confirmarle el dato si hace falta',
    cita_inventada: 'quiere agendar (el agente iba a confirmar una cita que no existe y se bloqueó)',
    revocacion_datos:
      'la persona revocó la autorización de datos o pidió borrarlos; quedó registrado en el CRM. Confirmar con ella y tramitar la solicitud en el plazo legal',
    solicitud_datos:
      'la persona puede estar revocando la autorización de datos o pidiendo que no la contacten o que borren sus datos. No se registró nada: confirmar con ella qué pide antes de registrarlo',
    contenido_inapropiado:
      'el mensaje habla de matar, morir o el suicidio sin una intención explícita reconocida; leerlo y responder una persona',
    // se filtra, no se bloquea ni se pasa.
    contenido_sexual:
      'el mensaje tenía contenido sexual explícito y se filtró: el agente le respondió un texto neutro, no se pasó a nadie y, si insiste, ya no le responde. Si es un cliente con un servicio íntimo o una molestia en la zona íntima, retomarla',
    adjunto_sin_texto:
      'la persona envió un archivo sin texto (foto, audio, documento, video o ubicación). El agente no lo abre: revisarlo en la conversación y responder',
    // AGN INT-AG (parte 2): lo que el agente leyó de la foto va debajo, en su propia línea (solo en memoria).
    [MOTIVO_FOTO_A_PERSONA]:
      'el cliente envió una foto que necesita a una persona (un comprobante, un documento o algo que pide criterio profesional); el agente solo le agradeció la foto. Revisarla en la conversación y responderle',
    envio_rechazado: 'WhatsApp rechazó la última respuesta automática: la persona no la recibió',
    riesgo_vital:
      // no afirma que sea el cliente (puede hablar de otra persona: «mi amiga se va a matar»).
      'URGENTE: el mensaje habla de que ella u otra persona se quite la vida o se haga daño. Escribirle ya y no dejar la conversación sin respuesta; avisar al profesional',
    //: la IA no conversa fuera de su horario (AGENTE_HORARIO_IA=en-horario).
    [MOTIVO_FUERA_DE_HORARIO]: 'llegó fuera del horario en que responde la IA («Inteligencia artificial › Horarios») y el agente no le respondió nada; escribirle por este chat',
  };
  // (v-06): con la IA apagada en el chat no se le dijo nada a la persona (como con la pausa): la nota no
  // puede decir que se la mandó a urgencias.
  const apagada = flags.includes(MOTIVO_IA_APAGADA);
  const detalle = apagada && motivo === 'urgencia_grave'
    ? 'URGENTE: la persona describe un síntoma agudo o una emergencia. Escribirle ya (urgencias o 123) y avisar al área especializada'
    : motivo === MOTIVO_MODELO_SIN_RESPUESTA && flags.includes(FLAG_TOPE_DIARIO)
      // el tope no es un fallo puntual; mientras dure, TODAS las conversaciones pasan a personas.
      ? NOTA_TOPE_DIARIO
      : motivo ? (legible[motivo] ?? (motivo.startsWith(PREFIJO_MOTIVO_PROTOCOLO) ? porQueDelProtocolo(motivo, flags, marca) : `motivo «${motivo}»`)) : 'sin motivo registrado';
  // fuera del horario de la IA. Un traspaso que ya era de hoy lo dice además; uno nuevo (sin texto a la
  // cliente) dice lo que el agente habría marcado en horario.
  const fuera = flags.includes(FLAG_FUERA_DE_HORARIO) && motivo !== MOTIVO_FUERA_DE_HORARIO;
  const enHorario = flags
    .filter((f) => f.startsWith(PREFIJO_MOTIVO_EN_HORARIO))
    .map((f) => f.slice(PREFIJO_MOTIVO_EN_HORARIO.length))
    .map((m) => ` En horario, el agente la habría marcado así: ${legible[m] ?? `motivo «${m}»`}.`)
    .join('');
  // R4c: con el motivo de no elegir horario, la nota de `agenda_ia:sin_eleccion` ya va en «Por qué» (no se repite).
  const ademas = flags
    .filter((f) => f in ADICIONALES && !(f === FLAG_OPONE_PUBLICIDAD && motivo === MOTIVO_OPONE_PUBLICIDAD) && !(f === FLAG_SIN_ELECCION && motivo === MOTIVO_AGENDA_INCOMPLETA))
    .map((f) => ` También: ${ADICIONALES[f]!.nota}.`)
    .join('')
    + (apagada ? ' Además: la IA está apagada en este chat (etiqueta ia-apagada) y el agente no le respondió nada.' : '')
    + (fuera ? ' Además: llegó fuera del horario en que responde la IA («Inteligencia artificial › Horarios»).' : '')
    + enHorario;
  const cabeza = marca ? 'Agente de IA (sigue atendiendo; no se le avisó al cliente): para el equipo.' : 'Agente de IA: paso esta conversación a una persona.';
  const nota = `${cabeza} Por qué: ${detalle}.${ademas}`;
  const extra = resumen?.trim();
  // AGN (criterio «la nota lleva lo que el cliente ya dio, sin su nombre»): en un paso a personas sin resumen
  // de la agenda, lo que ya dio (servicio o interés, día, hora, personas), sacado de los flags del turno.
  const dio = !marca && motivo && TRASPASO.has(motivo) && !/Servicio:/.test(extra ?? '') ? loQueYaDio(flags) : null;
  const completa = dio ? `${nota} ${dio}` : nota;
  return extra ? `${completa}\nResumen del agente: ${extra}` : completa;
}

/** AGN «Lo que ya dio: …» desde los flags del turno (nunca el nombre: los flags no lo llevan), o `null`. */
export function loQueYaDio(flags: readonly string[]): string | null {
  const d = agendaDeFlags(flags);
  const interes = flags.filter((f) => f.startsWith(PREFIJO_INTERES)).map((f) => f.slice(PREFIJO_INTERES.length).replace(/-/g, ' '));
  const personas = flags.find((f) => f.startsWith(PREFIJO_PERSONAS))?.slice(PREFIJO_PERSONAS.length);
  const partes = [
    ...(d.servicio ? [`servicio ${d.servicio}`] : interes.length ? [`interés ${[...new Set(interes)].join(', ')}`] : []),
    ...(d.dia ? [`día ${d.dia}`] : []),
    ...(d.hora ? [`hora ${d.hora}`] : []),
    ...(personas ? [`${personas} personas`] : []),
    // qué datos del perfil dio (nunca sus valores: están en el chat).
    ...(d.perfil?.length ? [`datos del perfil: ${d.perfil.map((p) => (p === 'fecha' ? 'fecha de nacimiento' : p)).join(', ')}`] : []),
  ];
  return partes.length ? `Lo que ya dio: ${partes.join('; ')}.` : null;
}

/**
 * Etiqueta de Chatwoot para cada motivo de escalado: las asesoras filtran la
 * bandeja por ella. `consulta-negocio` es el caso de: la asesora no
 * responde hasta consultar al profesional. Las crea configurar-chatwoot.sh.
 */
export function etiquetaDeMotivo(motivo: string | null): string {
  const mapa: Record<string, string> = {
    especializado: 'consulta-negocio',
    incidencia_tras_servicio: 'consulta-negocio',
    area_negocio: 'consulta-negocio',
    precio: 'precio',
    fuga_precio: 'precio',
    pide_humano: 'pide-humano',
    pausa: 'pausa-agente',
    incierto: 'revisar-agente',
    fallido: 'revisar-agente',
    extraccion_instrucciones: 'revisar-seguridad',
    suplantacion_rol: 'revisar-seguridad',
    datos_de_terceros: 'revisar-seguridad',
    infraestructura: 'revisar-seguridad',
    contenido_inapropiado: 'revisar-seguridad',
    // etiqueta propia para filtrar la bandeja (la crea configurar-chatwoot.sh).
    contenido_sexual: 'filtro-contenido',
    fuera_de_ambito: 'escalado-agente',
    // Motivos del modelo (herramienta pasar_a_persona) y de sus topes. (y la observación 4 de la auditoría de
    //): la marca `agendar` es `ia-agendando` siempre (la IA agenda, sin aviso); un paso a personas con este motivo
    // lleva `agenda-asesora` (CasosTurno.avisar).
    // sin la agenda por código activa, la etiqueta visible; con ella (FLAG_IA_AGENDANDO),
    // etiquetasDelPaso pone `ia-agendando`.
    agendar: ETIQUETA_AGENDA_ASESORA,
    // `agendar-asesoria` solo con la cita confirmada y los datos
    // completos; cuando la IA no puede cerrar y sigue una asesora, `agenda-asesora` (antes, todos `agendar-asesoria`).
    [MOTIVO_AGENDA_IA_CONFIRMADA]: ETIQUETA_AGENDAR_ASESORIA,
    [MOTIVO_AGENDA_IA_SIN_DATOS]: ETIQUETA_AGENDA_ASESORA,
    // la cita es para otra persona.
    [MOTIVO_AGENDA_OTRA_PERSONA]: ETIQUETA_AGENDA_ASESORA,
    // (V-08).
    agendar_completo: ETIQUETA_AGENDA_ASESORA,
    // (F-01 y F-05).
    [MOTIVO_AGENDA_INCOMPLETA]: ETIQUETA_AGENDA_ASESORA,
    [MOTIVO_GESTION_CITA]: ETIQUETA_AGENDA_ASESORA,
    // el servicio sin horario cargado de sus profesionales: lo agenda una persona.
    [MOTIVO_SIN_HORARIO_PROFESIONALES]: ETIQUETA_AGENDA_ASESORA,
    // sin etiqueta nueva que crear en Chatwoot.
    [MOTIVO_FUERA_DE_CATALOGO]: 'escalado-agente',
    // (C-11).
    [MOTIVO_AGENDA_MENOS_2H]: ETIQUETA_AGENDA_ASESORA,
    [MOTIVO_AGENDA_LISTA]: ETIQUETA_AGENDA_ASESORA,
    // AGN.
    [MOTIVO_VARIAS_PERSONAS]: ETIQUETA_AGENDA_ASESORA,
    [MOTIVO_PAGO]: ETIQUETA_AGENDA_ASESORA,
    [MOTIVO_REPITE_SIN_AVANZAR]: 'escalado-agente',
    [MOTIVO_ADJUNTO_FOTO]: 'adjunto-sin-texto',
    [MOTIVO_ADJUNTO_ARCHIVO]: 'adjunto-sin-texto',
    // AGN (punto 3): la etiqueta especializada que ya existe en Chatwoot (nada nuevo que crear).
    [MOTIVO_CRITERIO_PROFESIONAL]: 'consulta-negocio',
    // C3 (EVAL-REV): una condición que el negocio no atiende, con la etiqueta especializada que ya existe (nada nuevo que crear).
    [MOTIVO_FUERA_DE_ALCANCE]: 'consulta-negocio',
    // la queja tiene su etiqueta (el motor ya la reconoce, no solo el modelo).
    queja: 'queja',
    duda_sin_respuesta: 'escalado-agente',
    [MOTIVO_PROMOCION_NO_APLICA]: 'escalado-agente',
    otro: 'escalado-agente',
    conversacion_larga: 'escalado-agente',
    // (cerebro): sin etiqueta nueva (habría que crearla en Chatwoot, ops/compose/prod/configurar-chatwoot.sh):
    // la de «revisar» y la nota dicen qué falta confirmar.
    por_confirmar: 'escalado-agente',
    cita_inventada: ETIQUETA_AGENDA_ASESORA,
    // revocar o pedir algo sobre sus datos (protección de datos).
    revocacion_datos: 'datos-personales',
    solicitud_datos: 'datos-personales',
    // R11 (A03): se opone a recibir publicidad (la oposición la registra una persona).
    [MOTIVO_OPONE_PUBLICIDAD]: 'datos-personales',
    // b: habla de quitarse la vida o de hacerse daño.
    riesgo_vital: 'riesgo-vital',
    // H13: solo un archivo, sin texto.
    adjunto_sin_texto: 'adjunto-sin-texto',
    // AGN INT-AG (parte 2): la misma carpeta que una foto sin leer (sin etiqueta nueva que crear en Chatwoot).
    [MOTIVO_FOTO_A_PERSONA]: 'adjunto-sin-texto',
    // H5: WhatsApp rechazó la respuesta del agente.
    envio_rechazado: 'revisar-agente',
    // emergencia aguda (pasa a personas, nota URGENTE). Usa la etiqueta especializada
    // que ya existe en Chatwoot (roja): no hace falta crear otra para desplegar hoy.
    urgencia_grave: 'consulta-negocio',
    pagos: 'precio',
    //: sin etiqueta nueva (habría que crearla en Chatwoot): la de escalado, que ya existe; la
    // del motivo que tenía en horario se suma aparte (etiquetasDelPaso).
    [MOTIVO_FUERA_DE_HORARIO]: 'escalado-agente',
  };
  return (motivo && mapa[motivo]) || 'escalado-agente';
}

/** Etiquetas que usa el agente: configurar-chatwoot.sh las crea a partir de aquí. */
export const ETIQUETAS_DEL_AGENTE = [
  'consulta-negocio',
  'precio',
  'pide-humano',
  'pausa-agente',
  'revisar-agente',
  'revisar-seguridad',
  'escalado-agente',
  'agendar-asesoria',
  // mientras la IA agenda, y cuando la IA no puede cerrar y sigue una asesora.
  'ia-agendando',
  'agenda-asesora',
  'datos-personales',
  'queja',
  'riesgo-vital',
  'adjunto-sin-texto',
  // contenido sexual explícito filtrado (marca, nunca pasa a una persona).
  'filtro-contenido',
] as const;

/** (V-08, B-6): flag del turno con un servicio de interés (`interes:plan-premium-estandar`). */
export const PREFIJO_INTERES = 'interes:';
/** Cuántos tratamientos de interés caben en el atributo (los primeros que nombró). */
export const MAX_INTERES = 6;

/**
 * PIPELINE-AUTO («Sí, que el agente lo publique»): el paso de la agenda de la
 * conversación (`PASOS_AGENDA` de los contratos), que el agente escribe en el atributo `paso_agenda` de Chatwoot y el
 * pipeline automático del CRM lee. Sale de los flags de sus turnos, DEL MÁS VIEJO AL MÁS NUEVO (este turno el último),
 * y es el más avanzado al que llegó: nunca retrocede. Pura.
 *
 * - `cita`: la agenda de la IA apartó un cupo (`agenda_ia:apartada`) y ella no lo liberó después
 * (`agenda_ia:liberada_por_ella`,: la cita cancelada no sigue como «cita»). Pedir reprogramar o cancelar una
 * cita que ya tiene (`gestion_cita`) NO cuenta (auditoría PIPELINE-AUTO).
 * Si hace falta no publicarlo, `casos-turno.ts` lo quita como el interés y el área.
 * - `pago`: el paso del pago o del abono (`pago_abono`).
 * - `datos`: la agenda se completó (`agenda_completa`) o pasó al equipo con la hora (`agenda_traspasada` con
 *   `agenda:hora=`, p. ej. a menos de 2 h); faltan sus datos, que toma la asesora.
 * - `dia_hora`: dio el día y la hora (`agenda:dia=` y `agenda:hora=` en la misma agenda, aunque en turnos distintos).
 * - `interes`: quiere agendar (la agenda empezó: `agenda`, `agenda_en_curso`, `agenda_pregunta:`) o preguntó por un
 *   tratamiento (`interes:<id>`, `servicio`), sin día ni hora. POR CONFIRMAR: `ofrecio_agendar` solo, no (lo
 *   ofreció el agente, no lo pidió ella).
 *
 * Una agenda nueva empieza tras `agenda_completa` o `agenda_traspasada` (como `agendaDeTurnos`): el día y la hora de la
 * anterior no se suman a los de la siguiente.
 */
export function pasoAgendaDe(turnos: readonly (readonly string[] | null | undefined)[]): PasoAgenda | null {
  let paso: PasoAgenda | null = null;
  const subir = (p: PasoAgenda) => {
    if (paso === null || PASOS_AGENDA.indexOf(p) > PASOS_AGENDA.indexOf(paso)) paso = p;
  };
  let dia = false;
  let hora = false;
  let cita = false;
  for (const crudos of turnos) {
    const flags = crudos ?? [];
    if (flags.some((f) => f.startsWith(`${PREFIJO_AGENDA}dia=`))) dia = true;
    if (flags.some((f) => f.startsWith(`${PREFIJO_AGENDA}hora=`))) hora = true;
    // Auditoría PIPELINE-AUTO: solo el cupo que apartó la agenda de la IA; pedir reprogramar o cancelar una cita
    // que ya tiene (`gestion_cita`) no es tener una cita nueva.
    if (flags.includes(FLAG_APARTADA)) cita = true;
    // Medido en producción (conversación 3462): si ella liberó su cupo (y no apartó otro en el mismo turno), ya no
    // tiene cita: el paso vuelve a lo demás que dio. Un hecho de la agenda, no del lenguaje.
    else if (flags.includes(FLAG_LIBERADA_POR_ELLA)) cita = false;
    if (flags.includes(MOTIVO_PAGO)) subir('pago');
    if (flags.includes(FLAG_AGENDA_COMPLETA) || (flags.includes(FLAG_AGENDA_TRASPASADA) && hora)) subir('datos');
    if (dia && hora) subir('dia_hora');
    if (
      flags.some(
        (f) => f === FLAG_AGENDA || f === FLAG_AGENDA_EN_CURSO || f === 'servicio' || f.startsWith(PREFIJO_PREGUNTA_AGENDA) || f.startsWith(PREFIJO_INTERES),
      )
    ) {
      subir('interes');
    }
    if (flags.includes(FLAG_AGENDA_COMPLETA) || flags.includes(FLAG_AGENDA_TRASPASADA)) {
      dia = false;
      hora = false;
    }
  }
  if (cita) subir('cita');
  return paso;
}

/**
 * Datos del CRM que ven las asesoras en la barra lateral de la conversación.
 * Solo lo necesario para atender (sin datos sensibles): quién es, si autorizó
 * el tratamiento de datos y dónde está su ficha.
 */
export function atributosConversacion(
  persona: { tipo: 'cliente' | 'lead'; id: string },
  consentimiento: EstadoConversacion['consentimiento'],
  panelUrl: string | null,
  /** (V-08, B-6): los servicios de interés de la conversación (ids del clasificador), en orden. */
  interes: readonly string[] = [],
  /** PIPELINE-AUTO: el paso de la agenda (`pasoAgendaDe`); sin paso, no se escribe. */
  pasoAgenda: PasoAgenda | null = null,
  /**
   * ANUNCIO: el anuncio de origen (`atributosDelAnuncio`, anuncio.ts): `anuncio` (el titular) y `anuncio_id`
   * (el `source_id` de Meta), los atributos que crea configurar-chatwoot.sh y lee el CRM. Sin anuncio, no se escriben.
   */
  anuncio: { titular: string | null; id: string | null } | null = null,
): Record<string, string> {
  const atributos: Record<string, string> = {
    tipo_contacto: persona.tipo === 'cliente' ? 'Cliente' : 'Lead',
    consentimiento_datos: consentimiento,
  };
  // B-6: el atributo `interes` (lo crea configurar-chatwoot.sh, E23): varios, separados por coma, legibles.
  const legibles = [...new Set(interes.map((id) => id.replace(/-/g, ' ').trim()).filter(Boolean))].slice(0, MAX_INTERES);
  if (legibles.length) atributos['interes'] = legibles.join(', ');
  // PIPELINE-AUTO: el atributo `paso_agenda` (lo crea configurar-chatwoot.sh), solo con un valor de PASOS_AGENDA.
  if (pasoAgenda !== null && PASOS_AGENDA.includes(pasoAgenda)) atributos['paso_agenda'] = pasoAgenda;
  if (anuncio?.titular) atributos['anuncio'] = anuncio.titular;
  if (anuncio?.id) atributos['anuncio_id'] = anuncio.id;
  if (panelUrl) {
    const pagina = persona.tipo === 'cliente' ? 'clientes' : 'leads';
    atributos['ficha_crm'] = `${panelUrl}/panel/${pagina}?ficha=${encodeURIComponent(persona.id)}`;
  }
  return atributos;
}
