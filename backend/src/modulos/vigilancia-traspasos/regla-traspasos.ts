import type { MensajeChatwootLeido } from '../../integraciones/lector-chatwoot';
import { autorDe, estadoDeActividad } from '../crm/conversaciones-derivadas';
import { parametroNegocio } from '../interruptores/estado';

/**
 * La regla de la vigilancia de traspasos (, F-07 de REV-AG; decisión
 * del equipo, «Avisar a supervisión»). Funciones puras:
 * sin red, sin base, sin reloj.
 *
 * **Qué es un traspaso.** La nota privada con la que el agente de IA pasa la
 * conversación a personas. Es la única marca fiable de que la IA la soltó:
 * el agente la escribe ANTES de abrir la conversación y es obligatoria
 * (`avisar` y `pasarAPersonas` de `agente-ia/src/turnos/casos-turno.ts`); las
 * etiquetas, en cambio, son de mejor esfuerzo (si fallan, solo se avisa en el
 * registro del agente). Dos textos, medidos en el agente:
 *
 *  - `notaDeEscalado` (`agente-ia/src/turnos/decidir.ts`): «Agente de IA: paso
 *    esta conversación a una persona. Por qué: …»;
 *  - `avisarRechazo` (`casos-turno.ts`): «Agente de IA: … WhatsApp rechazó mi
 *    última respuesta … Paso la conversación a una persona.».
 *
 * La nota de la «marca en silencio» («Agente de IA (sigue atendiendo; …)») no
 * es un traspaso: la conversación sigue con la IA. Una prueba lee el código
 * del agente y falla si estos textos cambian.
 *
 * **Cuándo corre el reloj.** Desde el traspaso. Una respuesta pública de una
 * persona después del traspaso lo atiende; los mensajes del cliente no lo
 * mueven: un cliente que insiste no puede aplazar el aviso.
 *
 * **Quién es una persona.** Un mensaje saliente, público, de un usuario de
 * Chatwoot que no es técnico (`autorDe` de las conversaciones del CRM: ni el
 * agent bot, ni `CHATWOOT_USUARIOS_TECNICOS`, ni el usuario de
 * `CHATWOOT_TOKEN_ENVIO`, ni una cuenta técnica de correo `.invalid`). Una
 * nota privada nunca es una respuesta: el cliente no la ve.
 *
 * **Una sola vez por traspaso.** La marca es la propia nota del aviso en
 * Chatwoot (empieza por {@link PREFIJO_AVISO}): al releer los mensajes, una
 * nota de aviso posterior al traspaso dice que ya se avisó. No hay tabla: lo
 * que ya está en Chatwoot no se copia (menor huella posible).
 */

/** Freno del servidor. La enciende el negocio en Etiquetas › Listas de las asesoras (interruptor `aviso_traspasos`, 195). */
export const INTERRUPTOR_VIGILANCIA_TRASPASOS = 'CRM_VIGILANCIA_TRASPASOS';
/** Minutos sin respuesta de una persona antes de avisar (entero de 1 a 1440). */
export const VARIABLE_MINUTOS = 'CRM_VIGILANCIA_TRASPASOS_MINUTOS';
export const MINUTOS_POR_DEFECTO = 15;
export const MINUTOS_MAXIMOS = 24 * 60;

/** La etiqueta que ve la supervisión (la carpeta «Sin respuesta» de Chatwoot la filtra; la hace). */
export const ETIQUETA_SIN_RESPUESTA = 'sin-respuesta';

/**
 * Etiquetas que pone el agente al pasar a personas: `ETIQUETAS_DEL_AGENTE` de
 * `agente-ia/src/turnos/decidir.ts` sin `filtro-contenido`, que
 * marca y nunca pasa a una persona. Solo sirven para elegir qué
 * conversaciones releer; lo que decide es la nota del traspaso.
 */
export const ETIQUETAS_TRASPASO: ReadonlySet<string> = new Set([
  'consulta-negocio',
  'precio',
  'pide-humano',
  'pausa-agente',
  'revisar-agente',
  'revisar-seguridad',
  'escalado-agente',
  'agendar-asesoria',
  // la IA no pudo cerrar la cita y pasa a una asesora. `ia-agendando` NO: la IA sigue atendiendo.
  'agenda-asesora',
  'datos-personales',
  'queja',
  'riesgo-vital',
  'adjunto-sin-texto',
]);

/** Las dos frases con las que el agente pasa a personas (ver arriba). */
const FRASE_TRASPASO = /\bpaso (?:esta|la) conversaci[oó]n a una persona\b/i;

/** Comienzo fijo de la nota del aviso: es también la marca de «ya se avisó». */
export const PREFIJO_AVISO = 'Sin respuesta de una persona desde hace ';

/** El texto de la nota privada. Nada del cliente: solo los minutos. */
export function textoAviso(minutos: number): string {
  return `${PREFIJO_AVISO}${minutos} min: revisar. (Aviso automático del CRM para supervisión; el cliente no recibe nada.)`;
}

/** ¿Es este texto de una nota del agente un traspaso a personas? */
export function esTextoDeTraspaso(texto: string | null | undefined): boolean {
  return typeof texto === 'string' && FRASE_TRASPASO.test(texto);
}

/** La nota privada del agent bot que pasa la conversación a personas. */
export function esNotaDeTraspaso(m: MensajeChatwootLeido): boolean {
  return m.message_type === 1 && m.private === true && (m.sender?.type ?? '').toLowerCase() === 'agent_bot' && esTextoDeTraspaso(m.content);
}

/** Una respuesta que el cliente ve, escrita por una persona del equipo. */
export function esRespuestaDePersona(m: MensajeChatwootLeido, tecnicos: ReadonlySet<number>): boolean {
  return m.message_type === 1 && m.private !== true && autorDe(m, tecnicos) === 'asesora';
}

/** La nota del aviso (la del CRM): privada, de un usuario (no del bot) y con el prefijo fijo. */
export function esNotaDeAviso(m: MensajeChatwootLeido): boolean {
  return (
    m.message_type === 1 &&
    m.private === true &&
    (m.sender?.type ?? '').toLowerCase() !== 'agent_bot' &&
    typeof m.content === 'string' &&
    m.content.startsWith(PREFIJO_AVISO)
  );
}

/** Lo que se sabe de una conversación vigilada, leído mensaje a mensaje (idempotente por id). */
export interface Seguimiento {
  /** Último id de mensaje leído. */
  cursor: number;
  /** La lectura llegó al final (si no, la vuelta siguiente sigue y no se decide nada). */
  completo: boolean;
  /** Id de la nota de traspaso más reciente del agente. */
  traspasoId: number | null;
  /** Hora de esa nota (ms epoch). */
  traspasoEn: number | null;
  /** Primera respuesta de una persona posterior al traspaso (ms epoch). Null: nadie respondió. */
  respondidaEn: number | null;
  /** Id de la nota del aviso posterior al traspaso. Null: no se avisó. */
  avisoId: number | null;
  personaTrasCliente?: number | null;
}

export function seguimientoNuevo(): Seguimiento {
  return { cursor: 0, completo: false, traspasoId: null, traspasoEn: null, respondidaEn: null, avisoId: null };
}

/**
 * Suma los mensajes nuevos al seguimiento. Un traspaso nuevo empieza de cero
 * (otra vez sin respuesta y sin aviso). Un id ya visto no cuenta dos veces.
 * */
export function acumularMensajes(
  s: Seguimiento,
  mensajes: readonly MensajeChatwootLeido[],
  tecnicos: ReadonlySet<number>,
  completo: boolean,
): Seguimiento {
  const r: Seguimiento = { ...s, completo };
  for (const m of [...mensajes].sort((a, b) => a.id - b.id)) {
    if (m.id <= r.cursor) continue;
    r.cursor = m.id;
    // H3 («persona_respondio»): una persona que respondió tras el último mensaje del cliente y antes de la nota ya atiende el traspaso (A-VIG).
    if (m.message_type === 0) r.personaTrasCliente = null;
    else if (esRespuestaDePersona(m, tecnicos)) r.personaTrasCliente ??= m.created_at * 1000;
    if (esNotaDeTraspaso(m)) {
      r.traspasoId = m.id;
      r.traspasoEn = m.created_at * 1000;
      r.respondidaEn = r.personaTrasCliente ?? null;
      r.avisoId = null;
      continue;
    }
    if (r.traspasoId === null) continue;
    // Devuelta a la IA («pending») por una persona: el traspaso queda cerrado (A-VIG).
    if (esRespuestaDePersona(m, tecnicos) || estadoDeActividad(m) === 'pending') {
      r.respondidaEn ??= m.created_at * 1000;
    } else if (esNotaDeAviso(m)) {
      r.avisoId ??= m.id;
    }
  }
  return r;
}

/**
 * Los minutos del aviso: los que guardó el negocio junto al interruptor; sin ellos, `CRM_VIGILANCIA_TRASPASOS_MINUTOS`;
 * vacío o inválido, {@link MINUTOS_POR_DEFECTO} (y `valido: false` si la variable estaba escrita y no se entiende).
 */
export function minutosDe(entorno: NodeJS.ProcessEnv = process.env): { minutos: number; valido: boolean } {
  const { valor, valido } = parametroNegocio('aviso_traspasos', 'minutos', entorno);
  return { minutos: valor, valido };
}

/** ¿Se relee esta conversación? Abierta y con señal de traspaso, o con la etiqueta del aviso (para quitarla). */
export function hayQueVigilar(c: { estado: string; etiquetas: readonly string[]; notas: readonly { tipo: string; texto: string }[] }): boolean {
  if (c.etiquetas.includes(ETIQUETA_SIN_RESPUESTA)) return true;
  if (c.estado !== 'open') return false;
  return c.etiquetas.some(e => ETIQUETAS_TRASPASO.has(e)) || c.notas.some(n => n.tipo === 'agente' && esTextoDeTraspaso(n.texto));
}

export type Decision =
  | { tipo: 'avisar'; minutos: number }
  | { tipo: 'quitar' }
  | { tipo: 'nada' };

/**
 * Qué hacer con una conversación vigilada.
 *
 * - **Avisar**: abierta, con un traspaso que nadie respondió, sin aviso aún, y
 *   más de `minutos` desde el traspaso.
 * - **Quitar**: tiene `sin-respuesta` y una persona respondió después del
 *   traspaso (esté abierta o ya resuelta).
 */
export function decidir(
  c: { estado: string; etiquetas: readonly string[] },
  s: Seguimiento,
  ahora: number,
  minutos: number,
): Decision {
  if (!s.completo || s.traspasoId === null || s.traspasoEn === null) return { tipo: 'nada' };
  if (s.respondidaEn !== null) {
    return c.etiquetas.includes(ETIQUETA_SIN_RESPUESTA) ? { tipo: 'quitar' } : { tipo: 'nada' };
  }
  if (c.estado !== 'open' || s.avisoId !== null) return { tipo: 'nada' };
  const transcurridos = ahora - s.traspasoEn;
  if (transcurridos <= minutos * 60_000) return { tipo: 'nada' };
  return { tipo: 'avisar', minutos: Math.floor(transcurridos / 60_000) };
}
