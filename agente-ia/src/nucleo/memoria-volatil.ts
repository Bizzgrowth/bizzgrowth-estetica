import { Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import { persistenciaDeRedis } from './configuracion';

/** Si la memoria volátil (ráfaga o historial) se puede usar, y por qué no. */
export interface EstadoVolatil {
  activa: boolean;
  motivo: string;
}

/** Rechaza si la promesa no termina en `ms`. */
async function conPlazo<T>(promesa: Promise<T>, ms: number): Promise<T> {
  let reloj: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promesa, new Promise<never>((_, rechazar) => (reloj = setTimeout(() => rechazar(new Error(`sin respuesta en ${ms} ms`)), ms)))]);
  } finally {
    clearTimeout(reloj);
  }
}

/**
 * Comprueba que el Redis de la ráfaga y del historial no guarda nada en disco
 *. Mientras no lo sabe, o si sí guarda, o si falta
 * `REDIS_VOLATIL_URL`, la memoria NO está activa: no se escribe ni se lee el
 * texto del cliente (el turno se decide con el mensaje suelto). Se vuelve a
 * comprobar cada vez que Redis se reconecta. El estado lo muestra `/salud`.
 */
export class ComprobadorVolatil {
  estado: EstadoVolatil;

  constructor(
    private readonly redis: Redis | null,
    private readonly nombre: string,
    private readonly log: Pick<Logger, 'error' | 'warn' | 'log'> = new Logger('MemoriaVolatil'),
  ) {
    if (!redis) {
      this.estado = { activa: false, motivo: 'falta REDIS_VOLATIL_URL' };
      log.error(`Falta REDIS_VOLATIL_URL: ${nombre} desactivada (no se escribe en el Redis de la cola, que tiene AOF).`);
      return;
    }
    this.estado = { activa: false, motivo: 'sin comprobar' };
    redis.on('ready', () => {
      void this.comprobar();
    });
  }

  /** `CONFIG GET appendonly` y `save`: activa solo si el Redis no guarda nada en disco. */
  async comprobar(): Promise<EstadoVolatil> {
    if (!this.redis) return this.estado;
    try {
      const [, appendonly] = ((await conPlazo(this.redis.config('GET', 'appendonly'), 2_000)) as string[]) ?? [];
      const [, save] = ((await conPlazo(this.redis.config('GET', 'save'), 2_000)) as string[]) ?? [];
      const hallazgos = persistenciaDeRedis(appendonly ?? null, save ?? null);
      this.estado = hallazgos.length
        ? { activa: false, motivo: `el Redis guarda en disco (${hallazgos.join(', ')})` }
        : { activa: true, motivo: 'Redis sin persistencia (appendonly=no, save vacío)' };
    } catch (error) {
      this.estado = { activa: false, motivo: `no se pudo comprobar la persistencia: ${String(error).slice(0, 120)}` };
    }
    if (this.estado.activa) this.log.log(`${this.nombre}: ${this.estado.motivo}.`);
    else this.log.error(`${this.nombre} desactivada: ${this.estado.motivo}.`);
    return this.estado;
  }
}
