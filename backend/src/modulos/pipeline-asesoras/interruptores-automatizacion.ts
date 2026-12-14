import { Inject, Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  CLAVES_INTERRUPTOR_AUTOMATIZACION,
  VARIABLE_INTERRUPTOR_AUTOMATIZACION,
  resolverInterruptor,
  valorServidorInterruptor,
  type ClaveInterruptorAutomatizacion,
  type OrigenInterruptor,
  type ValorServidorInterruptor,
} from '../../comun/contratos';
import { BaseDatos } from '../../nucleo/base-datos';
import { Migrador } from '../../nucleo/migrador';

/**
 * Los interruptores de las automatizaciones del pipeline (migración 180): las reglas, las acciones al llegar a una
 * etapa y la colocación automática. Los enciende y apaga el negocio en Pipeline › Automatizaciones; la variable del
 * servidor de cada uno queda como freno de emergencia (`resolverInterruptor` en el contrato).
 *
 * Lo que decidió el CRM se guarda en `automatizacion_interruptores` y se tiene aquí en memoria para que los motores lo
 * miren sin ir a la base en cada vuelta: se relee al arrancar, cada {@link RELECTURA_INTERRUPTORES_MS} (así el worker
 * se entera de un cambio hecho en la API) y al instante en el proceso que lo cambia. Vale para la cuenta del negocio
 * (la activa más antigua), la misma que miran los motores.
 */

const decisiones = new Map<ClaveInterruptorAutomatizacion, boolean>();

/** Lo que decidió el CRM, o `null` si nunca se tocó. */
export function decisionCrm(clave: ClaveInterruptorAutomatizacion): boolean | null {
  return decisiones.has(clave) ? decisiones.get(clave)! : null;
}

/** Fija (o borra, con `null`) lo que decidió el CRM. Lo usan el servicio y las pruebas. */
export function fijarDecisionCrm(clave: ClaveInterruptorAutomatizacion, valor: boolean | null): void {
  if (valor === null) decisiones.delete(clave);
  else decisiones.set(clave, valor);
}

export interface EstadoInterruptor {
  servidor: ValorServidorInterruptor;
  encendido: boolean;
  editable: boolean;
  origen: OrigenInterruptor;
}

/** El estado de un interruptor: la variable del servidor y lo que decidió el CRM. */
export function estadoInterruptor(clave: ClaveInterruptorAutomatizacion, entorno: NodeJS.ProcessEnv = process.env): EstadoInterruptor {
  const servidor = valorServidorInterruptor(entorno[VARIABLE_INTERRUPTOR_AUTOMATIZACION[clave]], clave === 'pipeline_auto');
  return { servidor, ...resolverInterruptor(servidor, decisionCrm(clave)) };
}

export function interruptorEncendido(clave: ClaveInterruptorAutomatizacion, entorno: NodeJS.ProcessEnv = process.env): boolean {
  return estadoInterruptor(clave, entorno).encendido;
}

/** Cada cuánto se relee lo que decidió el CRM. */
export const RELECTURA_INTERRUPTORES_MS = 30_000;

@Injectable()
export class InterruptoresAutomatizacion implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('InterruptoresAutomatizacion');
  private temporizador: NodeJS.Timeout | null = null;

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Optional() @Inject(Migrador) private readonly migrador?: Pick<Migrador, 'listo'> | null,
  ) {}

  /** Al arrancar, la tabla puede no existir todavía (la crea el migrador a la vez): se relee a los pocos segundos. */
  async onModuleInit(): Promise<void> {
    await this.migrador?.listo.catch(() => undefined);
    await this.recargar();
    setTimeout(() => void this.recargar(), 5_000).unref?.();
    this.temporizador = setInterval(() => void this.recargar(), RELECTURA_INTERRUPTORES_MS);
    this.temporizador.unref?.();
  }

  onModuleDestroy(): void {
    if (this.temporizador) clearInterval(this.temporizador);
  }

  /** Relee lo que decidió el CRM para la cuenta del negocio. Si falla, se queda con lo que tenía. */
  async recargar(): Promise<void> {
    try {
      const r = await this.db.query<{ clave: ClaveInterruptorAutomatizacion; encendido: boolean }>(
        `SELECT i.clave, i.encendido FROM automatizacion_interruptores i
         WHERE i.cuenta_id = (SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en, id LIMIT 1)`,
      );
      for (const clave of CLAVES_INTERRUPTOR_AUTOMATIZACION) fijarDecisionCrm(clave, r.rows.find(f => f.clave === clave)?.encendido ?? null);
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code !== '42P01') this.log.warn(`No se pudieron leer los interruptores de las automatizaciones: ${(error as Error).message}`);
    }
  }
}
