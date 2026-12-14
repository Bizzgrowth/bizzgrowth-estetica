import { Logger } from '@nestjs/common';
import Redis from 'ioredis';
import { CandadoEtiquetasRedis, ColaEtiquetasEnProceso, type CandadoEtiquetas, type RedisParaCandado } from '../comun/contratos';

/**
 * El candado de etiquetas de Chatwoot del agente (por qué existe: `contratos/src/etiquetas-chatwoot.ts`). El MISMO
 * que toman la API y el worker del CRM: misma clave, en `REDIS_URL`, el Redis que comparten (no el volátil de la
 * ráfaga). Sin `REDIS_URL` (configuraciones de prueba), una cola dentro del proceso. Un solo cliente por proceso,
 * creado la primera vez que se etiqueta; si Redis no responde, etiquetar falla con un error reintentable (no se
 * escribe sin candado).
 */

const log = new Logger('CandadoEtiquetas');
const candados = new Map<string, CandadoEtiquetas>();
let cliente: Redis | null = null;

export function candadoEtiquetasDelProceso(redisUrl: string | null | undefined, cuentaChatwoot: string): CandadoEtiquetas {
  const url = (redisUrl ?? '').trim();
  const clave = `${url ? 'redis' : 'local'}:${cuentaChatwoot}`;
  const hecho = candados.get(clave);
  if (hecho) return hecho;
  let candado: CandadoEtiquetas;
  if (url) {
    if (!cliente) {
      cliente = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 5_000 });
      cliente.on('error', (error) => log.warn(`Redis del candado de etiquetas: ${error.message}`));
    }
    candado = new CandadoEtiquetasRedis(cliente as unknown as RedisParaCandado, cuentaChatwoot);
  } else {
    candado = new ColaEtiquetasEnProceso();
  }
  candados.set(clave, candado);
  return candado;
}

/** Cierra el cliente de Redis del candado (al apagar el proceso). */
export async function cerrarCandadoEtiquetas(): Promise<void> {
  const c = cliente;
  cliente = null;
  candados.clear();
  if (c) await c.quit().catch(() => c.disconnect());
}
