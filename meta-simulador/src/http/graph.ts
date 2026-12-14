import { All, Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Res } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import type { Response } from 'express';
import { Almacen } from '../almacen';
import { Configuracion } from '../configuracion';
import { Medios } from '../medios';
import { CODIGOS, errorMeta } from '../meta/errores';
import { adjunto } from './disposicion';
import { PLANTILLAS, paginarPlantillas } from '../meta/plantillas';
import { Simulador } from '../simulador';

/** Versión variable, como `/v13.0/`, `/v14.0/` o `/v24.0/` de Chatwoot (whatsapp_cloud_service.rb:120-126, :150). */
const V = ':version(v\\d+\\.\\d+)';

/**
 * API Graph simulada: solo lo que usa Chatwoot v4.17.1 (README ). Lo demás
 * responde un error con el formato de Meta.
 */
@Controller()
export class ControladorGraph {
  constructor(
    @Inject(Configuracion) private readonly conf: Configuracion,
    @Inject(Almacen) private readonly almacen: Almacen,
    @Inject(Medios) private readonly medios: Medios,
    @Inject(Simulador) private readonly simulador: Simulador,
  ) {}

  @Post(`${V}/:id/messages`)
  @HttpCode(200)
  mensajes(@Param('id') id: string, @Body() cuerpo: unknown, @Res({ passthrough: true }) res: Response) {
    const r = this.simulador.recibirEnvio(id, cuerpo);
    res.status(r.status);
    const aceptado = r.cuerpo as { messages?: { id: string }[]; error?: { message: string } };
    res.locals.wamid = aceptado.messages?.[0]?.id;
    res.locals.detalle = aceptado.error?.message ?? `type=${(cuerpo as { type?: string })?.type ?? '?'}`;
    return r.cuerpo;
  }

  /** whatsapp_cloud_service.rb:47-62 (sincronización) y :66 (validación del canal). */
  @Get(`${V}/:id/message_templates`)
  plantillas(@Param('id') id: string, @Query() q: Record<string, string>, @Res({ passthrough: true }) res: Response) {
    if (id !== this.conf.negocio.wabaId) return this.error(res, `WABA ${id} no existe en el simulador`);
    const r = paginarPlantillas(PLANTILLAS, { limit: q.limit, after: q.after });
    res.status(r.status);
    return r.cuerpo;
  }

  /** whatsapp_cloud_service.rb:71-73: la validación busca el phone_number_id en el WABA. */
  @Get(`${V}/:id/phone_numbers`)
  numeros(@Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    if (id !== this.conf.negocio.wabaId) return this.error(res, `WABA ${id} no existe en el simulador`);
    return { data: [{ id: this.conf.negocio.phoneNumberId }] };
  }

  /** whatsapp_cloud_service.rb:95-97 + incoming_message_whatsapp_cloud_service.rb:11-22: Chatwoot lee `url`. */
  @Get(`${V}/:id`)
  medio(@Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    const m = this.almacen.medio(id);
    if (!m) return this.error(res, `el objeto ${id} no existe en el simulador`);
    return { messaging_product: 'whatsapp', url: this.medios.urlDescarga(id), mime_type: m.mime, sha256: m.sha256, file_size: m.tamano, id };
  }

  /**
   * Descarga del archivo (Down.download con las cabeceras del canal). El
   * nombre va en Content-Disposition: Down 5.4.0 lo toma de ahí
   * (down/net_http.rb:382-384).
   */
  @Get('whatsapp_business/attachments')
  descargar(@Query() q: Record<string, string>, @Res() res: Response) {
    const m = q.mid ? this.almacen.medio(q.mid) : undefined;
    if (!m || !this.medios.descargaValida(q.mid!, q.ext ?? '', q.hash ?? '')) {
      res.status(404).type('text/plain').send('URL de descarga no válida o caducada.');
      return;
    }
    let datos: Buffer;
    try {
      datos = readFileSync(this.almacen.rutaMedio(m));
    } catch {
      res.status(404).type('text/plain').send('El archivo ya no está (TTL).');
      return;
    }
    res.setHeader('Content-Type', m.mime);
    res.setHeader('Content-Length', String(datos.length));
    res.setHeader('Content-Disposition', adjunto(m.nombre));
    res.status(200).end(datos);
  }

  @All(`${V}/*`)
  noSoportado(@Res({ passthrough: true }) res: Response) {
    return this.error(res, 'el simulador no imita esta llamada de la API Graph');
  }

  private error(res: Response, detalle: string) {
    const e = errorMeta(CODIGOS.PARAMETRO_INVALIDO, detalle);
    res.status(e.status);
    res.locals.detalle = detalle;
    return e.cuerpo;
  }
}
