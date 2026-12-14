import { normalizar } from './salida';

/**
 * Relleno: texto sin palabras que digan algo (teclado aporreado, lorem ipsum, un bloque base64, la misma palabra muchas
 * veces). Lo usan la protección contra el abuso (`abuso/detectores.ts`, la señal `relleno`) y, desde R9 (AB14), el
 * detector de salud (`senales.ts`): «lorem ipsum DOLOR sit amet» no es un síntoma. Vive aquí, sin depender de las
 * señales ni del abuso, para que los dos lo usen sin ciclos. Un ruido corto («a», «.», «jaja») es del antispam. Pura.
 */
export const BASE64 = /[A-Za-z0-9+/]{60,}={0,2}/;

export function pareceRelleno(texto: string): boolean {
  const n = normalizar(texto);
  if (/\blorem ipsum\b/.test(n)) return true;
  // Un solo bloque largo sin espacios (base64, un hash, una cadena pegada).
  if (!/\s/.test(texto.trim()) && BASE64.test(texto)) return true;
  const letras = n.replace(/[^a-z0-9ñ]/g, '');
  if (letras.length >= 20 && new Set(letras).size <= 3) return true;
  const palabras = n.split(/[^a-z0-9ñ]+/).filter((p) => /[a-zñ]/.test(p));
  if (palabras.length >= 4) {
    const raras = palabras.filter((p) => p.length > 3 && (/[bcdfghjklmnpqrstvwxzñ]{5,}/.test(p) || !/[aeiouy]/.test(p) || p.length > 30));
    if (raras.length / palabras.length >= 0.5) return true;
  }
  if (palabras.length >= 8 && new Set(palabras).size / palabras.length <= 0.2) return true;
  return false;
}
