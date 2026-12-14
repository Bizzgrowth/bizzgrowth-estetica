import type { ProveedorLlm } from './casos-agente';

/**
 * los modelos que el panel ofrece para cada proveedor del agente.
 *
 * El agente pide el modelo elegido a la pasarela por su ruta comodín (`modelo-<proveedor>/<id>`,
 * `ops/compose/prod/litellm/config.yaml`), con la clave y los parámetros fijos de ese proveedor en la pasarela. Por eso un
 * modelo solo entra aquí si:
 *  · llama herramientas (tool calling) por la API compatible con OpenAI: el agente las usa en cada turno; uno con
 *    `herramientas: false` se lista para dejar constancia, pero **no se ofrece** ni se acepta;
 *  · acepta los parámetros que la pasarela le pone a su proveedor (DeepSeek: sin pensamiento; Anthropic:
 *    `LLM_PENSAMIENTO_ANTHROPIC`; OpenAI y Gemini: su esfuerzo de razonamiento);
 *  · su identificador sale de una fuente citada, no de memoria.
 * Hoy son los cuatro modelos por defecto de la pasarela (`ops/compose/prod/llm.yml`), cada uno con la fuente que ya
 * citaba `ops/compose/prod/litellm/config.yaml`. Añadir uno es una línea aquí con su fuente: el agente y la
 * pasarela no cambian. Sin modelo elegido, el agente usa el alias de la pasarela (el modelo de su `.env`).
 */
export interface ModeloCatalogo {
  /** Lo que va después de `modelo-<proveedor>/` (el nombre del modelo en el proveedor, sin el prefijo de LiteLLM). */
  id: string;
  nombre: string;
  /** Llama herramientas por la API compatible con OpenAI. Sin esto no se ofrece. */
  herramientas: boolean;
  fuente: string;
}

export const CATALOGO_MODELOS: Readonly<Record<ProveedorLlm, readonly ModeloCatalogo[]>> = {
  deepseek: [
    {
      id: 'deepseek-flash',
      nombre: 'DeepSeek Flash',
      herramientas: true,
      fuente: 'Modelo de siempre del agente (LLM_MODELO_DEEPSEEK por defecto en ops/compose/prod/llm.yml), en producción con herramientas .',
    },
  ],
  anthropic: [
    {
      id: 'claude-haiku-5-5',
      nombre: 'Claude Haiku 5.5',
      herramientas: true,
      fuente: 'Skill claude-api, tabla «Current Models», y docs.litellm.ai/docs/providers/anthropic (ops/compose/prod/litellm/config.yaml).',
    },
  ],
  openai: [
    {
      id: 'gpt-6-luna',
      nombre: 'GPT-6 Luna',
      herramientas: true,
      fuente: 'developers.openai.com/api/docs/models/gpt-6-luna: llama herramientas por Chat Completions con reasoning_effort none, que pone la pasarela.',
    },
  ],
  gemini: [
    {
      id: 'gemini-3.6-flash',
      nombre: 'Gemini 3.6 Flash',
      herramientas: true,
      fuente: 'aistudio.google.com/docs/models (ops/compose/prod/litellm/config.yaml).',
    },
  ],
};

/** Los modelos que se ofrecen de un proveedor: solo los que llaman herramientas. Pura. */
export function modelosOfrecidos(
  proveedor: ProveedorLlm,
  catalogo: Readonly<Record<ProveedorLlm, readonly ModeloCatalogo[]>> = CATALOGO_MODELOS,
): ModeloCatalogo[] {
  return catalogo[proveedor].filter(m => m.herramientas);
}

/** ¿El proveedor admite herramientas con su modelo de la pasarela o con alguno del catálogo? Pura. */
export function proveedorConHerramientas(
  proveedor: ProveedorLlm,
  catalogo: Readonly<Record<ProveedorLlm, readonly ModeloCatalogo[]>> = CATALOGO_MODELOS,
): boolean {
  return modelosOfrecidos(proveedor, catalogo).length > 0;
}
