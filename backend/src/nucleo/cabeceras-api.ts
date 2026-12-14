import type { NestExpressApplication } from '@nestjs/platform-express';

interface RespuestaConCabeceras {
  setHeader(nombre: string, valor: string): unknown;
}

/**
 * Cabeceras de seguridad de todas las respuestas de la API, también de los errores que da body-parser antes de
 * llegar a un controlador (por eso se registra antes que los lectores del cuerpo):
 *  · sin `X-Powered-By: Express`, que delata la plataforma;
 *  · `X-Content-Type-Options: nosniff`: el navegador no adivina otro tipo que el declarado (JSON, CSV, PDF…).
 * HSTS no va aquí: la pone el borde que termina el TLS (Caddy), y repetirla la duplicaba.
 */
export function cabecerasSegurasApi(aplicacion: NestExpressApplication): void {
  aplicacion.disable('x-powered-by');
  aplicacion.use((_peticion: unknown, respuesta: RespuestaConCabeceras, siguiente: () => void) => {
    respuesta.setHeader('X-Content-Type-Options', 'nosniff');
    siguiente();
  });
}
