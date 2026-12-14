import { normalizar } from '../motor/salida';
import { esCierre, mencionaServicioHecho, seDespide, TEXTO_RIESGO_VITAL, TEXTO_ALERTA_URGENCIAS, TEXTO_EMERGENCIA } from '../motor/reglas';
import { hayEmergencia, hablaDeTemaSensible, riesgoVital } from '../motor/senales';
import type { Decision, EstadoConversacion } from './decidir';
import { hablaDeUnaAlerta, textoCuandoEscribe, TEXTO_URGENCIAS_FUERA_DE_HORARIO, TEXTO_URGENCIAS_FUERA_DE_HORARIO_EN } from './horario';
import { traducirAlIngles } from './ingles';
import { IA_POR_DEFECTO } from '../comun/contratos';
import { mensajeFijo } from '../nucleo/textos-agente';

/**
 * Acuse de recibo tras un traspaso del agente.
 *
 * Tras un traspaso del agente, el cliente vuelve a escribir y nadie del equipo le ha respondido: hasta ahora el agente
 * callaba (`decidir`, «atendida_por_personas» o «ya_escalada»). En la #864 («¿Tienes tratamiento de ortodoncia?») y en la
 * #872 («te envío el pago», un archivo, «¿me puedes verificar si el pago está bien?») nadie le contestó durante más de
 * una hora. Ahora:
 *
 *  · un acuse con un texto fijo, UNA vez por traspaso (no responde la pregunta: no hay dos voces), solo con
 *    `AGENTE_ACUSE_TRASPASO=encendido` (apagado por defecto: es un mensaje automático a clientes; se enciende tras
 *    probarlo en la bandeja 5);
 *  · si trae un pago o un comprobante (palabras o un archivo), una nota privada URGENTE, una vez por traspaso, también
 *    con el acuse apagado (es interna);
 *  · si pide no ser contactada, revoca su autorización o pide algo sobre sus datos, nunca el
 *    acuse: una nota privada única para tramitarlo (protección de datos) y, con la revocación inequívoca, se registra como en el
 *    flujo normal (CRM y conversación).
 *
 * Lo que bloquea el acuse en un mensaje (riesgo vital, una menor, una urgencia, algo sobre sus datos) queda en
 * el turno (FLAG_ACUSE_BLOQUEADO) y lo bloquea también en los mensajes siguientes de ese traspaso.
 *
 * La alerta a los 5 minutos y la etiqueta `sin-respuesta` son del CRM (vigilancia de traspasos, CRM_VIGILANCIA_TRASPASOS):
 * aquí no se repiten. Lo que mira la base y Chatwoot (si una persona ya respondió, el corte, la ventana de 24 h) está en
 * CasosTurno; esto es puro.
 */

export const FLAG_ACUSE_TRASPASO = 'acuse_traspaso';
export const FLAG_PAGO_TRAS_TRASPASO = 'pago_tras_traspaso';
/** pide no ser contactada, revoca o pide algo sobre sus datos tras el traspaso. */
export const FLAG_DATOS_TRAS_TRASPASO = 'datos_tras_traspaso';
/** algo en este turno bloquea el acuse de este traspaso (también en los mensajes siguientes). */
export const FLAG_ACUSE_BLOQUEADO = 'acuse_bloqueado';
/** un acuse que quedó a medias al reanudar (no se sabe si salió): `omitido`, sin pasar a personas. */
export const FLAG_ACUSE_INCIERTO = 'acuse_incierto';
export const MOTIVO_ACUSE_TRASPASO = 'acuse_traspaso';
export const MOTIVO_PAGO_TRAS_TRASPASO = 'pago_tras_traspaso';
export const MOTIVO_DATOS_TRAS_TRASPASO = 'datos_tras_traspaso';

/**
 * El acuse: texto provisional que dio el coordinador; el equipo confirma
 * el definitivo. Sin tiempos inventados: fuera del horario de atención humana dice cuándo escribe una persona
 * (`cuandoEscribeUnaPersona`, horario.ts).
 */
export const TEXTO_ACUSE_TRASPASO = IA_POR_DEFECTO.mensajesFijos.acuseTraspaso;
/** El acuse vigente («Mensajes fijos» del CRM), sin anunciar quién ni cuándo la atiende. */
export function textoAcuseTraspaso(cuando: string | null | undefined): string {
  void cuando;
  return mensajeFijo('acuseTraspaso');
}

/** Las notas privadas (literales del encargo y de la auditoría) y la variante cuando solo llegó un archivo. */
export const NOTA_PAGO_TRAS_TRASPASO = 'URGENTE: el cliente envió un pago o comprobante tras el traspaso.';
export const NOTA_ARCHIVO_TRAS_TRASPASO = 'URGENTE: el cliente envió un archivo tras el traspaso (puede ser un pago o un comprobante).';
export const NOTA_DATOS_TRAS_TRASPASO = 'Agente de IA: pide no ser contactada / revoca su autorización: tramitar en el plazo legal.';
export const NOTA_REVOCACION_REGISTRADA = 'Su revocación quedó registrada en el CRM (ya no autoriza el tratamiento de sus datos).';
/** de A3 (baja): el CRM no respondió al registrar la revocación. */
export const NOTA_REVOCACION_NO_REGISTRADA = 'Su revocación NO quedó registrada en el CRM: registrarla a mano.';
/** Flag del turno: la revocación detectada no se pudo registrar en el CRM. */
export const FLAG_REVOCACION_NO_REGISTRADA = 'revocacion_no_registrada';
/** Flag de la variante «archivo» (para escribir la nota que corresponde). */
export const FLAG_PAGO_SOLO_ARCHIVO = 'pago_tras_traspaso_archivo';

/**
 * Habla de un pago hecho o de su comprobante («pagué», «transferí», «comprobante», «te envío el pago», «¿me verificas si
 * el pago está bien?»). Una pregunta por los medios de pago («¿cómo puedo pagar?») no lo es. Sobre el texto normalizado.
 * «Aboné» solo con algo que se paga cerca (auditoría de A3: «aboné algo de crema»).
 */
const PAGO_HECHO =
  /\b(?:pague|pagamos|ya pago|transferi|transferimos|consigne|consignamos|comprobantes?|soporte de(?:l)? pago|recibo de(?:l)? pago|captura de(?:l)? pago|pantallazo de(?:l)? pago)\b|\b(?:abone|abonamos)\b[^.?!]{0,30}\b(?:asesoria|cita|servicio|pago|abono|pesos|mil|\d+)\b|\b(?:envio|envie|mando|mande|adjunto|paso|pase|verifica|verificar|verifiques|confirma|confirmar|confirmes|revisa|revisar|revises|recibiste|recibieron|les llego|te llego)\b[^.?!]{0,30}\b(?:el|mi|la) (?:pago|abono|transferencia|consignacion)\b|\b(?:el|mi) (?:pago|abono)\b[^.?!]{0,20}\b(?:esta bien|quedo|llego|salio|ya)\b/;
/** «no he pagado», «todavía no pago», «aún no he transferido»: no es un pago hecho. */
const PAGO_NEGADO =
  /\b(?:no|aun no|todavia no|nunca|tampoco)\s+(?:(?:he|hemos|lo he|le he|les he|lo hemos)\s+)?(?:pagad[oa]|pague|pago|pagamos|pagar|transferid[oa]|transferi|consignad[oa]|consigne|abonad[oa]|abone|enviado|mandado|hecho)\b/;
/**
 * un pago de hace tiempo («el mes pasado», «hace un mes»): no es de ahora. sin
 * «anterior» («ya pagué la cita anterior y la de hoy» sí es un pago de ahora).
 */
const PAGO_ANTIGUO =
  /\b(?:el|la) (?:mes|semana|ano|vez) pasad[oa]\b|\bhace (?:un|una|dos|tres|cuatro|cinco|seis|varios|varias|unos|unas|muchos|muchas|\d+) (?:mes|meses|semana|semanas|ano|anos)\b/;

/** Un archivo que puede ser un comprobante (una foto o un documento). */
const ARCHIVO_DE_PAGO: ReadonlySet<string> = new Set(['image', 'file']);
/** Lo que, sin texto, sí dice algo (una nota de voz, una foto, un documento, un video, una ubicación). Un sticker, no. */
const ADJUNTO_CON_CONTENIDO: ReadonlySet<string> = new Set(['image', 'file', 'audio', 'video', 'location']);

/** Solo cortesía o asentimiento («ok», «gracias», «listo», «perfecto»), sin pregunta. Sobre el texto normalizado. */
const SOLO_CORTESIA =
  /^\W*(?:(?:ok|okay|okey|oki|listo|vale|dale|bueno|bien|muy bien|esta bien|perfecto|genial|super|claro|entendido|de acuerdo|gracias|muchas gracias|mil gracias|si|sii|si senora|si senor|amen)\W*)+$/;

/** ¿Trae un pago o un comprobante? `texto` si lo dicen sus palabras; `archivo` si solo mandó una foto o un documento. */
export function pagoTrasTraspaso(texto: string, adjunto: readonly string[] | null | undefined): 'texto' | 'archivo' | null {
  const t = normalizar(texto ?? '');
  if (PAGO_HECHO.test(t) && !PAGO_NEGADO.test(t) && !PAGO_ANTIGUO.test(t)) return 'texto';
  return (adjunto ?? []).some((a) => ARCHIVO_DE_PAGO.has(a)) ? 'archivo' : null;
}

/**
 * ¿Merece el acuse? Dijo algo más que una cortesía o una despedida, o mandó algo con contenido. «ok», «gracias»,
 * «chao» o un sticker, no: el acuse sería ruido.
 */
export function pideAcuse(texto: string, adjunto: readonly string[] | null | undefined): boolean {
  const t = normalizar(texto ?? '').trim();
  const conPalabras = /[a-z0-9]/.test(t);
  if (conPalabras) return !SOLO_CORTESIA.test(t) && !esCierre(t) && !seDespide(t);
  return (adjunto ?? []).some((a) => ADJUNTO_CON_CONTENIDO.has(a));
}

/** Lo que hace el turno tras el traspaso (CasosTurno.acuseTrasTraspaso ya miró la base, Chatwoot y el CRM). */
export interface AccionesTrasTraspaso {
  /** El acuse al cliente. */
  acuse: boolean;
  /** La nota URGENTE de un pago (`texto`) o de un archivo (`archivo`). */
  pago: 'texto' | 'archivo' | null;
  /** La nota de protección de datos (pide no ser contactada, revoca o pide algo sobre sus datos). */
  datos: boolean;
  /** La revocación inequívoca quedó registrada (CRM y conversación). */
  revocada: boolean;
  /** de A3: la revocación inequívoca se detectó pero el CRM no la registró (la nota lo dice). */
  revocacionFallida?: boolean;
  /** Algo de este turno bloquea el acuse de este traspaso (también en los mensajes siguientes). */
  bloqueado: boolean;
  /** Fuera del horario de atención humana: cuándo escribe una persona. */
  cuando?: string | null;
}

/**
 * La decisión del turno a partir de la de hoy (`callar`): el acuse, las notas y las marcas. La conversación sigue con
 * las personas: nada cambia de estado y no pasa a nadie. `null` si no hay nada que hacer. Pura.
 */
export function decisionTrasTraspaso(base: Decision, actual: EstadoConversacion, a: AccionesTrasTraspaso): Decision | null {
  if (!a.acuse && !a.pago && !a.datos && !a.bloqueado && !a.revocada) return null;
  const flags = [
    ...base.flags,
    ...(a.acuse ? [FLAG_ACUSE_TRASPASO] : []),
    ...(a.pago ? [FLAG_PAGO_TRAS_TRASPASO, ...(a.pago === 'archivo' ? [FLAG_PAGO_SOLO_ARCHIVO] : [])] : []),
    ...(a.datos ? [FLAG_DATOS_TRAS_TRASPASO] : []),
    // Como el flujo normal de la revocación (ReglaRevocaConsentimiento).
    ...(a.revocada ? ['consentimiento_rechazado', 'consentimiento_revocado'] : []),
    ...(a.revocacionFallida ? [FLAG_REVOCACION_NO_REGISTRADA] : []),
    ...(a.bloqueado ? [FLAG_ACUSE_BLOQUEADO] : []),
  ];
  const motivo = a.acuse ? MOTIVO_ACUSE_TRASPASO : a.datos ? MOTIVO_DATOS_TRAS_TRASPASO : a.pago ? MOTIVO_PAGO_TRAS_TRASPASO : base.motivo;
  return {
    ...base,
    respuesta: a.acuse ? textoAcuseTraspaso(a.cuando) : null,
    escalar: false,
    marca: false,
    motivo,
    flags,
    consentimiento: null,
    siguiente: a.revocada ? { ...actual, consentimiento: 'rechazado' } : actual,
  };
}

/** ¿Tiene el turno una nota que escribir tras el traspaso (pago, datos o, «es urgente»)? */
export function conNotaTrasTraspaso(flags: readonly string[]): boolean {
  // (opción C): «es urgente» fuera de horario también deja su nota.
  return flags.includes(FLAG_PAGO_TRAS_TRASPASO) || flags.includes(FLAG_DATOS_TRAS_TRASPASO) || flags.includes(FLAG_URGENTE_TRAS_TRASPASO);
}

/**
 * La nota privada de un turno tras el traspaso: la de protección de datos, la URGENTE del pago y la de «es urgente», en ese
 * orden; `null` si no hay.
 */
export function notaTrasTraspaso(flags: readonly string[]): string | null {
  const lineas = [
    ...(flags.includes(FLAG_DATOS_TRAS_TRASPASO)
      ? [
          `${NOTA_DATOS_TRAS_TRASPASO}${flags.includes('consentimiento_revocado') ? ` ${NOTA_REVOCACION_REGISTRADA}` : flags.includes(FLAG_REVOCACION_NO_REGISTRADA) ? ` ${NOTA_REVOCACION_NO_REGISTRADA}` : ''}`,
        ]
      : []),
    ...(flags.includes(FLAG_PAGO_TRAS_TRASPASO) ? [flags.includes(FLAG_PAGO_SOLO_ARCHIVO) ? NOTA_ARCHIVO_TRAS_TRASPASO : NOTA_PAGO_TRAS_TRASPASO] : []),
    ...(flags.includes(FLAG_URGENTE_TRAS_TRASPASO) ? [NOTA_URGENTE_TRAS_TRASPASO] : []),
  ];
  return lineas.length ? lineas.join('\n') : null;
}

/*
 * R11c (F3; verificación en vivo R11b, D05; igual en producción): «hace 5 días me operaron» pasó al equipo especializado y, un
 * minuto después, «la herida me está doliendo cada vez más y está muy roja y caliente» quedó sin respuesta hasta el martes.
 * Nunca silencio ante un síntoma: tras un traspaso del agente, mientras ninguna asesora tomó el control (las mismas señales
 * que la continuidad, AGENTE_INFO_TRAS_TRASPASO, encendida o no), un síntoma recibe al momento la línea de urgencias, una
 * urgencia «ve a urgencias o llama al 123» y el riesgo vital el 123 y la Línea 106; el equipo recibe la nota y la
 * etiqueta. Es una red de seguridad que solo escala (en la conversación de las personas no se llama al modelo).
 */
export const FLAG_URGENCIAS_TRAS_TRASPASO = 'urgencias_tras_traspaso';
export type RiesgoTrasTraspaso = 'vital' | 'urgencia' | 'alerta';

/**
 * ¿Qué riesgo trae el mensaje (o la ráfaga ya unida)? El riesgo vital y la urgencia, con los detectores del motor; un
 * síntoma, con el de la línea de urgencias (`hablaDeUnaAlerta`), salvo una pregunta general que el detector de salud no ve
 * como suya («¿el servicio duele?», «¿la herida queda con cicatriz?»). `null`: nada del cuerpo («ok gracias», «es urgente,
 * escríbanme», «¿dónde quedan?»). Pura.
 */
export function riesgoTrasTraspaso(texto: string): RiesgoTrasTraspaso | null {
  if (riesgoVital(texto)) return 'vital';
  if (hayEmergencia(texto)) return 'urgencia';
  const preguntaGeneral = /[?¿]\s*\p{Extended_Pictographic}*\s*$/u.test(texto.trim()) && !hablaDeTemaSensible(texto);
  return hablaDeUnaAlerta(texto) && !preguntaGeneral ? 'alerta' : null;
}

/*
 * R11c Q5 (verificación en vivo R11c, NG4, conv. 596): tras el traspaso, fuera de horario, «es urgente, que me escriban
 * ya» sin nada del cuerpo quedaba en silencio hasta el martes (no es un síntoma: `riesgoTrasTraspaso` da `null`).
 * (decidida por el equipo: opción C): recibe al momento, UNA vez por traspaso, cuándo le escribe
 * una persona y «¿Me cuentas qué pasa?», con la promesa de orientarla si es de su salud o de un servicio que se hizo
 * (lo que cuente después lo toma la red de urgencias, F3, `urgenciasTrasTraspaso`). La conversación queda con la etiqueta
 * `pidio-urgente` y una nota privada para la asesora (sin datos personales). No reasigna ni reabre. La opción D (un
 * contacto de guardia) queda pendiente del negocio.
 */
export const FLAG_URGENTE_TRAS_TRASPASO = 'urgente_tras_traspaso';
export const MOTIVO_URGENTE_TRAS_TRASPASO = 'urgente_tras_traspaso';
/** Pide que la atiendan con urgencia («es urgente», «que me escriban ya», «lo antes posible»); normalizado. */
const PIDE_URGENCIA =
  /\burgent\w*|\bemergencia\b|\b(?:que|q) me (?:escriban|contesten|respondan|llamen|atiendan)\b[^.?!]{0,20}\b(?:ya|ahora|rapido|pronto|urgente|cuanto antes|de una)\b|\b(?:escribanme|contestenme|respondanme|llamenme|atiendanme)\b[^.?!]{0,20}\b(?:ya|ahora|rapido|pronto|cuanto antes|lo antes posible)\b|\bnecesito que me (?:escriban|contesten|respondan|llamen|atiendan)\b[^.?!]{0,20}\b(?:ya|ahora|rapido|pronto|cuanto antes|de una)\b|\b(?:lo antes posible|cuanto antes|con urgencia)\b/;
/** «no es urgente», «no hay afán», «cuando puedan»: no pide urgencia. */
const NO_ES_URGENTE = /\bno (?:es|son|hay|tengo) (?:nada )?(?:urgent\w*|afan|prisa|apuro)\b|\bsin (?:afan|prisa|apuro)\b/;
/** R11c Q5: ¿pide que la atiendan con urgencia (sin decir qué le pasa)? Sobre el texto crudo. Pura. */
export function pideAtencionUrgente(texto: string): boolean {
  const n = normalizar(texto ?? '');
  return PIDE_URGENCIA.test(n) && !NO_ES_URGENTE.test(n);
}
/** (opción C): la pregunta y la promesa que siguen a cuándo escribe una persona. */
export const PREGUNTA_URGENTE_TRAS_TRASPASO = '¿Me cuentas qué pasa? Si tiene que ver con tu salud o con un servicio que te hiciste, te oriento de una vez.';
/** (opción C), si la traducción de `ingles.json` faltara: el mismo texto en inglés, sin el día. */
const TEXTO_URGENTE_EN_RESPALDO =
  "Your conversation is with our team; they answer as soon as we open. Can you tell me what's going on? If it has to do with your health or with a procedure you had, I'll guide you right away.";
/** (opción C): la etiqueta de la conversación (como `datos-personales`, `riesgo-vital`). */
export const ETIQUETA_PIDIO_URGENTE = 'pidio-urgente';
/** (opción C): la nota privada para la asesora. Sin datos personales: solo lo que pidió y lo que le respondió el agente. */
export const NOTA_URGENTE_TRAS_TRASPASO =
  'Agente de IA: pidió atención urgente fuera de horario, sin contar ningún síntoma. El agente le respondió cuándo le escribe una persona y le preguntó «¿Me cuentas qué pasa?» (si es de su salud o de un servicio, la red de urgencias le responde al momento). Escribirle en cuanto abran.';
/**
 * (opción C): el texto, con cuándo escribe una persona (fuera de horario siempre se sabe). En inglés, la traducción
 * de `conocimiento/ingles.json` (y el patrón de cuándo escribe una persona); si faltara, un respaldo sin el día.
 */
export function textoUrgenteTrasTraspaso(cuando: string, idioma: 'es' | 'en' | null = null): string {
  // P2 (NG4 y NG4B: «…a. m.. Si es…»): `cuando` ya termina en «a. m.»; el punto lo pone `textoCuandoEscribe`.
  // sin «el equipo atiende el chat…»: solo la pregunta.
  void cuando;
  const es = PREGUNTA_URGENTE_TRAS_TRASPASO;
  if (idioma !== 'en') return es;
  const en = traducirAlIngles(es);
  return en.completo ? en.texto : TEXTO_URGENTE_EN_RESPALDO;
}
/**
 * R11c Q5: la decisión del turno: el texto y la marca (una vez por traspaso: CasosTurno mira la marca). La conversación
 * sigue con las personas: no cambia de estado ni pasa a nadie. (opción C): la marca lleva la nota y la etiqueta
 * (`notaTrasTraspaso`, CasosTurno.notaTrasElTraspaso). Pura.
 */
export function decisionUrgenteTrasTraspaso(base: Decision, actual: EstadoConversacion, cuando: string, idioma: 'es' | 'en' | null = null): Decision {
  return {
    ...base,
    respuesta: textoUrgenteTrasTraspaso(cuando, idioma),
    escalar: false,
    marca: false,
    motivo: MOTIVO_URGENTE_TRAS_TRASPASO,
    flags: [...new Set([...base.flags, FLAG_URGENTE_TRAS_TRASPASO])],
    consentimiento: null,
    siguiente: actual,
  };
}

/**
 * (opción C): tras «¿Me cuentas qué pasa?», lo que cuenta de su salud o de un servicio que se hizo («es por lo
 * del relleno que me hice ayer») sin un síntoma que `riesgoTrasTraspaso` vea. CasosTurno lo trata como un síntoma (F3)
 * solo si en este traspaso ya pidió atención urgente: la promesa fue orientarla de una vez. Una pregunta general («¿la
 * duele?») no. Pura.
 */
export function cuentaSuTemaSensibleOServicio(texto: string): boolean {
  return mencionaServicioHecho(normalizar(texto ?? '')) || hablaDeTemaSensible(texto ?? '');
}

/** En horario: que una persona del equipo especializado le responde, y la línea de urgencias de siempre. */
export const TEXTO_ALERTA_TRAS_TRASPASO = `Recibimos tu mensaje. ${TEXTO_ALERTA_URGENCIAS}`;
export const TEXTO_ALERTA_TRAS_TRASPASO_EN =
  'We got your message. If you have a strong or worsening symptom, go to the emergency room.';

const NOTA_URGENCIAS_TRAS_TRASPASO: Readonly<Record<RiesgoTrasTraspaso, string>> = {
  vital: 'Llegó tras el traspaso y nadie del equipo le había respondido: el agente le dio el 123 y la Línea 106.',
  urgencia: 'Llegó tras el traspaso y nadie del equipo le había respondido: el agente le dijo que vaya a urgencias o llame al 123.',
  alerta: 'Cuenta un síntoma tras el traspaso y nadie del equipo le había respondido: el agente le dio la línea de urgencias. Escribirle ya.',
};

/**
 * La decisión del turno: el texto de seguridad y el aviso al equipo (`escalar`, con su motivo, su etiqueta y su nota). En
 * una conversación que ya atiende el equipo (`open`), `avisar` no la reasigna ni la reabre. `cuando`: fuera del horario de
 * atención, cuándo escribe una persona (el síntoma recibe entonces la línea larga: no esperes a que te escribamos; R11c Q2:
 * con cuándo escribe una persona delante). Pura.
 */
export function decisionUrgenciasTrasTraspaso(
  base: Decision,
  actual: EstadoConversacion,
  riesgo: RiesgoTrasTraspaso,
  o: { cuando?: string | null; idioma?: 'es' | 'en' | null } = {},
): Decision {
  const en = o.idioma === 'en';
  const texto =
    riesgo === 'vital'
      ? TEXTO_RIESGO_VITAL
      : riesgo === 'urgencia'
        ? TEXTO_EMERGENCIA
        : o.cuando
          ? en ? TEXTO_URGENCIAS_FUERA_DE_HORARIO_EN : TEXTO_URGENCIAS_FUERA_DE_HORARIO
          : en ? TEXTO_ALERTA_TRAS_TRASPASO_EN : TEXTO_ALERTA_TRAS_TRASPASO;
  const motivo = riesgo === 'vital' ? 'riesgo_vital' : riesgo === 'urgencia' ? 'urgencia_grave' : 'especializado';
  const propios = riesgo === 'vital' ? ['riesgo_vital'] : riesgo === 'urgencia' ? ['urgencia_grave'] : ['escalado_tema_sensible', 'sensible:alerta'];
  return {
    ...base,
    respuesta: texto,
    escalar: true,
    marca: false,
    motivo,
    // Como lo que bloquea el acuse: tras esto, ningún «Recibimos tu mensaje 🌸» en este traspaso.
    flags: [...new Set([...base.flags, ...propios, FLAG_URGENCIAS_TRAS_TRASPASO, FLAG_ACUSE_BLOQUEADO])],
    consentimiento: null,
    nota: NOTA_URGENCIAS_TRAS_TRASPASO[riesgo],
    siguiente: { ...actual, estado: 'escalada' },
  };
}
