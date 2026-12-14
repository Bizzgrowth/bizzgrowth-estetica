import type { CategoriaPlantilla } from '../comun/contratos';
import { INTERRUPTOR_PLANTILLAS_META } from '../comun/contratos';

/**
 * Plantillas de WhatsApp en Meta: crear y leer su estado (opción
 * por defecto: «Las plantillas se crean desde el CRM con la API de WhatsApp
 * Business Management»).
 *
 * **Apagado por defecto.** `MEJORAS_PLANTILLAS_META=1` lo enciende; vacío, `0`
 * o cualquier otro valor lo deja apagado. Apagado, nada sale del CRM hacia
 * Meta: ni la creación ni la lectura de estados. Encenderlo es una decisión
 * del equipo (puerta humana), no un ajuste.
 *
 * Forma de las llamadas, de la documentación de plantillas de la API de
 * WhatsApp de Meta («Templates overview»):
 * - crear: `POST https://graph.facebook.com/<versión>/<WABA_ID>/message_templates`
 *   con `name`, `category`, `language`, `parameter_format` y `components`
 *   (l.20-31); parámetros posicionales con `example.body_text` (l.132-156);
 * - estado: `GET https://graph.facebook.com/<versión>/<TEMPLATE_ID>?fields=status`
 *   (l.207-221). Aquí se pide también `category` `[VERIFICAR]`: la página de
 *   la Template API (lista completa de campos y de estados) no está descargada.
 *
 * La versión de la Graph API NO tiene valor por defecto: se pone en
 * `META_GRAPH_VERSION` con la que diga la documentación vigente el día que se
 * encienda: ninguna versión de memoria). El token es el de un
 * usuario del sistema con permiso `whatsapp_business_management` `[VERIFICAR]`
 * y el que da el negocio («Qué la invalidaría: que la API de plantillas
 * no permita crearlas con el permiso que da el negocio»).
 */

export const CLIENTE_META_PLANTILLAS = Symbol('ClienteMetaPlantillas');

export interface PlantillaParaMeta {
  nombre: string;
  categoria: CategoriaPlantilla;
  idioma: string;
  cuerpo: string;
  /** Un ejemplo por variable {{n}}, en orden. */
  ejemplos: string[];
}

export interface RespuestaMeta {
  id: string;
  /** APPROVED, REJECTED, PENDING… tal como lo da Meta. */
  status?: string;
  category?: string;
}

/** El puerto. En las pruebas, un doble; en producción, `ClienteMetaPlantillasHttp`. */
export interface ClienteMetaPlantillas {
  crear(plantilla: PlantillaParaMeta): Promise<RespuestaMeta>;
  consultar(metaId: string): Promise<RespuestaMeta>;
}

export interface ConfiguracionMeta {
  wabaId: string;
  token: string;
  version: string;
}

export const VARIABLES_META = ['META_WABA_ID', 'META_TOKEN_PLANTILLAS', 'META_GRAPH_VERSION'] as const;

/** `1` enciende; vacío o `0` apaga; cualquier otro valor se trata como apagado y se informa como desconocido. */
export function interruptorPlantillasMeta(entorno: NodeJS.ProcessEnv = process.env): 'encendido' | 'apagado' | 'desconocido' {
  const valor = (entorno[INTERRUPTOR_PLANTILLAS_META] ?? '').trim();
  if (valor === '1') return 'encendido';
  if (valor === '' || valor === '0') return 'apagado';
  return 'desconocido';
}

/** Las tres variables, o `null` si falta alguna. */
export function configuracionMeta(entorno: NodeJS.ProcessEnv = process.env): ConfiguracionMeta | null {
  const wabaId = (entorno.META_WABA_ID ?? '').trim();
  const token = (entorno.META_TOKEN_PLANTILLAS ?? '').trim();
  const version = (entorno.META_GRAPH_VERSION ?? '').trim();
  if (!/^\d+$/.test(wabaId) || !token || !/^v\d+\.\d+$/.test(version)) return null;
  return { wabaId, token, version };
}

type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

/** Conector HTTP. Nunca escribe el token en un error ni en el registro. */
export class ClienteMetaPlantillasHttp implements ClienteMetaPlantillas {
  constructor(
    private readonly configuracion: ConfiguracionMeta,
    private readonly entorno: NodeJS.ProcessEnv = process.env,
    private readonly hacerFetch: Fetch = fetch as unknown as Fetch,
  ) {}

  async crear(plantilla: PlantillaParaMeta): Promise<RespuestaMeta> {
    this.exigirEncendido();
    const cuerpo: Record<string, unknown> = { type: 'body', text: plantilla.cuerpo };
    if (plantilla.ejemplos.length > 0) cuerpo.example = { body_text: [plantilla.ejemplos] };
    return this.llamar(`${this.configuracion.wabaId}/message_templates`, 'POST', {
      name: plantilla.nombre,
      language: plantilla.idioma,
      category: plantilla.categoria,
      parameter_format: 'positional',
      components: [cuerpo],
    });
  }

  async consultar(metaId: string): Promise<RespuestaMeta> {
    this.exigirEncendido();
    if (!/^\d+$/.test(metaId)) throw new Error('El id de Meta de la plantilla no es válido.');
    return this.llamar(`${metaId}?fields=status,category`, 'GET');
  }

  /** Segunda barrera: aunque alguien lo llame directo, apagado no sale nada. */
  private exigirEncendido(): void {
    if (interruptorPlantillasMeta(this.entorno) !== 'encendido') {
      throw new Error(`${INTERRUPTOR_PLANTILLAS_META} está apagado: no se llama a Meta.`);
    }
  }

  private async llamar(ruta: string, metodo: 'GET' | 'POST', cuerpo?: unknown): Promise<RespuestaMeta> {
    const respuesta = await this.hacerFetch(`https://graph.facebook.com/${this.configuracion.version}/${ruta}`, {
      method: metodo,
      headers: { Authorization: `Bearer ${this.configuracion.token}`, 'Content-Type': 'application/json' },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    const datos = (await respuesta.json().catch(() => ({}))) as { id?: unknown; status?: unknown; category?: unknown; error?: { message?: unknown } };
    if (!respuesta.ok) {
      const mensaje = typeof datos.error?.message === 'string' ? datos.error.message.slice(0, 250) : `HTTP ${respuesta.status}`;
      throw new Error(`Meta respondió con error: ${mensaje}`);
    }
    if (typeof datos.id !== 'string' || !datos.id) throw new Error('Meta no devolvió el id de la plantilla.');
    return {
      id: datos.id,
      status: typeof datos.status === 'string' ? datos.status : undefined,
      category: typeof datos.category === 'string' ? datos.category : undefined,
    };
  }
}

/** El proveedor de Nest: el conector HTTP si está configurado, o `null`. */
export function crearClienteMetaPlantillas(entorno: NodeJS.ProcessEnv = process.env): ClienteMetaPlantillas | null {
  const configuracion = configuracionMeta(entorno);
  return configuracion ? new ClienteMetaPlantillasHttp(configuracion, entorno) : null;
}
