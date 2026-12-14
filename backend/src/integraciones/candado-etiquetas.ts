import { Logger } from '@nestjs/common';
import Redis from 'ioredis';
import { CandadoEtiquetasRedis, ColaEtiquetasEnProceso, type CandadoEtiquetas, type RedisParaCandado } from '../comun/contratos';

/**
 * El candado de etiquetas de Chatwoot de este proceso (por qué existe: `contratos/src/etiquetas-chatwoot.ts`).
 *
 * Con `REDIS_URL` (la API y el worker del CRM y el agente usan el mismo Redis en producción y en pruebas), el candado vive
 * en Redis y vale entre procesos. Sin `REDIS_URL` (una máquina de desarrollo o las pruebas), una cola dentro del
 * proceso: protege lo de este proceso y nada más. Un solo cliente de Redis por proceso, creado la primera vez que
 * alguien etiqueta; si Redis no responde, el cambio de etiquetas falla con un error reintentable (no se escribe sin
 * candado).
 */

const log = new Logger('CandadoEtiquetas');
const candados = new Map<string, CandadoEtiquetas>();
let cliente: Redis | null = null;

export function candadoEtiquetasDelProceso(cuentaChatwoot: string | number, entorno: NodeJS.ProcessEnv = process.env): CandadoEtiquetas {
  const url = (entorno.REDIS_URL ?? '').trim();
  const clave = `${url ? 'redis' : 'local'}:${String(cuentaChatwoot)}`;
  const hecho = candados.get(clave);
  if (hecho) return hecho;
  let candado: CandadoEtiquetas;
  if (url) {
    if (!cliente) {
      // Falla rápido si Redis no está: un intento por orden, sin quedarse colgado esperando.
      cliente = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 5_000 });
      cliente.on('error', error => log.warn(`Redis del candado de etiquetas: ${error.message}`));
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
