import { Injectable } from '@nestjs/common';
import type { ProveedorClave } from './claves-api';

/**
 * «Probar» una clave que la persona acaba de pegar, antes de guardarla: una petición de SOLO LECTURA al proveedor que
 * exige la clave, no gasta crédito y no crea nada. Las peticiones son las mismas que usa el aplicador del servidor para
 * probar una clave antes de ponerla (`ops/compose/prod/claves/proveedores.conf`, con la cita de la documentación oficial
 * de cada proveedor encima de cada bloque).
 *
 * La prueba dice si la clave sirve; no da la cifra del saldo (esa la lee el servidor cada 5 minutos con la clave puesta y
 * sale en la vista del proveedor). De DeepSeek, la única que lo publica con la clave, se mira si se quedó sin crédito,
 * para decirlo en palabras («sin saldo: recarga…»).
 *
 * La clave vive solo en memoria el tiempo de la petición: no se guarda, no se registra y no vuelve en la respuesta.
 * Ningún error lleva la URL, las cabeceras ni el cuerpo de la respuesta: solo el resultado en palabras del negocio.
 */

export type ResultadoPrueba = 'sirve' | 'sin_credito' | 'rechazada' | 'sin_respuesta' | 'dudosa';

export interface PruebaClave {
  resultado: ResultadoPrueba;
  /** Qué pasó y qué hacer, en palabras del negocio. */
  mensaje: string;
}

interface PeticionPrueba {
  url: string;
  cabeceras: (clave: string) => Record<string, string>;
  /** Lee de la respuesta si la cuenta se quedó sin crédito (solo los que lo publican). */
  sinCredito?: (cuerpo: unknown) => boolean;
}

/**
 * DeepSeek (`GET /user/balance`, api-docs.deepseek.com/api/get-user-balance, consultado): sin crédito si
 * `is_available` es false o el primer `total_balance` es 0 o menos. Pura.
 */
export function deepseekSinCredito(cuerpo: unknown): boolean {
  const c = cuerpo as { is_available?: unknown; balance_infos?: unknown } | null;
  if (c?.is_available === false) return true;
  const infos = Array.isArray(c?.balance_infos) ? c.balance_infos : [];
  const total = Number((infos[0] as { total_balance?: unknown } | undefined)?.total_balance);
  return infos.length > 0 && Number.isFinite(total) && total <= 0;
}

const bearer = (clave: string) => ({ Authorization: `Bearer ${clave}` });

/** Las de `proveedores.conf` (`prueba_url`, `cabecera`, `cabecera_fija`). */
export const PETICIONES_PRUEBA: Readonly<Record<ProveedorClave, PeticionPrueba>> = {
  deepseek: { url: 'https://api.deepseek.com/user/balance', cabeceras: bearer, sinCredito: deepseekSinCredito },
  elevenlabs: { url: 'https://api.elevenlabs.io/v1/user', cabeceras: clave => ({ 'xi-api-key': clave }) },
  anthropic: {
    url: 'https://api.anthropic.com/v1/models',
    cabeceras: clave => ({ ...bearer(clave), 'anthropic-version': '2026-10-21' }),
  },
  openai: { url: 'https://api.openai.com/v1/models', cabeceras: bearer },
  gemini: { url: 'https://generativelanguage.googleapis.com/v1beta/models', cabeceras: clave => ({ 'x-goog-api-key': clave }) },
};

/** Tiempo máximo de la prueba: una persona está esperando el resultado. */
export const SEGUNDOS_PRUEBA = 10;

/** El resultado de una respuesta HTTP del proveedor. Pura. */
export function resultadoDeEstado(nombre: string, estado: number): PruebaClave {
  if (estado >= 200 && estado < 300) return { resultado: 'sirve', mensaje: `Funciona: ${nombre} aceptó la clave.` };
  if (estado === 401 || estado === 403) {
    return {
      resultado: 'rechazada',
      mensaje: `La clave no sirve: ${nombre} no la aceptó. Revisa que la copiaste completa, sin espacios, y que siga activa en su página.`,
    };
  }
  if (estado === 402) {
    return { resultado: 'sin_credito', mensaje: `${nombre}: sin saldo. Recarga en la página del proveedor; la clave se puede guardar igual.` };
  }
  return {
    resultado: 'dudosa',
    mensaje: `${nombre} respondió algo inesperado. Puedes guardarla igual: el servidor la vuelve a probar antes de usarla y, si no sirve, no cambia nada.`,
  };
}

/** Prueba claves contra el proveedor. Se inyecta para poder cambiar la red en las pruebas. */
@Injectable()
export class ProbadorClaves {
  /** La red. Solo las pruebas la cambian. */
  pedir: typeof fetch = (url, init) => fetch(url, init);

  async probar(proveedor: ProveedorClave, nombre: string, clave: string): Promise<PruebaClave> {
    const peticion = PETICIONES_PRUEBA[proveedor];
    let respuesta: Response;
    try {
      respuesta = await this.pedir(peticion.url, {
        method: 'GET',
        headers: { Accept: 'application/json', ...peticion.cabeceras(clave) },
        redirect: 'error',
        signal: AbortSignal.timeout(SEGUNDOS_PRUEBA * 1000),
      });
    } catch {
      return {
        resultado: 'sin_respuesta',
        mensaje: `${nombre} no respondió. Puedes guardarla igual: el servidor la vuelve a probar antes de usarla.`,
      };
    }
    const base = resultadoDeEstado(nombre, respuesta.status);
    if (base.resultado === 'sirve' && peticion.sinCredito && peticion.sinCredito(await respuesta.json().catch(() => null))) {
      return { resultado: 'sin_credito', mensaje: `La clave sirve, pero ${nombre} está sin saldo. Recarga en la página del proveedor.` };
    }
    await respuesta.body?.cancel().catch(() => undefined);
    return base;
  }
}
