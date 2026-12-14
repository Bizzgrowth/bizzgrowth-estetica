import { Body, Controller, Get, Inject, Param, Post, Put, Req, Res, UseGuards } from '@nestjs/common';
import {
  PAGINA_DEMASIADOS_INTENTOS,
  PAGINA_ENLACE_INVALIDO,
  PAGINA_ENLACE_NO_DISPONIBLE,
  PAGINA_ENLACE_USADO,
  PAGINA_ENLACE_VENCIDO,
  venceEnPalabras,
} from '../../comun/contratos';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso, Publico } from '../../nucleo/decoradores';
import { GuardiaServicio } from '../../nucleo/guardia-servicio';
import { ipDelCliente } from '../../nucleo/traza';
import { disposicion } from './controlador-documental';
import { CasosEnvioDocumental, type EstadoApertura } from './envio-documental';

interface Peticion {
  contexto: Contexto;
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
}

/** Lo mínimo de `express.Response` que se usa aquí. */
interface RespuestaHttp {
  status(codigo: number): RespuestaHttp;
  setHeader(nombre: string, valor: string): void;
  send(cuerpo: string | Buffer): void;
}

/**
 * Documentos › «Enviar por chat» desde el panel (`documento:leer`, y la categoría visible en el caso de uso) y su
 * configuración (`documento:administrar`). Va antes que `ControladorDocumental` (sus rutas no chocan con `:id`).
 */
@Controller('documentos')
export class ControladorEnvioDocumental {
  constructor(@Inject(CasosEnvioDocumental) private readonly casos: CasosEnvioDocumental) {}

  @Get('envio/ajustes')
  @Permiso('documento:leer')
  ajustes(@Req() p: Peticion) {
    return this.casos.ajustes(p.contexto);
  }

  @Put('envio/ajustes')
  @Permiso('documento:administrar')
  cambiarAjustes(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.cambiarAjustes(p.contexto, cuerpo);
  }

  @Post('envios/:envioId/anular')
  @Permiso('documento:leer')
  anular(@Req() p: Peticion, @Param('envioId') envioId: string) {
    return this.casos.anular(p.contexto, envioId);
  }

  @Post(':id/enviar')
  @Permiso('documento:leer')
  enviar(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.enviarDesdeElPanel(p.contexto, id, cuerpo);
  }

  @Get(':id/envios')
  @Permiso('documento:leer')
  envios(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.envios(p.contexto, id);
  }

  @Put(':id/ia')
  @Permiso('documento:administrar')
  cambiarIa(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.cambiarIa(p.contexto, id, cuerpo);
  }
}

/** El agente pide el mensaje con un enlace nuevo de un documento que la IA puede enviar (token de servicio). */
@Controller('interno/agente/documentos')
@Publico()
@UseGuards(GuardiaServicio)
export class ControladorEnlaceAgente {
  constructor(@Inject(CasosEnvioDocumental) private readonly casos: CasosEnvioDocumental) {}

  @Post(':id/enlace')
  enlace(@Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.enlaceParaElAgente(id, cuerpo);
  }
}

/** Intentos con un código que no existe, por IP: como mucho {@link FALLOS_MAXIMOS} en {@link VENTANA_FALLOS_MS}. */
export const FALLOS_MAXIMOS = 10;
export const VENTANA_FALLOS_MS = 15 * 60_000;

/** Cuenta los intentos fallidos por IP en memoria del proceso (un solo contenedor de API, como `Limitador`). */
export class IntentosEnlace {
  private readonly fallos = new Map<string, { cuenta: number; expira: number }>();

  bloqueado(ip: string, ahora = Date.now()): boolean {
    const marca = this.fallos.get(ip);
    return marca !== undefined && marca.expira > ahora && marca.cuenta >= FALLOS_MAXIMOS;
  }

  /** Segundos que faltan para que se levante el tope de `ip` (al menos 1). */
  segundosParaVolver(ip: string, ahora = Date.now()): number {
    const marca = this.fallos.get(ip);
    return marca ? Math.max(1, Math.ceil((marca.expira - ahora) / 1000)) : 1;
  }

  fallo(ip: string, ahora = Date.now()): void {
    if (this.fallos.size > 10_000) for (const [clave, m] of this.fallos) if (m.expira <= ahora) this.fallos.delete(clave);
    const marca = this.fallos.get(ip);
    if (!marca || marca.expira <= ahora) this.fallos.set(ip, { cuenta: 1, expira: ahora + VENTANA_FALLOS_MS });
    else marca.cuenta += 1;
  }
}

function escapar(texto: string): string {
  return texto.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

const MENSAJE: Readonly<Record<Exclude<EstadoApertura, 'ok'>, string>> = {
  invalido: PAGINA_ENLACE_INVALIDO,
  vencido: PAGINA_ENLACE_VENCIDO,
  usado: PAGINA_ENLACE_USADO,
  no_disponible: PAGINA_ENLACE_NO_DISPONIBLE,
};

/**
 * La página del enlace: sin scripts ni nada de fuera, con el estilo en la misma página. Con el documento disponible,
 * su título, hasta cuándo sirve y el botón «Abrir el documento» (un formulario POST: las vistas previas de WhatsApp
 * solo leen la página y no gastan aperturas). Pura.
 */
export function paginaEnlace(contenido: { titulo?: string; mensaje: string; venceEn?: string; quedan?: number; abrir?: boolean }): string {
  const cuerpo = contenido.abrir
    ? `<h1>${escapar(contenido.titulo ?? 'Documento')}</h1>
       <p>${escapar(contenido.mensaje)}</p>
       <form method="post"><button type="submit">Abrir el documento</button></form>`
    : `<h1>Documento del negocio</h1><p role="alert">${escapar(contenido.mensaje)}</p>`;
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow, noarchive">
<meta name="referrer" content="no-referrer">
<title>Documento del negocio</title>
<style>
  :root { color-scheme: light dark; --fondo: #f6f4f1; --tarjeta: #ffffff; --texto: #2b2622; --suave: #6b625b; --boton: #7a5c48; }
  @media (prefers-color-scheme: dark) { :root { --fondo: #1d1a18; --tarjeta: #2a2623; --texto: #f1ece7; --suave: #c4bab1; --boton: #b08a70; } }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 1rem; background: var(--fondo); color: var(--texto);
         font: 1rem/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  main { width: 100%; max-width: 28rem; background: var(--tarjeta); border-radius: 1rem; padding: 1.5rem; box-shadow: 0 0.25rem 1.5rem rgb(0 0 0 / 0.08); }
  h1 { font-size: 1.25rem; line-height: 1.3; margin: 0 0 0.75rem; overflow-wrap: anywhere; }
  p { margin: 0 0 1.25rem; color: var(--suave); }
  button { width: 100%; padding: 0.875rem 1rem; border: 0; border-radius: 0.75rem; background: var(--boton); color: #fff; font: inherit; font-weight: 600; cursor: pointer; }
  button:focus-visible { outline: 0.1875rem solid var(--texto); outline-offset: 0.125rem; }
</style>
</head>
<body><main>${cuerpo}</main></body>
</html>`;
}

/** Cabeceras de la página y del archivo: sin caché, fuera de los buscadores, sin enmarcar y sin decir de dónde vino. */
function cabecerasPrivadas(res: RespuestaHttp): void {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
}

/** Tipos que el navegador muestra solo; el Word se descarga. */
const SE_MUESTRAN = new Set(['application/pdf', 'image/jpeg', 'image/png', 'text/plain']);

/**
 * El enlace que recibe el cliente: `GET /api/d/<código>` muestra la página (no gasta aperturas) y
 * `POST /api/d/<código>` abre el documento (gasta una). Público: sin sesión ni token; lo protege el código (aleatorio,
 * de 43 caracteres, del que el CRM solo guarda la huella), el vencimiento, el tope de aperturas y el tope de intentos
 * fallidos por IP. Nunca dice dónde está guardado el archivo.
 */
@Controller('d')
@Publico()
export class ControladorEnlaceDocumento {
  private readonly intentos = new IntentosEnlace();

  constructor(@Inject(CasosEnvioDocumental) private readonly casos: CasosEnvioDocumental) {}

  @Get(':codigo')
  async ver(@Param('codigo') codigo: string, @Req() p: Peticion, @Res() res: RespuestaHttp): Promise<void> {
    const ip = this.ip(p);
    if (this.intentos.bloqueado(ip)) return this.demasiados(res, ip);
    const r = await this.casos.consultar(codigo);
    if (r.estado !== 'ok') {
      if (r.estado === 'invalido') this.intentos.fallo(ip);
      return this.pagina(res, r.estado === 'invalido' ? 404 : 410, { mensaje: MENSAJE[r.estado] });
    }
    const veces = r.quedan === 1 ? 'una vez más' : `${r.quedan} veces más`;
    return this.pagina(res, 200, {
      abrir: true,
      titulo: r.titulo,
      mensaje: `Este enlace sirve hasta el ${venceEnPalabras(r.venceEn!)} y se puede abrir ${veces}.`,
    });
  }

  @Post(':codigo')
  async abrir(@Param('codigo') codigo: string, @Req() p: Peticion, @Res() res: RespuestaHttp): Promise<void> {
    const ip = this.ip(p);
    if (this.intentos.bloqueado(ip)) return this.demasiados(res, ip);
    const r = await this.casos.abrir(codigo);
    if (r.estado !== 'ok') {
      if (r.estado === 'invalido') this.intentos.fallo(ip);
      return this.pagina(res, r.estado === 'invalido' ? 404 : 410, { mensaje: MENSAJE[r.estado] });
    }
    cabecerasPrivadas(res);
    res.setHeader('Content-Type', r.tipoMime === 'text/plain' ? 'text/plain; charset=utf-8' : r.tipoMime);
    const descarga = disposicion(r.nombre);
    res.setHeader('Content-Disposition', SE_MUESTRAN.has(r.tipoMime) ? descarga.replace(/^attachment/, 'inline') : descarga);
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    res.status(200).send(r.contenido);
  }

  /** 429 con `Retry-After`: los segundos que faltan para que se levante el tope de esa IP. */
  private demasiados(res: RespuestaHttp, ip: string): void {
    res.setHeader('Retry-After', String(this.intentos.segundosParaVolver(ip)));
    return this.pagina(res, 429, { mensaje: PAGINA_DEMASIADOS_INTENTOS });
  }

  private ip(p: Peticion): string {
    const xff = p.headers?.['x-forwarded-for'];
    return ipDelCliente(Array.isArray(xff) ? xff.join(',') : (xff ?? ''), p.ip).ip ?? p.ip ?? 'desconocida';
  }

  private pagina(res: RespuestaHttp, codigo: number, contenido: Parameters<typeof paginaEnlace>[0]): void {
    cabecerasPrivadas(res);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
    res.status(codigo).send(paginaEnlace(contenido));
  }
}
