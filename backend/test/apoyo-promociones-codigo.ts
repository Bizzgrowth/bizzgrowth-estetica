import { randomBytes } from 'node:crypto';
import { Cifrador, SelladorBusqueda } from '../src/nucleo/cifrador';

/**
 * el cifrador y el sellador REALES (AES-256-GCM y HMAC-SHA256) con claves de prueba, para las pruebas de
 * «Promociones»: así se comprueba que el código no queda en claro en la base.
 */
export const codigosDePrueba = {
  cifrador: new Cifrador({ cifradoClave: randomBytes(32) } as never),
  sellador: new SelladorBusqueda({ hmacClave: randomBytes(32) } as never),
};
