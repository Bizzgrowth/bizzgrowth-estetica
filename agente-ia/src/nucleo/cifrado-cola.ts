import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';

/**
 * Cifrado de la carga de la cola de turnos. Cada
 * trabajo lleva el texto, el teléfono y el nombre del cliente, y la cola
 * vive en un Redis con AOF: en disco solo queda este sobre. AES-256-GCM con un
 * IV aleatorio de 12 bytes por trabajo y el tipo del trabajo como dato
 * autenticado (un sobre de «turno» no se abre como «respuesta-humana»). La
 * clave (`AGENTE_CLAVE_COLA`) está solo en el .env del agente.
 */
export interface SobreCola {
  v: 1;
  iv: string;
  tag: string;
  c: string;
}

export function esSobre(datos: unknown): datos is SobreCola {
  const d = datos as Partial<SobreCola> | null;
  return !!d && d.v === 1 && typeof d.iv === 'string' && typeof d.tag === 'string' && typeof d.c === 'string';
}

export function cifrarCarga(tipo: string, datos: Record<string, unknown>, clave: Buffer): SobreCola {
  const iv = randomBytes(12);
  const cifra = createCipheriv('aes-256-gcm', clave, iv);
  cifra.setAAD(Buffer.from(tipo, 'utf8'));
  const c = Buffer.concat([cifra.update(JSON.stringify(datos), 'utf8'), cifra.final()]);
  return { v: 1, iv: iv.toString('base64'), tag: cifra.getAuthTag().toString('base64'), c: c.toString('base64') };
}

/**
 * Abre un sobre (lanza si la clave o el tipo no corresponden: GCM lo
 * detecta). Un trabajo en claro —encolado antes de la — se devuelve
 * tal cual: solo existe durante el cambio de versión.
 */
export function descifrarCarga(tipo: string, datos: unknown, clave: Buffer): Record<string, unknown> {
  if (!esSobre(datos)) return (datos ?? {}) as Record<string, unknown>;
  const descifra = createDecipheriv('aes-256-gcm', clave, Buffer.from(datos.iv, 'base64'));
  descifra.setAAD(Buffer.from(tipo, 'utf8'));
  descifra.setAuthTag(Buffer.from(datos.tag, 'base64'));
  const claro = Buffer.concat([descifra.update(Buffer.from(datos.c, 'base64')), descifra.final()]).toString('utf8');
  return JSON.parse(claro) as Record<string, unknown>;
}
