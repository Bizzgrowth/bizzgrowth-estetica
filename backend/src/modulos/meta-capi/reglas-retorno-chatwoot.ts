import { interruptor } from '../../integraciones/chatwoot';
import {
  DIAS_MAX_EVENTO,
  ETIQUETA_CITA_AGENDADA,
  MOTIVO_APAGADO,
  MOTIVO_APAGADO_PANEL,
  MOTIVO_CONVERSACION_BORRADA,
  MOTIVO_LINEA_APAGADA,
  MOTIVO_LINEA_OFICIAL,
  MOTIVO_LINEA_QR,
  MOTIVO_PRUEBA_NO_EQUIPO,
  MOTIVO_PRUEBA_SIN_PAGINA,
  MOTIVO_RED_SIN_IA,
  MOTIVO_SIN_ANUNCIO,
  MOTIVO_SIN_CONTACTO,
  MOTIVO_SIN_LINEA,
  PREFIJO_CONFIG_PAGINA,
  PREFIJO_DUPLICADO,
  PREFIJO_FALTA_CONFIGURAR,
  PREFIJO_FUERA_DE_PLAZO,
  PREFIJO_PRUEBA_SIN,
  type ModoMetaCapi,
  modoMetaCapi,
} from './reglas-meta-capi';

/**
 * Retorno a Chatwoot del envío a Meta (del
 * ): las reglas puras. el
 * envío va a la página del negocio (`capi.php`), que contesta
 * «recibido» ANTES de llamar a Meta: `capi_ok` significa «entregado a la página
 * del negocio», no «Meta lo recibió» (eso queda en el registro de la página,
 * `ops/compose/prod/verificar-meta-pagina.sh`). `capi_duplicado` solo sale del
 * candado del CRM: la marca de la página no vuelve. Lo mismo que hace
 * `capi.php` con el lead (`CAPI_OK`, `CAPI_DUPLICADO`,
 * `CAPI_ERROR`), pero en la
 * conversación de Chatwoot y con etiquetas en minúsculas. Clasificar, decidir
 * el delta y redactar la nota es código, no un modelo.
 *
 * | `meta_capi_envios`                                         | Etiqueta         | Nota privada |
 * |------------------------------------------------------------|------------------|--------------|
 * | `enviado` a la página (HTTP 2xx, sin `events_received`) | `capi_ok` | no |
 * | `enviado` y `eventos_recibidos` ≥ 1 (antes) | `capi_ok` | no |
 * | `enviado` con `eventos_recibidos` 0, o sin dato ni HTTP 2xx  | `capi_error`     | sí           |
 * | `omitido` por el candado (051) y el envío ganador `enviado`  | `capi_duplicado` | no           |
 * | `omitido` por el candado y el ganador aún `pendiente`        | (se espera)      | —            |
 * | `omitido` por el candado y el ganador `fallido` u `omitido`  | `capi_error`     | sí           |
 * | `omitido`: sin teléfono ni correo, más de 7 días, falta configurar, otro motivo | `capi_error` | sí |
 * | `fallido` (configuración de la página, rechazo o sin intentos) | `capi_error`   | sí           |
 * | `omitido` con `CRM_META_CAPI` apagado (no se intentó)        | nada             | no           |
 * | `omitido` en prueba por un contacto que no es del equipo     | nada             | no           |
 * | `omitido` con el tope en prueba (no hay prueba en la página) | nada | no |
 * | `omitido` porque la conversación ya no existe                | nada (no hay dónde) | no        |
 * | `omitido` porque es de una línea por QR | nada | no |
 *
 * La etiqueta refleja el ÚLTIMO resultado (decisión del coordinador del
 * ): poner una `capi_*` quita las otras dos. Ninguna otra etiqueta
 * se nombra. La nota es por envío: lleva `Referencia: <event_id>` y es la
 * marca de que ya se dejó.
 */

export const ETIQUETA_CAPI_OK = 'capi_ok';
export const ETIQUETA_CAPI_DUPLICADO = 'capi_duplicado';
export const ETIQUETA_CAPI_ERROR = 'capi_error';
/** Las tres, para quien tenga que reconocerlas (el receptor no dispara nada con ellas: no son `cita-agendada`). */
export const ETIQUETAS_RETORNO_CAPI = [ETIQUETA_CAPI_OK, ETIQUETA_CAPI_DUPLICADO, ETIQUETA_CAPI_ERROR] as const;

export type ResultadoCapi = 'ok' | 'duplicado' | 'error';
export const ETIQUETA_DE_RESULTADO: Record<ResultadoCapi, string> = {
  ok: ETIQUETA_CAPI_OK,
  duplicado: ETIQUETA_CAPI_DUPLICADO,
  error: ETIQUETA_CAPI_ERROR,
};

/** Interruptor propio del retorno, con la convención del repo (`interruptor()`): solo `encendido` actúa. */
export const INTERRUPTOR_RETORNO_CAPI = 'CRM_META_CAPI_RETORNO';

/**
 * `encendido` solo si {@link INTERRUPTOR_RETORNO_CAPI} es `encendido` y
 * `CRM_META_CAPI` es `prueba` o `encendido`; vacía o `apagado`, `apagado`;
 * cualquier otro valor, `desconocido` (cuenta como apagado y se avisa): un
 * error de tecleo no pone a escribir en Chatwoot.
 */
export function retornoCapi(entorno: NodeJS.ProcessEnv = process.env): 'encendido' | 'apagado' | 'desconocido' {
  if (modoMetaCapi(entorno) === 'apagado') return 'apagado';
  const valor = interruptor(INTERRUPTOR_RETORNO_CAPI, entorno);
  if (valor === 'encendido') return 'encendido';
  if (valor === 'apagado') return 'apagado';
  return 'desconocido';
}

/** Lo que se lee de una fila terminada de `meta_capi_envios` (sin datos de la persona: no los hay). */
export interface EnvioTerminado {
  estado: string;
  ultimo_error: string | null;
  codigo_http: number | null;
  eventos_recibidos: number | null;
  fbtrace_id: string | null;
  intentos: number;
  event_id: string;
}

export interface Clasificacion {
  resultado: ResultadoCapi;
  /** Motivo en lenguaje llano para la nota (solo `error`). Sin token, teléfono, correo, hash ni cuerpo. */
  motivo: string | null;
}

/** Código de Meta que el ejecutor deja en `ultimo_error` («… (código 190) …»). Solo dígitos. */
function codigoMeta(error: string | null): number | null {
  const m = /\(código ([0-9]{1,9})\)/.exec(error ?? '');
  return m ? Number(m[1]) : null;
}

/** El motivo llano de un error de configuración (del CRM o de la página del negocio). */
export const MOTIVO_NOTA_CONFIGURACION = 'la conexión del CRM con la página del negocio no está configurada del todo (lo resuelve quien administra el CRM con el negocio)';

function veces(n: number): string {
  return n === 1 ? '1 intento' : `${n} intentos`;
}

/**
 * Qué resultado devuelve a Chatwoot un envío terminado, o `null` si no se
 * devuelve nada (apagado, prueba con un contacto que no es del equipo,
 * conversación borrada, o un estado que no es terminal).
 */
export function clasificarEnvio(fila: EnvioTerminado): Clasificacion | null {
  const error = fila.ultimo_error ?? '';
  const http = Number.isSafeInteger(Number(fila.codigo_http)) && fila.codigo_http !== null ? Number(fila.codigo_http) : null;
  const intentos = Number.isSafeInteger(Number(fila.intentos)) ? Number(fila.intentos) : 0;
  if (fila.estado === 'enviado') {
    const recibidos = fila.eventos_recibidos === null ? null : Number(fila.eventos_recibidos);
    if (recibidos !== null && Number.isSafeInteger(recibidos) && recibidos >= 1) return { resultado: 'ok', motivo: null };
    // la página contesta antes de llamar a Meta; un 2xx sin events_received es «entregado a la página».
    if (recibidos === null && http !== null && http >= 200 && http < 300) return { resultado: 'ok', motivo: null };
    return {
      resultado: 'error',
      motivo: `Meta respondió${http !== null ? ` HTTP ${http}` : ''} pero no confirmó haber recibido el evento (events_received: ${recibidos ?? 'sin dato'})`,
    };
  }
  if (fila.estado === 'omitido') {
    // lo que se apagó a propósito (la cuenta, la línea, una línea por QR de antes) no deja etiqueta ni nota.
    if (
      [MOTIVO_APAGADO, MOTIVO_APAGADO_PANEL, MOTIVO_SIN_ANUNCIO, MOTIVO_PRUEBA_NO_EQUIPO, MOTIVO_PRUEBA_SIN_PAGINA, MOTIVO_CONVERSACION_BORRADA, MOTIVO_LINEA_QR, MOTIVO_LINEA_OFICIAL, MOTIVO_RED_SIN_IA, MOTIVO_LINEA_APAGADA, MOTIVO_SIN_LINEA].includes(error)
    ) {
      return null;
    }
    // Provisional: el retorno mira el envío ganador antes de decidir (`resultadoDuplicado`).
    if (error.startsWith(PREFIJO_DUPLICADO)) return { resultado: 'duplicado', motivo: null };
    if (error === MOTIVO_SIN_CONTACTO) return { resultado: 'error', motivo: 'el contacto no tiene teléfono ni correo válidos ni en Chatwoot ni en la ficha del CRM' };
    if (error.startsWith(PREFIJO_FUERA_DE_PLAZO)) {
      return { resultado: 'error', motivo: `la etiqueta «${ETIQUETA_CITA_AGENDADA}» se puso hace más de ${DIAS_MAX_EVENTO} días y Meta ya no acepta ese evento` };
    }
    if (error.startsWith(PREFIJO_FALTA_CONFIGURAR) || error.startsWith(PREFIJO_PRUEBA_SIN)) return { resultado: 'error', motivo: MOTIVO_NOTA_CONFIGURACION };
    return { resultado: 'error', motivo: 'no se envió; el motivo técnico quedó registrado en el CRM' };
  }
  if (fila.estado === 'fallido') {
    // el destino es la página del negocio.
    if (error.startsWith(PREFIJO_CONFIG_PAGINA)) return { resultado: 'error', motivo: MOTIVO_NOTA_CONFIGURACION };
    if (http !== null && http >= 400 && http < 500 && http !== 429) {
      // Antes de el destino era Meta (con su código en el motivo).
      const codigo = codigoMeta(fila.ultimo_error);
      if (codigo !== null) return { resultado: 'error', motivo: `Meta rechazó el evento (HTTP ${http}, código de Meta ${codigo})` };
      return { resultado: 'error', motivo: `la página del negocio rechazó el aviso (HTTP ${http})` };
    }
    if (http !== null) return { resultado: 'error', motivo: `la página del negocio no respondió bien tras ${veces(intentos)} (última respuesta HTTP ${http})` };
    if (/chatwoot/i.test(error)) return { resultado: 'error', motivo: `el CRM no pudo leer este chat en Chatwoot tras ${veces(intentos)}` };
    if (/ficha del CRM/i.test(error)) return { resultado: 'error', motivo: `el CRM no pudo leer la ficha de esta persona tras ${veces(intentos)}` };
    return { resultado: 'error', motivo: `la página del negocio no respondió tras ${veces(intentos)}` };
  }
  return null;
}

/**
 * El `event_id` del envío que ganó el candado, sacado del motivo del
 * duplicado («… en otro envío (conversación N) …») y del `event_id` propio:
 * misma cuenta y mismo día (el candado es por día del negocio), otra
 * conversación. `null` si el motivo no trae la conversación.
 */
export function eventIdGanador(fila: Pick<EnvioTerminado, 'event_id' | 'ultimo_error'>): string | null {
  const otra = /\(conversación ([0-9]{1,10})\)/.exec(fila.ultimo_error ?? '');
  const propio = /^(cita-agendada-cw[0-9]+-c)[0-9]+(-[0-9]{8})$/.exec(fila.event_id);
  if (!otra || !propio) return null;
  return `${propio[1]}${otra[1]}${propio[2]}`;
}

export const MOTIVO_GANADOR_FALLO = 'otra conversación de la misma persona tenía el envío y falló';
export const MOTIVO_GANADOR_PERDIDO = 'otra conversación de la misma persona tenía el envío y el CRM no encuentra su resultado';

/**
 * Un duplicado según cómo terminó el envío que ganó el candado: `pendiente`,
 * se espera; `enviado`, `capi_duplicado`; `fallido` u `omitido`, `capi_error`
 * (no salió ninguno de los dos). Sin ganador encontrado, `capi_error`: no se
 * puede afirmar que la cita llegó a Meta.
 */
export function resultadoDuplicado(ganador: { estado: string } | null): Clasificacion | 'esperar' {
  if (ganador?.estado === 'pendiente') return 'esperar';
  if (ganador?.estado === 'enviado') return { resultado: 'duplicado', motivo: null };
  if (ganador) return { resultado: 'error', motivo: MOTIVO_GANADOR_FALLO };
  return { resultado: 'error', motivo: MOTIVO_GANADOR_PERDIDO };
}

/** Comienzo fijo de la nota: la reconoce quien la lea (como `PREFIJO_AVISO` de la vigilancia de traspasos). */
export const PREFIJO_NOTA_CAPI = 'Aviso automático del CRM (Meta): ';

/** Lo que identifica la nota de UN envío (la marca de idempotencia, medida en Chatwoot). */
export function referenciaNotaCapi(eventId: string): string {
  return `Referencia: ${eventId}.`;
}

/**
 * ¿Es este mensaje de Chatwoot la nota del retorno para este envío? Privada,
 * saliente (`message_type` 1 en la API, `outgoing` en los webhooks), con el
 * prefijo fijo y la referencia del `event_id`.
 */
export function esNotaCapiDe(mensaje: unknown, eventId: string): boolean {
  if (!mensaje || typeof mensaje !== 'object') return false;
  const m = mensaje as { private?: unknown; message_type?: unknown; content?: unknown };
  return (
    m.private === true &&
    (m.message_type === 1 || m.message_type === 'outgoing') &&
    typeof m.content === 'string' &&
    m.content.startsWith(PREFIJO_NOTA_CAPI) &&
    m.content.includes(referenciaNotaCapi(eventId))
  );
}

/**
 * El texto de la nota privada de un `capi_error`. Solo el motivo llano, el
 * código HTTP y el de Meta (van en el motivo), el `fbtrace_id` y el
 * `event_id` (cuenta + conversación + día: sin datos de la persona). Nunca el
 * token, el teléfono, el correo, un hash ni el cuerpo enviado o recibido.
 */
export function textoNotaCapi(fila: Pick<EnvioTerminado, 'fbtrace_id' | 'event_id'>, motivo: string): string {
  const traza = typeof fila.fbtrace_id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(fila.fbtrace_id) ? ` fbtrace_id: ${fila.fbtrace_id}.` : '';
  const referencia = /^[a-z0-9-]{1,100}$/.test(fila.event_id) ? ` ${referenciaNotaCapi(fila.event_id)}` : '';
  return `${PREFIJO_NOTA_CAPI}la cita agendada de este chat no quedó registrada en Meta. Motivo: ${motivo}.${traza}${referencia} (Nota interna; el cliente no la ve.)`;
}

/** ¿Ya está en Chatwoot la etiqueta que toca, y ninguna de las otras dos? (La nota se mide aparte.) */
export function retornoCumplido(resultado: ResultadoCapi, actuales: readonly string[]): boolean {
  const etiqueta = ETIQUETA_DE_RESULTADO[resultado];
  if (!actuales.includes(etiqueta)) return false;
  return !ETIQUETAS_RETORNO_CAPI.some(e => e !== etiqueta && actuales.includes(e));
}

/**
 * El cambio que se pide (`AdministracionChatwoot.cambiarEtiquetas`: quita y pone sin tocar las demás): pone
 * la del resultado y quita SIEMPRE las otras dos `capi_*` (la etiqueta refleja
 * el último resultado; si una anterior aún no se ve aplicada, igual se va, y
 * quitar una que no está no cambia nada). Nunca nombra una etiqueta ajena.
 */
export function deltaRetorno(resultado: ResultadoCapi): { quitar: string[]; poner: string[] } {
  const etiqueta = ETIQUETA_DE_RESULTADO[resultado];
  return { quitar: ETIQUETAS_RETORNO_CAPI.filter(e => e !== etiqueta), poner: [etiqueta] };
}

/**
 * ¿Se puede escribir en esta conversación? Con `CRM_META_CAPI` en prueba, o
 * con un envío encolado o enviado en prueba, SOLO si el contacto es del equipo
 * (`CRM_META_CAPI_PRUEBA_CONTACTOS`): a un cliente real nunca se le pone
 * etiqueta ni nota en prueba.
 */
export function contactoAdmitido(vigente: ModoMetaCapi, modoFila: string, contactoId: number, contactosPrueba: readonly number[]): boolean {
  if (vigente === 'apagado') return false;
  if (vigente === 'prueba' || modoFila !== 'encendido') return Number.isSafeInteger(contactoId) && contactoId > 0 && contactosPrueba.includes(contactoId);
  return true;
}
