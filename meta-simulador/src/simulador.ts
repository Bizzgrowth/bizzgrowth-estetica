import type { Almacen, Mensaje, TipoMensaje } from './almacen';
import type { Configuracion } from './configuracion';
import { dormirReal, type Dormir, type Emisor, type ResultadoEntrega } from './emisor';
import type { Medios } from './medios';
import { analizarEnvio, respuestaAceptado, type EnvioAnalizado } from './meta/envio';
import { CODIGOS, errorMeta, type ErrorMeta } from './meta/errores';
import { marcaUnix, nuevoWamid, payloadEntrante, payloadEstado, type EstadoMeta, type MensajeEntrante, type Negocio } from './meta/formato';
import { PLANTILLAS } from './meta/plantillas';
import { CLIENTES } from './clientes';

/** Lo que pide la página (o una prueba automática) para que «escriba» un cliente. */
export interface PeticionEntrante {
  telefono?: unknown;
  /** Se ignora: el nombre de cada cliente es fijo (src/clientes.ts). */
  nombre?: unknown;
  tipo?: unknown;
  texto?: unknown;
  muestra?: unknown;
  pie?: unknown;
  /** wamid del mensaje del negocio al que responde (botón o interactivo). */
  responde_a?: unknown;
  /** id de la opción elegida en un interactivo. */
  id?: unknown;
  /** Clave de idempotencia: repetida, no se reenvía. */
  idempotencia?: unknown;
}

export type ResultadoEntrante =
  | { ok: true; wamid: string; entrega: ResultadoEntrega | Mensaje['entrega']; repetido: boolean }
  | { ok: false; status: number; error: string };

const ORDEN: EstadoMeta[] = ['sent', 'delivered', 'read'];
/** Al arrancar, solo se reanudan estados de mensajes recientes. */
const REANUDAR_MS = 10 * 60_000;

const cadena = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * Orquesta las dos direcciones: lo que «escribe» el cliente (webhook firmado
 * a Chatwoot) y lo que Chatwoot envía (respuesta como Meta y, después, los
 * estados en orden).
 */
export class Simulador {
  private readonly enCurso = new Set<string>();
  private readonly negocio: Negocio;

  constructor(
    private readonly conf: Configuracion,
    private readonly almacen: Almacen,
    private readonly emisor: Emisor,
    private readonly medios: Medios,
    private readonly dormir: Dormir = dormirReal,
  ) {
    this.negocio = { wabaId: conf.negocio.wabaId, phoneNumberId: conf.negocio.phoneNumberId, numeroVisible: conf.negocio.numeroVisible };
  }

  // ------------------------------------------------------------------ entrada

  async entrante(p: PeticionEntrante): Promise<ResultadoEntrante> {
    const telefono = cadena(p.telefono).replace(/\D/g, '');
    if (!this.conf.esSintetico(telefono)) {
      return {
        ok: false,
        status: 400,
        error: `El teléfono ${telefono || '(vacío)'} no es una de los clientes del simulador (${CLIENTES.map((x) => x.telefono).join(', ')}). Solo datos ficticios.`,
      };
    }
    const idempotencia = cadena(p.idempotencia).slice(0, 80);
    if (idempotencia) {
      const previo = this.almacen.porIdempotencia(idempotencia);
      if (previo) return { ok: true, wamid: previo.wamid, entrega: previo.entrega, repetido: true };
    }

    // El nombre es fijo (src/clientes.ts): `nombre` en la petición se ignora.
    const cliente = this.almacen.cliente(telefono)!;
    const construido = this.construir(telefono, p);
    if ('error' in construido) return { ok: false, status: 400, error: construido.error };

    const wamid = nuevoWamid();
    const cuerpoCrudo = JSON.stringify(
      payloadEntrante(this.negocio, { waId: telefono, nombre: cliente.nombre }, wamid, marcaUnix(), construido.meta),
    );
    const mensaje: Mensaje = {
      wamid,
      telefono,
      direccion: 'entrante',
      creado: new Date().toISOString(),
      ...construido.vista,
      cuerpoCrudo,
      entrega: { estado: 'pendiente', intentos: 0 },
      idempotencia: idempotencia || undefined,
    };
    this.almacen.cambiar((e) => {
      e.mensajes.push(mensaje);
      const respondido = construido.respondeA ? e.mensajes.find((m) => m.wamid === construido.respondeA) : undefined;
      if (respondido) respondido.respondidoCon = wamid;
    });
    const entrega = await this.entregar(mensaje);
    return { ok: true, wamid, entrega, repetido: false };
  }

  /** Reenvía los mismos bytes (mismo wamid, misma firma). Chatwoot deduplica por wamid. */
  async reenviar(wamid: string): Promise<ResultadoEntrante> {
    const m = this.almacen.mensaje(wamid);
    if (!m || m.direccion !== 'entrante' || !m.cuerpoCrudo) return { ok: false, status: 404, error: 'No hay un mensaje de cliente con ese wamid.' };
    const entrega = await this.entregar(m);
    return { ok: true, wamid, entrega, repetido: false };
  }

  private async entregar(m: Mensaje): Promise<ResultadoEntrega> {
    const r = await this.emisor.enviar(m.cuerpoCrudo!);
    this.almacen.cambiar(() => {
      m.entrega = { estado: r.ok ? 'entregado' : 'error', intentos: (m.entrega?.intentos ?? 0) + r.intentos, codigo: r.codigo, detalle: r.detalle, en: new Date().toISOString() };
    });
    this.almacen.traza({ tipo: 'webhook', metodo: 'POST', ruta: '/webhooks/whatsapp/…', codigo: r.codigo, wamid: m.wamid, intentos: r.intentos, detalle: `mensaje ${m.tipo}${r.detalle ? ` · ${r.detalle}` : ''}` });
    return r;
  }

  private construir(
    telefono: string,
    p: PeticionEntrante,
  ): { meta: MensajeEntrante; vista: Pick<Mensaje, 'tipo' | 'texto' | 'pie' | 'mediaId' | 'nombreArchivo' | 'voz' | 'respondeA'>; respondeA?: string } | { error: string } {
    const tipo = cadena(p.tipo);
    const pie = cadena(p.pie).slice(0, 1024) || undefined;
    switch (tipo) {
      case 'texto': {
        const texto = typeof p.texto === 'string' ? p.texto.trim() : '';
        if (!texto) return { error: 'Falta el texto.' };
        if (texto.length > 4096) return { error: 'El texto pasa de 4096 caracteres.' };
        return { meta: { tipo: 'texto', texto }, vista: { tipo: 'texto', texto } };
      }
      case 'imagen':
      case 'audio':
      case 'documento': {
        const muestra = this.medios.muestra(cadena(p.muestra));
        if (!muestra || muestra.tipo !== tipo) return { error: `Elige un archivo de muestra de tipo ${tipo} (no se suben archivos: solo datos ficticios).` };
        const medio = this.medios.desdeMuestra(muestra);
        const ref = { id: medio.id, mimeType: medio.mime, sha256: medio.sha256 };
        if (tipo === 'imagen') return { meta: { tipo, media: ref, pie }, vista: { tipo, mediaId: medio.id, pie } };
        if (tipo === 'audio') return { meta: { tipo, media: ref, voz: true }, vista: { tipo, mediaId: medio.id, voz: true } };
        return { meta: { tipo, media: ref, nombreArchivo: medio.nombre, pie }, vista: { tipo, mediaId: medio.id, nombreArchivo: medio.nombre, pie } };
      }
      case 'boton': {
        const respondeA = cadena(p.responde_a);
        const original = this.almacen.mensaje(respondeA);
        if (!original || original.direccion !== 'saliente' || original.telefono !== telefono || original.tipo !== 'plantilla') {
          return { error: 'responde_a debe ser el wamid de una plantilla enviada a este cliente.' };
        }
        const texto = cadena(p.texto);
        if (!original.plantilla?.botones.includes(texto)) return { error: `La plantilla no tiene el botón «${texto}».` };
        // Sin payload propio en la plantilla, el payload es el texto del botón `[VERIFICAR]`.
        return { meta: { tipo: 'boton', respondeA, texto, payload: texto }, vista: { tipo: 'boton', texto, respondeA }, respondeA };
      }
      case 'respuesta_interactiva': {
        const respondeA = cadena(p.responde_a);
        const original = this.almacen.mensaje(respondeA);
        if (!original || original.direccion !== 'saliente' || original.telefono !== telefono || original.tipo !== 'interactivo') {
          return { error: 'responde_a debe ser el wamid de un mensaje interactivo enviado a este cliente.' };
        }
        const opcion = original.opciones?.find((o) => o.id === cadena(p.id));
        if (!opcion) return { error: 'Esa opción no está en el mensaje interactivo.' };
        const tipoRespuesta = original.subtipo === 'list' ? 'list_reply' : 'button_reply';
        return {
          meta: { tipo: 'respuesta_interactiva', respondeA, respuesta: { tipo: tipoRespuesta, id: opcion.id, titulo: opcion.titulo, descripcion: opcion.descripcion } },
          vista: { tipo: 'respuesta_interactiva', texto: opcion.titulo, respondeA },
          respondeA,
        };
      }
      default:
        return { error: 'tipo debe ser texto, imagen, audio, documento, boton o respuesta_interactiva.' };
    }
  }

  // ------------------------------------------------------------------ salida

  /** `POST /{version}/{phone_number_id}/messages`. Responde ya; los estados van después. */
  recibirEnvio(phoneNumberId: string, cuerpo: unknown): { status: number; cuerpo: unknown } {
    if (phoneNumberId !== this.conf.negocio.phoneNumberId) {
      const e = errorMeta(CODIGOS.PARAMETRO_INVALIDO, `phone_number_id ${phoneNumberId} no existe en el simulador`);
      return { status: e.status, cuerpo: e.cuerpo };
    }
    const r = analizarEnvio(cuerpo, {
      plantillas: PLANTILLAS,
      esSintetico: (d) => this.conf.esSintetico(d),
      mediaExiste: (id) => !!this.almacen.medio(id),
      linkPermitido: (link) => this.medios.linkPermitido(link),
    });
    if (!r.ok) return { status: r.error.status, cuerpo: r.error.cuerpo };
    if (r.envio.mensaje.tipo === 'media' && r.envio.mensaje.link && !this.medios.reservarDescarga()) {
      const e = errorMeta(CODIGOS.LIMITE, `más de ${this.conf.limiteDescargasPorMinuto} adjuntos por minuto`, 429);
      return { status: e.status, cuerpo: e.cuerpo };
    }

    const wamid = nuevoWamid();
    const envio = r.envio;
    const mensaje: Mensaje = { wamid, telefono: envio.destino, direccion: 'saliente', creado: new Date().toISOString(), respondeA: envio.respondeA, estados: {}, ...vistaSaliente(envio) };
    this.almacen.cambiar((e) => e.mensajes.push(mensaje));
    void this.procesarSaliente(wamid);
    return { status: 200, cuerpo: respuestaAceptado(envio, wamid) };
  }

  private async procesarSaliente(wamid: string): Promise<void> {
    const m = this.almacen.mensaje(wamid);
    if (!m) return;
    if (m.link && !m.mediaId) {
      // Meta descarga el enlace; si no puede, el mensaje falla con 131053
      // (error-codes.md:178), que Chatwoot guarda como «código: título».
      const d = await this.medios.descargar(m.link, m.nombreArchivo);
      this.almacen.traza({ tipo: 'media', metodo: 'GET', ruta: m.link, codigo: d.ok ? 200 : null, wamid, detalle: d.ok ? `${d.medio.tamano} bytes` : d.detalle });
      if (!d.ok) {
        await this.fallar(m, { code: CODIGOS.MEDIA_NO_SUBIDA.code, title: CODIGOS.MEDIA_NO_SUBIDA.titulo, details: d.detalle });
        return;
      }
      this.almacen.cambiar(() => (m.mediaId = d.medio.id));
    }
    await this.cadenaEstados(wamid);
  }

  private async fallar(m: Mensaje, error: { code: number; title: string; details: string }): Promise<void> {
    // El error queda guardado ANTES de mandar el estado: quien vea el `failed`
    // en Chatwoot (o en las pruebas) ya encuentra el motivo en el simulador.
    this.almacen.cambiar(() => {
      m.errorEstado = error;
    });
    await this.dormir(this.conf.retardosEstadosMs[0]);
    const r = await this.emisor.enviar(JSON.stringify(payloadEstado(this.negocio, m.wamid, 'failed', m.telefono, marcaUnix(), error)));
    this.almacen.cambiar(() => {
      if (r.ok) m.estados = { ...m.estados, failed: new Date().toISOString() };
      m.entregaEstados = entregaDe(r);
    });
    this.almacen.traza({ tipo: 'webhook', metodo: 'POST', ruta: '/webhooks/whatsapp/…', codigo: r.codigo, wamid: m.wamid, intentos: r.intentos, detalle: `estado failed (${error.code})` });
  }

  /**
   * sent → delivered → read, uno detrás de otro y esperando cada respuesta:
   * Chatwoot v4.17.1 asigna el estado que llega sin mirar el orden
   * (incoming_message_base_service.rb:59-66). Lo ya entregado no se repite
   * (sirve para reanudar tras un reinicio).
   */
  async cadenaEstados(wamid: string): Promise<void> {
    if (this.enCurso.has(wamid)) return;
    this.enCurso.add(wamid);
    try {
      for (const [i, estado] of ORDEN.entries()) {
        const m = this.almacen.mensaje(wamid);
        if (!m || m.errorEstado) return;
        if (m.estados?.[estado]) continue;
        await this.dormir(this.conf.retardosEstadosMs[i]!);
        const r = await this.emisor.enviar(JSON.stringify(payloadEstado(this.negocio, wamid, estado, m.telefono, marcaUnix())));
        this.almacen.traza({ tipo: 'webhook', metodo: 'POST', ruta: '/webhooks/whatsapp/…', codigo: r.codigo, wamid, intentos: r.intentos, detalle: `estado ${estado}` });
        this.almacen.cambiar(() => {
          m.entregaEstados = entregaDe(r);
          if (r.ok) m.estados = { ...m.estados, [estado]: new Date().toISOString() };
        });
        if (!r.ok) return;
      }
    } finally {
      this.enCurso.delete(wamid);
    }
  }

  /** Tras un reinicio: estados pendientes de mensajes recientes (checkpoint en el archivo). */
  reanudar(ahora: Date = new Date()): string[] {
    const pendientes = this.almacen
      .instantanea()
      .mensajes.filter(
        (m) =>
          m.direccion === 'saliente' &&
          !m.errorEstado &&
          !m.estados?.read &&
          m.entregaEstados?.estado !== 'error' &&
          ahora.getTime() - new Date(m.creado).getTime() < REANUDAR_MS,
      )
      .map((m) => m.wamid);
    for (const w of pendientes) void this.procesarSaliente(w);
    return pendientes;
  }
}

function entregaDe(r: ResultadoEntrega): NonNullable<Mensaje['entrega']> {
  return { estado: r.ok ? 'entregado' : 'error', intentos: r.intentos, codigo: r.codigo, detalle: r.detalle, en: new Date().toISOString() };
}

function vistaSaliente(envio: EnvioAnalizado): Pick<Mensaje, 'tipo' | 'texto' | 'pie' | 'link' | 'mediaId' | 'nombreArchivo' | 'voz' | 'plantilla' | 'subtipo' | 'opciones' | 'botonLista'> {
  const m = envio.mensaje;
  switch (m.tipo) {
    case 'texto':
      return { tipo: 'texto', texto: m.texto };
    case 'plantilla':
      return { tipo: 'plantilla', plantilla: m.plantilla, texto: m.plantilla.texto };
    case 'interactivo':
      return { tipo: 'interactivo', subtipo: m.subtipo, texto: m.texto, opciones: m.opciones, botonLista: m.botonLista };
    case 'media':
      return { tipo: m.clase as TipoMensaje, link: m.link, mediaId: m.mediaId, pie: m.pie, nombreArchivo: m.nombreArchivo, voz: m.voz };
  }
}

export type { ErrorMeta };
