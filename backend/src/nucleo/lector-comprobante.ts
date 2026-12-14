import { CUERPO_COMPROBANTE_MAX_BYTES } from '../comun/contratos';

type Siguiente = (error?: unknown) => void;
type Middleware = (req: unknown, res: unknown, next: Siguiente) => void;
type FabricaLectorJson = (opciones: { limit: string | number }) => Middleware;

interface RespuestaMinima {
  headersSent?: boolean;
  status(codigo: number): { json(cuerpo: unknown): void };
}

/** ¿Es el error del lector JSON de Express por un cuerpo demasiado grande? */
function esCuerpoGrande(error: unknown): boolean {
  const e = error as { type?: unknown; status?: unknown; statusCode?: unknown } | null;
  return !!e && (e.type === 'entity.too.large' || e.status === 413 || e.statusCode === 413);
}

/**
 * Lector JSON de la ruta que sube el comprobante de un pago, con su propio tope
 * ({@link CUERPO_COMPROBANTE_MAX_BYTES}: el archivo de 5 MB en base64 y holgura). Un cuerpo mayor responde 413 con un
 * mensaje que el panel muestra tal cual; cualquier otro error del lector (JSON mal formado) sigue su camino.
 */
export function lectorComprobante(lectorJson: FabricaLectorJson): Middleware {
  const lector = lectorJson({ limit: CUERPO_COMPROBANTE_MAX_BYTES });
  return (req, res, next) => {
    lector(req, res, error => {
      if (error && esCuerpoGrande(error)) {
        const respuesta = res as RespuestaMinima;
        if (respuesta.headersSent) return;
        respuesta.status(413).json({
          codigo: 'validacion',
          mensaje: 'El comprobante pesa más de 5 MB.',
          detalles: [{ campo: 'contenidoBase64', mensaje: 'El comprobante pesa más de 5 MB.' }],
          solicitudId: 'sin-id',
        });
        return;
      }
      next(error);
    });
  };
}
