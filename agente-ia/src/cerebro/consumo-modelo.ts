/*
 * ─── R6: el cerebro con herramientas y su revisor cuentan en el tope diario de tokens ──────────────────
 *
 * auditoria-r4/verificador-r6.md (H5): `consumo_llm` pasó de 187 a 189 llamadas en toda la prueba en vivo mientras el
 * cerebro hizo 367 (más hasta 3 del revisor por turno): `proveedor.ts` les pasaba el `PuertoModelo` tal cual y ninguna
 * llamada apartaba ni anotaba tokens. El tope de (`LLM_TOKENS_DIA`) dejaba de proteger.
 *
 * Ahora cada petición del cerebro y del revisor pasa por `ModeloConTopeDiario`: aparta tokens del MISMO tope y en la MISMA
 * fila del día que los turnos (`reservarTokens`, consumo.ts), llama al modelo y liquida lo gastado de verdad (una llamada
 * más en `llamadas`, sus tokens de entrada y de salida). Si el tope está alcanzado, no llama: lanza `TopeDiarioAlcanzado`,
 * y el cerebro responde `null` (el camino actual, que con el tope alcanzado deja la conversación a las personas) o,
 * en el revisor, «sin veredicto». Si la base no responde al apartar, tampoco llama (falla cerrado, como `AgenteLlm`).
 */
import type { BaseDatos } from '../nucleo/base-datos';
import { liquidarTokens, reservarTokens } from '../llm/consumo';
import type { Herramienta, MensajeModelo, OpcionesModelo, PuertoModelo, RespuestaModelo } from '../llm/cliente';

/** Lo que se aparta por cada petición del cerebro o del revisor antes de llamar (se liquida con lo gastado de verdad). */
export const RESERVA_TOKENS_LLAMADA_CEREBRO = 12_000;

export class TopeDiarioAlcanzado extends Error {
  constructor() {
    super('tope diario de tokens alcanzado (LLM_TOKENS_DIA)');
  }
}

export class ModeloConTopeDiario implements PuertoModelo {
  constructor(
    private readonly modelo: PuertoModelo,
    private readonly db: Pick<BaseDatos, 'query'>,
    private readonly tope: number,
    private readonly opciones: { reserva?: number; log?: { warn(m: string): void } } = {},
  ) {}

  async completar(mensajes: MensajeModelo[], herramientas: Herramienta[], plazo: AbortSignal, opciones?: OpcionesModelo): Promise<RespuestaModelo> {
    const reserva = Math.max(1, Math.min(this.opciones.reserva ?? RESERVA_TOKENS_LLAMADA_CEREBRO, this.tope));
    const dia = await reservarTokens(this.db, reserva, this.tope);
    if (!dia) throw new TopeDiarioAlcanzado();
    let entrada = 0;
    let salida = 0;
    try {
      const r = await this.modelo.completar(mensajes, herramientas, plazo, opciones);
      entrada = r.tokensEntrada;
      salida = r.tokensSalida;
      return r;
    } finally {
      // La petición cuenta en cuanto sale, aunque falle o venza el plazo.
      await liquidarTokens(this.db, dia, reserva, 1, entrada, salida).catch((error: unknown) => this.opciones.log?.warn(`No se pudo anotar el consumo del cerebro: ${String(error).slice(0, 160)}`));
    }
  }
}
