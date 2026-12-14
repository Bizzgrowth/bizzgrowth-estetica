import { CODIGOS, errorMeta, type RespuestaError } from './errores';
import { renderizarPlantilla, type Plantilla, type PlantillaRenderizada } from './plantillas';

/**
 * `POST /{version}/{phone_number_id}/messages`: lo que manda Chatwoot v4.17.1
 * (whatsapp_cloud_service.rb:14-33, :128-162, :242-257; base_service.rb:63-119)
 * y cómo responde la Cloud API (meta/fuentes/messages_send-messages.md:130-147).
 */

export interface Opcion {
  id: string;
  titulo: string;
  descripcion?: string;
}

export type ClaseMedia = 'imagen' | 'audio' | 'video' | 'documento' | 'sticker';

export type Saliente =
  | { tipo: 'texto'; texto: string }
  | { tipo: 'plantilla'; plantilla: PlantillaRenderizada }
  | { tipo: 'interactivo'; subtipo: 'button' | 'list'; texto: string; opciones: Opcion[]; botonLista?: string }
  | { tipo: 'media'; clase: ClaseMedia; link?: string; mediaId?: string; pie?: string; nombreArchivo?: string; voz?: boolean };

export interface EnvioAnalizado {
  /** Solo dígitos: el `wa_id` de la respuesta. */
  destino: string;
  /** Lo que llegó en `to`, tal cual: el `input` de la respuesta. */
  entrada: string;
  respondeA: string | null;
  mensaje: Saliente;
}

export interface ContextoEnvio {
  plantillas: readonly Plantilla[];
  esSintetico: (digitos: string) => boolean;
  mediaExiste: (id: string) => boolean;
  /** Solo enlaces de Chatwoot (SSRF): el simulador no descarga de cualquier sitio. */
  linkPermitido: (link: string) => boolean;
}

type Resultado = { ok: true; envio: EnvioAnalizado } | { ok: false; error: RespuestaError };

const CLASES: Record<string, ClaseMedia> = { image: 'imagen', audio: 'audio', video: 'video', document: 'documento', sticker: 'sticker' };

const objeto = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const texto = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const falla = (error: RespuestaError): Resultado => ({ ok: false, error });

export function analizarEnvio(cuerpo: unknown, ctx: ContextoEnvio): Resultado {
  const c = objeto(cuerpo);
  if (!c) return falla(errorMeta(CODIGOS.PARAMETRO_INVALIDO, 'el cuerpo debe ser un objeto JSON'));
  if (c.messaging_product !== 'whatsapp') return falla(errorMeta(CODIGOS.PARAMETRO_INVALIDO, 'messaging_product debe ser "whatsapp"'));

  // BSUID → `recipient`; teléfono → `to` (base_service.rb:63-69). El simulador
  // solo tiene usuarios por teléfono, y solo del rango sintético.
  if (c.recipient !== undefined && c.to === undefined) {
    return falla(errorMeta(CODIGOS.NO_ENTREGABLE, 'el simulador no tiene usuarios por BSUID (recipient)'));
  }
  const entrada = texto(c.to);
  if (!entrada) return falla(errorMeta(CODIGOS.FALTA_PARAMETRO, 'falta "to"'));
  const destino = entrada.replace(/\D/g, '');
  if (!ctx.esSintetico(destino)) {
    return falla(errorMeta(CODIGOS.NO_ENTREGABLE, `${entrada} no está en el rango de teléfonos sintéticos del simulador`));
  }

  const contexto = objeto(c.context);
  const respondeA = contexto ? texto(contexto.message_id) : null;
  const tipo = texto(c.type);
  if (!tipo) return falla(errorMeta(CODIGOS.FALTA_PARAMETRO, 'falta "type"'));

  const listo = (mensaje: Saliente): Resultado => ({ ok: true, envio: { destino, entrada, respondeA, mensaje } });

  if (tipo === 'text') {
    const cuerpoTexto = texto(objeto(c.text)?.body);
    if (!cuerpoTexto) return falla(errorMeta(CODIGOS.FALTA_PARAMETRO, 'falta text.body'));
    if (cuerpoTexto.length > 4096) return falla(errorMeta(CODIGOS.VALOR_INVALIDO, 'text.body pasa de 4096 caracteres'));
    return listo({ tipo: 'texto', texto: cuerpoTexto });
  }

  if (tipo === 'template') {
    const plantilla = objeto(c.template);
    if (!plantilla) return falla(errorMeta(CODIGOS.FALTA_PARAMETRO, 'falta template'));
    const r = renderizarPlantilla(ctx.plantillas, plantilla);
    return r.ok ? listo({ tipo: 'plantilla', plantilla: r.plantilla }) : falla(r.error);
  }

  if (tipo === 'interactive') return analizarInteractivo(c.interactive, listo);

  const clase = CLASES[tipo];
  if (clase) {
    const m = objeto(c[tipo]);
    if (!m) return falla(errorMeta(CODIGOS.FALTA_PARAMETRO, `falta ${tipo}`));
    const link = texto(m.link);
    const id = texto(m.id);
    if (!link && !id) return falla(errorMeta(CODIGOS.FALTA_PARAMETRO, `${tipo} necesita link o id`));
    if (link && !/^https?:\/\//i.test(link)) return falla(errorMeta(CODIGOS.VALOR_INVALIDO, `${tipo}.link debe ser http(s)`));
    if (link && !ctx.linkPermitido(link)) {
      return falla(errorMeta(CODIGOS.VALOR_INVALIDO, `${tipo}.link: el simulador solo descarga adjuntos de Chatwoot`));
    }
    if (!link && id && !ctx.mediaExiste(id)) return falla(errorMeta(CODIGOS.VALOR_INVALIDO, `${tipo}.id ${id} no existe en el simulador`));
    return listo({
      tipo: 'media',
      clase,
      link: link ?? undefined,
      mediaId: link ? undefined : (id ?? undefined),
      pie: texto(m.caption) ?? undefined,
      nombreArchivo: texto(m.filename) ?? undefined,
      voz: m.voice === true ? true : undefined,
    });
  }

  return falla(errorMeta(CODIGOS.TIPO_NO_SOPORTADO, `el simulador no imita mensajes de tipo "${tipo}"`));
}

function analizarInteractivo(valor: unknown, listo: (m: Saliente) => Resultado): Resultado {
  const i = objeto(valor);
  if (!i) return falla(errorMeta(CODIGOS.FALTA_PARAMETRO, 'falta interactive'));
  const subtipo = i.type;
  if (subtipo !== 'button' && subtipo !== 'list') {
    return falla(errorMeta(CODIGOS.TIPO_NO_SOPORTADO, `el simulador no imita interactive.type "${String(subtipo)}"`));
  }
  const cuerpoTexto = texto(objeto(i.body)?.text);
  if (!cuerpoTexto) return falla(errorMeta(CODIGOS.FALTA_PARAMETRO, 'falta interactive.body.text'));

  // Chatwoot manda `action` como CADENA JSON (base_service.rb:110 y :118,
  // `JSON.generate`), no como objeto. Se aceptan las dos formas.
  let accion: Record<string, unknown> | null = null;
  if (typeof i.action === 'string') {
    try {
      accion = objeto(JSON.parse(i.action));
    } catch {
      accion = null;
    }
  } else {
    accion = objeto(i.action);
  }
  if (!accion) return falla(errorMeta(CODIGOS.PARAMETRO_INVALIDO, 'interactive.action no es un objeto JSON'));

  if (subtipo === 'button') {
    const botones = Array.isArray(accion.buttons) ? accion.buttons : [];
    const opciones: Opcion[] = [];
    for (const b of botones) {
      const reply = objeto(objeto(b)?.reply);
      const id = texto(reply?.id);
      const titulo = texto(reply?.title);
      if (!id || !titulo) return falla(errorMeta(CODIGOS.FALTA_PARAMETRO, 'cada botón necesita reply.id y reply.title'));
      opciones.push({ id, titulo });
    }
    if (opciones.length < 1 || opciones.length > 3) return falla(errorMeta(CODIGOS.VALOR_INVALIDO, 'interactive button: de 1 a 3 botones'));
    return listo({ tipo: 'interactivo', subtipo, texto: cuerpoTexto, opciones });
  }

  const secciones = Array.isArray(accion.sections) ? accion.sections : [];
  const opciones: Opcion[] = [];
  for (const s of secciones) {
    const filas = Array.isArray(objeto(s)?.rows) ? (objeto(s)!.rows as unknown[]) : [];
    for (const f of filas) {
      const fila = objeto(f);
      const id = texto(fila?.id);
      const titulo = texto(fila?.title);
      if (!id || !titulo) return falla(errorMeta(CODIGOS.FALTA_PARAMETRO, 'cada fila necesita id y title'));
      opciones.push({ id, titulo, descripcion: texto(fila?.description) ?? undefined });
    }
  }
  if (opciones.length < 1 || opciones.length > 10) return falla(errorMeta(CODIGOS.VALOR_INVALIDO, 'interactive list: de 1 a 10 filas'));
  return listo({ tipo: 'interactivo', subtipo, texto: cuerpoTexto, opciones, botonLista: texto(accion.button) ?? 'Ver opciones' });
}

/** Respuesta de aceptación (messages_send-messages.md:130-147). */
export function respuestaAceptado(envio: EnvioAnalizado, wamid: string) {
  return {
    messaging_product: 'whatsapp',
    contacts: [{ input: envio.entrada, wa_id: envio.destino }],
    messages: [{ id: wamid }],
  };
}
