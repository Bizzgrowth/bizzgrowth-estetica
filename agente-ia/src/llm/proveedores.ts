/**
 * T3 (PLAN-CONTEXTO fase T): proveedores del modelo intercambiables por configuración.
 *
 * El agente sigue hablando solo con el gateway LiteLLM (ADR-005); el gateway tiene un alias por proveedor
 * (ops/compose/prod/litellm/config.yaml):
 * deepseek → `agente` (o `LLM_MODELO`), el de siempre y el PRINCIPAL por defecto (
 * «por ahora principal deepseek»);
 *   · anthropic → `agente-anthropic`;
 *   · openai    → `agente-openai`;
 *   · gemini    → `agente-gemini`.
 * El modelo real de cada alias, y los parámetros que dependen del modelo (pensamiento, esfuerzo de razonamiento),
 * los fija el gateway con sus propias variables. Aquí solo se elige a cuál alias se llama:
 *   · `LLM_PROVEEDOR`: el principal (`deepseek` por defecto). Sin la variable, todo queda exactamente como antes.
 *   · `LLM_RESPALDO`: lista separada por comas de los proveedores autorizados a responder si el principal falla,
 *     en orden (p. ej. `anthropic,openai`). Vacía o ausente (por defecto): sin respaldo, como antes.
 * Un valor desconocido, repetido o el principal dentro del respaldo hacen fallar el arranque: un error de
 * escritura no puede dejar el agente con otro proveedor sin que nadie lo note.
 *
 * Pura: se prueba sin tocar `process.env`.
 */

export const PROVEEDORES = ['deepseek', 'anthropic', 'openai', 'gemini'] as const;
export type Proveedor = (typeof PROVEEDORES)[number];

/** El principal si nadie dice otra cosa. */
export const PROVEEDOR_POR_DEFECTO: Proveedor = 'deepseek';
/** El alias de DeepSeek en el gateway si `LLM_MODELO` no está (el de siempre). */
export const ALIAS_DEEPSEEK_POR_DEFECTO = 'agente';

export interface ConfiguracionProveedores {
  /** El que responde siempre que funcione. */
  proveedor: Proveedor;
  /** Los que pueden responder, en orden, si el anterior falla. Vacío: sin respaldo. */
  respaldo: Proveedor[];
  /** El alias de DeepSeek en el gateway (`LLM_MODELO`, por compatibilidad; por defecto `agente`). */
  aliasDeepseek: string;
  /** El alias del principal: el que se ve en los registros, en /prompt y el que usa la lectura de fotos. */
  modelo: string;
}

function esProveedor(valor: string): valor is Proveedor {
  return (PROVEEDORES as readonly string[]).includes(valor);
}

function proveedorDe(valor: string, variable: string): Proveedor {
  const limpio = valor.trim().toLowerCase();
  if (!esProveedor(limpio)) throw new Error(`${variable} debe ser uno de ${PROVEEDORES.join(', ')}; no «${valor.trim().slice(0, 20)}».`);
  return limpio;
}

/** El alias del gateway para un proveedor. */
export function aliasDelProveedor(proveedor: Proveedor, aliasDeepseek: string = ALIAS_DEEPSEEK_POR_DEFECTO): string {
  return proveedor === 'deepseek' ? aliasDeepseek : `agente-${proveedor}`;
}

/**
 * el nombre que se pide a la pasarela para un modelo concreto de un proveedor, elegido en el CRM:
 * `modelo-<proveedor>/<modelo>`. La pasarela lo resuelve con su ruta comodín (`model_name: modelo-<proveedor>/*` →
 * `<prefijo de LiteLLM>/<modelo>`, con la clave y los parámetros del proveedor; ops/compose/prod/litellm/config.yaml).
 */
export function aliasDelModelo(proveedor: Proveedor, modelo: string): string {
  return `modelo-${proveedor}/${modelo}`;
}

/** `LLM_PROVEEDOR`, `LLM_RESPALDO` y `LLM_MODELO`. Lanza con un valor que no vale. */
export function configuracionProveedores(entorno: Record<string, string | undefined>): ConfiguracionProveedores {
  const crudo = (entorno['LLM_PROVEEDOR'] ?? '').trim();
  const proveedor = crudo ? proveedorDe(crudo, 'LLM_PROVEEDOR') : PROVEEDOR_POR_DEFECTO;
  const respaldo: Proveedor[] = [];
  for (const parte of (entorno['LLM_RESPALDO'] ?? '').split(',')) {
    if (!parte.trim()) continue;
    const p = proveedorDe(parte, 'LLM_RESPALDO');
    if (p === proveedor) throw new Error(`LLM_RESPALDO no puede incluir el proveedor principal (${p}).`);
    if (respaldo.includes(p)) throw new Error(`LLM_RESPALDO repite ${p}.`);
    respaldo.push(p);
  }
  const aliasDeepseek = (entorno['LLM_MODELO'] ?? '').trim() || ALIAS_DEEPSEEK_POR_DEFECTO;
  return { proveedor, respaldo, aliasDeepseek, modelo: aliasDelProveedor(proveedor, aliasDeepseek) };
}
