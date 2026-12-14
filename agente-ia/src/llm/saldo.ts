/**
 * el agente atiende 24/7; ningún tope DIARIO de tokens puede dejarlo sin el
 * modelo. Dos piezas, con su configuración en UN solo sitio (`configuracionConsumo`), el entorno como respaldo y lista para
 * conectarse a la sección «Modelo y protección» del módulo IA del CRM (campos nuevos `tokensDia`, `saldoUmbralUsd`,
 * `saldoCadaMin` y `saldoAvisoConversacion`):
 *
 *  1. `LLM_TOKENS_DIA`: «sin_tope» (POR DEFECTO) o un entero positivo. Con «sin_tope» nada corta el modelo por consumo
 *     diario (el turno, el cerebro, su revisor, el validador y la extracción); el consumo se sigue anotando para medirlo.
 *     Con un número, corta como antes. Los topes por conversación y por contacto contra el abuso (`ABUSO_*`) no cambian:
 *     frenan a quien abusa sin cortar el servicio a los demás.
 *  2. La alerta de saldo: cada `LLM_SALDO_CADA_MIN` minutos (60 por defecto; 0 la apaga) consulta el saldo del proveedor
 *     principal si tiene API para eso. DeepSeek: `GET /user/balance`, que el agente pide al GATEWAY (ruta de paso
 *     `/deepseek/user/balance` de LiteLLM, con la clave del gateway; la de DeepSeek la pone el gateway y el agente nunca la
 *     ve ni la imprime). Si el saldo baja de `LLM_SALDO_UMBRAL_USD` (5 por defecto), avisa: una nota privada en la
 *     conversación de Chatwoot de avisos (`LLM_SALDO_AVISO_CONVERSACION`, si está), una línea en el log y el estado en
 *     `/salud` y en el prompt interno. Sin saldo (sin API, error, sin red), el agente sigue: solo queda «sin consultar».
 *
 * Puro salvo `MonitorSaldo` (red, reloj y Chatwoot).
 */
import { Logger } from '@nestjs/common';

export const SIN_TOPE = Number.POSITIVE_INFINITY;
export const VALOR_SIN_TOPE = 'sin_tope';
/**
 * 2.14 /: tope diario por defecto. Consumo real (consumo_llm, solo cifras): máximo 7.183.280 tokens
 * y promedio de 5,3 millones del 16 al, con el cerebro nuevo. 20 millones es casi 3 veces el máximo:
 * no se alcanza con la atención normal y sí corta un bucle o un abuso que no frenen los topes por conversación.
 * «sin_tope» sigue disponible, pero hay que escribirlo.
 */
export const TOPE_TOKENS_DIA_POR_DEFECTO = 20_000_000;

export interface ConfiguracionSaldo {
  /** Cada cuántos minutos se consulta (0: nunca). */
  cadaMin: number;
  umbralUsd: number;
  /** La conversación de Chatwoot donde va la nota de aviso (`null`: solo el log y `/salud`). */
  avisoConversacion: string | null;
}

export interface ConfiguracionConsumo {
  /** Tokens al día; `SIN_TOPE` (Infinity) = sin tope. */
  tokensDia: number;
  saldo: ConfiguracionSaldo;
}

export const SALDO_POR_DEFECTO: Readonly<ConfiguracionSaldo> = Object.freeze({ cadaMin: 60, umbralUsd: 5, avisoConversacion: null });

/**
 * `LLM_TOKENS_DIA`: vacío → `TOPE_TOKENS_DIA_POR_DEFECTO` (2.14 /; antes, sin tope); «sin_tope» → sin tope; un
 * entero positivo → ese tope. Otro valor hace fallar el arranque (un error de escritura no puede dejar al agente sin
 * modelo ni con un tope que nadie pidió). Pura.
 */
export function topeTokensDia(crudo: string | undefined): number {
  const t = (crudo ?? '').trim().toLowerCase();
  if (!t) return TOPE_TOKENS_DIA_POR_DEFECTO;
  if (t === VALOR_SIN_TOPE || t === 'sin tope') return SIN_TOPE;
  if (/^\d+$/.test(t) && Number(t) >= 1 && Number.isSafeInteger(Number(t))) return Number(t);
  throw new Error(`LLM_TOKENS_DIA debe ser «${VALOR_SIN_TOPE}» o un entero positivo, no «${t.slice(0, 20)}».`);
}

/** El tope para mostrar: «sin_tope» o el número. Pura. */
export function topeVisible(tokensDia: number): string {
  return Number.isFinite(tokensDia) ? String(tokensDia) : VALOR_SIN_TOPE;
}

/** La configuración del consumo y del saldo desde el entorno (valores raros: el de por defecto y un aviso). Pura salvo `avisar`. */
export function configuracionConsumo(entorno: Readonly<Record<string, string | undefined>>, avisar: (t: string) => void = () => undefined): ConfiguracionConsumo {
  const numero = (nombre: string, porDefecto: number, min: number, max: number): number => {
    const t = (entorno[nombre] ?? '').trim().replace(',', '.');
    if (!t) return porDefecto;
    const n = Number(t);
    if (Number.isFinite(n) && n >= min && n <= max) return n;
    avisar(`${nombre} debe ser un número de ${min} a ${max}: se usa ${porDefecto}.`);
    return porDefecto;
  };
  const conversacion = (entorno['LLM_SALDO_AVISO_CONVERSACION'] ?? '').trim();
  if (conversacion) avisar('LLM_SALDO_AVISO_CONVERSACION se ignora: el aviso de saldo va solo al log, a /salud y al monitoreo, nunca a Chatwoot.');
  return {
    tokensDia: topeTokensDia(entorno['LLM_TOKENS_DIA']),
    saldo: {
      cadaMin: Math.trunc(numero('LLM_SALDO_CADA_MIN', SALDO_POR_DEFECTO.cadaMin, 0, 1_440)),
      umbralUsd: numero('LLM_SALDO_UMBRAL_USD', SALDO_POR_DEFECTO.umbralUsd, 0, 100_000),
      avisoConversacion: null,
    },
  };
}

/** El saldo en USD de la respuesta de DeepSeek (`/user/balance`), o `null`. Pura. */
export function saldoDeDeepseek(cuerpo: unknown): number | null {
  const infos = (cuerpo as { balance_infos?: unknown } | null)?.balance_infos;
  if (!Array.isArray(infos)) return null;
  const usd = infos.find((x) => (x as { currency?: unknown })?.currency === 'USD') as { total_balance?: unknown } | undefined;
  const n = Number(usd?.total_balance);
  return Number.isFinite(n) ? n : null;
}

export interface EstadoSaldo {
  proveedor: string;
  saldoUsd: number | null;
  umbralUsd: number;
  /** El saldo está por debajo del umbral. */
  bajo: boolean;
  consultadoEn: string | null;
  /** Por qué no hay saldo («sin API para este proveedor», «error HTTP 401»…), sin detalles de la petición. */
  motivo: string | null;
  avisadoEn: string | null;
}

/** Lo que el monitor necesita de Chatwoot. */
export interface NotaChatwoot {
  nota(conversacionId: string, texto: string): Promise<void>;
}

/** Consulta el saldo, guarda el estado y avisa al bajar del umbral (un aviso cada 24 h mientras siga bajo). Nunca lanza. */
export class MonitorSaldo {
  private estadoActual: EstadoSaldo;
  private reloj: ReturnType<typeof setInterval> | null = null;
  pedir: typeof fetch = (url, init) => fetch(url, init);
  ahora: () => number = () => Date.now();

  constructor(
    private readonly config: ConfiguracionSaldo,
    private readonly gateway: { url: string | null; clave: string | null; proveedor: string },
    private readonly chatwoot: NotaChatwoot | null,
    private readonly log: Pick<Logger, 'warn' | 'log'> = new Logger('Saldo'),
  ) {
    this.estadoActual = { proveedor: gateway.proveedor, saldoUsd: null, umbralUsd: config.umbralUsd, bajo: false, consultadoEn: null, motivo: 'sin consultar', avisadoEn: null };
  }

  get estado(): EstadoSaldo {
    return { ...this.estadoActual };
  }

  /** Empieza a consultar cada `cadaMin` minutos (la primera, ya). No retiene el proceso. */
  iniciar(): void {
    if (this.config.cadaMin <= 0 || this.reloj) return;
    void this.consultar();
    this.reloj = setInterval(() => void this.consultar(), this.config.cadaMin * 60_000);
    this.reloj.unref?.();
  }

  detener(): void {
    if (this.reloj) clearInterval(this.reloj);
    this.reloj = null;
  }

  async consultar(): Promise<EstadoSaldo> {
    const ahora = new Date(this.ahora()).toISOString();
    let saldo: number | null = null;
    let motivo: string | null = null;
    try {
      if (this.gateway.proveedor !== 'deepseek') motivo = `sin API de saldo para ${this.gateway.proveedor}`;
      else if (!this.gateway.url || !this.gateway.clave) motivo = 'sin gateway configurado';
      else {
        const r = await this.pedir(`${this.gateway.url}/deepseek/user/balance`, { headers: { Authorization: `Bearer ${this.gateway.clave}`, Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
        if (!r.ok) motivo = `error HTTP ${r.status}`;
        else {
          saldo = saldoDeDeepseek(await r.json().catch(() => null));
          if (saldo === null) motivo = 'respuesta sin saldo en USD';
        }
      }
    } catch (error) {
      // Sin la URL ni la clave: solo el nombre del error.
      motivo = `sin respuesta (${String((error as Error)?.name ?? 'error').slice(0, 40)})`;
    }
    const bajo = saldo !== null && saldo < this.config.umbralUsd;
    this.estadoActual = { ...this.estadoActual, saldoUsd: saldo, bajo, consultadoEn: ahora, motivo };
    if (bajo) await this.avisar(saldo!);
    return this.estado;
  }

  private async avisar(saldo: number): Promise<void> {
    const ultimo = this.estadoActual.avisadoEn ? Date.parse(this.estadoActual.avisadoEn) : 0;
    if (this.ahora() - ultimo < 24 * 3_600_000) return;
    const texto = `Agente de IA: el saldo del proveedor del modelo (${this.gateway.proveedor}) es de USD ${saldo.toFixed(2)}, por debajo del umbral de USD ${this.config.umbralUsd.toFixed(2)}. Recargar para que el agente no se quede sin modelo.`;
    this.log.warn(texto);
    this.estadoActual.avisadoEn = new Date(this.ahora()).toISOString();
    // el saldo nunca se le muestra al negocio. El aviso va al log, a
    // /salud (interno) y, de ahí, al monitoreo por correo (sondear.py, negocio-saldo-ia). Ya no se deja nota en
    // Chatwoot aunque LLM_SALDO_AVISO_CONVERSACION esté puesta (en producción no lo estaba).
  }
}
