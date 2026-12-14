/**
 * (latencia): el registro de tiempos por etapa de un turno.
 *
 * El equipo midió una mediana de 18,2 s por respuesta: unos 8 s son la espera intencional de la ráfaga y el resto lo
 * gasta el agente. Para saber DÓNDE, cada turno lleva un cronómetro en el almacén asíncrono (como `conOperacion`): todo lo
 * que corre dentro del turno (el contexto del CRM, el modelo, cada herramienta, el revisor, el envío) anota su etapa con
 * `medirEtapa`, sin pasar el cronómetro de mano en mano. Fuera de un turno, `medirEtapa` solo ejecuta.
 *
 * Lo que queda: un resumen por etapa (milisegundos y veces), una línea de log por turno y las marcas `t:<etapa>=<ms>` que
 * guardan la traza del turno. Sin datos del cliente: solo nombres de etapa y cifras.
 *
 * Puro salvo el almacén asíncrono y el reloj.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

/** Las etapas con nombre fijo (las herramientas se anotan como `herramienta:<nombre>`). */
export type Etapa =
  | 'espera_rafaga'
  | 'transcripcion'
  | 'vision'
  | 'decidir'
  | 'contexto_crm'
  | 'estado'
  | 'conocimiento'
  | 'horarios_adelantados'
  | 'modelo'
  | 'revisor'
  | 'comprobaciones_envio'
  | 'voz'
  | 'envio'
  | `herramienta:${string}`;

export interface MedidaEtapa {
  /** Suma de lo que tardó la etapa en el turno (si corrió en paralelo con otra, cada una suma lo suyo). */
  ms: number;
  /** Veces que corrió. */
  n: number;
}

export class Cronometro {
  readonly inicio: number;
  /** (transparencia): lo que las partes del turno dejan para su traza (sin datos en claro). */
  readonly notas: Record<string, unknown> = {};
  private readonly medidas = new Map<string, MedidaEtapa>();

  constructor(private readonly reloj: () => number = () => Date.now()) {
    this.inicio = reloj();
  }

  /** Anota `ms` en la etapa (una vez más). */
  anotar(etapa: Etapa, ms: number): void {
    const m = this.medidas.get(etapa) ?? { ms: 0, n: 0 };
    m.ms += Math.max(0, Math.round(ms));
    m.n += 1;
    this.medidas.set(etapa, m);
  }

  /** Corre `fn` y anota lo que tardó, también si lanza. */
  async medir<T>(etapa: Etapa, fn: () => Promise<T>): Promise<T> {
    const desde = this.reloj();
    try {
      return await fn();
    } finally {
      this.anotar(etapa, this.reloj() - desde);
    }
  }

  /** Milisegundos desde que empezó el turno. */
  get totalMs(): number {
    return Math.max(0, this.reloj() - this.inicio);
  }

  /** Las etapas, en el orden en que se anotaron por primera vez. */
  resumen(): Record<string, MedidaEtapa> {
    return Object.fromEntries([...this.medidas.entries()].map(([k, v]) => [k, { ...v }]));
  }
}

const almacen = new AsyncLocalStorage<Cronometro>();

/** Corre `fn` con el cronómetro del turno: todo lo que llame (y espere) dentro lo ve con `cronometroDelTurno`. */
export function conCronometro<T>(cronometro: Cronometro, fn: () => T): T {
  return almacen.run(cronometro, fn);
}

/** El cronómetro del turno que está corriendo, o `null` fuera de un turno. */
export function cronometroDelTurno(): Cronometro | null {
  return almacen.getStore() ?? null;
}

/** Mide `fn` en la etapa del turno en curso; fuera de un turno, solo la corre. */
export function medirEtapa<T>(etapa: Etapa, fn: () => Promise<T>): Promise<T> {
  const c = cronometroDelTurno();
  return c ? c.medir(etapa, fn) : fn();
}

/** Las marcas del turno con sus tiempos: `t:modelo=2340` (y `t:modelo=2340/2` si corrió varias veces), más `t:total`. Pura. */
export function marcasDeTiempos(resumen: Record<string, MedidaEtapa>, totalMs: number | null = null): string[] {
  const marcas = Object.entries(resumen).map(([etapa, m]) => `t:${etapa}=${m.ms}${m.n > 1 ? `/${m.n}` : ''}`);
  return totalMs === null ? marcas : [...marcas, `t:total=${Math.round(totalMs)}`];
}

/** La línea de log de un turno, sin datos del cliente. Pura. */
export function lineaDeTiempos(resumen: Record<string, MedidaEtapa>, totalMs: number): string {
  const partes = Object.entries(resumen).map(([etapa, m]) => `${etapa}=${m.ms}ms${m.n > 1 ? `×${m.n}` : ''}`);
  return `total=${Math.round(totalMs)}ms${partes.length ? ` · ${partes.join(' · ')}` : ''}`;
}
