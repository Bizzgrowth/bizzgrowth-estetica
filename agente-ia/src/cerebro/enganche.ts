/*
 * ─── Cerebro con herramientas: el interruptor y lo que necesita el enganche en casos-turno.ts ───────────────────────
 *
 * `AGENTE_CEREBRO` ya existe (encendido | apagado: el cerebro de conocimiento del negocio, configuracion.ts). El valor
 * nuevo `herramientas` es «encendido» para todo lo de antes y, además, enciende este cerebro. Por defecto, nada cambia.
 *
 * (agente con IA en producción): el lenguaje lo entiende el modelo; antes de él solo quedan las redes que
 * escalan (riesgo vital, urgencia) y la fontanería (`MOTIVOS_DE_SEGURIDAD`).
 *
 * S3a · el enganche como quedó (casos-turno.ts): la fábrica de app.module.ts (`crearCerebroHerramientas`, proveedor.ts)
 * solo crea el cerebro con `AGENTE_CEREBRO=herramientas` (con el revisor si `AGENTE_REVISOR=encendido`); sin él,
 * `CasosTurno.cerebroHerramientas` es `null` y nada cambia. Con él, después del primer `decidir`, si el turno es para el
 * cerebro (`paraElCerebro`: conversación del bot con contexto, no es del motor ni una guarda de SEGURIDAD), se salta la
 * agenda por código (`consultarAgendaIa`, el extractor y la petición de confirmar) y la transacción guarda la decisión
 * neutra (`decisionParaElCerebro`). Fuera del candado, `redactarYCerrar` llama a `CerebroHerramientas.turno({ …, marcas:
 * marcasDelMotor(decision), mensajesNuevos: vigiaDeMensajesNuevos(…) })` y aplica `redaccionDelCerebro(r)` con
 * `aplicarRedaccionModelo`; con `null`, el camino actual con la decisión del motor tal cual.
 * Solo las redes de seguridad que escalan (riesgo vital y urgencia: línea de emergencia, nota y traspaso en el mismo
 * turno) y la fontanería (adjunto sin texto, pausa, horario de la IA, registro de la autorización) siguen respondiendo con
 * el texto fijo del motor (`MOTIVOS_DE_SEGURIDAD`).
 */
import { type Decision } from '../turnos/decidir';
import type { MarcasGuarda } from './estado';

export type ModoCerebro = 'actual' | 'herramientas';

/** `AGENTE_CEREBRO=herramientas` enciende el cerebro nuevo; cualquier otro valor válido, el camino actual. Pura. */
export function modoCerebro(entorno: Readonly<Record<string, string | undefined>>): ModoCerebro {
  return (entorno['AGENTE_CEREBRO'] ?? '').trim().toLowerCase() === 'herramientas' ? 'herramientas' : 'actual';
}

/**
 * Lo que sigue siendo del motor aunque el cerebro esté encendido: no responder (`respuesta: null`: una persona atiende,
 * el kill switch, la IA apagada en el chat, la ventana de 24 h…), el corte del CRM y el registro del consentimiento. Pura.
 */
const MOTIVOS_DEL_MOTOR: ReadonlySet<string> = new Set(['pausa', 'ia_apagada_chat', 'fuera_de_horario_ia', 'envio_rechazado', 'fallido']);
export function quedaEnElMotor(decision: Pick<Decision, 'respuesta' | 'motivo' | 'consentimiento'>): boolean {
  return decision.respuesta === null || decision.consentimiento !== null || (decision.motivo !== null && MOTIVOS_DEL_MOTOR.has(decision.motivo));
}

/*
 * Agente con IA en producción: el lenguaje lo entiende el
 * modelo. Antes del modelo solo quedan, con su texto fijo del motor:
 *  · las redes de seguridad que SOLO ESCALAN: riesgo vital y urgencia (la línea de emergencia sale al instante, nota
 *    URGENTE al equipo y traspaso). Una red no resta: si no salta, el riesgo lo clasifica igual el modelo
 *    (`riesgo` en su respuesta) y el código escala;
 *  · la fontanería que no es lenguaje: un adjunto sin texto (no hay nada que leer), la pausa (kill switch), el horario de la
 *    IA y la autorización de datos que el motor registra (`consentimiento`, `quedaEnElMotor`).
 * Ya NO responden antes del modelo (las detectaba una regex o una lista de subcadenas sobre lo que escribió el cliente):
 * la solicitud o revocación de datos sin registro, el contenido inapropiado o sexual, el embarazo o la
 * lactancia y las guardas `guarda_*`. Las atiende el modelo con sus instrucciones y sus herramientas (`registrar_datos`).
 */
// (fotos y adjuntos): la foto leída (también un comprobante o un documento que antes pasaba a una persona con «ya te
// comunico con una asesora») y el archivo que no se pudo abrir los atiende el modelo: describe la foto, aplica el
// servicio que corresponda (comprobante de pago) y sigue atendiendo; un archivo sin abrir, le pide que lo escriba.
// si el protocolo lo dice (`pasaAPersona`, del CRM; por defecto, el comprobante), aplicar_servicio
// además pasa la conversación a una persona, y la nota lleva lo que se lee en la imagen, por verificar.
const MOTIVOS_DE_SEGURIDAD: ReadonlySet<string> = new Set(['riesgo_vital', 'urgencia_grave', 'pausa', 'fuera_de_horario_ia']);
const FLAGS_DE_SEGURIDAD: ReadonlySet<string> = new Set(['riesgo_vital', 'urgencia_grave', 'sin_consentimiento']);
/**
 * Los topes de abuso (src/abuso) que son MEDICIÓN y no lenguaje (: demasiados mensajes, el tope de llamadas al
 * modelo, la repetición exacta y la pausa. Siguen en el motor (sin llamar al modelo). Las señales que leía una regex
 * (manipulación, fuera de tema, relleno, texto largo) ya no: el abuso lo clasifica el modelo.
 */
const ABUSO_POR_LENGUAJE: ReadonlySet<string> = new Set(['abuso_manipulacion', 'abuso_fuera_de_tema', 'abuso_relleno', 'abuso_texto_largo']);
function topeDeAbuso(decision: Pick<Decision, 'motivo' | 'flags'>): boolean {
  return decision.flags.includes('guarda_abuso') && !ABUSO_POR_LENGUAJE.has(decision.motivo ?? '');
}
/** ¿Es una red de seguridad (o fontanería, o un tope) que responde el motor con su texto fijo (también con el cerebro)? Pura. */
export function esGuardaDeSeguridad(decision: Pick<Decision, 'motivo' | 'flags'>): boolean {
  return MOTIVOS_DE_SEGURIDAD.has(decision.motivo ?? '') || topeDeAbuso(decision) || decision.flags.some((f) => FLAGS_DE_SEGURIDAD.has(f) || f.startsWith('consentimiento_') || f.startsWith('pausa_'));
}

/**
 * Las marcas que el motor deja en la decisión y que salen de leer con regex lo que escribió el cliente: con el cerebro no
 * se guardan ni deciden nada (el modelo es quien entiende).
 */
const FLAGS_DEL_LENGUAJE: ReadonlySet<string> = new Set(['solicitud_datos', 'contenido_inapropiado', 'persona_ofrecida', 'no_se_realiza']);
function esMarcaDelLenguaje(f: string): boolean {
  return FLAGS_DEL_LENGUAJE.has(f) || f.startsWith('guarda_') || f.startsWith('sensible:') || f.startsWith('agenda') || f.startsWith('agenda_ia:');
}

/**
 * S3a: ¿redacta el cerebro con herramientas este turno? Solo en una conversación del bot con contexto del CRM, con algo que
 * responder, sin la autorización de datos en juego, y que no sea del motor (`quedaEnElMotor`) ni una guarda de seguridad.
 * Pura.
 */
export function paraElCerebro(decision: Decision, conContexto: boolean): boolean {
  // (protección de datos): la revocación o la negativa que reconocía una regex del motor (`revocacion_datos`) ya no decide: la
  // solicitud sobre los datos la entiende el modelo y la registra con registrar_solicitud_datos (que también registra la
  // revocación en el CRM).
  // R14 (batería, caso 4, #1068): la aceptación que reconoce el motor («sí, autorizo») se sigue REGISTRANDO (la
  // decisión conserva su `consentimiento`), pero el turno lo redacta el modelo. Con el texto fijo del motor («Gracias,
  // registro tu aceptación. Cuéntame qué servicio o área te interesa»), la mamá que autorizaba los datos de su hija
  // oía que se olvidó el servicio ya dicho.
  const revocacion = esRevocacionPorRegex(decision);
  const aceptacion = esAceptacionDelMotor(decision);
  const sinLaRevocacion = revocacion || aceptacion ? { ...decision, consentimiento: null } : decision;
  return (
    conContexto &&
    decision.respuesta !== null &&
    sinLaRevocacion.consentimiento === null &&
    (revocacion || decision.siguiente.consentimiento !== 'rechazado') &&
    !quedaEnElMotor(sinLaRevocacion) &&
    !esGuardaDeSeguridad(revocacion || aceptacion ? { ...decision, flags: decision.flags.filter((f) => !f.startsWith('consentimiento_')) } : decision)
  );
}

/**
 * R14: ¿es la aceptación de la autorización de datos que registra el motor (ReglaAceptaConsentimiento: `consentimiento`
 * «aceptado» con su marca)? Se registra igual; el texto lo escribe el modelo. Pura.
 */
export function esAceptacionDelMotor(decision: Pick<Decision, 'consentimiento' | 'flags'>): boolean {
  return decision.consentimiento === 'aceptado' && decision.flags.includes('consentimiento_aceptado');
}

/** ¿es la revocación (o la negativa) de la autorización que decidió una regex del motor? Pura. */
export function esRevocacionPorRegex(decision: Pick<Decision, 'motivo' | 'consentimiento'>): boolean {
  return decision.motivo === 'revocacion_datos' && decision.consentimiento === 'rechazado';
}

/**
 * Las marcas que la decisión del motor deja para el modelo (su texto y su traspaso no se usan). Solo las de las redes de
 * seguridad, que SOLO ESCALAN (lo que pidió el equipo): riesgo vital y un síntoma tras un servicio
 * (`incidencia_tras_servicio`). Lo demás que la regex del motor creía ver (salud en general, pedir una persona, una queja,
 * ruido) ya no llega como señal: lo lee el modelo en sus mensajes. `_opciones` se conserva por compatibilidad. Pura.
 */
export function marcasDelMotor(decision: Pick<Decision, 'motivo' | 'flags'>, _opciones: { spam?: boolean } = {}): MarcasGuarda {
  const m = decision.motivo ?? '';
  const f = decision.flags;
  return {
    ...(m === 'riesgo_vital' || m === 'urgencia_grave' || f.includes('riesgo_vital') ? { riesgoVital: true } : {}),
    // R14 (batería 20261117-04: «examen de sangre» + «después de la asesoría» = «síntoma tras un servicio» y la
    // cliente de la caída del pelo recibió cinco veces «acude a urgencias»): lo que esta regex cree ver es una SOSPECHA que
    // clasifica el modelo; el código escala si el modelo dice que es un síntoma o si no lo clasificó.
    ...(m === 'incidencia_tras_servicio' ? { sospechaAlerta: true } : {}),
    // un medicamento suyo es SOSPECHA; lo confirma el `tema` del modelo.
    ...(f.includes('sensible:medicamento') ? { medicamento: true } : {}),
    // pide una persona (sospecha); lo confirma el `tema` «persona» del modelo.
    ...(m === 'pide_humano' ? { pidePersona: true } : {}),
  };
}

/**
 * La decisión del motor sin su texto, su traspaso ni las marcas que salieron de leer el lenguaje con regex (agenda,
 * salud, guardas…): el cerebro manda en este turno. Conserva el estado de la conversación y lo demás que el motor calculó
 * (consentimiento, siguiente estado…). Pura.
 */
export function decisionParaElCerebro(decision: Decision, estadoActual?: Decision['siguiente']['estado'], consentimientoActual?: Decision['siguiente']['consentimiento']): Decision {
  // la revocación por regex no se registra: la conversación conserva su autorización hasta que el modelo registre la
  // solicitud (registrar_solicitud_datos).
  const revocacion = esRevocacionPorRegex(decision);
  return {
    ...decision,
    escalar: false,
    marca: false,
    motivo: null,
    nota: null,
    ...(revocacion ? { consentimiento: null } : {}),
    flags: [
      ...decision.flags.filter((x) => !esMarcaDelLenguaje(x) && !(revocacion && x.startsWith('consentimiento_'))),
    ],
    // S3a: si el motor la pasaba a personas, la conversación sigue del bot hasta que el cerebro decida (la pasa él).
    siguiente: {
      ...decision.siguiente,
      ...(estadoActual !== undefined && decision.escalar ? { estado: estadoActual } : {}),
      ...(revocacion && consentimientoActual !== undefined ? { consentimiento: consentimientoActual } : {}),
    },
  };
}
