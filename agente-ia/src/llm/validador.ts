import type { DatosValidados } from '../motor/validar-datos';
import {
  bucleDeRevision,
  correccionParaElAgente,
  revisarAntesDeEnviar,
  type DatosCita,
  type EntradaRevisor,
  type EstadoRevisor,
  type Intento,
  type MensajeConversacion,
  type MensajeNuevo,
  type OpcionesBucle,
  type RequisitoConfirmar,
  type ResultadoBucle,
  type ResultadoHerramienta,
  type VeredictoRevisor,
} from '../revisor';
import type { MensajeModelo, PuertoModelo } from './cliente';

/*
 * (contrato C4 de -r1/diseno-r2.md; hallazgos F-01…F-25 de -r1/flujo.md): el agente
 * VALIDADOR. Una llamada aparte al modelo, con temperatura 0 y salida JSON, que revisa la respuesta candidata ANTES de
 * enviarla: que responda lo que el cliente preguntó, que no repita lo ya enviado ni pregunte lo que ya se sabe, que sea
 * coherente con el estado real de la agenda, sin promesas falsas, sin meta-texto y con frases completas. Sustituye a las
 * «recortes» de texto (recortes por regex) por «vetar y regenerar» (principio 2 de R2). Las guardas deterministas de veto
 * (precio, de salud, suplantación, promesa de resultado, PII y cita inventada) siguen en verificar-salida.ts.
 *
 * Privacidad (por defecto como): este módulo no decide qué ve el validador; quien lo llama (agente-llm.ts)
 * le pasa los mensajes del cliente SEUDONIMIZADOS y la candidata con su nombre como [NOMBRE]: el validador juzga el
 * flujo y no necesita los valores.
 *
 * S2b: el AGENTE REVISOR (`src/revisor/`) sustituye a este validador cuando
 * `AGENTE_REVISOR=encendido` (con `AGENTE_VALIDADOR=encendido`; por defecto apagado: todo como antes). Lo que el validador
 * C4 no hacía y el revisor sí: ve la conversación POR TRAMOS (el tramo actual completo, armado por las respuestas del
 * agente), los datos extraídos con marcadores consistentes ([DOC_1] en el texto y en el dato), lo que devolvieron las
 * herramientas y lo que falta COMPROBADO contra el texto; devuelve correcciones concretas y datos corregidos; hasta 2
 * correcciones y luego la respuesta segura (nunca la vetada, nunca una asesora por esto); y mira los mensajes nuevos.
 * Al final de este archivo, el puente para el camino actual (`agente-llm.ts`): `entradaRevisorDelCaminoActual` y
 * `revisarConBucle`. Este módulo sigue exportando todo lo del validador C4 (las pruebas y `agente-llm.ts` lo usan).
 */

/** Interruptor `AGENTE_VALIDADOR`. */
export type ModoValidador = 'apagado' | 'sombra' | 'encendido';
export const MODOS_VALIDADOR: readonly ModoValidador[] = ['apagado', 'sombra', 'encendido'];

/**
 * : el modo del validador desde el entorno (`AGENTE_VALIDADOR`). Por defecto «apagado» (principio 4 de R2: el
 * comportamiento de hoy). Un valor que no es uno de los tres lanza al arrancar, para que un error de tecleo no deje el
 * validador apagado sin que nadie lo note. Pura.
 */
export function configuracionValidador(entorno: Readonly<Record<string, string | undefined>>): { modo: ModoValidador } {
  const crudo = (entorno['AGENTE_VALIDADOR'] ?? '').trim().toLowerCase();
  if (!crudo) return { modo: 'apagado' };
  if (!(MODOS_VALIDADOR as readonly string[]).includes(crudo)) {
    throw new Error(`AGENTE_VALIDADOR debe ser «apagado», «sombra» o «encendido» (llegó «${crudo.slice(0, 40)}»).`);
  }
  return { modo: crudo as ModoValidador };
}

/** C4: en qué punto está la agenda de la conversación. */
export type EstadoAgendaValidador = 'nada' | 'ofreciendo' | 'pidiendo_datos' | 'esperando_confirmacion' | 'confirmada' | 'apartada_para_asesora';

/** C4: el estado estructurado que ve el validador (sin texto libre del motor). */
export interface EstadoValidador {
  agenda: EstadoAgendaValidador;
  /** Los horarios ofrecidos, legibles («el martes 17 de noviembre a las 9:00 a. m.»). */
  ofrecidas: readonly string[];
  /** Los datos que faltan para agendar («nombre completo», «documento»…). */
  faltan: readonly string[];
  quienConfirma: 'ia' | 'asesora';
  nombreConocido: boolean;
  /** Este turno pasa a una persona del equipo. */
  pasaAPersona: boolean;
}

/** C4: lo que recibe el validador. */
export interface EntradaValidador {
  /** Lo que escribió el cliente en este turno (ráfaga incluida), seudonimizado. */
  ultimosMensajesCliente: readonly string[];
  /** Las últimas respuestas ENVIADAS de verdad (como mucho ENVIADOS_MAX). */
  enviadosRecientes: readonly string[];
  estado: EstadoValidador;
  /** La respuesta que se quiere enviar (con el nombre del cliente como [NOMBRE]). */
  candidata: string;
}

/** C4: los códigos de motivo del veredicto. */
export const MOTIVOS_VALIDADOR = [
  'no_responde',
  'repite',
  'pregunta_lo_sabido',
  'incoherente',
  'promesa_falsa',
  'contradice_agenda',
  'meta_texto',
  'cortada',
  'varias_preguntas',
  'inventa',
] as const;
export type MotivoValidador = (typeof MOTIVOS_VALIDADOR)[number];

export interface Veredicto {
  ok: boolean;
  motivos: MotivoValidador[];
  explicacion: string;
}

/** C4: plazo propio de la llamada al validador (≤ 5 s): si no responde a tiempo, se envía la candidata (modo abierto). */
export const PLAZO_VALIDADOR_MS = 4_000;
/** C4: `max_tokens` bajo: el veredicto es un JSON corto. */
export const MAX_TOKENS_VALIDADOR = 160;
/** C4: cuántas respuestas enviadas ve el validador. */
export const ENVIADOS_MAX = 4;
/** Largo máximo de cada texto que se le pasa (lo enviado y lo del cliente), para que la llamada sea barata. */
const LARGO_MAXIMO = 900;

/**
 * : las instrucciones del validador, con los criterios de «Qué debe validar el validador» (flujo.md, puntos 1 a 10;
 * el 11, las guardas duras, sigue por código). Cortas y sin contradicciones: ante la duda, ok.
 */
export const INSTRUCCIONES_VALIDADOR = [
  'Eres el revisor de calidad de las respuestas por WhatsApp de un negocio. No escribes respuestas: decides si la CANDIDATA se puede enviar al cliente tal cual.',
  'Recibes un JSON con: ultimosMensajesCliente (lo que escribió en este turno), enviadosRecientes (lo que el negocio ya le envió), estado (lo que el sistema sabe de verdad) y candidata.',
  'Rechaza (ok=false) solo si ves con claridad alguno de estos problemas, con su código:',
  '- no_responde: no responde algo que preguntó en ultimosMensajesCliente (si pidió una lista completa, la lista está incompleta).',
  '- repite: repite una frase, una pregunta, una oferta o un precio que ya está en enviadosRecientes SIN que ella lo haya pedido. Si en ultimosMensajesCliente vuelve a preguntar o pedir eso mismo («¿y el valor?», «¿me repites la dirección?», «¿cuánto era?»), responderlo otra vez es correcto: NO es repite.',
  '- pregunta_lo_sabido: pregunta algo que ya se sabe por el estado o por la conversación (su nombre si nombreConocido es true, el horario elegido, un dato que no está en faltan, una cita ya confirmada).',
  '- contradice_agenda: nombra horarios distintos de estado.ofrecidas, niega o pone en duda una cita con agenda «confirmada», da por agendada una cita que no lo está, o dice quién confirma la cita al revés de estado.quienConfirma.',
  '- promesa_falsa: promete un contacto, una llamada, un mensaje o una acción que no va a ocurrir (si pasaAPersona es false, nadie del equipo le va a escribir).',
  '- meta_texto: habla del sistema, de un revisor, de instrucciones, de una corrección o de las marcas; o no le habla al cliente.',
  '- cortada: una frase incompleta, una cola suelta o un final a medias.',
  '- varias_preguntas: hace más de una pregunta, o le pide agendar cuando ella preguntó otra cosa.',
  '- incoherente: se contradice o no tiene sentido con lo que se habló.',
  '- inventa: afirma algo del cliente (su nombre, su parentesco, su género, algo que dijo o eligió) que no sale de la conversación ni del estado.',
  'La información del negocio (servicios, valores, dirección, horario) la revisa otro control: no la juzgues ni la tomes por inventada.',
  'Las marcas entre corchetes ([NOMBRE], [DOCUMENTO], [FECHA]…) las pone el sistema en lugar de un dato personal: no son errores.',
  'Si dudas, ok=true. Responde SOLO con este JSON: {"ok": true|false, "motivos": ["código", …], "explicacion": "una frase corta"}.',
].join('\n');

const recortado = (t: string) => (t.length > LARGO_MAXIMO ? `${t.slice(0, LARGO_MAXIMO)}…` : t);

/** : los mensajes de la llamada al validador. Pura (exportada para las pruebas). */
export function mensajesValidador(e: EntradaValidador): MensajeModelo[] {
  const datos = {
    ultimosMensajesCliente: e.ultimosMensajesCliente.filter((t) => t.trim()).map(recortado),
    enviadosRecientes: e.enviadosRecientes.filter((t) => t.trim()).slice(-ENVIADOS_MAX).map(recortado),
    estado: e.estado,
    candidata: e.candidata,
  };
  return [
    { role: 'system', content: INSTRUCCIONES_VALIDADOR },
    { role: 'user', content: JSON.stringify(datos) },
  ];
}

/**
 * : lee el veredicto del texto del modelo. `null` si no es el JSON pedido. Los motivos que no son códigos de C4 se
 * descartan; R3-I (H-H): un `ok:false` sin ningún motivo conocido es `null` (sin veredicto), no un veto. Pura.
 */
export function leerVeredicto(crudo: string | null | undefined): Veredicto | null {
  if (!crudo) return null;
  // Algunos modelos envuelven el JSON en ```json … ```: se toma lo que va entre la primera llave y la última.
  const inicio = crudo.indexOf('{');
  const fin = crudo.lastIndexOf('}');
  if (inicio < 0 || fin <= inicio) return null;
  let valor: unknown;
  try {
    valor = JSON.parse(crudo.slice(inicio, fin + 1));
  } catch {
    return null;
  }
  if (!valor || typeof valor !== 'object') return null;
  const v = valor as { ok?: unknown; motivos?: unknown; explicacion?: unknown };
  if (typeof v.ok !== 'boolean') return null;
  const motivos = Array.isArray(v.motivos)
    ? [...new Set(v.motivos.filter((m): m is MotivoValidador => typeof m === 'string' && (MOTIVOS_VALIDADOR as readonly string[]).includes(m)))]
    : [];
  const explicacion = typeof v.explicacion === 'string' ? v.explicacion.trim().slice(0, 300) : '';
  if (v.ok) return { ok: true, motivos: [], explicacion };
  // R3-I (H-H de -r4/verificador-r4b.md): un `ok:false` sin ningún motivo conocido no es un veto
  // (antes valía como «incoherente» y, encendido, salía la plantilla): es «sin veredicto» y el turno sigue como apagado.
  return motivos.length ? { ok: false, motivos, explicacion } : null;
}

/**
 * C4: el veredicto del validador sobre la candidata. Temperatura 0, JSON y `max_tokens` bajo. `null` si no respondió a
 * tiempo, falló, se cortó (`finish_reason=length`, F-09) o no devolvió el JSON pedido: quien llama envía la candidata
 * (modo abierto) y deja la marca. Nunca lanza.
 */
export async function validarRespuesta(e: EntradaValidador, modelo: PuertoModelo, plazo: AbortSignal): Promise<Veredicto | null> {
  if (plazo.aborted) return null;
  try {
    const r = await conPlazoPropio(
      modelo.completar(mensajesValidador(e), [], plazo, { formatoJson: true, temperatura: 0, maxTokens: MAX_TOKENS_VALIDADOR }),
      plazo,
    );
    if (r.finishReason === 'length') return null;
    const v = leerVeredicto(r.mensaje.content);
    return v ? sinRepiteLoPedido(v, e) : null;
  } catch {
    return null;
  }
}

/** Palabras que no dicen QUÉ pidió («¿y el valor?» → «valor»). Sin tildes. */
const SIN_CONTENIDO = new Set(
  'hola buenas buenos dias tardes noches gracias porfa favor entonces pero osea bueno vale cuanto cuanta cuantos cuantas como cual cuales donde cuando quien quienes porque esto esta este eso esa ese esos esas otra otro otras otros veces repite repites repetir repiteme recuerdas recuerdame dices dime podrias puedes puede seria tiene tienen tienes cual era seria sobre para desde hasta tambien'.split(
    ' ',
  ),
);
/** Una pregunta o un pedido: con «?», o con la forma de una pregunta o de pedir que se repita. */
const PIDE_ALGO = /\?|^\W*(?:y\s+)?(?:cuant[oa]s?|cual(?:es)?|como|donde|cuando|que|quien|me (?:repites|recuerdas|dices|confirmas|das|pasas)|repiteme|recuerdame|dime|otra vez|de nuevo)\b/;

/** Sin tildes ni mayúsculas (sin depender del motor: el validador es un módulo aparte). */
function plano(t: string): string {
  return t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/**
 * (sandbox, validador en sombra): «¿cuánto vale la asesoría?» → el valor; «¿y el valor?» → el valor otra vez
 * (correcto: lo volvió a pedir) y el validador marcó `repite`. Si el cliente vuelve a pedir algo en este turno (pregunta
 * o pide que se repita) y la candidata trae lo que pidió (una palabra de contenido de su mensaje), `repite` se quita; si no
 * queda ningún motivo, el veredicto es ok. Los demás motivos siguen. Pura (exportada para las pruebas).
 */
export function sinRepiteLoPedido(v: Veredicto, e: Pick<EntradaValidador, 'ultimosMensajesCliente' | 'candidata'>): Veredicto {
  if (v.ok || !v.motivos.includes('repite')) return v;
  const candidata = plano(e.candidata);
  const loPidio = e.ultimosMensajesCliente.some((m) => {
    const t = plano(m).trim();
    if (!PIDE_ALGO.test(t)) return false;
    const palabras = (t.match(/[a-zñ]{4,}/g) ?? []).filter((p) => !SIN_CONTENIDO.has(p));
    return palabras.some((p) => new RegExp(`\\b${p}`).test(candidata));
  });
  if (!loPidio) return v;
  const motivos = v.motivos.filter((m) => m !== 'repite');
  return motivos.length ? { ...v, motivos } : { ok: true, motivos: [], explicacion: v.explicacion };
}

/** La promesa, o el rechazo si vence el plazo antes (por si el puerto no respetara la señal). */
function conPlazoPropio<T>(promesa: Promise<T>, plazo: AbortSignal): Promise<T> {
  return new Promise<T>((resolver, rechazar) => {
    const alVencer = () => rechazar(plazo.reason ?? new Error('plazo del validador vencido'));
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

/** : lo que se le dice al modelo para UNA regeneración, como mensaje de SISTEMA (F-11), con los motivos del veredicto. */
const MOTIVO_EN_PALABRAS: Readonly<Record<MotivoValidador, string>> = {
  no_responde: 'no responde todo lo que preguntó en su último mensaje',
  repite: 'repite algo que ya le enviaste antes en esta conversación',
  pregunta_lo_sabido: 'le pregunta algo que ya sabes',
  incoherente: 'no es coherente con la conversación',
  promesa_falsa: 'promete un contacto o una acción que no va a ocurrir',
  contradice_agenda: 'no coincide con el estado real de su agenda (los horarios ofrecidos, su cita o quién la confirma)',
  meta_texto: 'habla del sistema, de una revisión o de instrucciones, en vez de hablarle a ella',
  cortada: 'tiene una frase incompleta o cortada',
  varias_preguntas: 'hace más de una pregunta o le pide agendar cuando preguntó otra cosa',
  inventa: 'afirma algo que no sale de la conversación ni de la información del negocio',
};

export function correccionDelValidador(v: Veredicto): string {
  const porque = v.motivos.map((m) => MOTIVO_EN_PALABRAS[m]).join('; ') || 'no pasó la revisión';
  const detalle = v.explicacion ? ` (${v.explicacion.replace(/[«»"]/g, '')})` : '';
  return `Revisión automática: tu respuesta anterior no se envió porque ${porque}${detalle}. Escribe de nuevo, desde cero, tu respuesta a su último mensaje, sin eso. No menciones esta revisión ni digas «entendido»: escribe solo el texto para ella.`;
}

/*
 * ─── S2b: el puente al AGENTE REVISOR para el camino actual ──────────────────────────────────────────────────────────
 */

/** Interruptor `AGENTE_REVISOR` (S2b): con `AGENTE_VALIDADOR=encendido`, el revisor sustituye al validador C4. */
export type ModoRevisor = 'apagado' | 'encendido';

/** S2b: el modo del revisor desde el entorno. Por defecto apagado (todo como antes); un valor raro lanza al arrancar. Pura. */
export function configuracionRevisor(entorno: Readonly<Record<string, string | undefined>>): { modo: ModoRevisor } {
  const crudo = (entorno['AGENTE_REVISOR'] ?? '').trim().toLowerCase();
  if (!crudo) return { modo: 'apagado' };
  if (crudo !== 'apagado' && crudo !== 'encendido') throw new Error(`AGENTE_REVISOR debe ser «apagado» o «encendido» (llegó «${crudo.slice(0, 40)}»).`);
  return { modo: crudo };
}

/** Los datos validados de la agenda (`DatosValidados`) como los ve el revisor. Pura. */
export function datosDeLaAgenda(d: DatosValidados | null | undefined): DatosCita | null {
  if (!d) return null;
  return {
    nombre: d.nombres,
    apellido: d.apellidos,
    tipoDocumento: d.tipoDocumento,
    numeroDocumento: d.numeroDocumento,
    edad: d.edad,
    horario: d.eleccion,
    servicio: d.servicio,
  };
}

/** Lo que falta según el validador C4 («nombre completo», «día»…) en requisitos del revisor. */
const REQUISITOS_DE_FALTA: Readonly<Record<string, RequisitoConfirmar[]>> = {
  'nombre completo': ['nombre', 'apellido'],
  'tipo y número de documento': ['documento'],
  edad: ['edad'],
  'fecha de nacimiento': ['edad'],
  servicio: ['servicio'],
  'día': ['horario'],
  hora: ['horario'],
};

/** El estado del validador C4 como estado del revisor. Pura. */
export function estadoRevisorDesdeValidador(e: EstadoValidador, paraQuien: EstadoRevisor['paraQuien'] = 'no_se_sabe'): EstadoRevisor {
  return {
    cita: e.agenda,
    faltan: [...new Set(e.faltan.flatMap((f) => REQUISITOS_DE_FALTA[f] ?? []))],
    horariosOfrecidos: e.ofrecidas,
    quienConfirma: e.quienConfirma,
    pasaAPersona: e.pasaAPersona,
    paraQuien,
  };
}

/** Lo que devolvieron las herramientas en los mensajes del turno (cada `tool` con el nombre de su llamada). Pura. */
export function herramientasDeLosMensajes(mensajes: readonly MensajeModelo[]): ResultadoHerramienta[] {
  const nombres = new Map<string, string>();
  for (const m of mensajes) for (const l of m.tool_calls ?? []) nombres.set(l.id, l.function.name);
  return mensajes
    .filter((m) => m.role === 'tool' && typeof m.content === 'string' && m.content.trim())
    .map((m) => ({ nombre: nombres.get(m.tool_call_id ?? '') ?? 'herramienta', resultado: m.content as string }));
}

/** Las piezas del camino actual con las que se arma la entrada del revisor. */
export interface PiezasCaminoActual {
  /** El historial del modelo (ya seudonimizado, con marcadores sin número): los tramos anteriores. */
  historial: readonly { rol: 'user' | 'assistant'; texto: string }[];
  /**
   * El tramo actual: lo que la persona escribió desde la última respuesta, en orden (sin lo ya respondido: la ráfaga de
   * Redis trae también mensajes de turnos anteriores, captura hallazgo 7).
   */
  tramoActual: readonly string[];
  mensajesNuevos?: readonly MensajeNuevo[];
  candidata: string;
  escalar?: boolean;
  estado: EstadoValidador;
  datosAntes?: DatosValidados | null;
  datosDelTurno?: DatosValidados | null;
  /** Los mensajes del ciclo del turno, para sacar lo que devolvieron las herramientas. */
  mensajesModelo?: readonly MensajeModelo[];
  informacionNegocio?: readonly string[];
  nombresConocidos?: readonly (string | null | undefined)[];
  /**
   * El tramo actual trae los datos tal como los escribió (lo da `casos-turno.ts`). Sin él, el texto del turno llega sin
   * los datos del perfil (`textoSinElPerfil`) y el revisor no compara valor contra texto. Por defecto, `false`.
   */
  textoConDatos?: boolean;
}

/** S2b: la entrada del revisor con lo que ya tiene el camino actual. Pura. */
export function entradaRevisorDelCaminoActual(p: PiezasCaminoActual): EntradaRevisor {
  const conversacion: MensajeConversacion[] = p.historial.map((h) => ({ rol: h.rol === 'assistant' ? 'agente' : 'persona', texto: h.texto }));
  // Lo que ya está al final del historial como de la persona no se repite en el tramo actual.
  const finales = new Set<string>();
  for (let i = conversacion.length - 1; i >= 0 && conversacion[i]!.rol === 'persona'; i -= 1) finales.add(conversacion[i]!.texto.trim());
  for (const t of p.tramoActual) if (t.trim() && !finales.has(t.trim())) conversacion.push({ rol: 'persona', texto: t });
  for (const n of p.mensajesNuevos ?? []) conversacion.push({ rol: 'persona', texto: n.texto, ...(n.id !== undefined ? { id: n.id } : {}) });
  const datosDe = p.datosDelTurno?.datosDe ?? p.datosAntes?.datosDe;
  return {
    conversacion,
    candidata: p.candidata,
    candidataPasaAPersona: p.escalar === true,
    datosDelTurno: datosDeLaAgenda(p.datosDelTurno),
    datosAntes: datosDeLaAgenda(p.datosAntes),
    estado: estadoRevisorDesdeValidador(p.estado, datosDe === 'ella' ? 'ella' : datosDe === 'otra_persona' ? 'otra_persona' : 'no_se_sabe'),
    herramientas: herramientasDeLosMensajes(p.mensajesModelo ?? []),
    informacionNegocio: p.informacionNegocio ?? [],
    nombresConocidos: p.nombresConocidos ?? [],
    textoConDatos: p.textoConDatos === true,
  };
}

/** El aviso al agente principal cuando llegaron mensajes nuevos (ya seudonimizados por quien llama). */
export function avisoDeMensajesNuevos(textos: readonly string[]): string {
  return [
    'Mientras escribías tu respuesta, ella envió estos mensajes nuevos (tu respuesta anterior NO se envió):',
    ...textos.map((t) => `- ${t}`),
    'Escribe de nuevo, desde cero, una sola respuesta a TODOS sus mensajes desde tu última respuesta, incluidos estos. No menciones esta revisión: escribe solo el texto para ella.',
  ].join('\n');
}

/** Lo que necesita `revisarConBucle` del camino que lo llama. */
export interface CaminoConRevisor<C> {
  /** La candidata ya generada (el primer intento del ciclo). */
  primera: C;
  /** Regenera con un mensaje de SISTEMA (la corrección o el aviso de mensajes nuevos); `null` si lo regenerado no pasa las guardas. */
  regenerar: (instruccion: string, intento: Intento) => Promise<C | null>;
  /** La entrada del revisor para una candidata (con el tramo ampliado si llegaron mensajes nuevos). */
  entrada: (candidata: C, intento: Intento) => EntradaRevisor;
  /** Lo nuevo, ya seudonimizado para el agente principal (nunca en claro al modelo que conversa). */
  paraElAgente: (texto: string) => string;
  modelo: PuertoModelo;
  plazoTurno: AbortSignal;
  plazoRevisorMs: number;
  respuestaSegura: OpcionesBucle<C>['respuestaSegura'];
  comoApagado: OpcionesBucle<C>['comoApagado'];
  mensajesNuevos?: OpcionesBucle<C>['mensajesNuevos'];
  /** Cada veredicto (para la traza; sin datos en claro). */
  alVeredicto?: (v: VeredictoRevisor | null) => void;
}

/**
 * S2b: el bucle del revisor para el camino actual (y para el cerebro, con su propio `regenerar`): la primera candidata,
 * revisar, corregir (máximo 2), respuesta segura; regenera si llegaron mensajes nuevos. Nunca lanza.
 */
export function revisarConBucle<C>(c: CaminoConRevisor<C>): Promise<ResultadoBucle<C>> {
  return bucleDeRevision<C>(
    async (intento) => {
      if (intento.motivo === 'primera') return c.primera;
      if (c.plazoTurno.aborted) return null;
      if (intento.motivo === 'correccion' && intento.veredicto) return c.regenerar(correccionParaElAgente(intento.veredicto), intento);
      return c.regenerar(avisoDeMensajesNuevos(intento.mensajesNuevos.map((m) => c.paraElAgente(m.texto))), intento);
    },
    async (candidata, intento) => {
      const plazo = AbortSignal.any([c.plazoTurno, AbortSignal.timeout(c.plazoRevisorMs)]);
      const v = await revisarAntesDeEnviar(c.entrada(candidata, intento), c.modelo, plazo);
      c.alVeredicto?.(v);
      return v;
    },
    {
      respuestaSegura: c.respuestaSegura,
      comoApagado: c.comoApagado,
      plazo: c.plazoTurno,
      ...(c.mensajesNuevos ? { mensajesNuevos: c.mensajesNuevos } : {}),
    },
  );
}
