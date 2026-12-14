import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { Configuracion } from './configuracion';

@Injectable()
export class BaseDatos implements OnModuleDestroy {
  readonly pool: Pool;
  constructor(configuracion: Configuracion) {
    this.pool = new Pool({
      connectionString: configuracion.databaseUrl,

      // Los valores de serie de `pg` son para un script, no para un servicio
      // que recibe ráfagas. El peligroso es `connectionTimeoutMillis: 0`:
      // significa esperar una conexión libre PARA SIEMPRE. Con 70 mensajes
      // llegando a la vez y diez conexiones, la API no devolvía errores —se
      // quedaba colgada—, y como el pool es el mismo para todo, el panel y el
      // login se bloqueaban junto con la ingesta.
      max: 20,
      // Cinco segundos y error claro. Un fallo rápido se ve en los logs y
      // permite reintentar; un cuelgue indefinido no se ve en ninguna parte.
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 30000,
      // Tope por consulta: una consulta que se traba por un bloqueo retiene su
      // conexión, y suficientes conexiones retenidas son el cuelgue de antes.
      statement_timeout: 10000,
      query_timeout: 10000,
      // sin JIT. PostgreSQL 16 compila con LLVM toda consulta cuyo costo estimado pase de
      // `jit_above_cost` (100.000), y con 20.000 leads sembrados varias lecturas del panel lo pasaban: las señales del
      // embudo pagaban 98 ms de compilación por 15 ms de trabajo, y la lista de clientes con sus leads, 127 ms
      // (`EXPLAIN ANALYZE`). El JIT ayuda a consultas analíticas de segundos,
      // que el CRM no tiene; en una de milisegundos solo suma. Va por conexión: no toca la configuración del servidor.
      options: '-c jit=off',
    });

    // `pg` emite `error` en clientes inactivos del pool —corte de red,
    // reinicio de PostgreSQL—. Sin manejador, Node trata el evento como
    // excepción no capturada y tumba el proceso: un corte momentáneo de la
    // base se convertiría en una caída del CRM.
    this.pool.on('error', error => {
      console.error('[BaseDatos] error en cliente inactivo del pool:', error.message);
    });
  }

  query<T extends QueryResultRow>(texto: string, params: unknown[] = []) {
    return this.pool.query<T>(texto, params);
  }

  async transaccion<T>(trabajo: (cliente: PoolClient) => Promise<T>): Promise<T> {
    const cliente = await this.pool.connect();
    try {
      await cliente.query('BEGIN');
      const resultado = await trabajo(cliente);
      await cliente.query('COMMIT');
      return resultado;
    } catch (error) {
      // El ROLLBACK va protegido: si la conexión se cayó, también falla, y sin
      // este try la excepción del ROLLBACK sustituiría a la original —se
      // perdería la causa real del fallo justo cuando hace falta.
      try {
        await cliente.query('ROLLBACK');
      } catch (fallo) {
        console.error('[BaseDatos] el ROLLBACK falló:', (fallo as Error).message);
      }
      throw error;
    } finally {
      cliente.release();
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
