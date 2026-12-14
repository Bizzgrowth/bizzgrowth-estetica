import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Optional, Param, ParseUUIDPipe, Post, Put, Query, Req, ServiceUnavailableException } from '@nestjs/common';
import { PERMISO_CONEXIONES } from '../../comun/contratos';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso, Publico } from '../../nucleo/decoradores';
import { ErrorNoAutenticado, ErrorProhibido } from '../../nucleo/errores-http';
import { AlmacenAppMeta } from './app-meta';
import { CasosRedes, ENTORNO_REDES } from './casos-redes';
import { configMeta, firmaMetaValida, modoComentarios } from './entorno-redes';

type Peticion = { contexto: Contexto };

/**
 * `/api/redes-sociales`: la pantalla «Instagram y Facebook» de «Conexiones». Todas las rutas con
 * `conexiones:administrar` (140; antes `redes:administrar`: solo ADMIN y la plataforma); sin él, 403 de la guardia y la petición no llega al caso de uso.
 * Ninguna es pública. AUDITORÍA no lo tiene (y, aunque lo tuviera, la guardia le niega todo método que escribe).
 *
 *   GET    /redes-sociales                 estado de conexión, interruptores, reglas y registro
 *   PUT    /redes-sociales/interruptores   { red, que: 'ia' | 'comentarios', encendido }
 *   POST   /redes-sociales/reglas          una regla nueva
 *   PUT    /redes-sociales/reglas/:id      editarla
 *   DELETE /redes-sociales/reglas/:id      borrarla
 * PUT /redes-sociales/reglas/:id/activa: { activa }, encenderla o apagarla
 * POST /redes-sociales/reglas/:id/duplicar: una copia apagada
 * POST /redes-sociales/simular: { red, cuenta, publicacion, texto }: qué pasaría, sin enviar nada
 * GET /redes-sociales/publicaciones?cuenta=: las publicaciones recientes de una cuenta conectada
 * Las de reglas e interruptores devuelven el estado completo, como el GET.
 */
@Controller('redes-sociales')
export class ControladorRedes {
  constructor(@Inject(CasosRedes) private readonly casos: CasosRedes) {}

  @Get()
  @Permiso(PERMISO_CONEXIONES)
  leer(@Req() p: Peticion) {
    return this.casos.leer(p.contexto);
  }

  @Put('interruptores')
  @Permiso(PERMISO_CONEXIONES)
  interruptor(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.interruptor(p.contexto, cuerpo);
  }

  @Post('reglas')
  @Permiso(PERMISO_CONEXIONES)
  crear(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.crearRegla(p.contexto, cuerpo);
  }

  @Put('reglas/:id')
  @Permiso(PERMISO_CONEXIONES)
  editar(@Req() p: Peticion, @Param('id', new ParseUUIDPipe()) id: string, @Body() cuerpo: unknown) {
    return this.casos.editarRegla(p.contexto, id, cuerpo);
  }

  @Delete('reglas/:id')
  @Permiso(PERMISO_CONEXIONES)
  borrar(@Req() p: Peticion, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.casos.borrarRegla(p.contexto, id);
  }

  @Put('reglas/:id/activa')
  @Permiso(PERMISO_CONEXIONES)
  activar(@Req() p: Peticion, @Param('id', new ParseUUIDPipe()) id: string, @Body() cuerpo: unknown) {
    return this.casos.activarRegla(p.contexto, id, cuerpo);
  }

  @Post('reglas/:id/duplicar')
  @Permiso(PERMISO_CONEXIONES)
  duplicar(@Req() p: Peticion, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.casos.duplicarRegla(p.contexto, id);
  }

  @Post('simular')
  @HttpCode(200)
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  simular(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.simular(p.contexto, cuerpo);
  }

  @Get('publicaciones')
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  publicaciones(@Req() p: Peticion, @Query('cuenta') cuenta?: string) {
    return this.casos.publicaciones(p.contexto, cuenta);
  }
}

interface PeticionWebhook {
  /** Lo deja `rawBody: true` de `main.ts`. */
  rawBody?: Buffer;
  headers: Record<string, string | string[] | undefined>;
}

function cabecera(p: PeticionWebhook, nombre: string): string | undefined {
  const v = p.headers[nombre];
  return Array.isArray(v) ? v[0] : v;
}

/**
 * `/api/webhooks/meta`: los avisos de Meta de comentarios nuevos (página: campo `feed`; Instagram: campo
 * `comments`). `@Publico()` porque no llega con sesión: lo autentica la firma `X-Hub-Signature-256` (HMAC-SHA256 del
 * cuerpo exacto con la clave secreta de la app, `CRM_META_APP_SECRETO`), comprobada antes de leer nada. Vive bajo
 * `/api/webhooks/`, fuera del límite por IP (`app.module.ts`); el nginx del panel la publica con el resto de `/api/`.
 *
 *  · GET: la verificación de Meta al suscribir el webhook (`hub.mode=subscribe`, `hub.verify_token`, `hub.challenge`):
 *    con el token correcto devuelve el `hub.challenge` en texto; si no, 403.
 *  · POST: sin secreto configurado, 503 (Meta reintenta; nada se lee); con la firma mal, 401; con
 *    `CRM_REDES_COMENTARIOS=apagado`, 200 sin hacer nada; si no, 200 enseguida y el CRM procesa en segundo plano.
 *
 * el secreto y el texto de verificación son los de la aplicación que pegó el negocio en «Conexiones» (o, sin ella,
 * los del `.env`). Con esa aplicación, este receptor es la dirección de avisos de Meta de la página y de Instagram, y los
 * avisos de mensajes pasan a Chatwoot tal cual (`CasosRedes.reenviarAChatwoot`), con los comentarios apagados o no.
 */
@Controller('webhooks/meta')
export class ControladorWebhookMeta {
  constructor(
    @Inject(CasosRedes) private readonly casos: Pick<CasosRedes, 'recibirAviso'> & Partial<Pick<CasosRedes, 'reenviarAChatwoot'>>,
    @Inject(ENTORNO_REDES) private readonly entorno: NodeJS.ProcessEnv,
    @Optional() @Inject(AlmacenAppMeta) private readonly app?: Pick<AlmacenAppMeta, 'actual'> | null,
  ) {}

  private config() {
    return configMeta(this.entorno, null, this.app?.actual() ?? null);
  }

  @Get()
  @Publico()
  @Header('Content-Type', 'text/plain; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  verificar(@Query() q: Record<string, unknown>): string {
    const hub = q['hub'] && typeof q['hub'] === 'object' ? (q['hub'] as Record<string, unknown>) : {};
    const modo = q['hub.mode'] ?? hub['mode'];
    const token = q['hub.verify_token'] ?? hub['verify_token'];
    const reto = q['hub.challenge'] ?? hub['challenge'];
    const esperado = this.config().tokenVerificacion;
    if (!esperado || modo !== 'subscribe' || typeof token !== 'string' || token !== esperado) throw new ErrorProhibido('Verificación de Meta rechazada.');
    if (typeof reto !== 'string' || !/^[0-9A-Za-z_-]{1,200}$/.test(reto)) throw new ErrorProhibido('Verificación de Meta sin reto.');
    return reto;
  }

  @Post()
  @Publico()
  @HttpCode(200)
  recibir(@Req() p: PeticionWebhook, @Body() cuerpo: unknown) {
    const secreto = this.config().appSecreto;
    if (!secreto) throw new ServiceUnavailableException('Los avisos de Meta no están configurados.');
    if (!firmaMetaValida(p.rawBody, cabecera(p, 'x-hub-signature-256'), secreto)) throw new ErrorNoAutenticado('Firma de Meta no válida.');
    this.casos.reenviarAChatwoot?.(p.rawBody, { 'x-hub-signature': cabecera(p, 'x-hub-signature'), 'x-hub-signature-256': cabecera(p, 'x-hub-signature-256') });
    if (modoComentarios(this.entorno) === 'apagado') return { recibido: true, procesado: false };
    const r = this.casos.recibirAviso(cuerpo);
    return { recibido: true, procesado: r.comentarios > 0 };
  }
}
