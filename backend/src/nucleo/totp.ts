import { createHmac, randomBytes, timingSafeEqual } from 'crypto';

/**
 * TOTP (RFC 6238) con SHA-1, 6 dígitos y paso de 30 s: los valores que asumen
 * por defecto Google Authenticator, Authy y 1Password.
 *
 * Se implementa aquí en lugar de traer una dependencia porque son treinta
 * líneas sobre `crypto` y el repositorio prefiere poco peso.
 */

const ALFABETO_BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const DIGITOS = 6;
export const PASO_SEGUNDOS = 30;

/**
 * Tolerancia de un paso hacia atrás y otro hacia delante (±30 s), para
 * absorber el desfase de reloj del teléfono sin abrir una ventana grande.
 */
const DERIVA_PASOS = 1;

export function generarSecretoBase32(bytes = 20): string {
  return codificarBase32(randomBytes(bytes));
}

export function codificarBase32(datos: Buffer): string {
  let bits = 0;
  let valor = 0;
  let salida = '';
  for (const byte of datos) {
    valor = (valor << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      salida += ALFABETO_BASE32[(valor >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) salida += ALFABETO_BASE32[(valor << (5 - bits)) & 31];
  return salida;
}

export function decodificarBase32(texto: string): Buffer {
  const limpio = texto.replace(/=+$/u, '').replace(/\s/gu, '').toUpperCase();
  let bits = 0;
  let valor = 0;
  const bytes: number[] = [];
  for (const caracter of limpio) {
    const indice = ALFABETO_BASE32.indexOf(caracter);
    if (indice === -1) throw new Error('secreto_totp_invalido');
    valor = (valor << 5) | indice;
    bits += 5;
    if (bits >= 8) {
      bytes.push((valor >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** Paso de tiempo actual: el contador que comparten servidor y aplicación. */
export function pasoActual(ahora: Date = new Date()): number {
  return Math.floor(ahora.getTime() / 1000 / PASO_SEGUNDOS);
}

/** Código de 6 dígitos para un paso concreto. */
export function codigoPara(secretoBase32: string, paso: number): string {
  const clave = decodificarBase32(secretoBase32);
  const contador = Buffer.alloc(8);
  contador.writeBigUInt64BE(BigInt(paso));
  const digest = createHmac('sha1', clave).update(contador).digest();
  // Truncamiento dinámico del RFC 4226.
  const desplazamiento = (digest[digest.length - 1] ?? 0) & 0x0f;
  const binario =
    (((digest[desplazamiento] ?? 0) & 0x7f) << 24) |
    (((digest[desplazamiento + 1] ?? 0) & 0xff) << 16) |
    (((digest[desplazamiento + 2] ?? 0) & 0xff) << 8) |
    ((digest[desplazamiento + 3] ?? 0) & 0xff);
  return String(binario % 10 ** DIGITOS).padStart(DIGITOS, '0');
}

/**
 * Comprueba un código dentro de la ventana de deriva y devuelve el paso con el
 * que coincidió, para que quien llame pueda guardarlo y rechazar su reúso.
 * Devuelve null si no coincide con ninguno.
 */
export function verificarCodigo(
  secretoBase32: string,
  codigo: string,
  ahora: Date = new Date(),
): number | null {
  const limpio = codigo.replace(/\s/gu, '');
  if (!/^\d{6}$/u.test(limpio)) return null;
  const centro = pasoActual(ahora);
  for (let delta = -DERIVA_PASOS; delta <= DERIVA_PASOS; delta += 1) {
    const paso = centro + delta;
    if (comparaSegura(codigoPara(secretoBase32, paso), limpio)) return paso;
  }
  return null;
}

/** Comparación en tiempo constante: un código no debe filtrarse por el reloj. */
function comparaSegura(esperado: string, recibido: string): boolean {
  const a = Buffer.from(esperado, 'utf8');
  const b = Buffer.from(recibido, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * URI `otpauth://` que se pinta como QR. El emisor y la cuenta son lo que el
 * usuario verá en su aplicación de autenticación.
 */
export function uriOtpauth(secretoBase32: string, email: string, emisor: string): string {
  const etiqueta = encodeURIComponent(`${emisor}:${email}`);
  const parametros = new URLSearchParams({
    secret: secretoBase32,
    issuer: emisor,
    algorithm: 'SHA1',
    digits: String(DIGITOS),
    period: String(PASO_SEGUNDOS),
  });
  return `otpauth://totp/${etiqueta}?${parametros.toString()}`;
}

/**
 * Códigos de recuperación: 10 de 10 caracteres en grupos de 5, sin vocales ni
 * caracteres que se confundan al leerlos en papel (0/O, 1/I/L).
 */
export function generarCodigosRecuperacion(cantidad = 10): string[] {
  const alfabeto = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  return Array.from({ length: cantidad }, () => {
    const crudo = Array.from(randomBytes(10))
      .map(byte => alfabeto[byte % alfabeto.length])
      .join('');
    return `${crudo.slice(0, 5)}-${crudo.slice(5)}`;
  });
}
