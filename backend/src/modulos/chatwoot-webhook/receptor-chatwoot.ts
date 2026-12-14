import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { INTERRUPTOR_ACCIONES_ETIQUETA, INTERRUPTOR_ACCIONES_PIPELINE } from '../../comun/contratos';
import { BaseDatos } from '../../nucleo/base-datos';
import { ErrorNoAutenticado } from '../../nucleo/errores-http';
import { VerificadorFirma } from '../../nucleo/firma-webhook';
import { accionesEncendidas } from '../pipeline-asesoras/acciones-etapa';
import {
  RegistroReceptorEtiquetas,
  accionesEtiquetaEncendidas,
  cambioDeEtiquetas,
  configuracionReceptor,
  consumirMarca,
  encolarAccionesDeEtiqueta,
  huellaEvento,
} from '../pipeline-asesoras/acciones-etiqueta';
// R3 F-CAPI (abierta): «cita-agendada» → Schedule a la API de conversiones de Meta, apagado.
import { INTERRUPTOR_META_CAPI, encolarCitaAgendada, modoMetaCapi } from '../meta-capi/reglas-meta-capi';
// retorno a Chatwoot: las etiquetas que pone el propio CRM con el resultado del envío a Meta.
import { ETIQUETAS_RETORNO_CAPI } from '../meta-capi/reglas-retorno-chatwoot';
// `frio`, `tibio` o `caliente` puesta por una asesora es una temperatura a mano.
import { TemperaturaDesdeEtiquetas, type ResultadoTemperaturaEtiqueta } from '../crm/temperatura-desde-etiquetas';

/**
 * `capi_ok`, `capi_duplicado` y `capi_error` los pone el CRM: nunca ejecutan una regla de `/panel/equipos`.
 */
const SIN_REGLAS: ReadonlySet<string> = new Set([...ETIQUETAS_RETORNO_CAPI]);

/** Lo que llega en la petición: los bytes exactos del cuerpo y las tres cabeceras de Chatwoot. */
export interface EntregaChatwoot {
  /** `rawBody` de `main.ts`: la firma se calcula sobre los bytes, no sobre el JSON reserializado. */
  cuerpoCrudo: string | undefined;
  /** `X-Chatwoot-Signature: sha256=<hex>`. */
  firma: string | undefined;
  /** `X-Chatwoot-Timestamp` (segundos). */
  marca: string | undefined;
  /** `X-Chatwoot-Delivery` (UUID de la entrega). */
  entrega: string | undefined;
}

export interface ResultadoEntrega {
  recibido: true;
  procesado: boolean;
  duplicado?: true;
  motivo?: string;
  encoladas?: number;
  cortadas?: number;
  /** R3 F-CAPI: envíos a Meta encolados (0 o 1). Solo con `CRM_META_CAPI` en prueba o encendido. */
  metaCapi?: number;
  /** qué se hizo con una etiqueta de temperatura (solo si el cambio trae una). */
  temperatura?: ResultadoTemperaturaEtiqueta;
}

const ENTREGA = /^[A-Za-z0-9-]{1,64}$/;

/**
 * Receptor de los webhooks de CUENTA de Chatwoot ( por etiqueta; R2
 *). Ruta: `POST /api/webhooks/chatwoot-etiquetas` (fuera del límite por
 * IP, como todo `/api/webhooks/`, porque lo protege la firma).
 *
 * **Autenticación, antes que nada.** Chatwoot 4.17.1 firma cada entrega de un
 * webhook de cuenta con el `secret` del webhook (`has_secure_token`,
 * `app/models/concerns/webhook_secretable.rb:4-6`):
 * `X-Chatwoot-Signature: sha256=HMAC-SHA256(secret, "#{ts}.#{body}")` y
 * `X-Chatwoot-Timestamp: ts` (`lib/webhooks/trigger.rb:54-63`), más
 * `X-Chatwoot-Delivery` con un UUID por entrega
 * (`app/listeners/webhook_listener.rb:110-120`). Es el mismo esquema que
 * `VerificadorFirma` (HMAC de «marca.cuerpo», comparación en tiempo constante
 * y ventana de ±5 min). Sin secreto configurado (`CRM_CHATWOOT_WEBHOOK_SECRETO`),
 * con la firma mala o fuera de la ventana: 401 y no se lee nada más.
 *
 * Por qué por la URL pública y no por la red interna: Chatwoot bloquea las
 * redes privadas en sus llamadas salientes (`SafeFetch`,
 * `lib/safe_fetch/fetcher.rb:46-50`) salvo con
 * `SAFE_FETCH_ALLOW_PRIVATE_NETWORK`, que no se activa (ops README). Así que
 * el webhook entra por Caddy y el nginx del panel (`/api/` → `api:4000`), y lo
 * que lo protege es la firma.
 *
 * Después de autenticar:
 * - `CRM_ACCIONES_ETIQUETA` apagado: 200 y nada. `CRM_PIPELINE_ACCIONES`
 *   apagado: no se encolan las reglas; y si además `CRM_META_CAPI` está
 *   apagado (por defecto), 200 y nada.
 * - R3 F-CAPI: con `CRM_META_CAPI` en `prueba` o `encendido`, añadir
 *   `cita-agendada` encola UN envío a Meta (`meta_capi_envios`, 041) con su
 *   `event_id` estable; lo envía `EjecutorMetaCapi` a la página de la
 * negocio, que lo pasa a Meta. No depende de
 *   `CRM_PIPELINE_ACCIONES`.
 * - Solo `conversation_updated` de la cuenta `CHATWOOT_CUENTA_ID` y de las
 *   bandejas de `CRM_ACCIONES_ETIQUETA_BANDEJAS`; lo demás, 200 y nada.
 * - Solo las etiquetas AÑADIDAS (`changed_attributes.label_list`); quitar una
 *   no dispara nada.
 * `capi_ok`, `capi_duplicado` y `capi_error`, que pone el
 *   propio CRM con el resultado del envío a Meta, NUNCA ejecutan una regla de
 *   `/panel/equipos` aunque alguien la configure. El evento sí se guarda: es la
 *   huella con la que el retorno sabe que Chatwoot aplicó la etiqueta.
 * - El mismo evento dos veces (mismo `X-Chatwoot-Delivery`, o mismo cambio con
 *   el mismo `updated_at`) se procesa una vez (`chatwoot_eventos_etiqueta`).
 * - Se guardan solo ids y etiquetas. El cuerpo trae el último mensaje y los
 *   datos del contacto (`app/presenters/conversations/event_data_presenter.rb:2-30`):
 *   ni se guardan ni van al registro.
 * - Todo (el evento, las marcas que gasta y lo que encola) en una transacción.
 *
 * Lo que no se entiende (cuerpo que no es JSON, sin conversación) se contesta
 * 200 sin procesar: Chatwoot no reintenta los webhooks de cuenta, y un 4xx no
 * arreglaría nada.
 */
@Injectable()
export class ReceptorWebhookChatwoot {
  private readonly log = new Logger('WebhookChatwoot');

  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(RegistroReceptorEtiquetas) private readonly registro: RegistroReceptorEtiquetas,
    @Optional() @Inject(TemperaturaDesdeEtiquetas) private readonly temperaturas?: Pick<TemperaturaDesdeEtiquetas, 'aplicar'> | null,
  ) {}

  async recibir(entrega: EntregaChatwoot, ahora: Date = new Date(), entorno: NodeJS.ProcessEnv = process.env): Promise<ResultadoEntrega> {
    const config = configuracionReceptor(entorno);
    try {
      this.autenticar(entrega, config.secreto, ahora);
    } catch (error) {
      this.registro.anotar({ autenticado: false, procesado: false, motivo: (error as Error).message }, ahora);
      throw error;
    }

    const nada = (motivo: string): ResultadoEntrega => {
      this.registro.anotar({ autenticado: true, procesado: false, motivo }, ahora);
      return { recibido: true, procesado: false, motivo };
    };

    // Desde aquí la entrega es de Chatwoot. Primero, los interruptores.
    if (!accionesEtiquetaEncendidas(entorno)) return nada(`${INTERRUPTOR_ACCIONES_ETIQUETA} apagado: no se encola nada.`);
    const reglas = accionesEncendidas(entorno);
    // R3 F-CAPI: Meta tiene su propio interruptor; apagado (por defecto), todo sigue como antes.
    const modoCapi = modoMetaCapi(entorno);
    // la temperatura a mano por etiqueta no depende de las reglas ni de Meta (sí de la firma, la cuenta y la bandeja).
    const sinEncolar = !reglas && modoCapi === 'apagado';
    if (sinEncolar && !this.temperaturas) return nada(`${INTERRUPTOR_ACCIONES_PIPELINE} apagado: no se encola nada.`);

    let sobre: Record<string, unknown>;
    try {
      const leido: unknown = JSON.parse(entrega.cuerpoCrudo!);
      if (typeof leido !== 'object' || leido === null || Array.isArray(leido)) throw new Error('no es un objeto');
      sobre = leido as Record<string, unknown>;
    } catch {
      return nada('El cuerpo no es un objeto JSON.');
    }
    const evento = typeof sobre['event'] === 'string' ? sobre['event'] : '';
    if (evento !== 'conversation_updated') return nada(`Evento «${evento.slice(0, 40)}»: solo se procesa conversation_updated.`);
    const cuenta = sobre['account'];
    const cuentaChatwoot = cuenta && typeof cuenta === 'object' ? Number((cuenta as Record<string, unknown>)['id']) : NaN;
    if (config.cuentaChatwoot === null || cuentaChatwoot !== config.cuentaChatwoot) return nada('Otra cuenta de Chatwoot (o falta CHATWOOT_CUENTA_ID): no se procesa.');
    const bandeja = Number(sobre['inbox_id']);
    if (!config.bandejas.includes(bandeja)) return nada('Bandeja no configurada en CRM_ACCIONES_ETIQUETA_BANDEJAS: no se procesa.');
    // la etiqueta `cita-agendada` avisa a Meta también desde una línea por QR (antes,
    // nunca). Sigue mandando el interruptor del panel y el tope `CRM_META_CAPI`.
    const modoMeta = modoCapi;
    const conversacionId = Number(sobre['id']);
    if (!Number.isSafeInteger(conversacionId) || conversacionId <= 0) return nada('Sin número de conversación.');
    const cambio = cambioDeEtiquetas(sobre['changed_attributes']);
    if (!cambio || (cambio.anadidas.length === 0 && cambio.quitadas.length === 0)) return nada('No se añadió ninguna etiqueta: no se dispara nada.');

    // La cuenta del CRM: la activa más antigua (la del negocio; la regla de `crm/etiquetas-temperatura.ts`).
    const cuentaCrm = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en, id LIMIT 1`);
    const cuentaId = cuentaCrm.rows[0]?.id;
    if (!cuentaId) return nada('No hay ninguna cuenta activa en el CRM.');

    // una temperatura puesta o quitada a mano (idempotente: el mismo evento dos veces no cambia nada más).
    const temperatura = this.temperaturas ? await this.temperaturas.aplicar(cuentaId, conversacionId, cambio, ahora.getTime()) : 'nada';
    const conTemperatura = temperatura === 'nada' ? {} : { temperatura };
    if (sinEncolar) {
      this.registro.anotar({ autenticado: true, procesado: temperatura !== 'nada', motivo: temperatura !== 'nada' ? null : `${INTERRUPTOR_ACCIONES_PIPELINE} apagado: no se encola nada.` }, ahora);
      return { recibido: true, procesado: temperatura !== 'nada', ...(temperatura === 'nada' ? { motivo: `${INTERRUPTOR_ACCIONES_PIPELINE} apagado: no se encola nada.` } : {}), ...conTemperatura };
    }
    if (cambio.anadidas.length === 0) {
      this.registro.anotar({ autenticado: true, procesado: temperatura !== 'nada', motivo: temperatura !== 'nada' ? null : 'No se añadió ninguna etiqueta: no se dispara nada.' }, ahora);
      return { recibido: true, procesado: temperatura !== 'nada', ...(temperatura === 'nada' ? { motivo: 'No se añadió ninguna etiqueta: no se dispara nada.' } : {}), ...conTemperatura };
    }

    const entregaId = entrega.entrega && ENTREGA.test(entrega.entrega.trim()) ? entrega.entrega.trim() : null;
    const huella = huellaEvento({
      conversacionId,
      actualizado: sobre['updated_at'],
      anadidas: cambio.anadidas,
      quitadas: cambio.quitadas,
      cuerpoCrudo: entrega.cuerpoCrudo!,
    });

    const resultado = await this.db.transaccion(async cliente => {
      const insertado = await cliente.query<{ id: string }>(
        `INSERT INTO chatwoot_eventos_etiqueta (id, cuenta_id, entrega_id, huella, chatwoot_cuenta_id, bandeja_id, chatwoot_conversacion_id,
           etiquetas_anadidas, etiquetas_quitadas, recibido_en)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::varchar[], $9::varchar[], $10)
         ON CONFLICT DO NOTHING
         RETURNING id`,
        [randomUUID(), cuentaId, entregaId, huella, cuentaChatwoot, bandeja, conversacionId, cambio.anadidas, cambio.quitadas, ahora.toISOString()],
      );
      const eventoId = insertado.rows[0]?.id;
      if (!eventoId) return null;
      let encoladas = 0;
      let cortadas = 0;
      for (const etiqueta of reglas ? cambio.anadidas.filter(e => !SIN_REGLAS.has(e)) : []) {
        // Si la puso el propio CRM dentro de una cadena de reglas, sigue esa cadena.
        const cadena = await consumirMarca(cliente, cuentaId, conversacionId, etiqueta, ahora);
        const r = await encolarAccionesDeEtiqueta(cliente, { cuentaId, eventoId, conversacionId, etiqueta, cadena });
        encoladas += r.encoladas;
        cortadas += r.cortadas;
      }
      await cliente.query(`UPDATE chatwoot_eventos_etiqueta SET acciones_encoladas = $2, acciones_cortadas = $3 WHERE id = $1`, [eventoId, encoladas, cortadas]);
      // R3 F-CAPI: en la misma transacción que el evento (si falla, no queda nada a medias).
      const metaCapi = await encolarCitaAgendada(cliente, {
        cuentaId,
        eventoId,
        cuentaChatwoot,
        conversacionId,
        anadidas: cambio.anadidas,
        ahora,
        modo: modoMeta,
      });
      return { eventoId, encoladas, cortadas, metaCapi };
    });

    if (!resultado) {
      this.registro.anotar({ autenticado: true, procesado: false, motivo: 'Evento repetido: ya se procesó.' }, ahora);
      return { recibido: true, procesado: false, duplicado: true, motivo: 'Evento repetido: ya se procesó.', ...conTemperatura };
    }
    // Solo ids y cuentas: nada del contacto ni de los mensajes.
    this.log.log(`conversación=${conversacionId} evento=${resultado.eventoId} etiquetas=${cambio.anadidas.join(',')} encoladas=${resultado.encoladas} cortadas=${resultado.cortadas}${modoCapi === 'apagado' ? '' : ` ${INTERRUPTOR_META_CAPI}=${modoCapi} meta=${resultado.metaCapi}`}`);
    this.registro.anotar({ autenticado: true, procesado: true, motivo: null }, ahora);
    return {
      recibido: true,
      procesado: true,
      encoladas: resultado.encoladas,
      cortadas: resultado.cortadas,
      ...(modoCapi === 'apagado' ? {} : { metaCapi: resultado.metaCapi }),
      ...conTemperatura,
    };
  }

  /** Lanza 401 si la entrega no viene firmada por Chatwoot con el secreto configurado. */
  private autenticar(entrega: EntregaChatwoot, secreto: string | null, ahora: Date): void {
    if (!secreto) {
      // Sin secreto se rechaza todo: aceptar sin verificar dejaría a cualquiera mover personas de etapa.
      // Ruta pública: el 401 no dice si falta el secreto ni cómo se llama la variable (A-ETQ); la pantalla lo enseña.
      throw new ErrorNoAutenticado('La firma del webhook no es válida.');
    }
    if (entrega.cuerpoCrudo === undefined || !entrega.firma || !entrega.marca) {
      throw new ErrorNoAutenticado('Falta la firma, la marca de tiempo o el cuerpo del webhook.');
    }
    const firma = entrega.firma.trim();
    if (!firma.startsWith('sha256=')) throw new ErrorNoAutenticado('La firma del webhook no es válida.');
    new VerificadorFirma(secreto).verificar({ cuerpoCrudo: entrega.cuerpoCrudo, firma: firma.slice('sha256='.length), marcaTiempo: entrega.marca.trim() }, ahora);
  }
}
