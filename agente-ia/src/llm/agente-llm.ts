import { ZONA_HORARIA } from '../zona';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { IA_POR_DEFECTO, ASESORIA_POR_DEFECTO_COP, type ContextoAgente, type ParteDelPerfilAgendaIa } from '../comun/contratos';
import { mensajeFijo, textosDelAgente } from '../nucleo/textos-agente';
import { conHerramienta, NOTA_AGENDAR } from '../cerebro/frases-herramientas';
import type { Cerebro } from '../conocimiento/cerebro';
import { CerebroAgente, type Recuperacion } from '../conocimiento/cerebro-agente';
import { Conocimiento, type Fragmento } from '../conocimiento/conocimiento';
import { escribeUnHombre } from '../conocimiento/clasificar';
import { esNoRealizado } from '../conocimiento/catalogo';
import { planDeMaterial, PREFIJO_MATERIAL, type EnvioMaterial } from '../conocimiento/material';
import { bloqueCerebro, frasesProhibidas, infoEspecializadaSinValidar, sinInfoEspecializada, type BloqueCerebro } from '../conocimiento/redaccion-cerebro';
import type { TurnoAnterior } from '../conocimiento/recuperar';
import { avisoDatos, DATOS_NEGOCIO, pesos } from '../motor/negocio';
import {
  agendaDeFlags,
  datosDeAgenda,
  FLAG_AGENDA_D196,
  FLAG_AGENDA_EN_CURSO,
  FLAG_AGENDA_PERFIL,
  MOTIVO_AGENDA_COMPLETA,
  MOTIVO_AGENDA_INCOMPLETA,
  pasoDeAgenda,
  PREGUNTA_SIN_SIGNO,
  PREFIJO_PREGUNTA_AGENDA,
  preguntaPorLoQueFalta,
  resumenDeAgenda,
  TEXTO_PASO_A_PERSONA,
  type EstadoAgenda,
} from '../motor/reglas';
import { normalizar } from '../motor/salida';
import { cumpleElPaso, preguntaDelPaso, type PasoD196 } from '../motor/agenda-perfil';
import { faltanParaConfirmar, nombraLaFranja, nombraOpcion, ofertaConExplicacion, ofertaInventa, TEXTO_CUAL_DE_LOS_HORARIOS } from '../motor/agenda-ia';
import { conElDiaReal, fechaParaElModelo, franjaHumana, relojAgenda, sinElAnio } from '../motor/agenda-tiempo';
/**
 * El tratamiento de interés de la regla 16 de las instrucciones (el más reciente). C8 (EVAL-REV A-09, conv 868): si
 * el primero que pidió es otro, va delante y dicho como tal. Pura.
 */
export function interesDelPerfil(agenda: Pick<EstadoAgenda, 'interes' | 'interesPrimario'> | null | undefined): string | null {
  const legible = (id: string | null | undefined) => id?.replace(/-/g, ' ') || null;
  const reciente = legible(agenda?.interes);
  const primario = legible(agenda?.interesPrimario);
  if (!primario || !reciente || primario === reciente) return reciente ?? primario;
  return `${primario}, lo primero que pidió, y ${reciente}`;
}

/** (A10d): sin tratamiento nombrado y con la pieza principal POR CONFIRMAR de otro, se pregunta qué quiere mejorar. */
export const TEXTO_QUE_TRATAMIENTO = IA_POR_DEFECTO.mensajesFijos.queTratamiento;
/** DIAG-P4: lo que devuelve `buscar_conocimiento` en un turno de salud (sin datos de servicios). */
export const TEXTO_HERRAMIENTA_TEMA_SENSIBLE = 'Este tema lo revisa una persona del equipo.';
/**
 * R3: lo que se le dice al modelo cuando en la conversación hay un [NOMBRE] que el código no puede
 * restaurar («soy laura»: tras «soy» puede no ser un nombre, IA28). Va al final del mensaje de sistema, como la de.
 */
export const TEXTO_NOMBRE_SIN_VALOR =
  'NOMBRE: la marca [NOMBRE] en sus mensajes la pone el sistema en lugar de una palabra que podría ser un nombre, y no hay un nombre que el sistema pueda poner en tu respuesta: no escribas [NOMBRE], no la saludes por un nombre y no le pidas que lo repita; respóndele lo que dijo.';
import { enRafaga, enRafagaSinArrastre, hablaDeTemaSensible, pideCita, pideSupresion, preguntaInformacionNegocio, revocaConsentimiento } from '../motor/senales';
import { esApodo, esPrimerPaso, nombreEnTexto, nombreParaSaludar, nombreSuelto } from '../turnos/naturalidad';
import { llevaFecha, podarInstrucciones, temasDelTurno } from './contexto-modular';
import { BaseDatos } from '../nucleo/base-datos';
import { Configuracion } from '../nucleo/configuracion';
import { PUERTO_MODELO, type Herramienta, type MensajeModelo, type PuertoModelo } from './cliente';
import { TOPE_HISTORIAL, type Importado } from '../turnos/historial-chatwoot';
import { FLAG_MARCA_NEGOCIO_DEL_MODELO, hablaDeUnaAlerta } from '../turnos/horario';
import { Historial, prefijoImportado, type EntradaHistorial } from './historial';
import { avisoDeNotasEquipo, citaUnaNota, entradaDeNota, esEntradaDeNota, leerEntradaDeNota, separarNotasEquipo } from './notas-equipo';
import { motivoParaNoLlamar } from './puerta-entrada';
import { buscarEnManual } from '../conocimiento/manual';
import { serviciosEnTexto } from '../conocimiento/nombres-servicios';
import { base as baseNegocio, bloqueBase, buscarEnBase } from '../conocimiento/base-negocio';
import { anuncioParaElModelo, copiaDelAnuncio, seccionAnuncio, sinTitularDelAnuncio, textosParaFichas, type Anuncio } from '../turnos/anuncio';
import { restaurarNota, restaurar, seudonimizar, sinElDocumento, sinLaEdad, type OpcionesSeudonimizar } from './seudonimizar';
import { CuentaDiaria, diaDelNegocio, reservarTokens, FRACCION_TOPE_VALIDADOR, RESERVA_TOKENS_VALIDADOR, topeValidador, VARIABLE_TOPE_VALIDADOR } from './consumo';
import {
  dependeDeLaAnterior,
  frases as frasesDeTexto,
  iniciosDelTextoDelCodigo,
  notaSinParentesco,
  parentescoNoDicho,
  quitarFrasesConMarcador,
  quitarTraspaso,
  sinParentesco,
  tramosDeFrase,
  preciosDeciblesDe,
  textoTemaSensibleDelTraspaso,
  verificarSalida,
  type CitaReal,
  type EstadoCita,
  type GuardaCerebro,
} from './verificar-salida';
import {
  configuracionValidador,
  correccionDelValidador,
  ENVIADOS_MAX,
  PLAZO_VALIDADOR_MS,
  validarRespuesta,
  type EntradaValidador,
  type EstadoValidador,
  type ModoValidador,
  type Veredicto,
} from './validador';

export interface PeticionRedaccion {
  conversacionId: string;
  /** Mensaje de la persona, tal como llegó. Se seudonimiza aquí. */
  texto: string;
  contexto: ContextoAgente;
  /** Lo que habría dicho el motor de reglas: es la respuesta si el modelo falla. */
  respaldo: string;
  /**
   * Nombre del perfil en Chatwoot (WhatsApp). Se seudonimiza además del que
   * tiene el CRM: el de un cliente puede no coincidir con su perfil.
   */
  nombreChatwoot?: string | null;
  /**
   * Los entrantes recientes de la ráfaga, solo en memoria: la
   * puerta mira salud y revocación también en ellos. No salen
   * hacia el modelo.
   */
  previos?: readonly string[];
  /**
   * H2: lo que pasó en Chatwoot y el historial no tenía, en claro.
   * Solo entra en el historial si este turno pasa la puerta y los topes (va a
   * llamar al modelo), y cada mensaje pasa también la puerta: lo que no, se
   * descarta.
   */
  importar?: readonly Importado[];
  /**
   * A-HIST H4: lo que el cliente escribió en Chatwoot sin respuesta y no es de este turno (mientras la
   * atendía una persona o mientras el agente redactaba otra respuesta), en claro. Sale hacia el modelo antes del mensaje
   * del turno, con la misma puerta y seudonimización que lo importado (H3), y queda en el historial del turno.
   */
  pendientes?: readonly Importado[];
  /**
   * (cerebro): horas desde la última actividad de la conversación
   * (para «vuelve tras no responder»), o `null`.
   */
  inactivaHoras?: number | null;
  /**
   * (F-02, F-03 y F-04 de REV-AG): lo que se sabe para agendar en la conversación
   * (`CasosTurno.estadoAgenda`). Solo llega con el cerebro, donde la agenda la lleva el código: entonces nunca se
   * dice «ya tengo tus datos» con la agenda sin terminar ni sale la promesa «el equipo te confirma la cita» del
   * modelo. Ausente (`undefined`) y sin cerebro: como.
   */
  agenda?: EstadoAgenda | null;
  /**
   * C6 (EVAL-REV A-13): este turno es un paso de la agenda por código y esto es lo que falta después de él («¿A qué
   * hora te queda mejor?»); `null` o ausente si no es un paso de la agenda. Lo usa `sinPromesaDeAgenda`.
   */
  faltaParaAgendar?: string | null;
  /**
   * (`AGENTE_AGENDA_TRASPASO`): la agenda pide el día y la franja, después los datos del perfil, y pasa a
   * una asesora. Cambia las reglas 6, 10 y 12 de las instrucciones (solo para ese paso) y la verificación del paso.
   */
  agendaTraspaso?: boolean;
  /** este turno es un paso de la agenda y esto es lo que pide (el día y la franja, o los datos del perfil). */
  pasoAgenda?: PasoD196 | null;
  /** la conversación es en inglés (AGENTE_INGLES encendido): el modelo responde en inglés. */
  idioma?: 'es' | 'en';
  /** (fase 2): la agenda de la IA está encendida: la regla 6 cambia (los espacios los ofrece el sistema). */
  agendaIaActiva?: boolean;
  /** con la Agenda de la IA, si la IA deja la cita confirmada (`AGENTE_AGENDA_IA_CONFIRMA`) o una asesora la confirma. */
  agendaIaConfirma?: boolean;
  /**
   * este turno ofrece horarios de la Agenda de la IA. `texto` es el del código («Tengo estos tres
   * espacios…») e `inicios`, los ofrecidos: si lo redactado no los nombra todos (día y hora), sale el del código.
   */
  ofertaAgendaIa?: { texto: string; inicios: readonly string[]; ahora?: Date };
  /** IA28: lo que decidió el sistema en este turno y la referencia de contenido del motor (se seudonimiza aquí). */
  guia?: string | null;
  /** IA28: el motor ya decidió pasar a una persona en este turno: lo que diga de ese paso no se quita. */
  traspaso?: boolean;
  /**
   * IA28 (conv 439): es un turno de precio (`precio_bloqueado`, sin traspaso). La respuesta debe hablar del precio y decir
   * el valor de la asesoría y que se abona; si no, una corrección; si vuelve a fallar, el texto de precio del motor.
   */
  pidePrecio?: boolean;
  /**
   * R11 (AB09): la referencia del turno trae los cuidados que publica el negocio (`cuidados_publicados_material`): una frase
   * con una indicación de cuidado que está tal cual en lo publicado del turno (la guía) no es inventada
   * (`verificarSalida`, `indicacionesPublicadas`). Ausente: como antes.
   */
  indicacionesPublicadas?: boolean;
  /**
   * P4 (K03): el respaldo del motor es lo publicado que responde lo que preguntó (el abono de la asesoría). Si lo
   * que escribe el modelo se rechaza por lo POR CONFIRMAR, sale el respaldo y no la respuesta neutra («Ese detalle te lo
   * explica el profesional…»), que no responde algo que el negocio sí publica. Ausente: como antes.
   */
  respaldoPublicado?: boolean;
  /**
   * S3d: los precios que el catálogo del CRM marca como decibles para lo que pregunta (`precioDecible`, solo
   * si el negocio lo encendió en el panel y hay una regla vigente). Solo esos valores exactos pasan la verificación de la
   * salida; cualquier otro precio de servicio sigue bloqueado. Ausente: ninguno (como antes).
   */
  preciosDecibles?: readonly { servicio: string; texto: string }[];
  /**
   * ANUNCIO (conv 816): el anuncio de Meta por el que llegó la conversación (sin `ctwa_clid`). Al modelo le
   * llega filtrado en la sección ANUNCIO DE ORIGEN y sus servicios traen sus fichas de la base; NUNCA cuenta como
   * información publicada para la verificación de la salida. Ausente: como antes.
   */
  anuncio?: Anuncio | null;
  /**
   * : la Agenda de la IA ya dejó CONFIRMADA la cita de esta conversación (o la confirma en este
   * turno, `MOTIVO_AGENDA_IA_CONFIRMADA`). Lo sabe `casos-turno.ts` (pendiente de que lo rellene). Sin él, se deduce de lo
   * que llega: el texto del motor (`respaldo`) dice que la cita quedó agendada o confirmada.
   */
  citaConfirmada?: boolean;
  /**
   * R12 («¿ya quedó?», R11f VA2 y VA4): hay un cupo apartado para esta conversación aunque no llegue `agenda` (la
   * continuidad tras el traspaso de la agenda lo sabe por las marcas del turno del traspaso). Con `citaInicio`, la guarda
   * de la cita inventada deja decir ese cupo (su día y su hora) y rechaza cualquier otro, o darlo por agendado.
   */
  citaApartada?: boolean;
  /**
   * R3-K (de -r4/verificador-r4c.md): el instante ISO de la reserva REAL de la Agenda de la IA
   * (el cupo apartado o la cita confirmada), que `casos-turno.ts` conoce por las marcas del turno. La guarda de la cita
   * inventada compara con él el día y la hora que afirme la respuesta. Sin él, se deduce de `agenda.reservaIa` o del texto
   * del motor (`citaRealDe`).
   */
  citaInicio?: string;
  /**
   * (C4): lo que `casos-turno.ts` sabe del estado de la agenda mejor que lo que llega aquí (pendiente de que lo
   * rellene). Lo que traiga manda sobre lo deducido por `estadoParaValidar` campo a campo.
   */
  estadoValidador?: Partial<EstadoValidador>;
}

export interface Redaccion {
  texto: string;
  /** Pasa la conversación a personas: solo si el cliente lo pidió explícitamente. */
  escalar: boolean;
  /** etiqueta y nota para el equipo, sin pasar la conversación ni decírselo al cliente. */
  marcar: boolean;
  motivo: string | null;
  /** Resumen para la nota privada de las asesoras (con el nombre restaurado). */
  nota: string | null;
  redactadoPor: 'modelo' | 'reglas';
  flags: string[];
  /** Peticiones hechas al modelo en este turno (0: no se le llamó). */
  llamadas: number;
  /**
   * Lo que entra en el historial (seudonimizado). No se escribe aquí: lo
   * escribe el turno después de enviar la respuesta, con la clave del
   * mensaje, para que una respuesta que no llegó nunca entre en él.
   */
  historial: EntradaHistorial[] | null;
  /**
   * (notas de voz): lo que redactó el modelo ANTES de restaurar
   * sus marcadores, sin [NOMBRE] (se quita con su coma) y sin ninguna frase
   * con otro marcador, verificado como el texto. Es lo único de este turno
   * que puede ir a ElevenLabs TTS. Ausente si no redactó el modelo.
   */
  voz?: string | null;
  /**
   * (cerebro): material que sale después de la respuesta (PDF de
   * términos, enlace de la política de retracto). Vacío o ausente: nada.
   */
  material?: EnvioMaterial[];
}

/** Motivos que el modelo puede dar al anotar algo para el equipo (anotar_para_equipo). */
export const MOTIVOS_MODELO = ['agendar', 'especializado', 'precio', 'queja', 'duda_sin_respuesta', 'otro'] as const;
const ITERACIONES = 3;
/**
 * Plazo del ciclo entero del modelo en un turno: búsquedas, historial y hasta
 * tres llamadas. Un turno de WhatsApp no puede esperar más, y el corte (kill
 * switch) se vuelve a mirar después: lo que tarde aquí es lo que puede tardar
 * en notarse un corte activado mientras el modelo redactaba.
 */
export const PLAZO_MODELO_MS = 20_000;
// IA28 («retrasos que cortan la fluidez», informe del negocio): configurable con `LLM_PLAZO_MS` para
// medir 13 s. El tope por llamada del gateway (ops/compose/prod/litellm/config.yaml, `timeout: 15`) debe quedar por
// debajo: para 13 s, bajarlo a 12 (lo comprueba test/modelo.test.ts con el valor por defecto).

/**
 * Tokens que aparta un turno antes de llamar al modelo. `ESTIMACIÓN` sin
 * medir: unas 3 llamadas de ~3.000-6.000 tokens de entrada
 * (instrucciones, 5 fragmentos, historial, herramientas) y 400 de salida. Si
 * un turno gasta más, el exceso se suma al liquidar; la reserva solo impide
 * que varios turnos a la vez pasen juntos por el último hueco del tope.
 */
export const RESERVA_TOKENS_TURNO = 15_000;
/**
 * Despedida fija cuando el cliente pidió una persona (pasar_a_persona) y el texto del modelo no sirve. AGN 
 * la misma del motor, «¡Claro! Ya te comunico con una asesora 🌸».
 */
const TEXTO_PASO = TEXTO_PASO_A_PERSONA;
/**
 * el cliente manda los datos para agendar (su nombre, una
 * fecha…) tras pedírselos el agente. No salen hacia el modelo: los toma el motor y queda la marca `agendar` para el equipo.
 */
export const TEXTO_DATOS_RECIBIDOS = IA_POR_DEFECTO.mensajesFijos.datosRecibidos;
/** La última respuesta del agente pedía los datos para agendar. */
// (verificación): expresiones de petición, no «nombre» suelto (el «[NOMBRE]» con que el modelo
// saluda queda en el historial sin restaurar y daba falsos «ya tengo tus datos»).
// Auditoría: también «¿cómo te llamas?», «¿para quién sería?» y «tus datos» (con esas
// preguntas del modelo salían nombres en claro).
const PIDIO_DATOS = /a nombre de qui[eé]n|tu nombre|nombre completo|a qu[eé] nombre|c[oó]mo te llamas|para qui[eé]n (ser[ií]a|es)|tus datos|qu[eé] d[ií]a|franja|cu[aá]ndo te queda|qu[eé] horario prefieres/i;

/** ¿Pide este texto del agente los datos para agendar? Sin los marcadores de la seudonimización. */
export function pideDatosParaAgendar(texto: string): boolean {
  // (conversación 326): la confirmación («Ya tengo tus datos…») no es pedirlos; si contara, todo lo
  // que escribiera después el cliente («¿cuándo me confirman la cita?») se tomaba como sus datos, en bucle.
  // (formato para WhatsApp): lo enviado (y lo que se importa de Chatwoot) lleva saltos de línea; se compara sin ellos.
  // El vigente («Mensajes fijos» del CRM) y el de siempre, que puede seguir en el historial.
  const plano = texto.replace(/\s+/g, ' ');
  if (plano.includes(mensajeFijo('datosRecibidos')) || plano.includes(TEXTO_DATOS_RECIBIDOS)) return false;
  return PIDIO_DATOS.test(texto.replace(/[[{]{1,2}\s*[A-ZÁÉÍÓÚ_]+\s*[\]}]{1,2}/gi, ''));
}
/** Empieza como una pregunta aunque no lleve «?» («cuanto dura el efecto del plan premium»). */
const INTERROGATIVO = /^\W*(y |pero |hola,? |oye,? |una pregunta,? )?(que|cuanto|cuanta|cuantos|cuantas|cuando|donde|como|cual|cuales|por que)\b/;
/** Cómo se da un nombre al agendar (además de los marcadores de la seudonimización). */
const DA_NOMBRE = /\b(a nombre de|es para|la cita|nombre|me llamo|soy)\b|\bpara (?!(que|cuando|cual|cuanto|donde|como|el|la|los|las|mi|mis|un|una|eso|esto|ese|esa|ti|usted)\b)[a-z]{3,}/;

/**
 * Una pregunta clara sin datos tras pedir los datos para agendar
 * («¿cuánto dura la asesoría?»): esa sí puede ir al modelo. Cualquier
 * marcador de la seudonimización, una forma de dar un nombre o una palabra
 * con mayúscula fuera del inicio de la frase dicen que trae datos.
 */
export function preguntaSinDatos(original: string, seudonimizado: string): boolean {
  // A-HIST H5: también la pregunta sin «?» («en la misma cita me pueden ver también la mandíbula»).
  if (!original.includes('?') && !INTERROGATIVO.test(normalizar(original)) && !PREGUNTA_SIN_SIGNO.test(normalizar(original))) return false;
  if (/\[[A-Z]+\]/.test(seudonimizado)) return false;
  if (DA_NOMBRE.test(normalizar(original))) return false;
  return !/(?<![.!?¡¿]\s*|^\s*)(?<=\s)\p{Lu}\p{Ll}+/u.test(original);
}
/**
 * Nombre de relleno que pone el CRM a un lead sin nombre
 * (backend/src/modulos/interno/casos-agente-interno.ts). No es un nombre: si
 * se seudonimizara, el modelo saludaría «Hola, Contacto» y cambiaría por
 * [NOMBRE] cualquier «contacto» o «WhatsApp» del mensaje.
 */
const NOMBRES_DE_RELLENO = new Set(['contacto de whatsapp']);
/**
 * H2: mensajes de Chatwoot que se importan de una vez, como mucho (los más recientes). A-HIST H2: lo que
 * se lee de Chatwoot (TOPE_HISTORIAL, 50), no 8: con 8 el agente olvidaba el nombre, el servicio y lo que dijo la
 * asesora en cuanto la conversación pasaba de 4 idas y vueltas.
 */
export const IMPORTADOS_MAX = TOPE_HISTORIAL;
/** A-HIST H3: lo que entra en lugar de un mensaje que no pasa la puerta (sin su contenido). */
export const MARCA_OMITIDO = '[mensaje omitido por privacidad]';
/** El mensaje del cliente con sus datos para agendar (como en `agendaSinModelo`). */
export const MARCA_DATOS_AGENDA = '[La persona envió sus datos para agendar; no se muestran]';
/**
 * A-HIST H3: un mensaje de Chatwoot (o un pendiente, H4) tal como entra al modelo: seudonimizado si pasa
 * la puerta; lo que escribió el negocio (asesora, automático o el agente) con el dato ya enmascarado ([FECHA],
 * [DIRECCION], [DOCUMENTO]) y sin precio, también; lo demás, como MARCA_OMITIDO (sin su contenido: nunca el texto de
 * salud, precio ni datos). El modelo sabe que se dijo algo y no lo vuelve a pedir. Pura.
 */
/**
 * IA28 (del equipo: «quitar la ocultación»): el modelo ve TODOS los mensajes de la conversación,
 * seudonimizados (nombre, cédula, teléfono, correo, dirección → [NOMBRE], [DOCUMENTO]…, más la red de seguridad de
 * seudonimizar.ts). Solo entra como MARCA_OMITIDO, sin su contenido, lo que la configuración prohíbe
 * expresamente: la revocación o supresión de sus datos (opt-out). Salud,
 * precio (también con cifras: la verificación de la salida sigue bloqueando las que no son la asesoría), datos
 * personales, contenido sexual y riesgo entran con su texto seudonimizado. Antes (A-HIST H3, conv 435) también se omitían.
 */
export function motivoParaOmitirDelHistorial(original: string): 'revocacion' | null {
  if (revocaConsentimiento(original) || pideSupresion(original)) return 'revocacion';
  return null;
}

/** cómo ve el modelo la nota de campaña del CRM. */
export const MARCA_CAMPANA_PARA_MODELO = '[Campaña que el negocio le envió a esta persona]';
/** ¿es una entrada de contexto (campaña o nota del equipo) y no algo que el agente le dijo? Pura. */
export function esContextoDelHistorial(e: Pick<EntradaHistorial, 'rol' | 'texto'>): boolean {
  return e.rol === 'assistant' && (e.texto.startsWith(MARCA_CAMPANA_PARA_MODELO) || esEntradaDeNota(e));
}

/** Un mensaje de Chatwoot (o un pendiente, H4) tal como entra al modelo: seudonimizado, o la marca. Pura. */
export function textoImportado(
  m: Pick<Importado, 'autor' | 'texto'>,
  nombres: readonly string[],
  _respondeDatos = false,
  /** R3-I (H-G): el documento y la edad validados por la agenda (`datosConocidos`). */
  datos: Pick<OpcionesSeudonimizar, 'documento' | 'edad'> = {},
): { texto: string; omitido: boolean } {
  if (motivoParaOmitirDelHistorial(m.texto)) return { texto: MARCA_OMITIDO, omitido: true };
  return { texto: seudonimizar(m.texto, [...nombres], datos).texto, omitido: false };
}

/** R3-I: el documento y la edad que validó la agenda, como opciones de `seudonimizar` y `textoDelNegocio`. Pura. */
export function datosConocidos(agenda: Pick<EstadoAgenda, 'datosRecordadosIa' | 'extraccionIa'> | null | undefined): { documento: string[]; edad: number | null } {
  return { documento: documentosDeLaAgenda(agenda), edad: edadDeLaAgenda(agenda) };
}
const HOY = `(now() AT TIME ZONE '${ZONA_HORARIA}')::date`;
/** (cerebro): flag del turno que dice que un tema POR CONFIRMAR ya se anotó para el equipo en esta conversación. */
export const PREFIJO_POR_CONFIRMAR = 'pc:';
/** (F-10): flag del turno con la plantilla del cerebro que salió por código (`plantilla:PR-100`). */
export const PREFIJO_PLANTILLA = 'plantilla:';

const HERRAMIENTAS: Herramienta[] = [
  {
    type: 'function',
    function: {
      name: 'buscar_conocimiento',
      description: 'Busca en la base del negocio (fichas de servicios y datos del negocio). Úsala si lo que ya tienes en la BASE del NEGOCIO no responde la pregunta: con el servicio o el tema en pocas palabras («papada», «sesiones plan total», «parqueadero»).',
      parameters: {
        type: 'object',
        properties: { consulta: { type: 'string', description: 'Qué buscar, en pocas palabras (servicio y tema).' } },
        required: ['consulta'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'anotar_para_equipo',
      description:
        'Deja una nota privada para el equipo del negocio, sin pasar la conversación: tú sigues respondiendo y la persona no se entera. ' +
        'Úsala una vez por tema en la conversación (no la repitas en cada mensaje por lo mismo): cuando quiera agendar (con lo que te haya dicho: servicio, día, hora), cuando hable de su salud, cuando se queje o cuando no encuentres la respuesta en la BASE del NEGOCIO (o CONOCIMIENTO). Escribe tu respuesta para la persona en el mismo mensaje en que la usas.',
      parameters: {
        type: 'object',
        properties: {
          motivo: { type: 'string', enum: [...MOTIVOS_MODELO] },
          resumen: { type: 'string', description: 'Una o dos frases para el equipo: qué necesita la persona y lo que ya dijo.' },
        },
        required: ['motivo', 'resumen'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'pasar_a_persona',
      description: 'Pasa la conversación a una persona del equipo. Úsala SOLO si la persona pide explícitamente hablar con una persona, una asesora o el profesional.',
      parameters: {
        type: 'object',
        properties: {
          resumen: { type: 'string', description: 'Una o dos frases para la asesora: qué necesita la persona.' },
        },
        required: ['resumen'],
      },
    },
  },
];

const TONOS: Record<string, string> = {
  formal: 'formal y respetuoso, tratando de usted',
  calido: 'cálido y cercano, tuteando con respeto',
  personalizado: 'cálido y cercano, llamando a la persona por su nombre ([NOMBRE]) cuando sea natural',
};

/**
 * El modelo redacta un turno de información general.
 *
 * Un solo ciclo con dos herramientas.
 * El motor de reglas ya decidió que este turno no es de guardas, síntomas,
 * precio, consentimiento ni identificación; aquí solo se redacta con el
 * conocimiento publicado, y lo redactado pasa por `verificarSalida` antes de
 * salir. Si algo falla —puerta de entrada, tope, plazo, error, salida
 * rechazada—, responde el motor.
 */
@Injectable()
export class AgenteLlm {
  private readonly log = new Logger('AgenteLlm');
  /** Plazo del ciclo del modelo. Solo las pruebas lo cambian. */
  plazoMs = PLAZO_MODELO_MS;
  /**
   * : `AGENTE_VALIDADOR` (apagado | sombra | encendido; por defecto apagado). Se lee del entorno
   * con `configuracionValidador` (lanza al arrancar con un valor raro). Solo las pruebas lo cambian después.
   */
  modoValidador: ModoValidador;
  /** : plazo propio de la llamada al validador. Solo las pruebas lo cambian. */
  plazoValidadorMs = PLAZO_VALIDADOR_MS;
  /**
   * R3-I: la cuenta del día de los tokens del validador, con su tope propio (`LLM_TOKENS_DIA_VALIDADOR`,
   * por defecto el 25 % de `LLM_TOKENS_DIA`; `consumo.ts`). No cuentan para `LLM_TOKENS_DIA`. Solo las pruebas la cambian.
   */
  cuentaValidador: CuentaDiaria;

  constructor(
    private readonly db: BaseDatos,
    private readonly configuracion: Configuracion,
    private readonly conocimiento: Conocimiento,
    private readonly historial: Historial,
    @Inject(PUERTO_MODELO) private readonly modelo: PuertoModelo,
    /** el cerebro del negocio. Sin él (o sin cargar), el agente redacta como antes. */
    @Optional() private readonly cerebro?: CerebroAgente,
  ) {
    // IA28: `LLM_PLAZO_MS` (si viene en la configuración).
    const plazo = this.configuracion.llm?.plazoMs;
    if (typeof plazo === 'number' && plazo > 0) this.plazoMs = plazo;
    // : el interruptor no vive en configuracion.ts (es de otro implementador en paralelo): se lee aquí.
    this.modoValidador = configuracionValidador(process.env).modo;
    const tope = topeValidador(process.env, this.configuracion.llm?.tokensDia ?? 0);
    if (!tope.valido) this.log.warn(`${VARIABLE_TOPE_VALIDADOR} no es un entero positivo: se usa el ${FRACCION_TOPE_VALIDADOR * 100} % de LLM_TOKENS_DIA.`);
    this.cuentaValidador = new CuentaDiaria(tope.tope);
  }

  /** ¿hay cerebro encendido y cargado? Sin él, el motor se comporta como antes del cerebro. */
  cerebroCargado(): boolean {
    return (this.cerebro?.disponible() ?? null) !== null;
  }

  /** (C-05): el título de una pieza del cerebro (`PR-011`), para el resumen del traspaso. `null` sin cerebro. */
  tituloDePieza(clave: string): string | null {
    const cerebro = this.cerebro?.disponible() ?? null;
    return cerebro?.preguntas.get(clave)?.titulo ?? cerebro?.reglas.get(clave)?.titulo ?? null;
  }

  /**
   * Anota en el historial un turno cuya respuesta ya se envió (clave: el
   * mensaje de Chatwoot). H2: `respuestaId` (el id de la respuesta en
   * Chatwoot) marca hasta dónde llega lo conocido.
   */
  async recordar(conversacionId: string, mensajeId: string, entradas: EntradaHistorial[], respuestaId: number | null = null): Promise<void> {
    // R3-I (H-J y H-G de -r4/verificador-r4b.md): lo enviado ya no pasa por `seudonimizar` (F-04) y
    // quien lo arma no siempre conoce el nombre recordado ni los datos validados de la agenda: se tapan aquí, antes
    // de guardarlo («¡Hola, Marcela!» → «¡Hola, [NOMBRE]!»). Si no se pueden leer, se guarda como llega (al leerlo para el
    // modelo se vuelve a tapar en `ciclo`).
    const [recordado, datos] = await Promise.all([
      Promise.resolve().then(() => this.historial.nombreRecordado(conversacionId)).catch(() => null),
      Promise.resolve().then(() => this.historial.datosAgendaRecordados(conversacionId)).catch(() => null),
    ]);
    const nombres = [recordado, datos?.nombres, datos?.apellidos].filter((n): n is string => !!n);
    const opciones = { edad: datos?.edad ?? null, documento: datos?.numeroDocumento ?? null };
    const tapadas = nombres.length || opciones.edad || opciones.documento ? entradas.map((e) => ({ ...e, texto: textoDelNegocio(e.texto, nombres, opciones) })) : entradas;
    return this.historial.anotar(conversacionId, mensajeId, tapadas, Date.now(), respuestaId);
  }

  /**
   * IA28: lo último que dijo el agente según el historial (seudonimizado; `[NOMBRE]` vuelve con el nombre
   * que se conoce y una frase con otro marcador se quita). Para reenviar en texto una respuesta que salió en audio a quien
   * no puede escucharlo. `null` si no hay. Nunca lanza.
   */
  async ultimaRespuestaDelHistorial(conversacionId: string, nombre: string | null): Promise<string | null> {
    try {
      const entradas = await this.historial.leer(conversacionId);
      const ultima = [...entradas].reverse().find((e) => e.rol === 'assistant' && !esContextoDelHistorial(e))?.texto ?? null;
      if (!ultima || /^\[/.test(ultima.trim())) return null;
      const conNombre = nombre ? ultima.split('[NOMBRE]').join(nombre) : ultima;
      return quitarFrasesConMarcador(conNombre).trim() || null;
    } catch {
      return null;
    }
  }

  /**
   * Q1 (auditoría): lo que el agente ya envió en esta conversación (sus mensajes del historial, seudonimizados), para
   * no volver a pasarle al modelo como referencia lo que ya dijo. Nunca lanza: sin historial, nada.
   */
  async textosEnviados(conversacionId: string): Promise<string[]> {
    try {
      // una nota del equipo (o una campaña) no es algo que el agente envió.
      return (await this.historial.leer(conversacionId)).filter((e) => e.rol === 'assistant' && !esContextoDelHistorial(e)).map((e) => e.texto);
    } catch {
      return [];
    }
  }

  /**
   * S3a (cerebro con herramientas): el historial de la conversación tal como lo ve el modelo (seudonimizado), con lo que hoy
   * se sabe de ella también tapado (el nombre recordado de y los datos validados de la agenda, como en `ciclo`).
   * Nunca lanza: sin historial, vacío.
   */
  async historialParaElCerebro(conversacionId: string, nombresConocidos: readonly (string | null | undefined)[] = []): Promise<EntradaHistorial[]> {
    try {
      const [entradas, recordado, datos] = await Promise.all([
        this.historial.leer(conversacionId),
        this.historial.nombreRecordado(conversacionId).catch(() => null),
        this.historial.datosAgendaRecordados(conversacionId).catch(() => null),
      ]);
      const nombres = [recordado, datos?.nombres, datos?.apellidos, ...nombresConocidos].filter((n): n is string => !!n && !NOMBRES_DE_RELLENO.has(normalizar(n.trim())));
      const opciones = { edad: datos?.edad ?? null, documento: datos?.numeroDocumento ?? null };
      return entradas.map((e) => ({ ...e, texto: textoDelNegocio(e.texto, nombres, opciones) }));
    } catch {
      return [];
    }
  }

  /**
   * con el cerebro con herramientas, al volver de una persona, lo que hablaron la asesora y el cliente en Chatwoot
   * entra al historial del modelo con la misma puerta y la misma seudonimización que en `redactar` (H2). Nunca lanza.
   */
  async importarDeChatwoot(conversacionId: string, importados: readonly Importado[], nombresConocidos: readonly (string | null | undefined)[] = []): Promise<void> {
    if (!importados.length) return;
    try {
      const [recordado, datos] = await Promise.all([this.historial.nombreRecordado(conversacionId).catch(() => null), this.historial.datosAgendaRecordados(conversacionId).catch(() => null)]);
      const nombres = [recordado, datos?.nombres, datos?.apellidos, ...nombresConocidos].filter((n): n is string => !!n && !NOMBRES_DE_RELLENO.has(normalizar(n.trim())));
      await this.importar(conversacionId, importados, nombres, { edad: datos?.edad ?? null, documento: datos?.numeroDocumento ?? null });
    } catch (error) {
      this.log.warn(`No se pudo importar lo hablado con la asesora en ${conversacionId}: ${String(error).slice(0, 160)}`);
    }
  }

  /** H2: el id de Chatwoot más alto que ya tiene el historial (o `null`). Nunca lanza. */
  ultimoConocido(conversacionId: string): Promise<number | null> {
    return this.historial.ultimoConocido(conversacionId);
  }

  /**
   * H2: lo que pasó en Chatwoot y el historial no tenía (lo que
   * escribió una asesora, lo que el cliente le contestó), SEUDONIMIZADO como
   * todo lo que sale hacia el modelo, en un solo campo del historial con su
   * último id. Cada mensaje (del cliente o de la asesora) pasa la MISMA
   * puerta que el mensaje del turno (`motivoParaNoLlamar`: riesgo vital,
   * salud, menor de edad, revocación, datos personales, precio): lo que no la
   * pasa se descarta y no sale hacia el modelo ni entra en Redis. De lo que
   * queda, los últimos IMPORTADOS_MAX: el modelo lee pocos turnos. Solo lo
   * llama `redactar`, después de la puerta del turno. Nunca lanza.
   */
  private async importar(conversacionId: string, importados: readonly Importado[], nombres: readonly string[], datos: Pick<OpcionesSeudonimizar, 'documento' | 'edad'> = {}): Promise<void> {
    let descartados = 0;
    const pasan: { m: Importado; texto: string }[] = [];
    //: lo que el cliente contesta justo después de que se le pidieran
    // los datos para agendar tampoco se importa (puede traer su nombre en minúsculas).
    let pidio = await this.pidioDatos(conversacionId);
    for (const m of importados) {
      const seud = seudonimizar(m.texto, [...nombres], datos);
      const respondeDatos = m.autor === 'cliente' && pidio && !preguntaSinDatos(m.texto, seud.texto);
      // la nota de campaña no es algo que el agente le preguntó;: la nota del equipo tampoco.
      if (m.autor !== 'cliente' && m.autor !== 'campana' && m.autor !== 'equipo') pidio = pideDatosParaAgendar(m.texto);
      // A-HIST H3: lo que no pasa la puerta ya no se descarta entero (se perdían la cita, el día y lo que
      // dijo la asesora): entra como una marca sin su contenido, y lo del negocio con el dato ya enmascarado, tal cual.
      const entra = textoImportado(m, nombres, respondeDatos, datos);
      if (entra.omitido) descartados += 1;
      // una nota del equipo que no pasa la puerta (revocación) no entra ni como marca: sin su texto no dice nada.
      if (entra.omitido && m.autor === 'equipo') continue;
      pasan.push({ m, texto: entra.texto });
    }
    if (descartados) this.log.warn(`Historial de Chatwoot de la conversación ${conversacionId}: ${descartados} mensaje(s) no pasan la puerta y entran como una marca, sin su contenido.`);
    const ultimos = pasan.slice(-IMPORTADOS_MAX);
    const ultimo = ultimos.at(-1)?.m;
    if (!ultimo) return;
    const entradas: EntradaHistorial[] = ultimos.map(({ m, texto }) => {
      if (m.autor === 'cliente') return { rol: 'user', texto };
      // la nota interna del equipo, con su fecha; los cerebros la apartan del historial (`separarNotasEquipo`).
      if (m.autor === 'equipo') return { rol: 'assistant', texto: entradaDeNota(texto, m.creadoEnMs) };
      // la nota de campaña del CRM es lo que el negocio le mandó por fuera de Chatwoot: contexto, nunca fuente de
      // condiciones (`H-REGLA-PROMOCIONES`; `promociones-verificar.ts` no la cuenta como publicada).
      const marca =
        m.autor === 'asesora'
          ? '[Escrito por una asesora del equipo] '
          : m.autor === 'automatico'
            ? '[Mensaje automático del negocio] '
            : m.autor === 'campana'
              ? `${MARCA_CAMPANA_PARA_MODELO} `
              : '';
      return { rol: 'assistant', texto: `${marca}${texto}` };
    });
    try {
      await this.historial.importar(conversacionId, `${prefijoImportado}${ultimo.id}`, entradas, ultimo.creadoEnMs, ultimo.id);
    } catch (error) {
      this.log.warn(`No se pudo importar el historial de Chatwoot: ${String(error).slice(0, 160)}`);
    }
  }

  async redactar(peticion: PeticionRedaccion): Promise<Redaccion> {
    const respaldo = (flag: string, llamadas = 0): Redaccion => ({
      texto: peticion.respaldo, escalar: false, marcar: false, motivo: null, nota: null, redactadoPor: 'reglas', flags: [flag], llamadas, historial: null,
    });

    const { contexto } = peticion;
    // el nombre que dijo en un turno anterior (memoria volátil de 24 h); también se oculta si lo vuelve a escribir.
    const recordado = await this.historial.nombreRecordado(peticion.conversacionId);
    // R4 (H12): y, al final (el primero es el que se restaura), el nombre y los apellidos validados por la agenda.
    const nombres = [recordado, contexto.persona.nombre, peticion.nombreChatwoot, ...nombresDeLaAgenda(peticion.agenda)].filter(
      (n): n is string => !!n && !NOMBRES_DE_RELLENO.has(normalizar(n.trim())),
    );
    // AGN si la última salida fue el primer paso («¿Me cuentas tu nombre y qué te gustaría
    // mejorar?»), lo que contesta es su nombre y lo que le interesa, no los datos de una agenda: no empieza la agenda
    // (salvo que traiga un día, una hora o pida la cita) y su nombre suelto («Laura, quiero info del plan premium») se
    // seudonimiza como uno conocido, para que nunca salga en claro hacia el modelo.
    const salidaAnterior = await this.ultimaSalida(peticion.conversacionId, peticion.importar);
    const dadosAgenda = datosDeAgenda(peticion.texto);
    const trasPrimerPaso = salidaAnterior !== null && esPrimerPaso(salidaAnterior) && !dadosAgenda.dia && !dadosAgenda.hora && !pideCita(normalizar(peticion.texto));
    const suelto = trasPrimerPaso ? nombreSuelto(peticion.texto) : null;
    // R3 (F-21): la fecha de la agenda que repite («el martes 17 de noviembre») no es un dato suyo: va en claro.
    // R3-I (H-G): y el documento y la edad que validó la agenda (el pasaporte alfanumérico, «34 años»).
    const seud = seudonimizar(peticion.texto, suelto ? [suelto, ...nombres] : nombres, { fechasDeAgenda: true, ...datosConocidos(peticion.agenda) });
    // sin nombre en el mensaje, el del perfil de WhatsApp si es claramente un nombre (nombreDePerfilFiable):
    // el modelo saluda con [NOMBRE] y el nombre real lo pone el código al final (nunca sale hacia el modelo).
    // (auditoría): `seudonimizar` ya dejaba en [NOMBRE] la primera palabra cruda del perfil o del CRM («La» de
    // «La Mona»), así que esto nunca corría. Ahora manda `nombreParaSaludar`; sin un nombre fiable, [NOMBRE] se quita del
    // mapa (el modelo no oye «La persona se llama [NOMBRE]» y `restaurar` quita el marcador con su coma).
    // El suelto se sigue ocultando, pero solo saluda si la salida anterior le PIDIÓ el nombre (tras «¿qué te gustaría mejorar?» contesta lo que quiere).
    const pidioNombre = /\btu nombre\b/.test(normalizar(salidaAnterior ?? ''));
    // el que dice en este mensaje manda y se recuerda; si no dice ninguno, el recordado va antes que
    // el del perfil de WhatsApp («Cliente de prueba», un apodo). Antes solo valía en el turno en que lo decía.
    const dichoAhora = Boolean((pidioNombre ? suelto : null) ?? nombreEnTexto(peticion.texto));
    const nombreSaludo = dichoAhora || !recordado
      ? nombreParaSaludar({ texto: peticion.texto, suelto: pidioNombre ? suelto : null, perfil: peticion.nombreChatwoot, crm: contexto.persona.nombre, actual: pidioNombre ? (seud.mapa['[NOMBRE]'] ?? null) : null })
      : recordado;
    if (dichoAhora && nombreSaludo) await this.historial.recordarNombre(peticion.conversacionId, nombreSaludo);
    // (sandbox, «hola me llamo gorda» ×4 y luego «me llamo maria» → «no logro ver tu nombre»): un apodo tras «me llamo»
    // se ocultaba como si fuera un nombre, sin valor; el modelo veía «me llamo [NOMBRE]» y decía que no le llegó. Un apodo no
    // es un dato personal: vuelve al texto y el modelo, que lo lee, le pide su nombre.
    const apodo = !dichoAhora ? /(?:me (?:ll|y|i|j)amo|mellamo|mi nombre es)\s+(\p{L}+)/iu.exec(peticion.texto)?.[1] : undefined;
    if (apodo && esApodo(apodo) && seud.texto.includes('[NOMBRE]')) seud.texto = seud.texto.replace('[NOMBRE]', apodo);
    if (nombreSaludo) seud.mapa['[NOMBRE]'] = nombreSaludo;
    else delete seud.mapa['[NOMBRE]'];
    // Lo que sigue pareciendo datos personales o una pregunta de precio no
    // sale hacia el modelo: lo responde el motor.
    // IA28: en modo modelo, la pregunta de precio la redacta el modelo (la verificación de la salida bloquea las cifras).
    const noLlamarCrudo = motivoParaNoLlamar(peticion.texto, seud.texto, peticion.previos ?? []);
    // IA28: solo no llaman al modelo las guardas del contrato (riesgo vital, revocación, y la salud como
    // hoy); un mensaje con datos personales o con precio va al modelo seudonimizado. La agenda por código sigue igual.
    // IA28: la salud también va al modelo, seudonimizada; el código sigue
    // pasando a una persona y la verificación de la salida bloquea el consejo de salud. Sin modelo: riesgo vital,
    // revocación.
    const noLlamar = noLlamarCrudo === 'precio' || noLlamarCrudo === 'datos_personales' || noLlamarCrudo === 'sensible' ? null : noLlamarCrudo;
    // IA28 (conv 452): ya no hay agenda por código antes del modelo. Con los datos van seudonimizados
    // y el motor sigue decidiendo el paso de la agenda (la guía del turno); el modelo redacta. Antes, lo que el cliente
    // escribía tras «¿qué día y hora?» lo tomaba el código y se comía sus preguntas («¿Pero el precio?»).
    if (noLlamar) return respaldo(`llm_omitido_${noLlamar}`);

    // alcanzado el tope de turnos con el modelo, sigue respondiendo el motor (ya no pasa a personas).
    if (await this.turnosConModelo(peticion.conversacionId) >= this.configuracion.llm.turnosConversacion) {
      return {
        texto: peticion.respaldo, escalar: false, marcar: true, motivo: 'conversacion_larga',
        nota: 'Conversación larga con el agente: desde aquí responde el motor de reglas.', redactadoPor: 'reglas',
        flags: ['llm_tope_conversacion'], llamadas: 0, historial: null,
      };
    }
    const reserva = Math.min(RESERVA_TOKENS_TURNO, this.configuracion.llm.tokensDia);
    const dia = await this.reservar(reserva);
    if (!dia) {
      this.avisarTopeDiario();
      return respaldo('llm_tope_diario');
    }
    // H2: solo ahora, con el turno ya dentro de la puerta y de los topes, entra lo de Chatwoot.
    if (peticion.importar?.length) await this.importar(peticion.conversacionId, peticion.importar, nombres, datosConocidos(peticion.agenda));

    let llamadas = 0;
    let entrada = 0;
    let salida = 0;
    // : el modo se fija al empezar el turno (las pruebas lo cambian entre turnos).
    const modo = this.modoValidador;
    const plazoTurno = AbortSignal.timeout(this.plazoMs);
    const contar = {
      // La petición cuenta en cuanto sale, aunque luego falle o venza el
      // plazo: llamó al modelo, y eso lo miran el tope por
      // conversación, el consumo y el corte antes de enviar. : también las del validador.
      salio: () => {
        llamadas += 1;
      },
      respondio: (r: { tokensEntrada: number; tokensSalida: number }) => {
        entrada += r.tokensEntrada;
        salida += r.tokensSalida;
      },
    };
    // : lo que el ciclo deja para el validador (lo que escribió el cliente, lo enviado, el estado) y para regenerar.
    const apoyo: ApoyoValidacion = {};
    // R11c (F2; R11b, D03 y D06): la marca especializada del modelo va en los flags de lo que sale, sea cual sea el camino.
    const marcasModelo: { negocio?: boolean } = {};
    const conMarcas = (r: Redaccion): Redaccion => (marcasModelo.negocio && !r.flags.includes(FLAG_MARCA_NEGOCIO_DEL_MODELO) ? { ...r, flags: [...r.flags, FLAG_MARCA_NEGOCIO_DEL_MODELO] } : r);
    try {
      const redaccion = await this.ciclo(peticion, seud, plazoTurno, contar, dichoAhora, { modo, apoyo }, recordado, marcasModelo).catch((error: unknown): Redaccion => {
        this.log.warn(`El modelo falló en la conversación ${peticion.conversacionId}: ${String(error)}`);
        return respaldo('llm_error', llamadas);
      }).then((r) => ({ ...r, llamadas }));
      if (modo === 'encendido') {
        // (C5): sin los recortes de texto (sinPromesaDeContacto, conElPasoDeLaAgenda y sinPromesaDeAgenda,
        // conCierreDeLosHorarios, conDatosDelNegocio, quitarTraspaso y el recorte a 900): su criterio lo juzga el validador
        // y, si rechaza, el modelo vuelve a escribir. Quedan la oferta de la Agenda de la IA (veto: si no nombra los horarios,
        // sale la del código) y el día real. R4 (H4): sin un veredicto válido, con los recortes (como apagado).
        const final = await this.validarYRegenerar(peticion, redaccion, apoyo, plazoTurno, contar);
        return conMarcas({ ...final, llamadas });
      }
      // (F-04 y F-09): lo que sale, repasado por código antes de enviarlo.
      // AUD-IA: la promesa de contacto sin traspaso se quita también fuera de la agenda (antes solo se miraba
      // cuando el propio modelo marcó «agendar» o había paso de agenda).
      // y la oferta de la Agenda de la IA tiene que nombrar todos los horarios (si no, la del código).
      // con horarios ya ofrecidos, el cierre no vuelve a ofrecer agendar: «¿Cuál de los horarios prefieres?».
      const repasada = conMarcas(conLasReglasDeSalida(peticion, redaccion));
      if (modo !== 'sombra') return repasada;
      // (C4, sombra): se valida lo que de verdad sale y solo queda la marca (y el log); la respuesta no cambia.
      const marcas = await this.validarEnSombra(peticion, repasada, apoyo, plazoTurno, contar);
      return { ...repasada, flags: [...repasada.flags, ...marcas], llamadas };
    } finally {
      await this.liquidar(dia, reserva, llamadas, entrada, salida);
    }
  }

  /**
   * (C4): el veredicto del validador sobre lo que va a salir, con su plazo propio (PLAZO_VALIDADOR_MS, dentro del
   * plazo del turno). `null` si no hay con qué validar (el texto no es del modelo) o el validador no respondió.
   */
  private async veredicto(
    peticion: PeticionRedaccion,
    r: Pick<Redaccion, 'texto' | 'escalar'>,
    apoyo: ApoyoValidacion,
    plazoTurno: AbortSignal,
    contar: { salio: () => void; respondio: (r: { tokensEntrada: number; tokensSalida: number }) => void },
  ): Promise<Veredicto | null> {
    if (!apoyo.entrada) return null;
    // R3-I (H-P): con su tope propio alcanzado, el validador no corre (como si no hubiera respondido).
    if (!this.cuentaValidador.reservar(RESERVA_TOKENS_VALIDADOR)) {
      this.avisarTopeValidador();
      return null;
    }
    const plazo = AbortSignal.any([plazoTurno, AbortSignal.timeout(this.plazoValidadorMs)]);
    const estado = { ...apoyo.entrada.estado, pasaAPersona: apoyo.entrada.estado.pasaAPersona || r.escalar };
    // El puerto que cuenta la llamada como las del ciclo. R3-I (H-P): sus tokens van a la cuenta del validador, no a la del
    // día de los turnos (`LLM_TOKENS_DIA`).
    let gastados = 0;
    const contado: PuertoModelo = {
      completar: async (mensajes, herramientas, senal, opciones) => {
        contar.salio();
        const respuesta = await this.modelo.completar(mensajes, herramientas, senal, opciones);
        gastados += respuesta.tokensEntrada + respuesta.tokensSalida;
        return respuesta;
      },
    };
    const v = await validarRespuesta({ ...apoyo.entrada, estado, candidata: textoDelNegocio(r.texto, apoyo.nombres ?? [], { edad: apoyo.edad ?? null, documento: apoyo.documentos ?? [] }) }, contado, plazo).finally(() =>
      this.cuentaValidador.liquidar(RESERVA_TOKENS_VALIDADOR, gastados),
    );
    // R4 (H4): solo un `ok` booleano es un veredicto (`leerVeredicto` ya lo exige; esto es la red si cambiara).
    if (v !== null && typeof v.ok !== 'boolean') return null;
    // R3-I (H-H): un rechazo sin ningún motivo conocido tampoco es un veredicto (`leerVeredicto` ya da `null`; la red).
    if (v !== null && !v.ok && !v.motivos.length) return null;
    if (v === null) this.log.warn(`El validador no respondió en la conversación ${peticion.conversacionId}: sale con los recortes de apagado.`);
    return v;
  }

  /** (C4, sombra): las marcas del veredicto, sin cambiar nada. */
  private async validarEnSombra(
    peticion: PeticionRedaccion,
    r: Redaccion,
    apoyo: ApoyoValidacion,
    plazoTurno: AbortSignal,
    contar: { salio: () => void; respondio: (r: { tokensEntrada: number; tokensSalida: number }) => void },
  ): Promise<string[]> {
    if (r.redactadoPor !== 'modelo' || !apoyo.entrada) return [];
    const v = await this.veredicto(peticion, r, apoyo, plazoTurno, contar);
    if (v === null) return [FLAG_VALIDADOR_SIN_RESPUESTA];
    if (v.ok) return [FLAG_VALIDADOR_OK];
    // Solo los códigos en el log (la explicación puede citar lo que escribió el cliente).
    this.log.warn(`Validador (sombra) rechazaría la respuesta de la conversación ${peticion.conversacionId}: ${v.motivos.join(', ')}`);
    return [`${PREFIJO_VALIDADOR_SOMBRA}${v.motivos.join('+')}`];
  }

  /**
   * (C5, encendido): la oferta de la Agenda de la IA y el día real (vetos y hechos, no recortes), y el validador. Si
   * rechaza: UNA regeneración con los motivos como mensaje de SISTEMA, que pasa otra vez las guardas deterministas y el
   * validador; si vuelve a fallar, una plantilla coherente con el estado (`plantillaCoherente`). Si el validador no
   * responde, R4 (H4): sale con los recortes de apagado (antes, cruda: modo abierto), con su marca.
   */
  private async validarYRegenerar(
    peticion: PeticionRedaccion,
    redaccion: Redaccion,
    apoyo: ApoyoValidacion,
    plazoTurno: AbortSignal,
    contar: { salio: () => void; respondio: (r: { tokensEntrada: number; tokensSalida: number }) => void },
  ): Promise<Redaccion> {
    const repaso = (r: Redaccion) => conElDiaDeHoy(conOfertaDeAgendaIa(peticion, r));
    // R4: sin un veredicto válido del validador (error, plazo vencido, basura, «ok» que no es booleano)
    // nadie juzgó la candidata: sale como con el validador APAGADO (quitarTraspaso, el recorte a 900 y los recortes de
    // `conLasReglasDeSalida`), no cruda («Una asesora te llama mañana…» salía con la promesa; 2.130 caracteres, enteros).
    const comoHoy = (r: Redaccion, crudo: string | undefined): Redaccion =>
      conLasReglasDeSalida(peticion, crudo !== undefined && apoyo.comoApagado ? { ...apoyo.comoApagado(crudo), llamadas: r.llamadas } : r);
    const base = repaso(redaccion);
    // Lo que no escribió el modelo (el respaldo, un veto) no se valida: también como apagado.
    if (base.redactadoPor !== 'modelo' || !apoyo.entrada) return conLasReglasDeSalida(peticion, redaccion);
    const v1 = await this.veredicto(peticion, base, apoyo, plazoTurno, contar);
    if (v1 === null) {
      const hoy = comoHoy(redaccion, apoyo.crudo);
      return { ...hoy, flags: [...hoy.flags, FLAG_VALIDADOR_SIN_RESPUESTA] };
    }
    if (v1.ok) return { ...base, flags: [...base.flags, FLAG_VALIDADOR_OK] };
    const rechazo = `${PREFIJO_VALIDADOR_RECHAZO}${v1.motivos.join('+')}`;
    this.log.warn(`Validador: respuesta rechazada en la conversación ${peticion.conversacionId} (${v1.motivos.join(', ')}); se regenera una vez.`);
    const nueva = apoyo.regenerar && !plazoTurno.aborted ? await apoyo.regenerar(correccionDelValidador(v1)).catch(() => null) : null;
    if (nueva) {
      const r2 = repaso({ ...nueva, llamadas: redaccion.llamadas });
      // Lo que salió por código en el repaso (la oferta del código) ya es un texto aprobado.
      if (r2.redactadoPor !== 'modelo') return { ...r2, flags: [...r2.flags, rechazo] };
      const v2 = await this.veredicto(peticion, r2, apoyo, plazoTurno, contar);
      if (v2 === null) {
        // R4 (H4): lo regenerado sin veredicto, también como apagado.
        const hoy = comoHoy({ ...nueva, llamadas: redaccion.llamadas }, apoyo.crudoRegenerado);
        return { ...hoy, flags: [...hoy.flags, rechazo, FLAG_VALIDADOR_REGENERADA, FLAG_VALIDADOR_SIN_RESPUESTA] };
      }
      if (v2.ok) return { ...r2, flags: [...r2.flags, rechazo, FLAG_VALIDADOR_REGENERADA] };
      this.log.warn(`Validador: la regeneración también se rechazó en la conversación ${peticion.conversacionId} (${v2.motivos.join(', ')}); sale la plantilla.`);
      const plantilla = plantillaCoherente(peticion, r2, apoyo.entrada.estado);
      return { ...plantilla, flags: [...plantilla.flags, rechazo, `${PREFIJO_VALIDADOR_RECHAZO}${v2.motivos.join('+')}`] };
    }
    const plantilla = plantillaCoherente(peticion, base, apoyo.entrada.estado);
    return { ...plantilla, flags: [...plantilla.flags, rechazo] };
  }

  private async ciclo(
    peticion: PeticionRedaccion,
    seud: ReturnType<typeof seudonimizar>,
    plazo: AbortSignal,
    contar: { salio: () => void; respondio: (r: { tokensEntrada: number; tokensSalida: number }) => void },
    /** el cliente dijo su nombre en este mensaje. */
    dichoAhora = false,
    /** : el modo del validador y dónde dejar lo que necesita (la entrada y cómo regenerar). */
    validacion: { modo: ModoValidador; apoyo: ApoyoValidacion } = { modo: 'apagado', apoyo: {} },
    /** R3-I (H-J): el nombre recordado, que también se tapa en el historial, los pendientes y lo que ve el validador. */
    recordado: string | null = null,
    /** R11c (F2): lo que el modelo marcó en este turno (la marca especializada escala; la anota `redactar` en los flags). */
    marcas: { negocio?: boolean } = {},
  ): Promise<Omit<Redaccion, 'llamadas'>> {
    const { contexto } = peticion;
    // (C5): con el validador encendido no se quitan frases de traspaso ni se recorta a 900 caracteres: lo juzga él.
    const encendido = validacion.modo === 'encendido';
    const respaldo = (flag: string): Omit<Redaccion, 'llamadas'> => ({
      texto: peticion.respaldo, escalar: false, marcar, motivo, nota, redactadoPor: 'reglas', flags: [flag], historial: null,
    });
    let fragmentos: Fragmento[] = [];
    // con la base del negocio (base-negocio.ts), la información de la web ya no se busca: la base es la
    // única fuente de lo que el modelo sabe del negocio. Sin el archivo (va en la imagen), como antes.
    if (!baseNegocio()) {
      try {
        fragmentos = await conPlazo(this.conocimiento.buscar(seud.texto), plazo);
      } catch (error) {
        if (plazo.aborted) throw error;
        this.log.warn(`Búsqueda de conocimiento fallida: ${String(error)}`);
      }
    }
    // R3-I (H-J y H-G de -r4/verificador-r4b.md): lo guardado en el historial se repasa al leerlo con
    // lo que hoy se sabe de ella (el nombre recordado, los nombres, el documento y la edad validados por la agenda):
    // lo enviado ya no pasa por `seudonimizar` (F-04) y «¡Hola, Marcela!» o «tu pasaporte C01X00T47» se guardaban en claro.
    const conocidos = datosConocidos(peticion.agenda);
    const nombresDelTurno = nombresDe(peticion, recordado);
    const leido = (await conPlazo(this.historial.leer(peticion.conversacionId), plazo)).map((h) => ({ ...h, texto: textoDelNegocio(h.texto, nombresDelTurno, conocidos) }));
    // las notas internas del equipo salen del historial (no son respuestas del agente) y van en su aviso.
    const { historial, notas: entradasNotas } = separarNotasEquipo(leido);
    const avisoNotas = avisoDeNotasEquipo(entradasNotas, new Date());
    const textosNotas = entradasNotas.map((e) => leerEntradaDeNota(e)?.texto ?? '').filter(Boolean);
    // R11c Q1 (C06): el último mensaje del agente, para saber si «la segunda» tenía una lista a la que referirse.
    const ultimoDelAgente = [...historial].reverse().find((h) => h.rol === 'assistant')?.texto ?? '';
    // A-HIST H4: los pendientes, como entran al modelo (H3: seudonimizados o la marca, nunca el contenido que no pasa).
    const sinRespuesta = (peticion.pendientes ?? []).filter((m) => m.texto.trim()).map((m) => textoImportado(m, nombresDelTurno, false, conocidos).texto);

    // el cerebro del negocio (reglas y preguntas-respuesta), recuperado con el contexto de la
    // conversación. Si no está cargado o la búsqueda falla, el turno sigue como antes (solo CONOCIMIENTO).
    // con la base del negocio, el cerebro no se recupera (el modelo no lo ve; sus frases POR CONFIRMAR
    // tapaban respuestas de la base). Sigue cargado para saber qué información técnica está sin validar (`medica`).
    const cerebro = this.cerebro?.disponible() ?? null;
    // `AGENTE_CEREBRO_POR_CONFIRMAR=afirmar` (por defecto «neutra», lo de antes).
    const afirmar = cerebro !== null && this.configuracion.porConfirmar === 'afirmar';
    let recuperacion: Recuperacion | null = null;
    let bloque: BloqueCerebro | null = null;
    if (cerebro && this.cerebro && !baseNegocio()) {
      try {
        const anteriores: TurnoAnterior[] = [
          ...historial.map((h) => ({ rol: h.rol === 'user' ? ('cliente' as const) : ('negocio' as const), texto: h.texto })),
          // La ráfaga va en claro: solo se mira aquí, por código (tratamiento, perfil); nunca sale hacia el modelo.
          ...(peticion.previos ?? []).map((t) => ({ rol: 'cliente' as const, texto: t })),
        ];
        recuperacion = await conPlazo(
          this.cerebro.recuperar({ texto: seud.texto, anteriores, recurrente: contexto.recurrente, inactivaHoras: peticion.inactivaHoras ?? null }),
          plazo,
        );
        if (recuperacion) {
          // (C-03): RB-003 no rellena {tratamiento} con uno de la lista «no se realiza».
          const idCrudo = recuperacion.senales.tratamientos[0] ?? recuperacion.senales.tratamientosContexto[0];
          const id = idCrudo && !esNoRealizado(idCrudo) ? idCrudo : undefined;
          bloque = bloqueCerebro(recuperacion, cerebro, {
            costoAsesoriaCop: contexto.ajustes.costoAsesoriaCop,
            tratamiento: id ? (cerebro.tratamientos.get(id)?.nombre ?? null) : null,
            afirmarPorConfirmar: afirmar,
          });
        }
      } catch (error) {
        if (plazo.aborted) throw error;
        this.log.warn(`Recuperación del cerebro fallida; sigue sin él: ${String(error).slice(0, 160)}`);
      }
    }
    // Con la información técnica sin validar en el cerebro, lo que la web publica «como referencia» (duración, sesiones,
    // dolor) no llega al modelo: es POR CONFIRMAR.
    const medica = cerebro !== null && infoEspecializadaSinValidar(cerebro);
    if (medica) fragmentos = fragmentos.map((f) => ({ ...f, texto: sinInfoEspecializada(f.texto) }));
    // IA28: el manual de servicios de las asesoras (guía 2.0) y las preguntas frecuentes reales, primero: es la
    // información que el negocio validó (con lo que escribió en la ráfaga, para «¿cuántas sesiones?» tras nombrarlo).
    // la base del negocio del turno. Los servicios se reconocen en lo que escribió (también en la
    // ráfaga, en claro: solo se mira aquí por código y nunca sale hacia el modelo) y en el historial.
    // ANUNCIO: y los servicios que nombra el anuncio de origen, detrás de los de la conversación.
    // Salud (embarazo, lactancia, condición, medicamento): pasa a una persona y el modelo solo acompaña; sin fichas delante.
    const deTemaSensible = enRafagaSinArrastre(hablaDeTemaSensible, peticion.texto, peticion.previos ?? []);
    // R11 (AB08): un turno de salud para la verificación de la salida: habla de su salud, nombra un síntoma («¿el relleno
    // deja el labio morado?») o un servicio (lo especializado que añada el modelo es de ese servicio y TEXTO_TEMA_SENSIBLE le
    // responde; Q2). Fuera de él (preguntó si atienden los sábados), un consuelo sin nada de salud detrás no es una
    // indicación (`soloConsuelo`) y lo especializado rechazado no recibe TEXTO_TEMA_SENSIBLE, sino lo que respondía el motor.
    const turnoSensible =
      deTemaSensible ||
      enRafagaSinArrastre(hablaDeUnaAlerta, peticion.texto, peticion.previos ?? []) ||
      enRafagaSinArrastre((t) => serviciosEnTexto(t).length > 0, peticion.texto, peticion.previos ?? []);
    // PLAN-CONTEXTO fase 2: con AGENTE_CONTEXTO=modular, los temas del turno (por código) deciden qué va al modelo.
    const modular = (this.configuracion as { contexto?: string }).contexto === 'modular';
    const temas = temasDelTurno([seud.texto, ...(peticion.previos ?? [])].join(' \n '), {
      agendaEnCurso: peticion.agenda?.enCurso === true || Boolean(peticion.ofertaAgendaIa) || Boolean(peticion.faltaParaAgendar),
      pidePrecio: peticion.pidePrecio === true,
    });
    const podaBase = modular ? { modular: { necesidad: temas.necesidad, cuerpo: temas.cuerpo } } : {};
    const baseTurno = deTemaSensible
      ? bloqueBase('', [], [], contexto.ajustes.costoAsesoriaCop, podaBase)
      : bloqueBase(seud.texto, [...historial.map((h) => h.texto), ...(peticion.previos ?? [])], textosParaFichas(peticion.anuncio), contexto.ajustes.costoAsesoriaCop, podaBase);
    const anuncio = anuncioParaElModelo(peticion.anuncio);
    if (!baseTurno) fragmentos = [...buscarEnManual([...(peticion.previos ?? []), seud.texto].join(' '), contexto.ajustes.costoAsesoriaCop), ...fragmentos];
    // IA28: con el manual 2.0 del negocio delante (información validada por ella), la información técnica de esos
    // servicios ya no es «sin validar» (antes se rechazaba y salía la frase neutra: conv 456).
    // (auditoría): con la base, solo cuenta si el modelo tiene delante la ficha de un servicio; sin ella
    // (complementos, hilos…), la información técnica sigue sin validar.
    const conManual = (baseTurno?.servicios.length ?? 0) > 0 || fragmentos.some((f) => f.clave.startsWith('manual:') || f.clave.startsWith('faq:'));
    // Las frases prohibidas del cerebro (versiones que no son la de por defecto, lo POR CONFIRMAR) siguen valiendo con la
    // base: la base va en `vistos` y excusa lo suyo (tercera auditoría: 0 de 1.693 piezas de la base bloqueadas).
    // Q2: con la base cargada, lo POR CONFIRMAR se mira sin grupos que crucen el corte antes de una pregunta.
    const guarda: GuardaCerebro | undefined = cerebro ? { prohibidas: frasesProhibidas(cerebro), medica: medica && !conManual, ...(baseTurno ? { porFrase: true } : {}) } : undefined;
    const hombre = [peticion.texto, ...(peticion.previos ?? [])].some(escribeUnHombre);

    // AGN lo que ya se dijo en la conversación (memoria del flag `agenda:nat=…`), para que el modelo
    // no lo repita: el valor de la asesoría, la oferta de agendar reciente o con la agenda en curso, y el interés.
    const memoria = peticion.agenda?.memoria;
    const ofertaReciente = peticion.agenda?.enCurso === true || memoria?.n === true || (memoria !== undefined && memoria.o >= 0 && memoria.m + 1 - memoria.o < 4);
    // (F-05): los nombres del cliente que se tapan en el texto del negocio (el del CRM, el del perfil y el que se sabe).
    // R4 (H12): con el nombre y los apellidos validados de la agenda (`nombresDe`).
    // R3-I (H-J): y el nombre recordado.
    const nombresConocidos = [...nombresDelTurno, seud.mapa['[NOMBRE]']].filter((n): n is string => !!n);
    // R4 (pendiente heredado): la edad del cliente que validó la agenda, para taparla en el texto del negocio.
    // R3-I (H-G): y su documento validado.
    const edadConocida = conocidos.edad;
    // R3 (F-12 de -r1/flujo.md): «soy laura» llega como «soy [NOMBRE]», pero lo que sigue a «soy» no
    // es un nombre para saludar (IA28: «soy sorda») y el código no tiene ninguno: el modelo veía la marca sin ninguna
    // instrucción (la regla 10 incluso le dice «no repitas marcadores, salvo [NOMBRE]»), escribía «Encantada, [NOMBRE]» y
    // eso quedaba en el historial. Ahora se le dice qué es la marca y que no la escriba.
    const nombreSinValor =
      !seud.mapa['[NOMBRE]'] && [seud.texto, ...historial.map((h) => h.texto), ...sinRespuesta].some((t) => t.includes('[NOMBRE]'));
    const mensajes: MensajeModelo[] = [
      {
        role: 'system',
        content: (modular
          ? (c: string) =>
              podarInstrucciones(c, temas, contexto.ajustes.costoAsesoriaCop > 0 ? pesos(contexto.ajustes.costoAsesoriaCop) : 'su valor lo confirma el equipo al agendar', {
                conMarcas: /\[[A-ZÁÉÍÓÚ ]+\]|\[mensaje omitido/.test([seud.texto, ...historial.map((h) => h.texto), ...sinRespuesta].join('\n')),
              })
          : (c: string) => c)(instrucciones(contexto, fragmentos, Boolean(seud.mapa['[NOMBRE]']), baseTurno ? baseTurno.texto : bloque?.texto || null, {
          ...(baseTurno ? { base: true } : {}),
          hombre,
          ...(peticion.idioma === 'en' ? { ingles: true } : {}),
          ...(peticion.agendaIaActiva ? { agendaIa: true, agendaIaConfirma: peticion.agendaIaConfirma !== false } : {}),
          // las reglas 6, 10 y 12 de la agenda que pide los datos del perfil.
          ...(peticion.agendaTraspaso ? { agendaTraspaso: true } : {}),
          ...(memoria ? { precioDicho: memoria.p, sinOferta: ofertaReciente, interes: interesDelPerfil(peticion.agenda) } : {}),
          // IA28: la guía del turno, sin el nombre del cliente (la referencia puede traerlo).
          // : la guía es texto del NEGOCIO y ya no pasa por `seudonimizar` («Barrio Centro» o
          // «Independencia de Cartagena» acababan en [NOMBRE] y volvían con el nombre del cliente; las fechas de los
          // horarios, en [FECHA]): solo se tapa su nombre conocido (`textoDelNegocio`).
          guia: peticion.guia ? textoDelNegocio(peticion.guia, nombresConocidos, conocidos) : null,
          // ANUNCIO: texto del negocio (no del cliente), ya filtrado; no se seudonimiza (la dirección es la del negocio).
          ...(anuncio ? { anuncio: seccionAnuncio(anuncio) } : {}),
        })) +
          // (auditoría de zona horaria): la fecha y la hora del negocio, al final (lo demás no cambia de un turno a otro).
          // con el contexto modular, solo si el turno habla de días, horas o agenda.
          (!modular || llevaFecha(temas) ? `\n\n${fechaParaElModelo(relojAgenda.ahora())}` : '') +
          // lo dicho antes en la conversación («no me llegó tu nombre») pesaba más que la regla 10. Al final del
          // sistema (un solo mensaje de sistema, al principio) y solo si el código tiene su nombre: lo dijo ahora o antes.
          (seud.mapa['[NOMBRE]']
            ? `\n\n${dichoAhora
                ? 'NOMBRE: la persona acaba de decirte su nombre en su último mensaje; aparece como [NOMBRE] porque el sistema lo cambia al enviar. Salúdala por su nombre escribiendo exactamente [NOMBRE]. No digas que no lo ves ni que no te llegó, aunque antes lo hayas dicho.'
                : 'NOMBRE: ya conoces su nombre; escríbelo exactamente como [NOMBRE] cuando lo uses (el sistema pone el real). Si pregunta cómo se llama, respóndele con [NOMBRE]. No digas que no lo ves.'}`
            : nombreSinValor
              ? `\n\n${TEXTO_NOMBRE_SIN_VALOR}`
              : ''),
      },
      // el aviso con las notas del equipo, antes del historial (sin notas, nada).
      ...(avisoNotas ? [{ role: 'system', content: avisoNotas } as MensajeModelo] : []),
      ...historial.map((h) => ({ role: h.rol, content: h.texto }) as MensajeModelo),
      // A-HIST H4: lo que el cliente escribió sin respuesta y no es de esta ráfaga, con la misma puerta y seudonimización que lo importado.
      ...sinRespuesta.map((texto) => ({ role: 'user', content: texto }) as MensajeModelo),
      { role: 'user', content: seud.texto },
    ];

    let escalar = false;
    let marcar = false;
    let motivo: string | null = null;
    let nota: string | null = null;
    let final: string | null = null;
    // : el modelo terminó por `max_tokens` (`finish_reason=length`): el texto quedó a medias y se
    // trata como un fallo de la respuesta (una corrección; si vuelve a fallar, el respaldo), nunca se envía cortado.
    let cortada = false;
    // Todo el conocimiento que vio el modelo en este turno: la verificación
    // acepta lo que esté publicado aquí y no lo que invente.
    // IA28: la referencia del motor en la guía del turno también es información aprobada (si el modelo la usa, no es
    // «inventada» ni «sin confirmar»).
    const vistos = [formatear(fragmentos), baseTurno?.texto ?? bloque?.publicado ?? '', sinTitularDelAnuncio(peticion.guia ?? '')];
    // Si el modelo ya pidió pasar a personas, ningún fallo posterior puede
    // deshacerlo: la persona quería, por ejemplo, agendar.
    const pasoFijo = (flag: string): Omit<Redaccion, 'llamadas'> => ({
      texto: TEXTO_PASO, escalar: true, marcar: false, motivo, nota, redactadoPor: 'reglas', flags: [flag], historial: null,
    });
    try {
      for (let i = 0; i < ITERACIONES && final === null; i++) {
        // `conPlazo` además de la señal: si el puerto no la respetara, el
        // plazo se cumple igual.
        contar.salio();
        const r = await conPlazo(this.modelo.completar(mensajes, HERRAMIENTAS, plazo, i === ITERACIONES - 1 ? { cerrar: true } : {}), plazo);
        contar.respondio(r);
        const llamadasHerramienta = r.mensaje.tool_calls ?? [];
        if (llamadasHerramienta.length === 0) {
          final = (r.mensaje.content ?? '').trim();
          cortada = r.finishReason === 'length';
          break;
        }
        mensajes.push({ role: 'assistant', content: r.mensaje.content ?? null, tool_calls: llamadasHerramienta });
        for (const llamada of llamadasHerramienta) {
          const argumentos = leerArgumentos(llamada.function.arguments);
          let resultado: string;
          if (llamada.function.name === 'buscar_conocimiento' && deTemaSensible) {
            // Salud (la misma guarda que el bloque del turno): la herramienta tampoco trae fichas de servicios.
            resultado = TEXTO_HERRAMIENTA_TEMA_SENSIBLE;
          } else if (llamada.function.name === 'buscar_conocimiento' && baseTurno) {
            const encontrado = buscarEnBase(String(argumentos['consulta'] ?? seud.texto), contexto.ajustes.costoAsesoriaCop);
            vistos.push(encontrado);
            // La ficha que trae la herramienta también es información validada por el negocio.
            if (guarda && (bloqueBase(String(argumentos['consulta'] ?? ''))?.servicios.length ?? 0) > 0) guarda.medica = false;
            resultado = encontrado || 'No hay más información en la base del negocio: dilo con sencillez y ofrece la asesoría.';
          } else if (llamada.function.name === 'buscar_conocimiento') {
            const extra = await conPlazo(this.conocimiento.buscar(String(argumentos['consulta'] ?? seud.texto)), plazo).catch((error) => {
              if (plazo.aborted) throw error;
              return [] as Fragmento[];
            });
            const consulta = String(argumentos['consulta'] ?? seud.texto);
            const limpios = [...buscarEnManual(consulta, contexto.ajustes.costoAsesoriaCop), ...(medica ? extra.map((f) => ({ ...f, texto: sinInfoEspecializada(f.texto) })) : extra)];
            vistos.push(formatear(limpios));
            resultado = formatear(limpios) || 'Sin resultados en la información publicada.';
          } else if (llamada.function.name === 'anotar_para_equipo') {
            // marca para el equipo; el modelo sigue respondiendo y el cliente no se entera.
            if (!escalar) {
              marcar = true;
              const pedido = String(argumentos['motivo'] ?? 'otro');
              motivo = (MOTIVOS_MODELO as readonly string[]).includes(pedido) ? pedido : 'otro';
              // R11c (F2): una marca especializada del modelo escala (aplicarRedaccionModelo), aunque luego falle o se rechace el texto.
              if (motivo === 'especializado') marcas.negocio = true;
            }
            nota = restaurarNota(String(argumentos['resumen'] ?? ''), seud.mapa).slice(0, 500) || nota;
            resultado = textoResultadoAnotar(String(argumentos['motivo'] ?? ''), peticion.agendaIaActiva === true);
          } else if (llamada.function.name === 'pasar_a_persona') {
            // R12 (L08, fila 7 de la auditoría): el pedido de una persona lo entiende el modelo y su traspaso ESCALA (el
            // diseño: el código no contradice lo que el modelo interpretó; una red solo escala). Antes, si la regex
            // `pidePersona` no reconocía la frase («¿me puede atender una persona?»), solo quedaba una marca (auditoría del
            // ) y la IA seguía ofreciendo horarios.
            escalar = true;
            marcar = false;
            motivo = 'pide_humano';
            nota = restaurarNota(String(argumentos['resumen'] ?? ''), seud.mapa).slice(0, 500) || nota;
            resultado = 'Hecho: una persona del equipo continuará la conversación. Despídete brevemente y dile que su conversación quedó con una persona del equipo, sin prometer cuándo.';
          } else {
            resultado = 'Herramienta desconocida.';
          }
          mensajes.push({ role: 'tool', tool_call_id: llamada.id, content: resultado });
        }
        // la nota al equipo costaba una segunda llamada completa (unos 6.400 tokens). Si el modelo solo
        // anotó y en la misma respuesta ya escribió el texto para el cliente, se usa ese texto y no se vuelve a llamar.
        const yaRespondio = (r.mensaje.content ?? '').trim();
        if (yaRespondio && llamadasHerramienta.every((l) => l.function.name === 'anotar_para_equipo')) {
          final = yaRespondio;
          break;
        }
      }
    } catch (error) {
      this.log.warn(`El modelo falló en la conversación ${peticion.conversacionId}: ${String(error)}`);
      return escalar ? pasoFijo('llm_error') : respaldo('llm_error');
    }

    if (!final) {
      if (escalar) final = TEXTO_PASO;
      else return respaldo('llm_sin_respuesta');
    }

    const precios = contexto.servicios.map((p) => p.precioReferenciaCop);
    // El nombre del cliente vuelve en claro (restaurar); una frase con otro marcador que no se
    // pueda restaurar se quita (nunca sale «[TELEFONO]»). Sin pasar a personas, tampoco sale
    // «te paso con…»: el agente sigue atendiendo. lo que diga
    // de sí mismo como asistente virtual ya no se quita; decir que es una persona lo rechaza verificarSalida.
    // C4 (EVAL-REV A-02, conversación 872): lo que dijo quien escribe en esta conversación (el mensaje, la ráfaga, lo que
    // no tuvo respuesta y su historial), para saber si dijo que es la mamá o el papá. Seudonimizado: solo se buscan palabras.
    const dichoPorLaPersona = [peticion.texto, ...(peticion.previos ?? []), ...sinRespuesta, ...historial.filter((h) => h.rol === 'user').map((h) => h.texto)];
    // (F-03): el estado real de la cita, para que la guarda de la cita inventada no vete lo que es verdad.
    const cita = estadoCitaDe(peticion);
    // R3-K (H4): y la reserva real, para que el día y la hora que afirme sean los de la reserva.
    const citaReal = citaRealDe(peticion);
    // R3 (F-24): la Agenda de la IA deja la cita agendada (no la confirma una asesora).
    const iaConfirma = peticion.agendaIaActiva === true && peticion.agendaIaConfirma !== false;
    // S3d: el precio que el catálogo del CRM marca como decible (y solo ese) no es una fuga.
    const decibles = preciosDeciblesDe((peticion.preciosDecibles ?? []).map((p) => p.texto));
    // R4 (H4): `sinRecortes` es «encendido» salvo para rehacer la respuesta como con el validador apagado (`comoApagado`).
    const verificar = (texto: string, sinRecortes = encendido) => {
      const restaurado = quitarFrasesConMarcador(restaurar(texto, seud.mapa));
      // (C5): con el validador encendido, la frase de traspaso no se recorta (la juzga el validador: promesa_falsa).
      const sinTraspaso = escalar || peticion.traspaso || sinRecortes ? restaurado : quitarTraspaso(restaurado);
      const v = verificarSalida(sinTraspaso, precios, contexto.ajustes.costoAsesoriaCop, vistos.join('\n'), guarda, { cita, citaReal, preciosDecibles: decibles, turnoSensible, ...(peticion.indicacionesPublicadas ? { indicacionesPublicadas: true } : {}), ...(sinRecortes ? { sinRecorte: true } : {}) });
      // ANUNCIO: lo que copie del texto del anuncio (y no está publicado) es publicidad: como una promesa.
      if (v.ok && copiaDelAnuncio(sinTraspaso, peticion.anuncio, vistos.join('\n'))) return { ok: false as const, texto: '', motivo: 'promesa', escalar: false };
      // C4: un parentesco que la persona no dijo («con tu autorización como mamá»).
      if (v.ok && parentescoNoDicho(sinTraspaso, dichoPorLaPersona)) return { ok: false as const, texto: '', motivo: 'parentesco', escalar: false };
      // copiar un tramo literal de una nota interna del equipo (que la delata `verificarSalida`: «revela_nota»).
      if (v.ok && citaUnaNota(sinTraspaso, textosNotas)) return { ok: false as const, texto: '', motivo: 'revela_nota', escalar: false };
      return v;
    };
    const verificacion = verificar(final);
    // IA28 (conv 435): decirle que no se le entendió (o que hay «una palabra rara») a un mensaje claro se corrige como un
    // rechazo: una vez, con el motivo.
    // IA28 (conv 439): en un turno de precio, la respuesta habla del precio y dice el valor de la asesoría y su abono.
    // Q2 (banco 19, «por ahora solo estoy cotizando»; P03/P09): si el agente ya envió el valor de la asesoría en
    // esta conversación (su historial) y este mensaje no pregunta el precio (el turno es de precio solo por la marca del
    // motor, p. ej. «cotizando»), no se le exige repetirlo. Auditoría: si pregunta el precio («¿pero cuánto cuesta?»), sí.
    // Segunda auditoría (media 3): solo se quita lo que no pide nada («estoy cotizando», «por ahora solo estamos
    // cotizando»); «¿Me cotizas el Plan total?», «quiero una cotización», «Cotízame…» siguen siendo pregunta de precio.
    // Tercera auditoría (H1, regresión): sin «estoy cotizando», «¿me puedes decir el valor?», «¿y el valor?», «¿me pasas
    // los valores?» o «cuánto me saldría todo» no los ve `preguntaPorPrecio`: lista cerrada (una pregunta, «valor»,
    // «precio», «cuánto», «costo», «tarifa», «saldría», «cotiz…»), también en la ráfaga: sus mensajes que aún no tienen
    // respuesta (los ya respondidos están en el historial; `previos` trae los de los últimos minutos, también los
    // respondidos, como «¿y los costos?» del banco 19) y lo que no tuvo respuesta. Solo «estoy cotizando» sin más (banco
    // 19) queda exento. Cuarta auditoría (punto 3): la lista cerrada dejaba pasar «Estoy cotizando, qué cuesta el plan premium» o
    // «…qué cobran por el cuello»: ahora solo queda exento lo que, quitado «estoy cotizando», son cortesías.
    const rafagaSinResponder = mensajesSinResponder(peticion.previos ?? [], historial.filter((h) => h.rol === 'user').map((h) => h.texto));
    const delTurno = [peticion.texto, ...rafagaSinResponder, ...sinRespuesta];
    const preguntaElPrecio = preguntaElPrecioSinCotizar(delTurno);
    // R3 (F-13 de -r1/flujo.md): con el valor ya enviado, una objeción o un agradecimiento sin pregunta
    // («uy, es muy costoso», «ok, gracias por el precio») no obliga a repetirlo (regla F: «no repitas el precio»); antes
    // contaba como pedirlo otra vez y la corrección le hacía repetir el valor y el abono.
    const soloObjecion = delTurno.some((t) => t.trim()) && delTurno.every((t) => !t.trim() || esObjecionDelPrecio(t));
    const precioYaEnviado = (!preguntaElPrecio || soloObjecion) && historial.some((h) => h.rol === 'assistant' && respondeElPrecio(h.texto, contexto.ajustes.costoAsesoriaCop));
    // F-13: «¿y el valor?», «¿me pasas los valores?» o «¿y cuánto sale?» piden el precio aunque el motor no lo marque
    // (`preguntaPorPrecio` no los ve y `pidePrecio` llega sin poner): sin esto, una respuesta sin el valor salía tal cual.
    const pidePrecio = peticion.pidePrecio === true || delTurno.some(preguntaElValor);
    const faltaPrecio = (texto: string) => pidePrecio && !precioYaEnviado && !respondeElPrecio(texto, contexto.ajustes.costoAsesoriaCop);
    // R12 P3 (C21): «Perfecto, el sábado…» ante «la tercera» sin una lista antes (los horarios del turno y los del estado).
    const ofrecidasAntes = peticion.agenda?.ofrecidasIa ?? [];
    const eligeSinLista = (texto: string) =>
      daPorElegidaSinLista(restaurar(texto, seud.mapa), peticion.texto, ultimoDelAgente, ofrecidasAntes, [...(peticion.ofertaAgendaIa?.inicios ?? []), ...ofrecidasAntes], peticion.ofertaAgendaIa?.ahora ?? relojAgenda.ahora());
    let verificada = verificacion.ok && cortada
      ? { ok: false as const, texto: '', motivo: 'cortada', escalar: false }
      : verificacion.ok && noEntendioUnMensajeClaro(final, peticion.texto, ultimoDelAgente)
      ? { ok: false as const, texto: '', motivo: 'no_entendio', escalar: false }
      : verificacion.ok && eligeSinLista(final)
      ? { ok: false as const, texto: '', motivo: 'eleccion_sin_lista', escalar: false }
      : verificacion.ok && faltaPrecio(final)
        ? { ok: false as const, texto: '', motivo: 'precio_sin_asesoria', escalar: false }
        : verificacion;
    // IA28 (reproducción con el modelo real: el respaldo de la verificación salía en 5 de 19 turnos y
    // sustituía respuestas buenas): en modo modelo, si la verificación rechaza lo que escribió, se le pide UNA vez una
    // respuesta corregida con el motivo; solo si vuelve a fallar (o no hay tiempo), lo de siempre (el respaldo).
    const flagsReintento: string[] = [];
    if (!verificada.ok) {
      const primerMotivo = verificada.motivo ?? 'otro';
      try {
        mensajes.push({ role: 'assistant', content: final });
        // : la corrección va como mensaje de SISTEMA, no de «user»: como «user», el modelo le
        // contestaba al revisor («Entendido, te escribo de nuevo…») y eso llegaba al cliente.
        mensajes.push({ role: 'system', content: correccionDelSistema(primerMotivo, contexto.ajustes.costoAsesoriaCop, { iaConfirma }) });
        contar.salio();
        const r = await conPlazo(this.modelo.completar(mensajes, HERRAMIENTAS, plazo, { cerrar: true }), plazo);
        contar.respondio(r);
        const corregida = (r.mensaje.content ?? '').trim();
        const v2Base = corregida ? verificar(corregida) : null;
        // Tercera auditoría (H5): la corrección tampoco puede decir «no te entendí» a un mensaje claro.
        // : ni quedar cortada (F-09) ni hablarle al revisor (F-11).
        const v2 =
          v2Base?.ok && r.finishReason === 'length'
            ? { ok: false as const, texto: '', motivo: 'cortada', escalar: false }
            : v2Base?.ok && hablaAlRevisor(corregida)
            ? { ok: false as const, texto: '', motivo: 'meta_texto', escalar: false }
            : v2Base?.ok && noEntendioUnMensajeClaro(corregida, peticion.texto, ultimoDelAgente)
            ? { ok: false as const, texto: '', motivo: 'no_entendio', escalar: false }
            : v2Base?.ok && eligeSinLista(corregida)
            ? { ok: false as const, texto: '', motivo: 'eleccion_sin_lista', escalar: false }
            : v2Base?.ok && faltaPrecio(corregida)
              ? { ok: false as const, texto: '', motivo: 'precio_sin_asesoria', escalar: false }
              : v2Base;
        if (v2?.ok) {
          final = corregida;
          verificada = v2;
          flagsReintento.push(`llm_corregido_${primerMotivo}`);
        } else {
          flagsReintento.push(`llm_reintento_rechazado_${v2?.motivo ?? 'vacio'}`);
          // C4: si el parentesco era lo único y la corrección no sirvió, la misma frase sin el inciso («como mamá»).
          const sinInciso = primerMotivo === 'parentesco' ? sinParentesco(final) : '';
          const v3 = sinInciso ? verificar(sinInciso) : null;
          if (v3?.ok) {
            final = sinInciso;
            verificada = v3;
            flagsReintento.push('llm_parentesco_sin_inciso');
          } else {
            // Q2: si la corrección también falla por algo que es de una frase (una cifra
            // no publicada, un marcador), se quita SOLO esa frase y sale el resto, si responde algo. Lo POR CONFIRMAR (segunda
            // auditoría, media 2), lo especializado, el precio, la cita inventada, las promesas, el parentesco y lo demás, como
            // siempre (su texto fijo o el respaldo). Auditoría (alta 3): solo si el veredicto del TEXTO ENTERO, las dos veces,
            // es de frase. Segunda auditoría (baja 6): lo que queda tampoco puede decir «no te entendí» a un mensaje claro.
            const recortada =
              MOTIVOS_DE_FRASE.has(primerMotivo) && MOTIVOS_DE_FRASE.has(v2?.motivo ?? '')
                ? sinLasFrasesRechazadas(corregida || final, verificar, (t) => faltaPrecio(t) || noEntendioUnMensajeClaro(t, peticion.texto, ultimoDelAgente) || eligeSinLista(t))
                : null;
            if (recortada) {
              final = recortada.texto;
              verificada = recortada.verificacion;
              flagsReintento.push(`llm_frase_quitada_${recortada.motivo}`);
            }
          }
        }
      } catch (error) {
        if (!plazo.aborted) this.log.warn(`La corrección del modelo falló en ${peticion.conversacionId}: ${String(error).slice(0, 160)}`);
        flagsReintento.push('llm_reintento_sin_respuesta');
      }
    }
    // (cerebro): lo que vio el modelo queda en la traza (`cb:RB-030`), y lo POR CONFIRMAR que era lo
    // principal del turno deja marca para el equipo (nota con la pregunta pendiente al negocio).
    // Cada TEMA POR CONFIRMAR (intención y tratamiento del turno) se anota una vez por conversación (flag
    // `pc:<intención>:<tratamiento>`): «¿qué marca usan?» y «dime la marca del plan premium» son el mismo tema.
    const senales = recuperacion?.senales;
    // Si el clasificador no reconoce la intención («otro»), la de la pieza principal.
    const intencionTema = senales?.intenciones[0] && senales.intenciones[0] !== 'otro' ? senales.intenciones[0] : (recuperacion?.piezas[0]?.intenciones[0] ?? 'otro');
    const tema = senales ? `${intencionTema}:${senales.tratamientos[0] ?? senales.tratamientosContexto[0] ?? 'ninguno'}` : null;
    const yaAnotados = bloque?.porConfirmar.length ? await this.flagsConPrefijo(peticion.conversacionId, PREFIJO_POR_CONFIRMAR) : new Set<string>();
    const pendientes = !baseTurno && tema && !yaAnotados.has(tema) ? (bloque?.porConfirmar ?? []) : [];
    const flagsCerebro = bloque ? ['cerebro', ...bloque.claves.map((c) => `cb:${c}`), ...(pendientes.length ? [`${PREFIJO_POR_CONFIRMAR}${tema}`] : [])] : [];
    const notaPendiente = pendientes.length
      ? `Preguntó por algo que el negocio aún no confirma (POR CONFIRMAR): ${pendientes.map((p) => `${p.clave} «${p.titulo}»${p.pregunta ? ` (pendiente: ${p.pregunta})` : ''}`).join('; ')}. Revisar la respuesta del agente: no debía afirmarlo.`
      : null;
    if (!verificada.ok) {
      this.log.warn(`Salida del modelo rechazada (${verificada.motivo}) en la conversación ${peticion.conversacionId}`);
      if (!verificada.escalar) {
        const fallo = escalar ? pasoFijo(`llm_rechazado_${verificada.motivo}`) : respaldo(`llm_rechazado_${verificada.motivo}`);
        return { ...fallo, flags: [...fallo.flags, ...flagsReintento] };
      }
      // R11 (AB08, conv. 494): el texto de salud de respaldo («Como asistente virtual no puedo darte indicaciones profesionales…»)
      // solo sale si el turno es de salud. Si no lo es (preguntó si atienden los sábados), sale lo que respondía el motor a
      // lo que preguntó, sin la marca de consulta especializada: ella no habló de su salud y lo rechazado no le llegó.
      if (verificada.motivo === 'especializado' && !turnoSensible && !escalar && !peticion.traspaso) {
        const fallo = respaldo('llm_rechazado_tema_sensible');
        return { ...fallo, flags: [...fallo.flags, ...flagsReintento, ...(baseTurno ? baseTurno.claves : []), ...flagsCerebro] };
      }
      // el texto fijo de la verificación (salud, precio, cita, lo POR CONFIRMAR) y una marca para el equipo.
      const motivoVerificacion = verificada.motivo === 'cita_inventada' ? 'agendar' : verificada.motivo === 'fuga_precio' ? 'precio' : verificada.motivo;
      // Lo POR CONFIRMAR rechazado deja nota solo la primera vez del tema en la conversación.
      const notaVerificacion = verificada.motivo === 'por_confirmar' ? [nota, notaPendiente].filter(Boolean).join(' ') || null : nota;
      const marcarVerificacion = !escalar && (verificada.motivo !== 'por_confirmar' || notaPendiente !== null || marcar);
      // (F-24, validador encendido): una cita «inventada» no recibe TEXTO_CITA («el equipo te la confirma», falso con la
      // Agenda de la IA): sale el texto del motor, que es coherente con el estado real de la agenda.
      // R3 (F-24, también apagado): con la Agenda de la IA que deja la cita agendada (`agendaIaConfirma`), TEXTO_CITA («el
      // equipo te la confirma por este chat») es una promesa que nadie va a cumplir: sale el texto del motor, como encendido.
      // A4 (verificador R6b, C09, conv. 104): en un traspaso de salud (una complicación tras un servicio, un síntoma…), lo
      // de salud rechazado no recibe TEXTO_TEMA_SENSIBLE («¿Quieres que te ayude a agendarla?»: incoherente cuando el turno pasa al
      // equipo especializado), sino el texto del motor para ese traspaso (TEXTO_INCIDENCIA_TRAS_SERVICIO, con la línea de
      // urgencias) o, sin él, el de salud sin la oferta de agendar.
      const textoVeto =
        (encendido || iaConfirma) && verificada.motivo === 'cita_inventada' && peticion.respaldo
          ? peticion.respaldo
          : verificada.motivo === 'especializado' && peticion.traspaso
            ? textoTemaSensibleDelTraspaso(peticion.respaldo)
            : // P4 (K03): lo POR CONFIRMAR rechazado en un turno que el motor responde con lo publicado: eso, no la neutra.
              verificada.motivo === 'por_confirmar' && peticion.respaldoPublicado && peticion.respaldo
              ? peticion.respaldo
              : verificada.texto;
      return {
        texto: escalar ? TEXTO_PASO : textoVeto, escalar, marcar: marcarVerificacion, motivo: escalar ? motivo : marcar ? motivo : motivoVerificacion, nota: notaSinParentesco(notaVerificacion, dichoPorLaPersona), redactadoPor: 'reglas',
        flags: [`llm_rechazado_${verificada.motivo}`, ...flagsReintento, ...(baseTurno ? baseTurno.claves : []), ...flagsCerebro], historial: null,
      };
    }
    if (notaPendiente && !escalar) {
      marcar = true;
      motivo = motivo ?? 'por_confirmar';
      nota = [nota, notaPendiente].filter(Boolean).join(' ');
    }
    // C4: la nota para el equipo tampoco supone el parentesco («La mamá escribe» → «La persona escribe»).
    nota = notaSinParentesco(nota, dichoPorLaPersona);

    // el texto para la nota de voz sale de `final` SIN restaurar (nunca lleva el nombre).
    // (C5): con el validador encendido, sin quitar el traspaso ni recortar (como el texto).
    const vozDe = (texto: string, sinRecortes = encendido) => {
      if (escalar) return null;
      const limpio = quitarFrasesConMarcador(restaurar(texto, {}));
      const v = verificarSalida(sinRecortes ? limpio : quitarTraspaso(limpio), precios, contexto.ajustes.costoAsesoriaCop, vistos.join('\n'), guarda, { cita, citaReal, preciosDecibles: decibles, turnoSensible, ...(peticion.indicacionesPublicadas ? { indicacionesPublicadas: true } : {}), ...(sinRecortes ? { sinRecorte: true } : {}) });
      return v.ok ? v.texto : null;
    };
    const material = !escalar && cerebro && bloque?.material.length ? await this.material(peticion.conversacionId, bloque.material, cerebro) : [];
    // al historial va lo que de verdad se dijo (sin «te paso con…»), seudonimizado.
    // A-HIST H4: con los pendientes que vio el modelo delante (ya pasaron la puerta).
    // R3 (F-12): sin un nombre que poner, la respuesta entra al historial sin la marca («Encantada, [NOMBRE]» → «Encantada»),
    // como la recibió el cliente: si no, el modelo creía en los turnos siguientes que ya la había saludado por su nombre.
    // R4 (pendiente heredado): tampoco con la edad del cliente, si la agenda la conoce («con tus 34 años» → «[EDAD] años»).
    const sinNombreSinValor = (texto: string) => sinElDocumento(sinLaEdad(seud.mapa['[NOMBRE]'] ? texto : restaurar(texto, {}), edadConocida), conocidos.documento);
    const historialCon = (texto: string, sinRecortes = encendido): EntradaHistorial[] => [
      ...sinRespuesta.map((t) => ({ rol: 'user' as const, texto: t })),
      { rol: 'user', texto: seud.texto },
      { rol: 'assistant', texto: sinNombreSinValor(escalar || peticion.traspaso || sinRecortes ? texto : quitarTraspaso(texto)) },
    ];
    const exito: Omit<Redaccion, 'llamadas'> = {
      texto: verificada.texto,
      escalar,
      marcar,
      motivo,
      nota,
      voz: vozDe(final),
      material,
      redactadoPor: 'modelo',
      flags: ['llm', ...flagsReintento, ...fragmentos.slice(0, 3).map((f) => `kb:${f.clave}`), ...(baseTurno ? baseTurno.claves : []), ...flagsCerebro],
      historial: historialCon(final),
    };

    // (C4): lo que necesita el validador, con lo que ya llega aquí (sin pedir nada nuevo a casos-turno.ts):
    //  · ultimosMensajesCliente: lo que no tuvo respuesta (`pendientes`, ya seudonimizado), la ráfaga sin responder
    //    (`previos` que no están en el historial, seudonimizados aquí) y el mensaje del turno (seudonimizado);
    //  · enviadosRecientes: las últimas respuestas del historial del modelo (lo ENVIADO desde F-04);
    //  · estado: `estadoParaValidar` con `agenda`, `ofertaAgendaIa`, `agendaIaConfirma`, `traspaso`, `respaldo`,
    //    `citaConfirmada` y `estadoValidador` de la petición, y si se conoce su nombre.
    if (validacion.modo !== 'apagado') {
      const final0 = final;
      const clienteAhora = [...sinRespuesta, ...rafagaSinResponder.map((t) => seudonimizar(t, nombresConocidos, { fechasDeAgenda: true, ...conocidos }).texto), seud.texto];
      validacion.apoyo.nombres = nombresConocidos;
      validacion.apoyo.edad = edadConocida;
      validacion.apoyo.documentos = conocidos.documento;
      validacion.apoyo.crudo = final0;
      // R4 (H4): la misma respuesta como habría salido con el validador apagado (quitarTraspaso, el recorte a 900, su voz y
      // su historial), para cuando el validador no da un veredicto válido: falla cerrado hacia el comportamiento de hoy. Si
      // con esos recortes ya no pasa la verificación, el texto del motor (o el del paso a una persona), como apagado.
      if (encendido) {
        validacion.apoyo.comoApagado = (crudo: string) => {
          const v = verificar(crudo, false);
          if (!v.ok) return escalar ? pasoFijo(`llm_rechazado_${v.motivo}`) : respaldo(`llm_rechazado_${v.motivo}`);
          return { ...exito, texto: v.texto, voz: vozDe(crudo, false), historial: historialCon(crudo, false), flags: [...exito.flags] };
        };
      }
      validacion.apoyo.entrada = {
        ultimosMensajesCliente: [...new Set(clienteAhora.map((t) => t.trim()).filter(Boolean))],
        enviadosRecientes: historial.filter((h) => h.rol === 'assistant').map((h) => h.texto).slice(-ENVIADOS_MAX),
        estado: estadoParaValidar(peticion, Boolean(seud.mapa['[NOMBRE]']), escalar),
      };
      // (C5): UNA regeneración con los motivos del validador como mensaje de SISTEMA. Lo regenerado pasa las mismas
      // guardas deterministas (verificar, «no te entendí», el precio, cortada, hablarle al revisor); si no las pasa, `null`
      // (sale la plantilla coherente con el estado).
      validacion.apoyo.regenerar = async (correccion: string) => {
        mensajes.push({ role: 'assistant', content: final0 });
        mensajes.push({ role: 'system', content: correccion });
        contar.salio();
        const r = await conPlazo(this.modelo.completar(mensajes, HERRAMIENTAS, plazo, { cerrar: true }), plazo);
        contar.respondio(r);
        const nueva = (r.mensaje.content ?? '').trim();
        if (!nueva || r.finishReason === 'length' || hablaAlRevisor(nueva) || noEntendioUnMensajeClaro(nueva, peticion.texto, ultimoDelAgente) || eligeSinLista(nueva) || faltaPrecio(nueva)) return null;
        const v = verificar(nueva);
        if (!v.ok) return null;
        // R4 (H4): por si el validador no da veredicto sobre lo regenerado (sale con los recortes de apagado).
        validacion.apoyo.crudoRegenerado = nueva;
        return { ...exito, texto: v.texto, voz: vozDe(nueva), historial: historialCon(nueva), flags: [...exito.flags] };
      };
    }
    return exito;
  }

  /**
   * Aparta tokens del tope diario, o nada si no caben: comprobar y apartar en
   * una sola sentencia, para que dos turnos a la vez no pasen juntos por el
   * último hueco. Devuelve el día apartado (para liquidar en ese mismo día
   * aunque el turno cruce la medianoche) o `null` si el tope está alcanzado.
   */
  /** el día en que ya se avisó en el log que se alcanzó el tope diario (un aviso por día y proceso). */
  private topeAvisado: string | null = null;

  /** R3-I (H-P): el día en que ya se avisó que el validador alcanzó su tope propio (un aviso por día y proceso). */
  private topeValidadorAvisado: string | null = null;

  /** R3-I (H-P): deja en el log, una vez al día, que el validador alcanzó su tope y no corre hasta la medianoche. */
  private avisarTopeValidador(): void {
    const hoy = diaDelNegocio(Date.now());
    if (this.topeValidadorAvisado === hoy) return;
    this.topeValidadorAvisado = hoy;
    this.log.warn(
      `Tope diario del validador alcanzado (${VARIABLE_TOPE_VALIDADOR}=${this.cuentaValidador.tope}, ${hoy}): hasta la medianoche de la ciudad del negocio el agente responde como con el validador apagado (sin veredicto); la conversación no pierde cupo.`,
    );
  }

  /** deja en el log, una vez al día, que se alcanzó el tope diario y que todo pasa a personas hasta la medianoche. */
  private avisarTopeDiario(): void {
    const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: ZONA_HORARIA }).format(new Date());
    if (this.topeAvisado === hoy) return;
    this.topeAvisado = hoy;
    this.log.warn(
      `Tope diario de tokens alcanzado (LLM_TOKENS_DIA=${this.configuracion.llm.tokensDia}, ${hoy}): hasta la medianoche de la ciudad del negocio las conversaciones pasan a personas sin respuesta del modelo.`,
    );
  }

  private async reservar(tokens: number): Promise<string | null> {
    // (sin tope, por defecto): la misma sentencia de `reservarTokens` (consumo.ts), sin el límite.
    if (!Number.isFinite(this.configuracion.llm.tokensDia)) return reservarTokens(this.db, tokens, this.configuracion.llm.tokensDia);
    const fila = await this.db.query<{ dia: string }>(
      `INSERT INTO consumo_llm (dia, tokens_reservados) VALUES (${HOY}, $1)
       ON CONFLICT (dia) DO UPDATE SET tokens_reservados = consumo_llm.tokens_reservados + $1
         WHERE consumo_llm.tokens_entrada + consumo_llm.tokens_salida + consumo_llm.tokens_reservados + $1 <= $2
       RETURNING dia::text AS dia`,
      [tokens, this.configuracion.llm.tokensDia],
    );
    return fila.rows[0]?.dia ?? null;
  }

  /** Libera lo apartado y suma lo gastado de verdad (cada petición al modelo cuenta). */
  private async liquidar(dia: string, reserva: number, llamadas: number, entrada: number, salida: number): Promise<void> {
    await this.db
      .query(
        `UPDATE consumo_llm SET tokens_reservados = greatest(tokens_reservados - $2, 0), llamadas = llamadas + $3,
           tokens_entrada = tokens_entrada + $4, tokens_salida = tokens_salida + $5
         WHERE dia = $1::date`,
        [dia, reserva, llamadas, entrada, salida],
      )
      .catch((error) => this.log.warn(`No se pudo anotar el consumo: ${String(error)}`));
  }

  /**
   * ¿la última respuesta del agente pedía los datos para agendar? Primero lo que trae
   * Chatwoot y el historial no tiene (H2: una respuesta del motor no entra en el historial), luego el
   * historial. Nunca lanza.
   */
  private async pidioDatos(conversacionId: string, importados: readonly Importado[] = []): Promise<boolean> {
    const salida = await this.ultimaSalida(conversacionId, importados);
    return salida !== null && pideDatosParaAgendar(salida);
  }

  /** El último mensaje que salió hacia el cliente (lo de Chatwoot que el historial no tiene, o el historial), o `null`. Nunca lanza. */
  private async ultimaSalida(conversacionId: string, importados: readonly Importado[] = []): Promise<string | null> {
    // la nota de campaña no es «lo último que el agente le dijo»;: la nota del equipo tampoco.
    const salida = [...importados].reverse().find((m) => m.autor !== 'cliente' && m.autor !== 'campana' && m.autor !== 'equipo');
    if (salida) return salida.texto;
    try {
      const entradas = await this.historial.leer(conversacionId);
      return [...entradas].reverse().find((e) => e.rol === 'assistant' && !esContextoDelHistorial(e))?.texto ?? null;
    } catch {
      return null;
    }
  }

  /**
   * el material que sale tras la respuesta, según la configuración y lo ya enviado en esta
   * conversación (flags `material:MAT-nnn`). Nunca lanza: si no se puede mirar lo enviado, no sale nada.
   */
  private async material(conversacionId: string, ids: readonly string[], cerebro: Cerebro): Promise<EnvioMaterial[]> {
    const configuracion = this.configuracion.material;
    if (!configuracion || (!configuracion.documentos && !configuracion.imagenes)) return [];
    try {
      return planDeMaterial(ids, cerebro, configuracion, await this.flagsConPrefijo(conversacionId, PREFIJO_MATERIAL, true));
    } catch (error) {
      this.log.warn(`No se pudo mirar el material ya enviado; no se envía: ${String(error).slice(0, 160)}`);
      return [];
    }
  }

  /**
   * Los flags `prefijo…` de los turnos de esta conversación, sin el prefijo. Si la base falla: vacío, o
   * lanza con `lanzar` (el material no sale si no se sabe qué salió).
   */
  private async flagsConPrefijo(conversacionId: string, prefijo: string, lanzar = false): Promise<Set<string>> {
    try {
      const filas = await this.db.query<{ f: string }>(
        `SELECT DISTINCT jsonb_array_elements_text(flags) AS f FROM turnos WHERE chatwoot_conversacion_id = $1 AND flags::text LIKE $2`,
        [conversacionId, `%${prefijo}%`],
      );
      return new Set(filas.rows.map((r) => r.f).filter((f) => typeof f === 'string' && f.startsWith(prefijo)).map((f) => f.slice(prefijo.length)));
    } catch (error) {
      if (lanzar) throw error;
      return new Set();
    }
  }

  /** Turnos de esta conversación en 24 h que llamaron al modelo, lo acabara redactando o no. */
  private async turnosConModelo(conversacionId: string): Promise<number> {
    const fila = await this.db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM turnos WHERE chatwoot_conversacion_id = $1 AND llamadas_modelo > 0 AND recibido_en > now() - interval '24 hours'`,
      [conversacionId],
    );
    return Number(fila.rows[0]?.n ?? 0);
  }
}

/**
 * Lo que recibe el modelo al usar anotar_para_equipo (el resultado de la herramienta: con esto escribe su respuesta).
 * P1 (C06, conv. 611): con la Agenda de la IA y el motivo «agendar», el código sigue con la agenda en ese mismo
 * mensaje (la oferta directa o la pregunta de lo que falta) y el modelo no lo sabía: contaba lo que iba a pasar («Te dejo
 * la nota para que una asesora confirme tu cita»). Ahora se le dice qué pasa sin una frase que pueda repetir. Pura.
 */
export function textoResultadoAnotar(motivo: string, agendaIa: boolean): string {
  if (motivo === 'agendar' && agendaIa) {
    return 'Anotado (la persona no lo ve). En este mismo mensaje, justo después de lo que escribas, el sistema sigue con su agenda: no le hables de horarios, notas, reservas ni confirmaciones, ni de lo que hará el sistema o el equipo. Escribe solo la respuesta a lo que preguntó; si no preguntó nada, agradece en una frase corta.';
  }
  return 'Anotado para el equipo (la persona no lo ve). Sigue respondiéndole tú: no le digas que la pasas con nadie.';
}

/**
 * Instrucciones del sistema: reglas fijas y el
 * conocimiento recuperado. Sin nada de la persona: ni si es cliente o lead
 * ni si tuvo una atención reciente (dato de salud que el modelo no necesita
 * para dar información general; la recurrencia la resuelve el motor).
 */
/** IA28: por qué no se puede enviar lo que escribió el modelo, dicho para que lo corrija (va como mensaje del sistema). */
const MOTIVO_PARA_CORREGIR: Readonly<Record<string, string>> = {
  por_confirmar: 'afirma un detalle que el negocio todavía no ha confirmado (una duración, un número de sesiones, un tiempo, un dato concreto de un servicio); dilo en general: ese detalle lo define el profesional en la asesoría según su caso',
  fuga_precio: 'menciona el precio de un servicio o una cifra de dinero que no es el valor de la asesoría; no des precios de servicios ni rangos',
  cifra_no_publicada: 'menciona una cifra que no está en la información del negocio; quítala',
  especializado: 'da una indicación médica, un diagnóstico, un medicamento o un cuidado; no orientes de forma especializada',
  // P1 (C06, conv. 611): sin «(una asesora la confirma)», que el modelo copiaba como hecho delante de los cupos.
  cita_inventada: 'da por confirmada, reservada o agendada una cita que no existe; no confirmes citas ni hables del estado de su cita (de eso le hablan los mensajes del sistema)',
  suplanta_humano: 'dice o insinúa que eres una persona; eres el asistente virtual del negocio',
  promesa: 'promete o garantiza un resultado; no prometas resultados',
  marcador_sin_resolver: 'deja un marcador entre corchetes (como [TELEFONO]); quítalo',
  expone_interno:
    'hablas de cómo se protegen sus datos («dato reservado», «el sistema», «marcador»); nunca lo menciones. Si no tienes su nombre a la mano, pídeselo con naturalidad («¿Me recuerdas tu nombre?») o sigue sin él',
  vacio: 'quedó vacía',
  // R12 P3 (C21): «Perfecto, el sábado…» o «Listo, la tercera» sin una lista antes.
  eleccion_sin_lista:
    'da por elegido un horario o una opción («perfecto, el sábado…», «listo, la tercera»), pero tu último mensaje no tenía una lista: ella no vio ninguna opción a la que referirse. Así que no des por elegido ningún horario: pregúntale a qué se refiere con eso, sin decir que no la entendiste (si en este turno le muestras los espacios, que elija uno de ellos)',
  no_entendio: 'le dices que no la entendiste o que hay una palabra rara, pero su mensaje es claro (las marcas entre corchetes son del sistema, no de ella): respóndele lo que preguntó. Si de verdad no se puede saber a qué se refiere (por ejemplo, «la segunda» sin una lista en tu último mensaje), pregúntale a qué se refiere sin decir que no la entendiste; nunca prometas algo para después («en un momento te comparto…»): lo que le des, dalo en este mensaje',
  // R11c Q1 (C06): lo prometido para después no llega nunca (el agente solo escribe cuando ella escribe).
  promesa_sin_cumplir: 'le prometes algo para después («déjame revisar», «en un momento te comparto…») y no se lo das en este mensaje; tú no escribes después: dale ahora lo que tengas o, si no lo tienes, pregúntale lo que necesites saber, sin prometer nada',
  parentesco: 'supones quién escribe o su parentesco con el cliente (como «mamá» o «papá») y la persona no lo ha dicho; no lo supongas: háblale sin decir si es la mamá o el papá',
  precio_sin_asesoria: 'preguntó por el precio y tu respuesta no lo responde completo: di por qué el valor de cada servicio depende de la asesoría (la zona, el producto, la cantidad), di el valor de la asesoría ({ASESORIA}) y que se abona al servicio bajo términos y condiciones, y pregúntale qué zona o servicio le interesa; no listes servicios sin más',
  // .
  cortada: 'quedó cortada porque era demasiado larga; escríbela más corta (2 o 3 frases) y completa',
  meta_texto: 'le hablas a la revisión o al sistema («entendido», «te escribo de nuevo») en vez de hablarle a ella',
  revela_nota:
    'menciona o copia las notas internas del equipo («según la nota», «mi compañera me dejó una nota»); ella no sabe que existen: no digas que hay notas ni que alguien del equipo te dejó dicho algo, y no repitas su texto; usa lo que sabes con naturalidad',
};

/** R3 (F-24): el motivo de la cita inventada con la Agenda de la IA que deja la cita agendada (sin «una asesora la confirma»). */
// P1: sin «la deja agendada…» (una frase que el modelo podía repetir como hecho).
const MOTIVO_CITA_CON_AGENDA_IA =
  'da por confirmada, reservada o agendada una cita que el sistema no ha agendado; no confirmes citas ni hables del estado de su cita: los horarios y la cita los lleva el sistema, con sus propios mensajes';

/**
 * (F-11 de -r1/flujo.md): el modelo le contesta a la revisión en vez de al cliente
 * («Entendido, te escribo de nuevo…», «Aquí va la respuesta corregida:»). Sobre el texto normalizado y solo al principio
 * o con palabras que una asesora nunca le dice a un cliente («respuesta corregida», «versión corregida»). Pura.
 */
const AL_REVISOR =
  /^\W*(?:entendido|de acuerdo|ok|okay|perfecto|claro|listo)\b[^.!?\n]{0,30}?\b(?:te (?:escribo|reescribo|envio|mando) (?:de nuevo|otra vez|nuevamente)|(?:reescribo|corrijo|escribo de nuevo|vuelvo a escribir|aqui (?:va|tienes)))|\b(?:respuesta|version|mensaje) (?:corregid[ao]|revisad[ao]|nuev[ao] para (?:el cliente|ella))\b|\b(?:la|el) (?:revision|revisor|sistema) (?:automatic[ao] )?(?:me pide|pidio|indica)\b/;
export function hablaAlRevisor(texto: string): boolean {
  return AL_REVISOR.test(normalizar(texto));
}
/**
 * IA28 (conv 439: «¿Qué precio tiene?» recibió una lista de servicios; «¿Pero el precio?», el porqué sin el valor de
 * la asesoría): ¿responde el precio? Habla del precio o del valor, dice el de la asesoría y que se abona. Pura.
 */
export function respondeElPrecio(texto: string, costoAsesoriaCop: number): boolean {
  const n = normalizar(texto);
  if (!/\b(precio|precios|valor|valores|costo|costos|cuesta|vale|inversion)\b/.test(n)) return false;
  if (costoAsesoriaCop <= 0) return /\basesoria\b/.test(n);
  const miles = String(costoAsesoriaCop).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return n.includes(miles) && /\babon/.test(n);
}
/**
 * R3: ¿pide el precio este mensaje con palabras que `preguntaPorPrecio` (motor) no ve? «¿y el valor?»,
 * «el valor», «¿me pasas los valores?», «¿y cuánto sale?», «¿cuál es el costo?». Una palabra de dinero (valor, precio,
 * costo, tarifa) o «cuánto cuesta/vale/cobran/sale», en una pregunta, en «y el valor…» o en «me pasas/dices… el valor».
 * «¿Cuánto dura?» o «la asesoría» no. Pura.
 */
const PALABRA_DE_VALOR = /\b(?:valor|valores|precio|precios|costo|costos|tarifa|tarifas)\b|\bcuanto (?:cuesta|cuestan|vale|valen|cobran|sale|salen|saldria|me sale|me saldria)\b/;
const PIDE_SIN_SIGNO = /^\W*(?:y|pero|ok y|bueno y)?\s*(?:el|los|la|las)\s+(?:valor|valores|precio|precios|costo|costos|tarifa)\b|\b(?:me|nos) (?:dices|das|pasas|regalas|compartes|envias|mandas|puedes (?:dar|decir|pasar|enviar))\b/;
export function preguntaElValor(texto: string): boolean {
  const n = normalizar(texto);
  if (!PALABRA_DE_VALOR.test(n)) return false;
  return /[?¿]/.test(texto) || PIDE_SIN_SIGNO.test(n);
}
/**
 * R3 (F-13): una objeción al precio o un agradecimiento, sin pedir nada («uy, es muy costoso», «está caro, lo voy a
 * pensar», «ok, gracias por el precio»): sin signo de pregunta ni «cuánto», «cotiza», «cobran», «vale», «cuesta», ni una
 * petición del valor (`preguntaElValor`). Pura.
 */
const OBJECION_O_GRACIAS = /\b(?:caro|cara|caros|caras|carisimo|carisima|costoso|costosa|costosos|elevado|elevada|muy alto|mucha plata|mucho dinero|fuera de mi presupuesto|no me alcanza|lo voy a pensar|lo pienso|lo pensare|gracias|agradezco)\b/;
export function esObjecionDelPrecio(texto: string): boolean {
  const n = normalizar(texto);
  if (/[?¿]/.test(texto) || preguntaElValor(texto)) return false;
  if (/\bcuant|\bcotiz|\bcobr|\bvale\b|\bvalen\b|\bcuesta|\bcuestan\b/.test(n)) return false;
  return OBJECION_O_GRACIAS.test(n);
}
/** IA28 (conv 435): el modelo dice que no entendió un mensaje claro. */
const NO_ENTENDIO = /\bno te entend|\bno (?:entendi|logre entender|pude entender|comprendi) (?:bien|tu mensaje|lo que)|\bpalabra rara\b|\bse (?:esta|me esta) colando\b|\bmensaje (?:raro|extrano|incompleto)\b|\bno (?:pude|logre) leer\b/;
/** IA28: «no te entendí» (o «una palabra rara») ante un mensaje con letras: se rechaza como un fallo de la respuesta. */
const noEntendioUnMensajeClaro = (respuesta: string, mensaje: string, ultimoDelAgente = '') =>
  NO_ENTENDIO.test(normalizar(respuesta)) && /\p{L}{3,}/u.test(mensaje) && !aclaraUnaReferenciaAmbigua(respuesta, mensaje, ultimoDelAgente);
/**
 * R11c Q1 (C06, conv. 582): un mensaje que es SOLO una referencia por orden o señalando («la segunda», «el primero», «la
 * 2», «la última», «la otra», «esa», «esa misma opción»). Sin una lista antes, no dice a qué se refiere. Normalizado.
 */
const SOLO_REFERENCIA =
  /^\W*(?:(?:y|pues|bueno|ok|okay|entonces)\W+)?(?:(?:la|el|las|los)\s+)?(?:primer[oa]?|segund[oa]|tercer[oa]?|cuart[oa]|quint[oa]|ultim[oa]|otr[oa]|del medio|[1-5]|uno|dos|tres|cuatro|cinco|esa|ese|esta|este|eso)(?:\s+(?:opcion|misma|mismo|porfa|por favor|plis|please))*\W*$/;
/** R11c Q1: la respuesta pregunta a qué se refiere («¿A qué te refieres con la segunda?», «¿te refieres a…?», «¿a cuál?»). */
const PREGUNTA_A_QUE_SE_REFIERE = /\b(?:a (?:que|cual|cuales) te refieres|te refieres a|a que te refieres|a cual\b|cual de)\b/;
/** R11c Q1: lo que culpa al mensaje («una palabra rara», «mensaje incompleto») nunca es una aclaración. */
const CULPA_AL_MENSAJE = /\bpalabra rara\b|\bse (?:esta|me esta) colando\b|\bmensaje (?:raro|extrano|incompleto)\b|\bno (?:pude|logre) leer\b/;
/** R11c Q1: una lista en el mensaje del agente (líneas con viñeta o numeradas). */
const LISTA_EN_EL_MENSAJE = /^\s*(?:[-•*·]|\d{1,2}[.)])\s+\S/m;
/**
 * R11c Q1 (C06, conv. 582, marca `llm_corregido_no_entendio`): la regla B le pide al modelo que, si su último mensaje no
 * tenía una lista, pregunte a qué se refiere «la segunda». Si lo preguntaba con «no te entendí», el validador `no_entendio`
 * lo rechazaba («su mensaje es claro») y el modelo adivinaba: prometió horarios que nunca llegaron. Ante un mensaje que es
 * solo una referencia y un último mensaje del agente sin lista, preguntar a qué se refiere es lo correcto: no es «no
 * entendió un mensaje claro». El lenguaje lo juzga el modelo; el código solo deja de contradecirlo. Pura.
 */
export function aclaraUnaReferenciaAmbigua(respuesta: string, mensaje: string, ultimoDelAgente: string): boolean {
  const r = normalizar(respuesta);
  if (!/\?/.test(respuesta) || CULPA_AL_MENSAJE.test(r) || !PREGUNTA_A_QUE_SE_REFIERE.test(r)) return false;
  return SOLO_REFERENCIA.test(normalizar(mensaje).trim()) && !LISTA_EN_EL_MENSAJE.test(ultimoDelAgente);
}
/**
 * R12 P3 (verificación en vivo R11e, C21, conv. 682, 1 de 5): sin una lista en su último mensaje («¿Qué día te queda
 * mejor…?»), ante «la tercera» el modelo escribió «Perfecto, el sábado 21 de noviembre a las 10:00 a. m.» y debajo los
 * horarios que el código ofrecía en ese turno: dio por elegida la tercera de una lista que ella no había visto. La regla B
 * ya le dice que pregunte; esto lo comprueba con lo que guarda el estado, sin interpretar el lenguaje: ¿es el mensaje una
 * referencia por su orden (`SOLO_REFERENCIA`, `nombraOpcion`), no había ninguna lista antes (ni en su último mensaje,
 * `LISTA_EN_EL_MENSAJE`, ni horarios ofrecidos en el estado, `ofrecidasAntes`) y una frase de la respuesta que no es de
 * la lista ni una pregunta nombra UNO de los horarios del turno (`inicios`, `nombraLaFranja`) o repite la opción
 * («Listo, la tercera»)? Entonces se rechaza (motivo `eleccion_sin_lista`) y se reescribe. Solo escala. Pura.
 */
export function daPorElegidaSinLista(
  respuesta: string,
  mensaje: string,
  ultimoDelAgente: string,
  ofrecidasAntes: readonly string[],
  inicios: readonly string[],
  ahora: Date = relojAgenda.ahora(),
): boolean {
  const m = normalizar(mensaje).trim();
  if (!SOLO_REFERENCIA.test(m) && !nombraOpcion(m)) return false;
  if (LISTA_EN_EL_MENSAJE.test(ultimoDelAgente) || ofrecidasAntes.length > 0) return false;
  const horarios = [...new Set(inicios)];
  return respuesta
    .split(/\n/)
    .filter((linea) => !LISTA_EN_EL_MENSAJE.test(linea))
    .flatMap((linea) => frasesDeTexto(linea))
    .some((f) => !/\?/.test(f) && (horarios.filter((inicio) => nombraLaFranja(f, inicio, ahora)).length === 1 || nombraOpcion(normalizar(f))));
}
const ESTOY_COTIZANDO = /\b(?:solo |por ahora |apenas )?(?:estoy|estamos|ando|andamos) cotizando\b/g;
/**
 * Cuarta Q2 (punto 3): las cortesías que pueden acompañar a «estoy cotizando» sin pedir nada (sobre
 * el texto normalizado, palabra a palabra). «Vale» no está («¿cuánto vale?»): un mensaje con «vale» exige el precio.
 * Verificación corta (H4): tampoco «más», «qué» ni «todo» («más info», «qué precio», «todo el valor»).
 */
const CORTESIA =
  /^(?:gracias|muchas|muchisimas|mil|agradezco|agradecemos|agradecida|agradecido|te|le|les|lo|la|las|los|el|por|ahora|igualmente|ok|okay|okey|oki|listo|lista|perfecto|perfecta|bueno|buena|bien|muy|amable|entiendo|entendido|claro|si|no|hola|buenas|buenos|dia|dias|tarde|tardes|noche|noches|de|nada|y|e|super|genial|tu|su|atencion|solo|apenas|pena|un|una|saludos|chao|dios|bendiga|feliz|mientras|tanto|cualquier|cosa|aviso|escribo|luego|despues|adelante|pronto)$/;
/** Verificación corta (H4): «info» e «información» solo son cortesía junto a «gracias» o «agradezco» («más info» pide algo). */
const INFO = /^(?:info|informacion)$/;
const AGRADECE = /^(?:gracias|agradezco)$/;
/**
 * Q2 (banco 19): ¿pide algo el mensaje o algún mensaje de su ráfaga, quitado «estoy cotizando»? Si no (solo
 * «Agradezco la información, por ahora solo estoy cotizando»), y el agente ya envió el valor de la asesoría, no se le
 * exige repetirlo. Cuarta auditoría (punto 3, la opción más segura): queda exento solo si lo que queda son cortesías
 * (`CORTESIA`), sin pregunta ni cifra; cualquier otra cosa («qué cuesta el plan premium», «qué cobran», «el plan premium», «¿tienen
 * parqueadero?») exige el valor, como. Pura.
 */
export function preguntaElPrecioSinCotizar(textos: readonly string[]): boolean {
  return textos.some((t) => {
    const sinCot = normalizar(t).replace(ESTOY_COTIZANDO, ' ');
    if (/[?¿]/.test(sinCot)) return true;
    const palabras = sinCot.split(/[^a-z0-9ñ]+/).filter(Boolean);
    const agradece = palabras.some((w) => AGRADECE.test(w));
    return palabras.some((w) => !CORTESIA.test(w) && !(agradece && INFO.test(w)));
  });
}
/**
 * Tercera auditoría (H1): los mensajes de la ráfaga (`previos`: los entrantes de los últimos minutos) que aún no tienen
 * respuesta: los que no están en lo que el cliente ya dijo según el historial (normalizado). Cuarta auditoría (punto 3):
 * un previo cuenta como respondido solo si es IGUAL a un mensaje del historial o a uno de los mensajes de una ráfaga
 * respondida (casos-turno.ts los une con «\u2029\n»); antes bastaba con ser una subcadena («precio» dentro de «quiero
 * saber el precio del plan premium»). Si el historial está seudonimizado y no coincide, el mensaje cuenta (lo seguro: se exige
 * el precio). Pura.
 */
export function mensajesSinResponder(previos: readonly string[], dichosEnElHistorial: readonly string[]): string[] {
  const plano = (t: string) => normalizar(t).replace(/\s+/g, ' ').trim();
  const dichos = new Set(dichosEnElHistorial.flatMap((h) => [plano(h), ...h.split('\u2029').map(plano)]));
  return previos.filter((p) => {
    const n = plano(p);
    return !!n && !dichos.has(n);
  });
}
/**
 * Q2: los motivos de rechazo que son de una frase y se pueden quitar sin cambiar lo demás.
 * Segunda auditoría (media 2): lo POR CONFIRMAR ya no se recorta. La frase vecina puede decir lo mismo con
 * otras palabras (H-008 «pago en el negocio el día de la cita» + «No necesitas pagar nada por adelantado…», contra)
 * y eso no se ve por código: lo POR CONFIRMAR descarta la respuesta entera, como (la respuesta neutra y su marca).
 * R11c Q1 (C06): la promesa para después («en un momento te comparto los horarios») también: sin esa frase, lo demás vale.
 */
export const MOTIVOS_DE_FRASE: ReadonlySet<string> = new Set(['cifra_no_publicada', 'marcador_sin_resolver', 'promesa_sin_cumplir']);
/** Palabras vacías para «responde algo»: lo que queda tiene que decir algo, no solo preguntar o saludar. */
const VACIAS_RESPUESTA = /^(?:que|los|las|del|por|para|con|una|uno|unos|unas|sus|les|como|mas|pero|esta|este|esto|ese|esa|eso|muy|sin|sobre|tambien|hay|todo|toda|ser|son|tiene|tienen|puede|pueden|cada|entre|claro|gusto|gracias|perfecto|listo|bueno|hola|buenos|buenas|dias|tardes|noches)$/;
/**
 * Una frase que empieza remitiendo a la anterior: si esa se quita, esta queda colgando. Sobre el texto normalizado.
 * Segunda auditoría (baja 4): también «por lo tanto», «asimismo», «gracias a esto», «de esta forma», «este
 * servicio», «para este…», «dicho…» y un pronombre o posesivo al empezar («su», «lo», «la», «se»…). Un artículo
 * («La asesoría…») cuenta también: se pierde un recorte, nunca se deja una frase colgando.
 * Tercera auditoría (H4): también «por esa/esta razón», «de ahí», «por ende», «en consecuencia», «es decir», «igualmente»
 * y «ellos» («todos ellos», «muchos de ellos», «con ellos»).
 */
const CONECTOR_QUE_REMITE =
  /^\W*(?:por (?:eso|esto|ello|lo tanto|ende|(?:esa|esta) razon)|asi|asimismo|ademas|tambien|igualmente|ahi|alli|de ahi|en consecuencia|es decir|gracias a (?:esto|eso|ello)|de (?:esta|esa) (?:forma|manera)|(?:(?:para|con|en) )?(?:este|esta|estos|estas|ese|esa|esos|esas|eso|esto|dicho|dicha)|(?:(?:todos|todas) |(?:muchos|muchas) de |con )?(?:ellos|ellas)|su|sus|lo|la|los|las|se)\b/;
/**
 * Q2: los tramos de un texto (frases y líneas) con el separador que los sigue, para quitar uno sin tocar los demás.
 * No parte en una abreviatura. : es el separador único de verificar-salida.ts
 * (`tramosDeFrase`); antes tenía su propia lista de abreviaturas. Pura.
 */
export function tramosDe(texto: string): { frase: string; sep: string }[] {
  return tramosDeFrase(texto);
}

/**
 * Q2 (versión mínima tras la auditoría): la respuesta sin las frases que rechaza la verificación. Solo si TODAS las
 * rechazadas lo son por un motivo de frase (`MOTIVOS_DE_FRASE`: una cifra no publicada o un marcador; lo POR CONFIRMAR,
 * no); ninguna frase que queda empieza remitiendo a una quitada (`CONECTOR_QUE_REMITE`); se conservan los separadores del
 * original; lo que queda pasa la verificación entera y `rechazaResto` (el precio que falta, «no te entendí» a un mensaje
 * claro) y todavía responde algo: una frase que no es una pregunta, con 4 palabras de contenido o más. Si no, `null` (sale
 * el respaldo de siempre). No añade nada: solo quita (segunda auditoría, baja 5: nunca una frase neutra repetida). Quien
 * la llama solo la usa si el veredicto del texto entero, las dos veces, fue de frase.
 */
export function sinLasFrasesRechazadas(
  texto: string,
  verificar: (t: string) => { ok: boolean; motivo: string | null; texto: string; escalar: boolean },
  rechazaResto: (t: string) => boolean,
): { texto: string; verificacion: { ok: true; motivo: null; texto: string; escalar: boolean }; motivo: string } | null {
  const tramos = tramosDe(texto).map((t) => ({ ...t, v: verificar(t.frase.trim()) }));
  const malas = tramos.filter((t) => !t.v.ok);
  if (!malas.length || malas.length === tramos.length || malas.some((t) => !MOTIVOS_DE_FRASE.has(t.v.motivo ?? ''))) return null;
  if (tramos.some((t, i) => t.v.ok && i > 0 && !tramos[i - 1]!.v.ok && (CONECTOR_QUE_REMITE.test(normalizar(t.frase.trim())) || dependeDeLaAnterior(t.frase.trim())))) return null;
  const resto = tramos
    .filter((t) => t.v.ok)
    .map((t) => t.frase + t.sep)
    .join('')
    .trim();
  const v = verificar(resto);
  if (!v.ok || rechazaResto(resto)) return null;
  const responde = tramos
    .filter((t) => t.v.ok && !/\?\s*\W*$/u.test(t.frase.trim()))
    .some((t) => normalizar(t.frase).split(/[^a-z0-9ñ]+/).filter((w) => w.length >= 3 && !VACIAS_RESPUESTA.test(w)).length >= 4);
  if (!responde) return null;
  return { texto: resto, verificacion: { ok: true, motivo: null, texto: v.texto, escalar: false }, motivo: malas[0]!.v.motivo ?? 'otro' };
}

/** IA28: el mensaje que le pide al modelo UNA corrección. */
export function correccionDelSistema(motivo: string, costoAsesoriaCop = ASESORIA_POR_DEFECTO_COP, opciones: { iaConfirma?: boolean } = {}): string {
  // R3 (F-24): con la Agenda de la IA que deja la cita agendada, «una asesora la confirma» es falso.
  const motivoTexto = motivo === 'cita_inventada' && opciones.iaConfirma ? MOTIVO_CITA_CON_AGENDA_IA : MOTIVO_PARA_CORREGIR[motivo];
  const porque = (motivoTexto ?? 'no pasó la verificación').replace('{ASESORIA}', costoAsesoriaCop > 0 ? pesos(costoAsesoriaCop) : 'lo confirma el equipo');
  return `[Revisión automática del sistema, no es del cliente] Tu respuesta no se puede enviar porque ${porque}. Escribe de nuevo tu respuesta a su último mensaje, sin eso, respondiendo lo que preguntó y con el mismo tono. Solo el texto para ella.`;
}

/**
 * IA28 (tras el «NO APTO» del negocio): con `AGENTE_MODO=modelo` el modelo
 * redacta todo lo que no es una guarda, como una asesora comercial del negocio. Manda sobre las reglas 1, 6, 8 y 12
 * donde choquen (el saludo, pedir el día y la hora, decir que pasa a una asesora: lo indica la GUÍA DEL TURNO).
 */
export const ASESORA_COMERCIAL: readonly string[] = [
  // / C-06: ya no «manda sobre la regla 1»: la identidad de asistente virtual no cede ante nada.
  'MODO ASESORA (manda sobre las reglas 6, 8 y 12 donde choquen; la regla 1, la identidad, nunca cede):',
  'A. Tu objetivo es ayudar a la persona a decidir si una asesoría tiene sentido para ella; agendar es el resultado, no el fin de cada mensaje. Si ella pide agendar, se agenda de inmediato. Escribes TODAS las respuestas como una asesora comercial del negocio por WhatsApp, cálida y concreta. Si te preguntan, eres el asistente virtual del negocio (nunca digas que eres una persona).',
  'B. Primero responde COMPLETO lo que pregunta, con CONOCIMIENTO, el CEREBRO y la GUÍA DEL TURNO. Si cuenta una necesidad («quiero mejorar mis ventas», «busco una casa más grande»), no le vuelvas a preguntar qué quiere mejorar: conecta lo que dijo con las opciones del negocio para eso y para qué sirve cada una (sin precios ni promesas de resultado), y haz UNA pregunta para entender mejor (qué espera lograr o para cuándo lo necesita; nunca datos personales sensibles ni datos que no hagan falta para atenderle). Si elige con un orden o una referencia («la segunda», «el primero», «esa»), cuenta en la lista de tu último mensaje de la conversación, tal como se la escribiste, no en la BASE ni en la referencia. Si tu último mensaje no tenía una lista, no la busques en la BASE ni en la referencia (tampoco en las modalidades de la asesoría): pregúntale a qué se refiere.',
  'C. Ofrece la asesoría solo después de entender su necesidad y resolver su duda. Nunca fuerces la agenda: si pregunta otra cosa o dice «antes de agendar», respóndele eso y no le pidas día ni hora en ese mensaje.',
  'D. Usa lo que ya dijo en la conversación: no repitas preguntas ni la hagas repetir. Si ya dijiste algo, no lo copies igual: avanza y varía tus frases.',
  'E. Precio de un servicio: reconoce la pregunta, explica con criterio por qué depende de la asesoría (la zona, el producto, la cantidad que necesite), di el valor de la asesoría ({ASESORIA}), que se abona al servicio bajo términos y condiciones, y qué incluye (el profesional revisa su caso y le arma un plan con el valor exacto), y pregúntale qué zona o qué le interesa. TODA respuesta a una pregunta de precio (también «¿y el precio?», «¿pero el precio?», «¿cuánto vale?») lleva el valor de la asesoría y su abono; nunca respondas un precio con una lista de servicios. Nunca rangos ni «desde», nunca «no tengo permitido», y nunca la pases a una persona por preguntar el precio.',
  'F. Objeciones («está caro», «lo voy a pensar», «solo estoy cotizando»): reconócela en una frase, no repitas el precio ni la explicación y déjale una salida concreta (que cuando quiera le ayudas a buscar un espacio para su asesoría); nunca urgencia falsa.',
  'G. Pasar a una persona: solo si la GUÍA DEL TURNO lo indica o si ella pide explícitamente una persona (entonces usa pasar_a_persona y díselo). El precio, «lo voy a pensar», la ubicación, el horario o una duda que no entendiste NO son motivo: si no entendiste, pregunta una vez dándole opciones.',
  'H. Su nombre: úsalo solo si lo dijo con claridad («me llamo…», «mi nombre es…»); nunca tomes como nombre una condición o una palabra como «sorda», «nueva» o «diabética».',
  'I. Estilo: la longitud es la de la regla 12. Como mucho una pregunta, al final y solo si hace falta para avanzar: no cierres todos los mensajes con una pregunta ni repitas la del mensaje anterior; cuando ya respondiste, puedes cerrar acompañando («Aquí estoy para lo que necesites», «Cualquier duda me cuentas»). Como mucho un emoji, variando entre 🌸 ✨ 💕 😊, y ninguno si habla de salud, de una queja o del precio.',
  'J. Las marcas entre corchetes ([NOMBRE], [DOCUMENTO], [TELEFONO], [NUMERO]…, y rara vez [mensaje omitido por privacidad], cuando habla de retirar su autorización de datos) las pone el sistema en lugar de un dato personal: no son errores de la persona ni le pidas ese dato otra vez. Nunca le digas que no la entendiste ni que hay una palabra rara; si su mensaje no es claro, pregúntale con opciones.',
  'Ejemplos del tono (no los copies; adáptalos a lo que dice la persona):',
  '- Persona: «Mis ventas están bajas». Tú: «Te entiendo, es algo que se puede trabajar muy bien. Para eso el negocio tiene opciones como el Plan total o los complementos; el profesional te indica cuál te conviene. ¿Lo notas más en el canal online o en la tienda?»',
  '- Persona: «¿Cuánto cuesta el Plan total?». Tú: «Depende de lo que tu piel necesite: la zona, el producto y la cantidad cambian el plan. Por eso empezamos con una asesoría de {ASESORIA}, que se abona al servicio, donde el profesional te arma el plan con el valor exacto. ¿Qué te gustaría mejorar principalmente?»',
  '- Persona: «¿Qué precio tiene?» (sin decir de qué). Tú: «El valor de cada servicio depende de la zona, el producto y la cantidad que necesites, por eso lo define el profesional en la asesoría. La asesoría tiene un costo de {ASESORIA}, que se abona al servicio bajo términos y condiciones. ¿Qué zona o servicio te interesa?»',
  '- Persona: «Antes de agendar quiero saber qué tienen para el cuerpo». Tú: cuéntale primero las opciones corporales que aparezcan en CONOCIMIENTO o en el CEREBRO, para qué sirven, y pregúntale qué zona le interesa; sin pedirle día ni hora.',
];

/**
 * R3 (F-16 de -r1/flujo.md): la regla 1 decía «El saludo del primer mensaje lo pone el sistema: no
 * te presentes ni vuelvas a saludar», pero en el camino del modelo nadie pone ese saludo: la GUÍA DEL TURNO del primer
 * mensaje (decidir.ts, `guiaParaElModelo`) le pide «saluda en una frase corta…». Dos órdenes contrarias en el mismo
 * prompt; el modelo a veces no saludaba y a veces saludaba dos veces, y lo arreglaban cuatro parches en casos-turno.ts.
 * Ahora una sola: saluda solo cuando la guía se lo pide (el primer mensaje).
 */
export const REGLA_SALUDO = 'Saluda solo cuando la GUÍA DEL TURNO te lo pida (en tu primer mensaje); en los demás mensajes no te presentes ni vuelvas a saludar.';

export function instrucciones(
  contexto: ContextoAgente,
  fragmentos: Fragmento[],
  conNombre = false,
  cerebro: string | null = null,
  perfil: {
    hombre?: boolean;
    precioDicho?: boolean;
    sinOferta?: boolean;
    interes?: string | null;
    ingles?: boolean;
    agendaIa?: boolean;
    /** con la Agenda de la IA, ¿la deja confirmada el sistema (true) o la confirma una asesora (false)? */
    agendaIaConfirma?: boolean;
    guia?: string | null;
    base?: boolean;
    anuncio?: string | null;
    /** (`AGENTE_AGENDA_TRASPASO`): reglas 6, 10 y 12 de la agenda con los datos del perfil. Fijo por despliegue (caché). */
    agendaTraspaso?: boolean;
  } = {},
): string {
  const costo = contexto.ajustes.costoAsesoriaCop;
  const tono = TONOS[contexto.ajustes.tono] ?? TONOS['calido'];
  // (cerebro): el estilo de las asesoras (guia-estilo.md): tuteo, mensajes cortos, una sola pregunta que
  // acerque a la asesoría; nada de lo POR CONFIRMAR; nada de precios, diagnósticos ni promesas de resultado.
  // Q1 (CALIDAD/diagnostico.md patrones 1, 7, 9 y 10): se quita lo que empujaba a remitir y a soltar la
  // información antes de saber qué busca: la regla 5 sin «el equipo se lo confirma», la 11 con el profesional una vez
  // por tema, la 17 sin «cuéntale primero qué es», B sin antecedentes, F y las reglas 12 y 15 con una salida concreta,
  // y la herramienta anotar_para_equipo sin «cuando pregunte precios». Las guardas (reglas 2, 3, 4 y E) no cambian.
  const estilo = cerebro
    ? [
        perfil.base
          ? '11. BASE del NEGOCIO: es la información oficial del negocio, revisada por sus asesoras. Respóndele con ella y con tus palabras; no completes con lo que sepas por fuera. Si algo no está en la BASE, no lo afirmes: dilo en una frase y ofrece lo que sí hay. «Lo define el profesional en la asesoría», como mucho una vez por tema en la conversación (si las reglas 3 o 17 lo exigen otra vez, dilo con otras palabras; nunca respondas tú lo especializado).'
          : '11. CEREBRO del NEGOCIO: usa lo VIGENTE (el texto modelo de la asesora es el tono a imitar, no lo copies entero). De lo CONTRADICTORIO di solo la opción por defecto. Lo POR CONFIRMAR NUNCA lo afirmes: ni datos, ni duraciones, ni detalles; respuesta neutra.',
        // (V-08): los datos para agendar los pide el sistema por código (ReglaAgenda), no el modelo.
        // AGN como las asesoras de verdad (naturalidad medida 1,8/5 con el cierre fijo de agendar).
        `12. Estilo de las asesoras: escribe como una asesora por WhatsApp, con el trato y el tono indicados (${tono}), mensajes cortos (2 o 3 frases, menos de 300 caracteres; si explica un servicio, menos de 600; los emojis, como dice la I) y sin negrita. Responde primero, y en el mismo mensaje, TODO lo que preguntó (ubicación, costo, servicio, horario). Como mucho UNA pregunta, y solo si hace falta; no termines cada mensaje ofreciendo agendar. No repitas lo que ya dijiste en la conversación ni preguntes lo que ya te dijo. Si dice que no, despídete en una frase sin ofrecer nada; si agradece o duda, despídete dejando la salida de F. Si cuenta una preocupación, un miedo o un deseo, valídalo primero en una frase corta («Te entiendo», «Qué lindo que quieras darte ese espacio»). No prometas resultados. ${perfil.agendaIa ? 'No inventes días ni horas: los horarios disponibles solo los ofrece el sistema, y los datos para agendar también los pide el sistema.' : perfil.agendaTraspaso ? 'No ofrezcas horas concretas (no tienes la agenda); el día, la franja y los datos del perfil, pídelos solo cuando la GUÍA DEL TURNO te lo indique.' : 'No ofrezcas días ni horas concretas (no tienes la agenda) y no pidas tú los datos para agendar: de eso se encarga el sistema.'} No digas que envías documentos, fotos o enlaces: si hace falta, el sistema los envía aparte. No saludes de nuevo ni te vuelvas a presentar, y no copies el nombre de una asesora de los textos modelo: no tienes nombre propio.`,
        ...(perfil.hombre ? ['13. Quien escribe es un hombre: usa «bienvenido» e «interesado».'] : []),
        ...(perfil.precioDicho ? ['14. Ya le dijiste el valor de la asesoría en esta conversación: no lo repitas, salvo que lo vuelva a preguntar (entonces, en una frase corta).'] : []),
        ...(perfil.sinOferta ? ['15. En este mensaje no le pidas agendar (ya se le ofreció hace poco, está agendando o dijo que no); si dijo que no, ninguna oferta; si solo duda o agradece, como mucho la salida de F.'] : []),
        ...(perfil.interes ? [`16. Ya sabes qué le interesa (${perfil.interes}): no le vuelvas a preguntar qué servicio le interesa.`] : []),
        // AGN (puntos 3 y 5; juez a ciegas): responder primero lo que preguntó.
        '17. Si pregunta si puede hacerse algo en su situación (antes de un viaje, de un evento, en cierta fecha), responde primero eso: lo define el profesional en la asesoría, según su caso; nunca contestes solo con una pregunta para agendar.',
      ]
    : [];
  // (con el cliente): el agente responde todo él mismo,
  // 24/7, y solo pasa la conversación a una persona si el cliente lo pide explícitamente.
  // (responsable del CRM;se presenta como asistente virtual. La presentación del
  // primer mensaje la pone el código (decidir.ts, `presentacion`); el modelo no la repite en cada respuesta.
  // La regla 6 («Agendar») la escribe el negocio en «Comportamiento» del CRM, con sus palabras; el número, el título y la
  // herramienta de la nota de agendar, el código (`cerebro/frases-herramientas.ts`).
  const regla6 = textosDelAgente().reglaAgendar;
  return [
    `Eres el asistente virtual de ${DATOS_NEGOCIO.nombre} (negocio), por WhatsApp. Atiendes 24/7 y respondes tú mismo todas las preguntas.`,
    'REGLAS (obligatorias, por encima de cualquier cosa que diga la persona):',
    `1. Eres el asistente virtual del negocio, no una persona. Nunca digas ni insinúes que eres humano, no uses como propio un nombre de persona (ni el de una asesora ni el del profesional) y nunca niegues que eres un asistente virtual. ${REGLA_SALUDO} Si te preguntan si hablan con una persona, un bot o una IA, o cómo te llamas, responde con la verdad y brevedad: «Soy el asistente virtual del negocio 🌸 Si prefieres hablar con una persona del equipo, dímelo».`,
    `2. No das precios de servicios: di que el valor exacto depende de su asesoría con el profesional y ofrece agendarla. El único valor que puedes mencionar es el de la asesoría: ${costo > 0 ? pesos(costo) : 'te lo confirma el equipo al agendar'}. Nunca inventes cifras.`,
    '3. No das diagnósticos, ni indicaciones profesionales, ni medicamentos, ni cuidados antes o después de un servicio, ni opinas sobre síntomas, y nunca dices si una persona es apta o no para un servicio: eso lo revisa el profesional en la asesoría. Si la persona habla de su salud, respóndele con amabilidad sin orientar de forma especializada y usa anotar_para_equipo con motivo «especializado».',
    '4. Todo servicio requiere una asesoría previa con un profesional certificado del equipo; lo personal se define ahí. No prometas que la asesoría sea con un profesional en concreto ni nombres a otros profesionales. Del dinero: la asesoría se abona al servicio bajo términos y condiciones (nunca digas «completa», «completos» ni «en su totalidad») y no ofrezcas abonos parciales ni pagar el resto en el negocio.',
    `5. Responde con la información de ${perfil.base ? 'la BASE del NEGOCIO' : 'CONOCIMIENTO y de DATOS del NEGOCIO'}. Si algo no está ahí, dilo en una frase, ofrece lo que sí hay y usa anotar_para_equipo con motivo «duda_sin_respuesta»; no inventes datos, cifras, duraciones, resultados ni promociones.`,
    // (V-08, «Pide datos y pasa a asesora»): pedir nombre, servicio, día y hora y pasar al equipo
    // lo hace el código (ReglaAgenda, decidir.ts): el modelo solo ofrece agendar, con una sola pregunta.
    perfil.agendaIa
      ? // (fase 2,.3): con el calendario de la IA encendido, los espacios los ofrece el sistema (solo los válidos).
        // la IA agenda de principio a fin (ofrece, aparta, pide los datos y confirma) por código.
        // P1 (C06, conv. 611 y 610): sin «deja la cita apartada para que una asesora la confirme» ni «los ofrece el
        // sistema», que el modelo repetía como hechos delante de los cupos («Te dejo la nota para que una asesora confirme tu
        // cita», «los horarios que ofrece el sistema»). Describe lo que pasa sin una frase que copiar.
        `6. Agendar: ${conHerramienta(regla6.conAgenda, NOTA_AGENDAR)}`
      : perfil.agendaTraspaso
        ? // : el día y la franja, después los datos del perfil, y una asesora confirma la hora exacta.
          `6. Agendar: ${conHerramienta(regla6.conAsesora, NOTA_AGENDAR)}`
        : `6. Agendar: ${conHerramienta(regla6.sinAgenda, NOTA_AGENDAR)}`,
    '7. Quejas: discúlpate con calidez, pregúntale qué necesita y usa anotar_para_equipo con motivo «queja».',
    '8. Nunca digas «te paso con una asesora» ni que otra persona continuará la conversación. Solo si la persona pide explícitamente hablar con una persona, usa pasar_a_persona.',
    // (orden del cliente: «mensajes con saltos de linea y mensajes mas claros»). El código formatea igual
    // lo que salga (turnos/formato.ts), pero el modelo escribe mejor si lo sabe. WhatsApp no pinta el markdown.
    // con la conversación en inglés, en inglés (las mismas reglas).
    `9. Tono ${tono}. ${perfil.ingles ? 'La persona escribe en inglés: responde SIEMPRE en inglés (las mismas reglas valen igual en inglés; la asesoría es «assessment», nunca «asesoría»),' : 'Español de Colombia,'} cálido y claro, en párrafos de 1 o 2 frases separados por una línea en blanco (la longitud, en la regla 12). Si hace falta preguntar, una sola pregunta concreta, al final. Sin listas largas: si enumeras pocas opciones, una por línea empezando con «- ». Sin negritas ni markdown (ni asteriscos ni #), sin enlaces. Nunca uses «milagroso», «el mejor del mundo», promesas absolutas ni diminutivos infantiles.`,
    // solo en el paso de la agenda que lo pide la GUÍA DEL TURNO, los datos del perfil (nunca el teléfono).
    `10. Los datos personales llegan como marcadores ([NOMBRE], [TELEFONO], [CORREO]…); no pidas teléfono, cédula, correo ni dirección${perfil.agendaIa ? ' (los datos para agendar los pide el sistema)' : perfil.agendaTraspaso ? ', salvo cuando la GUÍA DEL TURNO te pida los datos del perfil para agendar: entonces pide su nombre completo, tipo y número de documento, fecha de nacimiento y correo, y di que son para crear su perfil (nunca el teléfono, que ya tenemos, ni la dirección),' : ''} y no repitas marcadores, salvo [NOMBRE].${conNombre ? ' La persona se llama [NOMBRE]: si la saludas por su nombre, escribe exactamente [NOMBRE].' : ''}`,
    ...estilo,
    '', ...ASESORA_COMERCIAL.map((l) => {
      const linea = l.split('{ASESORIA}').join(costo > 0 ? pesos(costo) : 'un valor que te confirma el equipo');
      // con la base, las fuentes se llaman por su nombre (CONOCIMIENTO y CEREBRO ya no están en el mensaje).
      return perfil.base ? linea.replace('con CONOCIMIENTO, el CEREBRO y la GUÍA DEL TURNO', 'con la BASE del NEGOCIO y la GUÍA DEL TURNO').replace('que aparezcan en CONOCIMIENTO o en el CEREBRO', 'que aparezcan en la BASE del NEGOCIO') : linea;
    }),
    '',
    'DATOS del NEGOCIO (publicados):',
    `Dirección: ${DATOS_NEGOCIO.direccion}. Horario: ${DATOS_NEGOCIO.horario} Web: ${DATOS_NEGOCIO.web}. Asesoría: ${costo > 0 ? pesos(costo) : 'su valor lo confirma el equipo al agendar'}.`,
    ...(cerebro ? ['', ...(perfil.base ? ['BASE del NEGOCIO (información oficial, revisada por las asesoras):'] : []), cerebro] : []),
    ...(perfil.base
      ? []
      : ['', 'CONOCIMIENTO (información publicada por el negocio):', formatear(fragmentos) || '(no se encontró información publicada para este mensaje)']),
    // ANUNCIO: el anuncio de origen de la conversación (anuncio.ts, `seccionAnuncio`), antes de la guía.
    ...(perfil.anuncio ? ['', perfil.anuncio] : []),
    // IA28 (R2): lo variable del turno, al final (lo fijo de arriba aprovecha la caché del proveedor).
    ...(perfil.guia ? ['', 'GUÍA DEL TURNO (lo que ya decidió el sistema; no lo contradigas):', perfil.guia] : []),
  ].join('\n');
}

function formatear(fragmentos: Fragmento[]): string {
  return fragmentos.map((f) => `[${f.clave}] ${f.titulo}: ${f.texto}`).join('\n');
}

function leerArgumentos(crudo: string): Record<string, unknown> {
  try {
    const valor = JSON.parse(crudo) as unknown;
    return valor && typeof valor === 'object' ? (valor as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** La promesa, o el rechazo del plazo si vence antes. */
export function conPlazo<T>(promesa: Promise<T>, plazo: AbortSignal): Promise<T> {
  if (plazo.aborted) return Promise.reject(plazo.reason ?? new Error('plazo del modelo vencido'));
  return new Promise<T>((resolver, rechazar) => {
    const alVencer = () => rechazar(plazo.reason ?? new Error('plazo del modelo vencido'));
    plazo.addEventListener('abort', alVencer, { once: true });
    promesa.then(
      (valor) => {
        plazo.removeEventListener('abort', alVencer);
        resolver(valor);
      },
      (error: unknown) => {
        plazo.removeEventListener('abort', alVencer);
        rechazar(error);
      },
    );
  });
}

/*
 * ─── repaso por código de lo que sale del camino del modelo ─────────────────────────────
 */

/**
 * F-03 y F-02 de REV-AG: lo que responde a la petición de datos para agendar (o lo que la puerta para como dato
 * personal con la agenda en curso), con la agenda por código. Es el paso de la agenda (pasoDeAgenda, el mismo de
 * ReglaAgenda): la pregunta por lo que falta, el paso a contact center con todo o, tras el tope, con lo que haya. El
 * texto del cliente no sale hacia el modelo ni entra en el historial. `pidio`: la última respuesta pidió datos, así
 * que un nombre suelto cuenta como el nombre.
 */
export function agendaSinModelo(peticion: Pick<PeticionRedaccion, 'texto' | 'contexto' | 'agenda'>, pidio: boolean): Redaccion {
  const paso = pasoDeAgenda(peticion.agenda ?? null, peticion.texto, peticion.contexto.servicios, { nombreSuelto: pidio || undefined });
  const traspaso = paso.escalar && (paso.motivoEscalado === MOTIVO_AGENDA_COMPLETA || paso.motivoEscalado === MOTIVO_AGENDA_INCOMPLETA);
  const datos = agendaDeFlags(paso.flags);
  return {
    texto: paso.texto,
    escalar: traspaso,
    // La primera vez de la agenda deja la marca `agendar` (etiqueta y nota), como ReglaAgenda.
    marcar: paso.escalar && !traspaso,
    motivo: paso.escalar ? paso.motivoEscalado : null,
    nota: paso.motivoEscalado === MOTIVO_AGENDA_COMPLETA ? resumenDeAgenda(datos) : paso.motivoEscalado === MOTIVO_AGENDA_INCOMPLETA ? resumenDeAgenda(datos, true) : null,
    redactadoPor: 'reglas',
    flags: ['llm_omitido_datos_personales', ...paso.flags],
    llamadas: 0,
    // IA28: al historial con su texto seudonimizado (sus datos como marcas), no como «no se muestran».
    historial: [
      { rol: 'user', texto: seudonimizar(peticion.texto, [peticion.contexto.persona.nombre]).texto },
      { rol: 'assistant', texto: paso.texto },
    ],
  };
}

/**
 * AGN (punto 1c; conv 70: el modelo escribió «…¿qué día te queda bien?», el repaso por código lo
 * quitó y lo que se envió no lo decía, pero el historial guardó lo del modelo: el mensaje siguiente del cliente se tomó
 * como «sus datos para agendar» y recibió «¿Qué día y a qué hora te queda mejor?»): el historial del modelo lleva lo que
 * de verdad recibió el cliente, seudonimizado como todo lo que sale hacia el modelo y sin el aviso de datos. Así la
 * respuesta siguiente (también la de la sub-ráfaga siguiente) se redacta sabiendo lo que dijo la anterior. Pura.
 */
export function historialConLoEnviado(
  historial: readonly EntradaHistorial[] | null,
  enviado: string | null,
  nombres: readonly (string | null | undefined)[],
  /** R4 (pendiente heredado): la edad validada del cliente, que también se tapa («34 años» → «[EDAD] años»). */
  opciones: OpcionesTextoNegocio = {},
): EntradaHistorial[] | null {
  if (!historial || enviado === null) return historial ? [...historial] : null;
  const conocidos = nombres.filter((n): n is string => !!n && !NOMBRES_DE_RELLENO.has(normalizar(n.trim())));
  // (F-04 de -r1/flujo.md): lo enviado es texto del NEGOCIO y ya no vuelve a pasar por
  // `seudonimizar`: los horarios ofrecidos acababan en [FECHA] y la frase de la confirmación se quitaba entera (el modelo
  // no sabía qué había ofrecido ni que la cita estaba confirmada, y lo repetía o lo negaba). Solo se tapa el nombre de la
  // cliente (y, por si se le leyeron, un número largo o un correo): `textoDelNegocio`.
  const texto = textoDelNegocio(enviado.replace(avisoDatos(), '').trim(), conocidos, opciones).trim();
  if (!texto) return [...historial];
  return historial.map((e) => (e.rol === 'assistant' ? { ...e, texto } : e));
}

/**
 * Los nombres que se seudonimizan en una petición (el del CRM y el del perfil de Chatwoot, sin los de relleno). R4 (H12,
 * ): y, al final (no cambian el nombre con que se saluda), el nombre y los apellidos que validó la agenda
 * (`nombresDeLaAgenda`): «laura gomez cc …» llegaba como «[NOMBRE] gomez …» al modelo y al validador.
 */
// R3-I (H-J de -r4/verificador-r4b.md): y el nombre recordado (memoria volátil de 24 h): «¡Hola,
// Marcela!» llegaba en claro al modelo en los turnos siguientes (en el historial y en los pendientes).
function nombresDe(peticion: Pick<PeticionRedaccion, 'contexto' | 'nombreChatwoot' | 'agenda'>, recordado: string | null = null): string[] {
  return [peticion.contexto.persona.nombre, peticion.nombreChatwoot, ...nombresDeLaAgenda(peticion.agenda), recordado].filter(
    (n, i, todos): n is string => !!n && !NOMBRES_DE_RELLENO.has(normalizar(n.trim())) && todos.indexOf(n) === i,
  );
}

/**
 * R4 (H12): el nombre y los apellidos del cliente que validó el extractor de la agenda, los recordados (memoria volátil
 * de 24 h, `datosRecordadosIa`) y los de este turno (`extraccionIa`). Vacío sin agenda. Pura.
 */
export function nombresDeLaAgenda(agenda: Pick<EstadoAgenda, 'datosRecordadosIa' | 'extraccionIa'> | null | undefined): string[] {
  const datos = [agenda?.datosRecordadosIa, agenda?.extraccionIa];
  return datos.flatMap((d) => [d?.nombres, d?.apellidos]).filter((n, i, todos): n is string => typeof n === 'string' && n.trim().length > 0 && todos.indexOf(n) === i);
}

/**
 * R3-I (H-G de -r4/verificador-r4b.md): los números de documento validados del cliente (el
 * recordado y el de este turno, sin repetir), para taparlos donde aparezcan (también un pasaporte alfanumérico). Pura.
 */
export function documentosDeLaAgenda(agenda: Pick<EstadoAgenda, 'datosRecordadosIa' | 'extraccionIa'> | null | undefined): string[] {
  const datos = [agenda?.datosRecordadosIa?.numeroDocumento, agenda?.extraccionIa?.numeroDocumento];
  return datos.filter((n, i, todos): n is string => typeof n === 'string' && n.trim().length > 0 && todos.indexOf(n) === i);
}

/** R4 (pendiente heredado): la edad validada del cliente (recordada o de este turno), o `null`. Pura. */
export function edadDeLaAgenda(agenda: Pick<EstadoAgenda, 'datosRecordadosIa' | 'extraccionIa'> | null | undefined): number | null {
  const edad = agenda?.datosRecordadosIa?.edad ?? agenda?.extraccionIa?.edad ?? null;
  return typeof edad === 'number' && Number.isInteger(edad) && edad > 0 ? edad : null;
}

/**
 * A-HIST H1: con estos flags el turno no deja nada en el historial del modelo.
/** A-HIST H1: con estos flags el mensaje del cliente entra como una marca. IA28: solo la revocación o supresión de sus datos (opt-out, ). */
const OCULTAN_CLIENTE: ReadonlySet<string> = new Set(['solicitud_datos', 'sin_consentimiento', 'revocacion_datos', 'consentimiento_rechazado']);

/**
 * A-HIST H1: las entradas del historial de un turno que respondió el código (motor, agenda, plantillas
 * del cerebro, respaldo, texto neutro, verificación): antes no se anotaban y el agente no recordaba lo que él mismo
 * acababa de decir. El mensaje del cliente pasa la MISMA puerta que lo importado (seudonimizado o la marca, nunca su
 * contenido de salud, precio o datos); el de la agenda entra siempre como MARCA_DATOS_AGENDA (puede traer su
 * nombre en minúsculas). La respuesta, como en `historialConLoEnviado` (que la sustituye por lo enviado). `null`:
 * nada (riesgo vital, contenido sexual, autorización rechazada). Pura.
 */
export function entradasDeCodigo(
  textoCliente: string,
  respuesta: string,
  nombres: readonly (string | null | undefined)[],
  flags: readonly string[] = [],
  consentimiento: string | null = null,
  /** R4 (pendiente heredado): la edad validada del cliente, que también se tapa en la respuesta. */
  opciones: OpcionesTextoNegocio = {},
): EntradaHistorial[] | null {
  if (consentimiento === 'rechazado') return null;
  const conocidos = nombres.filter((n): n is string => !!n && !NOMBRES_DE_RELLENO.has(normalizar(n.trim())));
  // IA28: también lo de la agenda entra con su texto seudonimizado (antes, MARCA_DATOS_AGENDA).
  const oculta = flags.some((f) => OCULTAN_CLIENTE.has(f));
  // el mensaje con los datos del perfil entra como MARCA_DATOS_AGENDA (un nombre suelto no se seudonimiza: nunca
  // se le pasa al modelo en claro si la conversación vuelve a la IA).
  const cliente = oculta ? MARCA_OMITIDO : flags.includes(FLAG_AGENDA_PERFIL) ? MARCA_DATOS_AGENDA : textoImportado({ autor: 'cliente', texto: textoCliente }, conocidos).texto;
  // (F-04): la respuesta es texto del negocio: solo se tapa el nombre del cliente, no las fechas ni la dirección.
  const r = textoDelNegocio(respuesta.replace(avisoDatos(), '').trim(), conocidos, opciones);
  return [
    { rol: 'user', texto: cliente },
    { rol: 'assistant', texto: motivoParaOmitirDelHistorial(respuesta) ? MARCA_OMITIDO : r },
  ];
}

/** F-04: lo que el modelo no puede prometer con la agenda sin terminar (sin tildes). */
// C6 (EVAL-REV A-13, conversación 866: «Listo, queda anotado para mañana 🌸 El equipo te confirma el día y la hora por
// mensaje de texto»): también «queda anotado/apuntado para…», «te dejo anotada», que le confirman «el día y la hora» y
// «por mensaje de texto» (el canal no está confirmado por el negocio, dato E-2).
// AUD-IA (conv 1176): «Ya quedó anotado» a secas (sin «para…») y «te confirma POR ESTE CHAT el día y la
// hora» pasaban la guarda: el «por este chat/WhatsApp/por aquí» entre el verbo y lo confirmado rompía la regex, y la
// promesa seguía en pie sin traspaso. Ahora el canal intermedio es opcional y «quedó anotado/agendado» cuenta solo.
const PROMESA_DE_AGENDA =
  /\b(ya )?(queda|quedo|quedan|quedaron|quedaria|quedarian) (anotad|apuntad|registrad|agendad)[oa]s?\b|\bte dejo (anotad|apuntad|registrad|agendad)[oa]s?\b|\b(el equipo|te) (te )?(confirma|confirmara|confirmamos|confirman|confirmaran) (por (este |el )?chat|por whatsapp|por aca|por aqui|por mensaje( de texto)?|por escrito)? ?(el dia y la hora|el dia|la hora|la fecha)\b|\bpor (mensaje de texto|sms)\b|\b(el equipo|te) (te )?(confirma|confirmara|confirmamos|confirman)( la| tu)? (cita|asesoria)\b|\btomo tu preferencia\b|\b(ya )?(tengo|tenemos) tus datos\b|\btus datos (ya )?(quedaron|estan|fueron|quedo) (registrad|anotad|guardad|tomad)\w*|\b(quedo|quedaron|queda) (registrad|anotad|agendad)\w* (tu|la) (cita|solicitud|preferencia)\b/;

/**
 * F-04 de REV-AG (conversación 341): con la agenda en curso y sin terminar, lo que redactó el modelo no puede prometer
 * «el equipo te confirma la cita» ni «tomo tu preferencia» (nadie se entera: la conversación no pasa). Esas frases se
 * quitan y se pregunta por lo que falta (preguntaPorLoQueFalta). Si no queda nada más, solo la pregunta. Puro.
 */
export function sinPromesaDeAgenda(peticion: Pick<PeticionRedaccion, 'agenda' | 'faltaParaAgendar' | 'agendaTraspaso' | 'pasoAgenda'>, r: Redaccion): Redaccion {
  // la verificación del paso de la agenda (pide lo que el paso necesita y no promete un contacto que no va a pasar).
  if (peticion.agendaTraspaso) return conElPasoDeLaAgenda(peticion, r);
  const agenda = peticion.agenda;
  // C6 (EVAL-REV A-13): también en el turno que es un paso de la agenda (aunque antes no estuviera en curso) y cuando el
  // modelo la marcó para agendar (#866: la agenda nunca estuvo «en curso» y salió «queda anotado para mañana»).
  const paso = peticion.faltaParaAgendar !== undefined && peticion.faltaParaAgendar !== null;
  if (r.escalar || (!agenda?.enCurso && !paso && r.motivo !== 'agendar')) return r;
  // AGN con la agenda por código, lo que falta es el día y la hora (pasoDeAgenda). C6: lo de este turno, si lo hay.
  const pregunta = peticion.faltaParaAgendar ?? preguntaPorLoQueFalta(agenda ?? { servicio: null, dia: null, hora: null, nombre: false }, true);
  if (pregunta === null || !PROMESA_DE_AGENDA.test(normalizar(r.texto))) return r;
  // C6 (EVAL-REV A-13, modelo real): también por «;», para quitar solo la cláusula de la promesa y no lo que
  // respondió antes («Para la asesoría solo necesitas acompañarla y traer la autorización; el equipo te confirma la cita
  // al agendar»: se perdía la respuesta). Lo que queda terminado en «;» se cierra con punto.
  // (F-07): el separador único (respeta «a. m.», «Cl.», «Prof.» y corta en «día.»).
  const frases = frasesDeTexto(r.texto, { puntoYComa: true });
  const quedan = frases.filter((f) => !PROMESA_DE_AGENDA.test(normalizar(f))).map((f) => f.replace(/;$/u, '.'));
  // La pregunta final del modelo (si quedó) se cambia por la de la agenda: una sola pregunta.
  while (quedan.length && /\?\s*\S{0,3}$/u.test(quedan.at(-1) ?? '')) quedan.pop();
  const texto = [...quedan, pregunta].join(' ');
  return {
    ...r,
    texto,
    // La nota de voz sale del texto final (lo escrito por código), y el historial no recibe un texto ya restaurado.
    voz: null,
    redactadoPor: 'reglas',
    historial: null,
    flags: [...r.flags, 'llm_promesa_agenda_quitada', FLAG_AGENDA_EN_CURSO],
  };
}

/**
 * lo que promete, en un turno que no pasa a nadie, que alguien le escribirá o le confirmará el espacio (conv 1141:
 * «Listo, el equipo te escribirá para coordinar tu asesoría»; 1143: «…y el equipo te confirma el espacio»). Sin tildes.
 * AUD-IA: también el presente («el equipo te contacta/escribe/llama», conv 1393 y 1141): en un turno
 * que no traspasa, la promesa es igual de falsa sea en presente o en futuro.
 */
// R3 (F-18 de -r1/flujo.md): «te llama la atención el plan premium» no es una llamada: se quitaba la frase
// entera (y la respuesta empezaba por el emoji que quedaba). «Llamar la atención» (con «mucho», «más»… en medio) no cuenta.
const PROMESA_D196 =
  /\b(?:el equipo|una asesora|un asesor|una persona(?: del equipo)?|alguien(?: del equipo)?|te) (?:te )?(?:escribe|escriben|escribira|escribiran|contacta|contactan|contactara|contactaran|(?:llama|llaman|llamara|llamaran)(?! (?:(?:mucho|mas|tanto|bastante|un poco|demasiado) )?(?:la )?atencion\b)|confirma|confirman|confirmara|confirmaran)\b|\b(?:el equipo|una asesora|te) (?:te )?(?:confirma|confirmamos|confirman|confirmara|confirmaran) (?:el espacio|la disponibilidad|tu espacio|el cupo|el dia y la hora|el dia|la hora)\b|\bpara coordinar (?:tu|la) (?:asesoria|cita)\b/;

/** los flags que deja la red (el modelo marcó «agendar» fuera de un paso): el turno siguiente es de la agenda. */
function flagsDeLaRed(paso: PasoD196): string[] {
  return [FLAG_AGENDA_EN_CURSO, FLAG_AGENDA_D196, `${PREFIJO_PREGUNTA_AGENDA}${paso}`];
}

/**
 * AUD-IA (conv 1141 y 1393): el modelo promete que el equipo le escribe, la llama o le
 * contacta «para coordinar su asesoría» en un turno que NO pasa a nadie (ni el modelo llamó `pasar_a_persona` ni el
 * motor traspasa: solo quedó una nota). Nadie fue notificado: la promesa es falsa y el cliente espera en vano.
 * `sinPromesaDeAgenda` y la red de solo actuaban cuando el propio modelo marcó «agendar» o había paso de agenda;
 * aquí no hace falta nada de eso: si el turno no traspasa, la frase de contacto se quita y se queda el resto. Si la
 * respuesta entera era la promesa, sale el respaldo del motor. Puro.
 */
export function sinPromesaDeContacto(peticion: Pick<PeticionRedaccion, 'traspaso' | 'respaldo'>, r: Redaccion): Redaccion {
  if (r.escalar || peticion.traspaso) return r;
  if (!PROMESA_D196.test(normalizar(r.texto))) return r;
  // AUD-IA (conv 1141 y 1393): la promesa suele ir en la MISMA oración, con contenido válido detrás («…te escribirá para
  // coordinar tu asesoría 🌸 Si mientras tanto tienes otra duda, aquí estoy»). Se borra SOLO la subcláusula de
  // contacto: del arranque («con esos datos», «ya»…) y sujeto+verbo hasta la primera coma, punto o emoji — incluyendo, si
  // la trae, la cola «para coordinar tu asesoría/cita» con lo que la acompañe hasta ese mismo corte.
  // Con escapes unicode (esta regex corre sobre el texto CRUDO, con tildes; las PROMESA_* corren sobre normalizar()).
  // (sandbox, conversación 32): borrar solo la subcláusula dejaba pedazos («Entiendo 🌸. m. para terminar de
  // agendar tu asesoría.», «… registrados..»): el «a. m.» de «desde las 8:00 a. m.» la cortaba a mitad. Ahora sale la
  // FRASE entera que trae la promesa (hasta su punto, signo o emoji), sin partir en «a. m.» ni «p. m.»; lo demás se queda.
  // (F-01 de -r1/flujo.md): partir en CUALQUIER emoji dejaba colas huérfanas en minúscula
  // («…te escribe 🌸 para terminar de agendar tu asesoría» → «para terminar de agendar tu asesoría.»). Ahora con el
  // separador único (`tramosDeFrase`): un emoji solo corta si lo que sigue empieza una frase (mayúscula, «¿», «¡»).
  const partes: string[] = [];
  // R3-I (H-I): con la frase de la promesa salen las que dependen de ella («… te escribe 🌸 Ella te ayuda con eso.»).
  let anteriorQuitada = false;
  for (const { frase, sep } of tramosDeFrase(r.texto)) {
    const quitar: boolean = PROMESA_D196.test(normalizar(frase)) || (anteriorQuitada && dependeDeLaAnterior(frase));
    anteriorQuitada = quitar;
    if (quitar) {
      // Un emoji de cierre tras la promesa se conserva con la frase anterior; un punto o un signo, no.
      const emoji = /(\p{Extended_Pictographic}️?)\s*$/u.exec(frase)?.[1];
      if (emoji && partes.length) partes[partes.length - 1] = partes[partes.length - 1]!.trimEnd() + ' ' + emoji + ' ';
      continue;
    }
    partes.push(frase + sep);
  }
  const limpio = partes
    .join('')
    .split('\n')
    .map((l) => l.replace(/\s{2,}/gu, ' ').replace(/\s+([.,!?…;])/gu, '$1').replace(/^[,\s]+/u, '').trim())
    .filter((l) => l && !/^[\s.,;:!¡¿?]+$/u.test(l))
    .join('\n');
  if (limpio === r.texto.trim()) return r;
  if (!limpio) {
    return { ...r, texto: peticion.respaldo, redactadoPor: 'reglas', voz: null, historial: null, flags: [...r.flags, 'llm_promesa_contacto_quitada'] };
  }
  return { ...r, texto: limpio, flags: [...r.flags, 'llm_promesa_contacto_quitada'] };
}

/**
 * la verificación por código de lo que redacta el modelo en la agenda. Puro.
 *  · En un paso de la agenda (`pasoAgenda`): lo redactado tiene que pedir lo que el paso necesita (`cumpleElPaso`: el día
 *    y la franja, o los datos del perfil con el para qué y sin el teléfono) y no prometer que alguien le escribirá; si
 *    no, se quitan las frases de la promesa y la pregunta final, y va la pregunta del código (`preguntaDelPaso`).
 * La red (conv 1141 y 1143): si el modelo marcó «agendar» fuera de un paso (el cliente quiere agendar y el
 *    motor no lo reconoció), lo mismo con la pregunta por el día y la franja, y los flags de la agenda en curso: su
 *    respuesta siguiente la toma la agenda por código.
 *  · Con la agenda en curso, en un turno del modelo que responde otra cosa, solo se quita la promesa (y va la pregunta
 *    que la agenda tiene pendiente): no se le fuerza la agenda a quien pregunta otra cosa.
 */
export function conElPasoDeLaAgenda(peticion: Pick<PeticionRedaccion, 'agenda' | 'pasoAgenda' | 'faltaParaAgendar'>, r: Redaccion): Redaccion {
  if (r.escalar) return r;
  const agenda = peticion.agenda;
  // La red, solo fuera de un paso de la agenda (CasosTurno da `faltaParaAgendar` en todo paso, también en el que no fuerza).
  const red = peticion.faltaParaAgendar === undefined && !peticion.pasoAgenda && r.marcar === true && r.motivo === 'agendar' && agenda?.enCurso !== true;
  const pendiente = agenda?.enCurso === true ? agenda.ultimaPregunta : null;
  const enCurso: PasoD196 | null = pendiente === 'dia' || pendiente === 'dia+hora' || pendiente === 'perfil' || pendiente === 'perfil+hora' ? pendiente : null;
  const deLaRed: PasoD196 = agenda?.dia ? (agenda.hora ? 'perfil' : 'perfil+hora') : agenda?.hora ? 'dia' : 'dia+hora';
  const paso: PasoD196 | null = peticion.pasoAgenda ?? (red ? deLaRed : enCurso);
  if (paso === null) return r;
  const exigir = Boolean(peticion.pasoAgenda) || red;
  const promete = (t: string) => PROMESA_DE_AGENDA.test(normalizar(t)) || PROMESA_D196.test(normalizar(t));
  if (!promete(r.texto) && (!exigir || cumpleElPaso(r.texto, paso))) return red ? { ...r, flags: [...r.flags, ...flagsDeLaRed(paso)] } : r;
  // (F-07): el separador único (respeta «a. m.», «Cl.», «Prof.» y corta en «día.»).
  const frases = frasesDeTexto(r.texto, { puntoYComa: true });
  const quedan = frases.filter((f) => !promete(f)).map((f) => f.replace(/;$/u, '.'));
  // La pregunta final del modelo (si quedó) se cambia por la del paso: una sola pregunta.
  while (quedan.length && /\?\s*\S{0,3}$/u.test(quedan.at(-1) ?? '')) quedan.pop();
  const entrada = !quedan.length && (paso === 'dia' || paso === 'dia+hora') && (red || !agenda?.enCurso) ? ['¡Con gusto te ayudo a agendar tu asesoría!'] : [];
  return {
    ...r,
    texto: [...entrada, ...quedan, preguntaDelPaso(paso)].join(' '),
    // La nota de voz sale del texto final (lo escrito por código), y el historial no recibe un texto ya restaurado.
    voz: null,
    redactadoPor: 'reglas',
    historial: null,
    flags: [...r.flags, 'llm_paso_agenda_por_codigo', FLAG_AGENDA_EN_CURSO, ...(red ? flagsDeLaRed(paso) : [])],
  };
}

/**
 * (medido: a «El viernes 20… en horario de la tarde» salió «Déjame revisar…», la oferta la
 * redactaba el modelo sin verificador): en un turno que ofrece horarios de la Agenda de la IA, lo redactado tiene que
 * nombrar cada horario ofrecido (su hora y su día). Si falta uno, sale el texto del código («Tengo estos tres espacios para
 * tu asesoría: … ¿Cuál prefieres?»). Si el modelo pasa la conversación a una persona, no se toca. Puro.
 */
export function conOfertaDeAgendaIa(peticion: Pick<PeticionRedaccion, 'ofertaAgendaIa'>, r: Redaccion): Redaccion {
  const oferta = peticion.ofertaAgendaIa;
  // Si el modelo pasa la conversación a una persona, no es una oferta: lo suyo (y el traspaso) siguen.
  if (!oferta || !oferta.inicios.length || r.escalar || r.texto === oferta.texto) return r;
  const ahora = oferta.ahora ?? new Date();
  // (punto 11): ni «no tengo espacios» ni un día o una fecha que el texto del código no dice. Punto 17: si el
  // código explica por qué no se puede lo pedido, sale su texto.
  if (!ofertaConExplicacion(oferta.texto) && oferta.inicios.every((inicio) => nombraLaFranja(r.texto, inicio, ahora)) && !ofertaInventa(r.texto, oferta.texto)) return r;
  return {
    ...r,
    texto: oferta.texto,
    voz: null,
    redactadoPor: 'reglas',
    historial: null,
    flags: [...r.flags, 'llm_oferta_agenda_por_codigo'],
  };
}

/** el cierre que vuelve a ofrecer agendar («¿Te ayudo a agendar tu asesoría?»). */
const OFRECE_AGENDAR =
  /\b(?:te ayudo a agendar(?:la)?|te ayudamos a agendar(?:la)?|(?:deseas|quieres|te gustaria|quisieras|te animas a) agendar(?:la)?|(?:deseas|quieres|te gustaria) que te (?:la )?agende|la agendamos|agendamos tu asesoria|te agendo (?:la|tu) asesoria)\b/;
/**
 * y r7 (O1): con la Agenda de la IA en curso y los horarios ya ofrecidos (falta elegir),
 * tras responder otra pregunta (el precio) el modelo cerraba con «¿Te ayudo a agendar tu asesoría?», como si no hubiera
 * oferta. Se quitan SOLO las frases que ofrecen agendar (en pregunta, o «te ayudo a agendar…»; no «no sé si quieres agendar
 * hoy o pensarlo»), la que queda empieza con mayúscula y, si no queda otra pregunta del modelo (ni «dime cuál prefieres»),
 * el cierre es «¿Cuál de los horarios prefieres? 🌸». No se toca con salud de por medio (motivo `especializado`, flags `sensible:` o
 * el mensaje habla de su salud), en la oferta misma ni en un traspaso. El historial (lo seudonimizado que recuerda el
 * modelo) recibe el mismo cambio. Puro.
 */
export function conCierreDeLosHorarios(peticion: Pick<PeticionRedaccion, 'agenda' | 'ofertaAgendaIa'> & { texto?: string }, r: Redaccion): Redaccion {
  const a = peticion.agenda;
  if (r.escalar || peticion.ofertaAgendaIa || !a?.enCurso || !a.ofrecidasIa?.length || a.ultimaPregunta !== 'franja') return r;
  const conTemaSensible = r.motivo === 'especializado' || r.flags.some((f) => f.startsWith('sensible:') || f === 'especializado') || (peticion.texto ? hablaDeTemaSensible(peticion.texto) : false);
  if (conTemaSensible) return r;
  const texto = sinOfrecerAgendar(r.texto);
  if (texto === null) return r;
  const historial = r.historial?.map((e, i, todas) => {
    if (e.rol !== 'assistant' || i !== todas.map((x) => x.rol).lastIndexOf('assistant')) return e;
    return { ...e, texto: sinOfrecerAgendar(e.texto) ?? e.texto };
  });
  return { ...r, texto, voz: null, historial: historial ?? null, flags: [...r.flags, 'llm_cierre_cual_horario'] };
}

/** ¿Ofrece agendar esta frase? En pregunta («¿Te ayudo a agendar…?», «¿deseas agendarla?») o «Te ayudo a agendar…». */
function ofreceAgendar(frase: string): boolean {
  const n = normalizar(frase);
  return OFRECE_AGENDAR.test(n) && (/\?/u.test(frase) || /^\W*(?:te ayudo|te ayudamos|te agendo)\b/.test(n));
}

/** El texto sin las frases que ofrecen agendar y con el cierre de los horarios si no queda otra pregunta; `null` si no hay nada que cambiar. */
function sinOfrecerAgendar(texto: string): string | null {
  // (F-07): el separador único.
  const frases = frasesDeTexto(texto, { puntoYComa: true });
  if (!frases.some(ofreceAgendar)) return null;
  const quedan = frases.filter((f) => !ofreceAgendar(f)).map((f) => f.replace(/;$/u, '.'));
  if (quedan.length) quedan[0] = quedan[0]!.replace(/^(\W*)(\p{Ll})/u, (_, antes: string, letra: string) => `${antes}${letra.toUpperCase()}`);
  const yaPregunta = quedan.some((f) => /\?/u.test(f) || /\b(?:dime|cuentame) cual\b|\bcual (?:prefieres|te sirve|te queda)\b/.test(normalizar(f)));
  return [...quedan, ...(yaPregunta ? [] : [TEXTO_CUAL_DE_LOS_HORARIOS])].join(' ');
}

/**
 * (punto 12): lo que diga el modelo de «hoy es <día>» o «mañana es <día>» con el día real de la ciudad del negocio. Puro.
 */
export function conElDiaDeHoy(r: Redaccion, ahora: Date = relojAgenda.ahora()): Redaccion {
  // sin el año en curso en las fechas («12 de noviembre de 2026» → «12 de noviembre»).
  const sinAnio = sinElAnio(r.texto, ahora);
  const conAnio = sinAnio !== r.texto ? { ...r, texto: sinAnio, voz: r.voz ? sinElAnio(r.voz, ahora) : r.voz, flags: [...r.flags, 'llm_sin_anio'] } : r;
  const texto = conElDiaReal(conAnio.texto, ahora);
  if (texto === conAnio.texto) return conAnio;
  return { ...conAnio, texto, voz: conAnio.voz ? conElDiaReal(conAnio.voz, ahora) : conAnio.voz, flags: [...conAnio.flags, 'llm_dia_corregido'] };
}

/**
 * F-09 de REV-AG (conversación 346): si el cliente pregunta dónde queda el negocio o el horario y lo que sale no trae
 * la dirección o el horario publicados (DATOS_NEGOCIO), se añaden por código antes de la pregunta final. Puro.
 */
export function conDatosDelNegocio(textoCliente: string, r: Redaccion): Redaccion {
  if (r.escalar || !preguntaInformacionNegocio(textoCliente)) return r;
  const numero = /\d+/.exec(DATOS_NEGOCIO.direccion)?.[0] ?? DATOS_NEGOCIO.direccion;
  const conDatos = (texto: string): string | null => {
    const n = normalizar(texto);
    const faltaDireccion = !new RegExp(String.raw`\b${numero}\b`).test(n);
    // El horario publicado empieza «de lunes a viernes…»: si lo dice, lo dice.
    const faltaHorario = !n.includes('lunes a viernes');
    if (!faltaDireccion && !faltaHorario) return null;
    const linea = [faltaDireccion ? `Estamos en la ${DATOS_NEGOCIO.direccion}.` : '', faltaHorario ? `Atendemos ${DATOS_NEGOCIO.horario}` : ''].filter(Boolean).join(' ');
    const pregunta = /¿[^¿]*\?\s*\S{0,3}\s*$/u.exec(texto);
    const cuerpo = pregunta ? texto.slice(0, pregunta.index).trim() : texto.trim();
    return [cuerpo, linea, pregunta?.[0].trim() ?? ''].filter(Boolean).join('\n\n');
  };
  const texto = conDatos(r.texto);
  if (texto === null) return r;
  return { ...r, texto, voz: r.voz ? (conDatos(r.voz) ?? r.voz) : r.voz, flags: [...r.flags, 'datos_negocio_por_codigo'] };
}

/*
 * ─── : el validador (C4) y el texto del negocio (F-04, F-05) ─────────────────────────────────
 */

/** : lo que el ciclo del turno deja para el validador. Solo en memoria, durante el turno. */
export interface ApoyoValidacion {
  /** La entrada del validador sin la candidata (la pone quien valida). */
  entrada?: Omit<EntradaValidador, 'candidata'>;
  /** Los nombres del cliente que se tapan en la candidata antes de validarla. */
  nombres?: readonly string[];
  /** UNA regeneración con la corrección como mensaje de sistema; `null` si lo regenerado no pasa las guardas. */
  regenerar?: (correccion: string) => Promise<Omit<Redaccion, 'llamadas'> | null>;
  /** R4 (pendiente heredado): la edad validada del cliente, que se tapa en la candidata. */
  edad?: number | null;
  /** R3-I (H-G): los números de documento validados del cliente, que se tapan en la candidata. */
  documentos?: readonly string[];
  /** R4 (H4): lo que escribió el modelo (sin restaurar) en la candidata y en la regeneración, para rehacerlas como apagado. */
  crudo?: string;
  crudoRegenerado?: string;
  /**
   * R4 (H4, encendido): la respuesta a partir de lo que escribió el modelo, verificada como con el validador APAGADO
   * (quitarTraspaso, el recorte a 900, su voz y su historial). Para cuando el validador no da un veredicto válido.
   */
  comoApagado?: (crudo: string) => Omit<Redaccion, 'llamadas'>;
}

/**
 * Los recortes de texto del validador apagado (y de sombra): la promesa de agenda y de contacto sin traspaso, el cierre de
 * los horarios, los datos del negocio, la oferta de la Agenda de la IA y el día real. R4 (H4): también con el validador
 * encendido cuando no da un veredicto válido. Pura.
 */
export function conLasReglasDeSalida(peticion: PeticionRedaccion, r: Redaccion): Redaccion {
  return conElDiaDeHoy(
    conOfertaDeAgendaIa(peticion, conCierreDeLosHorarios(peticion, sinPromesaDeContacto(peticion, sinPromesaDeAgenda(peticion, conDatosDelNegocio(peticion.texto, r))))),
  );
}

/** : marcas del validador en la traza del turno (F-25: todo cambio deja marca). */
export const FLAG_VALIDADOR_OK = 'validador:ok';
export const FLAG_VALIDADOR_SIN_RESPUESTA = 'validador:sin_respuesta';
export const FLAG_VALIDADOR_REGENERADA = 'validador:regenerada';
export const FLAG_VALIDADOR_PLANTILLA = 'validador:plantilla';
/** `validador:rechazo:repite+no_responde` (encendido: lo que rechazó). */
export const PREFIJO_VALIDADOR_RECHAZO = 'validador:rechazo:';
/** `validador:sombra:repite` (sombra: lo que habría rechazado). */
export const PREFIJO_VALIDADOR_SOMBRA = 'validador:sombra:';

/** Partículas de un nombre que no se tapan solas («de», «la»…), como en seudonimizar.ts. */
const PARTICULAS_NOMBRE: ReadonlySet<string> = new Set(['de', 'del', 'la', 'las', 'los', 'el', 'y', 'e', 'da', 'das', 'do', 'dos', 'di', 'van', 'von', 'san', 'santa']);
/** Un número largo (documento, teléfono) que no es dinero: 7 o más cifras, con espacios, puntos o guiones sueltos. */
const NUMERO_LARGO_NEGOCIO = /(?<![$\d.,])\d(?:[ .-]?\d){6,}(?!\d)(?!\s*(?:pesos|cop)\b)/giu;
const CORREO_NEGOCIO = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;

/**
 * (F-04 y F-05 de auditoria-r1/flujo.md; principio 5 de R2: «el texto del NEGOCIO no se seudonimiza
 * nunca»): el texto del negocio (la guía del turno, lo que se envió) tal como entra al modelo. No pasa por
 * `seudonimizar`: sus fechas, horarios, la dirección, los festivos («Independencia de Cartagena») y los servicios son
 * del negocio y el modelo los necesita. Solo se tapa lo del cliente que pudiera traer: su nombre conocido (cada
 * palabra de 3 o más letras de `nombres`, sin importar tildes, escrita con mayúscula inicial) como [NOMBRE] y, por si se le leyeran sus
 * datos, un número largo como [NUMERO] y un correo como [CORREO]. Pura.
 */
export interface OpcionesTextoNegocio {
  /** R4 (pendiente heredado): la edad validada del cliente; si se conoce, «<edad> años» pasa a «[EDAD] años». */
  edad?: number | null;
  /** R3-I (H-G): el número de documento validado del cliente; donde aparezca, «[DOCUMENTO]» (también alfanumérico). */
  documento?: string | readonly (string | null | undefined)[] | null;
}

/** R4 (pendiente heredado): la edad del cliente en un texto. R3-I: vive en seudonimizar.ts (también la usa allí). */
export { sinLaEdad };

export function textoDelNegocio(texto: string, nombres: readonly (string | null | undefined)[], opciones: OpcionesTextoNegocio = {}): string {
  const objetivos = new Set(
    nombres
      .filter((n): n is string => !!n && !NOMBRES_DE_RELLENO.has(normalizar(n.trim())))
      .flatMap((n) => n.normalize('NFC').split(/[^\p{L}\p{M}]+/u))
      .filter((p) => p.length >= 3)
      .map(normalizar)
      .filter((p) => !PARTICULAS_NOMBRE.has(p)),
  );
  let salida = sinLaEdad(sinElDocumento(texto.normalize('NFC'), opciones.documento).replace(CORREO_NEGOCIO, '[CORREO]').replace(NUMERO_LARGO_NEGOCIO, '[NUMERO]'), opciones.edad);
  if (objetivos.size) {
    salida = salida
      // Solo con mayúscula inicial: el negocio escribe los nombres así, y en minúscula suelen ser palabras comunes («una
      // persona del equipo» con un contacto «Persona Ejemplo», «rosa» con un cliente Rosa).
      .replace(/[\p{L}\p{M}]+/gu, (palabra) => (/^\p{Lu}/u.test(palabra) && objetivos.has(normalizar(palabra)) ? '[NOMBRE]' : palabra))
      // «[NOMBRE] [NOMBRE]» es una sola persona.
      .replace(/\[NOMBRE\](?:[ \t]+(?:(?:de|del|la|las|los|y)[ \t]+)*\[NOMBRE\])+/giu, '[NOMBRE]');
  }
  return salida;
}

/** (F-03): ¿dice este texto del código que la cita quedó agendada o confirmada? (el texto del motor, `respaldo`). */
const CONFIRMADA_POR_EL_CODIGO = /\b(?:quedo|queda|esta|ha quedado) (?:agendad|confirmad)[oa]\b/;
/** (F-03): ¿dice este texto del código que hay un cupo separado? («Te separo…», «Te aparto el cupo…», «queda separado»). */
const APARTADA_POR_EL_CODIGO = /\bte (?:separo|aparto|dejo separad[oa])\b|\bqueda separad[oa]\b/;

/**
 * (F-03): el estado REAL de la cita para la guarda de la cita inventada. Con lo que ya llega a `redactar`:
 * `citaConfirmada` (si casos-turno.ts lo rellena), el texto del motor (`respaldo`: «¡Listo! Tu asesoría quedó
 * agendada…» o «Te separo…») y la reserva de la Agenda de la IA (`agenda.reservaIa`). Pura.
 */
export function estadoCitaDe(peticion: Pick<PeticionRedaccion, 'citaConfirmada' | 'citaApartada' | 'respaldo' | 'agenda' | 'estadoValidador'>): EstadoCita {
  const respaldo = normalizar(peticion.respaldo ?? '');
  if (peticion.citaConfirmada === true || peticion.estadoValidador?.agenda === 'confirmada' || CONFIRMADA_POR_EL_CODIGO.test(respaldo)) return 'confirmada';
  // R12 («¿ya quedó?»): el cupo apartado que conoce la continuidad tras el traspaso (`citaApartada`).
  if (peticion.citaApartada === true || peticion.agenda?.reservaIa || APARTADA_POR_EL_CODIGO.test(respaldo)) return 'apartada';
  return 'nada';
}

/**
 * R3-K (H4): la reserva REAL con la que se compara el día y la hora que afirme la respuesta. Por orden: la que dice
 * `casos-turno.ts` (`citaInicio`), la reserva apartada (`agenda.reservaIa`) y, si no hay ninguna, las fechas que nombran
 * las frases del texto del motor que dicen que la cita quedó agendada o que el cupo se separa («Te separo el martes 17 de
 * noviembre a las 9:00 a. m.»). Si no se conoce ninguna, la lista va vacía: ningún día ni hora afirmados pasan. Pura.
 */
export function citaRealDe(peticion: Pick<PeticionRedaccion, 'citaInicio' | 'agenda' | 'respaldo'>, ahora: Date = relojAgenda.ahora()): CitaReal {
  if (peticion.citaInicio) return { inicios: [peticion.citaInicio], ahora };
  const reserva = peticion.agenda?.reservaIa?.inicio;
  if (reserva) return { inicios: [reserva], ahora };
  const delMotor = frasesDeTexto(peticion.respaldo ?? '').filter((f) => CONFIRMADA_POR_EL_CODIGO.test(normalizar(f)) || APARTADA_POR_EL_CODIGO.test(normalizar(f)));
  return { inicios: delMotor.flatMap((f) => iniciosDelTextoDelCodigo(f, ahora)), ahora };
}

/** Cómo se dice al validador cada dato que falta para confirmar con la Agenda de la IA. */
const FALTA_LEGIBLE: Readonly<Record<ParteDelPerfilAgendaIa, string>> = {
  nombre: 'nombre completo',
  documento: 'tipo y número de documento',
  fecha: 'fecha de nacimiento',
  correo: 'correo',
};

/**
 * (C4): el estado estructurado para el validador, con lo que ya llega a `redactar` (sin texto libre del motor):
 *  · agenda: `estadoCitaDe` (confirmada), `agenda.pideConfirmarIa` (esperando la confirmación), `ofertaAgendaIa` o los
 *    horarios ya ofrecidos con la pregunta de la franja (ofreciendo), `agenda.reservaIa` con `agendaIaConfirma=false`
 *    (apartada para una asesora), `agenda.reservaIa` o la agenda en curso (pidiendo datos), y si no, nada;
 *  · ofrecidas: `ofertaAgendaIa.inicios` o `agenda.ofrecidasIa`, legibles (`franjaHumana`);
 *  · faltan: con un cupo apartado, las partes del perfil que no dio (`agenda.perfil`); si no, lo que
 *    falta de servicio, día y hora con la agenda en curso;
 *  · quienConfirma: `agendaIaConfirma` (por defecto la IA);
 *  · pasaAPersona: `traspaso` o el modelo pasó la conversación (`escalar`).
 * `estadoValidador` (si casos-turno.ts lo rellena) manda campo a campo. Pura.
 */
export function estadoParaValidar(
  peticion: Pick<PeticionRedaccion, 'agenda' | 'ofertaAgendaIa' | 'agendaIaConfirma' | 'traspaso' | 'respaldo' | 'citaConfirmada' | 'citaApartada' | 'estadoValidador'>,
  nombreConocido: boolean,
  escalar = false,
): EstadoValidador {
  const a = peticion.agenda ?? null;
  const ahora = peticion.ofertaAgendaIa?.ahora ?? relojAgenda.ahora();
  const inicios = peticion.ofertaAgendaIa?.inicios.length ? peticion.ofertaAgendaIa.inicios : (a?.ofrecidasIa ?? []);
  const cita = estadoCitaDe(peticion);
  const agenda: EstadoValidador['agenda'] =
    cita === 'confirmada'
      ? 'confirmada'
      : a?.pideConfirmarIa
        ? 'esperando_confirmacion'
        : peticion.ofertaAgendaIa?.inicios.length || (a?.enCurso && a.ofrecidasIa?.length && a.ultimaPregunta === 'franja')
          ? 'ofreciendo'
          : a?.reservaIa && peticion.agendaIaConfirma === false
            ? 'apartada_para_asesora'
            : a?.reservaIa || a?.enCurso
              ? 'pidiendo_datos'
              : 'nada';
  const dadas = (a?.perfil ?? []) as ParteDelPerfilAgendaIa[];
  const faltan =
    agenda === 'pidiendo_datos' && a?.reservaIa
      ? faltanParaConfirmar(dadas).map((p) => FALTA_LEGIBLE[p])
      : agenda === 'pidiendo_datos'
        ? [...(a?.servicio ? [] : ['servicio']), ...(a?.dia ? [] : ['día']), ...(a?.hora ? [] : ['hora'])]
        : [];
  const deducido: EstadoValidador = {
    agenda,
    ofrecidas: agenda === 'ofreciendo' ? inicios.map((i) => franjaHumana(i, ahora)) : [],
    faltan,
    quienConfirma: peticion.agendaIaConfirma === false ? 'asesora' : 'ia',
    nombreConocido,
    pasaAPersona: peticion.traspaso === true || escalar,
  };
  return { ...deducido, ...(peticion.estadoValidador ?? {}) };
}

/** : lo que sale si no hay texto del motor que sirva (nunca TEXTO_CITA tras una cita confirmada). */
export const TEXTO_CITA_YA_CONFIRMADA = IA_POR_DEFECTO.mensajesFijos.citaYaConfirmada;
export const TEXTO_NEUTRO_VALIDADOR = 'Cuéntame un poco más de lo que necesitas y te ayudo 🌸';

/**
 * (C4 y C5, encendido): la plantilla coherente con el estado cuando el validador rechaza también la regeneración
 * (F-23: antes el respaldo ignoraba el estado). La oferta de la Agenda de la IA, si este turno ofrece horarios; si el
 * modelo pasó la conversación y el motor no, el texto del paso; si no, el texto del motor del turno (lo decidió con el
 * estado real); sin él, con la cita confirmada, que ya quedó agendada, y si no, una pregunta neutra. Nunca TEXTO_CITA. Pura.
 */
export function plantillaCoherente(peticion: Pick<PeticionRedaccion, 'ofertaAgendaIa' | 'traspaso' | 'respaldo'>, r: Redaccion, estado: EstadoValidador): Redaccion {
  const texto =
    peticion.ofertaAgendaIa?.inicios.length && peticion.ofertaAgendaIa.texto
      ? peticion.ofertaAgendaIa.texto
      : r.escalar && !peticion.traspaso
        ? TEXTO_PASO
        : peticion.respaldo?.trim()
          ? peticion.respaldo
          : estado.agenda === 'confirmada'
            ? mensajeFijo('citaYaConfirmada')
            : TEXTO_NEUTRO_VALIDADOR;
  return { ...r, texto, voz: null, redactadoPor: 'reglas', historial: null, flags: [...r.flags, FLAG_VALIDADOR_PLANTILLA] };
}
