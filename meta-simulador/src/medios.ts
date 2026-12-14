import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Almacen, Medio } from './almacen';
import type { Configuracion } from './configuracion';
import type { Fetch } from './emisor';
import { Limitador } from './limitador';
import { nuevoMediaId } from './meta/formato';

/**
 * Los únicos adjuntos que puede mandar una «cliente»: archivos generados para
 * el simulador (muestras/), sin datos de nadie. No hay subida de archivos.
 */
export const MUESTRAS = [
  { id: 'foto-ejemplo', tipo: 'imagen', archivo: 'foto-ejemplo.jpg', mime: 'image/jpeg', titulo: 'Foto de prueba (ejemplo)' },
  { id: 'foto-producto', tipo: 'imagen', archivo: 'foto-producto.jpg', mime: 'image/jpeg', titulo: 'Foto de prueba (producto)' },
  // Nota de voz como las de WhatsApp: OGG/Opus. `[VERIFICAR]` el mime exacto que manda Meta.
  { id: 'nota-de-voz', tipo: 'audio', archivo: 'nota-de-voz.ogg', mime: 'audio/ogg; codecs=opus', titulo: 'Nota de voz de prueba' },
  { id: 'documento', tipo: 'documento', archivo: 'documento-prueba.pdf', mime: 'application/pdf', titulo: 'Documento PDF de prueba' },
] as const;

export type Muestra = (typeof MUESTRAS)[number];

/** Tope de descarga: el de audio de WhatsApp (16 MB) `[VERIFICAR]`; más grande → 131053. */
export const MAX_BYTES = 16 * 1024 * 1024;

export class Medios {
  private readonly limiteDescargas: Limitador;

  constructor(
    private readonly conf: Configuracion,
    private readonly almacen: Almacen,
    private readonly fetchFn: Fetch = fetch,
  ) {
    this.limiteDescargas = new Limitador(conf.limiteDescargasPorMinuto);
  }

  /** SSRF: solo enlaces cuyo origen sea el de Chatwoot (interno o público). */
  linkPermitido(link: string): boolean {
    try {
      return this.conf.origenesDeAdjuntos.includes(new URL(link).origin);
    } catch {
      return false;
    }
  }

  /** DoS: cuenta una descarga contra el límite por minuto; false si ya no quedan. */
  reservarDescarga(): boolean {
    return this.limiteDescargas.permitir('todas');
  }

  muestra(id: string): Muestra | undefined {
    return MUESTRAS.find((m) => m.id === id);
  }

  /** Nuevo medio (id nuevo, como cada subida a Meta) que apunta a un archivo de muestra. */
  desdeMuestra(m: Muestra): Medio {
    const datos = readFileSync(join(this.conf.muestrasDir, m.archivo));
    const medio: Medio = {
      id: nuevoMediaId(),
      mime: m.mime,
      sha256: createHash('sha256').update(datos).digest('hex'),
      tamano: datos.length,
      nombre: m.archivo,
      ruta: `muestra:${m.archivo}`,
      creado: new Date().toISOString(),
    };
    this.almacen.cambiar((e) => e.medios.push(medio));
    return medio;
  }

  /**
   * Descarga el enlace de un adjunto saliente, como hace Meta. Los enlaces de
   * Chatwoot salen con su URL pública (`file.blob.url`, attachment.rb:62-65):
   * si empiezan por `CHATWOOT_URL_PUBLICA` se piden por la red interna.
   */
  async descargar(link: string, nombreSugerido?: string): Promise<{ ok: true; medio: Medio } | { ok: false; detalle: string }> {
    if (!this.linkPermitido(link)) return { ok: false, detalle: 'enlace fuera de Chatwoot: no se descarga' };
    const url = this.conf.chatwootUrlPublica && link.startsWith(this.conf.chatwootUrlPublica)
      ? this.conf.chatwootUrl + link.slice(this.conf.chatwootUrlPublica.length)
      : link;
    try {
      // Sin seguir redirecciones: una redirección podría llevar fuera de Chatwoot (SSRF).
      const r = await this.fetchFn(url, { signal: AbortSignal.timeout(15_000), redirect: 'manual' });
      if (r.status >= 300 && r.status < 400) return { ok: false, detalle: `el enlace redirige (${r.status}): no se sigue` };
      if (!r.ok) return { ok: false, detalle: `el enlace respondió ${r.status}` };
      const leido = await leerConTope(r, MAX_BYTES);
      if (!leido.ok) return leido;
      const datos = leido.datos;
      if (datos.length === 0) return { ok: false, detalle: 'el enlace devolvió un archivo vacío' };
      const id = nuevoMediaId();
      writeFileSync(join(this.almacen.dirMedia, id), datos);
      const medio: Medio = {
        id,
        mime: (r.headers.get('content-type') ?? 'application/octet-stream').split(';')[0]!.trim(),
        sha256: createHash('sha256').update(datos).digest('hex'),
        tamano: datos.length,
        nombre: nombreSugerido || decodeURIComponent(new URL(url).pathname.split('/').pop() || id),
        ruta: `media/${id}`,
        creado: new Date().toISOString(),
      };
      this.almacen.cambiar((e) => e.medios.push(medio));
      return { ok: true, medio };
    } catch (error) {
      return { ok: false, detalle: (error as Error).message };
    }
  }

  /** URL de descarga con caducidad y firma, para la respuesta de `GET /{version}/{media_id}`. */
  urlDescarga(id: string, ahora: Date = new Date()): string {
    const ext = String(Math.floor(ahora.getTime() / 1000) + this.conf.validezDescargaS);
    return `${this.conf.urlPropia}/whatsapp_business/attachments/?mid=${id}&ext=${ext}&hash=${this.huella(id, ext)}`;
  }

  descargaValida(mid: string, ext: string, hash: string, ahora: Date = new Date()): boolean {
    if (!/^\d+$/.test(ext) || Number(ext) < Math.floor(ahora.getTime() / 1000)) return false;
    const esperada = Buffer.from(this.huella(mid, ext));
    const dada = Buffer.from(hash ?? '');
    return esperada.length === dada.length && timingSafeEqual(esperada, dada);
  }

  private huella(id: string, ext: string): string {
    return createHmac('sha256', this.conf.negocio.appSecret).update(`${id}.${ext}`).digest('base64url').slice(0, 22);
  }
}

/** Lee el cuerpo por partes y corta en cuanto pasa del tope (no carga 1 GB para luego rechazarlo). */
async function leerConTope(r: Response, tope: number): Promise<{ ok: true; datos: Buffer } | { ok: false; detalle: string }> {
  const declarado = Number(r.headers.get('content-length') ?? '0');
  if (declarado > tope) {
    await r.body?.cancel().catch(() => undefined);
    return { ok: false, detalle: `el archivo pasa de ${tope} bytes` };
  }
  if (!r.body) return { ok: true, datos: Buffer.alloc(0) };
  const lector = r.body.getReader();
  const partes: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await lector.read();
    if (done) break;
    total += value.byteLength;
    if (total > tope) {
      await lector.cancel().catch(() => undefined);
      return { ok: false, detalle: `el archivo pasa de ${tope} bytes` };
    }
    partes.push(value);
  }
  return { ok: true, datos: Buffer.concat(partes) };
}
