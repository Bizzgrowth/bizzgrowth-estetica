import { createHash, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { Almacen } from '../almacen';
import type { Configuracion } from '../configuracion';
import { Limitador } from '../limitador';
import { CODIGOS, errorMeta } from '../meta/errores';

/** Rutas de la API Graph simulada: `/{vNN.N}/…` y la descarga de media. */
export const RUTA_GRAPH = /^\/(v\d+\.\d+\/|whatsapp_business\/attachments\/?(\?|$))/;

/**
 * Un puerto, un papel. En el de Graph (red `interna`) solo hay Graph; en el
 * de la página (127.0.0.1 del servidor, túnel SSH) nunca hay Graph. Así,
 * quien abra la página no alcanza la API que usa Chatwoot, y al revés.
 */
export function separarPuertos(conf: Configuracion, almacen: Almacen, puertoGraphReal: () => number) {
  const limitador = new Limitador(conf.limiteGraphPorMinuto);
  return (req: Request, res: Response, next: NextFunction) => {
    const enGraph = req.socket.localPort === puertoGraphReal();
    const esGraph = RUTA_GRAPH.test(req.originalUrl);
    // DoS: límite por IP en el puerto Graph, con el error de límite de Meta (error-codes.md:58-69).
    if (enGraph && !limitador.permitir(req.socket.remoteAddress ?? '?')) {
      const e = errorMeta(CODIGOS.LIMITE, `más de ${conf.limiteGraphPorMinuto} peticiones por minuto`, 429);
      res.status(e.status).json(e.cuerpo);
      return;
    }
    if (enGraph && !esGraph) {
      const e = errorMeta(CODIGOS.PARAMETRO_INVALIDO, 'ruta desconocida en la API Graph simulada');
      res.status(e.status).json(e.cuerpo);
      return;
    }
    if (!enGraph && esGraph) {
      res.status(404).json({ error: 'No encontrado.' });
      return;
    }
    if (enGraph) {
      res.on('finish', () =>
        almacen.traza({
          tipo: 'graph',
          metodo: req.method,
          // El token de Chatwoot puede ir en la query (whatsapp_cloud_service.rb:66, :71): no se guarda.
          ruta: req.originalUrl.replace(/access_token=[^&]*/g, 'access_token=***'),
          codigo: res.statusCode,
          wamid: (res.locals.wamid as string | undefined) ?? undefined,
          detalle: (res.locals.detalle as string | undefined) ?? undefined,
        }),
      );
    }
    next();
  };
}

/**
 * Basic Auth de la página (usuario `simulador`, clave de SIMULADOR_CLAVE).
 * Comparación en tiempo constante sobre el hash (igual longitud siempre).
 * `/salud` queda libre para el healthcheck del contenedor.
 * Fuerza bruta: más de LIMITE_INTENTOS_CLAVE_POR_MINUTO contraseñas
 * equivocadas desde una IP en un minuto → 429 para esa IP hasta que pase el
 * minuto, aunque la siguiente sea la buena. Sin cabecera (el primer 401 del
 * navegador) no cuenta como intento.
 */
export function basicAuth(conf: Configuracion, puertoGraphReal: () => number) {
  const esperada = createHash('sha256').update(`simulador:${conf.clave}`).digest();
  const fallidos = new Limitador(conf.limiteIntentosClavePorMinuto);
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.socket.localPort === puertoGraphReal() || req.path === '/salud') return next();
    const ip = req.socket.remoteAddress ?? '?';
    const cabecera = req.headers.authorization ?? '';
    if (cabecera && fallidos.agotado(ip)) {
      res.status(429).json({ error: 'Demasiados intentos de contraseña: espera un minuto.' });
      return;
    }
    const m = /^Basic\s+([A-Za-z0-9+/=]+)$/.exec(cabecera);
    const dada = createHash('sha256').update(m ? Buffer.from(m[1]!, 'base64').toString('utf8') : '').digest();
    if (m && timingSafeEqual(esperada, dada)) {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; img-src 'self' blob:; media-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      );
      return next();
    }
    if (cabecera) fallidos.permitir(ip);
    res.setHeader('WWW-Authenticate', 'Basic realm="SIMULADOR Meta (datos ficticios)", charset="UTF-8"');
    res.status(401).json({ error: 'Se necesita la contraseña del simulador.' });
  };
}

/**
 * CSRF en la página: toda escritura (POST, PUT, PATCH, DELETE) tiene que ser
 * `application/json` (si no, 415: un formulario de otro sitio no puede mandar
 * JSON sin preflight) y venir del mismo origen: `Sec-Fetch-Site: same-origin`
 * o, si no está, `Origin` con el mismo host. Sin ninguna de las dos, 403.
 * `verificar.sh` manda `Origin` como un navegador.
 */
export function protegerEscrituras(puertoGraphReal: () => number) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.socket.localPort === puertoGraphReal() || ['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const tipo = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    if (tipo !== 'application/json') {
      res.status(415).json({ error: 'Solo application/json.' });
      return;
    }
    const sitio = req.headers['sec-fetch-site'];
    const origen = req.headers.origin;
    let mismoOrigen = false;
    if (typeof sitio === 'string') mismoOrigen = sitio === 'same-origin';
    else if (typeof origen === 'string') {
      try {
        mismoOrigen = new URL(origen).host === req.headers.host;
      } catch {
        mismoOrigen = false;
      }
    }
    if (typeof sitio === 'string' && typeof origen === 'string' && mismoOrigen) {
      try {
        mismoOrigen = new URL(origen).host === req.headers.host;
      } catch {
        mismoOrigen = false;
      }
    }
    if (!mismoOrigen) {
      res.status(403).json({ error: 'Petición de otro origen: rechazada.' });
      return;
    }
    next();
  };
}
