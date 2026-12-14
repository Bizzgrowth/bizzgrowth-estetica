import { Injectable, Logger, Optional } from '@nestjs/common';
import { Configuracion } from '../nucleo/configuracion';
import { operacionDelTurno } from '../nucleo/operacion';
import { anotarModeloDelTurno } from '../transparencia/trazas';
import { ALIAS_DEEPSEEK_POR_DEFECTO, aliasDelModelo, aliasDelProveedor, PROVEEDOR_POR_DEFECTO, type Proveedor } from './proveedores';
import { clasificarFallo, ESPERA_SEG_POR_DEFECTO, EstadoProveedores, PAUSA_MIN_POR_DEFECTO, type MotivoFallo } from './selector-proveedor';

export interface MensajeModelo {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: LlamadaHerramienta[];
  tool_call_id?: string;
}
export interface LlamadaHerramienta {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}
export interface Herramienta {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}
export interface RespuestaModelo {
  mensaje: MensajeModelo;
  tokensEntrada: number;
  tokensSalida: number;
  /**
   * (F-09 de -r1/flujo.md): por qué terminó el modelo (`finish_reason` de la API compatible con
   * OpenAI: «stop», «length», «tool_calls»…). Con «length» el texto quedó cortado por `max_tokens` y quien llama lo trata
   * como un fallo (antes se enviaba a medias). Ausente en los modelos falsos de las pruebas: como «stop».
   */
  finishReason?: string | null;
}

/** Puerto del modelo: el ciclo del agente se prueba con uno falso. */
export interface PuertoModelo {
  /**
   * `plazo` es el del ciclo entero del turno (AgenteLlm), no el de esta
   * llamada: al vencer, la petición en curso se aborta.
   */
  completar(mensajes: MensajeModelo[], herramientas: Herramienta[], plazo: AbortSignal, opciones?: OpcionesModelo): Promise<RespuestaModelo>;
}
export const PUERTO_MODELO = Symbol('PUERTO_MODELO');

/**
 * `cerrar`: última vuelta del ciclo del turno (`tool_choice: none`). (extracción de datos de la ficha,
 * `llm/extraer-datos.ts`): `formatoJson` pide `response_format: {type: 'json_object'}` (DeepSeek, «JSON Output»,
 * api-docs.deepseek.com/guides/json_mode, consultada; LiteLLM v1.104.2 lo pasa a DeepSeek:
 * `OpenAIGPTConfig.get_supported_openai_params`, medido en el contenedor `llm-gateway` de vps2),
 * `maxTokens` y `temperatura` cambian los de siempre. Sin herramientas, la petición no lleva `tools` ni `tool_choice`.
 * Los turnos no pasan nada de esto: su petición es la misma de antes.
 */
export interface OpcionesModelo {
  cerrar?: boolean;
  formatoJson?: boolean;
  maxTokens?: number;
  temperatura?: number;
  /**
   * (latencia): un aviso del sistema que va como ÚLTIMO mensaje de esta petición y no queda en la
   * conversación de quien llama (el cerebro: con `response_format: json_object`, DeepSeek devolvía solo espacios sin él).
   */
  recordatorioFinal?: string;
}

/**
 * Sin modo pensamiento. En DeepSeek viene encendido por defecto y, con
 * herramientas, exige devolver `reasoning_content` en cada mensaje del
 * asistente o responde 400 (api-docs.deepseek.com/guides/thinking_mode,
 * consultada); este agente no lo guarda ni lo devuelve, y un
 * razonamiento largo gastaría `max_tokens` y el plazo del turno.
 *
 * Se apaga en los dos sitios, para que ninguno dependa del otro:
 *  · ops/compose/prod/litellm/config.yaml, `litellm_params.thinking` del
 *    modelo «agente»: vale para cualquier cliente del gateway;
 *  · aquí, en cada petición a DeepSeek (T3: solo a DeepSeek, `parametrosDelProveedor`).
 * Comprobado contra LiteLLM v1.104.2 (la imagen fijada en llm.yml):
 *  · litellm/llms/deepseek/chat/transformation.py:21-27 admite `thinking` y
 *    `reasoning_effort`; :54-56 pasa `{"type": "disabled"}` tal cual a
 *    DeepSeek; :214-225 y :313-315 solo rellenan `reasoning_content` si el
 *    pensamiento está explícitamente en `enabled`.
 *  · litellm/router.py:3666-3672 une los `litellm_params` del despliegue y
 *    luego los de la petición (estos ganan; aquí dicen lo mismo);
 *    :2418-2432 quita el `thinking` del despliegue si la petición trae
 *    `reasoning_effort`: por eso este cliente NO lo envía.
 *  · litellm/types/router.py:521-527 (`LiteLLM_Params`, extra="allow"):
 *    `thinking` en config.yaml se conserva.
 */
export const SIN_PENSAMIENTO = { type: 'disabled' } as const;

/**
 * T3: los parámetros PROPIOS de cada proveedor que el agente pone en la petición. Solo DeepSeek recibe
 * los suyos, los de siempre:
 * `thinking: {type: 'disabled'}` (arriba);
 *  · `temperature` (`LLM_TEMPERATURA`, 0.3 por defecto; 0 en la extracción, el validador, el revisor y las fotos).
 * Anthropic, OpenAI y Gemini no reciben ninguno de los dos, ni otro: lo que depende de su modelo lo fija el gateway en
 * su alias (ops/compose/prod/litellm/config.yaml, con variables propias), porque el modelo de cada alias se cambia en
 * el gateway sin tocar el agente y un parámetro de la petición ganaría al del gateway (router de LiteLLM, ver arriba).
 * Por qué ninguno de los dos va a los otros (documentación oficial, consultada):
 *  · Claude Haiku 5.5 y Sonnet 5.5 responden 400 a una `temperature` distinta de la por defecto, y Sonnet 5.5 a
 *    `thinking: {type: 'disabled'}` (skill claude-api, «Thinking & Effort»; platform.claude.com);
 *  · gpt-6-luna solo acepta otra temperatura con el razonamiento en `none`, y en Chat Completions solo llama
 *    herramientas con `reasoning_effort: none` (developers.openai.com/api/docs/models/gpt-6-luna): eso lo pone el
 *    gateway;
 *  · Gemini 3 controla el pensamiento con `thinking_level` (aistudio.google.com/docs/thinking); LiteLLM v1.104.2 lo
 *    traduce desde `reasoning_effort`, que pone el gateway, y para Gemini 3 avisa contra cambiar la temperatura
 *    (llms/vertex_ai/gemini/vertex_and_google_ai_studio_gemini.py:1097-1119).
 * Lo neutro (modelo, mensajes, herramientas, `tool_choice`, `max_tokens`, `response_format`) va a todos.
 */
export function parametrosDelProveedor(proveedor: Proveedor, temperatura: number): Record<string, unknown> {
  return proveedor === 'deepseek' ? { temperature: temperatura, thinking: SIN_PENSAMIENTO } : {};
}

/**
 * El alias del gateway de cada proveedor de la cadena: el principal del entorno usa `llm.modelo`; DeepSeek, `LLM_MODELO`;
 * los demás, `agente-<proveedor>` (también el que elige el panel del CRM).
 */
function aliasEnCadena(llm: Configuracion['llm'], proveedor: Proveedor, principal: Proveedor, modelos: Partial<Record<Proveedor, string>> = {}): string {
  // el modelo elegido en el CRM para ese proveedor va por la ruta comodín de la pasarela
  // (`modelo-<proveedor>/<modelo>`, ops/compose/prod/litellm/config.yaml); sin él, el alias de siempre.
  const elegido = modelos[proveedor];
  if (elegido) return aliasDelModelo(proveedor, elegido);
  if (proveedor === principal) return llm.modelo;
  return aliasDelProveedor(proveedor, llm.aliasDeepseek ?? ALIAS_DEEPSEEK_POR_DEFECTO);
}

/**
 * Modelo a través del gateway LiteLLM (ADR-005): API compatible con OpenAI.
 * El agente no conoce la clave de ningún proveedor; conoce la del gateway.
 *
 * T3: llama al alias del proveedor principal (`LLM_PROVEEDOR`, DeepSeek por defecto). Con `LLM_RESPALDO` (apagado por
 * defecto), si el principal falla (sin respuesta, HTTP no 2xx o sin mensaje) prueba el siguiente proveedor autorizado,
 * en orden, con los parámetros de ESE proveedor. Nunca pasa del plazo: la señal es la misma para toda la cadena, y si
 * el plazo venció no se intenta ningún otro (el turno sigue con el motor, como antes). El respaldo vive aquí y no en
 * el router del gateway por eso: el gateway no conoce el plazo del turno, y una petición pasada a otro proveedor
 * dentro del gateway llevaría los parámetros de DeepSeek (`thinking` disabled), que Claude Sonnet 5.5 rechaza.
 */
@Injectable()
export class ModeloLiteLlm implements PuertoModelo {
  private readonly log = new Logger('ModeloLiteLlm');
  /** circuito, rotación y eventos de las últimas 24 h. Uno por proceso (Nest), o uno por instancia (pruebas). */
  readonly estado: EstadoProveedores;

  constructor(
    private readonly configuracion: Configuracion,
    @Optional() estado?: EstadoProveedores,
  ) {
    this.estado = estado ?? new EstadoProveedores();
  }

  /**
   * el orden de esta llamada lo decide el selector (src/llm/selector-proveedor.ts) con la lista del turno: en
   * orden o rotando, sin los que están en pausa (salvo como último recurso) y empezando, dentro del turno, por el que ya
   * respondió. Un proveedor que falla por red, tiempo, 5xx, límite, saldo o clave queda en pausa los minutos del CRM. Si
   * fallan todos, el error del último: el turno sigue el camino de siempre (el mensaje seguro y una persona).
   */
  async completar(mensajes: MensajeModelo[], herramientas: Herramienta[], plazo: AbortSignal, opciones: OpcionesModelo = {}): Promise<RespuestaModelo> {
    const llm = this.configuracion.llm;
    if (!llm.url || !llm.clave) throw new Error('El modelo no está configurado.');
    const principal = llm.proveedor ?? PROVEEDOR_POR_DEFECTO;
    // Fase T (operación): dentro de un turno con la configuración del panel del CRM (`conOperacion`), su cadena (ya
    // filtrada por los autorizados de la configuración); fuera, la del entorno, como antes.
    const operacion = operacionDelTurno();
    const cadena: Proveedor[] = operacion ? [...operacion.cadena] : [principal, ...(llm.respaldo ?? []).filter((p) => p !== principal)];
    const orden = this.estado.ordenPara(operacion, cadena, operacion?.modo ?? 'orden', operacion?.pesos ?? null);
    if (!orden.length) {
      throw new ErrorProveedor(
        cadena.length ? 'todos los proveedores del modelo están en pausa por saldo o clave' : 'ningún proveedor del modelo autorizado en el CRM',
        cadena.length ? 'todos en pausa' : 'sin proveedor',
      );
    }
    const pausaMin = operacion?.pausaMin ?? PAUSA_MIN_POR_DEFECTO;
    const esperaMs = (operacion?.esperaSeg ?? ESPERA_SEG_POR_DEFECTO) * 1000;
    let ultimo: unknown;
    for (const [i, proveedor] of orden.entries()) {
      // Si hay a quién pasar (libre y sin haber fallado en este turno), no se espera al proveedor más que `esperaSeg`
      // (CRM): uno que tarda deja tiempo al siguiente dentro del plazo del turno. Si no, tiene todo lo que quede del plazo.
      const siguiente = orden[i + 1];
      const espera = siguiente && this.estado.puedeRelevar(operacion, siguiente) ? AbortSignal.timeout(esperaMs) : null;
      const senal = espera ? AbortSignal.any([plazo, espera]) : plazo;
      try {
        const respuesta = await this.llamar(proveedor, aliasEnCadena(llm, proveedor, principal, operacion?.modelos), mensajes, herramientas, senal, opciones);
        this.estado.respondio(operacion, proveedor, i > 0);
        return respuesta;
      } catch (error) {
        ultimo = error;
        // El plazo del turno venció: no es culpa del proveedor (sin pausa) y no se intenta ningún otro (como antes).
        if (plazo.aborted) throw error;
        const tardo = espera?.aborted === true;
        if (tardo) error = new ErrorProveedor(`el proveedor tardó más de ${esperaMs / 1000} s`, 'tardó', 'tiempo');
        this.estado.fallo(operacion, proveedor, error instanceof ErrorProveedor ? error.tipo : 'otro', pausaMin, tardo);
        if (!siguiente) throw error;
        // Sin el detalle del error: podría repetir parte de la petición.
        this.log.warn(`El proveedor ${proveedor} falló (${error instanceof ErrorProveedor ? error.motivo : 'error'}); respaldo con ${siguiente}.`);
      }
    }
    throw ultimo;
  }

  /**
   * «Probar» desde «Proveedores y claves» del CRM: una llamada mínima a ESE proveedor (el modelo elegido en el CRM o su
   * alias de siempre), por la misma pasarela y con la misma clave que usa una conversación. No toca el circuito ni el
   * reparto: un fallo aquí no pausa al proveedor. Sin datos de clientes. Nunca lanza.
   */
  async probar(proveedor: Proveedor, modelo: string | null, plazoMs = 20_000): Promise<{ ok: true; ms: number } | { ok: false; motivo: MotivoFallo; ms: number }> {
    const llm = this.configuracion.llm;
    const inicio = Date.now();
    if (!llm.url || !llm.clave) return { ok: false, motivo: 'otro', ms: 0 };
    const principal = llm.proveedor ?? PROVEEDOR_POR_DEFECTO;
    const alias = aliasEnCadena(llm, proveedor, principal, modelo ? { [proveedor]: modelo } : {});
    try {
      await this.llamar(proveedor, alias, [{ role: 'user', content: 'Responde solo: ok' }], [], AbortSignal.timeout(plazoMs), { maxTokens: 5 });
      return { ok: true, ms: Date.now() - inicio };
    } catch (error) {
      return { ok: false, motivo: error instanceof ErrorProveedor ? error.tipo : clasificarFallo({ error }), ms: Date.now() - inicio };
    }
  }

  private async llamar(
    proveedor: Proveedor,
    modelo: string,
    mensajes: MensajeModelo[],
    herramientas: Herramienta[],
    plazo: AbortSignal,
    opciones: OpcionesModelo,
  ): Promise<RespuestaModelo> {
    const { url, clave } = this.configuracion.llm;
    // IA28: la temperatura es configurable (`LLM_TEMPERATURA`) para medirla; por defecto la de siempre. T3: solo va a
    // DeepSeek, con su `thinking` (ver parametrosDelProveedor). Con DeepSeek, el cuerpo sale igual que antes de T3, en
    // el mismo orden (test/extraer-datos.test.ts lo fija).
    const { thinking, ...propios } = parametrosDelProveedor(proveedor, opciones.temperatura ?? this.configuracion.llm.temperatura ?? 0.3);
    let respuesta: Response;
    try {
      respuesta = await fetch(`${url}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${clave}` },
        body: JSON.stringify({
          model: modelo,
          messages: opciones.recordatorioFinal ? [...mensajes, { role: 'system', content: opciones.recordatorioFinal }] : mensajes,
          ...(herramientas.length
            ? {
                tools: herramientas,
                // IA28 (R2): en la última vuelta del ciclo, «none» obliga a cerrar con un texto (sin otra herramienta).
                tool_choice: opciones.cerrar ? 'none' : 'auto',
              }
            : {}),
          ...propios,
          max_tokens: opciones.maxTokens ?? 400,
          ...(opciones.formatoJson ? { response_format: { type: 'json_object' } } : {}),
          ...(thinking === undefined ? {} : { thinking }),
        }),
        signal: plazo,
      });
    } catch (error) {
      throw new ErrorProveedor(`modelo sin respuesta: ${String(error)}`, 'sin respuesta', clasificarFallo({ error }));
    }
    if (!respuesta.ok) {
      const cuerpo = await respuesta.text().catch(() => '');
      const detalle = cuerpo.slice(0, 200);
      // el tipo de falla (saldo, clave, límite…) sale del código y del texto del error (no solo del recorte).
      throw new ErrorProveedor(`el gateway del modelo respondió ${respuesta.status}: ${detalle}`, `HTTP ${respuesta.status}`, clasificarFallo({ estado: respuesta.status, texto: cuerpo.slice(0, 4_000) }));
    }
    const datos = (await respuesta.json()) as {
      model?: unknown;
      choices?: { message?: MensajeModelo; finish_reason?: string | null }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const mensaje = datos.choices?.[0]?.message;
    if (!mensaje) throw new ErrorProveedor('el modelo no devolvió mensaje', 'sin mensaje', 'otro');
    // (DEF-M2-07): para la traza del turno, el modelo que respondió (el alias pedido y el `model` que dijo el gateway).
    anotarModeloDelTurno({ proveedor, alias: modelo, id: typeof datos.model === 'string' ? datos.model : null });
    // (F-09): el motivo del final viaja con la respuesta.
    return { mensaje, tokensEntrada: datos.usage?.prompt_tokens ?? 0, tokensSalida: datos.usage?.completion_tokens ?? 0, finishReason: datos.choices?.[0]?.finish_reason ?? null };
  }
}

/** Un fallo de una llamada, con un motivo corto sin datos de la petición (para el registro del respaldo) y su tipo. */
export class ErrorProveedor extends Error {
  constructor(
    mensaje: string,
    readonly motivo: string,
    readonly tipo: MotivoFallo = 'otro',
  ) {
    super(mensaje);
  }
}
