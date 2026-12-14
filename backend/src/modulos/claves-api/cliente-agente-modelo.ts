import { Inject, Injectable } from '@nestjs/common';
import { Configuracion } from '../../nucleo/configuracion';
import { urlDelAgente } from '../prompt-agente/cliente-agente-prompt';
import type { ProveedorClave } from './claves-api';

/** La ruta del agente que prueba la clave que tiene puesta (agente-ia/src/http/probar-modelo.ts). */
export const RUTA_PROBAR_MODELO = '/interno/modelo/probar';
/** La prueba hace una petición real al proveedor (unos segundos); una persona está esperando. */
export const TIEMPO_PRUEBA_AGENTE_MS = 25_000;

/** Por qué falló, con los mismos motivos del selector del agente (`MotivoFallo`). */
export type MotivoPruebaAgente = 'red' | 'tiempo' | 'servidor' | 'limite' | 'saldo' | 'clave' | 'otro';

export type RespuestaPruebaAgente =
  | { ok: true; ms: number }
  | { ok: false; motivo: MotivoPruebaAgente; ms: number }
  | { ok: false; motivo: 'agente'; mensaje: string };

const MOTIVOS: readonly MotivoPruebaAgente[] = ['red', 'tiempo', 'servidor', 'limite', 'saldo', 'clave', 'otro'];

/**
 * «Probar» la clave que YA está puesta en el servidor, de punta a punta: el CRM no la tiene (solo el servidor), así que
 * le pide al agente (`POST /interno/modelo/probar`, con el token de servicio, por la red interna) que haga la misma
 * llamada que hace en una conversación, con un mensaje mínimo, y diga si respondió. Nunca lanza: un agente que no
 * responde es un resultado más («la IA no respondió»).
 */
@Injectable()
export class ClienteAgenteModelo {
  /** El entorno de donde sale `AGENTE_IA_URL`. Solo las pruebas lo cambian. */
  entorno: Record<string, string | undefined> = process.env;
  /** La red. Solo las pruebas la cambian. */
  pedir: typeof fetch = (url, init) => fetch(url, init);

  constructor(@Inject(Configuracion) private readonly configuracion: Pick<Configuracion, 'agenteTokenServicio'>) {}

  async probar(proveedor: ProveedorClave, modelo: string | null): Promise<RespuestaPruebaAgente> {
    const token = this.configuracion.agenteTokenServicio;
    if (!token) return { ok: false, motivo: 'agente', mensaje: 'La IA no está conectada al CRM.' };
    const destino = urlDelAgente(this.entorno);
    if ('error' in destino) return { ok: false, motivo: 'agente', mensaje: destino.error };
    let respuesta: Response;
    try {
      respuesta = await this.pedir(`${destino.url}${RUTA_PROBAR_MODELO}`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ proveedor, ...(modelo ? { modelo } : {}) }),
        redirect: 'error',
        signal: AbortSignal.timeout(TIEMPO_PRUEBA_AGENTE_MS),
      });
    } catch {
      return { ok: false, motivo: 'agente', mensaje: 'La IA no respondió a la prueba. Vuelve a intentarlo en un momento.' };
    }
    if (!respuesta.ok) {
      return {
        ok: false,
        motivo: 'agente',
        mensaje: respuesta.status === 404 ? 'La IA instalada en el servidor no trae esta prueba: hay que actualizarla.' : 'La IA no pudo hacer la prueba. Vuelve a intentarlo en un momento.',
      };
    }
    const datos = (await respuesta.json().catch(() => null)) as { ok?: unknown; motivo?: unknown; ms?: unknown } | null;
    const ms = typeof datos?.ms === 'number' && Number.isFinite(datos.ms) ? Math.max(0, Math.round(datos.ms)) : 0;
    if (datos?.ok === true) return { ok: true, ms };
    const motivo = MOTIVOS.includes(datos?.motivo as MotivoPruebaAgente) ? (datos!.motivo as MotivoPruebaAgente) : 'otro';
    return { ok: false, motivo, ms };
  }
}

/** Lo que dice la pantalla de una prueba de la clave puesta, en palabras del negocio. Pura. */
export function mensajePruebaAgente(nombre: string, r: RespuestaPruebaAgente): string {
  if (r.ok) return `Funciona: ${nombre} respondió en ${(r.ms / 1000).toLocaleString('es-CO', { maximumFractionDigits: 1 })} segundos.`;
  switch (r.motivo) {
    case 'agente':
      return r.mensaje;
    case 'saldo':
      return `${nombre}: sin saldo. Recarga en la página del proveedor; mientras tanto la IA sigue con el siguiente de la lista.`;
    case 'clave':
      return `${nombre} no acepta la clave guardada. Pega una nueva con «Cambiar clave».`;
    case 'limite':
      return `${nombre} está frenando las peticiones por ahora. Suele pasar solo en unos minutos; mientras tanto la IA sigue con el siguiente.`;
    case 'tiempo':
    case 'red':
    case 'servidor':
      return `${nombre} no respondió a tiempo. Puede ser pasajero: vuelve a probar en unos minutos.`;
    default:
      return `${nombre} respondió con un error. Vuelve a probar; si se repite, cambia la clave.`;
  }
}
