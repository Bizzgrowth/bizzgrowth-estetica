import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException } from '@nestjs/common';
import { ErrorAplicacion } from './errores-http';

interface RespuestaHttp {
  status(codigo: number): { json(cuerpo: unknown): void };
}

interface PeticionConId {
  solicitudId?: string;
  method?: string;
}

@Catch()
export class FiltroErrores implements ExceptionFilter {
  catch(excepcion: unknown, host: ArgumentsHost): void {
    const contexto = host.switchToHttp();
    const respuesta = contexto.getResponse<RespuestaHttp>();
    const peticion = contexto.getRequest<PeticionConId>();
    const solicitudId = peticion.solicitudId ?? 'sin-id';
    if (excepcion instanceof ErrorAplicacion) {
      respuesta.status(excepcion.estadoHttp).json({
        codigo: excepcion.codigo,
        mensaje: excepcion.message,
        detalles: excepcion.detalles,
        solicitudId,
      });
      return;
    }
    // Las excepciones del propio Nest (ruta inexistente, método no permitido) y los 4xx de los middlewares de Express
    // que leen el cuerpo (body-parser: cuerpo demasiado grande, JSON mal formado) conservan su código: convertirlos en
    // 500 le decía al panel que el servidor se rompió cuando en realidad la petición estaba mal, y llenaba el log de
    // falsos fallos que tapan los de verdad. No se reenvía el cuerpo original porque delata rutas internas.
    const estado = estadoConservado(excepcion);
    if (estado !== null) {
      respuesta.status(estado).json({
        codigo: estado === 404 ? 'no_encontrado' : 'solicitud_invalida',
        mensaje: mensajeConservado(estado),
        detalles: [],
        solicitudId,
      });
      return;
    }

    // Un borrado que choca con una llave foránea (23503 de PostgreSQL): el registro tiene otros que dependen de él y la
    // base no los deja huérfanos. Los borrados del CRM revisan antes qué lo impide y lo dicen con detalle; esto es la red
    // para el que no lo revisa: un 409 que dice qué pasó, no un 500. Queda en el log para añadir esa revisión.
    if (peticion.method === 'DELETE' && esViolacionLlaveForanea(excepcion)) {
      const { constraint, table } = excepcion as { constraint?: string; table?: string };
      console.error(JSON.stringify({ solicitudId, nombre: 'borrado_con_dependencias', restriccion: constraint, tabla: table }));
      respuesta.status(409).json({
        codigo: 'conflicto',
        mensaje: 'No se puede borrar porque tiene otros registros ligados que se conservan. Si ya no se usa, desactívalo o archívalo.',
        detalles: [],
        solicitudId,
      });
      return;
    }

    // Al cliente se le devuelve un mensaje genérico —no se filtran detalles
    // internos—, pero en el log queda lo necesario para diagnosticar: sin el
    // mensaje y la traza, un 500 en producción es imposible de investigar.
    const nombre = excepcion instanceof Error ? excepcion.name : 'Error';
    const mensaje = excepcion instanceof Error ? excepcion.message : String(excepcion);
    const traza = excepcion instanceof Error ? excepcion.stack : undefined;
    console.error(JSON.stringify({ solicitudId, nombre, mensaje, traza }));
    respuesta.status(500).json({
      codigo: 'error_interno',
      mensaje: 'No pudimos completar la solicitud.',
      detalles: [],
      solicitudId,
    });
  }
}

/**
 * El código HTTP que se respeta, o `null` si es un fallo del servidor. Un `HttpException` conserva siempre el suyo
 * (Nest ya convierte el JSON mal formado de body-parser en un 400). Un error de otro middleware de Express
 * (body-parser con `type: 'entity.too.large'` y los demás de `http-errors`) lo conserva si es un 4xx, en `status` o
 * `statusCode`: es culpa de la petición, no del servidor.
 */
function estadoConservado(excepcion: unknown): number | null {
  if (excepcion instanceof HttpException) return excepcion.getStatus();
  if (typeof excepcion !== 'object' || excepcion === null) return null;
  const { status, statusCode } = excepcion as { status?: unknown; statusCode?: unknown };
  const estado = typeof status === 'number' ? status : typeof statusCode === 'number' ? statusCode : null;
  return estado !== null && Number.isInteger(estado) && estado >= 400 && estado < 500 ? estado : null;
}

function mensajeConservado(estado: number): string {
  if (estado === 404) return 'No encontramos lo que buscas.';
  if (estado === 413) return 'Lo que enviaste es demasiado grande. Si es un archivo, usa uno más liviano.';
  return 'No pudimos procesar la solicitud.';
}

function esViolacionLlaveForanea(excepcion: unknown): boolean {
  return typeof excepcion === 'object' && excepcion !== null && (excepcion as { code?: unknown }).code === '23503';
}
