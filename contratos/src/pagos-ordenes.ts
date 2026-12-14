import type { DetalleCampo } from './errores';

/**
 * Lo que entra por «Pagos» y «Órdenes»: topes, tipos y el comprobante. La API valida con estas funciones y el panel
 * muestra los mismos topes (largo máximo, cantidad máxima, tamaño del archivo), así que lo que el panel deja enviar
 * es lo que la API acepta.
 */

//*********************************************************//
//****  Topes                                           ****//
//*********************************************************//

export const CONCEPTO_PAGO_MIN = 3;
/** El largo de `pagos.concepto` (varchar(200)). */
export const CONCEPTO_PAGO_MAX = 200;
/** Un cobro del negocio nunca pasa de cincuenta millones de pesos; más es un error de digitación. */
export const MONTO_PAGO_MAX_COP = 50_000_000;
export const MOTIVO_RECHAZO_MIN = 3;
export const MOTIVO_RECHAZO_MAX = 300;

/** Tipos de comprobante que se reciben: foto (JPG, PNG, WEBP) o PDF. */
export const TIPOS_COMPROBANTE = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;
export type TipoComprobante = (typeof TIPOS_COMPROBANTE)[number];
/** Tamaño máximo del archivo del comprobante: una foto de celular pesa de 1 a 3 MB. */
export const TAMANO_MAXIMO_COMPROBANTE = 5 * 1024 * 1024;
/**
 * Tamaño mínimo del comprobante: una foto o un PDF que se pueda leer pesa varios KB; menos de 1 KB es un archivo vacío,
 * cortado o inventado.
 */
export const TAMANO_MINIMO_COMPROBANTE = 1024;
/** El largo de `comprobantes.nombre_archivo` (varchar(200)). */
export const NOMBRE_COMPROBANTE_MAX = 200;
/**
 * Tope del cuerpo de la petición que sube un comprobante: el archivo de {@link TAMANO_MAXIMO_COMPROBANTE} en base64
 * (4/3 del tamaño) más el nombre y el tipo, con holgura.
 */
export const CUERPO_COMPROBANTE_MAX_BYTES = 7 * 1024 * 1024;

/** Veces que se puede pedir un servicio en un renglón: una orden real no pasa de unas pocas sesiones. */
export const CANTIDAD_MAXIMA_ITEM_ORDEN = 20;
/** Renglones de una orden: un plan de tratamiento no tiene más servicios que estos. */
export const ITEMS_MAXIMOS_ORDEN = 50;
export const NOTAS_ORDEN_MAX = 500;

//*********************************************************//
//****  Comprobaciones                                   ****//
//*********************************************************//

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** ¿Es un identificador con forma de UUID (8-4-4-4-12 hexadecimales)? Pura. */
export function esIdValido(valor: unknown): valor is string {
  return typeof valor === 'string' && UUID.test(valor);
}

/** El tipo real de un comprobante por sus primeros bytes (JPG, PNG, WEBP o PDF), o `null` si no es ninguno. Pura. */
export function tipoComprobanteReal(bytes: Uint8Array): TipoComprobante | null {
  const ascii = (desde: number, hasta: number) => String.fromCharCode(...bytes.subarray(desde, hasta));
  if (bytes.length >= 5 && ascii(0, 5) === '%PDF-') return 'application/pdf';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length >= 8 && png.every((b, i) => bytes[i] === b)) return 'image/png';
  if (bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/**
 * ¿Es un PDF entero? Empieza con `%PDF-` y termina con `%%EOF` (se busca en su último KB, porque detrás puede haber
 * saltos de línea o espacios). Un PDF cortado o una cabecera suelta no lo cumplen. Pura.
 */
export function pdfCompleto(bytes: Uint8Array): boolean {
  if (bytes.length < 5 || String.fromCharCode(...bytes.subarray(0, 5)) !== '%PDF-') return false;
  const cola = String.fromCharCode(...bytes.subarray(Math.max(0, bytes.length - 1024)));
  return cola.includes('%%EOF');
}

/** Base64 estándar bien formado (sin saltos de línea): grupos de cuatro y, a lo sumo, dos «=» al final. Pura. */
export function esBase64(texto: string): boolean {
  return texto.length > 0 && texto.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(texto);
}

/** Bytes que ocupa un base64 bien formado, sin decodificarlo. Pura. */
export function bytesDeBase64(texto: string): number {
  const relleno = texto.endsWith('==') ? 2 : texto.endsWith('=') ? 1 : 0;
  return (texto.length / 4) * 3 - relleno;
}

/** Nombre de archivo sin carpetas ni caracteres de control, recortado al largo de la columna (conserva la extensión). Pura. */
export function nombreComprobante(nombre: string): string {
  const base = (nombre.split(/[\\/]/).pop() ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '')
    .trim();
  if (base.length <= NOMBRE_COMPROBANTE_MAX) return base;
  const punto = base.lastIndexOf('.');
  const extension = punto > 0 && base.length - punto <= 10 ? base.slice(punto) : '';
  return base.slice(0, NOMBRE_COMPROBANTE_MAX - extension.length) + extension;
}

//*********************************************************//
//****  Validadores                                      ****//
//*********************************************************//

export interface ValidadoPago<T> {
  valor: T | null;
  detalles: DetalleCampo[];
}

export interface EntradaPago {
  clienteId: string;
  citaId: string | null;
  /** La orden de servicio de la misma cliente a la que se abona (opcional). */
  ordenId: string | null;
  /** La reserva de la IA que espera este abono (opcional): al validar el pago, la reserva queda confirmada. */
  reservaIaId: string | null;
  concepto: string;
  montoCop: number;
}

/** Una reserva de la IA del cliente que espera su abono, para unirla al pago que lo cubre. */
export interface ReservaEsperandoAbono {
  id: string;
  inicio: string;
  servicio: string | null;
  abonoCop: number;
}

function objeto(cuerpo: unknown): Record<string, unknown> | null {
  return cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : null;
}

/** El cobro nuevo: cliente, cita y orden (opcionales), concepto y valor en pesos (un número entero, no un texto). Pura. */
export function validarNuevoPago(cuerpo: unknown): ValidadoPago<EntradaPago> {
  const c = objeto(cuerpo);
  if (!c) return { valor: null, detalles: [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' }] };
  const detalles: DetalleCampo[] = [];
  const clienteId = c['clienteId'];
  if (!esIdValido(clienteId)) detalles.push({ campo: 'clienteId', mensaje: 'Indica el cliente.' });
  const concepto = typeof c['concepto'] === 'string' ? c['concepto'].trim() : '';
  if (concepto.length < CONCEPTO_PAGO_MIN || concepto.length > CONCEPTO_PAGO_MAX) {
    detalles.push({ campo: 'concepto', mensaje: `Entre ${CONCEPTO_PAGO_MIN} y ${CONCEPTO_PAGO_MAX} caracteres.` });
  }
  const montoCop = c['montoCop'];
  if (typeof montoCop !== 'number' || !Number.isInteger(montoCop) || montoCop <= 0 || montoCop > MONTO_PAGO_MAX_COP) {
    detalles.push({ campo: 'montoCop', mensaje: 'Un valor entero en pesos, mayor que cero y hasta 50.000.000.' });
  }
  const citaCruda = c['citaId'];
  const citaId = citaCruda === undefined || citaCruda === null || citaCruda === '' ? null : citaCruda;
  if (citaId !== null && !esIdValido(citaId)) detalles.push({ campo: 'citaId', mensaje: 'Cita no válida.' });
  const ordenCruda = c['ordenId'];
  const ordenId = ordenCruda === undefined || ordenCruda === null || ordenCruda === '' ? null : ordenCruda;
  if (ordenId !== null && !esIdValido(ordenId)) detalles.push({ campo: 'ordenId', mensaje: 'Orden no válida.' });
  const reservaCruda = c['reservaIaId'];
  const reservaIaId = reservaCruda === undefined || reservaCruda === null || reservaCruda === '' ? null : reservaCruda;
  if (reservaIaId !== null && !esIdValido(reservaIaId)) detalles.push({ campo: 'reservaIaId', mensaje: 'Reserva no válida.' });
  if (detalles.length) return { valor: null, detalles };
  return {
    valor: {
      clienteId: clienteId as string,
      citaId: citaId as string | null,
      ordenId: ordenId as string | null,
      reservaIaId: reservaIaId as string | null,
      concepto,
      montoCop: montoCop as number,
    },
    detalles,
  };
}

/** Unir un pago a una orden (`ordenId`) o desunirlo (`ordenId: null`). Pura. */
export function validarUnionOrden(cuerpo: unknown): ValidadoPago<{ ordenId: string | null }> {
  const c = objeto(cuerpo);
  if (!c || !('ordenId' in c)) return { valor: null, detalles: [{ campo: 'ordenId', mensaje: 'Indica la orden o null para quitarla.' }] };
  const crudo = c['ordenId'];
  if (crudo === null || crudo === '') return { valor: { ordenId: null }, detalles: [] };
  if (!esIdValido(crudo)) return { valor: null, detalles: [{ campo: 'ordenId', mensaje: 'Orden no válida.' }] };
  return { valor: { ordenId: crudo }, detalles: [] };
}

/** Un total de pagos: cuántos y cuánto suman, en pesos. */
export interface TotalPagos {
  cantidad: number;
  montoCop: number;
}

/**
 * Las cifras de arriba de «Pagos». «Cobrado» es lo validado por una persona, por el día de la validación en la hora de
 * Bogotá. No cuenta los pagos de las demostraciones.
 */
export interface ResumenPagos {
  porValidar: TotalPagos;
  esperandoPago: TotalPagos;
  rechazados: TotalPagos;
  /** Todos los validados por una persona (la pestaña «Validados»). */
  validados: TotalPagos;
  /** Todos los pagos, en cualquier estado (la pestaña «Todos»). */
  todos: TotalPagos;
  cobradoHoy: TotalPagos;
  cobradoMes: TotalPagos;
}

/** La orden con saldo que se ofrece al registrar un cobro de un cliente. */
export interface OrdenConSaldo {
  id: string;
  numero: number;
  totalCop: number;
  pagadoCop: number;
  porValidarCop: number;
  saldoCop: number;
}

/** El motivo de un rechazo. Pura. */
export function validarMotivoRechazo(cuerpo: unknown): ValidadoPago<string> {
  const crudo = objeto(cuerpo)?.['motivo'];
  const motivo = typeof crudo === 'string' ? crudo.trim() : '';
  if (motivo.length < MOTIVO_RECHAZO_MIN || motivo.length > MOTIVO_RECHAZO_MAX) {
    return { valor: null, detalles: [{ campo: 'motivo', mensaje: `Entre ${MOTIVO_RECHAZO_MIN} y ${MOTIVO_RECHAZO_MAX} caracteres.` }] };
  }
  return { valor: motivo, detalles: [] };
}

export interface EntradaComprobante {
  nombreArchivo: string;
  /** El contenido en base64, ya comprobado: bien formado y dentro del tamaño. */
  contenidoBase64: string;
}

/**
 * La forma del comprobante: nombre, tipo declarado y contenido en base64 bien formado y de hasta
 * {@link TAMANO_MAXIMO_COMPROBANTE}. El tipo real lo comprueba la API con los bytes ({@link tipoComprobanteReal}).
 * Cualquier otro campo (una «ruta», por ejemplo) se ignora: dónde queda el archivo lo decide el servidor. Pura.
 */
export function validarComprobante(cuerpo: unknown): ValidadoPago<EntradaComprobante> {
  const c = objeto(cuerpo);
  if (!c) return { valor: null, detalles: [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' }] };
  const detalles: DetalleCampo[] = [];
  const nombreArchivo = typeof c['nombreArchivo'] === 'string' ? nombreComprobante(c['nombreArchivo']) : '';
  if (!nombreArchivo) detalles.push({ campo: 'nombreArchivo', mensaje: 'Campo obligatorio.' });
  else if (typeof c['nombreArchivo'] === 'string' && c['nombreArchivo'].length > NOMBRE_COMPROBANTE_MAX) {
    detalles.push({ campo: 'nombreArchivo', mensaje: `Máximo ${NOMBRE_COMPROBANTE_MAX} caracteres.` });
  }
  const tipoMime = typeof c['tipoMime'] === 'string' ? c['tipoMime'].trim() : '';
  if (!(TIPOS_COMPROBANTE as readonly string[]).includes(tipoMime)) {
    detalles.push({ campo: 'tipoMime', mensaje: 'Solo imágenes JPG, PNG, WEBP o PDF.' });
  }
  const contenido = typeof c['contenidoBase64'] === 'string' ? c['contenidoBase64'] : '';
  if (!contenido) detalles.push({ campo: 'contenidoBase64', mensaje: 'Adjunta el comprobante.' });
  else if (!esBase64(contenido)) detalles.push({ campo: 'contenidoBase64', mensaje: 'El archivo llegó dañado. Vuelve a adjuntarlo.' });
  else if (bytesDeBase64(contenido) > TAMANO_MAXIMO_COMPROBANTE) {
    detalles.push({ campo: 'contenidoBase64', mensaje: 'El comprobante pesa más de 5 MB.' });
  } else if (bytesDeBase64(contenido) < TAMANO_MINIMO_COMPROBANTE) {
    detalles.push({ campo: 'contenidoBase64', mensaje: 'El archivo está vacío o incompleto. Adjunta la foto o el PDF del comprobante.' });
  }
  if (detalles.length) return { valor: null, detalles };
  return { valor: { nombreArchivo, contenidoBase64: contenido }, detalles };
}

export interface EntradaOrden {
  clienteId: string;
  profesionalId: string | null;
  notas: string | null;
  items: { servicioId: string; cantidad: number }[];
}

/**
 * La orden nueva: cliente, profesional (opcional), notas (hasta {@link NOTAS_ORDEN_MAX}) y de 1 a
 * {@link ITEMS_MAXIMOS_ORDEN} renglones, cada uno con su servicio y una cantidad entera de 1 a
 * {@link CANTIDAD_MAXIMA_ITEM_ORDEN} (1 si no viene). Pura.
 */
export function validarNuevaOrden(cuerpo: unknown): ValidadoPago<EntradaOrden> {
  const c = objeto(cuerpo);
  if (!c) return { valor: null, detalles: [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' }] };
  const detalles: DetalleCampo[] = [];
  const clienteId = c['clienteId'];
  if (!esIdValido(clienteId)) detalles.push({ campo: 'clienteId', mensaje: 'Indica el cliente.' });

  const crudos = Array.isArray(c['items']) ? (c['items'] as unknown[]) : [];
  if (crudos.length === 0) detalles.push({ campo: 'items', mensaje: 'Agrega al menos un ítem.' });
  else if (crudos.length > ITEMS_MAXIMOS_ORDEN) detalles.push({ campo: 'items', mensaje: `Máximo ${ITEMS_MAXIMOS_ORDEN} ítems.` });
  const items: { servicioId: string; cantidad: number }[] = [];
  if (crudos.length <= ITEMS_MAXIMOS_ORDEN) {
    for (const crudo of crudos) {
      const item = objeto(crudo) ?? {};
      const cantidad = item['cantidad'] === undefined || item['cantidad'] === null ? 1 : item['cantidad'];
      if (!esIdValido(item['servicioId']) || typeof cantidad !== 'number' || !Number.isInteger(cantidad) || cantidad < 1 || cantidad > CANTIDAD_MAXIMA_ITEM_ORDEN) {
        detalles.push({ campo: 'items', mensaje: `Cada ítem necesita un servicio y una cantidad entera de 1 a ${CANTIDAD_MAXIMA_ITEM_ORDEN}.` });
        break;
      }
      items.push({ servicioId: item['servicioId'] as string, cantidad });
    }
  }

  const profesionalCrudo = c['profesionalId'];
  const profesionalId = profesionalCrudo === undefined || profesionalCrudo === null || profesionalCrudo === '' ? null : profesionalCrudo;
  if (profesionalId !== null && !esIdValido(profesionalId)) detalles.push({ campo: 'profesionalId', mensaje: 'Profesional no válido.' });

  const notasCrudas = c['notas'];
  if (notasCrudas !== undefined && notasCrudas !== null && typeof notasCrudas !== 'string') detalles.push({ campo: 'notas', mensaje: 'Las notas son texto.' });
  const notas = typeof notasCrudas === 'string' && notasCrudas.trim() ? notasCrudas.trim() : null;
  if (notas && notas.length > NOTAS_ORDEN_MAX) detalles.push({ campo: 'notas', mensaje: `Máximo ${NOTAS_ORDEN_MAX} caracteres.` });

  if (detalles.length) return { valor: null, detalles };
  return { valor: { clienteId: clienteId as string, profesionalId: profesionalId as string | null, notas, items }, detalles };
}
