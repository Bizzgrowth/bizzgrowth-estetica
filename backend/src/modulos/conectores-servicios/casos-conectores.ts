import { ErrorValidacion } from '../../nucleo/errores-http';
import type { FetchGcs } from './gcs';

/**
 * Utilidades comunes de los conectores del módulo «Conexiones»: las opciones con las que se construyen y la lectura
 * de los cuerpos de las peticiones. Cada conector tiene su propio caso de uso (copia externa, Mercado Pago, Google Ads…).
 */

export const OPCIONES_CONECTORES = 'OPCIONES_CONECTORES';

export interface OpcionesConectores {
  entorno: NodeJS.ProcessEnv;
  /** Para las pruebas: los `fetch` de cada servicio (por defecto, el global). */
  fetchGcs?: FetchGcs;
}

export function objeto(cuerpo: unknown): Record<string, unknown> {
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
    throw new ErrorValidacion('El cuerpo debe ser un objeto.', [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' }]);
  }
  return cuerpo as Record<string, unknown>;
}

export function booleano(origen: Record<string, unknown>, campo: string): boolean | undefined {
  const valor = origen[campo];
  if (valor === undefined) return undefined;
  if (typeof valor !== 'boolean') throw new ErrorValidacion(`Revisa «${campo}».`, [{ campo, mensaje: 'Sí o no.' }]);
  return valor;
}
