import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { CandadoEtiquetas } from '../comun/contratos';
import { Configuracion } from '../nucleo/configuracion';
import type { Anuncio } from '../turnos/anuncio';
import { leerMensajesChatwoot, type MensajeHistorial } from '../turnos/historial-chatwoot';
import type { PuertoChatwoot } from '../turnos/puertos';
import { leerEstadoConversacion, type EstadoChatwoot } from '../turnos/relectura';
import { candadoEtiquetasDelProceso, cerrarCandadoEtiquetas } from './candado-etiquetas';
import { sumarConRelectura } from './etiquetas';
import { descargarDeChatwoot, getJson, postFormulario, postJson } from './http';
import { medirEtapa } from '../nucleo/tiempos';

/**
 * R16 (batería sobre 2137e6c0, conversación 20261117-20): el plazo del mensaje al cliente. Chatwoot tardó 13,3 s en
 * responder el POST (12,7 s en la base, con cuatro conversaciones a la vez) y el mensaje SÍ quedó creado; con el plazo
 * general de 8 s el agente lo dio por fallido, el reintento lo encontró «enviando» y pasó la conversación a personas como
 * «incierto». Un plazo vencido en este POST casi siempre es un mensaje que salió: se le da más margen, siempre con tope.
 */
export const PLAZO_ENVIO_MS = 25_000;

/** Plazo de la relectura antes de enviar (H3): corto, el turno sigue si vence. */
export const PLAZO_RELECTURA_MS = 3_000;

/**
 * Chatwoot hablado como el agent bot (ADR-015/018).
 *
 * Con el token del bot, los mensajes quedan firmados por el bot en la bandeja
 * —las asesoras ven qué dijo la IA y qué dijo una persona— y el token solo
 * puede lo que Chatwoot permite a un bot: mensajes, estado, asignación y
 * etiquetas (`BOT_ACCESSIBLE_ENDPOINTS`, v4.17.1).
 *
 * Las LECTURAS van con el token del usuario técnico de lectura (rol agente,
 * ), si está: los mensajes de la conversación (H2: el bot no puede) y,
 * desde el arreglo «teams», también `conversations#show` (la
 * relectura H3/, el GET previo de `atributos` y «La IA continúa»).
 * Chatwoot v4.17.1 responde 500 a `show` con el token del bot cuando la
 * conversación tiene equipo: `app/views/api/v1/models/_team.json.jbuilder:8`
 * hace `Current.user.teams` y `Current.user` es el AgentBot (corregido
 * upstream en el PR #15612, v4.18.0). Medido en producción: 48 FATAL desde el
 * y varias conversaciones de la bandeja con equipo. Sin token de
 * lectura, `show` sigue con el del bot (lo de antes). Ese token no es de solo
 * lectura en Chatwoot CE (el rol agente edita contactos y escribe en sus
 * bandejas): aquí nunca se usa para escribir; TODAS las escrituras van con el
 * token del bot (`cabeceras()`), firmadas por el bot.
 *
 * Por la red `interna`, nunca por Caddy: Caddy descarta la cabecera
 * `api_access_token` (401 medido).
 */
@Injectable()
export class ChatwootBot implements PuertoChatwoot, OnModuleDestroy {
  /**
   * H7: candado por conversación para las etiquetas, el mismo que toman la API y el worker del CRM
   * (`candado-etiquetas.ts`). Las pruebas ponen el suyo.
   */
  candadoEtiquetas: CandadoEtiquetas | null = null;

  constructor(private readonly configuracion: Configuracion) {}

  private candado(): CandadoEtiquetas {
    return this.candadoEtiquetas ?? candadoEtiquetasDelProceso(this.configuracion.redisUrl, this.configuracion.chatwoot.cuentaId);
  }

  async onModuleDestroy(): Promise<void> {
    await cerrarCandadoEtiquetas();
  }

  async enviar(conversacionId: string, texto: string): Promise<string> {
    const creado = await medirEtapa('envio', () =>
      postJson<{ id?: number | string }>('chatwoot', this.url(conversacionId, 'messages'), this.cabeceras(), {
        content: texto,
        message_type: 'outgoing',
        content_type: 'text',
        private: false,
      }, PLAZO_ENVIO_MS),
    );
    if (creado.id === undefined) throw new Error('Chatwoot no devolvió el id del mensaje enviado.');
    return String(creado.id);
  }

  /**
   * Nota de voz: mensaje con el audio OGG/Opus como adjunto y
   * `is_voice_message=true`. Chatwoot v4.17.1 (message_builder.rb:16,74-76)
   * marca el adjunto como nota de voz y, con `audio/ogg`, se la manda a
   * WhatsApp con `voice: true` (whatsapp_cloud_service.rb:169-171,188-193).
   * Sin texto: el texto ya salió en su propio mensaje.
   */
  async enviarNotaDeVoz(conversacionId: string, audio: Uint8Array): Promise<string> {
    const formulario = new FormData();
    formulario.append('message_type', 'outgoing');
    formulario.append('is_voice_message', 'true');
    formulario.append('attachments[]', new Blob([new Uint8Array(audio)], { type: 'audio/ogg' }), 'nota-de-voz.ogg');
    const creado = await postFormulario<{ id?: number | string }>('chatwoot', this.url(conversacionId, 'messages'), this.cabeceras(), formulario, 10_000);
    if (creado.id === undefined) throw new Error('Chatwoot no devolvió el id de la nota de voz.');
    return String(creado.id);
  }

  /**
   * (cerebro): un archivo con su texto (multipart, como la nota de
   * voz): el PDF de términos de la asesoría. Chatwoot lo manda a WhatsApp
   * como documento (o imagen) con el texto de pie.
   */
  async enviarArchivo(conversacionId: string, archivo: { datos: Uint8Array; nombre: string; tipo: string }, texto: string): Promise<string> {
    const formulario = new FormData();
    formulario.append('message_type', 'outgoing');
    if (texto) formulario.append('content', texto);
    formulario.append('attachments[]', new Blob([new Uint8Array(archivo.datos)], { type: archivo.tipo }), archivo.nombre);
    const creado = await postFormulario<{ id?: number | string }>('chatwoot', this.url(conversacionId, 'messages'), this.cabeceras(), formulario, 10_000);
    if (creado.id === undefined) throw new Error('Chatwoot no devolvió el id del archivo enviado.');
    return String(creado.id);
  }

  /** La nota de voz de un cliente, del origen interno de Chatwoot (anti-SSRF: `descargarDeChatwoot`). */
  descargarAdjunto(url: string, topeBytes: number): Promise<{ datos: Buffer; tipo: string | null }> {
    return descargarDeChatwoot(this.configuracion.chatwoot.url, url, topeBytes);
  }

  async nota(conversacionId: string, texto: string): Promise<void> {
    await postJson('chatwoot', this.url(conversacionId, 'messages'), this.cabeceras(), {
      content: texto,
      message_type: 'outgoing',
      content_type: 'text',
      private: true,
    });
  }

  async abrir(conversacionId: string): Promise<void> {
    await postJson('chatwoot', this.url(conversacionId, 'toggle_status'), this.cabeceras(), { status: 'open' });
  }

  /** Sin persona asignada. Chatwoot v4.17.1 (`Conversations::AssignmentService#assign_agent`): sin usuario, no cambia el estado. */
  async desasignar(conversacionId: string): Promise<void> {
    await postJson('chatwoot', this.url(conversacionId, 'assignments'), this.cabeceras(), { assignee_id: null });
  }

  async asignarEquipo(conversacionId: string, equipoId: string): Promise<void> {
    await postJson('chatwoot', this.url(conversacionId, 'assignments'), this.cabeceras(), { team_id: Number(equipoId) });
  }

  sumarEtiquetas(conversacionId: string, etiquetas: string[]): Promise<void> {
    return this.candado().en(conversacionId, () =>
      sumarConRelectura(
        async () => (await getJson<{ payload?: string[] }>('chatwoot', this.url(conversacionId, 'labels'), this.cabeceras())).payload ?? [],
        async (lista) => {
          await postJson('chatwoot', this.url(conversacionId, 'labels'), this.cabeceras(), { labels: lista });
        },
        etiquetas,
      ),
    );
  }

  /**
   * `merge`: solo se tocan estas claves; lo que haya puesto una asesora se queda.
   *
   * una clave en `null` se quita. El bot no puede `destroy_custom_attributes` (no está en
   * BOT_ACCESSIBLE_ENDPOINTS, Chatwoot 4.17.1 access_token_auth_helper.rb:3): se leen los atributos (`show`) y, solo si
   * está alguna de esas claves, se escriben todos sin ella y sin `merge` (Chatwoot reemplaza la lista entera,
   * conversation_custom_attributes_concern.rb). Si no está ninguna, lo de siempre: repetirlo no cambia nada. Lo que una
   * asesora cambie justo entre la lectura y la escritura (milisegundos) se perdería; pasa una vez por conversación.
   */
  async atributos(conversacionId: string, valores: Record<string, string | null>): Promise<void> {
    const quitar = Object.keys(valores).filter((clave) => valores[clave] === null);
    const poner = Object.fromEntries(Object.entries(valores).filter(([, valor]) => valor !== null));
    if (quitar.length) {
      // Arreglo «teams»: el GET (show) con el token de lectura; el POST de abajo, con el del bot.
      const { custom_attributes: actuales } = await getJson<{ custom_attributes?: unknown }>('chatwoot', this.ruta(conversacionId), this.cabecerasLectura(), PLAZO_RELECTURA_MS);
      if (actuales && typeof actuales === 'object' && quitar.some((clave) => clave in actuales)) {
        const resto = Object.fromEntries(Object.entries(actuales).filter(([clave]) => !quitar.includes(clave)));
        await postJson('chatwoot', this.url(conversacionId, 'custom_attributes'), this.cabeceras(), { custom_attributes: { ...resto, ...poner } });
        return;
      }
    }
    await postJson('chatwoot', this.url(conversacionId, 'custom_attributes'), this.cabeceras(), { custom_attributes: poner, merge: true });
  }

  async conversacion(conversacionId: string): Promise<EstadoChatwoot> {
    // Arreglo «teams»: `show` con el token de lectura (con el del bot, 500 si la conversación tiene equipo).
    return leerEstadoConversacion(await getJson<unknown>('chatwoot', this.ruta(conversacionId), this.cabecerasLectura(), PLAZO_RELECTURA_MS));
  }

  /** «La IA continúa»: la conversación tal cual la da `conversations#show` (con el token de lectura: arreglo «teams»). */
  conversacionCruda(conversacionId: string): Promise<unknown> {
    return getJson<unknown>('chatwoot', this.ruta(conversacionId), this.cabecerasLectura(), PLAZO_RELECTURA_MS);
  }

  /** «La IA continúa»: la conversación vuelve al bot (`toggle_status` → `pending`; el bot puede). No toca la asignación. */
  async pasarAPendiente(conversacionId: string): Promise<void> {
    await postJson('chatwoot', this.url(conversacionId, 'toggle_status'), this.cabeceras(), { status: 'pending' });
  }

  /**
   * «La IA continúa»: quita una etiqueta sin tocar las demás (Chatwoot reemplaza la lista entera: leer → quitar →
   * escribir → releer), en el mismo candado por conversación que `sumarEtiquetas`. Si la lectura falla no escribe nada;
   * si después de escribir la etiqueta sigue, lanza.
   */
  quitarEtiqueta(conversacionId: string, etiqueta: string): Promise<void> {
    const leer = async () => (await getJson<{ payload?: string[] }>('chatwoot', this.url(conversacionId, 'labels'), this.cabeceras())).payload ?? [];
    return this.candado().en(conversacionId, async () => {
      const actuales = await leer();
      if (!actuales.includes(etiqueta)) return;
      await postJson('chatwoot', this.url(conversacionId, 'labels'), this.cabeceras(), { labels: actuales.filter((e) => e !== etiqueta) });
      if ((await leer()).includes(etiqueta)) throw new Error(`Chatwoot no quitó la etiqueta ${etiqueta}.`);
    });
  }

  async leerMensajes(
    conversacionId: string,
    opciones: { ultimoConocido: number | null; desdeMs: number; tope: number; plazoMs: number },
  ): Promise<MensajeHistorial[] | null> {
    const token = this.configuracion.chatwoot.tokenLectura;
    if (!token) return null;
    const limite = Date.now() + opciones.plazoMs;
    const todos: MensajeHistorial[] = [];
    let antesDe: number | null = null;
    // Páginas de 20 (fijas en Chatwoot): como mucho las que caben en el tope.
    for (let pagina = 0; pagina < Math.ceil(opciones.tope / 20) + 1 && todos.length < opciones.tope; pagina++) {
      const queda = limite - Date.now();
      if (queda <= 0) throw new Error(`la lectura de mensajes pasó de ${opciones.plazoMs} ms`);
      const ruta = this.url(conversacionId, 'messages') + (antesDe === null ? '' : `?before=${antesDe}`);
      const lote = leerMensajesChatwoot(await getJson<unknown>('chatwoot', ruta, { api_access_token: token }, queda));
      if (lote.length === 0) break;
      todos.push(...lote);
      const masViejo = lote.reduce((a, b) => (a.id < b.id ? a : b));
      if (masViejo.creadoEnMs < opciones.desdeMs) break;
      if (opciones.ultimoConocido !== null && masViejo.id <= opciones.ultimoConocido) break;
      antesDe = masViejo.id;
    }
    return todos;
  }

  /**
   * A-HIST H6: la conversación anterior del mismo contacto (cuando una conversación se resuelve, el
   * siguiente mensaje abre otra con otro id: #282 → #347). `GET /contacts/:id/conversations` (v4.17.1,
   * `contacts/conversations/index.json.jbuilder`: `payload` con `id`, `status`, `last_activity_at`) con el token de
   * lectura, y de la más reciente distinta de esta con actividad en la ventana, sus mensajes como en `leerMensajes`.
   * Solo lectura. [VERIFICAR] en producción la forma de la respuesta con el usuario técnico «Agente IA (lectura)».
   */
  async conversacionAnterior(contactoId: string, conversacionId: string, opciones: { desdeMs: number; tope: number; plazoMs: number }): Promise<MensajeHistorial[]> {
    const token = this.configuracion.chatwoot.tokenLectura;
    if (!token) return [];
    const inicio = Date.now();
    const { url, cuentaId } = this.configuracion.chatwoot;
    const ruta = `${url}/api/v1/accounts/${encodeURIComponent(cuentaId)}/contacts/${encodeURIComponent(contactoId)}/conversations`;
    const cuerpo = await getJson<{ payload?: unknown }>('chatwoot', ruta, { api_access_token: token }, opciones.plazoMs);
    const lista = Array.isArray(cuerpo?.payload) ? (cuerpo.payload as Record<string, unknown>[]) : [];
    const anterior = lista
      .map((c) => ({ id: Number(c?.['id']), actividadMs: Number(c?.['last_activity_at'] ?? c?.['timestamp']) * 1000 }))
      .filter((c) => Number.isFinite(c.id) && String(c.id) !== conversacionId && Number.isFinite(c.actividadMs) && c.actividadMs >= opciones.desdeMs)
      .sort((a, b) => b.actividadMs - a.actividadMs)[0];
    if (!anterior) return [];
    const queda = opciones.plazoMs - (Date.now() - inicio);
    if (queda <= 0) throw new Error(`la lectura de la conversación anterior pasó de ${opciones.plazoMs} ms`);
    return (await this.leerMensajes(String(anterior.id), { ultimoConocido: null, desdeMs: opciones.desdeMs, tope: opciones.tope, plazoMs: queda })) ?? [];
  }

  /**
   * ANUNCIO: el anuncio de origen, de los PRIMEROS mensajes de la conversación (`GET …/messages?after=0`:
   * hasta 100, del más viejo al más nuevo; v4.17.1 `app/finders/message_finder.rb`, `messages_after`), con el token del
   * usuario técnico de lectura y el mismo lector que `leerMensajes` (`content_attributes` llega como objeto; también se
   * acepta en texto). El primer entrante con anuncio. `null` sin token o si no hay.
   */
  async anuncioDelHistorial(conversacionId: string, plazoMs: number): Promise<Anuncio | null> {
    const token = this.configuracion.chatwoot.tokenLectura;
    if (!token) return null;
    const lote = leerMensajesChatwoot(await getJson<unknown>('chatwoot', `${this.url(conversacionId, 'messages')}?after=0`, { api_access_token: token }, plazoMs));
    return [...lote].sort((a, b) => a.id - b.id).find((m) => m.tipo === 0 && m.anuncio)?.anuncio ?? null;
  }

  /**
   * «escribiendo…» del bot (`toggle_typing_status`, admitido para el token del bot en v4.17.1). En v4.17.1 solo lo ve
   * el panel de Chatwoot, no WhatsApp (ver `integraciones/escribiendo.ts`).
   */
  async escribiendo(conversacionId: string, encendido: boolean): Promise<void> {
    await postJson('chatwoot', this.url(conversacionId, 'toggle_typing_status'), this.cabeceras(), { typing_status: encendido ? 'on' : 'off' });
  }

  private url(conversacionId: string, accion: string): string {
    return `${this.ruta(conversacionId)}/${accion}`;
  }

  /** La conversación (`conversations#show`). */
  private ruta(conversacionId: string): string {
    const { url, cuentaId } = this.configuracion.chatwoot;
    return `${url}/api/v1/accounts/${encodeURIComponent(cuentaId)}/conversations/${encodeURIComponent(conversacionId)}`;
  }

  /** Escrituras (y lo que el bot sí puede leer sin equipo de por medio: las etiquetas): el token del bot. */
  private cabeceras(): Record<string, string> {
    return { api_access_token: this.configuracion.chatwoot.tokenBot };
  }

  /**
   * Arreglo «teams»: las lecturas de `conversations#show`, con el token del usuario técnico de lectura
   * (CHATWOOT_TOKEN_LECTURA, miembro de las bandejas del agente) y, sin él, con el del bot. Nunca para escribir.
   */
  private cabecerasLectura(): Record<string, string> {
    return { api_access_token: this.configuracion.chatwoot.tokenLectura ?? this.configuracion.chatwoot.tokenBot };
  }
}
