import { isIP } from 'net';
import type { PoolClient } from 'pg';
import {
  TIPOS_ACCION_ETAPA,
  type CrearAccionEtapaEntrada,
  type EditarAccionEtapaEntrada,
  type TipoAccionEtapa,
} from '../../comun/contratos';
import { interruptorEncendido } from './interruptores-automatizacion';
import { ErrorValidacion } from '../../nucleo/errores-http';
import type { PersonaPipeline } from './persona-de-conversacion';
import { booleano, cuerpoObjeto, texto } from './validar-pipeline';

/**
 * Acciones al cambiar de etapa (opción 5; CIERRE, 032):
 * reglas puras de la configuración, el interruptor, la seguridad del webhook
 * y el encolado dentro de la transacción del movimiento.
 *
 * Van APAGADAS por defecto: deja las acciones automáticas para después
 * de. Apagadas se configuran, pero mover no encola nada.
 */

//****  Interruptor y reintentos  ****//

/**
 * ¿Encola y ejecuta? Lo decide el negocio en Pipeline › Automatizaciones; `CRM_PIPELINE_ACCIONES=apagado` frena
 * (180, `interruptores-automatizacion.ts`). Sin decisión del CRM: solo con `encendido`, como siempre.
 */
export function accionesEncendidas(entorno: NodeJS.ProcessEnv = process.env): boolean {
  return interruptorEncendido('acciones_etapa', entorno);
}

/** Intentos por acción, como máximo (el tope también está en la base: `max_intentos`). */
export const MAX_INTENTOS = 5;
/** Espera tras el primer fallo; se duplica en cada uno (30 s, 1 min, 2 min, 4 min). */
export const ESPERA_BASE_MS = 30_000;
export const ESPERA_MAX_MS = 30 * 60_000;

/** Cuánto esperar para el intento siguiente después de `intentos` intentos fallidos (1, 2, …). */
export function esperaTras(intentos: number): number {
  const n = Math.max(1, Math.floor(intentos));
  return Math.min(ESPERA_MAX_MS, ESPERA_BASE_MS * 2 ** (n - 1));
}

//****  Configuración de una acción  ****//

const ETIQUETA = /^[a-z0-9][a-z0-9_-]{0,49}$/;
const NOMBRE_ACCION_MAX = 80;
const URL_MAX = 500;

/** Etiqueta de Chatwoot: minúsculas, dígitos, «-» y «_», hasta 50 (como `frio` o `agendar-asesoria`). */
export function validarEtiqueta(valor: unknown): string {
  const limpia = typeof valor === 'string' ? valor.trim().toLowerCase() : '';
  if (!ETIQUETA.test(limpia)) {
    throw new ErrorValidacion('Etiqueta inválida.', [
      { campo: 'etiqueta', mensaje: 'Minúsculas, dígitos, «-» y «_»; empieza por letra o dígito; hasta 50.' },
    ]);
  }
  return limpia;
}

export function validarCrearAccion(cuerpo: unknown): { tipo: TipoAccionEtapa; nombre: string; etiqueta: string | null; url: string | null } {
  const c = cuerpoObjeto(cuerpo) as Partial<Record<keyof CrearAccionEtapaEntrada, unknown>>;
  const tipo = c.tipo;
  if (typeof tipo !== 'string' || !(TIPOS_ACCION_ETAPA as readonly string[]).includes(tipo)) {
    throw new ErrorValidacion('Elige qué hace la acción.', [{ campo: 'tipo', mensaje: `Uno de: ${TIPOS_ACCION_ETAPA.join(', ')}.` }]);
  }
  const nombre = texto(c.nombre, 'nombre', NOMBRE_ACCION_MAX, 'el nombre de la acción');
  if (tipo === 'meta_pagina' || tipo === 'marcar_cliente') {
    // «Enviar a Meta (agendó asesoría)». No lleva etiqueta ni URL: la página es la del negocio.
    // «Marcar como cliente», tampoco: usa los datos que ya tiene la persona.
    const vacio = (v: unknown) => v === undefined || v === null || v === '';
    if (!vacio(c.etiqueta) || !vacio(c.url)) {
      const cual = tipo === 'meta_pagina' ? '«Enviar a Meta»' : '«Marcar como cliente»';
      throw new ErrorValidacion(`${cual} no lleva etiqueta ni URL.`, [{ campo: vacio(c.etiqueta) ? 'url' : 'etiqueta', mensaje: 'Déjalo vacío.' }]);
    }
    return { tipo, nombre, etiqueta: null, url: null };
  }
  if (tipo === 'etiqueta_chatwoot') {
    if (c.url !== undefined && c.url !== null && c.url !== '') {
      throw new ErrorValidacion('Una acción de etiqueta no lleva URL.', [{ campo: 'url', mensaje: 'Solo para webhooks.' }]);
    }
    return { tipo, nombre, etiqueta: validarEtiqueta(c.etiqueta), url: null };
  }
  if (c.etiqueta !== undefined && c.etiqueta !== null && c.etiqueta !== '') {
    throw new ErrorValidacion('Un webhook no lleva etiqueta.', [{ campo: 'etiqueta', mensaje: 'Solo para etiquetas.' }]);
  }
  return { tipo: 'webhook', nombre, etiqueta: null, url: validarUrlWebhook(c.url) };
}

export function validarEditarAccion(cuerpo: unknown): EditarAccionEtapaEntrada {
  const c = cuerpoObjeto(cuerpo);
  const salida: EditarAccionEtapaEntrada = {};
  if (c['nombre'] !== undefined) salida.nombre = texto(c['nombre'], 'nombre', NOMBRE_ACCION_MAX, 'el nombre de la acción');
  if (c['activa'] !== undefined) salida.activa = booleano(c['activa'], 'activa');
  if ('tipo' in c || 'etiqueta' in c || 'url' in c) {
    throw new ErrorValidacion('Lo que hace una acción no se cambia: bórrala y crea otra.', [{ campo: 'tipo', mensaje: 'No editable.' }]);
  }
  if (Object.keys(salida).length === 0) {
    throw new ErrorValidacion('No hay nada que cambiar.', [{ campo: 'cuerpo', mensaje: 'Sin campos editables.' }]);
  }
  return salida;
}

//****  Webhook: solo https y nunca a la red interna  ****//

/** Nombres que resuelven a la propia máquina o a la red local. */
const SUFIJOS_INTERNOS = ['.localhost', '.local', '.localdomain', '.internal', '.lan', '.home.arpa'];

const URL_NO_PERMITIDA = (mensaje: string) => new ErrorValidacion('URL del webhook no permitida.', [{ campo: 'url', mensaje }]);

/**
 * URL de un webhook, al configurarlo. Solo `https://`, sin usuario ni
 * contraseña en la URL, con un nombre de dominio público o una IP pública.
 * Se rechazan `localhost`, los nombres de una sola palabra (los servicios de
 * Docker: `crm-api`, `postgres`…) y cualquier IP privada, de bucle, de enlace
 * local, compartida (CGNAT), de documentación, multidifusión o reservada,
 * también escrita como IPv6 que lleva dentro una IPv4.
 *
 * El nombre puede resolver más tarde a una IP privada: el ejecutor lo vuelve
 * a comprobar con el DNS justo antes de llamar (`direccionesPermitidas`).
 */
export function validarUrlWebhook(valor: unknown): string {
  if (typeof valor !== 'string' || valor.trim() === '') throw URL_NO_PERMITIDA('Obligatoria.');
  const cruda = valor.trim();
  if (cruda.length > URL_MAX) throw URL_NO_PERMITIDA(`Máximo ${URL_MAX} caracteres.`);
  let url: URL;
  try {
    url = new URL(cruda);
  } catch {
    throw URL_NO_PERMITIDA('No es una URL.');
  }
  if (url.protocol !== 'https:') throw URL_NO_PERMITIDA('Solo https://.');
  if (url.username !== '' || url.password !== '') throw URL_NO_PERMITIDA('Sin usuario ni contraseña en la URL.');
  const motivo = motivoHostNoPermitido(url.hostname);
  if (motivo) throw URL_NO_PERMITIDA(motivo);
  const normalizada = url.toString();
  if (normalizada.length > URL_MAX) throw URL_NO_PERMITIDA(`Máximo ${URL_MAX} caracteres.`);
  return normalizada;
}

/** `null` si el nombre de la URL es público; si no, el motivo. */
export function motivoHostNoPermitido(hostname: string): string | null {
  const host = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (host === '') return 'Falta el dominio.';
  if (isIP(host) !== 0) return esIpPublica(host) ? null : 'Nunca a una IP privada, local o reservada.';
  if (host === 'localhost' || SUFIJOS_INTERNOS.some(sufijo => host.endsWith(sufijo))) return 'Nunca a localhost ni a la red local.';
  if (!host.includes('.')) return 'Un dominio completo (p. ej. hooks.ejemplo.com), no el nombre de un servicio interno.';
  return null;
}

/** ¿Es una IP pública (enrutable en internet)? Para IPv4 e IPv6, en texto. */
export function esIpPublica(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) return ipv4Publica(ip);
  if (version === 6) return ipv6Publica(ip);
  return false;
}

/** [primer octeto, segundo, tercero, cuarto] → número de 32 bits sin signo. */
function ipv4Numero(ip: string): number {
  return ip.split('.').reduce((acumulado, octeto) => acumulado * 256 + Number(octeto), 0);
}

/** Rangos IPv4 que no son internet (RFC 6890 y afines), como [base, prefijo]. */
const IPV4_NO_PUBLICAS: readonly (readonly [string, number])[] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

function ipv4Publica(ip: string): boolean {
  const n = ipv4Numero(ip);
  return !IPV4_NO_PUBLICAS.some(([base, prefijo]) => {
    const tamano = 2 ** (32 - prefijo);
    const inicio = ipv4Numero(base);
    return n >= inicio && n < inicio + tamano;
  });
}

/** Los ocho grupos de 16 bits de una IPv6 en texto (con `::` y con IPv4 al final), o `null`. */
export function gruposIpv6(ip: string): number[] | null {
  let texto = ip.toLowerCase();
  const zona = texto.indexOf('%');
  if (zona >= 0) texto = texto.slice(0, zona);
  // IPv4 al final (`::ffff:10.0.0.1`): dos grupos más.
  const ipv4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(texto);
  if (ipv4) {
    const n = ipv4Numero(ipv4[1]!);
    texto = `${texto.slice(0, -ipv4[1]!.length)}${Math.floor(n / 65536).toString(16)}:${(n % 65536).toString(16)}`;
  }
  const partes = texto.split('::');
  if (partes.length > 2) return null;
  const izquierda = partes[0] ? partes[0].split(':') : [];
  const derecha = partes.length === 2 && partes[1] ? partes[1].split(':') : [];
  const faltan = 8 - izquierda.length - derecha.length;
  if (partes.length === 1 && faltan !== 0) return null;
  if (faltan < 0) return null;
  const grupos = [...izquierda, ...Array<string>(partes.length === 2 ? faltan : 0).fill('0'), ...derecha].map(g => parseInt(g, 16));
  return grupos.length === 8 && grupos.every(g => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? grupos : null;
}

function ipv6Publica(ip: string): boolean {
  const g = gruposIpv6(ip);
  if (!g) return false;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [number, number, number, number, number, number, number, number];
  const ipv4De = (alto: number, bajo: number) => `${alto >> 8}.${alto & 0xff}.${bajo >> 8}.${bajo & 0xff}`;
  const ceros5 = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  // :, ::1 y las IPv4 «compatibles» (a.b.c.d, obsoletas): nunca.
  if (ceros5 && g5 === 0) return false;
  // IPv4 mapeada (ffff:a.b.c.d): lo que diga la IPv4.
  if (ceros5 && g5 === 0xffff) return ipv4Publica(ipv4De(g6, g7));
  // NAT64 (64:ff9b::/96): lo que diga la IPv4.
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return ipv4Publica(ipv4De(g6, g7));
  // 6to4 (2002::/16): lleva la IPv4 en los grupos 1 y 2.
  if (g0 === 0x2002) return ipv4Publica(ipv4De(g1, g2));
  if (g0 === 0x100 && g1 === 0 && g2 === 0 && g3 === 0) return false; // descarte, 100::/64
  if (g0 === 0x2001 && g1 === 0xdb8) return false; // documentación
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) return ipv4Publica(ipv4De(g6, g7)); // IPv4 traducida, ::ffff:0:0/96
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 1) return false; // NAT64 de uso local, 64:ff9b:1::/48
  if (g0 === 0x2001 && g1 === 0) return false; // Teredo, 2001::/32
  if ((g0 & 0xfe00) === 0xfc00) return false; // únicas locales, fc00::/7
  if ((g0 & 0xffc0) === 0xfe80) return false; // enlace local, fe80::/10
  if ((g0 & 0xffc0) === 0xfec0) return false; // sitio local (obsoleta), fec0::/10
  if ((g0 & 0xff00) === 0xff00) return false; // multidifusión
  return true;
}

/**
 * Antes de llamar: el nombre resuelto. Todas las direcciones tienen que ser
 * públicas (si una no lo es, se rechaza: el DNS puede rotar). Devuelve el
 * motivo, o `null` si se puede llamar.
 */
export function motivoDireccionesNoPermitidas(direcciones: readonly string[]): string | null {
  if (direcciones.length === 0) return 'El dominio del webhook no resolvió a ninguna dirección.';
  return direcciones.every(esIpPublica) ? null : 'El dominio del webhook resolvió a una IP privada, local o reservada: no se llama.';
}

//****  Encolar, dentro de la transacción del movimiento  ****//

export interface DatosEncolado {
  cuentaId: string;
  pipelineId: string;
  pipelineNombre: string;
  etapaId: string;
  etapaNombre: string;
  movimientoId: string;
  persona: PersonaPipeline;
  /** La conversación de Chatwoot si el movimiento vino de la Dashboard App. */
  conversacionId: number | null;
  origen: 'panel' | 'chatwoot' | 'automatico';
  actorId: string | null;
  /**
   * Las reglas de etiqueta que llevaron a este movimiento, para
   * cortar bucles si una acción de esta etapa pone otra etiqueta. Vacía (o
   * ausente) si lo movió una persona.
   */
  cadena?: readonly string[];
  /** solo estos tipos de acción (el pipeline automático encola solo `marcar_cliente`). Ausente: todas. */
  soloTipos?: readonly string[];
}

/**
 * Encola las acciones ACTIVAS de la etapa destino, una por acción, con el
 * cliente de la transacción del movimiento: si el movimiento no se confirma,
 * no queda nada encolado; si encolar falla, el movimiento no se hace.
 * Quien llama decide si el interruptor está encendido.
 *
 * Devuelve cuántas encoló.
 */
export async function encolarAccionesDeEtapa(cliente: Pick<PoolClient, 'query'>, datos: DatosEncolado): Promise<number> {
  const resultado = await cliente.query(
    `INSERT INTO pipeline_acciones_pendientes (
       id, cuenta_id, accion_id, movimiento_id, pipeline_id, pipeline_nombre, etapa_id, etapa_nombre,
       tipo, nombre, etiqueta, url, tipo_persona, lead_id, cliente_id, chatwoot_conversacion_id, origen,
       max_intentos, creado_por, cadena_reglas)
     SELECT gen_random_uuid(), a.cuenta_id, a.id, $3::uuid, a.pipeline_id, $4::varchar, a.etapa_id, $5::varchar,
            a.tipo, a.nombre, a.etiqueta, a.url, $6::varchar, $7::uuid, $8::uuid, $9::integer, $10::varchar,
            $11::integer, $12::uuid, $14::uuid[]
     FROM pipeline_etapa_acciones a
     WHERE a.cuenta_id = $1::uuid AND a.etapa_id = $2::uuid AND a.pipeline_id = $13::uuid AND a.activa
       AND ($15::text[] IS NULL OR a.tipo = ANY($15::text[]))
     ORDER BY a.creado_en, a.id
     ON CONFLICT (movimiento_id, accion_id) DO NOTHING`,
    [
      datos.cuentaId,
      datos.etapaId,
      datos.movimientoId,
      datos.pipelineNombre,
      datos.etapaNombre,
      datos.persona.tipo,
      datos.persona.tipo === 'lead' ? datos.persona.id : null,
      datos.persona.tipo === 'cliente' ? datos.persona.id : null,
      datos.conversacionId,
      datos.origen,
      MAX_INTENTOS,
      datos.actorId,
      datos.pipelineId,
      [...(datos.cadena ?? [])],
      datos.soloTipos ? [...datos.soloTipos] : null,
    ],
  );
  return resultado.rowCount ?? 0;
}
