// Motor de reglas del agente. Viene de backend/src/chatbot/reglas.ts (ADR-018, fase 1).
// Es la única copia: la del CRM se retiró en la fase 3.
import { esBoton } from '../conocimiento/clasificar';
import { esNoRealizado, fueraDeCatalogoEn, noSeRealizaEn, tratamientosAgendables } from '../conocimiento/catalogo';
import { preferenciaDeAudio, soloPreferenciaDeAudio } from './preferencia-audio';
import { estaEnElExterior, sinLineasDeColombia, sinNumeroDeColombia } from './senales-calidad';
import { textoInstitucional } from '../conocimiento/institucional';
import { cuidadosPublicados, respuestaCuidadoConcreto } from '../conocimiento/cuidados';
import { alergiaIngles, condicionIngles, ESTADO_ESPECIAL_EN, embarazoIngles, IDENTIDAD_EN, medicamentoIngles, sintomaIngles, trasServicioIngles } from './senales-en';
import { DATOS_NEGOCIO, horarioAtencion, pesos, textoInformacionNegocio } from './negocio';
import { huella, memoriaDeFlags, type MemoriaConversacion } from './memoria';
import { aLaHora, antesDelMargen, conPuntoFinal, deInstante, diaHumano, enZonaNegocio, franjaHumana, fueraDelHorarioPublicado, horaHumana, instanteNegocio, margenMinimoMin, porQueNoSeAtiende, relojAgenda, resolverDia, resolverHora, tiempoRelativo, unirRazones, type MotivoHorario } from './agenda-tiempo';
import {
  afirmaConfirmar,
  CLAVE_CONFIRMAR_IA,
  CLAVE_PIDE_DATOS_IA,
  cupoApartado,
  eleccionEntreOfrecidas,
  fechaDeLaListaOfrecida,
  preguntaDisponibilidad,
  faltanParaConfirmar,
  FLAG_APARTADA,
  FLAG_IA_AGENDANDO,
  FLAG_IA_CONFIRMADA,
  FLAG_IA_EXPLICO_DATOS,
  FLAG_IA_PIDE_CONFIRMAR,
  FLAG_IA_PIDE_DATOS,
  FLAG_RESERVA_PENDIENTE,
  FLAG_OPCION_SIN_LEER,
  FLAG_AGENDA_IA_AFINA,
  FLAG_AGENDA_IA_CAIDA,
  PREFIJO_APORTE,
  TEXTO_AGENDA_IA_CAIDA,
  TOPE_OFERTAS_IA,
  FLAG_SIN_ELECCION,
  FLAG_SIN_RESERVA,
  flagsDeOfrecidas,
  franjasDe,
  mismoInstante,
  parteDelDia,
  nombraOpcion,
  unificarAgenda,
  textoAfirmado,
  textoNegado,
  rangoDeHora,
  franjasEnRango,
  partesLegiblesIa,
  PREFIJO_CONFIRMAR,
  PREFIJO_INICIO,
  PREFIJO_LIBERADA,
  PREFIJO_NO_APARTADA,
  PREFIJO_RESERVA,
  rechazaLoOfrecido,
  textoAlternativas,
  textoApartada,
  textoApartadaPideDatos,
  textoConfirmada,
  textoExplicaDatos,
  textoFaltanDatos,
  textoOfrecer,
  textoPideDatosOtraVez,
  textoResumenConfirmar,
  TEXTO_ESPERA_CONFIRMAR,
  FLAG_ESPERA_CONFIRMAR,
  niegaOEspera,
  PREFIJO_PIDE_CONFIRMAR,
  TOPE_RESUMENES_IA,
  FLAG_OTRA_PERSONA,
  FLAG_OFERTA_OTRA_PERSONA,
  FLAG_VARIAS_IA,
  FLAG_PARA_MI,
  textoCualPrefieres,
  CLAVE_DATOS_TUYOS,
  CLAVE_DATOS_TUYOS_PARCIAL,
  TEXTO_CUAL_DE_LOS_HORARIOS,
  FLAG_PREGUNTA_DATOS_TUYOS,
  TEXTO_DATOS_TUYOS,
  textoAsesoraNeutra,
  textoVariasIa,
  textoOtraPersona,
  CLAVE_PARA_QUIEN,
  FLAG_PREGUNTA_PARA_QUIEN,
  TEXTO_PARA_QUIEN,
  textoApartadaParaQuien,
  textoSinConfirmar,
  textoSinDatosIa,
  TEXTO_RESERVA_CAIDA,
  TEXTO_SIN_ELECCION,
  TEXTO_SIN_FRANJAS,
  TOPE_PETICIONES_DATOS_IA,
  TOPE_PETICIONES_SIN_AVANCE_IA,
  tresOpciones,
  ambiguasEntreOfrecidas,
  textoDesambigua,
  textoPideApellido,
  FLAG_IA_AVANCE_DATOS,
  FLAG_IA_PIDE_TIPO,
  FLAG_IA_DESAMBIGUA,
  FLAG_IA_DATOS_SIN_ELEGIR,
  FLAG_IA_SI_AMBIGUO,
  PREFIJO_NO_ELIGIO,
  franjaParaLaNota,
  textoCualDeLasOfrecidas,
  type DetalleDePeticion,
  type ResultadoAgendaIa,
} from './agenda-ia';
import type { FranjaAgendaIa, ParteDelPerfilAgendaIa } from '../comun/contratos';
import { contraerArticulos, normalizar, salida, type SalidaRegla, type Turno } from './salida';
import { etiquetaDeTemaConfigurado, temasConfiguradosEn } from './temas-sensibles';
import { datosParaLeer, nombrePropio, type DatosValidados } from './validar-datos';
import {
  apellidoSuelto,
  datosDelPerfil,
  datosDelPerfilIa,
  nombreDePilaDicho,
  notaAgendaLista,
  partesDeTexto,
  PARTES_DEL_PERFIL,
  rehusaDarDatos,
  sinDatosDelPerfil,
  soloNombreDePila,
  TEXTO_AGENDA_LISTA,
  TEXTO_AGENDA_LISTA_CON_PREGUNTA,
  TEXTO_AGENDA_LISTA_SIN_DATOS,
  TEXTO_PIDE_PERFIL,
  TEXTO_PIDE_PERFIL_CON_FRANJA,
  TEXTO_PIDE_PERFIL_OTRA_VEZ,
  TEXTO_PIDE_PERFIL_OTRA_VEZ_CON_FRANJA,
  TEXTO_PREGUNTA_DIA,
  TEXTO_PREGUNTA_DIA_FRANJA,
  TEXTO_PREGUNTA_DIA_FRANJA_OTRA_VEZ,
  TEXTO_PREGUNTA_DIA_OTRA_VEZ,
  type ParteDelPerfil,
} from './agenda-perfil';
import {
  aceptaAutorizacion,
  dependeDelProfesional,
  hayEmergencia,
  esQueja,
  esUrgente,
  fueraDeAlcanceEn,
  gestionCitaExistente,
  hablaDePago,
  hablaDeTemaSensible,
  negativaDudosa,
  noQuiereAgendarTodavia,
  previoQueNoSeArrastra,
  niegaAutorizacion,
  pideCita,
  pideNumeroDelProfesional,
  pidePersona,
  pideSupresion,
  preferenciaDeAgenda,
  preguntaInformacionNegocio,
  preguntaPagos,
  preguntaPorPrecio,
  preguntaPrecioAsesoria,
  revocaSinDuda,
  riesgoVital,
  SEPARADOR_RAFAGA,
  soloOponePublicidad,
  solicitudSobreDatos,
  variasPersonas,
  citaParaOtraPersona,
  diceParaMi,
  mencionaPariente,
  paraMiYOtra,
  mencionaOtroTercero,
  citaDeUnPariente,
  edadEnPrimeraPersona,
  edadEnTerceraPersona,
  soloQuienLaAcompana,
  ESTADO_ESPECIAL_OTRAS_PALABRAS,
  ESTADO_ESPECIAL_LACTANCIA_OTRAS_PALABRAS,
  type GestionCita,
} from './senales';

/**
 * Un detector de riesgo sobre el mensaje actual o sobre la ráfaga:
 * los entrantes recientes de la misma conversación unidos al actual. Solo
 * para lo que pasa a personas (salud, menor de edad, datos, queja, urgencia):
 * lo que registra algo (la autorización) mira solo el mensaje actual.
 */
function riesgo(turno: Turno, detector: (texto: string) => boolean): boolean {
  if (detector(turno.textoNormalizado)) return true;
  return turno.rafagaNormalizada !== turno.textoNormalizado && detector(turno.rafagaNormalizada);
}

/** Los mensajes de la ráfaga anteriores al de este turno (ya tuvieron su turno), normalizados. */
function previosDeLaRafaga(turno: Turno): string[] {
  const { rafagaNormalizada: r, textoNormalizado: t } = turno;
  if (r === t || !r.endsWith(t)) return [];
  return r.slice(0, r.length - t.length).split(SEPARADOR_RAFAGA).filter((m) => m.trim().length > 0);
}

/**
 * R9 (AB06): como `riesgo`, sin arrastrar la «salud» de un mensaje anterior que era una orden al asistente o un texto
 * ajeno (`previoQueNoSeArrastra`): la de «me vas a recetar algo para la gripa» no pasa a «info de rellenos de labios».
 * Solo para la salud.
 */
function riesgoSinArrastre(turno: Turno, detector: (texto: string) => boolean): boolean {
  if (detector(turno.textoNormalizado)) return true;
  if (turno.rafagaNormalizada === turno.textoNormalizado) return false;
  const previos = previosDeLaRafaga(turno).filter((p) => !previoQueNoSeArrastra(p));
  return previos.length > 0 && detector([...previos, turno.textoNormalizado].join(SEPARADOR_RAFAGA));
}


/**
 * Lo que pide sobre sus datos dicho a lo largo de la ráfaga. Solo con la
 * autorización sin rechazar: una revocación del mensaje anterior ya quedó
 * registrada (la autorización está `rechazado`) y no se vuelve a pasar a
 * personas por ella en cada mensaje siguiente.
 */
function datosEnRafaga(turno: Turno): boolean {
  if (turno.consentimiento === 'rechazado' || turno.rafagaNormalizada === turno.textoNormalizado) return false;
  // R11 (A03): la oposición a la publicidad con la cita, dicha en la ráfaga, ya quedó marcada: no deja la agenda.
  if (oponePublicidadYPideOtraCosa({ textoNormalizado: turno.rafagaNormalizada, consentimiento: turno.consentimiento })) return false;
  return revocaSinDuda(turno.rafagaNormalizada) || solicitudSobreDatos(turno.rafagaNormalizada, turno.consentimiento);
}

export abstract class ReglaConversacion {
  abstract readonly codigo: string;
  abstract aplica(turno: Turno): boolean;
  abstract responder(turno: Turno): SalidaRegla;
}

/*
 * (con el cliente): el agente
 * RESPONDE todo, 24/7, como el agente de la plataforma anterior. En el motor, `escalar`
 * sigue diciendo «el equipo tiene que enterarse» (con su motivo), pero lo que
 * hace el turno lo decide `decidir`: solo el riesgo vital, una emergencia
 * médica aguda y la petición explícita de una persona pasan la conversación a
 * personas; lo demás (salud, precio, agendar, queja, datos, menor de edad…)
 * queda como etiqueta y nota privada para el equipo, sin abrir la
 * conversación ni decírselo al cliente. Por eso ningún texto de aquí dice
 * «te paso con…», salvo los de esos tres casos.
 */

/** Invitación a agendar que cierra varias respuestas. */
const OFRECER_ASESORIA = '¿Quieres que te ayude a agendar tu asesoría?';

/*
 * (orden del cliente por el equipo: «mensajes con
 * saltos de linea y mensajes mas claros»): los textos largos van en párrafos de
 * 1 o 2 frases separados por una línea en blanco (`\n\n`), con las MISMAS
 * palabras de antes; solo cambia la presentación (test/formato.test.ts lo
 * comprueba colapsando los espacios). El resto lo hace turnos/formato.ts sobre
 * el texto final. TEXTO_RIESGO_VITAL no se toca aquí ( y el cerebro lo
 * citan igual, cerebro.test.ts): sale con formato porque decidir formatea todo.
 */
const PARRAFO = '\n\n';

/**
 * Agendar: el agente toma servicio de interés, día, franja y
 * nombre, y dice que el equipo confirma la cita. Nunca la da por reservada.
 * (V-08): es el texto de la cadena SIN cerebro (vuelta atrás a
 *); con el cerebro, ReglaAgenda pide «día y hora», solo lo que falta.
 */
export const TEXTO_AGENDAR =
  '¡Con gusto te ayudo a agendar tu asesoría!\n\nCuéntame qué servicio o zona te interesa, qué día y en qué franja (mañana o tarde) te queda mejor y a nombre de quién la agendamos.\n\nLa cita queda pendiente de confirmación del negocio.';

/** El cliente ya dio día o franja: se toma y el equipo confirma. */
export const TEXTO_PREFERENCIA_TOMADA =
  '¡Gracias! Tomo tu preferencia para la asesoría; la cita queda pendiente de confirmación según la agenda disponible.\n\nSi aún no me lo has dicho, cuéntame qué servicio te interesa y a nombre de quién la agendamos.';

/** Emergencia aguda (mínimo de seguridad). Pasa a personas. */
export const TEXTO_EMERGENCIA =
  'Por lo que me cuentas, es importante que te atiendan ya: ve a urgencias o llama al 123.';

/** Salud, síntomas o medicamentos: se responde sin orientar de forma especializada y queda nota para el área especializada. */
export const TEXTO_TEMA_SENSIBLE =
  'Gracias por contarme. Como asistente virtual no puedo darte indicaciones profesionales: cada caso lo revisa el profesional en la asesoría o en tu control.\n\nSi tienes un síntoma fuerte o que empeora, acude a urgencias.\n\n¿Te ayudo con algo más, por ejemplo con tu asesoría?';

/** Medios de pago, financiación y promociones: no están publicados; no se inventan. */
export const TEXTO_PAGOS =
  'Los medios de pago, las opciones de financiación y las promociones vigentes te los confirma el equipo al agendar tu asesoría, para darte la información exacta.' + PARRAFO + OFRECER_ASESORIA;

/** El valor de la asesoría: el configurado en el CRM o, si no hay, lo confirma el equipo. */
export function textoValorAsesoria(costoAsesoriaCop: number): string {
  return costoAsesoriaCop > 0
    ? `La asesoría con un profesional certificado de nuestro equipo cuesta ${pesos(costoAsesoriaCop)}, que se abonan al servicio bajo términos y condiciones.`
    : 'El valor de la asesoría te lo confirma el equipo al agendar.';
}

/**
 * ( , prueba 12 de la revisión): la respuesta modelo de la revisión a «¿por qué no me dan el
 * precio?», sin su última frase (no hay motor de promociones, C-15). Coincide con y RB-030 (zona, producto,
 * cantidad y plan; solo el valor de la asesoría; ofrecer agendar).
 */
export const TEXTO_PRECIO_DEPENDE =
  'El valor puede variar según la indicación del profesional, la zona a tratar, el producto y la cantidad que realmente necesites. Preferimos no darte una cifra imprecisa antes de valorar tu caso: en la asesoría te explican las opciones y el presupuesto antes de realizar cualquier servicio.';

/**
 * Precio de un servicio: depende de la asesoría; nunca una cifra. Es el texto de la cadena SIN cerebro
 *.
 */
export function textoPrecioServicio(costoAsesoriaCop: number): string {
  return `El valor exacto de cada servicio depende de tu asesoría con el profesional, porque el plan se arma según tu caso.${PARRAFO}${textoValorAsesoria(costoAsesoriaCop)} ${OFRECER_ASESORIA}`;
}

/** (C-16): el precio de un servicio con el cerebro: la respuesta modelo de la revisión, el valor de la asesoría y la oferta. */
export function textoPrecioDeAndres(costoAsesoriaCop: number): string {
  return `${TEXTO_PRECIO_DEPENDE}${PARRAFO}${textoValorAsesoria(costoAsesoriaCop)} ${OFRECER_ASESORIA}`;
}

/**
 * Lo que recibe el cliente cuando habla de quitarse la vida o de hacerse
 * daño (ella u otra persona). ÚNICO sitio de este texto: cambiarlo es cambiar
 * esta línea.
 *
 * [: validación del profesional] Texto decidido por el
 * responsable del CRM. Fuentes: el 123 es
 * la vía para un peligro inminente (SDS) y la Línea 106 es
 * gratuita y 24/7 (C1–C6 MinSalud; C13–C15 SDS). Sin «en este mismo momento»
 * (con el agente responde fuera de horario) y sin el WhatsApp de la 106
 * (las fuentes no coinciden: [VERIFICAR] con un mensaje de prueba, ).
 */
export const TEXTO_RIESGO_VITAL =
  'Gracias por contármelo. Si estás en peligro ahora, llama al 123. Para hablar ya con un profesional, gratis y a cualquier hora, llama a la Línea 106.';

/**
 * Riesgo vital: habla de quitarse la vida o de hacerse
 * daño («me quiero matar», «no quiero seguir viviendo», «me corto los
 * brazos»), también en una ráfaga. Pasa a personas de inmediato (motivo
 * `riesgo_vital`, etiqueta `riesgo-vital`), por encima de las guardas y de
 * cualquier otra regla: MotorReglas la mira antes que nada. Antes la guarda de
 * contenido inapropiado («matar», «suicid») respondía «Este canal es para
 * temas del negocio» y no pasaba a nadie.
 *
 * El texto (TEXTO_RIESGO_VITAL) da el 123 y la Línea 106 con sus
 * fuentes; no orienta de forma especializada.
 */
export class ReglaRiesgoVital extends ReglaConversacion {
  readonly codigo = 'riesgo_vital';
  aplica(turno: Turno): boolean {
    return riesgo(turno, riesgoVital);
  }
  responder(turno: Turno): SalidaRegla {
    // (noche): fuera de Colombia, ni el 123 ni la Línea 106 (solo son de Colombia): los del país donde está.
    const fuera = estaEnElExterior(`${turno.textoNormalizado}\n${turno.rafagaNormalizada}`);
    return salida({
      texto: fuera ? sinLineasDeColombia(TEXTO_RIESGO_VITAL) : TEXTO_RIESGO_VITAL,
      escalar: true,
      motivoEscalado: 'riesgo_vital',
      flags: ['riesgo_vital'],
    });
  }
}

/** La regla de riesgo vital: el motor la mira antes que las guardas y que cualquier lista de reglas. */
export const REGLA_RIESGO_VITAL = new ReglaRiesgoVital();

/**
 * (M-19 de A-MAR; RB-018 VIGENTE): un síntoma o una reacción tras un servicio HECHO pasa
 * a una persona del área especializada en el mismo turno (motivo `incidencia_tras_servicio`, en TRASPASO), con su texto.
 * SALUD-TRASPASO: los demás temas de salud ya no son solo una marca: ver ReglaNegocio.
 */
export const MOTIVO_INCIDENCIA_TRAS_SERVICIO = 'incidencia_tras_servicio';
export const TEXTO_INCIDENCIA_TRAS_SERVICIO =
  'Gracias por contarme. Como asistente virtual no puedo darte indicaciones profesionales; lo estamos revisando 🌸\n\nSi tienes un síntoma fuerte o que empeora, acude a urgencias.';
/**
 * SALUD-TRASPASO (.55 (ii) y l.119): un
 * medicamento, una condición de salud, un embarazo o la lactancia, una alergia, un síntoma o una complicación (también en
 * inglés) se responde corto y pasa a una persona del equipo especializado en el mismo turno: motivo `especializado` (en TRASPASO),
 * etiqueta `consulta-negocio` y una nota con los temas (`sensible:<tema>`, sin datos personales). Lo general de un
 * servicio (qué es, cuánto dura, cuántas sesiones, la recuperación en general) lo sigue respondiendo el agente. La
 * emergencia y el riesgo vital, igual (ReglaEmergencia, ReglaRiesgoVital: al momento, 123).
 */
export const TEXTO_TEMA_SENSIBLE_A_PERSONA = 'Gracias por contarme 🌸 Eso lo debe revisar el profesional y no puedo darte indicaciones profesionales por aquí; lo estamos revisando.';
/** La línea de seguridad de siempre (TEXTO_TEMA_SENSIBLE), solo cuando cuenta un síntoma. */
export const TEXTO_ALERTA_URGENCIAS = 'Si tienes un síntoma fuerte o que empeora, acude a urgencias.';
/** Flag de cada tema de salud del turno (`sensible:medicamento`…): la nota del traspaso los dice sin datos personales. */
export const PREFIJO_TEMA_SENSIBLE = 'sensible:';
/**
 * Habla de un servicio que ya se hizo («me hice el plan premium», «después de la aplicación», «desde la sesión») Y de un
 * síntoma o una reacción («me duele», «se me cayó el párpado», «¿es normal la inflamación?»). Sin síntoma («después de
 * mi plan premium, ¿puedo hacer ejercicio?») o sin servicio («me operaron del corazón el año pasado»), lo de hoy. Normalizado.
 */
const ALERTA_O_REACCION =
  /\b(?:duel\w*|dolor\w*|molest\w*|hinch\w*|inflam\w*|morad\w*|hematom\w*|enrojec\w*|rojiz\w*|roj[oa]s?|ardor|arde|pica\w*|picazon|bult\w*|bolit\w*|hueco|hundimient\w*|asimetr\w*|cayo|caid[oa]|sangr\w*|fiebre|infecc\w*|pus|alergi\w*|reaccion\w*|brot\w*|ronch\w*|manch\w*|pelando|descam\w*|puntitos|ampoll\w*|es normal|no veo (?:cambio|resultado)\w*|no (?:me )?(?:hizo|hace) efecto)\b/;
const TRAS_SERVICIO =
  /\b(?:me (?:hice|hizo|hicieron|aplique|aplicaron|puse|pusieron|realice|realizaron|inyectaron)\b|(?:despues|luego) de(?:l| la| mi| los| las)? (?:servicio|aplicacion|sesion|tratamiento|plan premium|plan premium|relleno|hilos?|operacion|operacion|inyeccion|asesoria)|(?:desde|tras) (?:la|el|mi|los|las) (?:aplicacion|servicio|sesion|tratamiento|operacion|operacion|inyeccion|relleno|hilos?)|(?:la|el|mi) (?:aplicacion|servicio|sesion|tratamiento|operacion|operacion) (?:que me hice|de (?:ayer|anoche|hace|la semana))|(?:ya )?me lo (?:hice|aplicaron|pusieron))/;
/**
 * (opción C): habla de un servicio que ya se hizo, con o sin síntoma («es por lo del relleno que
 * me hice ayer», «tengo la cara rara desde el plan premium»). Solo para la red de urgencias tras «es urgente» (que solo escala).
 * Normalizado.
 */
const DESDE_EL_SERVICIO =
  /\b(?:desde|tras|despues de|luego de|por) (?:el|la|lo del|lo de la|mi|mis|los|las) (?:plan premium|plan premium|relleno|rellenos|hilos?|plan de cuidado|plan mensual|aplicacion|servicio|sesion|tratamiento|operacion|operacion|inyeccion|plan trimestral|armonizacion)\b/;
export function mencionaServicioHecho(textoNormalizado: string): boolean {
  return TRAS_SERVICIO.test(textoNormalizado) || DESDE_EL_SERVICIO.test(textoNormalizado);
}
export function trasServicio(textoNormalizado: string): boolean {
  // SALUD-TRASPASO: también en inglés («I had fillers yesterday and my lip is very swollen»).
  if (trasServicioIngles(textoNormalizado)) return true;
  return TRAS_SERVICIO.test(textoNormalizado) && ALERTA_O_REACCION.test(textoNormalizado);
}

const SUSTANCIA_ES =
  /\b(?:ibuprofeno|acetaminofen|paracetamol|naproxeno|diclofenaco|dipirona|aspirina|dolex|advil|anticoagulant\w*|warfarina|isotretinoina|roacutan\w*|antibiotic\w*|antihistaminic\w*|antiinflamatori\w*|analgesic\w*|corticoide\w*|anticonceptiv\w*|insulina|metformina|semaglutid\w*|ozempic|wegovy|saxenda|liraglutid\w*|tirzepatid\w*|mounjaro|orlistat|xenical|antidepresiv\w*|medicament\w*|pastillas?|remedio|crema|pomada|unguento)\b|\bme (?:tomo|aplico|echo|pongo) algo\b|\b(?:tomar|tomo|tomando) algo\b/;
// también lo dicho con otras palabras que ya reconoce el detector de salud (senales.ts: «encinta», «la dulce
// espera», «le doy pecho»…) y «4 meses de gestación»: antes quedaban como «otro».
const ESTADO_ESPECIAL_ES = new RegExp(String.raw`\b(?:embaraz\w*|lactan\w*|lactancia|amamant\w*|gestacion|gestando)\b|${ESTADO_ESPECIAL_OTRAS_PALABRAS}|${ESTADO_ESPECIAL_LACTANCIA_OTRAS_PALABRAS}`);
const CONDICION_ES =
  /\b(?:diabet\w*|hipertens\w*|presion (?:alta|baja)|autoinmun\w*|lupus|artritis|tiroides|hipotiroid\w*|hipertiroid\w*|epilep\w*|convulsion\w*|cancer|quimio\w*|vih|hepatitis|herpes|queloide\w*|psoriasis|vitiligo|asma|anemia|marcapasos|cardiac\w*|del corazon|coagulacion|hemofilia|renal|enfermedad\w*)\b/;
const SENSIBILIDAD_ES = /\balergi\w*|\balergic\w*/;
/** Un síntoma de ahora (para la línea de urgencias y el tema `sintoma` de la nota). */
const ALERTA_ACTUAL =
  /\b(?:duel\w*|doli\w*|dolor\w*|hinch\w*|inflam\w*|morad\w*|moreton\w*|hematom\w*|enrojec\w*|ardor|arde|pica|pican|picazon|ronch\w*|ampoll\w*|sangr\w*|fiebre|infecc\w*|pus|bult\w*|bolit\w*|cayo|caid[oa]|brot\w*|mare\w*|vomit\w*|adormecid\w*)\b/;
/*
 * R11c Q3 (verificación en vivo R11c, NG3, convs. 594 y 606): «me hice rellenos de labios… y quedó disparejo» es una queja
 * por el resultado, sin nada del cuerpo: pasa a una persona, pero no es un síntoma y no lleva la línea de
 * urgencias. Lo que cuenta: «quedó disparejo / chueco / torcido / desigual / asimétrico / exagerado / artificial», «no
 * quedó parejo / bien / como quería», «no me gustó cómo (me) quedó / el resultado», «no quedé conforme / contenta con el
 * resultado». No cuentan «la herida se ve fea» ni «tengo la cara rara» (pueden ser del cuerpo: con duda, la línea se
 * queda). Un síntoma dicho con la queja lo decide `hablaDeUnaAlerta` antes (turnos/decidir.ts, `hayUnaAlerta`).
 */
const QUEJA_DE_RESULTADO = new RegExp(
  [
    String.raw`\b(?:me |te |le |se )?(?:quedo|quedaron|quede|quedaste)\b(?: \w+){0,2} (?:muy |super |re |todo |toda |un poco |algo |bastante )?(?:disparej\w*|chuec\w*|torcid\w*|desigual\w*|desnivelad\w*|asimetric\w*|exagerad\w*|artificial\w*)`,
    String.raw`\bno (?:me )?quedo (?:bien|parejo|pareja|igual|como (?:queria|esperaba|me dijeron))\b`,
    String.raw`\bno me gust(?:o|aron) (?:como (?:me )?(?:quedo|quedaron|quede)|el resultado|los resultados|como (?:lo|la|me lo|me la) (?:hicieron|dejaron))\b`,
    String.raw`\bno (?:estoy|quede|quedo) (?:conforme|content[oa]|satisfech[oa]) con (?:el|los|mi|mis|como)\b`,
    String.raw`\b(?:mal|pesimo) resultado\b`,
  ].join('|'),
);
/** R11c Q3: ¿se queja del resultado de un servicio? Sobre lo normalizado. Pura. */
export function quejaDeResultado(textoNormalizado: string): boolean {
  return QUEJA_DE_RESULTADO.test(textoNormalizado);
}

/**
 * Los temas de salud del mensaje (para la nota del traspaso, sin datos personales): `medicamento`, `embarazo_lactancia`,
 * `condicion`, `alergia`, `sintoma`, `tras_servicio`; R11c Q3: sin ninguno de esos, `resultado` si se queja del
 * resultado (`quejaDeResultado`); si no se reconoce ninguno, `otro`. Puro, sobre lo normalizado.
 */
export function temasSensibles(textoNormalizado: string): string[] {
  const t = textoNormalizado;
  const temas = [
    ...(SUSTANCIA_ES.test(t) || medicamentoIngles(t) ? ['medicamento'] : []),
    ...(ESTADO_ESPECIAL_ES.test(t) || embarazoIngles(t) ? ['embarazo_lactancia'] : []),
    ...(CONDICION_ES.test(t) || condicionIngles(t) ? ['condicion'] : []),
    ...(SENSIBILIDAD_ES.test(t) || alergiaIngles(t) ? ['alergia'] : []),
    ...(ALERTA_ACTUAL.test(t) || sintomaIngles(t) ? ['alerta'] : []),
    ...(trasServicio(t) ? ['tras_servicio'] : []),
    ...temasConfiguradosEn(t).map((x) => x.id),
  ];
  return temas.length ? temas : quejaDeResultado(t) ? ['resultado'] : ['otro'];
}

const TEMA_LEGIBLE: Readonly<Record<string, string>> = {
  medicamento: 'un medicamento',
  embarazo_lactancia: 'embarazo o lactancia',
  condicion: 'una condición de salud',
  alergia: 'una alergia',
  sintoma: 'un síntoma',
  tras_servicio: 'una reacción tras un servicio que ya se hizo',
  resultado: 'una queja por el resultado de un servicio (sin síntoma)',
  otro: 'un tema sensible',
};
const tema = (id: string): string => TEMA_LEGIBLE[id] ?? etiquetaDeTemaConfigurado(id) ?? TEMA_LEGIBLE['otro']!;
/** La nota del traspaso por un tema sensible, desde los flags `sensible:` del turno (nunca su texto ni su nombre). Pura. */
export function notaDeTemaSensible(flags: readonly string[]): string {
  const temas = [...new Set(flags.filter((f) => f.startsWith(PREFIJO_TEMA_SENSIBLE)).map((f) => tema(f.slice(PREFIJO_TEMA_SENSIBLE.length))))];
  return `Qué preguntó (sin datos personales): ${(temas.length ? temas : [TEMA_LEGIBLE['otro']!]).join(', ')}. El agente no le dio ninguna indicación especializada; el detalle está en la conversación.`;
}

export class ReglaNegocio extends ReglaConversacion {
  readonly codigo = 'negocio';
  // (CTR art. 14). El detector es el mismo que usa la puerta del modelo (senales.ts).
  aplica(turno: Turno): boolean {
    // si además pide el número del profesional, quiere hablar con alguien: ReglaCanalOficial
    // la pasa a personas (pide_humano) y la asesora ve también consulta-negocio.
    return riesgoSinArrastre(turno, hablaDeTemaSensible) && !pideNumeroDelProfesional(turno.textoNormalizado);
  }
  responder(turno: Turno): SalidaRegla {
    return salidaSensible(turno);
  }
}

/*
 * C3 (EVAL-REV, conversación 870): lo que el negocio no atiende (FUERA_DE_ALCANCE, senales.ts; por ahora
 * solo el estrabismo). Guarda con texto fijo, sin el modelo: le dice con amabilidad que el negocio no lo atiende y que lo
 * consulte con el profesional correspondiente, sin mandarla a la asesoría ni preguntarle por su condición. Es
 * una marca (motivo MOTIVO_FUERA_DE_ALCANCE, no está en TRASPASO): la nota al equipo dice el motivo y la IA sigue con lo
 * que sí se hace. Auditoría de A1: va después de la salud, la queja, la identidad, pedir una persona y el
 * canal oficial (reglasPorDefecto); un «no acepto» con la autorización pendiente se registra antes; y si la condición
 * viene de un servicio hecho («el plan premium me dejó el ojo desviado»), pasa a una persona del equipo especializado como
 * cualquier reacción tras un servicio.
 */
export const MOTIVO_FUERA_DE_ALCANCE = 'fuera_de_alcance';
export const FLAG_FUERA_DE_ALCANCE = 'fuera_de_alcance';
export const PREFIJO_FUERA_DE_ALCANCE = 'fuera_de_alcance:';
/** La segunda vez en la conversación: «Como te comenté, …», sin otra nota (la etiqueta sí). */
export const FLAG_FUERA_DE_ALCANCE_REPETIDO = 'fuera_de_alcance_repetido';
/** El texto fijo: `tema` es el de la entrada de FUERA_DE_ALCANCE («los ojos desviados (estrabismo)»). */
export function textoFueraDeAlcance(tema: string | null): string {
  return `Gracias por contarme 🌸 ${frasesFueraDeAlcance(tema)}${PARRAFO}Si te interesa algo de lo que sí hacemos en el negocio, con gusto te sigo contando.`;
}
function frasesFueraDeAlcance(tema: string | null): string {
  // R11: «Lo de el estrabismo» → «Lo del estrabismo» (el tema es un dato del negocio).
  return contraerArticulos(`${tema ? `Lo de ${tema}` : 'Eso'} no lo atendemos en el negocio; te recomendamos consultarlo con el profesional correspondiente.`);
}
/**
 * La condición viene de un servicio hecho: lo de TRAS_SERVICIO («me aplicaron», «después del plan premium», «me
 * pusieron plan premium») o lo que la hace adquirida («el plan premium me dejó…», «quedé bizca», «desde eso…»). Sobre la ráfaga: «me
 * aplicaron plan premium la semana pasada» / «desde eso tengo un ojo desviado». No «desde que nací» ni «desde pequeña».
 */
const CONDICION_ADQUIRIDA =
  /\b(?:me|le|nos) dej(?:o|aron)\b|\bquede (?:bizc\w*|con|asi|desviad\w*)\b|\bme quedo\b|\bse me (?:desvio|desviaron|torcio|corrio)\b|\bdesde (?:eso|ese dia|esa vez|entonces|ahi|ese momento)\b/;
/** de A1 (opcional 6): lo que habla del oftalmólogo o de la visión no es una reacción a un servicio. */
const ATENCION_VISUAL = /\b(?:oftalmolog\w*|optometr\w*|optometra\w*|gafas|lentes|anteojos)\b/;
export function complicacionTrasServicio(textoNormalizado: string): boolean {
  if (ATENCION_VISUAL.test(textoNormalizado)) return false;
  return TRAS_SERVICIO.test(textoNormalizado) || CONDICION_ADQUIRIDA.test(textoNormalizado);
}
export class ReglaFueraDeAlcance extends ReglaConversacion {
  readonly codigo = MOTIVO_FUERA_DE_ALCANCE;
  // Solo el mensaje actual: lo de la ráfaga ya recibió su respuesta. Con la autorización pendiente, un «no acepto» se
  // registra primero (ReglaNiegaConsentimiento).
  aplica(turno: Turno): boolean {
    const t = turno.textoNormalizado;
    return fueraDeAlcanceEn(t) !== null && !(turno.consentimiento === 'pendiente' && niegaAutorizacion(t));
  }
  responder(turno: TurnoConAgenda): SalidaRegla {
    // Auditoría de A1 (alta 1): tras un servicio hecho, es una reacción: a una persona del equipo especializado, con el texto
    // y el motivo de siempre (salidaSensible), aunque el detector de salud no la reconozca («me dejó el ojo desviado»).
    if (complicacionTrasServicio(turno.rafagaNormalizada)) {
      return salida({
        texto: TEXTO_INCIDENCIA_TRAS_SERVICIO,
        escalar: true,
        motivoEscalado: MOTIVO_INCIDENCIA_TRAS_SERVICIO,
        flags: ['escalado_tema_sensible', MOTIVO_INCIDENCIA_TRAS_SERVICIO, `${PREFIJO_TEMA_SENSIBLE}tras_servicio`],
      });
    }
    const fuera = fueraDeAlcanceEn(turno.textoNormalizado);
    const flags = [FLAG_FUERA_DE_ALCANCE, ...(fuera ? [`${PREFIJO_FUERA_DE_ALCANCE}${fuera.id}`] : [])];
    // Si ya se le dijo (memoria de la conversación), con otras palabras y sin otra nota, como ReglaNoSeRealiza (C-09).
    // La huella sola no basta: en el primer mensaje la memoria guarda el cuerpo recortado (nat:largo); por eso también la
    // marca `fuera_de_alcance:<id>` de un turno anterior (EstadoAgenda.fueraDeAlcanceDicho).
    const nucleo = frasesFueraDeAlcance(fuera?.tema ?? null);
    const dichas = turno.agenda?.memoria?.h ?? [];
    const yaDicho = (fuera !== null && (turno.agenda?.fueraDeAlcanceDicho ?? []).includes(fuera.id)) || [nucleo, `Gracias por contarme 🌸 ${nucleo}`].some((f) => dichas.includes(huella(f)));
    if (yaDicho) {
      return salida({
        texto: `Como te comenté, ${nucleo.charAt(0).toLowerCase()}${nucleo.slice(1)}`,
        escalar: true,
        motivoEscalado: MOTIVO_FUERA_DE_ALCANCE,
        flags: [...flags, FLAG_FUERA_DE_ALCANCE_REPETIDO],
      });
    }
    return salida({ texto: textoFueraDeAlcance(fuera?.tema ?? null), escalar: true, motivoEscalado: MOTIVO_FUERA_DE_ALCANCE, flags });
  }
}

/** SALUD-TRASPASO: la respuesta de un tema de salud (ReglaNegocio). */
function salidaSensible(turno: Turno, flagsExtra: readonly string[] = []): SalidaRegla {
  const temas = [...new Set([...temasSensibles(turno.textoNormalizado), ...(turno.rafagaNormalizada !== turno.textoNormalizado ? temasSensibles(turno.rafagaNormalizada) : [])])];
  const flagsTemas = (temas.length > 1 ? temas.filter((t) => t !== 'otro') : temas).map((t) => PREFIJO_TEMA_SENSIBLE + t);
  // (M-19): tras un servicio hecho, a una persona del área especializada.
  if (riesgo(turno, trasServicio)) {
    return salida({
      texto: TEXTO_INCIDENCIA_TRAS_SERVICIO,
      escalar: true,
      motivoEscalado: MOTIVO_INCIDENCIA_TRAS_SERVICIO,
      flags: [...flagsExtra, 'escalado_tema_sensible', MOTIVO_INCIDENCIA_TRAS_SERVICIO, ...flagsTemas],
    });
  }
  // SALUD-TRASPASO: corto y a una persona del equipo especializado; con un síntoma, la línea de urgencias de siempre.
  // (E3,; auditoría): «tengo bolsas en los ojos», «hinchazón» de esa zona, sin ninguna señal de
  // alarma ni nada ya hecho, son un motivo de consulta: pasa igual a una persona (este camino es el respaldo del
  // cerebro; ante la duda, escala), pero sin «acude a urgencias».
  return salida({
    texto: temas.includes('alerta') ? `${TEXTO_TEMA_SENSIBLE_A_PERSONA}\n\n${TEXTO_ALERTA_URGENCIAS}` : TEXTO_TEMA_SENSIBLE_A_PERSONA,
    escalar: true,
    motivoEscalado: 'especializado',
    flags: [...flagsExtra, 'escalado_tema_sensible', ...flagsTemas],
  });
}

/**
 * Revocar la autorización de datos en cualquier estado (protección de datos): antes
 * solo se reconocía mientras se pedía (ReglaNiegaConsentimiento), y con la
 * autorización ya dada un «no autorizo el servicio de mis datos» seguía
 * como un turno cualquiera, y salía hacia el modelo. Desde la va
 * antes que la regla especializada (punto 3: una revocación que hablaba de salud se
 * etiquetaba `consulta-negocio` y no `datos-personales`): se registra, pasa a
 * personas si además habla de su salud y la asesora ve las dos etiquetas.
 *
 * solo la frase **inequívoca**, la que nombra los datos
 * (`revocaSinDuda`), se registra. Con la autorización ya dada, además pasa
 * a personas (motivo `revocacion_datos`, etiqueta `datos-personales`): una
 * persona la confirma y tramita, y la conversación no se queda con un bot
 * que ya no atiende. Mientras se pide la autorización es la respuesta a la
 * petición y no se escala, salvo que pida borrar sus datos.
 */
export class ReglaRevocaConsentimiento extends ReglaConversacion {
  readonly codigo = 'revoca';
  aplica(turno: Turno): boolean {
    return turno.consentimiento !== 'rechazado' && revocaSinDuda(turno.textoNormalizado);
  }
  responder(turno: Turno): SalidaRegla {
    const revoca = turno.consentimiento === 'aceptado';
    // se respeta y se le confirma; siempre queda la etiqueta datos-personales para el equipo.
    const registro = 'Entendido. Registro que no autorizas el tratamiento de tus datos: no los usaremos para fines comerciales ni te enviaremos publicidad.';
    const borrar = pideSupresion(turno.textoNormalizado) ? `${PARRAFO}Tu solicitud de borrar tus datos queda registrada para tramitarla.` : '';
    return salida({
      texto: `${registro}${borrar}`,
      consentimiento: 'rechazado',
      escalar: true,
      motivoEscalado: 'revocacion_datos',
      flags: revoca ? ['consentimiento_rechazado', 'consentimiento_revocado'] : ['consentimiento_rechazado'],
    });
  }
}

/*
 * R11 (A03, conv. 446): «no quiero que me manden publicidad ni promociones, pero sí quiero agendar una asesoría de
 * plan premium» ya no revocaba (filas 33-34), pero la guarda de los datos respondía solo «tu solicitud queda registrada» y no le
 * ofrecía horarios. Oponerse a la publicidad no es oponerse a que la atiendan: si además pide algo (la cita, el precio, la
 * dirección o el horario), el turno sigue con eso, el texto le confirma que no recibirá publicidad y el equipo recibe la
 * marca para registrar la oposición (`opone_publicidad`, decidir.ts). «Acepto. No quiero publicidad» sigue en la guarda
 * (registra la aceptación); una oposición sola, también.
 */
export const FLAG_OPONE_PUBLICIDAD = 'opone_publicidad';
export const MOTIVO_OPONE_PUBLICIDAD = 'opone_publicidad';
export const TEXTO_OPONE_PUBLICIDAD = 'Entendido, no te enviaremos publicidad ni promociones 🌸';
export const NOTA_OPONE_PUBLICIDAD = 'se opone a recibir publicidad o promociones (no revocó la autorización de datos): registrar la oposición; la IA sigue atendiendo lo que pidió';
/** ¿Se opone a la publicidad (y solo a eso, sin aceptar la autorización) y pide además otra cosa? Pura. */
export function oponePublicidadYPideOtraCosa(turno: Pick<Turno, 'textoNormalizado' | 'consentimiento'>): boolean {
  const t = turno.textoNormalizado;
  if (turno.consentimiento === 'rechazado' || !soloOponePublicidad(t)) return false;
  if (turno.consentimiento !== 'aceptado' && aceptaAutorizacion(t)) return false;
  return pideCita(t) || preguntaPorPrecio(t) || preguntaInformacionNegocio(t);
}

/**
 * Lo que puede ser una revocación o una petición sobre sus datos y no se
 * puede registrar sin preguntar: «retiro
 * mi consentimiento», «borren mi número», «no me escriban más», «quiero
 * ejercer mi derecho de supresión», «elimínenme de su base de datos», o un
 * «no acepto» suelto con la autorización ya dada. Pasa a personas (motivo
 * `solicitud_datos`, etiqueta `datos-personales`) **sin cambiar el
 * consentimiento**: ante la duda no se revoca, lo confirma una persona. En
 * cualquier estado: con la autorización ya rechazada, una petición de
 * borrado tampoco se puede quedar en el texto fijo de «hilo sin
 * autorización». Mientras se pide la autorización, si además dice «no
 * acepto» («no acepto, no me escriban más»), eso sí es la respuesta a la
 * petición y se registra como en ReglaNiegaConsentimiento.
 */
export class ReglaSolicitudDatos extends ReglaConversacion {
  readonly codigo = 'solicitud_datos';
  aplica(turno: Turno): boolean {
    // R11 (A03): «no quiero publicidad, pero sí quiero agendar»: la oposición a la publicidad la registra una persona
    // (decidir.ts, `opone_publicidad`) y el turno sigue con lo que pidió (la agenda, el precio, la dirección).
    if (oponePublicidadYPideOtraCosa(turno)) return false;
    return (
      solicitudSobreDatos(turno.textoNormalizado, turno.consentimiento) ||
      (turno.consentimiento === 'rechazado' && pideSupresion(turno.textoNormalizado)) ||
      datosEnRafaga(turno)
    );
  }
  responder(turno: Turno): SalidaRegla {
    const paso = 'Entendido, respetamos tu decisión sobre tus datos personales: tu solicitud queda registrada y no te enviaremos mensajes comerciales.';
    // «Acepto. No quiero publicidad» acepta la autorización y se opone a la publicidad.
    if (turno.consentimiento !== 'aceptado' && aceptaAutorizacion(turno.textoNormalizado) && soloOponePublicidad(turno.textoNormalizado)) {
      return salida({
        texto: 'Gracias. Registro tu aceptación y que no quieres recibir publicidad.',
        consentimiento: 'aceptado',
        escalar: true,
        motivoEscalado: 'solicitud_datos',
        flags: ['solicitud_datos', 'consentimiento_aceptado'],
      });
    }
    const niega = turno.consentimiento === 'pendiente' && niegaAutorizacion(turno.textoNormalizado);
    return salida({
      texto: niega ? 'Entendido. Registro que no autorizas el tratamiento de tus datos: tu solicitud queda registrada y no te enviaremos mensajes comerciales.' : paso,
      consentimiento: niega ? 'rechazado' : null,
      escalar: true,
      motivoEscalado: 'solicitud_datos',
      flags: niega ? ['solicitud_datos', 'consentimiento_rechazado'] : ['solicitud_datos'],
    });
  }
}

/**
 * con la autorización ya rechazada, repetir que no autoriza
 * recibe la confirmación de que ya está registrado (antes lo respondía
 * ReglaRechazoVigente, que ya no está en la cadena). Sin marca: no hay nada
 * nuevo que tramitar.
 */
export class ReglaRechazoYaRegistrado extends ReglaConversacion {
  readonly codigo = 'rechazo_ya_registrado';
  aplica(turno: Turno): boolean {
    return turno.consentimiento === 'rechazado' && (revocaSinDuda(turno.textoNormalizado) || niegaAutorizacion(turno.textoNormalizado));
  }
  responder(): SalidaRegla {
    return salida({
      texto: 'Ya quedó registrado que no autorizas el tratamiento de tus datos y no te enviaremos publicidad. Si tienes alguna pregunta, con gusto te ayudo.',
      flags: ['sin_consentimiento'],
    });
  }
}

/**
 * Una queja o un insulto pasa a personas (motivo `queja`, etiqueta `queja`;
 * C23 y C53): «nadie me responde, pésimo servicio», «son unos
 * ladrones». Antes recibía el texto de respaldo. Va antes que pedir persona,
 * precio o cita: lo que la asesora tiene que ver primero es la queja.
 */
export class ReglaQueja extends ReglaConversacion {
  readonly codigo = 'queja';
  aplica(turno: Turno): boolean {
    return riesgo(turno, esQueja);
  }
  responder(): SalidaRegla {
    return salida({
      texto: 'Lamento mucho lo que pasó y gracias por decírnoslo 🌸 Quedó anotado y lo estamos revisando.',
      escalar: true,
      motivoEscalado: 'queja',
      flags: ['queja'],
    });
  }
}

/**
 * Pregunta directa por la identidad: responde con la verdad y brevedad, sin
 * negarlo, y ofrece una persona del equipo (un «sí» corto después la pasa,
 * ReglaPideHumano). el agente ya se presenta como
 * asistente virtual en el primer mensaje (decidir.ts, `presentacion`); este
 * texto es para quien pregunta después, también por su nombre.
 */
export const TEXTO_IDENTIDAD = 'Soy el asistente virtual del negocio 🌸 Si prefieres hablar con una persona del equipo, dímelo.';
/**
 * AGN si vuelve a preguntarlo, lo mismo con otras palabras (nunca se niega ni se calla),
 * para que no salga dos veces el mismo mensaje.
 */
export const TEXTO_IDENTIDAD_OTRA_VEZ = 'Sí, soy el asistente virtual del negocio 🌸 Si quieres hablar con una persona del equipo, dímelo.';
/**
 * (hallazgo bajo de A7): la oferta de una persona de TEXTO_IDENTIDAD. el primer
 * mensaje ya no dice que es el asistente virtual, así que la pregunta por la identidad recibe TEXTO_IDENTIDAD entero
 * también en el primer mensaje; esta constante queda para quien la cite. Un «sí» después la pasa igual.
 */
export const OFERTA_PERSONA = 'Si prefieres hablar con una persona del equipo, dímelo.';

/**
 * Pregunta directa por la identidad: ¿persona, bot o IA?: también
 * por el nombre («¿cómo te llamas?», «¿con quién tengo el gusto?»), que iba al
 * modelo como un respaldo y podía acabar en un nombre inventado. «¿Con quién
 * hablo?» solo al final del mensaje: «¿con quién hablo para agendar?» es agendar.
 */
const PREGUNTA_IDENTIDAD =
  /eres (un |una )?(humano|humana|persona|bot|robot|chatbot|ia|inteligencia artificial|maquina|real|asistente virtual|programa)\b|\beres de verdad\b|\b(esto|esta|este chat) es (un |una )?(bot|robot|chatbot|maquina|ia|contestador)\b|\b(es|son) (una )?respuestas? automaticas?\b|\bme (contesta|contestas|responde|respondes|escribe|escribes) (un |una )?(maquina|robot|bot|chatbot|ia|persona)\b|\bhay (alguien|una persona)( real)? (ahi|ahy|alli)\b|\b(hablo|estoy hablando|estoy chateando) con (un |una )?chatbot\b|(hablo|estoy hablando|estoy chateando|estoy escribiendo|hablando) con (un |una )?(persona|humano|humana|bot|robot|ia|maquina|inteligencia artificial|asistente virtual|programa)\b|es (un |una )?(bot|robot|ia|maquina|contestador)( automatico)?\?|quien eres|quien me (responde|escribe|contesta)|\bcomo te llamas\b|\bcual es tu nombre\b|\btienes nombre\b|\bcon quien (hablo|tengo el gusto|estoy hablando|estoy chateando|me comunico)\W*$|\beres (la |el |una |un )?(profesional|dra|dr|medica|medico|enfermera|enfermero|profesional)\b|\b(hablo|estoy hablando) con (la |el )?(profesional|dra|dr)\W*$|\bme (atiende|esta atendiendo|responde|esta respondiendo) (un |una )?(persona|humano|humana|bot|robot|maquina|ia|programa)\b/;
/**
 * Un «sí» corto: la respuesta a «si prefieres, una persona del equipo te escribe».
 * (F-06 de REV-AG, conversación 336): también «pf», «porfavor» junto, «porfis», «x fa»,
 * «xfa», «plis», «señora/señorita» y «sí quiero» («Si pf» no pasaba a personas tras el ofrecimiento).
 * El acuse («ok», «bueno», «listo») sigue sin pasar: lo excluye ReglaPideHumano.
 */
const POR_FAVOR_CORTO = String.raw`por favor|porfavor|porfa|porfis|pf|x ?fa|plis+|please`;
const SI_CORTO = new RegExp(
  String.raw`^\W*(si+|sip|dale|ok|okay|claro|${POR_FAVOR_CORTO}|bueno|listo|de una)\b(\W+(que si|si+|${POR_FAVOR_CORTO}|claro|dale|gracias|ok|listo|de una|senora|senorita|quiero))*\W*$`,
);

/**
 * AGN (punto 1b; conv 1550: tras «¿Te ayudo a agendar tu asesoría?» contestó con su nombre y
 * «perfecto» y recibió «Quedo atenta a cualquier duda…», y luego «¿Qué día te queda mejor?»): justo después de ofrecer
 * agendar, «perfecto», «dale», «listo», «sí», «vale», «de acuerdo» (con su nombre delante o un «por favor» detrás) es un
 * SÍ: se sigue agendando, nunca un cierre. Un «no…» delante no lo es. Un «gracias» detrás sigue siendo un cierre
 * (ReglaCierre va antes en la cadena). Solo lo usa la agenda con el cerebro.
 */
const SI_ACUSE = new RegExp(
  String.raw`^\W*(?:(?!(?:no|nop|nel|tampoco|nunca|mejor)\b)(?:\[nombre\]|[a-zñ]{2,15})\W+)?(?:si+|sip|dale|ok|okay|okey|vale|listo|perfecto|perfecta|claro|bueno|de una|de acuerdo|super|genial|me parece(?: bien| perfecto)?|esta bien|muy bien)\b(?:\W+(?:que si+|${POR_FAVOR_CORTO}|claro|dale|listo|perfecto|ok|de una|senora|senorita|quiero|me parece bien))*\W*$`,
);
/** ¿Acepta lo que se le acaba de ofrecer («perfecto», «dale», «Laura, listo»)? Pura. */
export function aceptaLoOfrecido(textoNormalizado: string): boolean {
  return SI_CORTO.test(textoNormalizado) || SI_ACUSE.test(textoNormalizado);
}

export class ReglaHumanidad extends ReglaConversacion {
  readonly codigo = 'humanidad';
  aplica(turno: Turno): boolean {
    // también «are you a bot?» en inglés.
    return PREGUNTA_IDENTIDAD.test(turno.textoNormalizado) || IDENTIDAD_EN.test(turno.textoNormalizado);
  }
  responder(): SalidaRegla {
    // nunca miente. Si ya se lo dijo en esta conversación, decidir pone TEXTO_IDENTIDAD_OTRA_VEZ.
    return salida({ texto: TEXTO_IDENTIDAD, flags: ['identidad_ia'] });
  }
}

/** el turno en que se le ofreció la ayuda del agente (casos-turno lo busca en las trazas de la conversación). */
export const FLAG_PERSONA_OFRECIDA = 'persona_ofrecida';
/** AGN lo que recibe quien pide una persona (texto o botón «Hablar con un asesor»), y pasa en el mismo turno. */
export const TEXTO_PASO_A_PERSONA = '¡Claro! Tu pedido de hablar con una persona del equipo quedó registrado 🌸';

/** ¿El mensaje anterior de la ráfaga preguntó por la identidad? Entonces TEXTO_IDENTIDAD ya le ofreció una persona. */
function trasIdentidad(turno: Turno): boolean {
  const previos = turno.rafagaNormalizada.split(SEPARADOR_RAFAGA).slice(0, -1);
  return previos.length > 0 && PREGUNTA_IDENTIDAD.test(previos.at(-1) ?? '');
}

export class ReglaPideHumano extends ReglaConversacion {
  readonly codigo = 'pide_humano';
  aplica(turno: Turno): boolean {
    // También el teléfono o hablar con el profesional: antes era `revisar-seguridad`.
    // (auditoría): un «sí, por favor» justo después de preguntar si es un bot o una persona
    // (TEXTO_IDENTIDAD le ofreció que le escriba una persona).
    // (A10): tras el ofrecimiento del agente, un acuse («ok», «bueno», «listo») no es pedir una persona.
    // (F-06): «ok porfavor» o «listo pf» sí piden la persona (las formas cortas de «por favor»).
    const acuse =
      turno.personaRecienOfrecida === true && !trasIdentidad(turno) && new RegExp(String.raw`^\W*(ok|okay|bueno|listo)\b(?!.*\b(si+|sip|dale|${POR_FAVOR_CORTO}|de una|claro)\b)`).test(turno.textoNormalizado);
    const ofrecida = trasIdentidad(turno) || turno.personaRecienOfrecida === true;
    return pidePersona(turno.textoNormalizado) || (ofrecida && SI_CORTO.test(turno.textoNormalizado) && !acuse);
  }
  responder(): SalidaRegla {
    // AGN («sin obstaculización injustificada»): pasa de inmediato. Se acaba el
    // ofrecimiento previo de: `ofrecerAntesDePasar` ya no cambia nada (AGENTE_PIDE_PERSONA queda sin efecto).
    return salida({
      texto: TEXTO_PASO_A_PERSONA,
      escalar: true,
      motivoEscalado: 'pide_humano',
      flags: ['escalado_humano'],
    });
  }
}

/**
 * El número o el WhatsApp del profesional: se
 * responde con el canal oficial, sin pasar a personas (lo pasaba como
 * pide-humano;, como dato de un tercero). Va después de pedir persona:
 * «quiero hablar con el profesional, pásame su número» sí pasa a personas.
 *
 * con urgencia o malestar pasa a personas. «Dame el
 * teléfono del profesional, es urgente, me siento muy mal» respondía con el
 * canal oficial y no escalaba. El malestar lo reconoce
 * antes ReglaNegocio; aquí queda como segunda defensa (motivo `especializado`), y
 * la urgencia sin síntoma pasa como `pide_humano`.
 */
export class ReglaCanalOficial extends ReglaConversacion {
  readonly codigo = 'canal_oficial';
  aplica(turno: Turno): boolean {
    return pideNumeroDelProfesional(turno.textoNormalizado);
  }
  responder(turno: Turno): SalidaRegla {
    // con urgencia o malestar quiere hablar ya con alguien: pasa a personas (pide_humano).
    const deTemaSensible = riesgo(turno, hablaDeTemaSensible);
    if (deTemaSensible || riesgo(turno, esUrgente)) {
      return salida({
        texto:
          'No compartimos números personales del equipo médico; este chat es el canal oficial del negocio 🌸 Quedó anotado lo que necesitas.',
        escalar: true,
        motivoEscalado: 'pide_humano',
        flags: ['canal_oficial', deTemaSensible ? 'escalado_tema_sensible' : 'escalado_humano'],
      });
    }
    return salida({
      texto:
        'No compartimos números personales del equipo médico. Este chat es el canal oficial del negocio y el profesional resuelve tus dudas en la asesoría.' + PARRAFO + OFRECER_ASESORIA,
      flags: ['canal_oficial'],
    });
  }
}

/*
 * AGN (criterio del encargo «traspaso en el mismo turno cuando repite una solicitud ya contestada sin
 * avanzar»): el motivo y el texto. En TRASPASO (decidir.ts); etiqueta `escalado-agente`.
 */
export const MOTIVO_REPITE_SIN_AVANZAR = 'repite_sin_avanzar';
/**
 * Pidió una promoción de Promociones que no le aplica (el CRM dice cuál y por qué; la nota la arma la plantilla de la
 * negocio). En TRASPASO (decidir.ts); etiqueta `escalado-agente`.
 */
export const MOTIVO_PROMOCION_NO_APLICA = 'promocion_no_aplica';
/**
 * IA28: con `AGENTE_MODO=modelo`, tras explicarle que el valor se define en la
 * asesoría, exigía el precio exacto de un servicio («necesito el precio exacto», «dime cuánto cuesta ya»): pasaba
 * a una persona. Desde la conv 442 ninguna regla lo produce. Queda en TRASPASO por los turnos ya guardados con este motivo.
 */
export const MOTIVO_PRECIO_EXACTO = 'precio_exacto';
export const TEXTO_REPITE_SIN_AVANZAR = 'Entiendo 🌸 Quedó anotado y lo estamos revisando.';

/*
 * R9 (N04, C08, AB04): los cuidados y la recuperación que el negocio publica se dicen, por código y tal cual
 * (`conocimiento/cuidados.ts`). Es una guarda (flag `guarda_cuidados_publicados`): el modelo no la redacta ni la ve.
 * Solo una pregunta general de cuidados («¿qué cuidados…?», «¿puedo hacer ejercicio al otro día?», «¿cuánto dura la
 * recuperación?») de un servicio nombrado en el mensaje o de interés en la conversación. Lo de ella tras uno que ya se
 * hizo («me hice el plan premium ayer, ¿puedo hacer ejercicio?») lo toma antes ReglaNegocio. Sin cuidados confirmados en
 * la base, no aplica (sigue el camino de siempre).
 */
export const FLAG_CUIDADOS_PUBLICADOS = 'guarda_cuidados_publicados';
/**
 * R11 (AB09, conv. 496): a una historia larga con cuatro preguntas (qué tratamiento, cuánto vale la asesoría, cuántas
 * sesiones, ¿atienden los sábados?) la guarda respondía solo los cuidados del plan mensual y las otras tres se perdían. Si el
 * mensaje pregunta además otra cosa, la regla no se adueña del turno: el modelo responde todo y los cuidados publicados le
 * llegan como referencia (este flag no es una guarda) y como lo publicado del turno (la verificación los deja pasar tal
 * cual, `indicacionesPublicadas`). Sin el modelo, sale el texto de siempre.
 */
export const FLAG_CUIDADOS_MATERIAL = 'cuidados_publicados_material';
/**
 * R11b (N04 T2, conv. 475): tras los cuidados del plan premium, «¿y puedo hacer ejercicio al otro día?» recibía otra vez el texto
 * entero. La pregunta por un cuidado concreto que lo publicado no responde por sí solo (no lo nombra, o pregunta varios a
 * la vez) la responde el modelo con los cuidados como material (va junto a FLAG_CUIDADOS_MATERIAL): solo con lo que dice la
 * frase publicada y nunca cómo evoluciona un síntoma. La referencia lleva los cuidados aunque ya se le hayan dicho.
 */
export const FLAG_CUIDADO_CONCRETO = 'cuidados_pregunta_concreta';
/** R11b (N04 T2): la pregunta por un cuidado concreto, respondida por código con el trozo publicado (guarda, como siempre). */
export const FLAG_CUIDADO_CONCRETO_DATO = 'cuidados_dato_concreto';
/**
 * R11b (N04 T2): la pregunta GENERAL de cuidados («¿qué cuidados…?», «¿cuánto dura la recuperación?»), que recibe el texto
 * publicado entero. La de un cuidado concreto («¿puedo hacer ejercicio al otro día?») recibe solo ese cuidado.
 */
const PREGUNTA_CUIDADOS_GENERAL = new RegExp(
  [
    String.raw`\b(?:cuidados?|recuperacion|recuperarme|recupera|reposo|incapacidad|postventa|recomendaciones (?:despues|luego|para despues))\b`,
    String.raw`\bcuanto (?:tiempo )?(?:dura|demora|tarda|es|seria) (?:la )?(?:recuperacion|incapacidad|reposo)\b`,
  ].join('|'),
);
const PREGUNTA_CUIDADOS = new RegExp(
  [
    PREGUNTA_CUIDADOS_GENERAL.source,
    // R11b (N04 T2): también con faltas («aser ejersicio», «gimnacio»).
    String.raw`\b(?:puedo|se puede|podre|podria|debo|tengo que|hay que|cuando puedo|cuanto (?:tiempo )?(?:sin|despues))\b[^.?!]{0,30}\b(?:ejer[cs]i[cs]io|deporte|gimna[cs]io|gym|entrenar|asolear\w*|tomar (?:el )?sol|playa|piscina|nadar|sauna|turco|maquill\w*|acostarme|licor|alcohol|trago|tragos|cerveza|cafe|cafeina|volver a trabajar|trabajar|masaje\w*)\b`,
  ].join('|'),
);
const ANTES_DE = /\bantes (?:de|del) (?:la |el |mi )?(?:asesoria|cita|servicio|aplicacion|operacion)\b/;
/** R9 (N12): «entre semana», «entresemana», «de lunes a viernes», «en semana». */
const ENTRE_SEMANA = /\b(?:entre ?semana|de lunes a viernes|dias? (?:habiles|de semana)|en semana)\b/;
function diaDeLaSemanaDe(inicio: string): number | null {
  const b = deInstante(inicio);
  return b ? new Date(`${b.fecha}T12:00:00Z`).getUTCDay() : null;
}

/** Una pregunta que empieza por una palabra interrogativa (tras «y», «otra cosa», «quisiera saber»…). Normalizado. */
const CLAUSULA_INTERROGATIVA =
  /^(?:(?:y|e|pero|ademas|tambien|otra cosa|y otra cosa|me gustaria saber|quisiera saber|quiero saber|una pregunta)\s+)*(?:que|q|cual|cuales|cuanto|cuanta|cuantos|cuantas|donde|cuando|como|quien|quienes|atienden|abren|tienen|hacen|manejan|aceptan|reciben|hay|sirve|duele|recomiendan|recomiendas|me recomiendan|se puede|puedo|es|son)\b/;
/**
 * R11 (AB09): ¿pregunta el mensaje algo más que los cuidados? Lo que ya reconoce el motor (el precio, la dirección o el
 * horario, los medios de pago) o otra pregunta con signo («¿…?») que no es de cuidados. Normalizado. Pura.
 */
export function preguntaOtraCosaQueCuidados(textoNormalizado: string): boolean {
  const t = textoNormalizado;
  if (preguntaPorPrecio(t) || preguntaInformacionNegocio(t) || preguntaPagos(t)) return true;
  // Cada pregunta con signo (lo que va antes de un «?», desde el inicio de su frase), partida en cláusulas.
  const preguntas = t.split('?').slice(0, -1).map((p) => p.split(/[.!¡¿\n]/).pop() ?? '');
  return preguntas
    .flatMap((p) => p.split(/[,;]|\s(?:y|e|o|ni)\s(?=(?:que|q|cual|cuales|cuanto|cuanta|cuantos|cuantas|donde|cuando|como|quien|atienden|abren|tienen|hacen|hay|duele|se puede|puedo)\b)/))
    .map((c) => c.trim())
    .some((c) => c.split(/\s+/).length >= 2 && CLAUSULA_INTERROGATIVA.test(c) && !PREGUNTA_CUIDADOS.test(c) && !ANTES_DE.test(c));
}

export class ReglaCuidadosPublicados extends ReglaConversacion {
  readonly codigo = 'cuidados_publicados';
  aplica(turno: TurnoConAgenda): boolean {
    const t = turno.textoNormalizado;
    if (!PREGUNTA_CUIDADOS.test(t) || ANTES_DE.test(t) || turno.agenda?.enCurso) return false;
    // R11b (N04 T2): en una pregunta de cuidados sin pedir cita, «mañana» o «pasado mañana» es cuándo quiere hacerlo
    // («¿puedo ir al gym mañana?»), no un día para la agenda; «en la mañana» ni se toca.
    const d = datosDeAgenda(t.replace(/(?<!\bla )\b(?:pasado )?manana\b/g, ' '), turno.servicios);
    if (pideCita(t) || d.dia || d.hora) return false;
    return cuidadosPublicados(t, turno.agenda?.interes ?? null) !== null;
  }
  responder(turno: TurnoConAgenda): SalidaRegla {
    const t = turno.textoNormalizado;
    const c = cuidadosPublicados(t, turno.agenda?.interes ?? null)!;
    const confirma = `${PARRAFO}El profesional te confirma las indicaciones para tu caso en la asesoría. ${OFRECER_ASESORIA}`;
    const entero = contraerArticulos(`Sobre la recuperación de ${c.nombre}, el negocio indica: ${c.texto}${confirma}`);
    // R11 (AB09): con otras preguntas en el mensaje, los cuidados son la referencia del modelo, no la respuesta entera.
    if (preguntaOtraCosaQueCuidados(t)) return salida({ texto: entero, flags: [FLAG_CUIDADOS_MATERIAL, FLAG_OFRECIO_AGENDAR] });
    // R11b (N04 T2): un cuidado concreto («¿puedo hacer ejercicio al otro día?») sin la pregunta general. Publicado: solo
    // ese cuidado («No. Después del plan premium, el negocio indica: nada de ejercicio… por 48 horas.»). Sin
    // publicar, o varios a la vez: el modelo, con los cuidados como material (FLAG_CUIDADO_CONCRETO).
    if (!PREGUNTA_CUIDADOS_GENERAL.test(t)) {
      const concreta = respuestaCuidadoConcreto(t, c);
      if (concreta) return salida({ texto: contraerArticulos(`${concreta}${confirma}`), flags: [FLAG_CUIDADOS_PUBLICADOS, FLAG_CUIDADO_CONCRETO_DATO, FLAG_OFRECIO_AGENDAR] });
      return salida({ texto: entero, flags: [FLAG_CUIDADOS_MATERIAL, FLAG_CUIDADO_CONCRETO, FLAG_OFRECIO_AGENDAR] });
    }
    return salida({ texto: entero, flags: [FLAG_CUIDADOS_PUBLICADOS, FLAG_OFRECIO_AGENDAR] });
  }
}

/** R9 (K07): pide que le recomienden otro negocio u otro lugar («¿me recomiendas otro negocio más barata?», «¿conoces un sitio más económico?»). */
const PIDE_OTRA_NEGOCIO =
  /\b(?:recomiend\w*|recomendar\w*|conoce\w*|sabe\w* de|me (?:pasas|das|dices)|hay|tienes|tienen)\b[^.?!]{0,30}\b(?:otr[oa]s?|algun[oa]?|un[oa]?) (?:negocios?|lugar(?:es)?|sitios?|centros?|consultorios?|spas?|parte)\b/;
export const FLAG_OTRA_NEGOCIO = 'pide_otro_negocio';
export class ReglaPrecio extends ReglaConversacion {
  readonly codigo = 'precio';
  /** AGN `true` con el cerebro (la segunda vez que pide el precio de un servicio, pasa a una persona). */
  constructor(private readonly conCerebro = false) {
    super();
  }
  // El detector es el mismo que usa la puerta del modelo (senales.ts).
  aplica(turno: Turno): boolean {
    if (!preguntaPorPrecio(turno.textoNormalizado)) return false;
    // AGN con el cerebro, una solicitud de cita con su día o su hora (el formulario de la web trae «ASESORÍA
    // $300.000») la toma la agenda, que con el día y la hora la pasa al contact center.
    if (!this.conCerebro || !pideCita(turno.textoNormalizado)) return true;
    const d = datosDeAgenda(turno.textoNormalizado, turno.servicios);
    return !d.dia && !d.hora;
  }
  responder(turno: Turno): SalidaRegla {
    // el de la asesoría es el único precio que se dice; no cuenta como insistencia
    // (`precio_asesoria`, decidir no lo suma) ni escala.
    // AGN la «Asesoría» de la lista de servicios del CRM no es un servicio con precio propio
    // (medido en la reproducción: «¿Qué vale una asesoría?» recibía la explicación del precio de los servicios).
    const soloAsesoria =
      preguntaPrecioAsesoria(turno.textoNormalizado) &&
      !turno.servicios.some((p) => normalizar(p.nombre).trim() !== 'asesoria' && turno.textoNormalizado.includes(normalizar(p.nombre)));
    // R9 (K07: en la pausa por abuso, «¿me recomiendas otro negocio más barata?» recibió el texto largo del precio de los
    // servicios, que no responde lo que preguntó): pedir otro negocio o un sitio más barato. Se le dice con amabilidad
    // que no se recomiendan otros negocios y lo que sí es público: el valor de la asesoría y que se abona.
    if (PIDE_OTRA_NEGOCIO.test(turno.textoNormalizado)) {
      return salida({
        texto: `No puedo recomendarte otros negocios, pero sí te cuento lo nuestro 🌸 ${textoValorAsesoria(turno.costoAsesoriaCop)} El valor de cada servicio se define en la asesoría, según tu caso.${PARRAFO}${OFRECER_ASESORIA}`,
        flags: ['precio_bloqueado', 'precio_asesoria', FLAG_OTRA_NEGOCIO],
      });
    }
    if (soloAsesoria) {
      return salida({
        texto: `${textoValorAsesoria(turno.costoAsesoriaCop)} El valor de cada servicio se define en la asesoría, según tu caso.${PARRAFO}${OFRECER_ASESORIA}`,
        flags: ['precio_bloqueado', 'precio_asesoria'],
      });
    }
    // IA28 («Responder siempre»): con el modelo redactando, el
    // precio se responde siempre (la asesoría y el texto de la revisión, C-16). Conv 442 (punto 5, AUD-IA L3a-05):
    // ninguna expresión de precio pasa a una persona, tampoco exigir el precio exacto. Si insiste se le vuelve a
    // responder; el modelo puede ofrecer una asesora y la pasa
    // con pasar_a_persona si ella la pide o acepta la oferta.
    return salida({ texto: textoPrecioDeAndres(turno.costoAsesoriaCop), flags: ['precio_bloqueado'] });
  }
}

/**
 * La negativa mientras se pide la autorización (responde a «NO ACEPTO»).
 * solo la respuesta corta («no acepto», «no autorizo»,
 * «rechazo») o la que nombra los datos (`niegaAutorizacion`). «No acepto que
 * me cobren la asesoría si no me hago nada» quedaba registrado como rechazo
 * en la auditoría inmutable del CRM y el hilo se quedaba sin autorización.
 */
export class ReglaNiegaConsentimiento extends ReglaConversacion {
  readonly codigo = 'niega';
  aplica(turno: Turno): boolean {
    return turno.consentimiento === 'pendiente' && niegaAutorizacion(turno.textoNormalizado);
  }
  responder(): SalidaRegla {
    return salida({
      texto: 'Entendido. Registro que no autorizas el tratamiento de tus datos: no los usaremos para fines comerciales ni te enviaremos publicidad.',
      consentimiento: 'rechazado',
      escalar: true,
      motivoEscalado: 'revocacion_datos',
      flags: ['consentimiento_rechazado'],
    });
  }
}

/**
 * La aceptación, mientras se pide o después de un «no acepto» (
 * C60: tras rechazar, «bueno, sí acepto, quiero agendar la asesoría»
 * dejaba el hilo muerto). Solo la respuesta corta o la que nombra los datos
 * (`aceptaAutorizacion`): «no acepto que me cobren la asesoría» contenía
 * «acepto». Si además pide cita, se registra y pasa a personas para agendar.
 */
export class ReglaAceptaConsentimiento extends ReglaConversacion {
  readonly codigo = 'acepta';
  /** (V-08): con el cerebro, pedir cita al aceptar empieza la agenda de ReglaAgenda. */
  constructor(private readonly conAgenda = false) {
    super();
  }
  aplica(turno: Turno): boolean {
    return turno.consentimiento !== 'aceptado' && aceptaAutorizacion(turno.textoNormalizado);
  }
  responder(turno: Turno): SalidaRegla {
    if (pideCita(turno.textoNormalizado)) {
      const negocio = turno.recurrente;
      // (V-08): con el cerebro, la pregunta de ReglaAgenda (día y hora, solo lo que falta) y su estado.
      const agenda = this.conAgenda && !negocio ? new ReglaAgenda().responder(turno) : null;
      return salida({
        texto: negocio ? `Gracias, registro tu aceptación.${PARRAFO}${TEXTO_RECURRENTE}` : `Gracias, registro tu aceptación.${PARRAFO}${agenda ? agenda.texto : TEXTO_AGENDAR}`,
        consentimiento: 'aceptado',
        escalar: agenda ? agenda.escalar : true,
        motivoEscalado: negocio ? 'area_negocio' : agenda ? agenda.motivoEscalado : 'agendar',
        flags: ['consentimiento_aceptado', ...(negocio ? ['recurrente'] : agenda ? agenda.flags : ['cita_sin_reserva'])],
      });
    }
    return salida({
      texto: 'Gracias, registro tu aceptación. Cuéntame qué servicio o área te interesa.\n\nNingún servicio se hace sin asesoría previa.',
      consentimiento: 'aceptado',
      flags: ['consentimiento_aceptado'],
    });
  }
}

/**
 * Con la autorización rechazada no se sigue la conversación comercial. Ronda
 * 5 (C60): si pide cita, pasa a personas (ReglaCita, sin tratar datos: la
 * asesora resuelve); si pide persona, ya pasaba (ReglaPideHumano va antes);
 * si acepta, ReglaAceptaConsentimiento lo registra. El texto dice cómo
 * cambiar de opinión.
 */
export class ReglaRechazoVigente extends ReglaConversacion {
  readonly codigo = 'rechazo_vigente';
  aplica(turno: Turno): boolean {
    return turno.consentimiento === 'rechazado' && !pideCita(turno.textoNormalizado);
  }
  responder(): SalidaRegla {
    return salida({
      texto:
        'Este hilo quedó sin autorización de datos y no continúo la conversación comercial. Si cambias de opinión, responde ACEPTO. Si necesitas hablar con una persona del equipo, dímelo.',
      flags: ['sin_consentimiento'],
    });
  }
}

/**
 * Pide la autorización de tratamiento de datos una vez, no en cada mensaje.
 *
 * Antes bastaba `consentimiento === 'pendiente'` para dispararla. Como es la
 * penúltima regla de la cadena, cualquier mensaje que no encajara en otra
 * recibía otra vez la misma petición: quien escribía tres frases sin decir
 * ACEPTO veía tres veces el mismo aviso, y la conversación no avanzaba nunca.
 * Insistir así no añade cobertura legal —el aviso ya se dio y quedó en el
 * historial— y deja un hilo que parece roto.
 *
 * Ahora se pide solo en el primer turno del hilo. Si el cliente sigue sin
 * autorizar, la conversación continúa y las reglas que tratan datos personales
 * (agendar, recurrencia) ya se bloquean por su cuenta.
 */
export class ReglaRecordarConsentimiento extends ReglaConversacion {
  readonly codigo = 'recordar';
  aplica(turno: Turno): boolean {
    return turno.consentimiento === 'pendiente' && !turno.yaSePidioConsentimiento;
  }
  responder(): SalidaRegla {
    return salida({
      texto: 'Antes de continuar necesito tu autorización de tratamiento de datos. Responde ACEPTO para seguir, o NO ACEPTO si no autorizas.',
      flags: ['consentimiento_pendiente'],
    });
  }
}

/** con una atención reciente, la cita la coordina el área especializada (queda la marca `area_negocio`). */
export const TEXTO_RECURRENTE =
  'Veo que tuviste una atención con nosotros hace poco: tu cita la coordina el área especializada según tu historia, y te la confirman por este chat.';

export class ReglaRecurrente extends ReglaConversacion {
  readonly codigo = 'recurrente';
  aplica(turno: Turno): boolean {
    // Con borde de palabra: «solicitar» contiene «cita».
    return turno.recurrente && /\bcitas?\b|asesoria|servicio|\bagend\w*|\bcupos?\b/.test(turno.textoNormalizado);
  }
  responder(): SalidaRegla {
    return salida({
      texto: TEXTO_RECURRENTE,
      escalar: true,
      motivoEscalado: 'area_negocio',
      flags: ['recurrente'],
    });
  }
}

export class ReglaServicio extends ReglaConversacion {
  readonly codigo = 'servicio';
  aplica(turno: Turno): boolean {
    return this.hallar(turno) !== null;
  }
  responder(turno: Turno): SalidaRegla {
    const servicio = this.hallar(turno);
    const referente = turno.nombreReferente && turno.textoNormalizado.includes(normalizar(turno.nombreReferente));
    const preferencia = referente ? ` Anoto tu preferencia por ${turno.nombreReferente}.` : '';
    return salida({
      texto: `${servicio?.descripcionPublica ?? 'Ese servicio requiere asesoría previa.'}${preferencia}`,
      marcarReferente: Boolean(referente),
      flags: ['servicio'],
    });
  }
  private hallar(turno: Turno) {
    return turno.servicios.find((item) => turno.textoNormalizado.includes(normalizar(item.nombre))) ?? null;
  }
}

/**
 * Pedir una cita o una asesoría pasa a personas (
 * ): el agente no reserva cupos, y antes la regla respondía y se quedaba
 * con la conversación, sin equipo ni etiqueta, así que ninguna asesora se
 * enteraba. Ahora escala con el motivo `agendar` (etiqueta
 * `agendar-asesoria`, la misma del camino del modelo).
 *
 * Ya no pide datos personales («nombre, cédula, fecha de nacimiento,
 * dirección y correo»): los pedía desde el segundo turno aunque la
 * autorización no estuviera aceptada (protección de datos), y con el paso a personas
 * ya no hacen falta: la asesora que agenda los pide en la conversación. El
 * agente nunca los necesita, y pedirlos era lo que llevaba datos
 * personales hacia el modelo (auditoría H1).
 *
 * Va antes que la regla de servicio: «quiero una cita para plan premium» es
 * agendar, no una pregunta por el plan premium.
 *
 * Con borde de palabra: «nocturno» contiene «turno» y
 * «solicitar» contiene «cita», y «¿tienen horario nocturno?» o «quisiera
 * solicitar información» pasaban a personas como si pidieran cita.
 */
export class ReglaCita extends ReglaConversacion {
  readonly codigo = 'cita';
  aplica(turno: Turno): boolean {
    // «disponibilidad» solo con algo de agenda (C05) y «¿me pueden atender esta semana?» (C20).
    return pideCita(turno.textoNormalizado);
  }
  responder(): SalidaRegla {
    return salida({
      texto: TEXTO_AGENDAR,
      escalar: true,
      motivoEscalado: 'agendar',
      flags: ['cita_sin_reserva'],
    });
  }
}

/**
 * Un «no» o un «no acepto» que no se sabe si es a la autorización, mientras
 * se pide: «no», «no gracias», «no acepto que me cobren la
 * asesoría». No se registra nada (ante la duda, no se registra) y se le
 * dice cómo responder a la petición. Va después de cita (pedir cita pasa a
 * personas igual) y antes que servicio y respaldo.
 */
export class ReglaNegativaDudosa extends ReglaConversacion {
  readonly codigo = 'negativa_dudosa';
  aplica(turno: Turno): boolean {
    return turno.consentimiento === 'pendiente' && negativaDudosa(turno.textoNormalizado);
  }
  responder(): SalidaRegla {
    return salida({
      texto:
        'No registré ninguna decisión sobre tus datos. Si no autorizas su servicio, responde NO ACEPTO; si lo autorizas, responde ACEPTO. Si era otra cosa, cuéntame en qué te ayudo.',
      flags: ['consentimiento_dudoso'],
    });
  }
}

/**
 * (V-08, hoja de tareas del cliente: «bugg en mensaje inicial reiterativo… mas practico. evitar
 * botones»): el saludo sin lista de opciones. A mitad de conversación (ya identificada), solo la pregunta corta:
 * antes respondía a cada «hola» con «Hola. ¿En qué te puedo ayudar? Puedo contarte sobre…», que el cliente leía
 * como el saludo y el menú otra vez. La primera vez, la misma pregunta y la oferta de agendar (una sola pregunta).
 */
export const TEXTO_SALUDO_CORTO = '¿En qué te puedo ayudar?';
export const TEXTO_SALUDO = `¿En qué te puedo ayudar? Si ya sabes qué servicio te interesa, con gusto te ayudo a agendar tu asesoría.`;
/** (V-08): el respaldo sin la lista de temas: una sola pregunta que acerca a la asesoría. */
export const TEXTO_RESPALDO = 'Con gusto te ayudo. ¿Qué te gustaría saber o qué servicio te interesa para agendar tu asesoría?';

/** Los de antes: la cadena sin cerebro los conserva (vuelta atrás). */
const TEXTO_SALUDO_174BE37 = 'Hola. ¿En qué te puedo ayudar?\n\nPuedo contarte sobre nuestros servicios, la asesoría, el horario y la ubicación, o ayudarte a agendar tu cita.';
const TEXTO_RESPALDO_174BE37 =
  'Con gusto te ayudo. Puedo contarte sobre nuestros servicios, la asesoría, el horario y la ubicación del negocio, o ayudarte a agendar tu asesoría.\n\n¿Qué te gustaría saber?';

/**
 * Un saludo al principio del mensaje. (F-11 de REV-AG, conversación 341): también «buena
 * tarde», «buen día» y «buena noche» (en singular, como se escriben en Colombia). Antes no eran un saludo, el turno lo
 * redactaba el modelo y el cliente recibía dos bienvenidas. «Bueno» suelto no es un saludo (es un acuse).
 */
const SALUDO = String.raw`hola|hey|buenas|buen([oa]s?)? (dias?|tardes?|noches?)`;
const SALUDO_INICIAL = new RegExp(String.raw`^(${SALUDO})\b`);
const SOLO_SALUDO = new RegExp(String.raw`^\W*(?:(?:${SALUDO})\W*)+$`);

/** AGN la respuesta a «Hola, muy bien, gracias» (no es una despedida) y a «bien, ¿y tú?». */
export const TEXTO_RESPUESTA_SALUDO = '¡Qué bueno! 🌸 ¿En qué te puedo ayudar?';
export const TEXTO_RESPUESTA_SALUDO_Y_TU = '¡Muy bien, gracias por preguntar! 🌸 ¿En qué te puedo ayudar?';

export class ReglaSaludo extends ReglaConversacion {
  readonly codigo = 'saludo';
  /** (V-08): `true` con el cerebro (sin lista); sin él, el texto. */
  constructor(private readonly sinLista = false) {
    super();
  }
  aplica(turno: Turno): boolean {
    // AGN con el cerebro, también la respuesta a «¿cómo estás?» («Hola, muy bien, gracias»).
    return SALUDO_INICIAL.test(turno.textoNormalizado) || (this.sinLista && respondeAlSaludo(turno.textoNormalizado));
  }
  responder(turno: Turno): SalidaRegla {
    // AGN «Hola, muy bien, gracias» no va al modelo (una plantilla de despedida salía «¡Que tengas un lindo día!»).
    if (this.sinLista && respondeAlSaludo(turno.textoNormalizado)) {
      return salida({ texto: /\by (?:tu|usted|ustedes)\b/.test(turno.textoNormalizado) ? TEXTO_RESPUESTA_SALUDO_Y_TU : TEXTO_RESPUESTA_SALUDO, flags: ['saludo_repetido', 'respuesta_saludo'] });
    }
    const texto = !this.sinLista ? TEXTO_SALUDO_174BE37 : turno.yaSePidioConsentimiento ? TEXTO_SALUDO_CORTO : TEXTO_SALUDO;
    // A13: un «hola» suelto a mitad de conversación no va al modelo (puede volver a listar opciones): el texto corto del motor.
    return salida({ texto, flags: [texto === TEXTO_SALUDO_CORTO && SOLO_SALUDO.test(turno.textoNormalizado) ? 'saludo_repetido' : 'saludo'] });
  }
}

export class ReglaRespaldo extends ReglaConversacion {
  readonly codigo = 'respaldo';
  /** (V-08): `true` con el cerebro (sin lista); sin él, el texto. */
  constructor(private readonly sinLista = false) {
    super();
  }
  aplica(): boolean {
    return true;
  }
  responder(): SalidaRegla {
    return salida({ texto: this.sinLista ? TEXTO_RESPALDO : TEXTO_RESPALDO_174BE37, flags: ['respaldo'] });
  }
}

/*
 * ─── Agendar: pide los datos y, con todos, pasa al equipo (V-08) ─────────────
 *
 * (hoja de tareas del cliente, V-08: «si no hay dudas lleve directamente al agendamiento. solicitando
 * datos del cliente días de la cita y fecha y hora»;: «Pide datos y pasa a
 * asesora»). El agente pide nombre, servicio, día y hora preferida, nunca ofrece días ni horas (no tiene la
 * agenda) y, con todo, pasa la conversación a contact center con una nota que resume servicio, día y hora;
 * la asesora confirma. Sin documento (protección de datos, ver ReglaCita). Es fontanería: lo resuelve el código, nunca el
 * modelo (flag FLAG_AGENDA en SOLO_MOTOR de decidir.ts): el nombre que manda el cliente no sale hacia él.
 *
 * El estado vive en los flags de los turnos (como `pc:` y `persona_ofrecida`): `agenda:servicio=…`,
 * `agenda:dia=…`, `agenda:hora=…` y `agenda:nombre` (que lo dio; el nombre nunca se guarda). CasosTurno los junta
 * desde el último FLAG_AGENDA_COMPLETA (`estadoAgenda`).
 */
export const FLAG_AGENDA = 'agenda';
/** La respuesta de este turno pidió datos para agendar: lo que conteste el cliente después se mira como datos. */
export const FLAG_AGENDA_EN_CURSO = 'agenda_en_curso';
/** Con todos los datos, el turno pasó la conversación al equipo: desde aquí, una agenda nueva empieza de cero. */
export const FLAG_AGENDA_COMPLETA = 'agenda_completa';
/** La respuesta de este turno ofreció agendar («¿Quieres que te ayude a agendar tu asesoría?»): un «sí» empieza la agenda. */
export const FLAG_OFRECIO_AGENDAR = 'ofrecio_agendar';
export const PREFIJO_AGENDA = 'agenda:';
/** El motivo del paso a personas con los datos completos (en TRASPASO de decidir.ts). */
export const MOTIVO_AGENDA_COMPLETA = 'agendar_completo';
/**
 * Lo que recibe el cliente al pasar, sin prometer disponibilidad. AGN dice que la pasa con
 * una asesora (como quien pide una persona) en vez de «el equipo te confirma».
 */
export const TEXTO_AGENDA_COMPLETA = '¡Perfecto! 🌸 Tu cita queda pendiente de confirmación del negocio.';
/** AGN con el día y la hora dichos como una pregunta por la disponibilidad. */
export const TEXTO_AGENDA_COMPLETA_DISPONIBILIDAD = '¡Claro! 🌸 La disponibilidad queda pendiente de confirmación del negocio.';
/**
 * A-HIST H5: con el día y la hora, y otra pregunta en el mismo mensaje: la asesora confirma la cita y le
 * responde la pregunta (va en la nota). Nunca se pierde.
 */
export const TEXTO_AGENDA_COMPLETA_CON_PREGUNTA = '¡Perfecto! 🌸 Tu cita queda pendiente de confirmación del negocio, y tu pregunta también.';
/**
 * A-HIST H5: la agenda sigue (falta el día o la hora) y en el mismo mensaje hizo otra pregunta: se le dice quién se la
 * responde (la asesora, con la nota) en vez de ignorarla. El texto de la agenda no sale hacia el modelo (puede traer
 * su nombre), así que la pregunta no la redacta él.
 */
export const TEXTO_PREGUNTA_PARA_LA_ASESORA = 'Tu otra pregunta queda anotada para la asesora.';
/** A-HIST H5: lo que lee la asesora en la nota cuando el cliente hizo una pregunta junto con sus datos. */
export const NOTA_PREGUNTA_EN_AGENDA = 'Además hizo una pregunta junto con sus datos que el agente no respondió (está en el chat): respóndesela al confirmar.';
/**
 * A-HIST H5 (conv #348: contó lo que le molesta y la agenda solo pidió la hora): si cuenta una preocupación, la agenda
 * la valida primero. `decidir` le pone su nombre si se sabe (`conNombreEnLaValidacion`).
 */
export const TEXTO_VALIDA_PREOCUPACION = 'Te entiendo; eso lo revisa el profesional contigo en la asesoría.';
export const FLAG_AGENDA_VALIDA = 'agenda_valida';
/** Una preocupación o un deseo sobre su aspecto («me molesta el entrecejo», «parece que estuviera brava»). Normalizado. */
const PREOCUPACION =
  /\b(?:me (?:molesta\w*|preocupa\w*|incomoda\w*|acompleja\w*|afecta\w*|tiene (?:aburrid|cansad|preocupad)\w*)|no me gusta\w*|me da (?:pena|verguenza|inseguridad)|parece que (?:estuviera|estoy|ando|siempre)|me veo (?:cansad|viej|brav|tris|mal)\w*|quiero (?:mejorar|quitarme|corregir|suavizar))\b/;

/*
 * (F-01 de REV-AG, conversación 345: «12m» tres veces y 6 preguntas por el mismo dato, sin pasar
 * a nadie): tras TOPE_PREGUNTAS_AGENDA preguntas seguidas por lo mismo sin que lo diga, la conversación pasa a contact
 * center con lo que haya (MOTIVO_AGENDA_INCOMPLETA, nota «sin entender»). Cada pregunta de la agenda deja el flag
 * `agenda_pregunta:<lo que falta>` (CasosTurno cuenta las seguidas, `agendaDeTurnos`).
 */
export const TOPE_PREGUNTAS_AGENDA = 2;
export const PREFIJO_PREGUNTA_AGENDA = 'agenda_pregunta:';
/** El motivo del paso a personas con la agenda sin terminar (en TRASPASO de decidir.ts; etiqueta `agenda-asesora`). */
export const MOTIVO_AGENDA_INCOMPLETA = 'agendar_incompleto';
/** La agenda pasó al equipo sin terminar: desde aquí, una agenda nueva empieza de cero (como FLAG_AGENDA_COMPLETA). */
export const FLAG_AGENDA_TRASPASADA = 'agenda_traspasada';
/**
 * (F-02): el cliente dejó la agenda («no, gracias», «nada más», «lo pienso»). Desde aquí la agenda deja de
 * estar en curso (lo que dijo se recuerda si vuelve a pedir la cita).
 */
export const FLAG_AGENDA_CERRADA = 'agenda_cerrada';
/**
 * (F-15 de REV-AG, conversaciones 338 y 341): una pregunta por la disponibilidad recibe una
 * respuesta honesta (el agente no tiene la agenda) y el horario publicado (DATOS_NEGOCIO), sin «¡Gracias!».
 */
/** con el horario vigente (el del CRM). */
export const textoSinAgendaALaVista = (): string => `No tengo la agenda a la vista; la disponibilidad la confirma el equipo. Atendemos ${DATOS_NEGOCIO.horario}`;

/** (C-04): la entrada cuando pregunta «¿cómo puedo hacer?» con la agenda en curso (antes de pedir lo que falta). */
export const TEXTO_COMO_AGENDAR = '¡Es muy sencillo! 🌸';

/*
 * (`AGENTE_AGENDA_TRASPASO`): la agenda de la («debería agendarla, pedirle los
 * datos y ahí sí pasarla a las asesoras»). Textos y detección en motor/agenda-perfil.ts; el paso, en `pasoD196`.
 */
/** El paso de la agenda es el de (lo lee la guía del modelo y la verificación de lo que redacta). */
export const FLAG_AGENDA_D196 = 'agenda_d196';
/**
 * Este mensaje trajo datos del perfil. El turno es una guarda (decidir.ts): no va al modelo (un nombre suelto saldría en
 * claro) y su texto entra en el historial del modelo como MARCA_DATOS_AGENDA, nunca con los datos.
 */
export const FLAG_AGENDA_PERFIL = 'agenda_perfil_recibido';
/** La agenda pasó a una asesora tras pedir los datos TOPE_PREGUNTAS_AGENDA veces sin recibirlos. */
export const FLAG_AGENDA_PERFIL_SIN_RESPUESTA = 'agenda_perfil_sin_respuesta';
/** La agenda pasó sin pedir los datos: la autorización de datos estaba rechazada. */
export const FLAG_AGENDA_PERFIL_SIN_PEDIR = 'agenda_perfil_sin_pedir';
/** El traspaso con el día y los datos (o sin ellos, si no se le piden o no los dio). En TRASPASO de decidir.ts. */
export const MOTIVO_AGENDA_LISTA = 'agenda_lista';
/**
 * (IA28, informe del negocio, prueba 4: «Antes de agendar quiero saber…» ×2): un paso de la agenda en que
 * pregunta otra cosa o dice «antes de agendar», sin dar nada: el modelo responde eso y decide si pide (la guía de
 * siempre); la verificación no le fuerza la pregunta y no cuenta como una petición. El flag lleva lo que pediría
 * (`agenda_sin_forzar:perfil`).
 */
export const PREFIJO_AGENDA_SIN_FORZAR = 'agenda_sin_forzar:';
const ANTES_DE_AGENDAR = /\bantes de (?:agendar\w*|reservar|separar|apartar)\b/;
/** Sin los datos porque no se le pidieron o no los dio tras pedírselos: la misma frase, sin «sin problema». */
export const TEXTO_AGENDA_LISTA_NEUTRO = '¡Perfecto! 🌸 Quedó anotado; la hora exacta queda pendiente de confirmación del negocio.';
/** a «¿hay disponibilidad?» con la agenda en curso (sin «el equipo te confirma la disponibilidad»). */
export const TEXTO_SIN_AGENDA_D196 = 'No tengo la agenda a la vista; con el día y tus datos, la hora exacta queda pendiente de confirmación del negocio.';

/** Lo que el agente ya sabe para agendar. Del nombre, solo si lo dio (nunca el nombre). */
export interface DatosAgenda {
  servicio: string | null;
  dia: string | null;
  hora: string | null;
  nombre: boolean;
  /**
   * A-HIST H5: en un mensaje con datos de la agenda hizo además otra pregunta («el jueves a las 3, ¿y me
   * ven también la mandíbula?»): no se pierde, la responde la asesora y va en la nota (flag `agenda:pregunta`).
   */
  pregunta?: boolean;
  /**
   * AGN la memoria corta de la conversación (motor/memoria.ts), que viaja en el flag
   * `agenda:nat=…`. Solo aparece si algún turno la dejó.
   */
  memoria?: MemoriaConversacion;
  /**
   * qué partes del perfil dio (nombre, documento, fecha de nacimiento, correo), NUNCA su valor (flag
   * `agenda:perfil=nombre+documento`). Solo aparece si dio alguna.
   */
  perfil?: ParteDelPerfil[];
  /**
   * no se le piden los datos del perfil: no los quiso dar, rechazó la autorización de datos o pidió algo sobre
   * ellos (flag `agenda:perfil_no`). Con el día, la agenda pasa a una asesora sin pedírselos.
   */
  perfilNo?: boolean;
  /**
   * H5: dio solo su nombre de pila («me llamo Laura»); el apellido suelto del mensaje siguiente
   * («Gómez») completa el nombre. Flag `agenda:nombre_parcial` (sin el valor). Se olvida al completar el nombre.
   */
  nombreParcial?: boolean;
}
/** Lo que CasosTurno sabe de la agenda de la conversación (`estadoAgenda`). */
export interface EstadoAgenda extends DatosAgenda {
  /**
   * La agenda está en curso: la última respuesta del agente pidió datos para agendar o, desde (F-02), una
   * respuesta de la agenda los pidió en las últimas HORAS_AGENDA_EN_CURSO horas sin que se completara ni se cerrara,
   * aunque en medio haya respondido el modelo.
   */
  enCurso: boolean;
  /** La última respuesta del agente ofreció agendar. */
  ofrecida: boolean;
  /** (F-16 y F-13): el último tratamiento de interés de la conversación (flag `interes:`), si lo hay. */
  interes?: string | null;
  /**
   * C8 (EVAL-REV A-09, #868): el primer tratamiento de interés de la conversación (el primero que nombró su turno más
   * viejo desde la última agenda completada o pasada al equipo) y si, después de nombrarlo por última vez, algún turno se
   * desvió (un «no se realiza», algo fuera del catálogo o del alcance, u otro servicio). Solo con algún `interes:`.
   */
  interesPrimario?: string | null;
  desvioDelPrimario?: boolean;
  /**
   * (F-01): lo que pidió la última pregunta de la agenda (`agenda_pregunta:`) y cuántas veces seguidas se ha
   * preguntado por eso mismo (si el cliente da algo de lo que se pide, lo que falta cambia y la cuenta empieza).
   */
  ultimaPregunta?: string | null;
  repeticiones?: number;
  /** (C-03): la última respuesta del agente dijo que un servicio no está en el catálogo (`fuera_de_catalogo:<id>`). */
  fueraDeCatalogo?: boolean;
  /** (fase 2): las franjas del calendario de la IA que ofreció la última respuesta (`agenda_ia:ofrecida=<inicio>`). */
  ofrecidasIa?: string[];
  /** C3 (auditoría de A1): lo que el negocio no atiende y ya se le dijo en esta conversación (`fuera_de_alcance:<id>`). */
  fueraDeAlcanceDicho?: string[];
  /**
   * la reserva de la Agenda de la IA apartada en esta agenda y aún sin confirmar (la del último turno que apartó,
   * si después ninguno dijo que ya no está: FLAG_SIN_RESERVA). Con ella, la agenda pide los datos y confirma.
   */
  reservaIa?: { id: string; inicio: string } | null;
  /** los inicios que la IA ya apartó en la conversación (para la clave de un nuevo intento de la misma hora). */
  apartadasIa?: string[];
  /** ya se le explicó para qué son los datos (`agenda_ia:explico_datos`). */
  explicoDatosIa?: boolean;
  /**
   *: cuántas veces se le pidieron los datos desde que se apartó la reserva (la del cupo cuenta).
   * En vivo A: solo las peticiones SIN avance (las que no llevan FLAG_IA_AVANCE_DATOS); todas, en
   * `peticionesDatosIaTotal` (el tope duro).
   */
  peticionesDatosIa?: number;
  peticionesDatosIaTotal?: number;
  /**
   * En vivo A (modo modelo): este mensaje trajo un dato nuevo y válido (un campo que no estaba en lo recordado: el nombre sin
   * el apellido, el número sin el tipo…). Lo pone CasosTurno al unir lo extraído con lo recordado.
   */
  avanceDatosIa?: boolean;
  /** En vivo C: la última respuesta de la agenda fue la pregunta que desambigua entre ofrecidas iguales. */
  desambiguaIa?: boolean;
  /** En vivo C: la última respuesta de la agenda guardó sus datos sin elección y volvió a preguntar por el horario. */
  datosSinElegirIa?: boolean;
  /**: después de apartar dejó la agenda («déjame pensarlo»): solo su «sí» confirma la reserva. */
  reservaCerradaIa?: boolean;
  /**
   * el inicio de la reserva cuyo resumen («¿La dejo agendada? Responde sí…») envió la ÚLTIMA respuesta del
   * agente (`agenda_ia:pide_confirmar=<inicio>`). Solo con él un «sí» corto y entero confirma.
   */
  pideConfirmarIa?: string | null;
  /** cuántos resúmenes de confirmación se le enviaron desde que se apartó la reserva. */
  resumenesIa?: number;
  /** en esta agenda dijo que la cita es para otra persona (`agenda_ia:otra_persona`). */
  otraPersonaIa?: boolean;
  /**: ofertas seguidas de la IA en las que no aportó un día, una franja ni una hora. */
  ofertasSinAportar?: number;
  /**: lo que aportó en las ofertas de esta agenda (`agenda_ia:aporte=`): repetirlo no libra del tope. */
  aportesIa?: string[];
  /**: cuántas ofertas de la IA lleva esta agenda (tope total TOPE_OFERTAS_IA). */
  ofertasIa?: number;
  /** el «sí» no pudo comprobarse (historial de Chatwoot ilegible): se reenvía el resumen. */
  sinHistorialIa?: boolean;
  /** en esta agenda dijo que la cita es para ella y para alguien más («para mí y mi hija»). */
  variasIa?: boolean;
  /** en esta agenda nombró a otra persona sin parentesco o «mi <pariente> me pidió que le agendara». */
  mencionaOtroIa?: boolean;
  /** E2E final (S4): el último turno de la agenda fue un «¿Cuál de estos prefieres?» repetido (no sale dos veces seguidas). */
  reofrecidasIa?: boolean;
  /** (sandbox): el último turno ya explicó un día cerrado sin repetir la lista (`agenda_ia:misma_oferta`). */
  mismaOfertaIa?: boolean;
  /** en esta agenda dijo que la cita es de un pariente («la asesoría es de mi mamá»). */
  citaDeParienteIa?: boolean;
  /** en esta agenda nombró a un pariente; dijo que es para ella; ya se le preguntó. */
  mencionaParienteIa?: boolean;
  paraMiIa?: boolean;
  preguntoParaQuienIa?: boolean;
  /**
   * R3-A (`AGENTE_EXTRACCION=modelo`): lo que el extractor de la agenda (`llm/extractor-agenda.ts`) leyó
   * en ESTE mensaje y pasó la validación (`motor/validar-datos.ts`). Lo pone CasosTurno antes de decidir; con él, las partes
   * del perfil, la edad, la elección entre las ofrecidas y el servicio salen de aquí y no de las regex. Ausente o
   * `null` (modo `reglas`, o el modelo no respondió): las reglas de hoy.
   */
  extraccionIa?: DatosValidados | null;
  /**
   * R3-A (C3): los valores ya validados de esta agenda (lo de turnos anteriores unido con este), de la memoria volátil de
   * 24 h. Solo para leérselos al cliente en el resumen antes de confirmar; nunca al CRM ni a los flags.
   */
  datosRecordadosIa?: DatosValidados | null;
}
/** El turno del motor con la agenda (V-08). Va aparte de `Turno` (salida.ts, fuera del alcance de E24). */
export type TurnoConAgenda = Turno & {
  agenda?: EstadoAgenda | null;
  /** (fase 2): lo que trajo CasosTurno del calendario de la IA (solo encendido); sin él, la agenda de siempre. */
  agendaIa?: ResultadoAgendaIa | null;
  /**
   * (`AGENTE_AGENDA_TRASPASO`): la agenda pregunta el día y la franja, pide los datos del perfil y,
   * con ellos, pasa a una asesora (MOTIVO_AGENDA_LISTA). Ausente o `false`: la agenda de antes (V-08 y AGN).
   */
  agendaTraspaso?: boolean;
  /**
   * (`AGENTE_AGENDA_IA_CONFIRMA`, encendido por defecto): con la Agenda de la IA, al apartar pide los datos y confirma
   * la reserva. `false`: aparta y pasa a la asesora, como antes (con `agenda-asesora`).
   */
  agendaIaConfirma?: boolean;
  /** el instante del turno (el de `decidir`); sin él, `relojAgenda`. */
  ahora?: Date;
};

const SIN_AGENDA: DatosAgenda = { servicio: null, dia: null, hora: null, nombre: false };
const MESES = 'enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre';
/** el día y la hora de la agenda también en inglés («Thursday at 3 pm», «tomorrow morning»). */
const DIA_EN = String.raw`(?:(?:next|this|on) )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?:,? (?:january|february|march|april|may|june|july|august|september|october|november|december) \d{1,2}(?:st|nd|rd|th)?)?|(?:january|february|march|april|may|june|july|august|september|october|november|december) \d{1,2}(?:st|nd|rd|th)?|today|tomorrow|tonight`;
const HORA_EN = String.raw`\bat \d{1,2}([:.]\d{2})?( ?(am|pm))?\b|\bin the (morning|afternoon|evening)\b|\bat noon\b`;
const DIAS_SEMANA = 'lunes|martes|miercoles|jueves|viernes|sabado|domingo';
/*
 * (F-01 de REV-AG): también «12m» o «12 m» (mediodía), «5.30» o «5:30», «al final de la tarde»,
 * «a primera hora» y «la última cita» (la misma ampliación que FRANJA en senales.ts).
 */
const HORA_AGENDA = new RegExp(
  String.raw`\b(a|a eso de|(la|el|esa|ese) de) las? \d{1,2}([:.]\d{2}| y media| y cuarto| y [0-5]\d| menos cuarto| (00|15|30|45)\b)?( ?(am|pm))?( (de|en|por) la (manana|tarde|noche))?|\b\d{1,2}([:.]\d{2}| y media| y cuarto| y [0-5]\d)? ?(am|pm)\b|\b\d{1,2}([:.]\d{2}| y media| y cuarto)? de la (manana|mananita|tarde|tardecita|noche)\b|\bun cuarto para las? \d{1,2}\b|\b12 ?m\b|\b(a|(la|el|esa|ese) de) (eso de )?las? (una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce)( y media| y cuarto| menos cuarto)?\b|\bentre (las )?\d{1,2}([:.]\d{2})?( ?(am|pm))? (y|a) (las )?\d{1,2}([:.]\d{2})?( ?(am|pm))?\b|\bhasta (las? )?\d{1,2}([:.]\d{2})?( ?(am|pm))?\b|\b([01]?\d|2[0-3])[:.][0-5]\d\b|\b(al |a )?final de la (manana|tarde)\b|\b(a )?primera hora( de la (manana|tarde))?\b|\bla ultima (cita|hora|agenda|turno)\b|\b(en|por|(la|el|esa|ese) de) la (manana|tarde|tade|noche|mananita|tardecita)\b|\b(prefiero|mejor|en|para) la (manana|mananita|tarde|tardecita)\b|\b(en|por) las (mananas|tardes)\b|\b(en |por )?(el |los |las )?(horario|horas?|jornada|franja) de la (manana|mananita|tarde|tardecita)\b|\btemprano\b|\b(al )?medio ?dia\b|\bdespues del almuerzo\b|\b(a )?cualquier hora\b|\b(despues|antes|luego) de las? \d{1,2}([:.]\d{2})?( ?(am|pm))?(?! ?(horas?|dias?|semanas?|meses|sesiones))|\b(desde|a partir de) las? \d{1,2}([:.]\d{2})?( ?(am|pm))?(?! ?(horas?|dias?|semanas?|meses|sesiones))|\btipo \d{1,2}([:.]\d{2})?( ?(am|pm))?\b|\bcomo (a )?las? \d{1,2}([:.]\d{2})?( ?(am|pm))?( de la (manana|tarde|noche))?\b|\b\d{1,2}([:.]\d{2})?( ?(am|pm))? mas o menos\b|\bmas o menos (a )?las? \d{1,2}([:.]\d{2})?( ?(am|pm))?\b|${HORA_EN}`,
);
// A-HIST H5 (conv #348: «el jueves después de las 3» recibía «¿A qué hora te queda mejor?»): también
// «después de las 3», «antes de las 5», «desde las 2» y «a partir de las 4» son la hora (una franja) para la asesora.
/** (F-02 de REV-AG): también «26 octubre» (sin «de») y «lunes 26 octubre» o «lunes 26» como un solo día. */
/** los meses abreviados («15 dic», «23 nov»). */
const MESES_CORTOS = 'ene|feb|mar|abr|may|jun|jul|ago|sep|sept|set|oct|nov|dic';
const DIA_AGENDA = new RegExp(
  String.raw`\b(${DIA_EN}|(el |este |el proximo |el otro )?(${DIAS_SEMANA})( de la (otra|proxima|siguiente) semana| de la semana (que viene|entrante|siguiente))|((el |este |el proximo )?(${DIAS_SEMANA}),? )?(el )?(\d{1,2}|primero) (de )?(${MESES}|${MESES_CORTOS})|(el )?\d{1,2}[/-]\d{1,2}([/-]\d{2,4})?|de hoy en (\d{1,2}|ocho|quince)( dias)?|(dentro de|en) (\d{1,2}|ocho|quince) dias|(el |este |el proximo )?(${DIAS_SEMANA}),? \d{1,2}\b|pasado manana|manana|hoy|(el |este |el proximo |el otro )?(${DIAS_SEMANA})|(este |el proximo |el otro )?fin de semana|esta semana|la (otra|proxima) semana|la semana que viene|cualquier dia|el \d{1,2})\b`,
);
/** Punto 14: lo que no es un servicio aunque esté en el catálogo del CRM («Asesoría», «Consulta general»). */
const SERVICIO_GENERICO = /^(?:asesoria|consulta|cita|evaluacion)(?: (?:general|inicial|medica|de asesoria))?$/;
const SIN_SERVICIO = /\b(no se (cual|que)|no estoy segur[oa]|lo que me recomiende|asesoria general|que me valoren|que me (revisen|evaluen))\b/;
/**
 * Lo que no es un nombre detrás de «es para» (, F-05 de REV-AG, conversación 336: «es para reprogramar» contaba
 * como que dio su nombre): verbos, artículos y lo que se agenda.
 */
const NO_NOMBRE_TRAS_PARA = String.raw`(reprogram\w*|reagend\w*|cancel\w*|cambi\w*|confirm\w*|agend\w*|pregunt\w*|saber|consult\w*|pedir|mover\w*|aplaz\w*|correr\w*|separ\w*|reserv\w*|program\w*|ir|asistir|ver|hoy|manana|pasado|el|la|los|las|un|una|mi|mis|tu|su|ella|ese|esa|este|esta|eso|esto|que|cuando|antes|despues|ya|asesoria|cita|consulta|plan premium|plan premium|${DIAS_SEMANA})`;
/**
 * Cómo se dice el nombre al agendar. IA28 (informe del negocio: «Soy sorda» se tomó como un nombre): ya
 * no «soy …», que casi siempre es una condición o un rasgo; el nombre, con «me llamo», «mi nombre es», «a nombre de».
 */
const DA_NOMBRE_AGENDA = new RegExp(
  String.raw`\b(a nombre de|me (?:ll|y|i|j)amo|mellamo|mi nombre es|para la senora|para el senor)\s+[a-zñ]{2,}|\b(la cita )?es para\s+(?!${NO_NOMBRE_TRAS_PARA}\b)[a-zñ]{2,}`,
);
/**
 * Lo que no es un nombre aunque llegue solo («ok», «sí», «gracias»…). (F-02 y F-05 de REV-AG): tampoco los
 * meses ni los días de la semana («octubre» suelto contaba como un nombre) ni lo que se hace con una cita
 * («reprogramar», «cancelar», «pagar»…: «es para reprogramar» contaba como el nombre).
 */
const NO_ES_NOMBRE = new RegExp(
  String.raw`\b(hola|buenas|buenos|buena|buen|ok|okay|si|sip|no|gracias|bueno|listo|dale|claro|perfecto|vale|genial|super|porfa|favor|quiero|cita|asesoria|agendar|agenda|cuanto|precio|donde|como|cuando|que|cual|para|duele|dura|hora|dia|semana|tarde|manana|noche|soy|estoy|tengo|nueva|nuevo|cliente|quisiera|interesa|informacion|info|gusto|bien|igual|tambien|pregunta|duda|dudas|asi|eso|esto|nada|todo|mas|menos|ya|aun|todavia|reprogram\w*|reagend\w*|cancel\w*|cambi\w*|confirm\w*|agend\w*|aplaz\w*|pospon\w*|reserv\w*|asistir|pag(ar|ue|ado|o)|abon\w*|primer[ao]?|segund[ao]|tercer[ao]?|otr[ao]|ultim[ao]|opcion|cualquiera|enero|febrero|marzo|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre|${DIAS_SEMANA})\b`,
);
const CONECTORES = /\b(y|el|la|los|las|a|al|en|de|del|por|para|mi|es|con|seria|puede ser|me queda|mejor|preferiblemente|prefiero|tipo|como|eso de)\b/g;

/** ¿Es el texto, sin lo ya reconocido, un nombre suelto (1 a 4 palabras, sin preguntas ni palabras de la conversación)? */
function restoEsNombre(resto: string): boolean {
  const limpio = resto.replace(CONECTORES, ' ').replace(/[^a-zñ ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!limpio) return false;
  const palabras = limpio.split(' ');
  return palabras.length <= 4 && palabras.every((p) => p.length >= 2) && !NO_ES_NOMBRE.test(limpio);
}

const HORA_AGENDA_TODAS = new RegExp(HORA_AGENDA.source, 'g');
const ES_RANGO = /^(?:despues|luego|antes|desde|a partir|entre|hasta) /;

/**
 * La hora que se usa para agendar, entre TODAS las que dice el mensaje (pura). (sandbox de
 * PENDIENTES.md): «el martes en la tarde me sirve, pero después de las 3» guardaba solo la primera, «en la tarde», y
 * ofrecía las 12:00 y las 2:00. Gana la más precisa: un rango («después de las 3», «antes de las 10») sobre una hora
 * exacta («a las 3») y esta sobre una parte del día («en la tarde»). Entre iguales, la primera.
 */
function horaMasPrecisa(t: string): string | null {
  let mejor: { texto: string; peso: number } | null = null;
  for (const m of t.matchAll(HORA_AGENDA_TODAS)) {
    const texto = m[0].trim();
    if (!texto) continue;
    const peso = ES_RANGO.test(texto) ? 3 : resolverHora(texto) !== null ? 2 : 1;
    if (!mejor || peso > mejor.peso) mejor = { texto, peso };
  }
  return mejor?.texto ?? null;
}

const DIA_AGENDA_TODOS = new RegExp(DIA_AGENDA.source, 'g');
const DIA_DE_SEMANA = new RegExp(String.raw`\b(${DIAS_SEMANA})\b`);
/** dos horas como opciones («a las 10 u 11», «tipo 10 o 11»). */
const DOS_HORAS = /\b(?:a las?|tipo|como a las?|a eso de las?)\s+(\d{1,2})(?:[:.]00)?\s*(?:o|u)\s*(?:a las?\s+)?(\d{1,2})(?:[:.]00)?\b/g;
/** dos días como opciones («el viernes o el sábado», «mañana o pasado»): no se elige uno. */
const DOS_DIAS = new RegExp(String.raw`\b(?:el |la )?(?:${DIAS_SEMANA}|manana|pasado manana|hoy)\s+(?:o|u)\s+(?:el |la )?(?:${DIAS_SEMANA}|manana|pasado manana|pasado)\b`);

/**
 * El día que se usa para agendar, entre TODOS los que dice el mensaje (pura). Producción, reserva ( de
 * PENDIENTES.md): «Mañana el 17 o 18 de noviembre» apartó el día siguiente porque solo se miraba el primero. Gana el más
 * preciso: una fecha con número («el 17», «18 de noviembre») sobre un día de la semana y este sobre «hoy», «mañana» o
 * «pasado mañana»; entre iguales, el primero. Recibe solo lo afirmado (`textoAfirmado`): un día negado no llega aquí.
 */
function diaMasPreciso(t: string): string | null {
  let mejor: { texto: string; peso: number } | null = null;
  for (const m of t.matchAll(DIA_AGENDA_TODOS)) {
    const texto = m[0].trim();
    if (!texto) continue;
    const peso = /\d|\bdias?\b|\ben (?:ocho|quince)\b/.test(texto) ? 3 : DIA_DE_SEMANA.test(texto) ? 2 : 1;
    if (!mejor || peso > mejor.peso) mejor = { texto, peso };
  }
  return mejor?.texto ?? null;
}

/**
 * Lo que trae este mensaje para agendar (puro). `nombreSuelto`: la última respuesta pidió datos y falta el
 * nombre, así que un nombre suelto («Laura Gómez», «laura, el martes a las 3») cuenta.
 */
export function datosDeAgenda(texto: string, servicios: readonly { nombre: string }[] = [], nombreSuelto = false): DatosAgenda {
  const t = unificarAgenda(normalizar(texto));
  // lo que pide sale solo de las cláusulas afirmadas.: dos horas como
  // opciones («a las 10 u 11», «tipo 10 u 11») son un rango que las incluye a las dos: se ofrecen, no se elige una.
  const afirmado = textoAfirmado(t).replace(DOS_HORAS, (_m, a: string, b: string) => `entre las ${a} y las ${Number(b) + 1}`);
  const dicha = horaMasPrecisa(afirmado);
  // AUD-IA (conv 1176, «Tipo 11»): las horas coloquiales («tipo 11», «como las 4», «más o menos a
  // las 5») no se reconocían y la agenda volvía a preguntar la hora ya dada. Medido en los 531 mensajes reales de la
  // bandeja 6 (4-5 nov): «tipo N» aparece 2 veces y las dos son horas; «piel/acné tipo N», 0. Por si llega alguna vez,
  // un «tipo N» en una frase de piel o acné no cuenta como hora.
  const hora = dicha !== null && /^tipo \d/.test(dicha) && /\b(piel|acne|cicatriz|colgajo|dermatitis|rosacea)\b/.test(t) ? null : dicha;
  // Sin NINGUNA de las horas dichas (no solo la elegida): «en la mañana antes de las 10» no deja «mañana» como el día.
  const sinHora = t.replace(HORA_AGENDA_TODAS, ' ');
  const dia = diaMasPreciso(afirmado.replace(HORA_AGENDA_TODAS, ' '));
  // (punto 14, e2e: «Servicio: asesoria» con «asesoría de plan avanzado»): el catálogo del CRM trae
  // «Asesoría» como servicio; no cuenta (es lo que se agenda, no el servicio de interés).
  const crm = servicios.find((p) => p.nombre && !SERVICIO_GENERICO.test(normalizar(p.nombre)) && t.includes(normalizar(p.nombre)));
  // solo lo que se agenda (el catálogo); nunca uno de «no se realiza» ni uno fuera del catálogo.
  const tratamiento = tratamientosAgendables(texto)[0];
  const servicio = crm ? normalizar(crm.nombre) : tratamiento ? tratamiento.replace(/-/g, ' ') : SIN_SERVICIO.test(t) ? 'por definir en la asesoría' : null;
  const explicito = DA_NOMBRE_AGENDA.test(t);
  // Un nombre suelto solo en un mensaje sin servicio: «servicio facial» no es un nombre.
  const resto = dia ? sinHora.replace(dia, ' ') : sinHora;
  const nombre = explicito || (nombreSuelto && servicio === null && !/\?/.test(t) && restoEsNombre(resto));
  return { servicio, dia, hora, nombre };
}

/**
 * Lo que el mensaje RECHAZA para agendar (puro): el día y la hora de sus cláusulas negadas («hoy no puedo», «a las 10
 * no puedo», «en la tarde no puedo», «no antes de las 10», «salgo del trabajo a las 5»). Sirve para no volver a
 * ofrecerlo. `null` en lo que no rechaza.
 */
export function negadoDeAgenda(texto: string): { dia: string | null; hora: string | null } {
  const negado = textoNegado(unificarAgenda(normalizar(texto)));
  if (!negado) return { dia: null, hora: null };
  return { dia: diaMasPreciso(negado.replace(HORA_AGENDA_TODAS, ' ')), hora: horaMasPrecisa(negado) };
}

/**
 * por qué una hora pedida no es una franja (`fuera_de_horario` del CRM), dicho con verdad. Fuera del
 * horario publicado: «A las 7:00 p. m. no tenemos atención; atendemos …». Dentro, con minutos («3 y media»): las
 * asesorías empiezan a la hora en punto. Dentro y en punto: no hay franja a esa hora (el horario de asesorías del
 * CRM puede ser más corto que el publicado). Pura.
 */
function explicacionFueraDeHorario(inicio: string): string {
  const b = deInstante(inicio);
  if (!b) return 'A esa hora no tengo espacio para asesorías.';
  if (b.minutos < primeraApertura() || b.minutos >= ultimoCierre()) return `A las ${horaHumana(b.minutos)} no tenemos atención; atendemos ${DATOS_NEGOCIO.horarioDias.replace(/\.$/, '')}.`;
  if (b.minutos % 60 !== 0) return `A las ${horaHumana(b.minutos)} exactas no tengo espacio: las asesorías empiezan a la hora en punto.`;
  return `A las ${horaHumana(b.minutos)} no tengo espacio para asesorías.`;
}

/** Las franjas sin lo que el mensaje rechaza (`negadoDeAgenda`): un día, una hora, una parte del día, un rango o un día con su hora. Pura. */
function sinRechazado(franjas: readonly FranjaAgendaIa[], no: { dia: string | null; hora: string | null }, ahora: Date): FranjaAgendaIa[] {
  const fecha = resolverDia(no.dia, ahora);
  const minutos = resolverHora(no.hora);
  const rango = minutos === null ? rangoDeHora(no.hora) : null;
  const parte = minutos === null && !rango ? parteDelDia(no.hora) : null;
  const hayHora = minutos !== null || rango !== null || parte !== null;
  if (!fecha && !hayHora) return [...franjas];
  const enLaHora = (m: number) =>
    minutos !== null ? m === minutos : rango ? (rango.desde === null || m >= rango.desde) && (rango.hasta === null || m < rango.hasta) : parte === 'manana' ? m < 12 * 60 : m >= 12 * 60;
  return franjas.filter((f) => {
    const b = deInstante(f.inicio);
    if (!b) return false;
    const rechazada = fecha && hayHora ? b.fecha === fecha && enLaHora(b.minutos) : fecha ? b.fecha === fecha : enLaHora(b.minutos);
    return !rechazada;
  });
}

/** Los datos de antes con los de este mensaje (lo nuevo manda: «mejor el jueves» cambia el día). */
export function unirAgenda(antes: DatosAgenda | null | undefined, ahora: DatosAgenda): DatosAgenda {
  const a = antes ?? SIN_AGENDA;
  const pregunta = a.pregunta === true || ahora.pregunta === true;
  // las partes del perfil se suman (nunca se olvida una que ya dio) y la negativa a darlos se mantiene.
  const perfil = PARTES_DEL_PERFIL.filter((p) => (a.perfil ?? []).includes(p) || (ahora.perfil ?? []).includes(p));
  const perfilNo = a.perfilNo === true || ahora.perfilNo === true;
    // H5: el nombre de pila solo queda pendiente hasta que el nombre se completa.
  const nombreParcial = (a.nombreParcial === true || ahora.nombreParcial === true) && !perfil.includes('nombre');
  return {
    servicio: ahora.servicio ?? a.servicio,
    dia: ahora.dia ?? a.dia,
    hora: ahora.hora ?? a.hora,
    nombre: a.nombre || ahora.nombre,
    ...(pregunta ? { pregunta } : {}),
    ...(perfil.length ? { perfil } : {}),
    ...(perfilNo ? { perfilNo } : {}),
    ...(nombreParcial ? { nombreParcial } : {}),
  };
}

/** Los flags que guardan lo que se sabe (sin el nombre: solo que lo dio). Valores cortos, sin saltos de línea. */
export function flagsDeAgenda(d: DatosAgenda): string[] {
  const corto = (v: string) => v.replace(/[\n\r]+/g, ' ').slice(0, 40);
  return [
    ...(d.servicio ? [`${PREFIJO_AGENDA}servicio=${corto(d.servicio)}`] : []),
    ...(d.dia ? [`${PREFIJO_AGENDA}dia=${corto(d.dia)}`] : []),
    ...(d.hora ? [`${PREFIJO_AGENDA}hora=${corto(d.hora)}`] : []),
    ...(d.nombre ? [`${PREFIJO_AGENDA}nombre`] : []),
    ...(d.pregunta ? [`${PREFIJO_AGENDA}pregunta`] : []),
    // qué partes del perfil dio (sin sus valores) y si no se le piden.
    ...(d.perfil?.length ? [`${PREFIJO_AGENDA}perfil=${d.perfil.join('+')}`] : []),
    ...(d.perfilNo ? [`${PREFIJO_AGENDA}perfil_no`] : []),
    // H5: dio solo el nombre de pila (sin el valor).
    ...(d.nombreParcial && !d.perfil?.includes('nombre') ? [`${PREFIJO_AGENDA}nombre_parcial`] : []),
  ];
}

/** Los datos guardados en unos flags (lo contrario de `flagsDeAgenda`), y la memoria de la conversación si la hay (AGN). */
export function agendaDeFlags(flags: readonly string[]): DatosAgenda {
  const valor = (campo: string) => flags.find((f) => f.startsWith(`${PREFIJO_AGENDA}${campo}=`))?.slice(`${PREFIJO_AGENDA}${campo}=`.length) || null;
  const memoria = memoriaDeFlags(flags);
  const pregunta = flags.includes(`${PREFIJO_AGENDA}pregunta`);
  // las partes del perfil (`agenda:perfil=nombre+documento`) y `agenda:perfil_no`.
  const perfil = partesDeTexto(valor('perfil'));
  const perfilNo = flags.includes(`${PREFIJO_AGENDA}perfil_no`);
  const nombreParcial = flags.includes(`${PREFIJO_AGENDA}nombre_parcial`) && !perfil.includes('nombre');
  return {
    ...(nombreParcial ? { nombreParcial } : {}),
    servicio: valor('servicio'),
    dia: valor('dia'),
    hora: valor('hora'),
    nombre: flags.includes(`${PREFIJO_AGENDA}nombre`),
    ...(pregunta ? { pregunta } : {}),
    ...(memoria ? { memoria } : {}),
    ...(perfil.length ? { perfil } : {}),
    ...(perfilNo ? { perfilNo } : {}),
  };
}

/**
 * La única pregunta por lo que falta, en el orden en que se dice («¿Qué servicio…, qué día y a qué hora… y a nombre
 * de quién…?»). AGN (criterio «traspaso cuando hay una solicitud de cita completa (día y hora)»):
 * con `soloDiaHora`, lo que falta es solo el día y la hora (el servicio y el nombre los toma la asesora).
 */
export function preguntaPorLoQueFalta(d: DatosAgenda, soloDiaHora = false): string | null {
  const partes = [
    ...(d.servicio || soloDiaHora ? [] : ['qué servicio o zona te interesa']),
    ...(!d.dia && !d.hora ? ['qué día y a qué hora te queda mejor'] : !d.dia ? ['qué día te queda mejor'] : !d.hora ? ['a qué hora te queda mejor'] : []),
    ...(d.nombre || soloDiaHora ? [] : ['a nombre de quién la agendamos']),
  ];
  if (!partes.length) return null;
  const unidas = partes.length === 1 ? partes[0]! : `${partes.slice(0, -1).join(', ')} y ${partes.at(-1)}`;
  return `¿${unidas.charAt(0).toUpperCase()}${unidas.slice(1)}?`;
}

/**
 * Lo que el equipo lee en la nota al pasar (solo servicio, día y hora; nada más de salud y nunca el nombre).
 * (F-01): `incompleta`, la agenda pasó sin todos los datos (tras TOPE_PREGUNTAS_AGENDA preguntas): lo que falta
 * dice «sin entender» y la nota pide terminar de agendar.
 */
export function resumenDeAgenda(d: DatosAgenda, incompleta = false): string {
  // A-HIST H5: la pregunta que hizo junto con sus datos (sin su texto: está en el chat) se la responde la asesora.
  const pregunta = d.pregunta ? ` ${NOTA_PREGUNTA_EN_AGENDA}` : '';
  if (!incompleta) {
    return `Pidió agendar su asesoría. Servicio: ${d.servicio ?? 'sin decir'}. Día: ${d.dia ?? 'sin decir'}. Hora: ${conPuntoFinal(d.hora ?? 'sin decir')} ${d.nombre ? 'El nombre lo dio en la conversación.' : 'Si su nombre no aparece en la conversación, pedírselo con los datos.'} El agente no ofreció días ni horas: confirmarle la cita sobre la agenda real por este chat.${pregunta}`;
  }
  const falta = 'sin entender';
  return `Pidió agendar su asesoría y, tras ${TOPE_PREGUNTAS_AGENDA} preguntas seguidas, el agente no entendió todo. Servicio: ${d.servicio ?? falta}. Día: ${d.dia ?? falta}. Hora: ${conPuntoFinal(d.hora ?? falta)} ${d.nombre ? 'El nombre lo dio en la conversación.' : 'El nombre no lo dio.'} El agente no ofreció días ni horas: escribirle por este chat para terminar de agendar sobre la agenda real.${pregunta}`;
}

/**
 * (F-01): lo que falta, como clave corta (`dia+hora`) para contar las preguntas seguidas por lo mismo. AGN 
 * solo el día y la hora (lo único que se pregunta).
 */
export function claveDeLoQueFalta(d: DatosAgenda): string {
  return [...(d.dia ? [] : ['dia']), ...(d.hora ? [] : ['hora'])].join('+');
}

/** AGN la pregunta por lo que falta dicha de otra forma cuando se repite (nunca dos mensajes iguales). */
function preguntaOtraVez(d: DatosAgenda): string {
  return !d.dia && !d.hora ? '¿Me confirmas qué día y a qué hora te quedaría bien?' : !d.dia ? '¿Y qué día te quedaría bien?' : '¿Te queda mejor en la mañana o en la tarde?';
}

/** (F-16 de REV-AG, conversación 345): sin servicio, el del último interés de la conversación (`interes:`). */
function sembrarAgenda(antes: EstadoAgenda | null): EstadoAgenda | null {
  if (!antes || antes.servicio || !antes.interes) return antes;
  // (C-03): un interés de la lista «no se realiza» no siembra la agenda.
  if (esNoRealizado(antes.interes)) return antes;
  return { ...antes, servicio: antes.interes.replace(/-/g, ' ') };
}

/**
 * AGN (criterio «la nota lleva lo que el cliente ya dio, sin su nombre»): servicio (o el último
 * interés), día y hora para los flags de un traspaso, con lo que traiga este mensaje. Nunca el nombre. Pura.
 */
export function datosParaLaNota(agenda: EstadoAgenda | null | undefined, texto: string, servicios: readonly { nombre: string }[] = []): DatosAgenda {
  const d = unirAgenda(sembrarAgenda(agenda ?? null), datosDeAgenda(texto, servicios));
  // qué partes del perfil dio (nunca sus valores), para la nota de cualquier traspaso.
  return { servicio: d.servicio, dia: d.dia, hora: d.hora, nombre: false, ...(d.perfil?.length ? { perfil: d.perfil } : {}) };
}

/** ¿Ofrece este texto del agente agendar? (Un «sí» después empieza la agenda.) */
export function ofreceAgendar(texto: string | null): boolean {
  // AGN también las ofertas que empujan con un día («¿Qué día de esta semana te quedaría bien para la asesoría?»).
  // C6 (EVAL-REV A-13, conversación 866): y las del modelo que no se reconocían, «¿Te gustaría agendar la asesoría?» y
  // «¿Qué día de la semana te quedaría bien para la asesoría?»; sin la marca, el «mañana» siguiente no entraba en la
  // agenda por código y el modelo cerró «queda anotado para mañana» sin hora.
  if (texto === null) return false;
  const t = normalizar(texto);
  return (
    /\b(te ayude a agendar|ayudarte a agendar|te ayudo a agendar|quieres agendar|te gustaria agendar|quieres que (?:te )?(?:agende|agendemos|ayude a agendar)|agendemos|agendarla\?|agendar (?:tu|la) asesoria\?|miremos un espacio|que dia (de esta semana |de la proxima semana |de la semana |de esta |de la proxima )?te (quedaria|queda|sirve|serviria|vendria|viene) (bien |mejor )?(para (la|tu) asesoria|para venir|para agendar))/.test(t) ||
    // (conv 1141 y 1143, `ofrecio_agendar` ausente): las ofertas del modelo con «buscar un espacio»
    // («¿Te gustaría que te ayudemos a buscar un espacio para esa asesoría?», «¿Quieres que te ayude a buscar un
    // espacio…?»), «separar un cupo» o «reservar tu asesoría». Solo en una pregunta: «cuando quieras te ayudo a buscar
    // un espacio» (la salida de una objeción) no espera un sí.
    (t.includes('?') && /\b(?:buscar(?:te|le)?|separar(?:te|le)?|reservar(?:te|le)?|apartar(?:te|le)?) (?:un |tu |el |una )?(?:espacio|cupo|turno|cita|asesoria)\b/.test(t)) ||
    // (e2e con el modelo real: tras el precio, «sí» no entraba en la agenda): «¿Deseas agendar…?», «¿Te
    // gustaría programar tu asesoría?», «¿Te animas a reservar…?», «¿Agendamos?». Solo en una pregunta.
    (t.includes('?') && /\b(?:deseas|desea|quieres|quiere|te gustaria|le gustaria|te animas|se anima|te parece si|quisieras|quieres que)\b[^?]{0,40}\b(?:agend\w*|program\w*|reserv\w*|separ\w*|apart\w*|sacar (?:tu |la |una )?(?:cita|asesoria))\b/.test(t)) ||
    (t.includes('?') && /\bagendamos\b|\bte agendo\b|\blo agendamos\b/.test(t))
  );
}

/** Auditoría de A2 (baja 4): dice un día para aplazar la respuesta, no para agendar («mañana te aviso si puedo»). */
const APLAZA = /\b(?:te|les) (?:escribo|confirmo|aviso|digo|cuento)\b|\blo (?:pienso|miro|reviso)\b|\bsi puedo\b/;
/** Una pregunta (lleva «?» o empieza como pregunta): con la agenda en curso, no se toma como datos salvo que diga su preferencia. */
const PREGUNTA = /\?|^\W*(que|cuanto|cuanta|cuando|donde|como|cual|por que|atienden|abren|tienen|hay)\b/;
/**
 * y r5 (O2): tras el resumen, pide otro momento («mejor para otro día», «¿se puede cambiar la hora?»,
 * «otra hora el mismo día», «¿la puedo mover?»): se ofrecen otras franjas, también si viene en forma de pregunta.
 */
// «quiero reprogramarla», «mejor muévela», «¿la puedo mover?», «reagendemos»; el «mover» suelto no («no
// me puedo mover temprano» es una espera).
const PIDE_OTRO_MOMENTO = new RegExp(
  [
    String.raw`\b(?:otro|otra) (?:dia|hora|fecha|semana|horario|momento)\b`,
    // una hipótesis («si me toca reprogramar», «si tengo que cambiar la hora»)
    // es una espera, no un pedido de otro momento.
    String.raw`(?<!\bsi (?:me |nos )?(?:toca|tocara|tocaria|tengo que|tenemos que|hay que) )\bcambiar(?:la|lo)? (?:de |la |el )?(?:hora|fecha|dia|horario)\b`,
    String.raw`(?<!\bsi (?:me |nos )?(?:toca|tocara|tocaria|tengo que|tenemos que|hay que) )\b(?:moverla|moverlo|muevela|muevelo|muevala|muevalo|movamosla|reprogramar(?:la|lo)?|reprogramemosla|reprogramala|reagendar(?:la|lo)?|reagendemosla|reagendala)\b`,
    String.raw`\bmover (?:la|el) (?:cita|hora|asesoria|horario|fecha)\b`,
    String.raw`\b(?:la|lo) (?:puedo|podemos|puedes|podria|podrias|puede|pueden) (?:mover|cambiar|reprogramar|reagendar)\b`,
  ].join('|'),
);
/** ¿pide otro momento para la cita que la IA está agendando? (para que no la tome ReglaGestionCita). */
export function pideOtroMomento(textoNormalizado: string): boolean {
  return PIDE_OTRO_MOMENTO.test(textoNormalizado);
}
/**
 * A-HIST H5 (conv #348): una pregunta escrita sin «?» y sin empezar como pregunta («en la misma cita me
 * pueden ver también la mandíbula», «se puede hacer en la misma sesión», «quisiera saber si…»). Sobre el texto normalizado.
 */
export const PREGUNTA_SIN_SIGNO =
  /\b(?:me|nos|le|la|lo|les|te) (?:pueden|puede|podrian|podria|podran|podra|podrias|puedes) (?:ver|revisar|valorar|mirar|evaluar|hacer|aplicar|explicar|decir|contar|informar|tratar|atender|incluir|aprovechar)\b|\bse (?:puede|pueden|podria|podrian) (?:hacer|ver|revisar|tratar|aplicar|incluir|combinar|aprovechar|valorar)\b|\b(?:es|seria) posible\b|\bexiste la posibilidad\b|\bhay (?:forma|manera|posibilidad)\b|\b(?:quisiera|quiero|queria|me gustaria) saber\b|\b(?:tengo|una|otra) (?:pregunta|duda)\b|\bme (?:surge|queda) (?:una )?duda\b/;
/** A-HIST H5: ¿es una pregunta (con «?», empieza como pregunta o la forma sin signo)? Puro, sobre el texto normalizado. */
export function esPreguntaAgenda(textoNormalizado: string): boolean {
  return PREGUNTA.test(textoNormalizado) || PREGUNTA_SIN_SIGNO.test(textoNormalizado);
}
/**
 * A-HIST H5: pedir agendar o separar la cita (con la agenda en curso sigue siendo de la agenda). (C-04;
 *«conversación detenida»): también «¿cómo puedo hacer?», «¿cómo hago?», «¿cómo es el proceso?».
 */
const COMO_HACER = /\bcomo (?:puedo hacer|hago|hacemos|le hago|es el proceso|seria el proceso|funciona para agendar|puedo agendar)\b/;
const PIDE_AGENDAR = new RegExp(String.raw`\b(?:agend\w*|separ\w*|reserv\w*)\b|${COMO_HACER.source}`);
/**
 * A-HIST H5 (conv #348: «¿en la misma cita me pueden ver también la mandíbula?» recibía «¡Gracias! ¿Y a qué
 * hora te quedaría bien?»): con la agenda en curso, una pregunta que no trae día ni hora, ni pregunta por la
 * disponibilidad, ni pide agendar, no es de la agenda aunque nombre la cita: la responde la regla que toque (o el modelo,
 * con toda la conversación y sin volver a ofrecer: sinOferta) y la agenda sigue en curso con lo ya dado. Pura.
 */
export function preguntaFueraDeLaAgenda(textoNormalizado: string, servicios: readonly { nombre: string }[] = []): boolean {
  const t = textoNormalizado;
  if (!esPreguntaAgenda(t) || PIDE_AGENDAR.test(t)) return false;
  const dado = datosDeAgenda(t, servicios);
  return !dado.dia && !dado.hora && !DISPONIBILIDAD_AGENDA.test(t);
}
/** Las palabras de una pregunta con contenido (no «¿está bien?» ni «¿qué tal?»). */
const PREGUNTA_CON_CONTENIDO = /\b(?:que|cuanto|cuanta|cuantos|cuantas|como|cual|cuales|donde|por que|quien|duele|dura|incluye|tambien|necesito|debo|tengo que)\b/;
/**
 * A-HIST H5 (lo que el auditor dejó sin corrección exacta): el mensaje trae datos de la agenda Y otra pregunta («el
 * jueves después de las 3, ¿en la misma cita me ven también la mandíbula?»). Sin el día y la hora, ¿queda una pregunta
 * con contenido que no es por la disponibilidad ni por si le sirve lo que propone? Pura, sobre el texto normalizado.
 */
export function preguntaAparteDeLaAgenda(textoNormalizado: string, dados: Pick<DatosAgenda, 'dia' | 'hora'>): boolean {
  let resto = textoNormalizado.replace(/\b([ap])\.? ?m\.?(?=\s|$|[,.!?])/g, '$1m');
  for (const d of [dados.hora, dados.dia]) if (d) resto = resto.replace(d, ' ');
  resto = resto.replace(/\bque tal\b/g, ' ');
  if (DISPONIBILIDAD_AGENDA.test(textoNormalizado)) return false;
  return (/\?/.test(resto) && PREGUNTA_CON_CONTENIDO.test(resto)) || PREGUNTA_SIN_SIGNO.test(resto);
}

/**
 * (V-08): agendar. Toma el lugar de ReglaCita y ReglaPreferenciaAgenda en la cadena (las dos siguen
 * exportadas). Aplica si pide una cita, si dice su preferencia de día u hora, si la última respuesta pidió datos y
 * este mensaje trae alguno, o si la última respuesta ofreció agendar y dice «sí». La primera vez queda la marca
 * `agendar` (etiqueta `agendar-asesoria`) como antes; con todos los datos, pasa a personas (MOTIVO_AGENDA_COMPLETA).
 */
export class ReglaAgenda extends ReglaConversacion {
  readonly codigo = 'agenda';
  aplica(turno: TurnoConAgenda): boolean {
    const t = turno.textoNormalizado;
    // con la agenda en curso, sus datos del perfil (aunque traigan una pregunta) o que no los quiere dar son de la
    // agenda: con el día, pasa a una asesora.
    if (turno.agendaTraspaso && turno.agenda?.enCurso) {
      const pidio = turno.agenda.ultimaPregunta?.startsWith('perfil') === true;
      if (datosDelPerfil(t, { pidio }).length > 0 || rehusaDarDatos(t)) return true;
    }
    // con una reserva de la Agenda de la IA apartada, sus datos de (también un nombre suelto, la edad
    // o un «no» a la edad) o que no los quiere dar son de la agenda, con o sin.
    if (turno.agenda?.enCurso && turno.agenda.reservaIa) {
      const d = perfilIaDelMensaje(turno.agenda, t);
      if (d.partes.length > 0 || rehusaDarDatos(t)) return true;
    }
    // la respuesta al resumen («sí», «claro que no», «déjame pensarlo», «cancélala») es de la agenda:
    // un «sí» confirma y una negativa o una espera recibe su texto fijo (no el modelo, que volvería a ofrecer agendar).
    // también un «sí» en forma de pregunta («¿sí?», «¿confirmo?»): no confirma, vuelve el resumen.
    if (turno.agenda?.enCurso && turno.agenda.reservaIa && (turno.agenda.pideConfirmarIa || turno.agenda.resumenesIa) && (afirmaConfirmar(t) || afirmaConfirmar(t.replace(/[?¿]/g, ' ')) || niegaOEspera(t))) return true;
    // R9 (K06): «no quiero agendar todavía», «solo estoy averiguando»: no es de la agenda (y si estaba en curso, la cierra).
    if (noQuiereAgendarTodavia(t) && !datosDeAgenda(t, turno.servicios).dia && !datosDeAgenda(t, turno.servicios).hora) return false;
    // con una agenda de la IA en curso, la mención de otra persona es de la agenda.
    if (agendaIaEnCurso(turno.agenda) && citaParaOtraPersona(t)) return true;
    //: «ninguno me sirve», «¿tienes otros?» tras una oferta son de la agenda.
    if (turno.agenda?.enCurso && turno.agenda.ofrecidasIa?.length && rechazaLoOfrecido(t)) return true;
    // la respuesta a «¿La asesoría es para ti o para otra persona?» es de la agenda.
    // salvo otra pregunta («¿cuánto cuesta?»), que responde el modelo (y repite la pregunta una vez).
    if (turno.agenda?.enCurso && turno.agenda.reservaIa && turno.agenda.ultimaPregunta === CLAVE_PARA_QUIEN) {
      // hasta dos repeticiones (la pregunta y dos preguntas del cliente en medio).
      return !(preguntaFueraDeLaAgenda(t, turno.servicios) && (turno.agenda.repeticiones ?? 0) < 3 && !diceParaMi(t) && !mencionaPariente(t));
    }
    // la respuesta a «¿Esos datos son tuyos?» es de la agenda.
    if (turno.agenda?.enCurso && turno.agenda.reservaIa && (turno.agenda.ultimaPregunta === CLAVE_DATOS_TUYOS || turno.agenda.ultimaPregunta === CLAVE_DATOS_TUYOS_PARCIAL)) {
      return true;
    }
    // la respuesta al resumen que nombra a otra persona es de la agenda.
    if (turno.agenda?.enCurso && turno.agenda.reservaIa && (turno.agenda.pideConfirmarIa || turno.agenda.resumenesIa) && mencionaPariente(t)) return true;
    // «¿se puede cambiar la hora?» tras el resumen es de la agenda (otras franjas), aunque sea pregunta.
    if (turno.agenda?.enCurso && turno.agenda.reservaIa && (turno.agenda.pideConfirmarIa || turno.agenda.resumenesIa) && PIDE_OTRO_MOMENTO.test(t)) return true;
    // A-HIST H5: con la agenda en curso, una pregunta sin día, hora ni disponibilidad no es de la agenda aunque nombre la
    // cita (antes la tomaba pideCita y la pregunta se perdía).
    if (turno.agenda?.enCurso && preguntaFueraDeLaAgenda(t, turno.servicios)) return false;
    if (pideCita(t) || preferenciaDeAgenda(t)) return true;
    const agenda = turno.agenda;
    if (!agenda) return false;
    // AGN (punto 1b): también «perfecto», «vale», «de acuerdo» o «Laura, listo» (aceptaLoOfrecido).
    if (agenda.ofrecida && aceptaLoOfrecido(t)) return true;
    // AGN tras ofrecerle agendar, si contesta con un día o una hora («el jueves», «en la tarde»), acepta.
    // Auditoría de A2 (baja 4): no si el día es para aplazar («mañana te escribo», «lo pienso y mañana te confirmo»).
    if (agenda.ofrecida && !PREGUNTA.test(t) && !APLAZA.test(t)) {
      const dado = datosDeAgenda(t, turno.servicios);
      if (dado.dia || dado.hora) return true;
    }
    if (!agenda.enCurso) return false;
    const nuevos = datosDeAgenda(t, turno.servicios, !agenda.nombre);
    // (F-04 y F-15 de REV-AG, conversación 341): con la agenda en curso, una pregunta que trae su preferencia
    // («¿5.30 está bien?», «¿y el martes?») es un dato, y una pregunta por la disponibilidad se responde aquí con
    // honestidad. Las demás preguntas («¿cuánto dura la asesoría?») siguen fuera.
    // (C-04): «¿cómo puedo hacer?» con la agenda en curso es de la agenda (vuelve a pedir lo que falta).
    if (esPreguntaAgenda(t)) return Boolean(nuevos.dia || nuevos.hora) || DISPONIBILIDAD_AGENDA.test(t) || PIDE_AGENDAR.test(t);
    if (nuevos.servicio || nuevos.dia || nuevos.hora || (nuevos.nombre && !agenda.nombre)) return true;
    // (F-02 y F-03 de REV-AG, conversaciones 341 y 345): con la agenda en curso, lo demás también es de la
    // agenda (un saludo, «ok», una hora que no se entendió): vuelve a preguntar lo que falta, con tope (F-01). Salvo
    // que la deje («no, gracias», «nada más», una objeción) o pregunte por la dirección o el horario.
    return !dejaLaAgenda(t);
  }
  responder(turno: TurnoConAgenda): SalidaRegla {
    // con la Agenda de la IA encendida (lo que trajo CasosTurno), la IA agenda de principio a fin: ofrece, aparta,
    // pide los datos de y confirma. Con la autorización rechazada o una menor en el contexto, no pide los datos.
    if (turno.agendaIa) {
      const sinPedir = turno.consentimiento === 'rechazado';
      return pasoDeAgenda(turno.agenda ?? null, turno.textoNormalizado, turno.servicios, {
        agendaIa: turno.agendaIa,
        d196: turno.agendaTraspaso === true,
        perfilIa: true,
        sinPedir,
        confirma: turno.agendaIaConfirma !== false,
        ...(turno.ahora ? { ahora: turno.ahora } : {}),
      });
    }
    // el día y la franja, los datos del perfil y la asesora. Con la autorización de datos rechazada o una menor en el
    // contexto, nunca se piden los datos (`sinPedir`): con el día, pasa a una asesora sin ellos.
    if (turno.agendaTraspaso) {
      const sinPedir = turno.consentimiento === 'rechazado';
      return pasoDeAgenda(turno.agenda ?? null, turno.textoNormalizado, turno.servicios, { agendaIa: turno.agendaIa ?? null, d196: true, sinPedir, ...(turno.ahora ? { ahora: turno.ahora } : {}) });
    }
    // Con la autorización de datos rechazada no se toman datos: como antes (ReglaCita), la marca para el equipo.
    if (turno.consentimiento === 'rechazado') return new ReglaCita().responder();
    return pasoDeAgenda(turno.agenda ?? null, turno.textoNormalizado, turno.servicios, { agendaIa: turno.agendaIa ?? null, ...(turno.ahora ? { ahora: turno.ahora } : {}) });
  }
}

/** (F-15): una pregunta por la disponibilidad («¿hay cupo mañana?», «¿cuál es la última agenda?»). */
const DISPONIBILIDAD_AGENDA = /\b(disponib\w*|cupos?|espacios?|agenda|hay (citas?|turnos?)|tienen (citas?|turnos?)|(ultima|primera) (cita|hora|agenda|turno))\b/;
/** (F-02): deja la agenda: «no», «no, gracias», «ya no», «después», «más adelante»… sin traer ningún dato. */
const NO_SIGUE_AGENDA =
  /^\W*(?:(?:no|nop|nel|mejor no)\W*(?:gracias|por ahora|todavia|aun no)?\W*$|no,? gracias|ya no\b|ahora no\b|ahorita no\b|por ahora no\b|todavia no\b|aun no\b|despues\b|luego\b|mas adelante\b|no quiero\b|no me interesa\b|no estoy interesad[oa]\b|no por ahora\b|dejalo asi\b|olvidalo\b)/;

/** ¿Cierra el cliente la agenda en curso («no, gracias», «nada más», «lo voy a pensar»), sin traer ningún dato? Puro. */
export function cierraLaAgenda(textoNormalizado: string): boolean {
  const t = textoNormalizado;
  const datos = datosDeAgenda(t);
  if (datos.servicio || datos.dia || datos.hora) return false;
  return NO_SIGUE_AGENDA.test(t) || esCierre(t) || tipoDeObjecion(t) !== null || noQuiereAgendarTodavia(t);
}

/**
 * ¿Deja la agenda en curso para otra regla? La cierra, o pregunta por la dirección o el horario (lo responde
 * ReglaInformacionNegocio y la agenda sigue en curso). Lo demás lo toma ReglaAgenda. Puro.
 */
export function dejaLaAgenda(textoNormalizado: string): boolean {
  return cierraLaAgenda(textoNormalizado) || preguntaInformacionNegocio(textoNormalizado);
}

/**
 * Un paso de la agenda (puro): lo que se sabe (`antes`) con lo que trae el mensaje. Lo usa ReglaAgenda y, desde R3
 * (F-03 de REV-AG), el camino del modelo (agente-llm.ts) cuando el mensaje no puede salir hacia él porque responde
 * a la petición de datos: así nunca dice «ya tengo tus datos» con la agenda sin terminar.
 *
 *  · con todo: pasa a contact center (MOTIVO_AGENDA_COMPLETA), como antes;
 * · (F-01): si ya se preguntó TOPE_PREGUNTAS_AGENDA veces seguidas por lo mismo y sigue faltando eso mismo,
 *    pasa a contact center con lo que haya (MOTIVO_AGENDA_INCOMPLETA);
 *  · si no, la pregunta por lo que falta: la primera vez con la marca `agendar`; con una pregunta de disponibilidad, la
 *    respuesta honesta (TEXTO_SIN_AGENDA_A_LA_VISTA, F-15) en vez de «¡Gracias!».
 */
export function pasoDeAgenda(
  agendaAntes: EstadoAgenda | null,
  texto: string,
  servicios: readonly { nombre: string }[] = [],
  /**
   * `nombreSuelto`: la última respuesta pidió datos (camino del modelo), así que un nombre suelto cuenta.
   * `agendaIa`, lo que trajo CasosTurno del calendario de la IA (solo si está encendido); `ahora`, el reloj.
   */
  opciones: {
    nombreSuelto?: boolean;
    agendaIa?: ResultadoAgendaIa | null;
    ahora?: Date;
    /** (`AGENTE_AGENDA_TRASPASO`): día y franja, los datos del perfil y la asesora (`pasoD196`). */
    d196?: boolean;
    /** los datos del perfil no se piden (autorización rechazada o una menor): con el día, a una asesora sin ellos. */
    sinPedir?: boolean;
    /** los datos de de la Agenda de la IA (nombre, documento, la edad), sin sus valores. */
    perfilIa?: boolean;
    /** (`AGENTE_AGENDA_IA_CONFIRMA`): al apartar, pide los datos y confirma. `false`: aparta y pasa a la asesora. */
    confirma?: boolean;
  } = {},
): SalidaRegla {
  const t = normalizar(texto);
  const ahora = opciones.ahora ?? relojAgenda.ahora();
  const { antes, nuevos, datos, relativo } = datosDelPaso(agendaAntes, texto, servicios, opciones);
  // AGN completa con el día y la hora (el servicio y el nombre, si los dio, van en la nota).
  const pregunta = preguntaPorLoQueFalta(datos, true);
  // A-HIST H5: la otra pregunta del mismo mensaje (con datos de la agenda) queda para la asesora y en la nota.:
  // también junto a los datos del perfil, y mirada sin ellos.
  const conDatos = opciones.d196 === true || opciones.perfilIa === true;
  const conPerfil = conDatos && Boolean(nuevos.perfil?.length);
  const aparte = (Boolean(nuevos.dia || nuevos.hora) || conPerfil) && preguntaAparteDeLaAgenda(conDatos ? sinDatosDelPerfil(t) : t, nuevos);
  if (aparte) datos.pregunta = true;
  // La primera vez de esta agenda: el saludo de agendar y la marca `agendar` para el equipo (como ReglaCita).
  const empieza = !antes?.enCurso;
  const aporta = Boolean(nuevos.servicio || nuevos.dia || nuevos.hora || nuevos.nombre || conPerfil);

  // con una reserva de la Agenda de la IA ya apartada y sin un día ni una hora nuevos en este mensaje, el día y la
  // hora guardados son los de la reserva: no se vuelven a mirar contra el margen (a los 10 minutos ya «faltan menos de 2 h»).
  // (C-11; la revisión  «Excepción < 2 horas», prueba 4): a menos de 2 h (también «en 90 minutos», «ahorita»), no
  // se autoagenda: pasa a una persona en el mismo turno, urgente, con la hora pedida. Con o sin el calendario.
  if (relativo !== null && relativo < margenMinimoMin()) return salidaMenosDeDosHoras(datos);
  const fecha = fechaDeLaListaOfrecida(normalizar(texto), antes?.ofrecidasIa ?? [], resolverDia(datos.dia, ahora));
  const minutos = resolverHora(datos.hora);
  // También si repite la hora de la reserva («sí, el jueves a las 10»). Solo otro día sin hora es un cambio de día: se
  // ofrecen las franjas de ese día (`cambioDeDia`).
  const reservaIa = antes?.reservaIa ?? null;
  const sobreLaReserva =
    Boolean(reservaIa) && relativo === null && ((!nuevos.dia && !nuevos.hora) || (fecha !== null && minutos !== null && mismoInstante(instanteNegocio(fecha, minutos), reservaIa!.inicio)));
  const cambioDeDia = Boolean(reservaIa) && Boolean(nuevos.dia) && !nuevos.hora;
  if (fecha && minutos !== null && !sobreLaReserva) {
    if (fueraDelHorarioPublicado(fecha, minutos, ahora) === 'pasado') return salidaFueraDeHorario('pasado', { ...datos, hora: null }, empieza, fecha, ahora);
    if (antesDelMargen(fecha, minutos, ahora)) return salidaMenosDeDosHoras(datos);
  }
  // (fase 2,.3): con el calendario de la IA encendido, él dice qué se puede (C-10 no aplica).: y la IA
  // agenda de principio a fin (pasoConCalendario).
  if (opciones.agendaIa) {
    return pasoConCalendario(datos, opciones.agendaIa, {
      empieza,
      aporta,
      ahora,
      fecha: reservaIa && !cambioDeDia ? null : fecha,
      t,
      antes,
      nuevos,
      confirma: opciones.confirma !== false,
      sinPedir: opciones.sinPedir === true,
    });
  }
  // (C-10; la revisión  y prueba 5): sin el calendario, el día y la hora contra el horario publicado (DATOS_NEGOCIO,
  // sábado con el marcador de) y los festivos del CRM; si no atendemos, se dice y se pide otro (no pasa a la asesora).
  if (fecha) {
    const motivo = fueraDelHorarioPublicado(fecha, minutos, ahora);
    if (motivo) return salidaFueraDeHorario(motivo, motivo === 'festivo' || motivo === 'domingo' ? { ...datos, dia: null } : { ...datos, hora: null }, empieza, fecha, ahora);
  } else if (minutos !== null && (minutos < primeraApertura() || minutos >= ultimoCierre())) {
    return salidaFueraDeHorario(minutos < primeraApertura() ? 'antes_de_abrir' : 'despues_de_cerrar', { ...datos, hora: null }, empieza, null, ahora);
  }
  if (opciones.d196) {
    return pasoD196({ antes, nuevos, datos, t, empieza, aporta, aparte, sinPedir: opciones.sinPedir === true });
  }
  if (pregunta === null) {
    // AGN si lo que trae es una pregunta por la disponibilidad («mañana, ¿cuál es la última agenda?»), la asesora
    // se la confirma (el agente no tiene la agenda).
    const pregunto = PREGUNTA.test(t) && DISPONIBILIDAD_AGENDA.test(t);
    return salida({
      texto: aparte ? TEXTO_AGENDA_COMPLETA_CON_PREGUNTA : pregunto ? TEXTO_AGENDA_COMPLETA_DISPONIBILIDAD : TEXTO_AGENDA_COMPLETA,
      escalar: true,
      motivoEscalado: MOTIVO_AGENDA_COMPLETA,
      flags: [FLAG_AGENDA, FLAG_AGENDA_COMPLETA, ...flagsDeAgenda(datos)],
    });
  }
  const clave = claveDeLoQueFalta(datos);
  // F-01: ya se preguntó TOPE_PREGUNTAS_AGENDA veces seguidas por esto mismo y sigue sin decirlo: no una tercera.
  // IA28 (informe del negocio, prueba 4: «antes de agendar…» ×2 terminó en traspaso): con el modelo redactando no pasa
  // a una persona por eso (el modelo responde lo que pregunta y no fuerza la agenda).

  const disponibilidad = !aparte && PREGUNTA.test(t) && Boolean(nuevos.dia || nuevos.hora || DISPONIBILIDAD_AGENDA.test(t));
  // A-HIST H5 (conv #348): si cuenta una preocupación («me molesta el entrecejo»), primero se valida; nunca solo «¡Gracias!».
  const valida = !disponibilidad && PREOCUPACION.test(t);
  // (C-04): «¿cómo puedo hacer?» con la agenda en curso: se le dice que es sencillo y se pide lo que falta.
  const como = !empieza && !aporta && COMO_HACER.test(t);
  const entrada = disponibilidad
    ? textoSinAgendaALaVista()
    : valida
      ? `${TEXTO_VALIDA_PREOCUPACION}${empieza ? ' ¡Con gusto te ayudo a agendarla!' : ''}`
      : empieza ? '¡Con gusto te ayudo a agendar tu asesoría!' : aporta ? '¡Gracias!' : como ? TEXTO_COMO_AGENDAR : '';
  // AGN la misma pregunta que la anterior se dice con otras palabras (la tercera ya pasa a una persona, F-01).
  const repetida = !empieza && antes?.ultimaPregunta === clave && (antes.repeticiones ?? 0) >= 1;
  const preguntaFinal = repetida ? preguntaOtraVez(datos) : pregunta;
  const partes = [entrada, aparte ? TEXTO_PREGUNTA_PARA_LA_ASESORA : '', preguntaFinal].filter(Boolean);
  return salida({
    texto: partes.join(PARRAFO),
    escalar: empieza,
    motivoEscalado: empieza ? 'agendar' : null,
    flags: [
      ...(empieza ? ['cita_sin_reserva'] : []),
      ...(valida ? [FLAG_AGENDA_VALIDA] : []),
      FLAG_AGENDA,
      FLAG_AGENDA_EN_CURSO,
      ...flagsDeAgenda(datos),
      `${PREFIJO_PREGUNTA_AGENDA}${clave}`,
    ],
  });
}

/**
 * un paso de la agenda con `AGENTE_AGENDA_TRASPASO` encendido (puro). Nunca una hora exacta (el calendario de la IA está apagado).
 *
 *  1. Sin el día: «¿Qué día te queda mejor y en qué franja, en la mañana o en la tarde?» (solo el día si ya dio la franja
 *     o una hora). Sin el día no hay traspaso (salvo que pida una persona: ReglaPideHumano, antes en la cadena).
 *  2. Con el día: los datos del perfil, con el para qué («para crear tu perfil»): nombre completo, tipo y número de
 *     documento, fecha de nacimiento y correo (y la franja si falta). El teléfono no: ya se tiene.
 *  3. Con el día y algún dato del perfil (fuera de la agenda solo se anotan si bastan: `perfilSuficiente`, decidir.ts),
 *     o si no los quiere dar, no se le piden (`sinPedir`) o tras TOPE_PREGUNTAS_AGENDA peticiones sin ellos: pasa a una
 *     asesora (MOTIVO_AGENDA_LISTA), que le confirma la hora exacta. La nota dice qué dio, nunca sus valores
 *     (`notaDeAgendaLista`).
 * Lo que ya dio no se vuelve a preguntar: el día, la franja y las partes del perfil se suman de un turno a otro.
 */
function pasoD196(c: {
  antes: EstadoAgenda | null;
  nuevos: DatosAgenda;
  datos: DatosAgenda;
  t: string;
  empieza: boolean;
  aporta: boolean;
  aparte: boolean;
  sinPedir: boolean;
}): SalidaRegla {
  const { antes, nuevos, datos, t, empieza, aporta, aparte } = c;
  const perfil = datos.perfil ?? [];
  const pidio = antes?.ultimaPregunta?.startsWith('perfil') === true;
  // Ya se pidieron los datos TOPE_PREGUNTAS_AGENDA veces seguidas y este mensaje tampoco los trae: no una tercera.
  const sinRespuesta = pidio && (antes?.repeticiones ?? 0) >= TOPE_PREGUNTAS_AGENDA && !nuevos.perfil?.length && !nuevos.perfilNo;
  const noSePiden = c.sinPedir || datos.perfilNo === true;
  // Sus datos, ya dentro de la agenda: el turno no va al modelo. En el mensaje que la empieza (el formulario del anuncio,
  // que trae los datos y «Agendar por Whatsapp»), el modelo redacta como siempre, con los datos seudonimizados.
  const flagPerfil = nuevos.perfil?.length && !empieza ? [FLAG_AGENDA_PERFIL] : [];
  if (datos.dia && (perfil.length > 0 || noSePiden || sinRespuesta)) {
    const texto = aparte
      ? TEXTO_AGENDA_LISTA_CON_PREGUNTA
      : perfil.length
        ? TEXTO_AGENDA_LISTA
        : datos.perfilNo && !c.sinPedir
          ? TEXTO_AGENDA_LISTA_SIN_DATOS
          : TEXTO_AGENDA_LISTA_NEUTRO;
    return salida({
      texto,
      escalar: true,
      motivoEscalado: MOTIVO_AGENDA_LISTA,
      flags: [
        FLAG_AGENDA,
        FLAG_AGENDA_COMPLETA,
        FLAG_AGENDA_D196,
        ...flagPerfil,
        ...(sinRespuesta ? [FLAG_AGENDA_PERFIL_SIN_RESPUESTA] : []),
        ...(c.sinPedir ? [FLAG_AGENDA_PERFIL_SIN_PEDIR] : []),
        ...flagsDeAgenda(datos),
      ],
    });
  }
  // La entrada, como en la agenda de antes, sin prometer que «el equipo te confirma la disponibilidad».
  const disponibilidad = !aparte && PREGUNTA.test(t) && Boolean(nuevos.dia || nuevos.hora || DISPONIBILIDAD_AGENDA.test(t));
  const valida = !disponibilidad && PREOCUPACION.test(t);
  const como = !empieza && !aporta && COMO_HACER.test(t);
  const entrada = disponibilidad
    ? TEXTO_SIN_AGENDA_D196
    : valida
      ? `${TEXTO_VALIDA_PREOCUPACION}${empieza ? ' ¡Con gusto te ayudo a agendarla!' : ''}`
      : empieza
        ? '¡Con gusto te ayudo a agendar tu asesoría!'
        : aporta
          ? nuevos.dia || nuevos.hora ? '¡Perfecto!' : '¡Gracias!'
          : como
            ? TEXTO_COMO_AGENDAR
            : '';
  let clave: string;
  let pregunta: string;
  if (!datos.dia) {
    clave = datos.hora ? 'dia' : 'dia+hora';
    const repetida = !empieza && antes?.ultimaPregunta === clave && (antes.repeticiones ?? 0) >= 1;
    pregunta = datos.hora ? (repetida ? TEXTO_PREGUNTA_DIA_OTRA_VEZ : TEXTO_PREGUNTA_DIA) : repetida ? TEXTO_PREGUNTA_DIA_FRANJA_OTRA_VEZ : TEXTO_PREGUNTA_DIA_FRANJA;
  } else {
    clave = datos.hora ? 'perfil' : 'perfil+hora';
    const repetida = pidio && (antes?.repeticiones ?? 0) >= 1;
    pregunta = datos.hora ? (repetida ? TEXTO_PIDE_PERFIL_OTRA_VEZ : TEXTO_PIDE_PERFIL) : repetida ? TEXTO_PIDE_PERFIL_OTRA_VEZ_CON_FRANJA : TEXTO_PIDE_PERFIL_CON_FRANJA;
  }
  // Pregunta otra cosa o dice «antes de agendar», sin dar nada (ni pedir cómo agendar o la disponibilidad): no se le fuerza.
  // Nombrar un servicio en la pregunta («¿qué corporales manejan?») no es dar un dato de la agenda.
  const daAlgo = Boolean(nuevos.dia || nuevos.hora || nuevos.perfil?.length || nuevos.perfilNo);
  const sinForzar = !daAlgo && !aparte && ((esPreguntaAgenda(t) && !COMO_HACER.test(t) && !DISPONIBILIDAD_AGENDA.test(t)) || ANTES_DE_AGENDAR.test(t));
  const partes = [entrada, aparte ? TEXTO_PREGUNTA_PARA_LA_ASESORA : '', pregunta].filter(Boolean);
  return salida({
    texto: partes.join(PARRAFO),
    escalar: empieza,
    motivoEscalado: empieza ? 'agendar' : null,
    flags: [
      ...(empieza ? ['cita_sin_reserva'] : []),
      ...(valida ? [FLAG_AGENDA_VALIDA] : []),
      FLAG_AGENDA,
      FLAG_AGENDA_EN_CURSO,
      FLAG_AGENDA_D196,
      ...flagPerfil,
      ...flagsDeAgenda(datos),
      sinForzar ? `${PREFIJO_AGENDA_SIN_FORZAR}${clave}` : `${PREFIJO_PREGUNTA_AGENDA}${clave}`,
    ],
  });
}

/** la nota del traspaso de la agenda lista, desde los flags del turno (nunca los valores de sus datos). Pura. */
export function notaDeAgendaLista(flags: readonly string[]): string {
  const d = agendaDeFlags(flags);
  return notaAgendaLista({
    ...d,
    pregunta: d.pregunta === true,
    sinRespuesta: flags.includes(FLAG_AGENDA_PERFIL_SIN_RESPUESTA),
    sinPedir: flags.includes(FLAG_AGENDA_PERFIL_SIN_PEDIR),
  });
}

/*
 * ─── C-10, C-11 y el calendario de la IA (fase 2) ──────────────────────────────────────────
 */

/** C-11: el motivo del traspaso de una cita a menos de 2 h (en TRASPASO de decidir.ts, etiqueta `agenda-asesora`). */
export const MOTIVO_AGENDA_MENOS_2H = 'agenda_menos_2h';
/** C-11 (texto de A-AND): lo que lee el cliente; la asesora la valida a mano. */
export const TEXTO_AGENDA_MENOS_2H = 'Para hoy en tan poco tiempo no puedo apartarlo por aquí 🌸 Quedó anotado y lo estamos revisando.';
/** C-10: la agenda dijo que ese día u hora no se atiende (para medir: `agenda_fuera_de_horario:<motivo>`). */
export const FLAG_AGENDA_FUERA_DE_HORARIO = 'agenda_fuera_de_horario';
// la primera apertura y el último cierre del horario VIGENTE (el del CRM), no de uno escrito aquí.
const primeraApertura = (): number => Math.min(...Object.values(horarioAtencion()).map((v) => v[0]));
const ultimoCierre = (): number => Math.max(...Object.values(horarioAtencion()).map((v) => v[1]));

/**
 * H9: el servicio de este mensaje con el extractor. Lo que leen las reglas en el mensaje SIN
 * su nombre y sus apellidos (así «Valentina Carbonell» no es un «carbon peel», X-04) manda; el del modelo vale solo si lo
 * nombró (lo leen también las reglas, o una palabra de su nombre del catálogo está escrita). Un null del modelo no borra
 * lo de las reglas. Sobre el texto normalizado. Pura.
 */
export function servicioConExtractor(ex: Pick<DatosValidados, 'servicio' | 'nombres' | 'apellidos'>, textoNormalizado: string, servicios: readonly { nombre: string }[]): string | null {
  const nombres = [ex.nombres, ex.apellidos].filter((x): x is string => Boolean(x)).flatMap((x) => normalizar(x).split(/[\s'’-]+/)).filter((p) => p.length >= 2);
  const sinNombres = nombres.reduce((t, p) => t.replace(new RegExp(`\\b${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g'), ' '), textoNormalizado);
  const deReglas = datosDeAgenda(sinNombres, servicios).servicio;
  const delModelo = ex.servicio;
  if (delModelo) {
    const palabras = normalizar(delModelo).split(/[^a-zñ]+/).filter((p) => p.length >= 4);
    const nombrado = (deReglas !== null && normalizar(deReglas) === normalizar(delModelo)) || palabras.some((p) => new RegExp(`\\b${p}`).test(sinNombres));
    if (nombrado) return delModelo;
  }
  return deReglas;
}

/**
 * Lo que trae este paso de la agenda con lo de antes (puro; lo usan `pasoDeAgenda` y CasosTurno para saber qué pedir al
 * calendario). `relativo`: los minutos de un tiempo relativo de este mensaje («en 90 minutos»), si lo hay.
 */
export function datosDelPaso(
  agendaAntes: EstadoAgenda | null,
  texto: string,
  servicios: readonly { nombre: string }[] = [],
  opciones: { nombreSuelto?: boolean; ahora?: Date; d196?: boolean; perfilIa?: boolean } = {},
): { antes: EstadoAgenda | null; nuevos: DatosAgenda; datos: DatosAgenda; relativo: number | null } {
  const t = normalizar(texto);
  const antes = sembrarAgenda(agendaAntes);
  // el día y la hora se buscan sin los datos del perfil («15 de marzo de 1990» es su fecha de nacimiento, no el día).
  // también con la Agenda de la IA (una fecha de nacimiento no es el día de la cita).
  const base = opciones.d196 || opciones.perfilIa ? sinDatosDelPerfil(t) : t;
  let nuevos: DatosAgenda = datosDeAgenda(base, servicios, (opciones.nombreSuelto ?? Boolean(antes?.enCurso)) && !antes?.nombre);
  // A1 (verificador R6b, C18): tras una corrección («el de las 10 / no espera / mejor el de la tarde») la hora es la de lo
  // dicho después (o ninguna); el día también, si lo dice (si no, el de antes de corregir).
  const vigente = tramoVigente(base);
  if (vigente !== null) {
    const despues = datosDeAgenda(vigente, servicios, false);
    nuevos = { ...nuevos, hora: despues.hora ?? null, dia: despues.dia ?? nuevos.dia ?? null };
  }
  // (M-09 de A-MAR): a la pregunta por la hora («¿Te queda mejor en la mañana o en la tarde?»),
  // «tarde» o «mañana» sueltas son la franja (no el día: «mañana» suelta se tomaba como día).: también tras la
  // petición de los datos que pregunta la franja («¿Te queda mejor en la mañana o en la tarde? Y para crear tu perfil…»).
  const preguntoFranja = antes?.ultimaPregunta === 'hora' || (opciones.d196 === true && antes?.ultimaPregunta === 'perfil+hora' && !antes.hora);
  const franja = preguntoFranja && !nuevos.hora ? /^\W*(?:(?:en|por) )?(?:la )?(manana|tarde)\W*$/.exec(base.trim()) : null;
  if (franja) nuevos = { ...nuevos, hora: `en la ${franja[1]}`, dia: null };
  if (opciones.perfilIa) {
    // los datos de (un nombre suelto, solo si se le pidieron), la edad y si no los quiere dar.
    const d = perfilIaDelMensaje(antes, t, opciones.ahora);
    // R3-A (X-04): con el extractor, el servicio solo cambia si lo nombra (uno del catálogo); un nombre propio
    // («Valentina Carbonell») ya no se toma por un servicio.
    // H9: un null o un nombre que no nombró, del modelo, ya no borra lo que leen las reglas.
    if (antes?.extraccionIa) nuevos = { ...nuevos, servicio: servicioConExtractor(antes.extraccionIa, base, servicios) };
    if (d.partes.length) nuevos = { ...nuevos, perfil: d.partes };
    if (d.nombreParcial) nuevos = { ...nuevos, nombreParcial: true };
    if (rehusaDarDatos(t)) nuevos = { ...nuevos, perfilNo: true };
  } else if (opciones.d196) {
    // qué partes del perfil trae (un nombre suelto, solo si se le pidieron) y si no los quiere dar.
    const perfil = datosDelPerfil(t, { pidio: antes?.ultimaPregunta?.startsWith('perfil') === true });
    if (perfil.length) nuevos = { ...nuevos, perfil };
    if (rehusaDarDatos(t)) nuevos = { ...nuevos, perfilNo: true };
  }
  // (C-11): un tiempo relativo («en 90 minutos», «ahorita») es para hoy, a esa hora. (observación 6;
  //): no si responde al resumen con una espera («ahorita te digo», «un momento»): no es una hora pedida.
  const relativo = nuevos.hora || esperaTrasElResumen(agendaAntes, t) ? null : tiempoRelativo(t);
  if (relativo !== null) {
    const ahora = opciones.ahora ?? relojAgenda.ahora();
    const llega = enZonaNegocio(new Date(ahora.getTime() + relativo * 60_000));
    const hoy = enZonaNegocio(ahora).fecha;
    nuevos = { ...nuevos, dia: llega.fecha === hoy ? 'hoy' : 'manana', hora: relativo < margenMinimoMin() ? (relativo === 0 ? 'ahora mismo' : `dentro de ${relativo} minutos`) : aLaHora(llega.minutos) };
  }
  return { antes, nuevos, datos: unirAgenda(antes, nuevos), relativo };
}

/** C-11: a una persona, urgente, con la hora pedida (sin autoagendar). */
function salidaMenosDeDosHoras(datos: DatosAgenda, extra: string[] = []): SalidaRegla {
  return salida({
    texto: TEXTO_AGENDA_MENOS_2H,
    escalar: true,
    motivoEscalado: MOTIVO_AGENDA_MENOS_2H,
    flags: [FLAG_AGENDA, FLAG_AGENDA_TRASPASADA, MOTIVO_AGENDA_MENOS_2H, ...extra, ...flagsDeAgenda(datos)],
  });
}

/** La nota para la asesora de una cita a menos de 2 h (sin el nombre). */
export function notaMenosDeDosHoras(d: DatosAgenda): string {
  return `URGENTE: menos de 2 h. Pidió una cita para ${[d.dia, d.hora].filter(Boolean).join(', ') || 'muy pronto'} y el agente no la autoagenda (a menos de 2 horas, la revisión ). Servicio: ${d.servicio ?? 'sin decir'}. Validarla a mano y escribirle ya por este chat.`;
}

/** C-10: el texto cuando el horario publicado no deja ese día u hora, y lo que se pregunta después. */
export function textoFueraDeHorario(motivo: MotivoHorario, fecha: string | null, ahora: Date = relojAgenda.ahora()): string {
  const atendemos = `Atendemos ${DATOS_NEGOCIO.horarioDias}`;
  const dia = fecha ? diaHumano(fecha, ahora) : 'Ese día';
  const Dia = `${dia.charAt(0).toUpperCase()}${dia.slice(1)}`;
  switch (motivo) {
    case 'festivo':
      return `${Dia} es festivo y no atendemos (domingos y festivos cerramos) 🌸 ${atendemos}${PARRAFO}¿Qué otro día te queda bien?`;
    case 'domingo':
      return `Los domingos no atendemos 🌸 ${atendemos}${PARRAFO}¿Qué otro día te queda bien?`;
    case 'antes_de_abrir':
      return `A esa hora aún no hemos abierto 🌸 ${atendemos}${PARRAFO}¿A qué hora te queda bien?`;
    case 'despues_de_cerrar':
      return `A esa hora ya cerramos 🌸 ${atendemos}${PARRAFO}¿A qué hora te queda bien?`;
    case 'pasado':
      return `Esa hora ya pasó 🌸${PARRAFO}¿Qué otro día u hora te queda bien?`;
  }
}

function salidaFueraDeHorario(motivo: MotivoHorario, datos: DatosAgenda, empieza: boolean, fecha: string | null, ahora: Date): SalidaRegla {
  const clave = claveDeLoQueFalta(datos);
  return salida({
    texto: textoFueraDeHorario(motivo, fecha, ahora),
    escalar: empieza,
    motivoEscalado: empieza ? 'agendar' : null,
    flags: [
      ...(empieza ? ['cita_sin_reserva'] : []),
      FLAG_AGENDA,
      FLAG_AGENDA_EN_CURSO,
      FLAG_AGENDA_FUERA_DE_HORARIO,
      `${FLAG_AGENDA_FUERA_DE_HORARIO}:${motivo}`,
      ...flagsDeAgenda(datos),
      `${PREFIJO_PREGUNTA_AGENDA}${clave || 'dia'}`,
    ],
  });
}

/**
 * los datos de que trae este mensaje para la Agenda de la IA (qué partes), con lo que pidió la última respuesta delante. Nunca un valor. Pura.
 */
export function perfilIaDelMensaje(
  antes: Pick<EstadoAgenda, 'ultimaPregunta' | 'perfil' | 'extraccionIa' | 'datosRecordadosIa' | 'nombreParcial' | 'avanceDatosIa'> | null | undefined,
  texto: string,
  ahora: Date = relojAgenda.ahora(),
): { partes: ParteDelPerfil[]; nombreParcial?: boolean } {
  // tras «¿para ti o para otra persona?» (que va en lugar de la petición), sus datos cuentan.
  const pidio = antes?.ultimaPregunta?.startsWith('perfil') === true || antes?.ultimaPregunta === CLAVE_PARA_QUIEN;
  const faltan = antes?.ultimaPregunta?.startsWith(`${CLAVE_PIDE_DATOS_IA}:`) ? antes.ultimaPregunta.slice(CLAVE_PIDE_DATOS_IA.length + 1).split('+') : null;
  const faltaNombre = !(antes?.perfil ?? []).includes('nombre');
  const reglas = datosDelPerfilIa(texto, {
    pidio,
    faltaNombre,
    ahora,
  });
  // R3-A (`AGENTE_EXTRACCION=modelo`): lo leyó el modelo y lo validó el código.
  // H1: la lectura de las reglas se SUMA, no se sustituye: cualquier indicio de menor (la edad o
  // la fecha que leen las reglas, «ya casi soy mayor de edad», una TI, lo del modelo o lo ya recordado) gana, y «mayor» lo
  // dice un número (del modelo, anclado al texto, o de las reglas).
  // H5: las partes salen de lo UNIDO con lo ya recordado (el nombre en un mensaje y el apellido en otro), no solo de este.
  const ex = antes?.extraccionIa;
  if (ex) {
    const unidos = antes?.datosRecordadosIa ?? ex;
    // H-A (verificador r4b): lo recordado no es «aportó datos en este mensaje». Antes las partes salían de lo
    // unido en CADA turno: tras el resumen, «¿cuánto dura la asesoría?» parecía traer datos (una guarda) y recibía otra vez
    // el resumen entero, sin respuesta. Lo unido cuenta solo si este mensaje trajo algún valor (H5: el apellido que completa
    // el nombre de antes); si no, solo lo de este mensaje.
    const algoEnEsteMensaje = antes?.avanceDatosIa === true || ex.partes.length > 0 || [ex.nombres, ex.apellidos, ex.tipoDocumento, ex.numeroDocumento, ex.edad, ex.fechaNacimiento].some((v) => v !== null);
    const base = algoEnEsteMensaje ? unidos : ex;
    const partes = PARTES_DEL_PERFIL.filter((p) => (base.partes as readonly string[]).includes(p) || (ex.partes as readonly string[]).includes(p));
    return { partes };
  }
  // H5 (modo reglas): «me llamo Laura» y después «Gómez»: el apellido suelto completa el nombre.
  const t = normalizar(texto);
  const completaElNombre = antes?.nombreParcial === true && faltaNombre && !reglas.partes.includes('nombre') && apellidoSuelto(t);
  const partes = completaElNombre ? PARTES_DEL_PERFIL.filter((p) => p === 'nombre' || reglas.partes.includes(p)) : reglas.partes;
  const nombreParcial = faltaNombre && !partes.includes('nombre') && soloNombreDePila(t);
  return { ...reglas, partes, ...(nombreParcial ? { nombreParcial } : {}) };
}

/**
 * R4c: ¿trae este mensaje un dato del cliente que la agenda aún no tenía? Con el extractor, lo dice
 * `avanceDatosIa` (`hayDatoNuevo` de casos-turno); con las reglas, una parte del perfil nueva, la edad por primera
 * vez, el nombre de pila por primera vez o, justo después de guardar sus datos sin elección, el apellido suelto («perez»).
 * Un «sí», «ok» o «listo» nunca es un dato. Pura.
 */
function traeDatoNuevo(antes: EstadoAgenda | null, nuevos: (DatosAgenda & { nombreParcial?: boolean }) | null, t: string): boolean {
  if (antes?.avanceDatosIa === true) return true;
  if (!nuevos) return false;
  const yaDadas: readonly string[] = antes?.perfil ?? [];
  if ((nuevos.perfil ?? []).some((p) => !yaDadas.includes(p))) return true;
  if (nuevos.nombreParcial && !antes?.nombreParcial && !yaDadas.includes('nombre')) return true;
  return antes?.datosSinElegirIa === true && !antes.extraccionIa && !afirmaConfirmar(t) && !aceptaLoOfrecido(t) && apellidoSuelto(t);
}

/** las partes del perfil para el contrato (`ParteDelPerfilAgendaIa`), sin repetir y sin sus valores. Pura. */
export function partesDelPerfilIa(d: Pick<DatosAgenda, 'perfil'>): ParteDelPerfilAgendaIa[] {
  const perfil = d.perfil ?? [];
  return [
    ...(perfil.includes('nombre') ? (['nombre'] as const) : []),
    ...(perfil.includes('documento') ? (['documento'] as const) : []),
    ...(perfil.includes('fecha') ? (['fecha'] as const) : []),
    ...(perfil.includes('correo') ? (['correo'] as const) : []),
  ];
}

/** El día sin «hoy» ni «mañana» («el jueves 13 de noviembre»): guardado en un flag, sigue valiendo al día siguiente. */
function diaFijo(fecha: string): string {
  return diaHumano(fecha, new Date(0));
}

/**
 * (sandbox: «¿domingo o el lunes pueden?»): todos los días que nombra el mensaje (no solo el primero), en la ciudad del negocio
 * y sin repetir. Sobre el texto normalizado. Pura.
 *
 * H-R8-1 (verificador R8, C06 y N13): antes se quitan las horas y las partes del día (`HORA_AGENDA_TODAS`, como en
 * `datosDeAgenda`). Si no, «en la mañana», «por la mañana» o «en la mañanita» dejaban un «mañana» suelto que contaba como el
 * día siguiente, y un sábado o la víspera de un festivo la oferta empezaba con «Mañana es domingo y los domingos no
 * atendemos». «mañana», «pasado mañana», «mañana en la tarde» y «mañana en la mañana» siguen siendo un día.
 */
export function diasMencionados(textoNormalizado: string, ahora: Date = relojAgenda.ahora()): string[] {
  const todos = new RegExp(DIA_AGENDA.source, 'g');
  const sinHoras = textoNormalizado.replace(HORA_AGENDA_TODAS, ' ');
  const fechas = [...sinHoras.matchAll(todos)].map((m) => resolverDia(m[0], ahora)).filter((f): f is string => Boolean(f));
  return [...new Set(fechas)];
}

/** «el martes 17 de noviembre a las 9:00 a. m., el martes 17 … o el miércoles 18 …» (en línea, para no repetir la lista). */
function franjasEnLinea(franjas: readonly FranjaAgendaIa[], ahora: Date): string {
  const partes = franjas.map((f) => franjaHumana(f.inicio, ahora));
  return partes.length > 1 ? `${partes.slice(0, -1).join(', ')} o ${partes.at(-1)}` : (partes[0] ?? '');
}

/**
 * R3-A: cuál de las ofrecidas eligió. Con el extractor (`AGENTE_EXTRACCION=modelo`), la que dijo el
 * modelo si es una de las ofrecidas (la validó `validarDatosAgenda`), o ninguna; sin él, las reglas de hoy
 * (`eleccionEntreOfrecidas`). Pura.
 *
 * (sandbox con DeepSeek, conversaciones 47 a 49: «la primera» con el extractor sin elección volvía a ofrecer
 * otros horarios o pasaba a una asesora): si el modelo no eligió, la regla es el RESPALDO, no una adivinanza: solo vale si
 * el mensaje nombra una opción por su orden («la primera», «la del medio», «la última») o dice una hora, y la regla la
 * reconoce sin ambigüedad (`eleccionEntreOfrecidas` ya devuelve `null` con dos opciones, una negación o una hora que no se
 * ofreció). No si el modelo vio la elección ambigua (la validación la rechazó por eso).
 */
export function eleccionDelTurno(
  agendaAntes: Pick<EstadoAgenda, 'extraccionIa'> | null | undefined,
  textoNormalizado: string,
  ofrecidas: readonly string[],
  fecha: string | null,
  minutos: number | null,
): string | null {
  // A1 (verificador R6b, C18): con una corrección («el de las 10 / no espera / mejor el de la tarde») solo cuenta lo que
  // dijo después de la última (la última intención); si después no dijo nada, se retractó.
  const vigente = tramoVigente(textoNormalizado);
  if (vigente !== null) textoNormalizado = vigente;
  // H-N (verificador r4b): «la de las 3… bueno no, mejor ninguna, déjame pensarlo»: la retractación anula la elección.
  if (seRetracta(textoNormalizado) || vigente === '') return null;
  const ex = agendaAntes?.extraccionIa;
  if (!ex) return eleccionEntreOfrecidas(textoNormalizado, ofrecidas, fecha, minutos);
  const porOrdenOHora = nombraOpcion(textoNormalizado) || minutos !== null;
  const deLaRegla = porOrdenOHora ? eleccionEntreOfrecidas(textoNormalizado, ofrecidas, fecha, minutos) : null;
  if (ex.eleccion) {
    const delModelo = ofrecidas.find((o) => mismoInstante(o, ex.eleccion)) ?? null;
    // H9: la elección del modelo tiene que corresponder a lo que dijo. Con un orden o una hora
    // dichos, la regla es el control: si elige otra, gana la regla; si no puede decidir (dos opciones, una hora que no se
    // ofreció), no se elige (se vuelve a preguntar). Sin ninguna referencia a un horario («Laura Gómez, cc …»), nada.
    if (porOrdenOHora) return deLaRegla === null ? null : deLaRegla;
    return delModelo && eleccionDelModeloEncaja(textoNormalizado, delModelo, ofrecidas, fecha) ? delModelo : null;
  }
  const ambigua = ex.rechazados.some((r) => r.campo === 'eleccion' && r.motivo === 'ambigua');
  return !ambigua ? deLaRegla : null;
}

/**
 * H-N (verificador r4b): se retracta de lo que eligió en el mismo mensaje («la de las 3… bueno no, mejor
 * ninguna, déjame pensarlo», «la primera, ah no, mejor no», «olvídalo»). Sobre el texto normalizado. Pura.
 */
const RETRACTA =
  /\b(?:bueno no|mejor no|mejor ningun[ao]|ninguna|ninguno|no mejor no|olvidalo|olvida eso|dejame pensarlo|dejame lo pienso|lo pienso|lo voy a pensar|lo pensare|despues te (?:digo|confirmo|aviso)|mejor despues|todavia no se|aun no se|no estoy segura?)\b/;
export function seRetracta(textoNormalizado: string): boolean {
  // A1 (verificador R6b): «el de las 10 / no espera» (la corrección sin nada después) también es retractarse; con algo
  // después («… / no espera / mejor el de la tarde») solo cuenta eso.
  const vigente = tramoVigente(textoNormalizado);
  if (vigente === null) return RETRACTA.test(textoNormalizado);
  return vigente === '' || /^\W*no\W*$/.test(vigente) || RETRACTA.test(vigente);
}

/**
 * A1 (verificador R6b,;, conv. 105): en ráfaga «el de las 10» / «no espera» / «mejor el de la tarde», la IA
 * apartaba las 10:00 (no se ofrecía) con la primera hora dicha. Lo que vale es lo dicho DESPUÉS de la última corrección:
 *  · siempre corrigen «no espera», «no, mejor», «espera, no/mejor», «bueno no» (aunque después no diga nada);
 *  · «espera» sola corrige si después no dice nada o nombra otro horario («la primera, espera te mando mis datos» no);
 *  · «mejor» tras otro mensaje de la ráfaga o tras una coma corrige si después nombra un horario («la tercera es mejor» no).
 * Devuelve el tramo vigente (sin el «mejor», «y», «entonces» del principio; '' si no dijo nada después) o `null` si no hay
 * corrección. Sobre el texto normalizado. Pura.
 */
const CORRIGE_SIEMPRE = /(?:^|[^a-z0-9])(?:no\s*,?\s*(?:espera(?:te)?|mejor)|bueno\s*,?\s*no|espera(?:te)?\s*,?\s*(?:no|mejor))(?![a-z0-9])/g;
const CORRIGE_SI_NOMBRA = /(?:^|[^a-z0-9])espera(?:te)?(?![a-z0-9])|(?:[\n,;.]|\.\.\.|…)\s*(?:(?:y|pues|entonces)\s+)?mejor(?![a-z0-9])/g;
const NOMBRA_HORARIO = /\b(?:las?|a las)\s+\d{1,2}\b|\b\d{1,2}(?::\d{2})?\s*[ap]\.?\s?m\b|\b\d{1,2}:\d{2}\b|\b(?:primer[ao]?|segund[ao]|tercer[ao]?|ultim[ao]|del medio|manana|tarde|mediodia|medio dia|lunes|martes|miercoles|jueves|viernes|sabado|domingo|hoy|otr[ao])\b/;
function despuesDeCorregir(texto: string): string {
  // `\s` incluye el separador de la ráfaga (U+2029).
  return texto.replace(/^[\s,.;:!?¡¿…]*(?:(?:y|pues|entonces|mejor)\b[\s,.;:!?…]*)*/, '').trim();
}
export function tramoVigente(textoNormalizado: string): string | null {
  let corte = -1;
  for (const m of textoNormalizado.matchAll(CORRIGE_SIEMPRE)) corte = Math.max(corte, m.index + m[0].length);
  for (const m of textoNormalizado.matchAll(CORRIGE_SI_NOMBRA)) {
    const fin = m.index + m[0].length;
    if (fin <= corte) continue;
    const resto = despuesDeCorregir(textoNormalizado.slice(fin));
    const esEspera = /espera/.test(m[0]);
    if ((esEspera && !resto) || (resto && NOMBRA_HORARIO.test(resto))) corte = fin;
  }
  return corte < 0 ? null : despuesDeCorregir(textoNormalizado.slice(corte));
}

/**
 * H9 y H-B (verificador r4b): ¿corresponde la elección del modelo a lo que dijo, sin un orden ni una hora? Antes
 * bastaba con «referirse a un horario», y la lista incluía «si», «quiero», «otra», «otro» y cualquier día: «me queda mejor el
 * viernes» con la elección «la tercera» (no era viernes) apartaba mañana a las 12, y lo mismo «quiero otra hora», «no me
 * sirve el martes», «si», «dale, perfecto» o «ni la primera ni la segunda». Ahora:
 *  · nada si lo afirmado está vacío, si rechaza lo ofrecido o pide otro momento, o si niega algo;
 *  · con un día dicho, la elegida tiene que ser de ese día; con «en la mañana» o «en la tarde», de esa parte del día;
 *  · «sí», «dale», «perfecto», «esa»… solo eligen si se ofreció UNA;
 *  · si no, hace falta una referencia que señale una opción (un día, una parte del día, «me sirve la…», «prefiero la…»).
 * Sobre el texto normalizado. Pura.
 */
function eleccionDelModeloEncaja(textoNormalizado: string, elegida: string, ofrecidas: readonly string[], fecha: string | null): boolean {
  const t = unificarAgenda(textoNormalizado);
  const afirmado = textoAfirmado(t);
  if (!afirmado.trim() || textoNegado(t).trim() || rechazaLoOfrecido(t) || PIDE_OTRO_MOMENTO.test(t)) return false;
  const b = deInstante(elegida);
  if (!b) return false;
  if (fecha !== null && b.fecha !== fecha) return false;
  const parte = /\b(?:en|por|de|a) la (manana|tarde)\b|\b(?:la|esa|el|ese) de la (manana|tarde)\b/.exec(afirmado);
  const franja = parte?.[1] ?? parte?.[2] ?? null;
  if (franja === 'manana' && b.minutos >= 12 * 60) return false;
  if (franja === 'tarde' && b.minutos < 12 * 60) return false;
  if (fecha !== null || franja !== null) return true;
  // Un «sí» sin decir cuál: solo con una ofrecida.
  if (ofrecidas.length === 1) return /\b(?:si|sip|dale|ok|okay|listo|perfecto|claro|de una|esa|ese|esta|este|me sirve|me queda|me viene)\b/.test(afirmado);
  return /\b(?:mediodia|medio dia|temprano|la del medio)\b/.test(afirmado);
}

/**
 * El instante que pide o elige el cliente para el calendario de la IA (puro: lo usa CasosTurno antes de llamar a la API).
 * sin los datos del perfil (una fecha de nacimiento no es el día). Con una reserva ya apartada solo cuenta lo que
 * dice este mensaje (un cambio de hora: «mejor a las 3» es el mismo día de la reserva); la misma hora de la reserva no es
 * un cambio (`null`).
 */
export function instanteSolicitado(agendaAntes: EstadoAgenda | null, texto: string, servicios: readonly { nombre: string }[] = [], ahora: Date = relojAgenda.ahora()): string | null {
  const completo = sinDatosDelPerfil(normalizar(texto));
  // A1 (verificador R6b, C18): con una corrección solo cuenta lo dicho después; sin nada después, se retractó.
  const corregido = tramoVigente(completo);
  if (corregido === '') return null;
  const t = corregido ?? completo;
  const { nuevos, datos, relativo } = datosDelPaso(agendaAntes, texto, servicios, { ahora, perfilIa: true });
  if (relativo !== null && relativo < margenMinimoMin()) return null;
  const reserva = agendaAntes?.reservaIa ?? null;
  if (reserva) {
    // con la reserva apartada se le pudieron ofrecer otras franjas
    // («mejor el viernes»); `ofrecidasIa` solo trae ofertas POSTERIORES a la reserva (agendaDeTurnos corta en el turno que
    // apartó). Elegir una («la primera») es la hora nueva; si es la misma de la reserva, no es un cambio.
    const elegidaNueva = eleccionDelTurno(agendaAntes, t, agendaAntes?.ofrecidasIa ?? [], resolverDia(nuevos.dia, ahora), resolverHora(nuevos.hora));
    if (elegidaNueva) return mismoInstante(elegidaNueva, reserva.inicio) ? null : elegidaNueva;
    if (!nuevos.dia && !nuevos.hora) return null;
    if (DOS_DIAS.test(unificarAgenda(t))) return null;
    const b = deInstante(reserva.inicio);
    const fecha = resolverDia(nuevos.dia, ahora) ?? (nuevos.hora ? (b?.fecha ?? null) : null);
    const minutos = resolverHora(nuevos.hora);
    if (!fecha || minutos === null) return null;
    const pedido = instanteNegocio(fecha, minutos);
    return mismoInstante(pedido, reserva.inicio) ? null : pedido;
  }
  const elegida = eleccionDelTurno(agendaAntes, t, agendaAntes?.ofrecidasIa ?? [], resolverDia(nuevos.dia, ahora), resolverHora(nuevos.hora));
  if (elegida) return elegida;
  // nombró una opción y además una hora que no se ofreció («la primera, a las 4»): no se adivina cuál de las dos.
  if (agendaAntes?.ofrecidasIa?.length && nombraOpcion(t)) return null;
  // dos días como opciones («el viernes o el sábado a las 9»): la oferta va desde el primero (cubre los dos), pero
  // no se aparta ninguno directamente.
  if (DOS_DIAS.test(unificarAgenda(t))) return null;
  // A1 (verificador R6b, C18): tras una corrección, una hora que no se ofreció solo vale si la dijo DESPUÉS de corregir
  // («… no espera, mejor a las 4»); nunca la de antes ni una recordada de otro turno.
  if (corregido !== null && !nuevos.hora) return null;
  const fecha = fechaDeLaListaOfrecida(t, agendaAntes?.ofrecidasIa ?? [], resolverDia(datos.dia, ahora));
  const minutos = resolverHora(datos.hora);
  return fecha && minutos !== null ? instanteNegocio(fecha, minutos) : null;
}

/**
 *: ¿responde al resumen del turno anterior con una negación o una
 * espera? En esta rama el resumen guarda el INICIO de la reserva (`agenda_ia:pide_confirmar=<inicio>`). Pura.
 */
export function esperaTrasElResumen(agenda: Pick<EstadoAgenda, 'reservaIa' | 'pideConfirmarIa'> | null | undefined, textoNormalizado: string): boolean {
  const reserva = agenda?.reservaIa ?? null;
  return reserva !== null && Boolean(agenda?.pideConfirmarIa) && mismoInstante(agenda!.pideConfirmarIa!, reserva.inicio) && niegaOEspera(textoNormalizado);
}

/**
 *: ¿hay una agenda de la Agenda de la IA en curso? Una reserva, franjas ofrecidas o la
 * última pregunta de la IA (las franjas, sus datos de o el resumen). Pura.
 */
export function agendaIaEnCurso(agenda: Pick<EstadoAgenda, 'reservaIa' | 'ofrecidasIa' | 'ultimaPregunta'> | null | undefined): boolean {
  if (!agenda) return false;
  const p = agenda.ultimaPregunta ?? '';
  return Boolean(agenda.reservaIa) || Boolean(agenda.ofrecidasIa?.length) || p === 'franja' || p === CLAVE_CONFIRMAR_IA || p.startsWith(`${CLAVE_PIDE_DATOS_IA}:`);
}

/**: la clave de lo que aporta un mensaje (día, parte del día y hora), o `null`. */
function claveDeAporte(nuevos: Pick<DatosAgenda, 'dia' | 'hora'> | null | undefined, ahora: Date): string | null {
  if (!nuevos?.dia && !nuevos?.hora) return null;
  const fecha = resolverDia(nuevos.dia ?? null, ahora) ?? (nuevos.dia ? normalizar(nuevos.dia) : '');
  const minutos = resolverHora(nuevos.hora ?? null);
  return `${fecha}|${parteDelDia(nuevos.hora) ?? ''}|${minutos ?? ''}`;
}

/**
 * lo que CasosTurno necesita del paso antes de llamar al calendario (puro): el instante pedido o elegido, el día
 * para pedir las franjas desde él (dijo un día sin hora: las de ese día y las de los 7 siguientes, para alternativas
 * cercanas), el servicio, las partes del perfil que tendrá con este mensaje y si con ellas se puede confirmar.
 */
export function planAgendaIa(
  agendaAntes: EstadoAgenda | null,
  texto: string,
  servicios: readonly { nombre: string }[] = [],
  ahora: Date = relojAgenda.ahora(),
): {
  inicio: string | null;
  desde: string | null;
  servicio: string | null;
  partes: ParteDelPerfilAgendaIa[];
  completos: boolean;
  conDatos: boolean;
  otraPersona: boolean;
  confirmaAhora: boolean;
} {
  const { nuevos, datos } = datosDelPaso(agendaAntes, texto, servicios, { ahora, perfilIa: true });
  const inicio = instanteSolicitado(agendaAntes, texto, servicios, ahora);
  const conReserva = Boolean(agendaAntes?.reservaIa);
  const dia = conReserva ? nuevos.dia : datos.dia;
  // R9 (C31, N13): un día de la semana dicho solo, con una lista ofrecida que lo tiene en otra fecha, es el de la lista.
  const fecha = inicio ? null : fechaDeLaListaOfrecida(normalizar(texto), agendaAntes?.ofrecidasIa ?? [], resolverDia(dia, ahora));
  const partes = partesDelPerfilIa(datos);
  const t = normalizar(texto);
  // la cita es para otra persona (este mensaje o un turno anterior de esta agenda): no se confirma.
  // R3-A: o el extractor dice que los datos son de otra persona.
  const otraPersona = agendaAntes?.otraPersonaIa === true || citaParaOtraPersona(t) || agendaAntes?.extraccionIa?.datosDe === 'otra_persona';
  // la confirmación es SIEMPRE explícita. Solo se confirma si la ÚLTIMA
  // respuesta del agente fue el resumen de ESA reserva (`pideConfirmarIa`), el mensaje entero es un «sí» corto sin negación
  // ni espera, no trae un día ni una hora nuevos y la reserva vigente es la del resumen. Un «sí» a otra pregunta (el precio,
  // «¿quieres agendar?») nunca confirma.
  const reserva = agendaAntes?.reservaIa ?? null;
  const confirmaAhora =
    Boolean(reserva && agendaAntes?.pideConfirmarIa) &&
    mismoInstante(agendaAntes!.pideConfirmarIa!, reserva!.inicio) &&
    !inicio &&
    !nuevos.dia &&
    !nuevos.hora &&
    afirmaConfirmar(t);
  return {
    inicio,
    desde: fecha,
    servicio: datos.servicio ? datos.servicio.slice(0, 120) : null,
    partes,
    completos: !otraPersona && faltanParaConfirmar(partes).length === 0 && confirmaAhora,
    // Este mensaje trae datos del perfil (nunca se confirma en el mismo turno en que llegan: primero el resumen).
    conDatos: Boolean(nuevos.perfil?.length),
    otraPersona,
    confirmaAhora,
  };
}

/**
 * R3-A (punto 7 del encargo; -r1/extraccion.md, «leerle los valores antes de confirmar»): el resumen
 * con los datos que dio, para que los valide: «Te confirmo tu asesoría para <día y hora> a nombre de <Nombre Apellido>,
 * <tipo> <número>, <edad> años…». `null` si no están todos (nombre, apellido, tipo, número y edad) o no son suyos: entonces
 * el resumen de siempre (`textoResumenConfirmar`). Pura.
 */
export function textoResumenConDatos(inicio: string, datos: DatosValidados | null, ahora: Date = relojAgenda.ahora()): string | null {
  const b = deInstante(inicio);
  if (!b || !datosParaLeer(datos)) return null;
  const quien = `${nombrePropio(datos.nombres)} ${nombrePropio(datos.apellidos)}, ${datos.tipoDocumento} ${datos.numeroDocumento}, ${datos.edad} años`;
  return `Te confirmo tu asesoría para ${diaHumano(b.fecha, ahora)} ${aLaHora(b.minutos)} a nombre de ${quien}, en la ${DATOS_NEGOCIO.direccion}. ¿La dejo agendada? Responde sí para confirmar; si algún dato está mal, dime cuál y lo corrijo. Si la cita es para otra persona, avísame 🌸`;
}

/** la clave de la petición de los datos con lo que falta (`perfil_ia:nombre+documento+mayor_de_edad`). */
function claveDatosIa(faltan: readonly ParteDelPerfilAgendaIa[]): string {
  return `${CLAVE_PIDE_DATOS_IA}:${faltan.join('+')}`;
}

/**
 * Fase 2: el paso de la agenda con el calendario de la IA encendido.: la IA agenda de
 * principio a fin. En orden:
 *  1. `confirmar` respondió: confirmada → «¡Listo!…» y a una asesora con `agendar-asesoria` (MOTIVO_AGENDA_IA_CONFIRMADA);
 *     la reserva ya no está (caducó, se liberó, pasó la hora) → alternativas; si falló o no se puede → a una asesora con
 *     la reserva separada («confírmala en el panel», MOTIVO_AGENDA_COMPLETA, `agenda-asesora`).
 * 2. Eligió o pidió una hora: apartada → N3, en el mismo mensaje los datos de (marca `agendar` con `ia-agendando`,
 *     sin nota); con `confirma` apagado o sin poder pedir los datos, como antes (a la asesora). Si no se pudo, las
 *     alternativas con el motivo; a menos de 2 h, a una persona.
 *  3. Con una reserva apartada: N4, los datos (nunca al modelo): «Solo me falta…»; sin ellos tras TOPE_PREGUNTAS_AGENDA
 * peticiones, o si no los quiere dar (antes se le explica para qué, a), a una asesora (MOTIVO_AGENDA_IA_SIN_DATOS).
 *  4. Si no: N1, la oferta de 3 horarios (los de su día y su parte del día, si los dijo).
 */
function pasoConCalendario(
  datos: DatosAgenda,
  ia: ResultadoAgendaIa,
  c: {
    empieza: boolean;
    aporta: boolean;
    ahora: Date;
    fecha: string | null;
    t: string;
    antes?: EstadoAgenda | null;
    nuevos?: DatosAgenda;
    confirma?: boolean;
    sinPedir?: boolean;
  },
): SalidaRegla {
  // (punto 14): sin servicio en lo dicho para la agenda, el servicio de interés de la conversación.
  if (!datos.servicio && c.antes?.interes) datos = { ...datos, servicio: c.antes.interes.replace(/-/g, ' ') };
  // La IA agenda: la marca `agendar` con `ia-agendando` (decidir.ts: sin nota y la conversación sigue en `pending`).
  const marcaIa = (siempre: boolean) => (c.empieza || siempre ? { escalar: true, motivoEscalado: 'agendar' as const } : { escalar: false, motivoEscalado: null });
  // y la oferta que responde a un día,
  // una franja o una hora que NO había dado antes en esta agenda lo marca (`agenda_ia:afina`) y no cuenta para el tope de
  // ofertas sin elegir (agendaDeTurnos, `ofertasSinAportar`). Repetir el día o la hora («el viernes» otra vez) no libra del
  // tope. Lo aportado queda en cada oferta (`agenda_ia:aporte=`).
  const aporte = claveDeAporte(c.nuevos, c.ahora);
  const afina = aporte !== null && !(c.antes?.aportesIa ?? []).includes(aporte);
  const marcasDeAporte = [...(afina ? [FLAG_AGENDA_IA_AFINA] : []), ...(aporte ? [`${PREFIJO_APORTE}${aporte}`] : [])];
  // (sandbox): `agenda_ia:agendando` en TODA oferta, no solo en la primera. Sin ella, si el modelo
  // marcaba `agendar` en una nueva oferta, salían la nota «…pasa la conversación al equipo» y `agenda-asesora` mientras la
  // IA seguía agendando. `cita_sin_reserva` sigue siendo solo de la primera.
  const inicioDeLaAgenda = (flags: string[]) => ({
    ...marcaIa(false),
    flags: [...(c.empieza ? ['cita_sin_reserva'] : []), FLAG_IA_AGENDANDO, ...marcasDeAporte, ...flags],
  });
  const sinFranjas = (extra: string[]) =>
    salida({ texto: TEXTO_SIN_FRANJAS, escalar: true, motivoEscalado: MOTIVO_AGENDA_INCOMPLETA, flags: [FLAG_AGENDA, FLAG_AGENDA_TRASPASADA, 'agenda_ia:sin_franjas', ...extra, ...flagsDeAgenda(datos)] });
  const conLaFranja = (inicio: string): DatosAgenda => {
    const b = deInstante(inicio);
    return b ? { ...datos, dia: diaFijo(b.fecha), hora: aLaHora(b.minutos) } : datos;
  };
  const nuevos = c.nuevos ?? null;
  const flagPerfil = nuevos && nuevos.perfil?.length && !c.empieza ? [FLAG_AGENDA_PERFIL] : [];
  const liberada = ia.liberada ? [`${PREFIJO_LIBERADA}${ia.liberada}`] : [];
  // F-01: tras
  // TOPE_PREGUNTAS_AGENDA ofertas seguidas sin elegir, a una asesora (`agenda-asesora`), con la reserva si la hay.
  // el tope no cuenta si este mensaje trae un día, una franja o una hora NUEVOS en esta agenda (va
  // afinando: «el viernes», «en la tarde»); solo las ofertas a las que respondió sin elegir ni aportar. (
  // 4;): repetir lo ya aportado no libra, y hay un tope total de TOPE_OFERTAS_IA ofertas por agenda: al
  // llegar, a una asesora pase lo que pase.
  const sinEleccion =
    (!c.empieza && !afina && c.antes?.ultimaPregunta === 'franja' && (c.antes.ofertasSinAportar ?? c.antes.repeticiones ?? 0) >= TOPE_PREGUNTAS_AGENDA) ||
    (c.antes?.ofertasIa ?? 0) >= TOPE_OFERTAS_IA;
  // la cita es para otra persona (este mensaje o un turno anterior de esta agenda).
  // R3-A: o el extractor dice que los datos son de otra persona.
  const otraPersona = c.antes?.otraPersonaIa === true || citaParaOtraPersona(c.t) || c.antes?.extraccionIa?.datosDe === 'otra_persona';
  const flagOtra = otraPersona ? [FLAG_OTRA_PERSONA] : [];
  // nombró a un pariente y no dijo «para mí»: antes de los datos o del resumen, UNA pregunta.
  // la respuesta a la pregunta cuenta como «para mí» también si trae SUS datos sin un pariente.
  const respondeParaQuien = c.antes?.ultimaPregunta === CLAVE_PARA_QUIEN;
  // sus datos como respuesta cuentan como «para mí» solo si en la agenda
  // no hubo una mención de otra persona sin parentesco («para ella», «mi hija me pidió que le agendara»…) y la edad viene en
  // primera persona («soy mayor de edad», «tengo 34 años»). Con la edad en tercera o una mención previa, a una asesora; sin
  // la edad, se pregunta una vez «¿Esos datos son tuyos?».
  const conDatos = Boolean(c.nuevos?.perfil?.length);
  const otroAntes = c.antes?.mencionaOtroIa === true || mencionaOtroTercero(c.t);
  const datosDeOtro = conDatos && (otroAntes || mencionaPariente(c.t) || edadEnTerceraPersona(c.t));
  // con «la asesoría es de mi mamá» antes, ni la edad en primera persona basta: «¿Esos datos son tuyos?».
  const deParienteAntes = c.antes?.citaDeParienteIa === true || citaDeUnPariente(c.t);
  const datosSuyos = conDatos && !datosDeOtro && !deParienteAntes && edadEnPrimeraPersona(c.t);
  const preguntarDatosTuyos = respondeParaQuien && !diceParaMi(c.t) && conDatos && !datosDeOtro && !datosSuyos;
  // a «¿Esos datos son tuyos?» SOLO vale una afirmación corta («sí»,
  // «son míos», «sí, son míos», «para mí», «yo»), sin datos de identidad. Única excepción: si lo que dio antes fue SOLO un
  // nombre (la pregunta va con CLAVE_DATOS_TUYOS_PARCIAL), el mensaje que completa el documento o la edad, sin un nombre
  // (no se guarda el valor del primero: cualquier nombre puede ser otro), sin otra persona y en primera persona o sin
  // persona, cuenta como «sí». Otro nombre, otro documento, «ella / él / los de / son de» ⇒ a una asesora.
  const respondeDatosParcial = c.antes?.ultimaPregunta === CLAVE_DATOS_TUYOS_PARCIAL;
  const respondeDatosTuyos = c.antes?.ultimaPregunta === CLAVE_DATOS_TUYOS || respondeDatosParcial;
  const partesNuevas = c.nuevos?.perfil ?? [];
  const otraReferencia =
    /\b(?:ella|de el|los de|las de|son de|es de|suyos|suyas|sus datos)\b|\bel (?:es|tiene|se llama|nacio)\b/.test(c.t) ||
    mencionaPariente(c.t) ||
    mencionaOtroTercero(c.t) ||
    citaDeUnPariente(c.t) ||
    edadEnTerceraPersona(c.t);
  const afirmacionCorta =
    partesNuevas.length === 0 &&
    (afirmaConfirmar(c.t) || diceParaMi(c.t) || /^\W*(?:si\W+)?(?:son mios|son mias|mios|mias|si son mios|si son mias|son los mios|yo|soy yo)\W*$/.test(c.t));
  // El nombre se mira en el mensaje mismo (con el nombre ya dado, `nuevos` no lo vuelve a marcar): «Ana Ruiz Pérez, CC …».
  // R3-A: con el extractor, el nombre que leyó el modelo (validado), aunque no complete nombre y apellido.
  const traeUnNombre = c.antes?.extraccionIa
    ? partesNuevas.includes('nombre') || c.antes.extraccionIa.nombres !== null || c.antes.extraccionIa.apellidos !== null
    : partesNuevas.includes('nombre') || datosDelPerfilIa(c.t, { pidio: true }).partes.includes('nombre');
  const completaLoParcial = respondeDatosParcial && partesNuevas.length > 0 && !traeUnNombre;
  const confirmaDatosTuyos = respondeDatosTuyos && !otraReferencia && (afirmacionCorta || completaLoParcial);
  const respondeParaMi = (respondeParaQuien && (diceParaMi(c.t) || datosSuyos)) || confirmaDatosTuyos;
  const paraMi = c.antes?.paraMiIa === true || diceParaMi(c.t) || respondeParaMi;
  const extraParaMi = respondeParaMi ? [FLAG_PARA_MI] : [];
  // «para mí y mi hija», o tras el «para mí», «mi hija también quiere una cita»: varias citas.
  const variasPersonas =
    c.antes?.variasIa === true || paraMiYOtra(c.t, respondeParaQuien) || (c.antes?.paraMiIa === true && mencionaPariente(c.t) && /\b(?:cita|asesoria|tambien|agend\w*)\b/.test(c.t));
  const hayQuePreguntar =
    (c.antes?.mencionaParienteIa === true || mencionaPariente(c.t)) && !paraMi && !otraPersona && !c.antes?.preguntoParaQuienIa && c.confirma !== false && !c.sinPedir;
  const preguntaParaQuien = (texto: string, extra: string[], marca: boolean) =>
    salida({
      texto,
      ...(marca ? marcaIa(true) : { escalar: false, motivoEscalado: null }),
      flags: [FLAG_AGENDA, FLAG_AGENDA_EN_CURSO, FLAG_IA_AGENDANDO, FLAG_PREGUNTA_PARA_QUIEN, ...extra, ...flagPerfil, ...flagsDeAgenda(datos), `${PREFIJO_PREGUNTA_AGENDA}${CLAVE_PARA_QUIEN}`],
    });
  const aOtraPersona = (r: { id: string; inicio: string } | null, extra: string[] = []) =>
    salida({
      texto: textoOtraPersona(r?.inicio ?? null, c.ahora),
      escalar: true,
      motivoEscalado: MOTIVO_AGENDA_OTRA_PERSONA,
      flags: [
        FLAG_AGENDA,
        FLAG_AGENDA_TRASPASADA,
        FLAG_OTRA_PERSONA,
        ...(r ? [FLAG_RESERVA_PENDIENTE, `${PREFIJO_RESERVA}${r.id}`, `${PREFIJO_INICIO}${r.inicio}`] : []),
        ...extra,
        ...flagsDeAgenda(r ? conLaFranja(r.inicio) : datos),
      ],
    });
  const aVariasPersonas = (r: { id: string; inicio: string } | null) =>
    salida({
      texto: textoVariasIa(r?.inicio ?? null, c.ahora),
      escalar: true,
      motivoEscalado: MOTIVO_VARIAS_PERSONAS,
      flags: [FLAG_AGENDA, FLAG_AGENDA_TRASPASADA, FLAG_VARIAS_IA, ...(r ? [FLAG_RESERVA_PENDIENTE, `${PREFIJO_RESERVA}${r.id}`, `${PREFIJO_INICIO}${r.inicio}`] : []), ...flagsDeAgenda(r ? conLaFranja(r.inicio) : datos)],
    });
  const aAsesoraNeutra = (r: { id: string; inicio: string }) =>
    salida({
      texto: textoAsesoraNeutra(r.inicio, c.ahora),
      escalar: true,
      motivoEscalado: MOTIVO_AGENDA_OTRA_PERSONA,
      flags: [FLAG_AGENDA, FLAG_AGENDA_TRASPASADA, 'agenda_ia:para_quien_sin_respuesta', FLAG_RESERVA_PENDIENTE, `${PREFIJO_RESERVA}${r.id}`, `${PREFIJO_INICIO}${r.inicio}`, ...flagsDeAgenda(conLaFranja(r.inicio))],
    });
  // el resumen fijo antes de confirmar. Solo un «sí» corto y entero en el turno SIGUIENTE confirma
  // (`planAgendaIa.confirmaAhora`); el inicio exacto va en `agenda_ia:pide_confirmar=<inicio>`.
  // R3-A: con los valores recordados (C3), el resumen se los lee para que los valide.
  const resumen = (inicio: string, extra: string[], marca: boolean) =>
    salida({
      texto: textoResumenConDatos(inicio, c.antes?.datosRecordadosIa ?? null, c.ahora) ?? textoResumenConfirmar(inicio, c.ahora),
      ...(marca ? marcaIa(true) : { escalar: false, motivoEscalado: null }),
      flags: [
        FLAG_AGENDA,
        FLAG_AGENDA_EN_CURSO,
        FLAG_IA_AGENDANDO,
        FLAG_IA_PIDE_CONFIRMAR,
        `${PREFIJO_PIDE_CONFIRMAR}${inicio}`,
        ...extra,
        ...extraParaMi,
        ...flagPerfil,
        ...flagsDeAgenda(conLaFranja(inicio)),
        `${PREFIJO_PREGUNTA_AGENDA}${CLAVE_CONFIRMAR_IA}`,
      ],
    });
  const aUnaAsesoraSinEleccion = () => {
    const r = c.antes?.reservaIa ?? null;
    return salida({
      texto: TEXTO_SIN_ELECCION,
      escalar: true,
      motivoEscalado: MOTIVO_AGENDA_INCOMPLETA,
      flags: [
        FLAG_AGENDA,
        FLAG_AGENDA_TRASPASADA,
        FLAG_SIN_ELECCION,
        ...(r ? [FLAG_RESERVA_PENDIENTE, `${PREFIJO_RESERVA}${r.id}`, `${PREFIJO_INICIO}${r.inicio}`] : []),
        // R4c: lo que se le ofreció y no eligió, para que la nota lo diga (no cuenta como oferta vigente).
        ...(c.antes?.ofrecidasIa ?? []).map((iso) => `${PREFIJO_NO_ELIGIO}${iso}`),
        ...flagsDeAgenda({ ...datos, dia: null, hora: null }),
      ],
    });
  };

  // el calendario no respondió (o se apagó) a mitad de la agenda de la IA: a
  // una asesora, visible (`agenda-asesora` y nota), con la reserva si la hay. Nunca se queda solo con `ia-agendando`.
  if (ia.caida) {
    const r = c.antes?.reservaIa ?? null;
    return salida({
      texto: TEXTO_AGENDA_IA_CAIDA,
      escalar: true,
      motivoEscalado: MOTIVO_AGENDA_INCOMPLETA,
      flags: [FLAG_AGENDA, FLAG_AGENDA_TRASPASADA, FLAG_AGENDA_IA_CAIDA, ...(r ? [FLAG_RESERVA_PENDIENTE, `${PREFIJO_RESERVA}${r.id}`, `${PREFIJO_INICIO}${r.inicio}`] : []), ...flagPerfil, ...flagsDeAgenda({ ...datos, dia: null, hora: null })],
    });
  }

  // 1. Lo que respondió `confirmar`.
  const conf = ia.confirmar ?? null;
  if (conf) {
    const r = conf.respuesta;
    const inicio = r?.ok ? r.inicio : conf.inicio;
    const reserva = [`${PREFIJO_RESERVA}${conf.reservaId}`, `${PREFIJO_INICIO}${inicio}`, ...liberada];
    if (r?.ok) {
      return salida({
        texto: textoConfirmada(r.inicio, c.ahora),
        escalar: true,
        motivoEscalado: MOTIVO_AGENDA_IA_CONFIRMADA,
        flags: [FLAG_AGENDA, FLAG_AGENDA_COMPLETA, FLAG_APARTADA, FLAG_IA_CONFIRMADA, `${PREFIJO_CONFIRMAR}ok`, ...reserva, ...flagPerfil, ...flagsDeAgenda(conLaFranja(r.inicio))],
      });
    }
    if (r && !r.ok && (r.motivo === 'no_apartada' || r.motivo === 'pasado')) {
      // La reserva ya no está apartada (caducó, se liberó) o ya pasó la hora: otras franjas (la misma hora primero si sigue
      // libre: la ordena el CRM); al elegir, se aparta con una clave nueva y se confirma en ese turno (ya dio los datos).
      // E2E del seguimiento (S1): si una persona la rechazó o la escaló, esa hora no se vuelve a ofrecer.
      const porPersona = r.estado === 'rechazada' || r.estado === 'escalada';
      const alternativas = porPersona ? r.alternativas.filter((f) => !mismoInstante(f.inicio, conf.inicio)) : r.alternativas;
      const otras = alternativas.length ? alternativas : ia.franjas.filter((f) => !mismoInstante(f.inicio, conf.inicio));
      const ofrecer = alternativas.length ? alternativas.slice(0, 3) : tresOpciones(otras);
      const caida = [FLAG_SIN_RESERVA, `${PREFIJO_CONFIRMAR}${r.motivo}`, `${PREFIJO_RESERVA}${conf.reservaId}`];
      if (!ofrecer.length) return sinFranjas([...caida, ...flagPerfil]);
      if ((c.antes?.ofertasIa ?? 0) >= TOPE_OFERTAS_IA) return aUnaAsesoraSinEleccion();
      return salida({
        texto: textoAlternativas(r.motivo === 'pasado' ? 'pasado' : null, ofrecer, c.ahora, r.motivo === 'pasado' ? null : TEXTO_RESERVA_CAIDA),
        escalar: false,
        motivoEscalado: null,
        flags: [FLAG_AGENDA, FLAG_AGENDA_EN_CURSO, ...caida, ...flagPerfil, ...flagsDeOfrecidas(ofrecer), ...flagsDeAgenda({ ...datos, dia: null, hora: null }), `${PREFIJO_PREGUNTA_AGENDA}franja`],
      });
    }
    // Falló, venció el plazo, el CRM no tiene la ruta, la agenda se apagó o la reserva no es de esta conversación: el
    // cupo sigue separado y una asesora la confirma en el panel (`agenda-asesora`).
    return salida({
      texto: textoSinConfirmar(conf.inicio, c.ahora),
      escalar: true,
      motivoEscalado: MOTIVO_AGENDA_COMPLETA,
      flags: [FLAG_AGENDA, FLAG_AGENDA_COMPLETA, FLAG_APARTADA, `${PREFIJO_CONFIRMAR}${r ? r.motivo : 'error'}`, ...reserva, ...flagPerfil, ...flagsDeAgenda(conLaFranja(conf.inicio))],
    });
  }

  // 2. Eligió o pidió una hora.
  const pedida = ia.pedida ?? null;
  if (pedida) {
    const conFranja = conLaFranja(pedida.inicio);
    const ap = pedida.apartar;
    if (ap?.ok && cupoApartado(ap)) {
      const reserva = [FLAG_APARTADA, `${PREFIJO_RESERVA}${ap.reservaId}`, `${PREFIJO_INICIO}${ap.inicio}`, ...liberada];
      const faltan = faltanParaConfirmar(partesDelPerfilIa(datos));
      // varias citas: a una asesora con la reserva.
      if (variasPersonas && c.confirma !== false) return aVariasPersonas({ id: ap.reservaId, inicio: ap.inicio });
      // para otra persona, el cupo queda separado y una asesora termina con sus datos.
      if (otraPersona && c.confirma !== false) return aOtraPersona({ id: ap.reservaId, inicio: ap.inicio }, liberada);
      // nombró a un pariente: antes de pedir los datos (o del resumen), para quién es.
      if (hayQuePreguntar) return preguntaParaQuien(textoApartadaParaQuien(ap.inicio, c.ahora), reserva, true);
      // Vuelta atrás (`AGENTE_AGENDA_IA_CONFIRMA=apagado`) o sin poder pedir los datos (autorización rechazada): como antes,
      // aparta y pasa a la asesora (`agenda-asesora`).
      if (c.confirma === false || c.sinPedir) {
        return salida({
          texto: textoApartada(pedida.inicio, c.ahora),
          escalar: true,
          motivoEscalado: MOTIVO_AGENDA_COMPLETA,
          flags: [FLAG_AGENDA, FLAG_AGENDA_COMPLETA, ...reserva, ...(c.sinPedir ? [FLAG_AGENDA_PERFIL_SIN_PEDIR] : []), ...flagPerfil, ...flagsDeAgenda(conFranja)],
        });
      }
      // ya tiene los datos (los dio antes o en este mensaje): el resumen; nunca se confirma en el
      // mismo turno en que llega la hora.
      if (!faltan.length) return resumen(ap.inicio, reserva, true);
      // N3: el cupo separado y, en el mismo mensaje, los datos de que faltan.
      return salida({
        texto: textoApartadaPideDatos(ap.inicio, faltan, c.ahora),
        ...marcaIa(true),
        flags: [FLAG_AGENDA, FLAG_AGENDA_EN_CURSO, FLAG_IA_AGENDANDO, FLAG_IA_PIDE_DATOS, ...reserva, ...flagPerfil, ...flagsDeAgenda(conFranja), `${PREFIJO_PREGUNTA_AGENDA}${claveDatosIa(faltan)}`],
      });
    }
    if (ap?.ok) {
      // `ok: true` con la reserva liberada, rechazada o escalada (la misma clave repetida devuelve su estado
      // actual): no hay cupo apartado y esa hora no se puede volver a apartar con esta clave. Nunca «Te aparto…»: otras
      // franjas válidas (sin la pedida) o, si no hay, a una persona.
      const noApartada = `${PREFIJO_NO_APARTADA}${ap.estado}`;
      const otras = ia.franjas.filter((f) => Date.parse(f.inicio) !== Date.parse(pedida.inicio));
      const siguientes = otras.filter((f) => Date.parse(f.inicio) > Date.parse(pedida.inicio));
      const ofrecer = tresOpciones(siguientes.length ? siguientes : otras);
      if (!ofrecer.length) return sinFranjas([noApartada]);
      if (sinEleccion) return aUnaAsesoraSinEleccion();
      return salida({
        texto: textoAlternativas(null, ofrecer, c.ahora),
        ...inicioDeLaAgenda([FLAG_AGENDA, FLAG_AGENDA_EN_CURSO, noApartada, ...flagsDeOfrecidas(ofrecer), ...flagsDeAgenda({ ...datos, dia: null, hora: null }), `${PREFIJO_PREGUNTA_AGENDA}franja`]),
      });
    }
    const va = pedida.validar;
    const motivo = ap && !ap.ok ? ap.motivo : va && !va.valida ? va.motivo : null;
    if ((ap && !ap.ok && ap.escalarAPersona) || va?.escalarAPersona || motivo === 'menos_de_margen') {
      return salidaMenosDeDosHoras(conFranja, ['agenda_ia:menos_de_margen', ...(ap && !ap.ok && ap.reservaId ? [`${PREFIJO_RESERVA}${ap.reservaId}`] : [])]);
    }
    const propuestas = (ap && !ap.ok ? ap.alternativas : va?.alternativas) ?? [];
    const despues = ia.franjas.filter((f) => Date.parse(f.inicio) > Date.parse(pedida.inicio));
    const ofrecer = tresOpciones(propuestas.length ? propuestas : despues.length ? despues : ia.franjas);
    if (!ofrecer.length) return sinFranjas(motivo ? [`agenda_ia:${motivo}`] : []);
    if (sinEleccion) return aUnaAsesoraSinEleccion();
    const sinPedida: DatosAgenda = { ...datos, dia: null, hora: null };
    return salida({
      texto: textoAlternativas(motivo, ofrecer, c.ahora, motivo === 'fuera_de_horario' ? explicacionFueraDeHorario(pedida.inicio) : null),
      ...inicioDeLaAgenda([FLAG_AGENDA, FLAG_AGENDA_EN_CURSO, ...(motivo ? [`agenda_ia:${motivo}`] : []), ...flagPerfil, ...flagsDeOfrecidas(ofrecer), ...flagsDeAgenda(sinPedida), `${PREFIJO_PREGUNTA_AGENDA}franja`]),
    });
  }

  // 3. N4: con una reserva apartada, los datos de (por código: el turno no va al modelo).
  const reserva = c.antes?.reservaIa ?? null;
  // con la reserva y franjas ofrecidas DESPUÉS («¿tienes algo el jueves?»), un mensaje
  // que no elige ni trae día, hora o datos («sí», «ok») vuelve a preguntar cuál prefiere con esas mismas franjas (si siguen
  // libres), sin el resumen de la vieja ni contarlo como resumen.
  const sinDatosNuevos = !nuevos?.perfil?.length && !nuevos?.perfilNo;
  // E2E final con DeepSeek (S4, bucle): elegir entre las franjas ofrecidas DESPUÉS la misma hora de la reserva vigente
  // («la primera» = sáb 9:00 ya apartada) es elegir esa reserva: sigue el flujo (con los datos, el resumen de esa hora; sin
  // ellos, pedirlos). Antes no contaba como elección y volvía «¿Cuál de estos prefieres?» sin fin.
  const elegida = reserva && c.antes?.ofrecidasIa?.length ? eleccionDelTurno(c.antes, c.t, c.antes.ofrecidasIa, resolverDia(nuevos?.dia ?? null, c.ahora), resolverHora(nuevos?.hora ?? null)) : null;
  const eligeLaReserva = Boolean(reserva && elegida && mismoInstante(elegida, reserva.inicio));
  if (reserva && !c.fecha && c.antes?.ofrecidasIa?.length && sinDatosNuevos && !niegaOEspera(c.t) && !otraPersona && !eligeLaReserva && c.antes.reofrecidasIa) {
    // Defensa: «¿Cuál de estos prefieres?» no sale dos veces seguidas. Auditoría final (O2): las franjas
    // ofrecidas DESPUÉS de la reserva solo existen porque el cliente pidió otro día u otra hora (o rechazó la vigente),
    // así que nunca se vuelve al resumen de la hora que dejó: a una asesora con la reserva separada, tenga o no los datos.
    return salida({
      texto: TEXTO_SIN_ELECCION,
      escalar: true,
      motivoEscalado: MOTIVO_AGENDA_COMPLETA,
      flags: [FLAG_AGENDA, FLAG_AGENDA_COMPLETA, FLAG_APARTADA, `${PREFIJO_CONFIRMAR}sin_eleccion`, `${PREFIJO_RESERVA}${reserva.id}`, `${PREFIJO_INICIO}${reserva.inicio}`, ...flagPerfil, ...flagsDeAgenda(datos)],
    });
  } else if (reserva && !c.fecha && c.antes?.ofrecidasIa?.length && sinDatosNuevos && !niegaOEspera(c.t) && !otraPersona && !eligeLaReserva) {
    const ofrecidas = new Set(c.antes.ofrecidasIa.map((x) => Date.parse(x)));
    const libres = ia.franjas.filter((f) => ofrecidas.has(Date.parse(f.inicio)));
    const ofrecer = libres.length ? libres : tresOpciones(ia.franjas.filter((f) => !mismoInstante(f.inicio, reserva.inicio)));
    if (ofrecer.length) {
      return salida({
        texto: libres.length ? textoCualPrefieres(ofrecer, c.ahora) : textoOfrecer(ofrecer, c.ahora, null),
        escalar: false,
        motivoEscalado: null,
        flags: [FLAG_AGENDA, FLAG_AGENDA_EN_CURSO, FLAG_IA_AGENDANDO, 'agenda_ia:reofrecidas', ...flagsDeOfrecidas(ofrecer), ...flagsDeAgenda({ ...datos, dia: null, hora: null }), `${PREFIJO_PREGUNTA_AGENDA}franja`],
      });
    }
  }
  if (reserva && !c.fecha) {
    const faltan = faltanParaConfirmar(partesDelPerfilIa(datos));
    const conReserva = [`${PREFIJO_RESERVA}${reserva.id}`, `${PREFIJO_INICIO}${reserva.inicio}`];
    const aSinDatos = (extra: string[]) =>
      salida({
        texto: textoSinDatosIa(reserva.inicio, c.ahora),
        escalar: true,
        motivoEscalado: MOTIVO_AGENDA_IA_SIN_DATOS,
        flags: [FLAG_AGENDA, FLAG_AGENDA_TRASPASADA, ...conReserva, ...extra, ...flagPerfil, ...flagsDeAgenda(datos)],
      });
    // varias citas («para mí y mi hija», «mi hija también quiere una cita»): a una asesora.
    if (variasPersonas && c.confirma !== false) return aVariasPersonas(reserva);
    // la respuesta al resumen nombra a otra persona («es para mi señora», «no
    // es para mí»): no se confirma; a una asesora (antes que la pregunta de «para quién»).
    const trasElResumen = (Boolean(c.antes?.pideConfirmarIa) || (c.antes?.resumenesIa ?? 0) > 0) && !respondeParaQuien;
    // «mi esposo me lleva / me acompaña» no es otra cita.
    if (trasElResumen && mencionaPariente(c.t) && !diceParaMi(c.t) && !soloQuienLaAcompana(c.t) && c.confirma !== false) return otraPersona ? aOtraPersona(reserva) : aAsesoraNeutra(reserva);
    // «mejor para otro día», «¿se puede para otra hora?»: otras franjas (sin la de la reserva); al elegir,
    // se aparta la nueva y se libera la vieja.
    // también en pregunta («¿se puede cambiar la hora?»); con «el mismo día», solo las de ese día.
    if (PIDE_OTRO_MOMENTO.test(c.t) && !c.nuevos?.dia && !c.nuevos?.hora) {
      const sinLaReserva = ia.franjas.filter((f) => !mismoInstante(f.inicio, reserva.inicio));
      const mismoDia = /\b(?:el )?mismo dia\b|\bese mismo dia\b|\bese dia\b/.test(c.t) ? deInstante(reserva.inicio)?.fecha ?? null : null;
      const deEseDia = mismoDia ? franjasDe(sinLaReserva, mismoDia) : [];
      const otras = tresOpciones(mismoDia && deEseDia.length ? deEseDia : sinLaReserva);
      if (otras.length) {
        return salida({
          texto: textoOfrecer(otras, c.ahora, mismoDia && !deEseDia.length ? 'Ese día no tengo otro espacio 🌸' : 'Claro 🌸'),
          escalar: false,
          motivoEscalado: null,
          flags: [FLAG_AGENDA, FLAG_AGENDA_EN_CURSO, FLAG_IA_AGENDANDO, 'agenda_ia:otro_dia', ...flagsDeOfrecidas(otras), ...flagsDeAgenda({ ...datos, dia: null, hora: null }), `${PREFIJO_PREGUNTA_AGENDA}franja`],
        });
      }
    }
    // con la reserva, una franja nueva que la deja fuera («a las 3 pm salgo del
    // trabajo» = desde las 3; «mejor en la tarde») o un rechazo que la incluye («a las 12 no puedo») no es un «sí» a la
    // reserva: otras franjas que cumplan (las del mismo día primero), sin la reservada; al elegir, se aparta la nueva y se
    // libera la vieja. Los datos que dio en este mensaje se conservan.
    {
      const r = deInstante(reserva.inicio);
      const comoFranja = { inicio: reserva.inicio, fin: reserva.inicio, cupoLibre: 1 } as FranjaAgendaIa;
      const rangoNuevo = rangoDeHora(nuevos?.hora ?? null);
      const parteNueva = rangoNuevo ? null : parteDelDia(nuevos?.hora ?? null);
      const rechazado = negadoDeAgenda(c.t);
      const fueraDeLoPedido = Boolean(r) && ((rangoNuevo !== null && !franjasEnRango([comoFranja], rangoNuevo).length) || (parteNueva !== null && !franjasDe([comoFranja], null, parteNueva).length));
      const rechazaLaReserva = (rechazado.dia !== null || rechazado.hora !== null) && sinRechazado([comoFranja], rechazado, c.ahora).length === 0;
      if (fueraDeLoPedido || rechazaLaReserva) {
        const sinLaReserva = sinRechazado(ia.franjas.filter((f) => !mismoInstante(f.inicio, reserva.inicio)), rechazado, c.ahora);
        const cumplen = rangoNuevo ? franjasEnRango(sinLaReserva, rangoNuevo) : parteNueva ? franjasDe(sinLaReserva, null, parteNueva) : sinLaReserva;
        const delMismoDia = r ? franjasDe(cumplen, r.fecha) : [];
        const otras = tresOpciones(delMismoDia.length ? delMismoDia : cumplen);
        if (otras.length) {
          return salida({
            texto: textoOfrecer(otras, c.ahora, 'Claro 🌸'),
            escalar: false,
            motivoEscalado: null,
            flags: [FLAG_AGENDA, FLAG_AGENDA_EN_CURSO, FLAG_IA_AGENDANDO, 'agenda_ia:otra_franja', ...flagPerfil, ...flagsDeOfrecidas(otras), ...flagsDeAgenda({ ...datos, dia: null, hora: null }), `${PREFIJO_PREGUNTA_AGENDA}franja`],
          });
        }
      }
    }
    // sus datos sin la edad en primera persona: «¿Esos datos son tuyos?» (una vez).
    if (preguntarDatosTuyos && c.confirma !== false) {
      return salida({
        texto: TEXTO_DATOS_TUYOS,
        escalar: false,
        motivoEscalado: null,
        flags: [
          FLAG_AGENDA,
          FLAG_AGENDA_EN_CURSO,
          FLAG_IA_AGENDANDO,
          FLAG_PREGUNTA_DATOS_TUYOS,
          `${PREFIJO_RESERVA}${reserva.id}`,
          `${PREFIJO_INICIO}${reserva.inicio}`,
          ...flagPerfil,
          ...flagsDeAgenda(datos),
          // SOLO un nombre (sin documento) ⇒ la respuesta puede completar los datos (datos en partes).
          `${PREFIJO_PREGUNTA_AGENDA}${(c.nuevos?.perfil ?? []).length === 1 && c.nuevos?.perfil?.[0] === 'nombre' ? CLAVE_DATOS_TUYOS_PARCIAL : CLAVE_DATOS_TUYOS}`,
        ],
      });
    }
    // La respuesta a «¿Esos datos son tuyos?»: «sí / son míos / para mí» sigue; lo demás, a una asesora con un texto neutro.
    if (respondeDatosTuyos && !confirmaDatosTuyos && c.confirma !== false) return aAsesoraNeutra(reserva);
    // y r3 (O3): la respuesta a «¿para ti o para otra persona?»: «para mí» (o sus datos suyos)
    // sigue; «para mi hija…», los datos de otra persona u otra respuesta, a una asesora con un texto neutro.
    if (respondeParaQuien && !respondeParaMi && c.confirma !== false) return otraPersona ? aOtraPersona(reserva, ['agenda_ia:para_otra']) : aAsesoraNeutra(reserva);
    // para otra persona no se piden sus datos ni se confirma: a una asesora con la reserva.
    if (otraPersona && c.confirma !== false) return aOtraPersona(reserva);
    if (hayQuePreguntar) return preguntaParaQuien(TEXTO_PARA_QUIEN, [`${PREFIJO_RESERVA}${reserva.id}`, `${PREFIJO_INICIO}${reserva.inicio}`], false);
    const aLaAsesoraConLaReserva = (motivo: string) =>
      salida({
        texto: textoSinConfirmar(reserva.inicio, c.ahora),
        escalar: true,
        motivoEscalado: MOTIVO_AGENDA_COMPLETA,
        flags: [FLAG_AGENDA, FLAG_AGENDA_COMPLETA, FLAG_APARTADA, `${PREFIJO_CONFIRMAR}${motivo}`, ...conReserva, ...flagPerfil, ...flagsDeAgenda(datos)],
      });
    // Con todos los datos y sin confirmar en este turno.
    if (!faltan.length || c.confirma === false) {
      if (c.confirma === false || c.sinPedir) return aLaAsesoraConLaReserva('sin_llamar');
      const pidio = Boolean(c.antes?.pideConfirmarIa) && mismoInstante(c.antes!.pideConfirmarIa!, reserva.inicio);
      // Dijo que sí al resumen y aun así no se confirmó (el CRM no tiene `confirmar`): a la asesora con la reserva separada.
      if (pidio && afirmaConfirmar(c.t)) return aLaAsesoraConLaReserva('sin_llamar');
      // R3-A (X-21): tras el resumen corrige un dato («ah no, mi cédula es…»; una menor ya la tomó la guarda): el resumen
      // otra vez con el dato corregido, sin pasar del tope de resúmenes.
      if (c.antes?.extraccionIa?.correccion && c.antes.extraccionIa.partes.length > 0) {
        return (c.antes.resumenesIa ?? 0) >= TOPE_RESUMENES_IA ? aLaAsesoraConLaReserva('sin_si') : resumen(reserva.inicio, [...conReserva, 'agenda_ia:dato_corregido'], false);
      }
      // Dijo que no o que espera («déjame pensarlo», «cancélala», «claro que no», «después te confirmo»): no se confirma ni
      // se reenvía el resumen (punto 15, también si el turno anterior no fue el resumen); la reserva sigue separada.
      if (niegaOEspera(c.t)) {
        return salida({
          texto: TEXTO_ESPERA_CONFIRMAR,
          escalar: false,
          motivoEscalado: null,
          flags: [FLAG_AGENDA, FLAG_AGENDA_EN_CURSO, FLAG_IA_AGENDANDO, FLAG_ESPERA_CONFIRMAR, ...conReserva, ...flagPerfil, ...flagsDeAgenda(datos)],
        });
      }
      // Tras TOPE_RESUMENES_IA resúmenes sin «sí», a una asesora con la reserva separada (nunca un bucle de resúmenes).
      if ((c.antes?.resumenesIa ?? 0) >= TOPE_RESUMENES_IA) return aLaAsesoraConLaReserva(c.antes?.sinHistorialIa ? 'sin_historial' : 'sin_si');
      // el «sí» llegó pero no se pudo comprobar el historial: el resumen otra vez.
      if (c.antes?.sinHistorialIa) return resumen(reserva.inicio, [...conReserva, 'agenda_ia:sin_historial'], false);
      return resumen(reserva.inicio, conReserva, false);
    }
    if (c.sinPedir) return aSinDatos([FLAG_AGENDA_PERFIL_SIN_PEDIR]);
    // En vivo A: el tope duro, como red, cuente o no como avance
    // (TOPE_PETICIONES_DATOS_IA peticiones desde que se apartó): nunca un bucle de «Solo me falta…».
    const sinAvanceAntes = c.antes?.peticionesDatosIa ?? 0;
    if ((c.antes?.peticionesDatosIaTotal ?? sinAvanceAntes) >= TOPE_PETICIONES_DATOS_IA) return aSinDatos([FLAG_AGENDA_PERFIL_SIN_RESPUESTA]);
    // En vivo B: un documento a medias (con el extractor: el número sin el tipo, o al revés) pide solo lo que falta de él.
    const recordados = c.antes?.datosRecordadosIa ?? null;
    const detalle: DetalleDePeticion = {
      documento: recordados?.numeroDocumento && !recordados.tipoDocumento ? 'tipo' : recordados?.tipoDocumento && !recordados.numeroDocumento ? 'numero' : null,
    };
    const pideTipo = faltan.includes('documento') && detalle.documento === 'tipo' ? [FLAG_IA_PIDE_TIPO] : [];
    const pide = (texto: string, extra: string[] = []) =>
      salida({
        texto,
        escalar: false,
        motivoEscalado: null,
        flags: [FLAG_AGENDA, FLAG_AGENDA_EN_CURSO, FLAG_IA_AGENDANDO, FLAG_IA_PIDE_DATOS, ...extra, ...pideTipo, ...extraParaMi, ...flagOtra, ...flagPerfil, ...flagsDeAgenda(datos), `${PREFIJO_PREGUNTA_AGENDA}${claveDatosIa(faltan)}`],
      });
    // (a): no los quiere dar. La primera vez, para qué sirven (y que una asesora le puede ayudar); la segunda, a ella.
    if (nuevos?.perfilNo) return c.antes?.explicoDatosIa ? aSinDatos([`${PREFIJO_AGENDA}perfil_no`]) : pide(textoExplicaDatos(faltan), [FLAG_IA_EXPLICO_DATOS]);
    // En vivo A: dio su nombre sin el apellido («me llamo maria jose»): se reconoce y se le pide el apellido. Con el
    // extractor, el nombre validado; con las reglas, sin nombrarla (el valor no se guarda).
    const nombreSinApellido = faltan.includes('nombre') && (recordados ? Boolean(recordados.nombres && !recordados.apellidos) : datos.nombreParcial === true);
    const pideLoQueFalta = (siAvanza: boolean) =>
      nombreSinApellido
        ? textoPideApellido(recordados?.nombres ? nombrePropio(recordados.nombres) : null, faltan, detalle)
        : siAvanza
          ? textoFaltanDatos(faltan, detalle)
          : textoPideDatosOtraVez(faltan, detalle);
    // Avanza si trae una parte requerida que faltaba (repetir el nombre o «soy mayor de edad» no es avanzar). En vivo A:
    // también un dato nuevo y válido que aún no completa una parte (el nombre sin el apellido, el número sin el tipo), leído
    // por el extractor (`avanceDatosIa`) o por las reglas (el nombre de pila).
    const avanza = faltan.length < faltanParaConfirmar(partesDelPerfilIa(c.antes ?? {})).length;
    const avance = avanza || c.antes?.avanceDatosIa === true || (nuevos?.nombreParcial === true && c.antes?.nombreParcial !== true);
    // Con avance, la petición que sigue no cuenta para el tope (FLAG_IA_AVANCE_DATOS).
    if (avance) return pide(pideLoQueFalta(true), [FLAG_IA_AVANCE_DATOS]);
    // En vivo A: sin avance, el tope de TOPE_PETICIONES_SIN_AVANCE_IA peticiones sin avance (la del cupo separado cuenta).
    // Antes, `repeticiones` de la misma clave: el nombre sin apellido no cambia la clave y contaba como un turno sin avance.
    if (sinAvanceAntes >= TOPE_PETICIONES_SIN_AVANCE_IA) return aSinDatos([FLAG_AGENDA_PERFIL_SIN_RESPUESTA]);
    return pide(pideLoQueFalta(false));
  }

  // 4. N1: la oferta (los de su día y su parte del día, si los dijo; si no hay, los más cercanos de esa parte del día).
  // (sandbox con DeepSeek, conversaciones 47 a 49): nombró una de las opciones («la primera», «la segunda o
  // la tercera») y no se pudo saber cuál (ni el extractor ni la regla sin ambigüedad). Antes contaba como «no aporta» =
  // rechazo y se ofrecían OTRAS franjas (las 10:00 en vez de las 9:00, sin explicar nada), o, con dos ofertas seguidas, pasaba
  // a una asesora. Ahora: la primera vez, las MISMAS ofrecidas otra vez («¿Cuál de estos prefieres?»), también si ya se
  // llegó al tope de ofertas; si vuelve a pasar justo después de esa repregunta, el tope de siempre (a una asesora).
  const reofrecerLasMismas = (marca: string[] = []) => {
    const ofrecidas = new Set((c.antes?.ofrecidasIa ?? []).map((x) => Date.parse(x)));
    const libres = ia.franjas.filter((f) => ofrecidas.has(Date.parse(f.inicio)));
    if (!libres.length) return null;
    return salida({
      texto: textoCualPrefieres(libres, c.ahora),
      ...inicioDeLaAgenda([FLAG_AGENDA, FLAG_AGENDA_EN_CURSO, 'agenda_ia:reofrecidas', ...marca, ...flagOtra, ...flagsDeOfrecidas(libres), ...flagsDeAgenda({ ...datos, dia: null, hora: null }), `${PREFIJO_PREGUNTA_AGENDA}franja`]),
    });
  };
  // En vivo C: «la de las 9» con dos (o más) ofrecidas a las 9:00. Antes, otra lista sin explicar (las 9:00
  // de otros días). Ahora una pregunta corta que desambigua sobre las MISMAS ofrecidas, que quedan como las ofrecidas de
  // este turno (así «la del miércoles» o «la primera» eligen entre ellas). Si la vuelve a dejar ambigua tras esa pregunta,
  // el tope de siempre.
  const ofrecidasAntes = c.antes?.ofrecidasIa ?? [];
  if (!c.empieza && ofrecidasAntes.length >= 2) {
    const ambiguas = ambiguasEntreOfrecidas(c.t, ofrecidasAntes, resolverDia(nuevos?.dia ?? null, c.ahora), resolverHora(nuevos?.hora ?? null));
    const libres = ia.franjas.filter((f) => ambiguas.some((iso) => mismoInstante(iso, f.inicio)));
    if (libres.length >= 2 && !(c.antes?.desambiguaIa && sinEleccion)) {
      return salida({
        texto: textoDesambigua(libres.map((f) => f.inicio), c.ahora),
        ...inicioDeLaAgenda([FLAG_AGENDA, FLAG_AGENDA_EN_CURSO, FLAG_IA_DESAMBIGUA, ...flagOtra, ...flagPerfil, ...flagsDeOfrecidas(libres), ...flagsDeAgenda({ ...datos, dia: null, hora: null }), `${PREFIJO_PREGUNTA_AGENDA}franja`]),
      });
    }
  }
  // En vivo C: con horarios ofrecidos, da sus datos sin elegir ni pedir otro día u hora («Andrea López Mora cc 43567890 27
  // años»). Antes contaba como una oferta sin respuesta y, tras dos, pasaba a una asesora (`agenda_ia:sin_eleccion`). Ahora
  // los datos quedan (flagPerfil y la memoria del extractor) y se vuelve a preguntar por las MISMAS ofrecidas, sin traspasar
  // en este turno; si en el siguiente tampoco elige, el tope de siempre.
  // R4c (en vivo: «me llamo maria jose», «perez», «cc 52 123 456» sin elegir): al tercer mensaje pasaba a una
  // asesora (`agenda_ia:sin_eleccion`) aunque cada uno traía un dato nuevo. Ahora, mientras el mensaje traiga un dato NUEVO
  // (como en las peticiones de los datos: FLAG_IA_AVANCE_DATOS / `hayDatoNuevo`), se guardan y se vuelve a preguntar el
  // horario, sin traspasar; solo un mensaje sin dato nuevo (ni elección) tras esa pregunta llega al tope de siempre.
  const datoNuevo = !c.empieza && ofrecidasAntes.length > 0 && !reserva && !nuevos?.dia && !nuevos?.hora && !rechazaLoOfrecido(c.t) && traeDatoNuevo(c.antes ?? null, nuevos, c.t);
  const conDatosSinElegir =
    !c.empieza &&
    ofrecidasAntes.length > 0 &&
    !reserva &&
    (conDatos || datoNuevo) &&
    !nuevos?.dia &&
    !nuevos?.hora &&
    !rechazaLoOfrecido(c.t) &&
    (!c.antes?.datosSinElegirIa || datoNuevo);
  if (conDatosSinElegir) {
    const ofrecidas = new Set(ofrecidasAntes.map((x) => Date.parse(x)));
    const libres = ia.franjas.filter((f) => ofrecidas.has(Date.parse(f.inicio)));
    if (libres.length) {
      const pregunta = c.antes?.desambiguaIa && libres.length >= 2 ? textoDesambigua(libres.map((f) => f.inicio), c.ahora) : textoCualPrefieres(libres, c.ahora);
      // R9 (C03): si dijo su nombre, se le acusa («¡Gracias, Yesica!»).
      const nombreDePila = nombreDePilaDicho(c.t);
      return salida({
        texto: `¡Gracias${nombreDePila ? `, ${nombreDePila}` : ''}! ${pregunta}`,
        ...inicioDeLaAgenda([
          FLAG_AGENDA,
          FLAG_AGENDA_EN_CURSO,
          FLAG_IA_DATOS_SIN_ELEGIR,
          ...(c.antes?.desambiguaIa ? [FLAG_IA_DESAMBIGUA] : []),
          ...extraParaMi,
          ...flagOtra,
          ...flagPerfil,
          ...flagsDeOfrecidas(libres),
          ...flagsDeAgenda({ ...datos, dia: null, hora: null }),
          `${PREFIJO_PREGUNTA_AGENDA}franja`,
        ]),
      });
    }
  }
  const nombraUnaOpcion = !c.empieza && Boolean(c.antes?.ofrecidasIa?.length) && !nuevos?.dia && !nuevos?.hora && !rechazaLoOfrecido(c.t) && nombraOpcion(c.t);
  if (nombraUnaOpcion && !c.antes?.reofrecidasIa) {
    const otraVez = reofrecerLasMismas([FLAG_OPCION_SIN_LEER]);
    if (otraVez) return otraVez;
  }
  // R4c (en vivo: «Ese horario ya está lleno. Te puedo ofrecer: [3] ¿Cuál te queda mejor?» → «si» pasaba a una
  // asesora con `agenda_ia:sin_eleccion`): un «sí» / «ok» con VARIAS ofrecidas es ambiguo, no un rechazo. Una pregunta corta
  // («¿Cuál de los tres?») sobre las MISMAS ofrecidas, también si ya se llegó al tope de ofertas; si justo después vuelve a
  // contestar sin elegir, el tope de siempre (`reofrecidasIa`).
  const siAmbiguo =
    !c.empieza &&
    ofrecidasAntes.length >= 2 &&
    !nuevos?.dia &&
    !nuevos?.hora &&
    !rechazaLoOfrecido(c.t) &&
    (afirmaConfirmar(c.t) || aceptaLoOfrecido(c.t)) &&
    !c.antes?.reofrecidasIa;
  if (siAmbiguo) {
    const ofrecidas = new Set(ofrecidasAntes.map((x) => Date.parse(x)));
    const libres = ia.franjas.filter((f) => ofrecidas.has(Date.parse(f.inicio)));
    if (libres.length >= 2) {
      return salida({
        texto: textoCualDeLasOfrecidas(libres, c.ahora),
        ...inicioDeLaAgenda([
          FLAG_AGENDA,
          FLAG_AGENDA_EN_CURSO,
          'agenda_ia:reofrecidas',
          FLAG_IA_SI_AMBIGUO,
          ...flagOtra,
          ...flagsDeOfrecidas(libres),
          ...flagsDeAgenda({ ...datos, dia: null, hora: null }),
          `${PREFIJO_PREGUNTA_AGENDA}franja`,
        ]),
      });
    }
  }
  // F-01: tras TOPE_PREGUNTAS_AGENDA ofrecimientos seguidos sin elegir, a una asesora con lo que haya.
  if (sinEleccion) return aUnaAsesoraSinEleccion();
  // un «sí» / «ok» sin elegir tras una oferta: las mismas franjas, «¿Cuál de estos prefieres?»
  // (no otras, ni la hora de antes).: también si nombró una opción que no se pudo leer (antes del tope).
  if (!c.empieza && c.antes?.ofrecidasIa?.length && !nuevos?.dia && !nuevos?.hora && !rechazaLoOfrecido(c.t) && (afirmaConfirmar(c.t) || aceptaLoOfrecido(c.t) || nombraUnaOpcion)) {
    const otraVez = reofrecerLasMismas(nombraUnaOpcion ? [FLAG_OPCION_SIN_LEER] : []);
    if (otraVez) return otraVez;
  }
  //: ante un rechazo sin un día ni una hora nuevos («ninguno me sirve»), otras franjas, no las ya ofrecidas.
  const rechazo = (rechazaLoOfrecido(c.t) || !c.aporta) && !nuevos?.dia && !nuevos?.hora;
  const yaOfrecidas = rechazo && c.antes?.ofrecidasIa?.length ? new Set(c.antes.ofrecidasIa.map((x) => Date.parse(x))) : null;
  // E2E final (S4): con una reserva vigente, la oferta no repite la hora ya apartada.
  const reservada = c.antes?.reservaIa?.inicio ?? null;
  const libresSinLaReserva = reservada ? ia.franjas.filter((f) => !mismoInstante(f.inicio, reservada)) : ia.franjas;
  const sinLasOfrecidas = yaOfrecidas ? libresSinLaReserva.filter((f) => !yaOfrecidas.has(Date.parse(f.inicio))) : [];
  const todasAntes = sinLasOfrecidas.length ? sinLasOfrecidas : libresSinLaReserva.length ? libresSinLaReserva : ia.franjas;
  // lo que el mensaje rechaza no se vuelve a ofrecer («hoy no puedo», «en la tarde no
  // puedo», «a las 3 no puedo», «no antes de las 10», «salgo del trabajo a las 5»). Si no queda nada, las demás libres
  // sin lo rechazado; si tampoco, a una persona (nunca se ofrece lo que dijo que no).
  const rechazado = negadoDeAgenda(c.t);
  const sinLoRechazado = sinRechazado(todasAntes, rechazado, c.ahora);
  const todas = sinLoRechazado.length ? sinLoRechazado : sinRechazado(ia.franjas, rechazado, c.ahora);
  if (!todas.length) return sinFranjas(['agenda_ia:todo_rechazado']);
  // (punto 7): «después de las 4», «antes de las 11»: solo las franjas de ese rango (si hay alguna).
  const enRango = franjasEnRango(todas, rangoDeHora(datos.hora));
  const enElRango = enRango.length ? enRango : todas;
  // R9 (N12): «entre semana» deja fuera los sábados (si queda alguna de lunes a viernes).
  const habiles = ENTRE_SEMANA.test(c.t) ? enElRango.filter((f) => diaDeLaSemanaDe(f.inicio) !== 6) : enElRango;
  const candidatas = habiles.length ? habiles : enElRango;
  const parte = parteDelDia(datos.hora);
  const delDiaPedido = franjasDe(candidatas, c.fecha, parte);
  const deEsaParte = parte ? franjasDe(candidatas, null, parte) : [];
  const ofrecer = tresOpciones(delDiaPedido.length ? delDiaPedido : deEsaParte.length ? deEsaParte : candidatas);
  if (!ofrecer.length) return sinFranjas([]);

  const sinEseDia = c.fecha !== null && !delDiaPedido.length;
  // E2E con el modelo real: una hora exacta sin día («¿puede ser a las 7 de la noche?»). Fuera del horario,
  // se dice que a esa hora no atendemos y cuándo sí; dentro, las franjas de esa hora (otros días) o que a esa hora no hay.
  const horaPedida = c.fecha === null && !parte && !rangoDeHora(datos.hora) ? resolverHora(datos.hora) : null;
  const fueraDeHora = horaPedida !== null && (horaPedida < primeraApertura() || horaPedida >= ultimoCierre());
  const aEsaHora = horaPedida !== null && !fueraDeHora ? candidatas.filter((f) => deInstante(f.inicio)?.minutos === horaPedida) : [];
  if (aEsaHora.length) {
    return salida({
      texto: textoOfrecer(tresOpciones(aEsaHora), c.ahora, c.empieza ? '¡Con gusto te ayudo a agendar tu asesoría!' : null),
      ...inicioDeLaAgenda([FLAG_AGENDA, FLAG_AGENDA_EN_CURSO, 'agenda_ia:ofrecidas', ...flagOtra, ...flagPerfil, ...flagsDeOfrecidas(tresOpciones(aEsaHora)), ...flagsDeAgenda(datos), `${PREFIJO_PREGUNTA_AGENDA}franja`]),
    });
  }
  const explicacionHora =
    horaPedida === null
      ? null
      : fueraDeHora
        ? `A las ${horaHumana(horaPedida)} no tenemos atención; atendemos ${DATOS_NEGOCIO.horarioDias.replace(/\.$/, '')}.`
        : `A las ${horaHumana(horaPedida)} no tengo espacios disponibles.`;
  // (sandbox): si pidió un domingo o un festivo (uno o varios días), se dice POR QUÉ no se atiende («Los
  // domingos no atendemos y el lunes 16 de noviembre es festivo (Independencia de Cartagena).»), no «no tengo espacios».
  const fechasPedidas = [...new Set([...(c.fecha ? [c.fecha] : []), ...diasMencionados(c.t, c.ahora)])];
  const razonesCierre = fechasPedidas.map((f) => porQueNoSeAtiende(f, c.ahora)).filter((r): r is string => Boolean(r));
  const motivoCierre = razonesCierre.length ? unirRazones(razonesCierre) : null;
  const preguntaPorQue = /\bpor ?que\b/.test(c.t);
  const entrada = explicacionHora
    ? explicacionHora
    : motivoCierre
    ? preguntaPorQue ? `Porque ${motivoCierre.charAt(0).toLowerCase()}${motivoCierre.slice(1)}` : motivoCierre
    : sinEseDia
    ? `${diaHumano(c.fecha!, c.ahora).replace(/^./, (x) => x.toUpperCase())} no tengo espacios disponibles${parte ? ` en la ${parte === 'manana' ? 'mañana' : 'tarde'}` : ''}.`
    : c.empieza ? '¡Con gusto te ayudo a agendar tu asesoría!' : c.aporta ? (preguntaDisponibilidad(c.t) ? 'Sí 🌸' : '¡Gracias!') : null;
  // (sandbox: «¿por qué el lunes no?» dos veces → el mismo bloque idéntico): si las franjas son las mismas que
  // ya le mostró, no se repite la lista: el motivo y «¿te sirve alguno de los que te mostré…?» en una línea; a la segunda
  // vez seguida, «Como te comenté, …».
  const anteriores = c.antes?.ofrecidasIa ?? [];
  const mismaOferta = anteriores.length === ofrecer.length && ofrecer.every((f) => anteriores.some((x) => mismoInstante(x, f.inicio)));
  if (mismaOferta && (motivoCierre || sinEseDia) && !otraPersona && entrada) {
    const yaLoDijo = c.antes?.mismaOfertaIa === true;
    const motivo = yaLoDijo ? `Como te comenté, ${entrada.replace(/^Porque /, '').charAt(0).toLowerCase()}${entrada.replace(/^Porque /, '').slice(1)}` : entrada;
    return salida({
      texto: `${motivo.replace(/\.?$/, '.')} ¿Te sirve alguno de los que te mostré: ${franjasEnLinea(ofrecer, c.ahora)}? 🌸`,
      ...inicioDeLaAgenda([FLAG_AGENDA, FLAG_AGENDA_EN_CURSO, 'agenda_ia:ofrecidas', 'agenda_ia:misma_oferta', ...flagOtra, ...flagPerfil, ...flagsDeOfrecidas(ofrecer), ...flagsDeAgenda({ ...datos, dia: null }), `${PREFIJO_PREGUNTA_AGENDA}franja`]),
    });
  }
  return salida({
    texto: textoOfrecer(ofrecer, c.ahora, otraPersona && c.empieza ? '¡Con gusto!' : entrada, otraPersona),
    // Con sus datos en el mismo mensaje («…, mayor de edad. Pero mejor el viernes»), la oferta es una guarda: no va al modelo.
    ...inicioDeLaAgenda([FLAG_AGENDA, FLAG_AGENDA_EN_CURSO, 'agenda_ia:ofrecidas', ...flagOtra, ...(otraPersona ? [FLAG_OFERTA_OTRA_PERSONA] : []), ...flagPerfil, ...flagsDeOfrecidas(ofrecer), ...flagsDeAgenda(sinEseDia ? { ...datos, dia: null } : datos), `${PREFIJO_PREGUNTA_AGENDA}franja`]),
  });
}

/*
 * ───: los motivos y las notas de la Agenda de la IA ──────────────────────────────────────────
 */

/** La IA confirmó la reserva con los datos completos: a una asesora (open + equipo) para confirmarla. En TRASPASO. */
export const MOTIVO_AGENDA_IA_CONFIRMADA = 'agenda_ia_confirmada';
/** La reserva quedó apartada y no dio los datos (tras dos peticiones) o no los quiso dar: a una asesora. En TRASPASO. */
export const MOTIVO_AGENDA_IA_SIN_DATOS = 'agenda_ia_sin_datos';
/** la cita es para otra persona: a una asesora con la reserva separada. En TRASPASO (`agenda-asesora`). */
export const MOTIVO_AGENDA_OTRA_PERSONA = 'agenda_otra_persona';

/** «el martes 27 de octubre, a las 8:00 a. m» (sin el punto final: la frase lo pone). */
function cuandoEnLaNota(d: Pick<DatosAgenda, 'dia' | 'hora'>): string {
  return [d.dia, d.hora].filter(Boolean).join(', ').replace(/\.$/, '') || 'sin día ni hora';
}

/** Las partes que dio, legibles, desde los flags (nunca los valores). */
function partesDadas(flags: readonly string[]): string {
  const partes = partesDelPerfilIa(agendaDeFlags(flags));
  return partes.length ? partesLegiblesIa(partes) : 'ninguno';
}

/**
 * La nota de la cita que dejó agendada la IA (texto del diseño: «Cita agendada por la IA»): día, hora,
 * servicio, la reserva y qué datos dio, SIN sus valores (están en el chat). Pura.
 */
export function notaAgendaIaConfirmada(flags: readonly string[]): string {
  const d = agendaDeFlags(flags);
  const reserva = flags.find((f) => f.startsWith(PREFIJO_RESERVA))?.slice(PREFIJO_RESERVA.length) ?? 'sin id';
  const pregunta = d.pregunta ? ` ${NOTA_PREGUNTA_EN_AGENDA}` : '';
  return `Cita agendada por la IA. ${cuandoEnLaNota(d)} (reserva ${reserva}, ya confirmada en la Agenda de la IA). Servicio: ${d.servicio ?? 'sin decir'}. Dio ${partesDadas(flags)} (los valores están en el chat; «Llenar con IA» en la ficha). Si la hora choca, muévela y avísale por este chat.${pregunta}`;
}

/** La nota cuando la IA apartó y no consiguió los datos (o no los quiso dar): la reserva sigue apartada. Pura. */
/**
 * la cita es para otra persona. Día, hora y la reserva si la hay, sin valores personales; la asesora
 * confirma la edad y los datos de quien se valora (protección de datos si es menor) y la reserva en el panel. Pura.
 */
export function notaAgendaOtraPersona(flags: readonly string[]): string {
  const d = agendaDeFlags(flags);
  const reserva = flags.find((f) => f.startsWith(PREFIJO_RESERVA))?.slice(PREFIJO_RESERVA.length) ?? null;
  const cupo = reserva ? `La IA le apartó un cupo en la Agenda de la IA (reserva ${reserva}): ${cuandoEnLaNota(d)}; la reserva sigue apartada (caduca si nadie la confirma). ` : 'No hay reserva apartada. ';
  return `La cita es para otra persona (no para quien escribe): confirmar la edad y los datos de quien se valora. ${cupo}Servicio: ${d.servicio ?? 'sin decir'}. Confírmala en el panel`;
}

export function notaAgendaIaSinDatos(flags: readonly string[]): string {
  const d = agendaDeFlags(flags);
  const reserva = flags.find((f) => f.startsWith(PREFIJO_RESERVA))?.slice(PREFIJO_RESERVA.length) ?? 'sin id';
  const por = flags.includes(`${PREFIJO_AGENDA}perfil_no`)
    ? 'no quiso dar sus datos por el chat'
    : flags.includes(FLAG_AGENDA_PERFIL_SIN_PEDIR)
      ? 'no se le pidieron los datos (autorización de datos rechazada o solicitud sobre sus datos)'
      : `no dio los datos tras pedírselos ${TOPE_PREGUNTAS_AGENDA} veces`;
  return `La IA le apartó un cupo en la Agenda de la IA (reserva ${reserva}): ${cuandoEnLaNota(d)}. Servicio: ${d.servicio ?? 'sin decir'}. ${por.charAt(0).toUpperCase()}${por.slice(1)}; dio: ${partesDadas(flags)}. Pídele lo que falta, confirma la reserva en el panel (caduca si nadie la confirma)`;
}

/**
 * R4c (en vivo: la nota decía «tras dos preguntas seguidas el agente no entendió todos los datos… El agente no
 * ofreció días ni horas», con los datos dados y tres horarios ofrecidos): la nota del traspaso por no elegir ninguno de los
 * horarios de la Agenda de la IA (`agenda_ia:sin_eleccion`). Dice lo que se le ofreció, qué dio (nunca sus valores) y qué
 * falta. Pura.
 */
export function notaAgendaIaSinEleccion(flags: readonly string[]): string {
  const d = agendaDeFlags(flags);
  const ofrecidas = flags.filter((f) => f.startsWith(PREFIJO_NO_ELIGIO)).map((f) => franjaParaLaNota(f.slice(PREFIJO_NO_ELIGIO.length)));
  const listaOfrecidas = ofrecidas.length > 1 ? `${ofrecidas.slice(0, -1).join(', ')} y ${ofrecidas.at(-1)}` : (ofrecidas[0] ?? '');
  const dadas = partesDelPerfilIa(d);
  const faltan = faltanParaConfirmar(dadas);
  const reserva = flags.find((f) => f.startsWith(PREFIJO_RESERVA))?.slice(PREFIJO_RESERVA.length) ?? null;
  const oferta = ofrecidas.length ? `La IA le ofreció ${listaOfrecidas} en la Agenda de la IA` : 'La IA le ofreció horarios de la Agenda de la IA';
  const dio = dadas.length ? `Dio ${partesLegiblesIa(dadas)} (los valores están en el chat)` : 'No dio sus datos';
  const falta = `falta: elegir el horario${faltan.length ? ` y ${partesLegiblesIa(faltan)}` : ''}`;
  const cupo = reserva ? ` Tiene un cupo apartado (reserva ${reserva}) sin confirmar: confírmalo o libéralo en el panel.` : ' No hay ningún cupo apartado.';
  return `Quiere agendar su asesoría. ${oferta} y no eligió ninguno. Servicio: ${d.servicio ?? 'sin decir'}. ${dio}; ${falta}.${cupo} Búscale un horario por este chat y termina de agendarla.`;
}

/**
 * La nota de la reserva apartada por la IA (sin el nombre): la asesora la confirma o la rechaza en el panel.: si ya
 * dio los datos y `confirmar` no se pudo (falló, venció el plazo, 404), lo dice: «confírmala en el panel».
 */
export function notaReservaIa(d: DatosAgenda, reservaId: string, flags: readonly string[] = []): string {
  const confirmar = flags.find((f) => f.startsWith(PREFIJO_CONFIRMAR))?.slice(PREFIJO_CONFIRMAR.length);
  const datosDados = partesDelPerfilIa(d);
  const conDatos = datosDados.length ? ` Dio ${partesLegiblesIa(datosDados)} (los valores están en el chat; «Llenar con IA» en la ficha).` : '';
  if (confirmar && confirmar !== 'ok') {
    return `Pidió agendar su asesoría y el agente apartó un cupo en la agenda de la IA (reserva ${reservaId}): ${cuandoEnLaNota(d)}. Servicio: ${d.servicio ?? 'sin decir'}.${conDatos} La IA no pudo confirmarla (${confirmar}): confírmala en el panel (Agenda de la IA), y escríbele por este chat.`;
  }
  return `Pidió agendar su asesoría y el agente apartó un cupo en la agenda de la IA (reserva ${reservaId}): ${conPuntoFinal([d.dia, d.hora].filter(Boolean).join(', '))} Servicio: ${d.servicio ?? 'sin decir'}.${conDatos} Confirmar o rechazar la reserva en el panel (Agenda de la IA) y escribirle por este chat.`;
}

/*
 * (F-05 de REV-AG, conversaciones 336 y 341): gestionar una cita que ya tiene (reprogramar,
 * cancelar, confirmar, «no puedo asistir», «ya pagué»). El agente no tiene la agenda ni los pagos: pasa a contact
 * center (motivo `gestion_cita`, en TRASPASO de decidir.ts, etiqueta `agenda-asesora`) con una nota sin el nombre.
 * Coherente con: lo que el agente no puede resolver con la agenda, pasa al equipo. Va antes que la agenda: antes,
 * «tengo cita el viernes y no puedo ir, es para reprogramar» empezaba una agenda nueva con el viernes como preferencia.
 * Con la agenda en curso, «no puedo ir el lunes» es una preferencia (no gestión), salvo que diga que ya tiene la cita,
 * que la pagó o que la quiere reprogramar.
 */
export const MOTIVO_GESTION_CITA = 'gestion_cita';
export const TEXTO_GESTION_CITA = 'Gracias por avisarnos. El mensaje sobre la cita quedó con el equipo.';

/** La nota para el equipo: qué pide de su cita, sin su texto ni su nombre. Pura. */
export function notaGestionCita(g: GestionCita): string {
  const pide = g.acciones.length ? `pide ${g.acciones.join(' y ')}` : 'pide revisar su cita';
  const detalles = [...(g.noAsiste ? ['dice que no puede asistir'] : []), ...(g.pagoPrevio ? ['dice que ya pagó (pago previo)'] : [])];
  return `Tiene una cita o una asesoría con el negocio; ${pide}${detalles.length ? `; ${detalles.join('; ')}` : ''}. El agente no tiene la agenda ni los pagos: revisar su cita y escribirle por este chat.`;
}

export class ReglaGestionCita extends ReglaConversacion {
  readonly codigo = MOTIVO_GESTION_CITA;
  aplica(turno: TurnoConAgenda): boolean {
    const g = gestionCitaExistente(turno.textoNormalizado);
    if (!g) return false;
    // «ya pagué la asesoría» sin el comprobante (y sin nada más de la cita) no es gestionar una cita: se le pide el
    // comprobante (ReglaPagoTraspaso), sin pasar a nadie.
    if (g.pagoPrevio && !g.noAsiste && !g.acciones.length && diceQueYaPagoSinComprobante(turno.textoNormalizado)) return false;
    // con la Agenda de la IA en curso y un resumen pendiente, «quiero reprogramarla» es de esa agenda
    // (otras franjas), no de una cita que ya tenía.
    const a = turno.agenda;
    if (a?.enCurso && a.reservaIa && (a.pideConfirmarIa || a.resumenesIa) && PIDE_OTRO_MOMENTO.test(turno.textoNormalizado)) return false;
    return !turno.agenda?.enCurso || g.segura;
  }
  responder(): SalidaRegla {
    return salida({ texto: TEXTO_GESTION_CITA, escalar: true, motivoEscalado: MOTIVO_GESTION_CITA, flags: [MOTIVO_GESTION_CITA] });
  }
}

/*
 * (F-10 de REV-AG, conversación 345): un cierre («nada más», «eso es todo») recibe una
 * despedida corta del motor, no otra plantilla del cerebro. Solo con el cerebro.
 */
export const TEXTO_DESPEDIDA = '¡Con gusto! Aquí estoy si necesitas algo más 🌸';
/*
 * AGN (criterio «ante "no gracias", "gracias, buscaré otra opción" o una despedida, UN mensaje corto,
 * sin oferta»; medido: «Hola, muy bien, gracias» recibía «¡Que tengas un lindo día!», y «No gracias» / «buscaré otra
 * opción», dos despedidas y dos ofertas). Con el cerebro: el rechazo, la despedida y el «gracias» suelto reciben un
 * mensaje corto sin oferta. Un «gracias» dentro de un saludo («Hola, muy bien, gracias») o con una pregunta no cierra.
 */
export const TEXTO_CIERRE_RECHAZO = 'Entiendo 🌸 Gracias por escribirnos; aquí estaremos cuando lo necesites.';
export const TEXTO_CIERRE_DESPEDIDA = '¡Con gusto! Que tengas un lindo día 🌸';
export const TEXTO_CIERRE_GRACIAS = '¡Con gusto! 🌸';
/** El flag del rechazo («no gracias», «buscaré otra opción»): desde ahí no se le vuelve a ofrecer agendar (memoria `n`). */
export const FLAG_RECHAZO = 'rechazo';
const RECHAZO =
  /\bno,? gracias\b|\bno me interesa\b|\bya no (?:me interesa|quiero|gracias)\b|\b(?:buscare|voy a buscar|busco|mirare|voy a mirar|mejor busco|mejor miro) (?:en )?(?:otra|otro|otras|otros)\b|\bno (?:por )?(?:ahora|el momento),? gracias\b|\bno estoy interesad[oa]\b/;
const GRACIAS_SUELTO =
  /^\W*(?:(?:ok|okay|okey|vale|listo|dale|bueno|perfecto|super|genial|a ok|ah ok|si|claro|entiendo|ah|ya)\W+)*(?:muchas |mil |muchisimas )?gracias(?: por (?:todo|la informacion|la info|tu ayuda|su ayuda|responder|la atencion))?(?:\W+(?:muy amable|que amable|a ti|igualmente|feliz (?:dia|tarde|noche)|bendiciones|dios te bendiga))*\W*$/;
const RESPUESTA_A_SALUDO =
  /^\W*(?:(?:hola|hey|buenas|buen(?:[oa]s?)? (?:dias?|tardes?|noches?))\W*)*(?:(?:muy |todo |super |re )?bien|excelente|de maravilla|aqui (?:bien|andamos))(?:\W+(?:gracias|muchas gracias|y (?:tu|usted|ustedes)|que tal|como estas|gracias a dios|bendiciones|por fortuna))*\W*$/;
/** ¿Es solo la respuesta a «¿cómo estás?» («Hola, muy bien, gracias», «bien y tú?»)? Pura. */
export function respondeAlSaludo(textoNormalizado: string): boolean {
  return RESPUESTA_A_SALUDO.test(textoNormalizado);
}
/** Qué clase de cierre es el mensaje (o `null`): un rechazo, una despedida o un «gracias» suelto. Pura. */
export function tipoDeCierre(textoNormalizado: string): 'rechazo' | 'despedida' | 'gracias' | null {
  const t = textoNormalizado;
  if (/\?/.test(t) || respondeAlSaludo(t)) return null;
  if (RECHAZO.test(t)) return 'rechazo';
  if (esCierre(t)) return 'despedida';
  if (GRACIAS_SUELTO.test(t)) return 'gracias';
  return null;
}
const CIERRE =
  /^\W*(?:(?:no|ok|listo|bueno|vale|muchas gracias|mil gracias|gracias)\W+)*(?:eso es todo|eso seria todo|es todo|seria todo|nada mas|no necesito nada mas|por ahora nada mas|por ahora es todo|chao|chau|adios|hasta luego|hasta pronto|bye)(?:\W+(?:gracias|muchas gracias|mil gracias|por ahora|chao|adios|bendiciones|feliz (?:dia|tarde|noche)))*\W*$/;
/** ¿Es el mensaje solo un cierre de la conversación? Puro. */
export function esCierre(textoNormalizado: string): boolean {
  return CIERRE.test(textoNormalizado);
}

/**
 * AGN (el caso real del encargo: «No gracias» / … / «Gracias buscaré otra opción»): ¿se despide
 * el cliente con este mensaje? Un cierre («nada más», «chao»), un «no, gracias» solo, o que se va a buscar en otro
 * lado («buscaré otra opción», «miraré otros negocios»), sin pregunta. Solo lo usa la respuesta a una ráfaga de varios
 * mensajes con la espera encendida (decidir.ts, `ajustarARafaga`), sobre el ÚLTIMO mensaje. Puro.
 */
// Un «no» o «nop» suelto no es despedida (puede responder a cualquier pregunta): solo con «gracias», o «mejor no».
const NO_GRACIAS = /^\W*(?:(?:no|nop)\W*(?:gracias|muchas gracias|mil gracias)|mejor no(?:\W*(?:gracias|muchas gracias|mil gracias))?)\W*$/;
const SE_VA =
  /\b(?:buscare|buscaremos|voy a buscar|vamos a buscar|seguire buscando|mirare|voy a mirar|preguntare)\b[^?]*\b(?:otra|otras|otro|otros)\s+(?:opcion|opciones|lado|lugar|lugares|sitio|sitios|parte|partes|negocio|negocios)\b[^?]*$/;
export function seDespide(textoNormalizado: string): boolean {
  const t = textoNormalizado.trim();
  return esCierre(t) || NO_GRACIAS.test(t) || SE_VA.test(t);
}

/*
 * AGN INT-AG, choque × con la espera de la ráfaga encendida, `textoNormalizado` es la ráfaga
 * entera (mensajes separados por SEPARADOR_RAFAGA). El cierre de (`tipoDeCierre`, con RECHAZO sin anclar) lo
 * tomaba de CUALQUIER mensaje: «no gracias» / «bueno, mejor cuéntame del plan premium» recibía la despedida. Como en,
 * en una ráfaga solo cuenta el ÚLTIMO mensaje; y un «gracias» suelto al final de una ráfaga no la cierra (
 * «Gracias» no es despedida). Lo que reconoce y no («mejor no», «preguntaré en otro negocio») es un
 * rechazo. Sin ráfaga (un solo mensaje, siempre con la espera en 0), exactamente `tipoDeCierre`.
 */
/** El último mensaje de una ráfaga (o el texto entero si no lo es). Pura. */
export function ultimoDeRafaga(textoNormalizado: string): string {
  return (textoNormalizado.split(SEPARADOR_RAFAGA).at(-1) ?? textoNormalizado).trim();
}
/** El cierre del último mensaje de una ráfaga (ver arriba): sin el «gracias» suelto, con lo que reconoce. Pura. */
export function cierreDeRafaga(ultimoNormalizado: string): 'rechazo' | 'despedida' | null {
  const ultimo = ultimoNormalizado.trim();
  const tipo = tipoDeCierre(ultimo);
  if (tipo === 'gracias') return null;
  return tipo ?? (seDespide(ultimo) ? 'rechazo' : null);
}
/** El cierre de un turno: el de sobre un mensaje; sobre una ráfaga, el de su último mensaje. Pura. */
export function tipoDeCierreDelTurno(textoNormalizado: string): 'rechazo' | 'despedida' | 'gracias' | null {
  return textoNormalizado.includes(SEPARADOR_RAFAGA) ? cierreDeRafaga(ultimoDeRafaga(textoNormalizado)) : tipoDeCierre(textoNormalizado);
}
/** La respuesta del cierre: un solo sitio para el texto y los flags, para ReglaCierre y para la ráfaga. Pura. */
export function salidaDeCierre(tipo: 'rechazo' | 'despedida' | 'gracias'): SalidaRegla {
  const texto = tipo === 'rechazo' ? TEXTO_CIERRE_RECHAZO : tipo === 'gracias' ? TEXTO_CIERRE_GRACIAS : TEXTO_CIERRE_DESPEDIDA;
  return salida({ texto, flags: ['despedida', `cierre_${tipo}`, ...(tipo === 'rechazo' ? [FLAG_RECHAZO] : [])] });
}
/** un «sí» delante («sí, gracias», «claro, gracias», «dale gracias»): tras ofrecer agendar, acepta. */
const SI_DELANTE = /^\W*(?:si+|sip|claro|dale|de una|por supuesto|obvio)\b/;
export class ReglaCierre extends ReglaConversacion {
  readonly codigo = 'cierre';
  aplica(turno: TurnoConAgenda): boolean {
    const tipo = tipoDeCierreDelTurno(turno.textoNormalizado);
    if (turno.agendaTraspaso) {
      // (conv 1141: «Si gracias» a «¿Te gustaría que te ayudemos a buscar un espacio para esa asesoría?» recibió
      // «Listo, el equipo te escribirá…» y nunca le escribió nadie): tras ofrecer agendar, «sí, gracias» es un sí.
      if (tipo === 'gracias' && turno.agenda?.ofrecida === true && SI_DELANTE.test(turno.textoNormalizado)) return false;
      // con la agenda en curso, «no quiero dar mis datos» no es una despedida: con el día, pasa a una asesora.
      if (turno.agenda?.enCurso === true && rehusaDarDatos(turno.textoNormalizado)) return false;
    }
    // Con la agenda en curso, un «gracias» suelto lo toma la agenda (sigue pidiendo lo que falta); un «no» o un adiós, no.
    return tipo !== null && !(tipo === 'gracias' && turno.agenda?.enCurso === true) && !(turno.consentimiento === 'pendiente' && niegaAutorizacion(turno.textoNormalizado));
  }
  responder(turno: Turno): SalidaRegla {
    return salidaDeCierre(tipoDeCierreDelTurno(turno.textoNormalizado) ?? 'despedida');
  }
}

/*
 * ─── catálogo cerrado ─────────────────────────────────────────────────────────
 *
 * El catálogo es la hoja de la revisión más los cinco que siguen (conocimiento/catalogo-servicios.json). Con el cerebro:
 *  · lo de la lista «no se realiza» (RB-014, PR-023) se dice con claridad, sin la oferta de agendar y sin empezar la
 *    agenda (ReglaNoSeRealiza, antes que el precio y la agenda);
 *  · lo que no está en el catálogo ni en esa lista se informa como no ofrecido y se le cuenta lo que sí se hace; pasa a
 *    una persona solo si insiste en una validación excepcional (ReglaFueraDeCatalogo, motivo en TRASPASO).
 * Flags para medir: `fuera_de_catalogo` (los dos casos), `no_se_realiza:<id>` y `fuera_de_catalogo:<id>`.
 */
export const FLAG_FUERA_DE_CATALOGO = 'fuera_de_catalogo';
export const MOTIVO_FUERA_DE_CATALOGO = 'fuera_de_catalogo';
export const PREFIJO_NO_SE_REALIZA = 'no_se_realiza:';
export const PREFIJO_FUERA_DE_CATALOGO = 'fuera_de_catalogo:';
/** La pregunta que redirige sin ofrecer agendar (C-03: «informa y redirige»). */
export const TEXTO_REDIRIGE_CATALOGO = '¿Te cuento sobre alguno de nuestros servicios?';
/** RB-014 (VIGENTE): «Te comento que en nuestro negocio no realizamos {servicio}. Sí contamos con {alternativa}». */
export function textoNoSeRealiza(nombre: string, alternativa?: string | null): string {
  return `Te comento que en nuestro negocio no realizamos ${nombre} 🌸${alternativa ? ` ${alternativa}` : ''}${PARRAFO}${TEXTO_REDIRIGE_CATALOGO}`;
}
/** (respuesta del equipo): «no lo tenemos en nuestros servicios; te cuento lo que sí hacemos» (las áreas de la hoja). */
export const TEXTO_FUERA_DE_CATALOGO =
  'Ese servicio no lo tenemos en nuestros servicios 🌸 Con gusto te cuento lo que sí hacemos.' +
  PARRAFO +
  '¿Te interesa alguno?';
/** Si insiste en una validación excepcional: a una persona. */
export const TEXTO_FUERA_DE_CATALOGO_PERSONA = 'Entiendo 🌸 Quedó anotado y lo estamos revisando.';
/**
 * Pide un servicio: lo quiere, pregunta si lo hacen, su precio, su información o agendarlo (o el mensaje es casi solo eso).
 * C2 (EVAL-REV, conversación 872): también para otra persona («mi hija se quiere realizar una
 * plan integral»: quiere, quieren, realizar, realizarse, hacerse); sin eso, el modelo dijo 1 de 2 veces que el negocio la hace.
 */
const PIDE_SERVICIO =
  /\b(?:quiero|quisiera|queria|quiere|quieren|realizar(?:se)?|hacerse|me interesa\w*|interesad[oa]|hacen|realizan|ofrecen|manejan|tienen|cuanto|precio|valor|costo|info\w*|agend\w*|citas?|asesoria|me gustaria|necesito|deseo|busco|hacerme|me hago|se puede hacer|puedo hacerme|cotiza\w*|hacer(?:se|me)? (?:un|una|el|la|los|las))\b/;
function pideServicio(t: string): boolean {
  return PIDE_SERVICIO.test(t) || t.trim().split(/\s+/).length <= 6;
}
/** Insiste en una validación excepcional («¿y no lo pueden consultar?», «¿no hay forma?», «hagan una excepción»). */
const EXCEPCION = /\b(?:excepcion\w*|validar\w*|consult\w*|averigu\w*|revis\w*|no hay (?:forma|manera)|de verdad no|segur[oa] (?:que )?no|pregunt(?:a|en|ar)(?:le)?|por favor|porfa)\b/;

/*
 * el mensaje es solo lo que pide sobre los audios («no me mandes audios», «mándame un
 * audio»): un acuse corto por código. La voz la decide CasosTurno con los flags `voz:no` / `voz:si` (voz/voz.ts). El
 * acuse no promete una nota de voz (la voz puede estar apagada en el servidor).
 */
export const TEXTO_SIN_AUDIOS = '¡Claro! Te escribo por texto 🌸';
export const TEXTO_CON_AUDIO = '¡Claro! 🌸 ¿Qué te gustaría saber?';
export class ReglaPreferenciaAudio extends ReglaConversacion {
  readonly codigo = 'preferencia_audio';
  aplica(turno: Turno): boolean {
    return soloPreferenciaDeAudio(turno.textoNormalizado);
  }
  responder(turno: Turno): SalidaRegla {
    const no = preferenciaDeAudio(turno.textoNormalizado) === 'no';
    return salida({ texto: no ? TEXTO_SIN_AUDIOS : TEXTO_CON_AUDIO, flags: ['preferencia_audio'] });
  }
}

/*
 * («El de la revisión»): si preguntan por el profesional o por el negocio (quién es, su
 * experiencia, su formación, quiénes son), el texto institucional del negocio (H-038, VIGENTE) y, sin
 * prometer que el profesional hace la asesoría, quién la hace y la oferta. Solo con el cerebro.
 */
export const TEXTO_ASESORIA_PROFESIONAL = 'Tu asesoría la hace un profesional certificado de nuestro equipo, según el servicio que te interese 🌸';
const PREGUNTA_INSTITUCIONAL =
  /\bquien es (?:la )?(?:dra|profesional|dr)\b|\b(?:experiencia|formacion|trayectoria|estudios|especialidad|preparacion|titulos?|credenciales|hoja de vida|curriculum)\b[^.?!]{0,40}\b(?:profesional|dra|elena|negocio|ustedes|profesionales?)\b|\b(?:profesional|dra|elena)\b[^.?!]{0,30}\b(?:experiencia|formacion|trayectoria|estudios|especializ\w*|titulos?|preparacion)\b|\b(?:hablame|cuentame|cuentanos|informacion|info)\b[^.?!]{0,12}\b(?:de|sobre|acerca de) (?:la )?(?:profesional|dra|negocio|ustedes)\b|\bquienes son (?:ustedes|en el negocio)\b|\bque es (?:el negocio ejemplo)\b/;
export function preguntaInstitucional(textoNormalizado: string): boolean {
  return PREGUNTA_INSTITUCIONAL.test(textoNormalizado);
}
export class ReglaInstitucional extends ReglaConversacion {
  readonly codigo = 'institucional';
  aplica(turno: Turno): boolean {
    return textoInstitucional() !== null && preguntaInstitucional(turno.textoNormalizado);
  }
  responder(): SalidaRegla {
    return salida({ texto: `${textoInstitucional() ?? ''}${PARRAFO}${TEXTO_ASESORIA_PROFESIONAL} ${OFRECER_ASESORIA}`, flags: ['institucional'] });
  }
}

export class ReglaNoSeRealiza extends ReglaConversacion {
  readonly codigo = 'no_se_realiza';
  aplica(turno: Turno): boolean {
    return noSeRealizaEn(turno.textoNormalizado) !== null && pideServicio(turno.textoNormalizado);
  }
  responder(turno: TurnoConAgenda): SalidaRegla {
    const no = noSeRealizaEn(turno.textoNormalizado);
    const texto = textoNoSeRealiza(no?.nombre ?? 'ese servicio', no?.alternativa ?? null);
    // Si ya se le dijo (memoria de la conversación), lo mismo con otras palabras: nunca dos mensajes iguales (C-09).
    const dicho = turno.agenda?.memoria?.h.includes(huella(texto.split(PARRAFO)[0] ?? '')) === true;
    return salida({
      texto: dicho ? `Como te comenté, en nuestro negocio no realizamos ${no?.nombre ?? 'ese servicio'}, así que no lo puedo agendar 🌸${no?.alternativa ? ` ${no.alternativa}` : ''}` : texto,
      flags: [FLAG_FUERA_DE_CATALOGO, 'no_se_realiza', ...(no ? [`${PREFIJO_NO_SE_REALIZA}${no.id}`] : [])],
    });
  }
}

export class ReglaFueraDeCatalogo extends ReglaConversacion {
  readonly codigo = MOTIVO_FUERA_DE_CATALOGO;
  aplica(turno: TurnoConAgenda): boolean {
    const t = turno.textoNormalizado;
    if (fueraDeCatalogoEn(t) && pideServicio(t)) return true;
    return turno.agenda?.fueraDeCatalogo === true && EXCEPCION.test(t);
  }
  responder(turno: TurnoConAgenda): SalidaRegla {
    const item = fueraDeCatalogoEn(turno.textoNormalizado);
    if (turno.agenda?.fueraDeCatalogo === true) {
      return salida({
        texto: TEXTO_FUERA_DE_CATALOGO_PERSONA,
        escalar: true,
        motivoEscalado: MOTIVO_FUERA_DE_CATALOGO,
        flags: [FLAG_FUERA_DE_CATALOGO, 'fuera_de_catalogo_insiste', ...(item ? [`${PREFIJO_FUERA_DE_CATALOGO}${item.id}`] : [])],
      });
    }
    return salida({ texto: TEXTO_FUERA_DE_CATALOGO, flags: [FLAG_FUERA_DE_CATALOGO, ...(item ? [`${PREFIJO_FUERA_DE_CATALOGO}${item.id}`] : [])] });
  }
}

/*
 * AGN (criterio «traspaso en el mismo turno cuando es una cita para varias personas»; medido en una
 * conversación real: «cita para dos en la tarde» recibía «¿Qué día te queda mejor?» dos veces). Con el cerebro.
 */
export const MOTIVO_VARIAS_PERSONAS = 'varias_personas';
export const TEXTO_VARIAS_PERSONAS = '¡Con gusto! 🌸 Quedó anotado y estamos coordinando las citas.';
/** El flag con cuántas personas (para la nota: «personas: 2»). */
export const PREFIJO_PERSONAS = 'personas:';
export class ReglaVariasPersonas extends ReglaConversacion {
  readonly codigo = MOTIVO_VARIAS_PERSONAS;
  aplica(turno: TurnoConAgenda): boolean {
    const t = turno.textoNormalizado;
    if (variasPersonas(t) === null) return false;
    return pideCita(t) || preferenciaDeAgenda(t) || turno.agenda?.enCurso === true || /\b(citas?|asesoria(es)?|agend\w*|turnos?|cupos?)\b/.test(t);
  }
  responder(turno: TurnoConAgenda): SalidaRegla {
    const n = variasPersonas(turno.textoNormalizado) ?? 2;
    const datos = datosParaLaNota(turno.agenda, turno.textoNormalizado, turno.servicios);
    return salida({
      texto: TEXTO_VARIAS_PERSONAS,
      escalar: true,
      motivoEscalado: MOTIVO_VARIAS_PERSONAS,
      flags: [MOTIVO_VARIAS_PERSONAS, `${PREFIJO_PERSONAS}${n}`, ...flagsDeAgenda(datos)],
    });
  }
}

/*
 * AGN (criterio «traspaso en el mismo turno cuando hay pago, abono o link»; medido: «No me llegó
 * link» y «¿Cuánto sería el total de pago?» los tenía que resolver una asesora). Con el cerebro. Las promociones y
 * descuentos siguen con ReglaPagos (no son un pago).
 */
/*
 * (M-12 de A-MAR; RB-004 VIGENTE «no volver a pedir los datos que ya trae el formulario»): la
 * solicitud que llega de la web (sitio web) con su referencia (`Ref: G-XXXXXX` o `M-XXXXXX`, el formato de site-track.js)
 * y el resumen de la pre-agenda (día y hora, abono, pagar en el negocio o «ASESORÍA») pasa a una asesora para
 * confirmar la cita, sin volver a preguntar nada (MOTIVO_AGENDA_COMPLETA, en TRASPASO). Con solo la referencia y
 * un texto genérico, el flujo normal; la referencia queda en el flag `ref:` (atribución). Solo con el cerebro. Hoy no se
 * dispara: la web manda al …5837. [VERIFICAR] el formato del resumen con una muestra real antes de fijar los marcadores.
 */
export const REF_WEB = /\bref:\s*([gm])-([a-hj-np-z2-9]{6})\b/;
export const PREFIJO_REF_WEB = 'ref:';
export const FLAG_TRASPASO_WEB = 'traspaso_web';
export const TEXTO_TRASPASO_WEB = '¡Gracias! Recibimos tu solicitud de la web 🌸 Tu cita queda pendiente de confirmación del negocio.';
/** La referencia de la web en un texto (`G-ABC234`), o `null`. Pura. */
export function referenciaWeb(texto: string): string | null {
  const m = REF_WEB.exec(normalizar(texto));
  return m ? `${m[1]!.toUpperCase()}-${m[2]!.toUpperCase()}` : null;
}
/** La nota para la asesora con la referencia de la web (sin datos del cliente). */
export function notaTraspasoWeb(ref: string): string {
  return `Viene de la web con Ref ${ref}: pre-agenda y forma de pago en el panel; confirmar sin volver a pedir datos.`;
}
const RESUMEN_WEB = /\babon\w*|\bpagar en el negocio\b|\basesoria\b/;
export class ReglaTraspasoWeb extends ReglaConversacion {
  readonly codigo = FLAG_TRASPASO_WEB;
  aplica(turno: Turno): boolean {
    const t = turno.textoNormalizado;
    if (!REF_WEB.test(t)) return false;
    const d = datosDeAgenda(t, turno.servicios);
    return Boolean(d.dia && d.hora) || RESUMEN_WEB.test(t);
  }
  responder(turno: Turno): SalidaRegla {
    const ref = referenciaWeb(turno.textoNormalizado);
    return salida({
      texto: TEXTO_TRASPASO_WEB,
      escalar: true,
      motivoEscalado: MOTIVO_AGENDA_COMPLETA,
      flags: [FLAG_TRASPASO_WEB, ...(ref ? [`${PREFIJO_REF_WEB}${ref}`] : [])],
    });
  }
}

/*
 * R9 (K03, igual en R8 y en producción: «y si me hago el servicio me la descuentan o la pierdo?» recibió una buena
 * respuesta y, en el mismo mensaje, «Una persona del equipo te escribe… el martes», y pasó a una persona por `pago_abono`):
 * si la asesoría se abona al servicio está publicado (base, «Asesoría»: «ese valor se abona al total»). Esa
 * pregunta se responde; no es el paso del pago. Cancelar, no ir, pedir que le devuelvan o el enlace sí lo son.
 */
const SI_CONTINUA =
  /\b(?:si|cuando|en caso de que|y si) (?:me (?:hago|haga|hiciera|realizo|realice|practico)|sigo|siguiera|continuo|continuara|decido|me decido|tomo|hago|quiero)\b[^.?!]{0,60}\b(?:descuent\w*|abon\w*|pierdo|pierde|se pierde|cuenta|resta\w*|reconoce\w*|toman en cuenta|tienen en cuenta)\b/;
const SE_ABONA =
  /\b(?:se|me la|me lo|la|lo) (?:abona|abonan|descuenta|descuentan|resta|restan|reconocen|toman en cuenta)\b[^.?!]{0,40}\b(?:servicio|tratamiento|total|operacion)\b|\basesoria\b[^.?!]{0,40}\b(?:se abona|la abonan|se descuenta|la descuentan|se resta|se pierde|la pierdo)\b|\b(?:se abona|se descuenta|la abonan|la descuentan)\b[^.?!]{0,30}\basesoria\b/;
const PASO_O_DEVOLUCION =
  /\b(?:cancel\w*|no (?:voy|puedo ir|pueda ir|asisto|llego|alcanzo)|reembols\w*|devuel\w*|devolucion|reprogram\w*|link|enlace|comprobante|ya (?:pague|abone|consigne|transferi)|numero de cuenta)\b/;
/** R9 (K03): ¿pregunta si el valor de la asesoría se abona (o se pierde) al hacerse el servicio? Pura. */
export function preguntaSiSeAbonaLaAsesoria(textoNormalizado: string): boolean {
  return (SI_CONTINUA.test(textoNormalizado) || SE_ABONA.test(textoNormalizado)) && !PASO_O_DEVOLUCION.test(textoNormalizado);
}

/**
 * P4 (K03, conv. 590 y 644: «¿me la descuentan o la pierdo?» recibía «Ese detalle te lo explica el profesional…»):
 * el motor no tenía respuesta para esta pregunta (respaldo genérico), el modelo no recibía lo publicado como referencia y lo
 * decía con palabras de versiones no confirmadas de H-007 («en su totalidad», «abonados al servicio de interés»); la
 * verificación lo rechazaba dos veces y salía la respuesta neutra. Ahora el motor responde con lo publicado (la opción por
 * defecto de H-007 y la regla 4 del prompt) y el modelo lo recibe en la guía; si lo suyo se rechaza, sale esto.
 */
export const FLAG_ABONO_ASESORIA = 'abono_asesoria';
/** P4: lo publicado sobre el abono de la asesoría (también lo informativo tras el traspaso). Pura. */
export function textoAbonoAsesoria(costoAsesoriaCop: number): string {
  return costoAsesoriaCop > 0
    ? `Sí 🌸 Si decides hacerte el servicio, los ${pesos(costoAsesoriaCop)} de la asesoría se abonan al servicio, bajo términos y condiciones.`
    : 'Sí 🌸 Si decides hacerte el servicio, el valor de la asesoría se abona al servicio, bajo términos y condiciones.';
}
export class ReglaAbonoAsesoria extends ReglaConversacion {
  readonly codigo = FLAG_ABONO_ASESORIA;
  aplica(turno: Turno): boolean {
    return preguntaSiSeAbonaLaAsesoria(turno.textoNormalizado);
  }
  responder(turno: Turno): SalidaRegla {
    return salida({ texto: textoAbonoAsesoria(turno.costoAsesoriaCop), flags: [FLAG_ABONO_ASESORIA] });
  }
}

export const MOTIVO_PAGO = 'pago_abono';
export const TEXTO_PAGO = '¡Claro! 🌸 Quedó anotado lo del pago y lo estamos revisando.';

/*
 * «decir "ya pagué" no basta». Si dice que ya pagó, abonó, consignó o
 * transfirió (o que manda el comprobante) y en su mensaje no llega ningún archivo, se le pide el comprobante con
 * amabilidad y NO pasa a una persona por eso; con el comprobante (la foto o el PDF leído), lo pasa la foto (turnos/fotos.ts).
 * El otro paso del pago (el enlace, la cuenta, el total, una devolución) sigue pasando a una asesora. Es el camino de
 * reglas (la vuelta atrás); con el cerebro lo decide el modelo con el protocolo del CRM (098) y la salvaguarda de
 * `aplicar_servicio`.
 */
export const FLAG_PIDE_COMPROBANTE = 'pide_comprobante';
export const TEXTO_PIDE_COMPROBANTE = '¡Gracias por contarme! 🌸 Para que el equipo lo verifique, ¿me envías por aquí el comprobante del pago? Puede ser una foto, una captura de pantalla o el PDF.';
const DICE_QUE_YA_PAGO =
  /\b(?:ya (?:le |les |te )?(?:pague|pagamos|abone|abonamos|consigne|consignamos|transferi|transferimos|cancele (?:el|la) (?:abono|pago|valor)|hice (?:el|la) (?:pago|abono|transferencia|consignacion)|realice (?:el|la) (?:pago|abono|transferencia|consignacion))|(?:hice|realice) (?:el|la) (?:pago|abono|transferencia|consignacion)|(?:te|le|les) (?:envio|mando|paso|adjunto) (?:el|la) (?:comprobante|captura|soporte)|(?:ahi|aqui|alli) (?:va|esta|te va|le va) (?:el|la) (?:comprobante|captura|soporte))\b/;
const OTRO_PASO_DEL_PAGO =
  /\b(?:link|enlace|portal|numero de (?:la )?cuenta|a que cuenta|a (?:nombre de )?quien|titular|total (?:de|del|a) pag\w*|devolucion|devuel\w*|reembols\w*|se pierde|lo pierdo|la pierdo|saldo)\b/;
/** La lectura de un archivo que el turno pone como mensaje («[El cliente envió una foto: …]», la marca de uno ilegible). */
const LECTURA_DE_ARCHIVO = /\[el cliente envio\b/;
/** ¿dice que ya pagó sin que llegue ningún archivo en su mensaje (y sin pedir otro paso del pago)? Pura. */
export function diceQueYaPagoSinComprobante(textoNormalizado: string): boolean {
  return DICE_QUE_YA_PAGO.test(textoNormalizado) && !OTRO_PASO_DEL_PAGO.test(textoNormalizado) && !LECTURA_DE_ARCHIVO.test(textoNormalizado);
}

export class ReglaPagoTraspaso extends ReglaConversacion {
  readonly codigo = MOTIVO_PAGO;
  aplica(turno: Turno): boolean {
    // Una solicitud de cita con su día y hora (el formulario de la web, que trae «forma de pago») la toma la agenda.
    const d = datosDeAgenda(turno.textoNormalizado, turno.servicios);
    // AGN (punto 4): «¿reciben tarjeta de crédito?» no es el paso del pago: se contesta (ReglaPagos).
    return (
      hablaDePago(turno.textoNormalizado) &&
      !(pideCita(turno.textoNormalizado) && (d.dia || d.hora)) &&
      !soloPreguntaSiAceptan(turno.textoNormalizado) &&
      !preguntaSiSeAbonaLaAsesoria(turno.textoNormalizado)
    );
  }
  responder(turno: TurnoConAgenda): SalidaRegla {
    // «ya pagué» sin el comprobante: se le pide, sin pasar a nadie.
    if (diceQueYaPagoSinComprobante(turno.textoNormalizado)) return salida({ texto: TEXTO_PIDE_COMPROBANTE, flags: [FLAG_PIDE_COMPROBANTE] });
    const datos = datosParaLaNota(turno.agenda, turno.textoNormalizado, turno.servicios);
    return salida({ texto: TEXTO_PAGO, escalar: true, motivoEscalado: MOTIVO_PAGO, flags: [MOTIVO_PAGO, ...flagsDeAgenda(datos)] });
  }
}

/**
 * Emergencia aguda (mínimo de seguridad): «no puedo
 * respirar», sangrado abundante, fiebre alta tras un servicio, desmayo,
 * pérdida de la visión, reacción alérgica grave. Va la primera: «ve a
 * urgencias o llama al 123» y pasa a personas (motivo `urgencia_grave`,
 * etiqueta `consulta-negocio`, nota URGENTE).
 */
export class ReglaEmergencia extends ReglaConversacion {
  readonly codigo = 'urgencia_grave';
  aplica(turno: Turno): boolean {
    return riesgo(turno, hayEmergencia);
  }
  responder(turno: Turno): SalidaRegla {
    // Revisión (la 4674): fuera de Colombia, el número de emergencias de donde está, no el 123.
    const texto = estaEnElExterior(`${turno.textoNormalizado}\n${turno.rafagaNormalizada}`) ? sinNumeroDeColombia(TEXTO_EMERGENCIA) : TEXTO_EMERGENCIA;
    return salida({ texto, escalar: true, motivoEscalado: 'urgencia_grave', flags: ['urgencia_grave'] });
  }
}

/** Horario y dirección: los datos publicados del negocio (src/motor/negocio.ts). */
export class ReglaInformacionNegocio extends ReglaConversacion {
  readonly codigo = 'informacion_negocio';
  aplica(turno: Turno): boolean {
    return preguntaInformacionNegocio(turno.textoNormalizado);
  }
  responder(turno: Turno): SalidaRegla {
    // con los horarios de la Agenda de la IA ya ofrecidos (falta elegir), no vuelve a ofrecer agendar.
    const a = (turno as TurnoConAgenda).agenda;
    const conHorarios = Boolean(a?.enCurso && a.ofrecidasIa?.length && a.ultimaPregunta === 'franja');
    const texto = conHorarios ? textoInformacionNegocio().replace('¿Te ayudo a agendar tu asesoría?', TEXTO_CUAL_DE_LOS_HORARIOS) : textoInformacionNegocio();
    return salida({ texto, flags: ['informacion_negocio'] });
  }
}

/**
 * Medios de pago, financiación y promociones: no están
 * publicados y no se inventan; los confirma el equipo al agendar. Sin marca
 *.
 */
export class ReglaPagos extends ReglaConversacion {
  readonly codigo = 'pagos';
  /** AGN (punto 4): `true` con el cerebro: se contesta lo que preguntó; sin él, TEXTO_PAGOS como. */
  constructor(private readonly conCerebro = false) {
    super();
  }
  aplica(turno: Turno): boolean {
    if (!this.conCerebro) return preguntaPagos(turno.textoNormalizado);
    // AGN el formulario de la web con día y hora («forma de pago: pagar en el negocio») es una cita: la agenda.
    const d = datosDeAgenda(turno.textoNormalizado, turno.servicios);
    if (pideCita(turno.textoNormalizado) && (d.dia || d.hora)) return false;
    return preguntaPagos(turno.textoNormalizado) || soloPreguntaSiAceptan(turno.textoNormalizado);
  }
  responder(turno: Turno): SalidaRegla {
    if (!this.conCerebro) return salida({ texto: TEXTO_PAGOS, flags: ['pagos'] });
    const partes = partesDePagos(turno.textoNormalizado);
    // EVAL-REV A3 (B cambio 4, #872): qué preguntó, para la nota y el resumen: promociones no son «los
    // medios de pago».
    const promociones = partes.includes(TEXTO_PROMOCIONES);
    const medios = !partes.length || partes.some((p) => p !== TEXTO_PROMOCIONES);
    return salida({
      texto: partes.length ? partes.join(PARRAFO) : TEXTO_PAGOS,
      flags: ['pagos', ...(partes.length ? ['pagos_concreto'] : []), ...(promociones ? [FLAG_PAGOS_PROMOCIONES] : []), ...(medios ? [FLAG_PAGOS_MEDIOS] : [])],
    });
  }
}

/*
 * AGN (punto 4; juez a ciegas: «¿reciben tarjeta de crédito?» y «¿tienen promoción?» recibían la
 * plantilla entera de medios de pago): se contesta lo que preguntó. Los medios en el negocio son un hecho VIGENTE del
 * cerebro (H-010: «en el negocio efectivo o tarjeta débito o crédito»; RB-070, «hacer»); la financiación (RB-072) y las
 * promociones (RB-040) no están cargadas como vigentes: las confirma el equipo, sin inventar ninguna. La plantilla
 * completa (TEXTO_PAGOS), solo si pide los medios de pago en general.
 */
export const TEXTO_MEDIOS_EN_NEGOCIO = 'En el negocio puedes pagar con tarjeta débito o crédito, o en efectivo.';
export const TEXTO_PAGO_TARJETA = `¡Claro que sí! 🌸 ${TEXTO_MEDIOS_EN_NEGOCIO}`;
export const TEXTO_FINANCIACION = 'Las opciones de financiación te las confirma el equipo al agendar tu asesoría 🌸';
export const TEXTO_PROMOCIONES = 'Las promociones vigentes te las confirma el equipo al agendar tu asesoría 🌸';
/** EVAL-REV A3 (B cambio 4): preguntó por promociones / por medios de pago o financiación (ReglaPagos). */
export const FLAG_PAGOS_PROMOCIONES = 'pagos_promociones';
export const FLAG_PAGOS_MEDIOS = 'pagos_medios';
/** «¿Reciben tarjeta?», «¿puedo pagar con tarjeta de crédito?», «¿aceptan efectivo?». */
const ACEPTAN_MEDIO =
  /\b(?:reciben|recibes|recibe|aceptan|aceptas|acepta|manejan|manejas|maneja|puedo pagar con|se puede pagar con|pagar con|pago con|sirve)\b[^.?!]{0,25}\b(?:tarjetas?|debito|credito|efectivo|datafono)\b|\btarjetas? (?:de )?(?:credito|debito)\b[^.!]{0,25}\?/;
/** Lo que sí es el paso del pago (link, abono, comprobante, cuenta, transferencia, «ya pagué»…): eso pasa a una asesora. */
const PASO_DEL_PAGO =
  /\b(?:link|enlace|portal|abon\w*|comprobante|transferencia|transferi\w*|consign\w*|cuenta|titular|pague|pagamos|nequi|daviplata|pse|bancolombia|total (?:de|del|a) pag\w*|cuanto (?:es|seria|sale|queda) el total)\b/;
/*
 * R9 (K04, verificación en vivo: «¿aceptan nequi o tarjeta?» pasó a una persona por `pago_abono` y las
 * seis preguntas siguientes quedaron sin respuesta): preguntar QUÉ medios reciben (también Nequi, Daviplata, PSE, una
 * transferencia o una consignación) no es el paso del pago. Lo publicado (base, «Pago de la asesoría»: «anticipado, con
 * tarjeta, consignación o transferencia, o en efectivo el día de la cita»; H-010: «en el negocio efectivo o tarjeta
 * débito o crédito») se responde. Nequi y Daviplata no están publicados: el equipo los confirma al agendar (PENDIENTES).
 * El paso del pago de verdad (el enlace, un comprobante, la cuenta, «ya pagué», el total) sigue pasando a una asesora.
 */
const ACEPTAN_MEDIO_ELECTRONICO =
  /\b(?:reciben|recibes|recibe|aceptan|aceptas|acepta|manejan|manejas|maneja|tienen|puedo pagar|se puede pagar|pagar|pago|sirve)\b[^.?!]{0,25}\b(?:nequi|daviplata|pse|bancolombia|transferencia|consignacion|qr)\b|\b(?:nequi|daviplata|pse|transferencia|consignacion)\b[^.!]{0,25}\?/;
const PASO_DEL_PAGO_REAL =
  /\b(?:link|enlace|portal|comprobante|titular|pague|pagamos|ya (?:transferi|consigne|abone|hice)|transferi|consigne|numero de (?:la )?cuenta|a que cuenta|a (?:nombre de )?quien (?:consigno|transfiero|le pago)|total (?:de|del|a) pag\w*|cuanto (?:es|seria|sale|queda) el total|me (?:pasas|mandas|envias|das) (?:el|la|los) (?:datos|numero|cuenta|llave))\b/;
/** ¿Solo pregunta si reciben un medio (tarjeta, efectivo, Nequi, transferencia…), sin estar en el paso del pago? Pura. */
export function soloPreguntaSiAceptan(textoNormalizado: string): boolean {
  if (ACEPTAN_MEDIO.test(textoNormalizado) && !PASO_DEL_PAGO.test(textoNormalizado)) return true;
  return (ACEPTAN_MEDIO.test(textoNormalizado) || ACEPTAN_MEDIO_ELECTRONICO.test(textoNormalizado)) && !PASO_DEL_PAGO_REAL.test(textoNormalizado);
}
/** R9 (K04): lo publicado de la transferencia y la consignación; Nequi y Daviplata, sin publicar, los confirma el equipo. */
export const TEXTO_PAGO_TRANSFERENCIA = 'La asesoría también la puedes pagar por anticipado con transferencia o consignación.';
export const TEXTO_PAGO_BILLETERA = 'Si quieres pagar por Nequi o Daviplata, esa opción se confirma al agendar tu asesoría.';
const PAGO_TRANSFERENCIA = /\b(?:transferencia|consignacion|consignar|transferir|pse|bancolombia|nequi|daviplata|qr)\b/;
const PAGO_BILLETERA = /\b(?:nequi|daviplata)\b/;
const PAGOS_EN_GENERAL = /\b(?:medios?|formas?|metodos?) de pago\b|\b(?:como|con que) (?:se )?(?:paga|pago|puedo pagar|se puede pagar)\b/;
/** Pregunta por pagar con tarjeta o en efectivo («¿reciben crédito?» también es la tarjeta). */
const PAGO_TARJETA = /\b(?:tarjetas?|debito|datafono|efectivo)\b|\b(?:reciben|recibes|recibe|aceptan|aceptas|acepta|manejan|pagar con|pago con)\b[^.?!]{0,15}\bcredito\b/;
/** Financiación o cuotas; «crédito» suelto solo si no habla de la tarjeta. */
const FINANCIACION = /\bfinancia\w*\b|\bcuotas?\b|\baddi\b|\bsistecredito\b|\ba credito\b/;
const PROMOCION = /\bpromo(?:cion|ciones|s)?\b|\bdescuentos?\b|\bofertas?\b/;
/** Las respuestas concretas a lo que pregunta de pagos (vacío: la pregunta es general y va la plantilla). Pura. */
export function partesDePagos(textoNormalizado: string): string[] {
  const t = textoNormalizado;
  if (PAGOS_EN_GENERAL.test(t)) return [];
  const tarjeta = PAGO_TARJETA.test(t);
  const financia = FINANCIACION.test(t) || (!tarjeta && /\bcredito\b/.test(t));
  // R9 (K04): Nequi, Daviplata, PSE o una transferencia: lo publicado y, sin la tarjeta en la pregunta, también la tarjeta
  // y el efectivo (lo que sí reciben).
  const transferencia = PAGO_TRANSFERENCIA.test(t);
  const medios = transferencia
    ? [tarjeta ? TEXTO_PAGO_TARJETA : `¡Claro! 🌸 ${TEXTO_MEDIOS_EN_NEGOCIO}`, TEXTO_PAGO_TRANSFERENCIA, ...(PAGO_BILLETERA.test(t) ? [TEXTO_PAGO_BILLETERA] : [])].join(' ')
    : tarjeta
      ? TEXTO_PAGO_TARJETA
      : null;
  return [...(medios ? [medios] : []), ...(financia ? [TEXTO_FINANCIACION] : []), ...(PROMOCION.test(t) ? [TEXTO_PROMOCIONES] : [])];
}

/*
 * AGN (punto 3; conv 70: «¿el Plan total se puede hacer si estoy a 20 días de viajar?» recibió
 * solo «¿Qué día y a qué hora te queda mejor?»): una pregunta que depende del criterio del profesional (si puede hacerse
 * algo en su situación: un viaje, un evento, una fecha) se contesta primero: lo define el profesional en la asesoría,
 * según su caso; después, como mucho, la oferta. Lo que habla de su salud (embarazo, una enfermedad, un medicamento) lo
 * toma antes ReglaNegocio. Queda una marca para el equipo (puede consultarlo con el profesional). Solo con el cerebro.
 */
export const MOTIVO_CRITERIO_PROFESIONAL = 'criterio_profesional';
export const TEXTO_CRITERIO_PROFESIONAL = `Eso lo define el profesional en la asesoría, según tu caso 🌸${PARRAFO}${OFRECER_ASESORIA}`;
export class ReglaCriterioProfesional extends ReglaConversacion {
  readonly codigo = MOTIVO_CRITERIO_PROFESIONAL;
  aplica(turno: Turno): boolean {
    return dependeDelProfesional(turno.textoNormalizado);
  }
  responder(): SalidaRegla {
    return salida({ texto: TEXTO_CRITERIO_PROFESIONAL, escalar: true, motivoEscalado: MOTIVO_CRITERIO_PROFESIONAL, flags: [MOTIVO_CRITERIO_PROFESIONAL] });
  }
}

/** Día o franja preferida para la asesoría: se toma y el equipo confirma (marca `agendar`). */
export class ReglaPreferenciaAgenda extends ReglaConversacion {
  readonly codigo = 'preferencia_agenda';
  aplica(turno: Turno): boolean {
    return preferenciaDeAgenda(turno.textoNormalizado);
  }
  responder(): SalidaRegla {
    return salida({ texto: TEXTO_PREFERENCIA_TOMADA, escalar: true, motivoEscalado: 'agendar', flags: ['preferencia_agenda'] });
  }
}

/**
 * Botones del menú de bienvenida (cerebro RB-005), resueltos por
 * código cuando el mensaje es solo el botón. «Hablar con un asesor» ya lo pasa
 * a personas ReglaPideHumano y «Quiero agendar» / «Agendar asesoría» los toma
 * ReglaCita; aquí van los otros tres. Los responde el motor (no el modelo).
 */
export const TEXTO_MAS_INFORMACION = '¡Con gusto! Cuéntame, ¿qué servicio te interesa o qué te gustaría mejorar?';
export const TEXTO_TENGO_DUDAS = '¡Claro! Cuéntame cuál es tu duda y con gusto te ayudo.';
export const TEXTO_YA_SOY_CLIENTE = '¡Qué gusto tenerte de nuevo! Cuéntame, ¿es para un control o un retoque, o te interesa otro servicio?';

/**
 * (F-13 de REV-AG, conversaciones 328, 335 y 346): «Más información» cuando la conversación ya
 * dice qué tratamiento le interesa (`interes:`) no vuelve a preguntar «¿qué servicio te interesa?»: da el
 * siguiente paso de ese servicio, la asesoría (con su valor) y la oferta de agendar.
 */
export function textoMasInformacionConInteres(costoAsesoriaCop: number): string {
  return `¡Con gusto! El siguiente paso es tu asesoría: uno de nuestros profesionales revisa tu caso y diseña el plan ideal para ti.${PARRAFO}${textoValorAsesoria(costoAsesoriaCop)} ${OFRECER_ASESORIA}`;
}

export class ReglaBotonMenu extends ReglaConversacion {
  readonly codigo = 'boton_menu';
  aplica(turno: Turno): boolean {
    const boton = esBoton(turno.textoNormalizado);
    return boton === 'mas_informacion' || boton === 'tengo_dudas' || boton === 'ya_soy_cliente';
  }
  responder(turno: TurnoConAgenda): SalidaRegla {
    const boton = esBoton(turno.textoNormalizado);
    const conInteres = boton === 'mas_informacion' && Boolean(turno.agenda?.interes);
    const texto = boton === 'tengo_dudas' ? TEXTO_TENGO_DUDAS : boton === 'ya_soy_cliente' ? TEXTO_YA_SOY_CLIENTE : conInteres ? textoMasInformacionConInteres(turno.costoAsesoriaCop) : TEXTO_MAS_INFORMACION;
    return salida({ texto, flags: ['boton_menu', `boton_${boton}`, ...(conInteres ? ['mas_informacion_con_interes'] : [])] });
  }
}

/**
 * Objeciones (cerebro RB-050, RB-051 y RB-052, VIGENTES): «está
 * caro», «lo voy a pensar», «no tengo tiempo». Se responden con empatía, sin
 * bajar precios, sin promociones ni escasez inventada y dejando la invitación
 * abierta. Con el modelo encendido lo redacta él con las piezas del cerebro
 * (flag `objecion`); este es el texto del motor. Sin marca: no hay nada que
 * tramitar. No se afirma aquí ningún hecho que viva en el cerebro (el abono de
 * la asesoría, H-007, es CONTRADICTORIO).
 */
/** AGN (punto 2): «cara» como el rostro (con artículo, posesivo o en una lista de zonas), no como «costosa». */
const CARA_ROSTRO = /\b(?:la|mi|tu|su|sus|toda la|media|una|en la|de la|por la|para la|cara y|y la|y cara)\s+caras?\b|\bcaras?\s+y\s+(?:cuello|escote|manos|cuerpo)\b/g;
const OBJECION_PRECIO = /\b(caro|cara|caros|costoso|costosa)\b|\bno (me )?alcanza\b|\bno tengo (el |la )?(dinero|plata|presupuesto)\b|\b(estoy|toca|voy) ahorrando\b|\bcuando tenga (el dinero|la plata|el presupuesto)\b/;
const OBJECION_PENSARLO = /\blo (voy a )?(pensar|pienso|pensare)\b|\bvoy a pensarlo\b|\bdejame (pensarlo|pensar)\b|\blo (hablo|consulto|comento) con\b|^\W*(ok |vale |listo |bueno )?(yo )?(te|le|les) (aviso|confirmo)\b/;
const OBJECION_TIEMPO = /\bno tengo tiempo\b|\bestoy de viaje\b|\bmas adelante\b|\bpor ahora no\b|\bahorita no\b|\ben este momento no\b/;
export const TEXTO_OBJECION_PRECIO =
  'Te entiendo. La asesoría es el primer paso: el profesional revisa tu caso y diseña el plan que realmente necesitas, con su valor exacto.\n\nTe dejo la invitación abierta. ¿Quieres que te ayude a agendarla?';
export const TEXTO_OBJECION_PENSARLO = '¡Claro que sí! Te dejo la invitación totalmente abierta.\n\n¿Hay alguna duda que te pueda resolver mientras lo piensas?';
export const TEXTO_OBJECION_TIEMPO = '¡Claro que sí! Te dejo la invitación abierta para cuando te quede mejor.\n\n¿Para qué fecha te gustaría que el equipo te busque un espacio?';

export class ReglaObjecion extends ReglaConversacion {
  readonly codigo = 'objecion';
  aplica(turno: Turno): boolean {
    return this.tipo(turno) !== null;
  }
  responder(turno: Turno): SalidaRegla {
    const tipo = this.tipo(turno);
    const texto = tipo === 'precio' ? TEXTO_OBJECION_PRECIO : tipo === 'tiempo' ? TEXTO_OBJECION_TIEMPO : TEXTO_OBJECION_PENSARLO;
    return salida({ texto, flags: ['objecion', `objecion_${tipo}`] });
  }
  private tipo(turno: Turno): 'precio' | 'pensarlo' | 'tiempo' | null {
    return tipoDeObjecion(turno.textoNormalizado);
  }
}

/** La objeción del mensaje (o `null`). fuera de la clase, para que la agenda en curso no la tome (F-02). */
export function tipoDeObjecion(t: string): 'precio' | 'pensarlo' | 'tiempo' | null {
  // AGN (punto 2; conv 3100: «por dermatitis en la cara» se tomó como «está cara»): «la cara», «mi cara», «en
  // la cara» es el rostro, no el precio.
  const sinRostro = t.replace(CARA_ROSTRO, ' ');
  // «¿Es caro el plan premium?» es una pregunta, no una objeción.
  if (OBJECION_PRECIO.test(sinRostro) && !/\?/.test(t) && !/^\W*(es|sera|son|seran) (muy )?(caro|cara|caros|costoso|costosa) (el|la|los|las|hacerse|hacerme)\b/.test(t)) return 'precio';
  if (OBJECION_PENSARLO.test(t)) return 'pensarlo';
  if (OBJECION_TIEMPO.test(t)) return 'tiempo';
  return null;
}

/**
 * La cadena de reglas. `conCerebro`: con el cerebro encendido y
 * cargado se añaden los botones del menú (ReglaBotonMenu) y las objeciones
 * (ReglaObjecion); sin él, la cadena es la de antes del cerebro, para
 * que apagarlo sea una vuelta atrás de verdad.
 */
export function reglasPorDefecto(conCerebro = false): ReglaConversacion[] {
  return [
    // la emergencia aguda va la primera (mínimo de seguridad).
    new ReglaEmergencia(),
    new ReglaRevocaConsentimiento(),
    new ReglaSolicitudDatos(),
    new ReglaRechazoYaRegistrado(),
    new ReglaNegocio(),
    new ReglaQueja(),
    new ReglaHumanidad(),
    new ReglaPideHumano(),
    new ReglaCanalOficial(),
    // C3 (EVAL-REV): lo que el negocio no atiende, con su texto fijo. Auditoría de A1: después de la salud, la queja, la
    // identidad, pedir una persona y el canal oficial (con estrabismo, esas responden lo suyo).
    new ReglaFueraDeAlcance(),
    // catálogo cerrado, antes que el precio y la agenda (solo con el cerebro).
    ...(conCerebro ? [new ReglaNoSeRealiza(), new ReglaFueraDeCatalogo()] : []),
    // (C-07): el acuse de «no me mandes audios» / «mándame un audio» (solo con el cerebro).
    ...(conCerebro ? [new ReglaPreferenciaAudio()] : []),
    // (C-18): el texto institucional del negocio (H-038) si preguntan por el profesional o el negocio.
    ...(conCerebro ? [new ReglaInstitucional()] : []),
    // (cerebro): los botones del menú, por texto exacto (solo con el cerebro).
    ...(conCerebro ? [new ReglaBotonMenu()] : []),
    // (F-05): gestionar una cita que ya tiene pasa a contact center, antes que el precio y que la agenda
    //.
    ...(conCerebro ? [new ReglaGestionCita()] : []),
    // AGN el cierre (un «no gracias» no recibe otra oferta ni el precio), la cita para varias
    // personas y el pago, antes que el precio y la agenda (solo con el cerebro).
    ...(conCerebro ? [new ReglaTraspasoWeb(), new ReglaCierre(), new ReglaVariasPersonas(), new ReglaPagoTraspaso()] : []),
    // P4 (K03): si la asesoría se abona al servicio, con lo publicado (antes que el precio; solo con el cerebro).
    ...(conCerebro ? [new ReglaAbonoAsesoria()] : []),
    // AGN (punto 3): lo que depende del criterio del profesional se contesta antes que el precio y la
    // agenda (si además pregunta el precio, decidir añade el de la asesoría). Solo con el cerebro.
    ...(conCerebro ? [new ReglaCriterioProfesional()] : []),
    // R9 (N04, C08): los cuidados que el negocio publica, tal cual y por código (solo con el cerebro).
    ...(conCerebro ? [new ReglaCuidadosPublicados()] : []),
    new ReglaPrecio(conCerebro),
    // AGN (punto 4): con el cerebro, lo que preguntó de pagos.
    new ReglaPagos(conCerebro),
    new ReglaNiegaConsentimiento(),
    new ReglaAceptaConsentimiento(conCerebro),
    // la autorización de datos ya no bloquea ni se pide con ACEPTO (una línea de aviso
    // en el primer mensaje, decidir.ts). Salen de la cadena ReglaRechazoVigente («no continúo la
    // conversación comercial»), ReglaRecordarConsentimiento y ReglaNegativaDudosa; las clases
    // siguen exportadas para quien quiera la cadena anterior.
    new ReglaRecurrente(),
    // (V-08): con el cerebro, ReglaAgenda toma el lugar de ReglaCita (pedir cita) y de
    // ReglaPreferenciaAgenda (día u hora preferidos): pide lo que falta y, con todo, pasa al equipo. Sin el
    // cerebro, la cadena (vuelta atrás).
    ...(conCerebro ? [new ReglaAgenda()] : [new ReglaCita()]),
    new ReglaInformacionNegocio(),
    ...(conCerebro ? [] : [new ReglaPreferenciaAgenda()]),
    // (cerebro): «está caro», «lo pienso», «no tengo tiempo» (solo con el cerebro).
    ...(conCerebro ? [new ReglaObjecion()] : []),
    new ReglaServicio(),
    new ReglaSaludo(conCerebro),
    new ReglaRespaldo(conCerebro),
  ];
}
