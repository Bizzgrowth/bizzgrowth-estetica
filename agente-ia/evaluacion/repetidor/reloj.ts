/**
 * Paso 0: el reloj simulado del repetidor. La conversación se repite a la hora en que se grabó (R9: sábado
 * por la noche en la ciudad del negocio, con el lunes 16 festivo), porque el agente habla de «mañana», del horario de atención y de los
 * festivos. `Date.now()` y `new Date()` sin argumentos devuelven la hora simulada mientras está instalado; los plazos
 * (`setTimeout`, `AbortSignal.timeout`) siguen con el reloj real. Solo vive en el proceso del repetidor: `src/` no cambia.
 */
const DateReal = Date;

export interface RelojSimulado {
  ahora(): number;
  fijar(ms: number): void;
  desinstalar(): void;
}

export function instalarReloj(inicioMs: number): RelojSimulado {
  let actual = inicioMs;
  class DateSimulada extends DateReal {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(actual);
      else super(...(args as [string | number | Date]));
    }
    static override now(): number {
      return actual;
    }
  }
  (globalThis as { Date: DateConstructor }).Date = DateSimulada as unknown as DateConstructor;
  return {
    ahora: () => actual,
    fijar: (ms: number) => {
      actual = ms;
    },
    desinstalar: () => {
      (globalThis as { Date: DateConstructor }).Date = DateReal;
    },
  };
}
