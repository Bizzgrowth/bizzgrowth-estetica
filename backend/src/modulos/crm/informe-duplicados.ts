import { createDecipheriv, createHmac } from 'crypto';
import { Client } from 'pg';
import { normalizarTelefono } from './telefono-normalizado';

/**
 * Informe de duplicados por teléfono. **Solo lee.**
 *
 * Cuenta los leads que serían la misma persona con el teléfono normalizado
 * (`normalizarTelefono`, la regla del alta del agente y del alta manual) y
 * los leads cuyo `telefono_hash` guardado NO es el del teléfono normalizado:
 * esos son los que, tras desplegar la normalización, el agente ya no
 * encontraría y por los que abriría un lead nuevo. Si `hashDistinto` > 0, no
 * se despliega C-3 sin decidir antes (puerta humana) cómo se re-sellan.
 *
 * **No une nada.** Unir dos leads es una decisión de una persona (cuál queda,
 * qué pasa con su historia y su temperatura).
 *
 * **No imprime teléfonos ni nombres**: solo conteos y los ids de los leads de
 * cada grupo. El teléfono descifrado vive solo en memoria mientras corre.
 *
 * Uso, con las mismas variables del CRM (`DATABASE_URL`, `CIFRADO_CLAVE`,
 * `HMAC_CLAVE`), dentro del contenedor de la API:
 *     `node -e "require('./dist/backend/src/modulos/crm/informe-duplicados.js').principal()"`
 */

export interface FilaLeadTelefono {
  id: string;
  cuenta_id: string;
  telefono_cifrado: string;
  telefono_hash: string;
}

export interface InformeDuplicados {
  leads: number;
  /** Sin teléfono: identidad `chatwoot:<contacto>` (DM de Instagram o Facebook). No se agrupan. */
  identidadContacto: number;
  /** No se pudo descifrar, o lo descifrado no es un teléfono. */
  noLegibles: number;
  /** El hash guardado no es el del teléfono normalizado. */
  hashDistinto: number;
  idsHashDistinto: string[];
  /** Grupos de 2 o más leads de la misma cuenta con el mismo teléfono normalizado. */
  grupos: { cuentaId: string; ids: string[] }[];
  leadsEnGrupos: number;
}

export function informeDuplicados(
  filas: readonly FilaLeadTelefono[],
  descifrar: (sobre: string) => string,
  sellar: (valor: string) => string,
): InformeDuplicados {
  const porTelefono = new Map<string, { cuentaId: string; ids: string[] }>();
  const informe: InformeDuplicados = {
    leads: filas.length,
    identidadContacto: 0,
    noLegibles: 0,
    hashDistinto: 0,
    idsHashDistinto: [],
    grupos: [],
    leadsEnGrupos: 0,
  };
  for (const fila of filas) {
    let claro: string;
    try {
      claro = descifrar(fila.telefono_cifrado);
    } catch {
      informe.noLegibles += 1;
      continue;
    }
    if (claro.startsWith('chatwoot:')) {
      informe.identidadContacto += 1;
      continue;
    }
    const normalizado = normalizarTelefono(claro);
    if (!normalizado) {
      informe.noLegibles += 1;
      continue;
    }
    if (sellar(normalizado) !== fila.telefono_hash) {
      informe.hashDistinto += 1;
      informe.idsHashDistinto.push(fila.id);
    }
    const clave = `${fila.cuenta_id}\u0000${normalizado}`;
    const grupo = porTelefono.get(clave);
    if (grupo) grupo.ids.push(fila.id);
    else porTelefono.set(clave, { cuentaId: fila.cuenta_id, ids: [fila.id] });
  }
  for (const grupo of porTelefono.values()) {
    if (grupo.ids.length < 2) continue;
    informe.grupos.push({ cuentaId: grupo.cuentaId, ids: [...grupo.ids].sort() });
    informe.leadsEnGrupos += grupo.ids.length;
  }
  informe.grupos.sort((a, b) => b.ids.length - a.ids.length || (a.ids[0] ?? '').localeCompare(b.ids[0] ?? ''));
  informe.idsHashDistinto.sort();
  return informe;
}

/** El descifrado de `Cifrador` (nucleo/cifrador.ts), sin Nest: aes-256-gcm, sobre `v1.iv.tag.datos`. */
export function descifradorCon(clave: Buffer): (sobre: string) => string {
  return sobre => {
    const [version, iv, tag, datos] = sobre.split('.');
    if (version !== 'v1' || !iv || !tag || !datos) throw new Error('sobre_cifrado_invalido');
    const descifrador = createDecipheriv('aes-256-gcm', clave, Buffer.from(iv, 'base64url'));
    descifrador.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([descifrador.update(Buffer.from(datos, 'base64url')), descifrador.final()]).toString('utf8');
  };
}

/** El sello de `SelladorBusqueda` (nucleo/cifrador.ts): HMAC-SHA256 en hex. */
export function selladorCon(clave: Buffer): (valor: string) => string {
  return valor => createHmac('sha256', clave).update(valor).digest('hex');
}

function claveHex(nombre: string): Buffer {
  const valor = process.env[nombre] ?? '';
  if (!/^[0-9a-f]{64}$/i.test(valor)) throw new Error(`${nombre} debe ser 64 caracteres hexadecimales.`);
  return Buffer.from(valor, 'hex');
}

/** Lee la base en una transacción de solo lectura e imprime el informe en JSON. */
export async function principal(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Falta DATABASE_URL.');
  const descifrar = descifradorCon(claveHex('CIFRADO_CLAVE'));
  const sellar = selladorCon(claveHex('HMAC_CLAVE'));
  const cliente = new Client({ connectionString: url });
  await cliente.connect();
  try {
    // La base rechaza cualquier escritura dentro de esta transacción.
    await cliente.query('BEGIN TRANSACTION READ ONLY');
    const filas = await cliente.query<FilaLeadTelefono>(
      `SELECT id::text AS id, cuenta_id::text AS cuenta_id, telefono_cifrado, telefono_hash FROM leads ORDER BY creado_en`,
    );
    await cliente.query('ROLLBACK');
    process.stdout.write(`${JSON.stringify(informeDuplicados(filas.rows, descifrar, sellar), null, 2)}\n`);
  } finally {
    await cliente.end();
  }
}
