import { ZONA_HORARIA } from '../zona';
import type { BaseDatos } from '../nucleo/base-datos';

/**
 * El tope diario de tokens del modelo (`LLM_TOKENS_DIA`, tabla `consumo_llm`) para la extracción de datos de la ficha
 * (`llm/extraer-datos.ts`): gasta del MISMO tope que los turnos y queda en la MISMA fila del día.
 *
 * Son, letra por letra, las sentencias de `AgenteLlm.reservar` y `AgenteLlm.liquidar` (`llm/agente-llm.ts`).
 * [VERIFICAR] que `AgenteLlm` llame a estas dos funciones y deje de tener su copia; no se hizo porque otro
 * editor trabajaba en `agente-llm.ts`. Mientras tanto, `test/extraer-datos.test.ts` falla si las dos copias se separan.
 * El tope PROPIO de la extracción (`LLM_TOKENS_DIA_EXTRACCION`) no vive aquí sino en `ExtractorDatos`, en memoria.
 */

/** Hoy en la ciudad del negocio, en SQL: el día de la fila de `consumo_llm`. */
const HOY = `(now() AT TIME ZONE '${ZONA_HORARIA}')::date`;

type Consulta = Pick<BaseDatos, 'query'>;

/**
 * Aparta tokens del tope diario, o nada si no caben: comprobar y apartar en una sola sentencia, para que dos llamadas a
 * la vez no pasen juntas por el último hueco. Devuelve el día apartado (para liquidar en ese mismo día aunque la llamada
 * cruce la medianoche) o `null` si el tope está alcanzado.
 */
export async function reservarTokens(db: Consulta, tokens: number, tope: number): Promise<string | null> {
  // (sin tope, por defecto): se aparta y se anota igual (para medir el consumo), pero nada corta.
  if (!Number.isFinite(tope)) {
    const libre = await db.query<{ dia: string }>(
      `INSERT INTO consumo_llm (dia, tokens_reservados) VALUES (${HOY}, $1)
       ON CONFLICT (dia) DO UPDATE SET tokens_reservados = consumo_llm.tokens_reservados + $1
       RETURNING dia::text AS dia`,
      [tokens],
    );
    return libre.rows[0]?.dia ?? null;
  }
  const fila = await db.query<{ dia: string }>(
    `INSERT INTO consumo_llm (dia, tokens_reservados) VALUES (${HOY}, $1)
     ON CONFLICT (dia) DO UPDATE SET tokens_reservados = consumo_llm.tokens_reservados + $1
       WHERE consumo_llm.tokens_entrada + consumo_llm.tokens_salida + consumo_llm.tokens_reservados + $1 <= $2
     RETURNING dia::text AS dia`,
    [tokens, tope],
  );
  return fila.rows[0]?.dia ?? null;
}

/** Libera lo apartado y suma lo gastado de verdad (cada petición al modelo cuenta). Lanza si la base falla. */
export async function liquidarTokens(db: Consulta, dia: string, reserva: number, llamadas: number, entrada: number, salida: number): Promise<void> {
  await db.query(
    `UPDATE consumo_llm SET tokens_reservados = greatest(tokens_reservados - $2, 0), llamadas = llamadas + $3,
       tokens_entrada = tokens_entrada + $4, tokens_salida = tokens_salida + $5
     WHERE dia = $1::date`,
    [dia, reserva, llamadas, entrada, salida],
  );
}

/**
 * R3-I (H-P de -r4/verificador-r4b.md): el tope PROPIO del validador (`AGENTE_VALIDADOR=sombra` o
 * `encendido`). Sus tokens contaban para `LLM_TOKENS_DIA` y, en sombra, le quitaban cupo a la conversación: al llegar al
 * tope había más turnos de respaldo. Ahora no apartan ni anotan tokens en `consumo_llm` (la fila de los turnos): llevan su
 * propia cuenta del día (en la ciudad del negocio), en memoria del proceso, con su tope `LLM_TOKENS_DIA_VALIDADOR` (un entero positivo)
 * o, sin ella o si no vale, el 25 % de `LLM_TOKENS_DIA`. Alcanzado, el validador no corre: equivale a «sin veredicto»
 * (sombra deja su marca; encendido sale como apagado). Como el tope propio de la extracción (`ExtractorDatos`).
 */
export const VARIABLE_TOPE_VALIDADOR = 'LLM_TOKENS_DIA_VALIDADOR';
export const FRACCION_TOPE_VALIDADOR = 0.25;
/** Lo que se aparta por cada llamada al validador (el JSON pedido es corto; la entrada, recortada). */
export const RESERVA_TOKENS_VALIDADOR = 6_000;

/** El tope del validador en tokens al día: `LLM_TOKENS_DIA_VALIDADOR` o el 25 % de `LLM_TOKENS_DIA`. `valido`: si la variable valía (o no estaba). Pura. */
export function topeValidador(entorno: Readonly<Record<string, string | undefined>>, tokensDia: number): { tope: number; valido: boolean } {
  const crudo = entorno[VARIABLE_TOPE_VALIDADOR]?.trim();
  if (crudo && /^\d+$/.test(crudo) && Number(crudo) > 0) return { tope: Number(crudo), valido: true };
  return { tope: Math.max(1, Math.floor(tokensDia * FRACCION_TOPE_VALIDADOR)), valido: !crudo };
}

/** El día del negocio de un instante. Pura. */
export function diaDelNegocio(ms: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: ZONA_HORARIA }).format(new Date(ms));
}

/**
 * R3-I (H-P): una cuenta diaria de tokens en memoria (vuelve a cero al cambiar el día del negocio): apartar antes de llamar,
 * liquidar con lo gastado de verdad después. Un proceso, sin base: si el agente se reinicia, la cuenta del día vuelve a cero.
 */
export class CuentaDiaria {
  private dia = '';
  private usados = 0;
  private reservados = 0;

  constructor(
    readonly tope: number,
    private readonly ahoraMs: () => number = () => Date.now(),
  ) {}

  /** Aparta `tokens` si caben en el tope de hoy; `false` si no (y no aparta nada). */
  reservar(tokens: number): boolean {
    this.alDia();
    if (this.usados + this.reservados + tokens > this.tope) return false;
    this.reservados += tokens;
    return true;
  }

  /** Libera lo apartado y suma lo gastado. */
  liquidar(reserva: number, gastados: number): void {
    this.alDia();
    this.reservados = Math.max(0, this.reservados - reserva);
    this.usados += Math.max(0, gastados);
  }

  /** Lo gastado hoy (para las pruebas y el registro). */
  gastadosHoy(): number {
    this.alDia();
    return this.usados;
  }

  private alDia(): void {
    const hoy = diaDelNegocio(this.ahoraMs());
    if (hoy !== this.dia) {
      this.dia = hoy;
      this.usados = 0;
      this.reservados = 0;
    }
  }
}
