/**
 * Lectura de las plantillas de WhatsApp de una bandeja de Chatwoot (
 * fase 2 del marco). **Solo lectura**: este conector no tiene
 * ningún método que escriba, ni en Chatwoot ni en Meta.
 *
 * Por qué Chatwoot y no Meta: Chatwoot ya copia las plantillas de la WABA en
 * `channel_whatsapp.message_templates` (medido: 3 plantillas
 * en una bandeja, copiadas a las 00:10 UTC) y es la misma lista que mira el
 * envío al elegir la plantilla (`elegirPlantilla`, `integraciones/chatwoot.ts`).
 * Leer de Meta exigiría poner en el CRM un token de la WABA
 * (`META_TOKEN_PLANTILLAS`) y encender `MEJORAS_PLANTILLAS_META`, que también
 * enciende «Enviar a Meta para revisión».
 *
 * Endpoint, del código de Chatwoot v4.17.1 en producción (leído):
 * `GET /api/v1/accounts/:cuenta/inboxes/:id/message_templates` →
 * `{ payload: [...], meta: { last_sync_attempt_at } }`
 * (`app/controllers/api/v1/accounts/concerns/whatsapp_health_management.rb:19-31`
 * y `:88-92`; ruta en `config/routes.rb:297`). Autoriza `InboxPolicy#show?`:
 * administrador o miembro de la bandeja (`inboxes_controller.rb:92-95`,
 * `user.rb:138-140`). `last_sync_attempt_at` es el último INTENTO de Chatwoot:
 * lo marca antes de llamar a Meta y, si Meta falla o devuelve la lista vacía,
 * conserva la lista anterior (`whatsapp_cloud_service.rb:35-44`). Chatwoot la
 * vuelve a pedir cuando tiene más de 3 horas
 * (`templates_sync_scheduler_job.rb:8`).
 *
 * Token: `CHATWOOT_TOKEN_LECTURA` si está; si no, `CHATWOOT_TOKEN` (la misma
 * regla que `lector-chatwoot.ts`). Medido: el usuario de
 * lectura es miembro de las bandejas 4 y 5. La bandeja es la de las campañas,
 * `CRM_ENVIO_CAMPANAS_BANDEJA`: la plantilla que ve el CRM es la que podría
 * salir por ahí. Ponerla no enciende el envío (`envio-campanas.ts`).
 */

export const LECTOR_PLANTILLAS_BANDEJA = Symbol('LectorPlantillasBandeja');

/** La bandeja de la que se leen (la misma por la que saldrían las campañas). */
export const VARIABLE_BANDEJA_PLANTILLAS = 'CRM_ENVIO_CAMPANAS_BANDEJA';

/**
 * Las líneas de WhatsApp pueden ser WABAs distintas y Meta aprueba las
 * plantillas por WABA. Además de la de campañas, el CRM puede leer las plantillas de otras bandejas de WhatsApp (p. ej.
 * la de los avisos de cita) para saber por qué bandeja sale cada una (`bandeja_origen`). Lista de ids
 * separados por coma; vacía = solo la de campañas. La de campañas va siempre (y primero).
 */
export const VARIABLE_BANDEJAS_PLANTILLAS = 'CRM_PLANTILLAS_BANDEJAS';

/** Las bandejas que se pueden leer: la de campañas primero y luego las de `CRM_PLANTILLAS_BANDEJAS`, sin repetir. */
export function bandejasDePlantillas(entorno: NodeJS.ProcessEnv = process.env): { bandejas: string[]; invalidas: string[] } {
  const campanas = (entorno[VARIABLE_BANDEJA_PLANTILLAS] ?? '').trim();
  const otras = (entorno[VARIABLE_BANDEJAS_PLANTILLAS] ?? '').split(',').map(x => x.trim()).filter(Boolean);
  const invalidas = otras.filter(x => !/^\d+$/.test(x));
  const bandejas = [...new Set([...(/^\d+$/.test(campanas) ? [campanas] : []), ...otras.filter(x => /^\d+$/.test(x))])];
  return { bandejas, invalidas };
}

export interface LecturaPlantillasBandeja {
  bandeja: string;
  /** Tal como las da Chatwoot; las valida quien las usa. */
  plantillas: unknown[];
  /** `meta.last_sync_attempt_at`, o `null`. */
  intentoSincronizacion: string | null;
}

/** El puerto. En las pruebas, un doble; en producción, `LectorPlantillasChatwootHttp`. */
export interface LectorPlantillasBandeja {
  /** La de campañas: la que se lee si no se pide otra. */
  readonly bandeja: string;
  /** todas las que se pueden leer (la de campañas primero). Sin ella, solo `bandeja`. */
  readonly bandejas?: readonly string[];
  /** Lee `bandeja` (una de `bandejas`); sin ella, la de campañas. */
  leer(bandeja?: string): Promise<LecturaPlantillasBandeja>;
}

export interface ConfiguracionLectorPlantillas {
  url: string;
  cuentaId: string;
  token: string;
  bandeja: string;
  /** la de campañas y las de `CRM_PLANTILLAS_BANDEJAS`. */
  bandejas?: string[];
}

/** Lo que falta para poder leer, en una frase; `null` si no falta nada. */
export function faltaParaLeerPlantillas(entorno: NodeJS.ProcessEnv = process.env): string | null {
  const faltas: string[] = [];
  if (!(entorno.CHATWOOT_URL ?? '').trim()) faltas.push('la dirección de Chatwoot');
  if (!/^\d+$/.test((entorno.CHATWOOT_CUENTA_ID ?? '').trim())) faltas.push('el negocio en Chatwoot');
  if (!(entorno.CHATWOOT_TOKEN_LECTURA ?? '').trim() && !(entorno.CHATWOOT_TOKEN ?? '').trim()) faltas.push('el usuario con el que el CRM lee Chatwoot');
  if (!/^\d+$/.test((entorno[VARIABLE_BANDEJA_PLANTILLAS] ?? '').trim())) faltas.push('la línea de WhatsApp de las plantillas');
  const { invalidas } = bandejasDePlantillas(entorno);
  if (invalidas.length > 0) faltas.push(`corregir las líneas adicionales (${invalidas.join(', ')} no son números de línea)`);
  return faltas.length > 0 ? `Para leer las plantillas falta ${faltas.join(', ')}. No se leyó nada.` : null;
}

export function configuracionLectorPlantillas(entorno: NodeJS.ProcessEnv = process.env): ConfiguracionLectorPlantillas | null {
  if (faltaParaLeerPlantillas(entorno)) return null;
  return {
    url: (entorno.CHATWOOT_URL ?? '').trim().replace(/\/+$/, ''),
    cuentaId: (entorno.CHATWOOT_CUENTA_ID ?? '').trim(),
    token: (entorno.CHATWOOT_TOKEN_LECTURA ?? '').trim() || (entorno.CHATWOOT_TOKEN ?? '').trim(),
    bandeja: (entorno[VARIABLE_BANDEJA_PLANTILLAS] ?? '').trim(),
    bandejas: bandejasDePlantillas(entorno).bandejas,
  };
}

type Fetch = (
  url: string,
  init: { method: 'GET'; headers: Record<string, string>; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** Conector HTTP. Solo `GET`; nunca escribe el token en un error ni en el registro. */
export class LectorPlantillasChatwootHttp implements LectorPlantillasBandeja {
  readonly bandeja: string;
  readonly bandejas: readonly string[];

  constructor(
    private readonly configuracion: ConfiguracionLectorPlantillas,
    private readonly hacerFetch: Fetch = fetch as unknown as Fetch,
  ) {
    this.bandeja = configuracion.bandeja;
    this.bandejas = configuracion.bandejas?.length ? configuracion.bandejas : [configuracion.bandeja];
  }

  async leer(pedida?: string): Promise<LecturaPlantillasBandeja> {
    const { url, cuentaId, token } = this.configuracion;
    const bandeja = pedida ?? this.bandeja;
    // solo las configuradas (nunca un id que llegue sin validar a la URL).
    if (!this.bandejas.includes(bandeja)) throw new Error(`La bandeja ${bandeja} no está entre las que lee el CRM (${this.bandejas.join(', ')}).`);
    let respuesta: Awaited<ReturnType<Fetch>>;
    try {
      respuesta = await this.hacerFetch(`${url}/api/v1/accounts/${cuentaId}/inboxes/${bandeja}/message_templates`, {
        method: 'GET',
        headers: { api_access_token: token, Accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      throw new Error(`Chatwoot no respondió al leer las plantillas de la bandeja ${bandeja}: ${String((error as Error).message ?? error).slice(0, 200)}`);
    }
    if (!respuesta.ok) {
      const pista =
        respuesta.status === 401 || respuesta.status === 404
          ? ' (¿el usuario del token es miembro de la bandeja o administrador, y la bandeja existe?)'
          : respuesta.status === 422
            ? ' (la bandeja no es de WhatsApp)'
            : '';
      throw new Error(`Chatwoot respondió ${respuesta.status} al leer las plantillas de la bandeja ${bandeja}${pista}.`);
    }
    const datos = (await respuesta.json().catch(() => null)) as { payload?: unknown; meta?: { last_sync_attempt_at?: unknown } } | null;
    if (!datos || !Array.isArray(datos.payload)) {
      throw new Error(`Chatwoot no devolvió una lista de plantillas para la bandeja ${bandeja}.`);
    }
    const intento = datos.meta?.last_sync_attempt_at;
    return { bandeja, plantillas: datos.payload, intentoSincronizacion: typeof intento === 'string' && intento ? intento : null };
  }
}

/** El proveedor de Nest: el conector si está todo configurado, o `null` (y el caso de uso dice qué falta). */
export function crearLectorPlantillasBandeja(entorno: NodeJS.ProcessEnv = process.env): LectorPlantillasBandeja | null {
  const configuracion = configuracionLectorPlantillas(entorno);
  return configuracion ? new LectorPlantillasChatwootHttp(configuracion) : null;
}
