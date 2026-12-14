import { Inject, Injectable } from '@nestjs/common';
import { contieneMarcador } from '../../comun/contratos';
import { Configuracion } from '../../nucleo/configuracion';
import { ErrorAgenteNoDisponible, urlDelAgente } from '../prompt-agente/cliente-agente-prompt';

/**
 * «Llenar con IA» en los datos de la ficha de Chatwoot. Literal:
 * «que las asesoras simplemente opriman el botón y automáticamente se llene el texto que esté en la conversación». Eligió
 * el modelo de IA externo, llenar y guardar directamente, y solo campos vacíos con datos válidos.
 *
 * Aquí, el cliente del agente: `POST /interno/extraer-datos` (agente-ia/src/http/extraer-datos.ts), con el token de
 * servicio (`AGENTE_TOKEN_SERVICIO`), por la red interna (`AGENTE_IA_URL`, por defecto `http://agente-ia:4100`;
 * `urlDelAgente` rechaza cualquier otra) y sin redirecciones. El agente lee los mensajes del cliente y devuelve lo que
 * propone el modelo; la puerta, la validación campo por campo, el guardado y la auditoría los hace la ficha
 * (`CasosFichaContacto.llenarConIa`, ficha-contacto.ts). Si el agente falla o tarda más de 25 s, error y nada guardado.
 *
 * Si el agente no lee la conversación porque la persona revocó la autorización, responde 422 con `motivo` `revocacion`; aquí es `ErrorExtraccionRechazada` y la
 * ficha lo devuelve como 422 con ese mensaje (nunca un 502: no es un fallo, es una regla).
 */

/** La ruta del agente (`RUTA_EXTRAER_DATOS`). */
export const RUTA_EXTRAER_DATOS_AGENTE = '/interno/extraer-datos';
/** Lo que se espera al agente: su lectura de Chatwoot (6 s) y su llamada al modelo (15 s), con margen. */
export const TIEMPO_MAXIMO_LLENAR_MS = 25_000;

/**
 * Las claves que propone el agente (`CLAVES_EXTRACCION`), en el orden de la ficha.
 * LLENAR-IA-9NOV, H2: también `celular`, el que la persona escribió en el chat (`3XXXXXXXXX` o
 * `+<8 a 15 cifras>`, o `null`; nunca un usuario). Va a su campo propio (061), nunca a la identidad. Un agente que aún no
 * lo manda sigue valiendo: `leerExtraccion` lo deja en `null`.
 */
export const CLAVES_LLENABLES = [
  'nombres',
  'primer_apellido',
  'segundo_apellido',
  'tipo_documento',
  'documento',
  'fecha_nacimiento',
  'celular',
  'correo',
  'direccion',
] as const;
export type ClaveLlenable = (typeof CLAVES_LLENABLES)[number];
export type PropuestaAgente = Record<ClaveLlenable, string | null>;

export interface ExtraccionAgente {
  propuestos: PropuestaAgente;
  llamadas: number;
  tokens: number;
  /**
   * el agente dice que lo que mandó al modelo iba seudonimizado (`seudonimizarDatos` de contratos) y que
   * repuso los valores antes de responder. Un agente que aún no lo hace no lo manda (`false`): queda en la auditoría.
   */
  seudonimizado?: boolean;
}

/**
 * lo que el CRM pide al agente. `seudonimizar: true` pide que lo que salga al modelo vaya con marcadores
 * (`[NOMBRE_n]`, `[DOC_n]`…, contratos/src/seudonimizar-datos.ts) y que los valores se repongan en el agente. Un agente
 * anterior ignora el campo. Pura.
 */
export function cuerpoPeticionExtraccion(conversacion: number): { conversacion: string; seudonimizar: true } {
  return { conversacion: String(conversacion), seudonimizar: true };
}

/** B1: el agente no lee esta conversación (revocación). El mensaje es para la asesora y no lleva datos. */
export class ErrorExtraccionRechazada extends Error {
  constructor(
    mensaje: string,
    readonly motivo: 'revocacion',
  ) {
    super(mensaje);
  }
}

export const CLIENTE_EXTRAER_DATOS = Symbol('CLIENTE_EXTRAER_DATOS');
export interface ClienteExtraerDatos {
  extraer(conversacion: number): Promise<ExtraccionAgente>;
}

/**
 * La forma de lo que devolvió el agente: `propuestos` con cada clave en texto o `null` (lo demás se ignora). Lanza si no
 * hay `propuestos`. Pura.
 */
export function leerExtraccion(cuerpo: Record<string, unknown>): ExtraccionAgente {
  const crudo = cuerpo['propuestos'];
  if (!crudo || typeof crudo !== 'object' || Array.isArray(crudo)) throw new ErrorAgenteNoDisponible('La IA respondió algo que no entendemos. Vuelve a intentarlo en un momento.');
  const p = crudo as Record<string, unknown>;
  const propuestos = Object.fromEntries(
    CLAVES_LLENABLES.map((k) => {
      const v = p[k];
      // un marcador que el agente no repuso («[NOMBRE_1]») no es un dato: nunca se guarda en la ficha.
      return [k, typeof v === 'string' && v.trim() && !contieneMarcador(v) ? v.slice(0, 1_000) : null];
    }),
  ) as PropuestaAgente;
  const numero = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.floor(x) : 0);
  return { propuestos, llamadas: numero(cuerpo['llamadas']), tokens: numero(cuerpo['tokens']), seudonimizado: cuerpo['seudonimizado'] === true };
}

@Injectable()
export class ClienteAgenteExtraerDatos implements ClienteExtraerDatos {
  /** El entorno de donde sale `AGENTE_IA_URL`. Solo las pruebas lo cambian. */
  entorno: Record<string, string | undefined> = process.env;
  /** Solo las pruebas lo cambian. */
  tiempoMaximoMs = TIEMPO_MAXIMO_LLENAR_MS;

  constructor(@Inject(Configuracion) private readonly configuracion: Pick<Configuracion, 'agenteTokenServicio'>) {}

  async extraer(conversacion: number): Promise<ExtraccionAgente> {
    const token = this.configuracion.agenteTokenServicio;
    if (!token) throw new ErrorAgenteNoDisponible('La IA no está conectada al CRM.');
    const destino = urlDelAgente(this.entorno);
    if ('error' in destino) throw new ErrorAgenteNoDisponible(destino.error);
    let r: Response;
    let texto = '';
    try {
      // El plazo cubre también la lectura del cuerpo (la respuesta puede quedarse a medias).
      const plazo = AbortSignal.timeout(this.tiempoMaximoMs);
      r = await fetch(`${destino.url}${RUTA_EXTRAER_DATOS_AGENTE}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(cuerpoPeticionExtraccion(conversacion)),
        redirect: 'error',
        signal: plazo,
      });
      texto = await r.text();
    } catch (e) {
      const vencido = (e as Error)?.name === 'TimeoutError' || (e as Error)?.name === 'AbortError';
      throw new ErrorAgenteNoDisponible(
        vencido
          ? `La IA tardó más de ${Math.round(this.tiempoMaximoMs / 1000)} s en leer la conversación: no se guardó nada. Vuelve a intentarlo.`
          : 'La IA no responde: no se guardó nada. Vuelve a intentarlo en un momento.',
      );
    }
    let cuerpo: Record<string, unknown> = {};
    try {
      const j = texto ? (JSON.parse(texto) as unknown) : {};
      cuerpo = j && typeof j === 'object' && !Array.isArray(j) ? (j as Record<string, unknown>) : {};
    } catch {
      cuerpo = {};
    }
    if (r.status === 401) throw new ErrorAgenteNoDisponible('La IA no reconoce la conexión del CRM.');
    if (r.status === 404) throw new ErrorAgenteNoDisponible('La IA instalada en el servidor no trae «Llenar con IA»: hay que actualizarla.');
    if (r.status === 422 && cuerpo['motivo'] === 'revocacion') {
      throw new ErrorExtraccionRechazada(String(cuerpo['message'] ?? 'La IA no lee esta conversación.').slice(0, 300), cuerpo['motivo']);
    }
    if (!r.ok) throw new ErrorAgenteNoDisponible(`${String(cuerpo['message'] ?? 'La IA respondió con un error.').slice(0, 300)} No se guardó nada.`);
    return leerExtraccion(cuerpo);
  }
}
