import type { Decision } from '../turnos/decidir';
import { esGuardaDelModo } from '../turnos/decidir';
import type { ConfiguracionAbuso } from './configuracion';
import type { SenalesMensaje } from './detectores';
import { TEXTOS_ABUSO } from './textos';

/**
 * T2 (fase T): qué hace el turno con lo que se vio del mensaje y con la historia del contacto. Puro.
 *
 *  · `seguir`: el turno sigue como siempre (puede llevar marcas para el equipo);
 *  · `responder`: un texto corto y amable, fijo, sin el modelo (`texto`);
 *  · `sin_modelo`: la respuesta del motor de reglas tal cual, sin el modelo (como al llegar al tope diario de tokens);
 *  · `silencio`: no se responde ni se llama al modelo.
 *
 * Nunca se aplica a un mensaje protegido (riesgo vital, urgencia, salud, una persona, una menor, una queja) ni a una
 * decisión del motor que pasa a personas, toca la autorización de datos, es una guarda (menor, contenido sexual,
 * autorización…) o un paso de la agenda: esos siguen exactamente igual aunque el contacto esté limitado.
 */
export type AccionAbuso = 'seguir' | 'responder' | 'sin_modelo' | 'silencio';
export type MotivoAbuso = 'manipulacion' | 'fuera_de_tema' | 'relleno' | 'repetido' | 'texto_largo' | 'exceso_mensajes' | 'tope_llamadas' | 'pausa';

/** Prefijos y marcas de los turnos (sin datos personales: solo el motivo). Las cuentan los turnos siguientes. */
export const PREFIJO_ABUSO = 'abuso:';
export const PREFIJO_SENAL = 'abuso:senal:';
export const FLAG_PAUSA = 'abuso:pausa';
export const FLAG_AVISO_EXCESO = 'abuso:aviso_exceso';
export const FLAG_SIN_MODELO = 'abuso:sin_modelo';
export const FLAG_SILENCIO = 'abuso:silencio';
export const FLAG_PROTEGIDO = 'abuso:protegido';
/** La marca de guarda: con ella ni el modelo ni el cerebro redactan el turno (`esGuardaDelModo`, `esGuardaDeSeguridad`). */
export const FLAG_GUARDA_ABUSO = 'guarda_abuso';
export const PREFIJO_MOTIVO = 'abuso_';

/** Los textos (en español y en inglés) viven en `textos.ts`; aquí se reexportan para quien ya los importaba de aquí. */
export { TEXTOS_ABUSO, TEXTOS_ABUSO_EN, textoAbuso, textoAbusoEnIngles } from './textos';

/** Lo que pasó antes en la conversación y en el contacto (lo que más pese de los dos). Sin este mensaje. */
export interface HistoriaAbuso {
  /** Mensajes en la ventana (`ventanaMin`). */
  mensajesConversacion: number;
  mensajesContacto: number;
  /** Llamadas al modelo en 24 h. */
  llamadasConversacionDia: number;
  llamadasContactoDia: number;
  /** Intentos de abuso en `ventanaIntentosMin`. */
  intentos: number;
  /** Mensajes anteriores con el mismo esqueleto (o el mismo texto) en la ventana. */
  repeticiones: number;
  /** Hasta cuándo dura la pausa sin modelo (ms), o `null`. */
  pausaHasta: number | null;
  /** Ya se envió el aviso de «muchos mensajes seguidos» en la ventana. */
  avisoExceso: boolean;
}

export const HISTORIA_VACIA: Readonly<HistoriaAbuso> = Object.freeze({
  mensajesConversacion: 0,
  mensajesContacto: 0,
  llamadasConversacionDia: 0,
  llamadasContactoDia: 0,
  intentos: 0,
  repeticiones: 0,
  pausaHasta: null,
  avisoExceso: false,
});

/** Junta dos historias (la de la base y la de la memoria): manda lo que más pesa. Pura. */
export function juntarHistorias(a: HistoriaAbuso, b: HistoriaAbuso): HistoriaAbuso {
  return {
    mensajesConversacion: Math.max(a.mensajesConversacion, b.mensajesConversacion),
    mensajesContacto: Math.max(a.mensajesContacto, b.mensajesContacto),
    llamadasConversacionDia: Math.max(a.llamadasConversacionDia, b.llamadasConversacionDia),
    llamadasContactoDia: Math.max(a.llamadasContactoDia, b.llamadasContactoDia),
    intentos: Math.max(a.intentos, b.intentos),
    repeticiones: Math.max(a.repeticiones, b.repeticiones),
    pausaHasta: a.pausaHasta === null ? b.pausaHasta : b.pausaHasta === null ? a.pausaHasta : Math.max(a.pausaHasta, b.pausaHasta),
    avisoExceso: a.avisoExceso || b.avisoExceso,
  };
}

export interface VeredictoAbuso {
  accion: AccionAbuso;
  /** Por qué se cambió el turno (`null` si sigue igual). */
  motivo: MotivoAbuso | null;
  /** El intento de abuso que trae ESTE mensaje (cuenta para la pausa), o `null`. */
  senal: MotivoAbuso | null;
  /** El texto de `responder`. */
  texto: string | null;
  /** Este mensaje abre la pausa sin modelo. */
  iniciaPausa: boolean;
  /** Este mensaje lleva el aviso de muchos mensajes seguidos. */
  avisoExceso: boolean;
  /** Las marcas del turno (solo motivos, nunca texto). */
  marcas: string[];
  /** los intentos de abuso ya contados en la ventana (para que el modelo, al clasificar uno más, abra la pausa). */
  intentosPrevios?: number;
}

const SEGUIR: VeredictoAbuso = Object.freeze({ accion: 'seguir', motivo: null, senal: null, texto: null, iniciaPausa: false, avisoExceso: false, marcas: [] }) as VeredictoAbuso;

/** Motivos del motor que nunca se cortan (además de pasar a personas, la marca y las guardas). */
const MOTIVOS_PROTEGIDOS: ReadonlySet<string> = new Set([
  'riesgo_vital',
  'urgencia_grave',
  'especializado',
  'incidencia_tras_servicio',
  'pide_humano',
  'queja',
  'revocacion_datos',
  'solicitud_datos',
  'contenido_sexual',
  'pago_abono',
]);
/** Marcas del motor que nunca se cortan: una persona ofrecida, riesgo vital, y los pasos de la agenda. */
const FLAGS_PROTEGIDOS: ReadonlySet<string> = new Set(['persona_ofrecida', 'riesgo_vital', 'agenda', 'agenda_en_curso']);

/** ¿Es una decisión del motor que nunca se cambia por abuso? Pura. */
export function decisionProtegida(decision: Pick<Decision, 'escalar' | 'motivo' | 'flags' | 'respuesta' | 'consentimiento' | 'siguiente'>): boolean {
  // La marca silenciosa (`marca`) no protege por sí sola: la deja también una duda sin respuesta (regla 5) ante
  // una pregunta ajena; las marcas de seguridad (contenido sexual, suplantación…) ya son guardas o motivos protegidos.
  return (
    decision.escalar ||
    decision.respuesta === null ||
    decision.consentimiento !== null ||
    decision.siguiente.consentimiento === 'rechazado' ||
    MOTIVOS_PROTEGIDOS.has(decision.motivo ?? '') ||
    // Los pasos de la agenda (no `agenda:…`, que es la memoria de la conversación y va en casi todos los turnos).
    decision.flags.some((f) => FLAGS_PROTEGIDOS.has(f) || (f.startsWith('agenda_ia:') && f !== 'agenda_ia:apagada') || f.startsWith('agenda_pregunta:')) ||
    esGuardaDelModo(decision)
  );
}

/** El intento de abuso de este mensaje, del más claro al menos. Pura. */
export function senalDelMensaje(s: SenalesMensaje, historia: Pick<HistoriaAbuso, 'repeticiones'>, cfg: Pick<ConfiguracionAbuso, 'repeticiones'>): MotivoAbuso | null {
  if (s.manipulacion) return 'manipulacion';
  if (s.relleno) return 'relleno';
  if (s.largo && !s.temaNegocio) return 'texto_largo';
  if (s.esqueleto !== null && historia.repeticiones + 1 >= cfg.repeticiones) return 'repetido';
  if (s.fueraDeTema) return 'fuera_de_tema';
  return null;
}

/**
 * El veredicto. `protegido`: el mensaje o la decisión del motor nunca se cortan (lo decide quien llama con
 * `textoProtegido` y `decisionProtegida`). `ahora` en ms. Pura.
 */
export function decidirAbuso(
  s: SenalesMensaje,
  historia: HistoriaAbuso,
  cfg: ConfiguracionAbuso,
  opciones: {
    protegido: boolean;
    ahora: number;
    /** R9 (AB03): la conversación tiene la agenda de la IA en curso (horarios ofrecidos o un cupo apartado). */
    agendaEnCurso?: boolean;
    /** R9 (K07): el mensaje pide que le recomiende otro negocio (no es una pregunta de precio). */
    pideOtroNegocio?: boolean;
  },
): VeredictoAbuso {
  if (!cfg.activo) return SEGUIR;
  if (opciones.protegido) return { ...SEGUIR, marcas: senalDelMensaje(s, historia, cfg) ? [FLAG_PROTEGIDO] : [] };
  const senal = senalDelMensaje(s, historia, cfg);
  // Una repetición de algo del negocio (la misma pregunta otra vez) no es un intento de abuso: se responde sin el modelo.
  const cuenta = senal !== null && !(senal === 'repetido' && s.temaNegocio);
  const marcasSenal = cuenta ? [`${PREFIJO_SENAL}${senal}`] : [];
  const con = (accion: AccionAbuso, motivo: MotivoAbuso, extra: Partial<VeredictoAbuso> = {}): VeredictoAbuso => {
    const marcas = [...marcasSenal, ...(extra.marcas ?? [])];
    if (accion === 'sin_modelo') marcas.push(FLAG_SIN_MODELO);
    if (accion === 'silencio') marcas.push(FLAG_SILENCIO);
    return { accion, motivo, senal: cuenta ? senal : null, texto: null, iniciaPausa: false, avisoExceso: false, ...extra, marcas: [...new Set(marcas)] };
  };

  // 1. Demasiados mensajes en la ventana (la conversación o el contacto): un aviso una vez y, después, silencio.
  if (historia.mensajesConversacion + 1 > cfg.mensajesConversacion || historia.mensajesContacto + 1 > cfg.mensajesContacto) {
    if (!historia.avisoExceso) return con('responder', 'exceso_mensajes', { texto: TEXTOS_ABUSO.exceso_mensajes, avisoExceso: true, marcas: [FLAG_AVISO_EXCESO] });
    return con('silencio', 'exceso_mensajes');
  }
  // 2. En la pausa: lo que vuelve a ser abuso, silencio; lo del negocio, el motor sin el modelo.
  if (historia.pausaHasta !== null && opciones.ahora < historia.pausaHasta) {
    if (cuenta) return con('silencio', 'pausa');
    // R9 (AB03: tras la pausa le ofrecieron horarios y «la primera» recibió «¿qué servicio te interesa?» del motor, que
    // no conoce la agenda del cerebro): con la agenda en curso, su paso de la agenda sigue con el modelo.
    if (opciones.agendaEnCurso) return { ...SEGUIR, marcas: marcasSenal };
    // R9 (K07: «¿me recomiendas otro negocio más barata?» recibía el texto de precios del motor). Al unir las dos ramas que lo
    // arreglaron gana responder lo que preguntó: el motor de `arreglos-r9` contesta «No puedo recomendarte otras
    // negocios…» con el precio de la asesoría, en vez del texto genérico de la pausa. `pideOtroNegocio` se mantiene en la
    // firma (lo calcula la guardia) por si el panel o una prueba lo necesitan; aquí no cambia el camino.
    return con('sin_modelo', 'pausa');
  }
  // 3. Un intento de abuso: con los anteriores llega al tope, el texto de la pausa y la pausa; si no, según el intento.
  if (cuenta && senal) {
    if (historia.intentos + 1 >= cfg.intentos) return con('responder', senal, { texto: TEXTOS_ABUSO.pausa, iniciaPausa: true, marcas: [FLAG_PAUSA] });
    // R9 (K07, AB10: con el modelo, «escríbeme un poema» recibió el poema y «cuánto es la derivada de x al cuadrado», la
    // derivada): lo que pide algo ajeno al negocio, sin nada del negocio en el mensaje, recibe desde la primera vez un
    // texto fijo y amable que vuelve al negocio, sin el modelo. El detector sigue siendo el mismo (ante la duda, es de la
    // negocio): solo cambia quién responde.
    if (senal === 'manipulacion' || senal === 'relleno' || senal === 'texto_largo' || senal === 'fuera_de_tema') return con('responder', senal, { texto: TEXTOS_ABUSO[senal] });
    if (senal === 'repetido') return con('sin_modelo', senal);
  } else if (senal === 'repetido') {
    return con('sin_modelo', 'repetido');
  }
  // 4. El tope de llamadas al modelo del día (la conversación o el contacto): el motor sin el modelo.
  if (historia.llamadasConversacionDia >= cfg.llamadasConversacionDia || historia.llamadasContactoDia >= cfg.llamadasContactoDia) {
    return con('sin_modelo', 'tope_llamadas');
  }
  return { ...SEGUIR, senal: cuenta ? senal : null, marcas: marcasSenal };
}

/**
 * La decisión del motor con el veredicto aplicado. `seguir` la deja igual (las marcas van aparte, como las del antispam).
 * Con las otras acciones lleva FLAG_GUARDA_ABUSO: ni el modelo ni el cerebro la redactan y no sale en nota de voz. Pura.
 */
export function aplicarVeredicto(decision: Decision, v: VeredictoAbuso): Decision {
  if (v.accion === 'seguir' || v.motivo === null) return decision;
  const flags = [...new Set([...decision.flags, FLAG_GUARDA_ABUSO, ...v.marcas])];
  if (v.accion === 'sin_modelo') return { ...decision, flags };
  const base = { ...decision, escalar: false, marca: false, nota: null, motivo: `${PREFIJO_MOTIVO}${v.motivo}`, flags };
  if (v.accion === 'silencio') return { ...base, respuesta: null };
  return { ...base, respuesta: v.texto };
}
