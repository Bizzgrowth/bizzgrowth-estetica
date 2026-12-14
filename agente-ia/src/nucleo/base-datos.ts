import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { Configuracion } from './configuracion';

/** Pool de la base `agente`. Mismos límites que el CRM: fallar rápido, nunca colgarse. */
@Injectable()
export class BaseDatos implements OnModuleDestroy {
  readonly pool: Pool;

  constructor(configuracion: Configuracion) {
    this.pool = new Pool({
      connectionString: configuracion.databaseUrl,
      // Un cliente por turno en paralelo más 10 de margen (consultas sueltas, salud, trabajos), hasta 90: la base del
      // agente tiene max_connections=100 (AGENTE_TURNOS_PARALELOS, configuracion.ts). La transacción de decidir es corta
      // y el modelo redacta fuera de ella, así que casi nunca se usan todos a la vez.
      max: Math.min(90, Math.max(10, (configuracion.turnosParalelos ?? 40) + 10)),
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 30000,
      statement_timeout: 10000,
      query_timeout: 10000,
    });
    // Sin manejador, un corte de la base en un cliente inactivo tumbaría el proceso.
    this.pool.on('error', error => console.error('[BaseDatos] error en cliente inactivo:', error.message));
  }

  query<T extends QueryResultRow>(texto: string, params: unknown[] = []) {
    return this.pool.query<T>(texto, params);
  }

  /** Ejecuta `trabajo` en una transacción; si lanza, deshace todo. */
  async transaccion<T>(trabajo: (cliente: PoolClient) => Promise<T>): Promise<T> {
    const cliente = await this.pool.connect();
    try {
      await cliente.query('BEGIN');
      const resultado = await trabajo(cliente);
      await cliente.query('COMMIT');
      return resultado;
    } catch (error) {
      await cliente.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      cliente.release();
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
