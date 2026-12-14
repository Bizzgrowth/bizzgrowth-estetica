import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Query, Res } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Response } from 'express';
import { Almacen, type Mensaje } from '../almacen';
import { Configuracion } from '../configuracion';
import type { Fetch } from '../emisor';
import { MUESTRAS } from '../medios';
import { adjunto } from './disposicion';
import { Simulador } from '../simulador';

export const FETCH = Symbol('FETCH');

/** Lo que ve la página de un mensaje: sin el cuerpo crudo ni la clave de idempotencia. */
function vista(m: Mensaje) {
  const { cuerpoCrudo: _c, idempotencia: _i, ...resto } = m;
  return resto;
}

/**
 * Página tipo WhatsApp y API de pruebas (puerto 4301, detrás de Basic Auth).
 * `verificar.sh` usa esta misma API.
 */
@Controller()
export class ControladorPagina {
  constructor(
    @Inject(Configuracion) private readonly conf: Configuracion,
    @Inject(Almacen) private readonly almacen: Almacen,
    @Inject(Simulador) private readonly simulador: Simulador,
    @Inject(FETCH) private readonly fetchFn: Fetch,
  ) {}

  /** Healthcheck del contenedor (sin contraseña). */
  @Get('salud')
  salud() {
    return { estado: 'ok', version: this.almacen.version };
  }

  /** Estado completo si cambió desde `version`; 204 si no (la página sondea). */
  @Get('api/estado')
  estado(@Query('version') version: string | undefined, @Res({ passthrough: true }) res: Response) {
    const e = this.almacen.instantanea();
    if (version !== undefined && Number(version) === e.version) {
      res.status(204);
      return;
    }
    return {
      version: e.version,
      negocio: { nombre: this.conf.negocio.nombreVerificado, numero: this.conf.negocio.numero },
      ttlHoras: this.conf.ttlHoras,
      muestras: MUESTRAS.map(({ id, tipo, titulo }) => ({ id, tipo, titulo })),
      clientes: e.clientes,
      mensajes: e.mensajes.map(vista),
    };
  }

  @Get('api/clientes/:telefono/mensajes')
  mensajes(@Param('telefono') telefono: string) {
    return this.almacen.mensajesDe(telefono.replace(/\D/g, '')).map(vista);
  }

  /** La «cliente» escribe: construye el payload de Meta y lo entrega firmado a Chatwoot. */
  @Post('simular/entrante')
  @HttpCode(200)
  async entrante(@Body() cuerpo: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    const r = await this.simulador.entrante(cuerpo ?? {});
    if (!r.ok) {
      res.status(r.status);
      return { error: r.error };
    }
    return { wamid: r.wamid, entrega: r.entrega, repetido: r.repetido };
  }

  @Post('api/mensajes/:wamid/reenviar')
  @HttpCode(200)
  async reenviar(@Param('wamid') wamid: string, @Res({ passthrough: true }) res: Response) {
    const r = await this.simulador.reenviar(wamid);
    if (!r.ok) {
      res.status(r.status);
      return { error: r.error };
    }
    return { wamid: r.wamid, entrega: r.entrega };
  }

  @Get('api/media/:id')
  media(@Param('id') id: string, @Res() res: Response) {
    const m = this.almacen.medio(id);
    if (!m) {
      res.status(404).json({ error: 'No existe (o pasó el TTL).' });
      return;
    }
    try {
      const datos = readFileSync(this.almacen.rutaMedio(m));
      res.setHeader('Content-Type', m.mime);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      // Solo imágenes y audios se muestran en la página; lo demás (lo que
      // mande Chatwoot: PDF, HTML, SVG…) se descarga, nunca se abre en el
      // origen del simulador.
      if (!/^(image\/(jpeg|png|gif|webp)|audio\/)/i.test(m.mime)) {
        res.setHeader('Content-Disposition', adjunto(m.nombre));
      }
      res.status(200).end(datos);
    } catch {
      res.status(404).json({ error: 'El archivo ya no está.' });
    }
  }

  @Get('api/trazas')
  trazas() {
    return this.almacen.instantanea().trazas.slice(-300);
  }

  /**
   * Verificación del webhook como la hace Meta al configurarlo: GET con
   * hub.mode, hub.challenge y hub.verify_token; vale si responde 200 con el
   * challenge (meta/fuentes/webhooks_create-webhook-endpoint.md:25-48).
   * Chatwoot compara con provider_config.webhook_verify_token
   * (whatsapp_controller.rb:19-23).
   */
  @Post('api/suscripcion')
  @HttpCode(200)
  async suscripcion() {
    const challenge = randomBytes(6).readUIntBE(0, 6).toString();
    const url = `${this.conf.urlWebhook}?hub.mode=subscribe&hub.challenge=${challenge}&hub.verify_token=${encodeURIComponent(this.conf.negocio.verifyToken)}`;
    try {
      const r = await this.fetchFn(url, { signal: AbortSignal.timeout(10_000) });
      const texto = (await r.text()).trim().replace(/^"|"$/g, '');
      const ok = r.status === 200 && texto === challenge;
      this.almacen.traza({ tipo: 'webhook', metodo: 'GET', ruta: '/webhooks/whatsapp/… (verificación)', codigo: r.status, detalle: ok ? 'verificado' : 'no verificado' });
      return { ok, codigo: r.status };
    } catch (error) {
      return { ok: false, codigo: null, detalle: (error as Error).message };
    }
  }

  @Delete('api/datos')
  borrar() {
    this.almacen.borrarTodo();
    return { ok: true };
  }
}
