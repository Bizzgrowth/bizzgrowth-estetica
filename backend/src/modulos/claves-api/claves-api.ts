import { constants, createHash, createPublicKey, publicEncrypt, type KeyObject } from 'crypto';

/**
 * Claves de API desde Chatwoot y el panel (revierte).
 *
 * Lo que protegía y aquí se conserva: **el CRM nunca puede leer una
 * clave**. El CRM solo tiene la llave PÚBLICA del servidor y cifra con ella, en
 * el momento, la clave que escribe el administrador. Este archivo cifra y no
 * contiene, ni importa, nada que descifre (lo vigila
 * `backend/test/claves-api.test.ts`). La llave privada vive solo en el servidor
 * (`/etc/negocio-claves/privada.pem`, root, 600) y la usa
 * `ops/compose/prod/claves/aplicar-claves.sh`.
 *
 * **Por qué RSA-OAEP y no `age`.** El encargo proponía `age`. Se usa RSA-OAEP
 * con SHA-256 (llave de 4096 bits que genera `instalar-aplicador.sh` en el
 * propio servidor) porque:
 *  - el CRM cifra con `crypto.publicEncrypt` de Node, sin dependencias nuevas
 *    ni un formato de cifrado escrito a mano (Node no trae `age`);
 *  - el servidor descifra con `openssl pkeyutl`, y la llave privada se genera
 *    con `openssl` EN el servidor: no pasa nunca por otro equipo (el servidor
 *    tiene el binario `age` de los respaldos, pero no `age-keygen`);
 *  - se prueba de punta a punta aquí con el mismo `openssl` que usa el
 *    aplicador (`claves-api-aplicador.test.ts`).
 * Una clave de API cabe de sobra en un solo bloque RSA (tope de 200
 * caracteres; 4096 bits admiten 446 bytes con OAEP-SHA256).
 */

/**
 * El permiso: el único del módulo «Inteligencia artificial», `ia:gestionar` (
 * migración 074: plataforma admin/owner y los roles de negocio ADMIN, IA y SUPERVISOR). El segundo factor activo sigue
 * exigido aparte, en el caso de uso: es seguridad, no permiso.
 */
export const PERMISO_CLAVES_API = 'ia:gestionar' as const;

/**
 * Los proveedores cuya clave vive en un `.env` del servidor. El token de Meta se cambia en Chatwoot.
 *
 * Anthropic, OpenAI y Gemini son los modelos alternativos que el administrador
 * puede elegir como proveedor o respaldo del agente desde el panel («Modelo y
 * protección»). Sus claves viven, como la de DeepSeek, en el `.env` del gateway
 * del modelo (`/opt/llm-gateway/.env`), que es quien habla con el proveedor.
 * El orden importa: es el de la pantalla, y DeepSeek y ElevenLabs van primero
 * para que nada de lo que ya había se mueva. La lista la repiten, y deben
 * cambiar a la vez: los CHECK de proveedor de `claves_api_*` (037, ampliados en
 * la migración del encargo «configuración del agente desde el panel»), el
 * `PROVEEDORES` de `aplicar-claves.sh` y `proveedores.conf`.
 */
export const PROVEEDORES_CLAVES = ['deepseek', 'elevenlabs', 'anthropic', 'openai', 'gemini'] as const;
export type ProveedorClave = (typeof PROVEEDORES_CLAVES)[number];

export function esProveedorClave(valor: unknown): valor is ProveedorClave {
  return typeof valor === 'string' && (PROVEEDORES_CLAVES as readonly string[]).includes(valor);
}

export interface DescripcionProveedor {
  nombre: string;
  uso: string;
  /** El servicio del servidor que la usa (el que el aplicador recrea). */
  servicio: string;
  /** Variable del entorno del CRM con el enlace oficial de pago. */
  variablePago: string;
  /**
   * Dominio que debe tener el enlace de pago. No sale de memoria: el de
   * DeepSeek y ElevenLabs es el de la API que ya usan `agente-ia` y
   * `llm-gateway` (`ops/compose/prod/llm.yml`,
   * `agente-ia/src/nucleo/configuracion.ts`); el de Anthropic, OpenAI y Gemini,
   * el de la consola donde su documentación oficial (descargada el
   * citada en `ops/compose/prod/claves/proveedores.conf`) manda a
   * gestionar claves y facturación.
   */
  dominioPago: string;
  /** Dónde se consigue la clave, en pasos cortos para el negocio. */
  pasos: string[];
  /** La página del proveedor donde se crea la clave (de su documentación oficial), o null si no la publica. */
  paginaClaves: string | null;
  /** Es un modelo de lenguaje que la IA puede usar para responder (no la voz). */
  esModelo: boolean;
}

/**
 * Las páginas y los nombres de los botones salen de la documentación oficial de cada proveedor, consultada el
 * api-docs.deepseek.com («apply for an API key» → platform.deepseek.com/api_keys); platform.claude.com/docs/en/manage-claude/authentication
 * («API keys», «Create key», claves de un espacio de trabajo → platform.claude.com/settings/keys);
 * developers.openai.com/api/docs/quickstart («Create an API Key» → platform.openai.com/api-keys);
 * aistudio.google.com/docs/api-key («Create API key» → aistudio.google.com/apikey);
 * elevenlabs.io/docs/api-reference/authentication (clave en `xi-api-key`; la página de claves no la publica) y
 * elevenlabs.io/docs/overview/administration/workspaces/api-keys (citada en `proveedores.conf`).
 */
export const DESCRIPCION_PROVEEDORES: Record<ProveedorClave, DescripcionProveedor> = {
  deepseek: {
    nombre: 'DeepSeek',
    uso: 'Escribe las respuestas de la IA por WhatsApp. Es el principal de hoy.',
    servicio: 'llm-gateway',
    variablePago: 'CRM_CLAVES_PAGO_URL_DEEPSEEK',
    dominioPago: 'deepseek.com',
    pasos: [
      'Entra a la página de DeepSeek para desarrolladores con la cuenta del negocio.',
      'Abre «API keys» y crea una clave nueva.',
      'Cópiala completa y pégala aquí.',
    ],
    paginaClaves: 'https://platform.deepseek.com/api_keys',
    esModelo: true,
  },
  elevenlabs: {
    nombre: 'ElevenLabs',
    uso: 'Escucha las notas de voz de los clientes y responde con voz cuando está encendido.',
    servicio: 'agente-ia',
    variablePago: 'CRM_CLAVES_PAGO_URL_ELEVENLABS',
    dominioPago: 'elevenlabs.io',
    pasos: [
      'Entra a ElevenLabs con la cuenta del negocio.',
      'En la configuración de la cuenta, abre las claves de API y crea una sin restricciones de uso.',
      'Cópiala completa y pégala aquí.',
    ],
    paginaClaves: null,
    esModelo: false,
  },
  // Los tres siguientes solo se usan si se eligen como principal o respaldo en «Modelo y protección»; mientras tanto,
  // tener su clave no cambia nada.
  anthropic: {
    nombre: 'Anthropic (Claude)',
    uso: 'Otro servicio que puede escribir las respuestas de la IA, como principal o de respaldo.',
    servicio: 'llm-gateway',
    variablePago: 'CRM_CLAVES_PAGO_URL_ANTHROPIC',
    // La consola de la API es platform.claude.com (platform.claude.com/docs/en/manage-claude/authentication).
    dominioPago: 'claude.com',
    pasos: [
      'Entra a la consola de Claude con la cuenta del negocio.',
      'Abre «API keys» y pulsa «Create key». Créala dentro de un espacio de trabajo.',
      'Cópiala completa y pégala aquí.',
    ],
    paginaClaves: 'https://platform.claude.com/settings/keys',
    esModelo: true,
  },
  openai: {
    nombre: 'OpenAI',
    uso: 'Otro servicio que puede escribir las respuestas de la IA, como principal o de respaldo.',
    servicio: 'llm-gateway',
    variablePago: 'CRM_CLAVES_PAGO_URL_OPENAI',
    // platform.openai.com/settings/organization/billing (developers.openai.com/api/docs/guides/error-codes).
    dominioPago: 'openai.com',
    pasos: [
      'Entra a la plataforma de OpenAI con la cuenta del negocio.',
      'Abre «API keys» y crea una clave nueva.',
      'Cópiala completa y pégala aquí.',
    ],
    paginaClaves: 'https://platform.openai.com/api-keys',
    esModelo: true,
  },
  gemini: {
    nombre: 'Google (Gemini)',
    uso: 'Otro servicio que puede escribir las respuestas de la IA, como principal o de respaldo.',
    servicio: 'llm-gateway',
    variablePago: 'CRM_CLAVES_PAGO_URL_GEMINI',
    // aistudio.google.com/billing o console.cloud.google.com/billing (ai.google.dev/gemini-api/docs/troubleshooting).
    dominioPago: 'google.com',
    pasos: [
      'Entra a Google AI Studio con la cuenta de Google del negocio.',
      'Abre «API Keys» y pulsa «Create API key».',
      'Cópiala completa y pégala aquí.',
    ],
    paginaClaves: 'https://aistudio.google.com/apikey',
    esModelo: true,
  },
};

/** Lo que la pantalla dice del token de Meta: fuera de alcance. */
export const FUERA_DE_ALCANCE_META =
  'El token de Meta (WhatsApp) no se cambia aquí: se cambia en Chatwoot, en la configuración de la bandeja de WhatsApp.';

/** Variable del entorno del CRM con la llave pública (base64 de la SPKI en DER, una línea). */
export const VARIABLE_LLAVE_PUBLICA = 'CRM_CLAVES_LLAVE_PUBLICA';

export const FORMATO_CIFRADO = 'rsa-oaep-sha256/v1';
/** Primera línea del texto que se cifra: el aplicador la exige. */
export const CABECERA_TEXTO_CIFRADO = 'negocio-claves/v1';
/** Por debajo, la llave no se acepta. */
export const BITS_MINIMOS_LLAVE = 3072;

/**
 * Una clave de API aceptable: 16 a 200 caracteres, sin espacios, comillas,
 * `$`, `#` ni barras invertidas. Va a una línea `VARIABLE=valor` de un `.env`
 * que lee Docker Compose (que interpola `$` y corta en ` #`), y a la
 * configuración de `curl` del aplicador. Las de DeepSeek y ElevenLabs son
 * letras, números, `-` y `_`. Las de Anthropic empiezan por `sk-ant-api`
 * (platform.claude.com/docs/en/manage-claude/authentication); la
 * forma exacta de las de OpenAI y Gemini no está en la documentación
 * descargada [VERIFICAR]: si una real no cupiera en el patrón, la pantalla la
 * rechaza con 422 sin guardar nada, y habría que ampliar el patrón aquí y en
 * `aplicar-claves.sh` a la vez.
 */
export const PATRON_CLAVE = /^[A-Za-z0-9._~:+/=-]{16,200}$/u;

export function claveValida(valor: unknown): valor is string {
  return typeof valor === 'string' && PATRON_CLAVE.test(valor);
}

/** Los 4 últimos caracteres: lo único de la clave que se guarda y se enseña. */
export function huellaDe(clave: string): string {
  return clave.slice(-4);
}

export interface LlavePublica {
  llave: KeyObject;
  /** sha256 (hex) de la SPKI en DER: la misma que calcula el aplicador con `openssl pkey -pubout -outform DER`. */
  huella: string;
}

export type EstadoLlavePublica =
  | { estado: 'sin_configurar' }
  | { estado: 'invalida'; motivo: string }
  | { estado: 'lista'; llave: LlavePublica };

/** Lee `CRM_CLAVES_LLAVE_PUBLICA`. Nunca lanza: una llave mala deja el formulario apagado. */
export function leerLlavePublica(texto: string | undefined): EstadoLlavePublica {
  const limpio = (texto ?? '').trim();
  if (!limpio) return { estado: 'sin_configurar' };
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(limpio)) {
    return { estado: 'invalida', motivo: `${VARIABLE_LLAVE_PUBLICA} no es base64 de una sola línea.` };
  }
  let llave: KeyObject;
  try {
    llave = createPublicKey({ key: Buffer.from(limpio, 'base64'), format: 'der', type: 'spki' });
  } catch {
    return { estado: 'invalida', motivo: `${VARIABLE_LLAVE_PUBLICA} no es una llave pública (SPKI en DER).` };
  }
  const bits = llave.asymmetricKeyDetails?.modulusLength ?? 0;
  if (llave.asymmetricKeyType !== 'rsa' || bits < BITS_MINIMOS_LLAVE) {
    return { estado: 'invalida', motivo: `${VARIABLE_LLAVE_PUBLICA} debe ser RSA de al menos ${BITS_MINIMOS_LLAVE} bits.` };
  }
  const der = llave.export({ type: 'spki', format: 'der' });
  return { estado: 'lista', llave: { llave, huella: createHash('sha256').update(der).digest('hex') } };
}

/**
 * Cifra para el servidor: RSA-OAEP con SHA-256 (y MGF1 con SHA-256, el valor
 * por defecto de Node con `oaepHash`). El texto lleva el proveedor y el id de
 * la solicitud: el aplicador los compara con la fila, así que un cifrado no se
 * puede mover a otra solicitud ni a otro proveedor.
 */
export function cifrarParaElServidor(
  llave: LlavePublica,
  proveedor: ProveedorClave,
  solicitudId: string,
  clave: string,
): string {
  const texto = `${CABECERA_TEXTO_CIFRADO}\n${proveedor}\n${solicitudId}\n${clave}`;
  return publicEncrypt(
    { key: llave.llave, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(texto, 'utf8'),
  ).toString('base64');
}

export interface EnlacePago {
  url: string | null;
  /** Por qué no hay enlace (`[VERIFICAR]`), o null. */
  aviso: string | null;
}

/**
 * El enlace oficial de pago de cada proveedor, del entorno del CRM. No se
 * escribe ninguno de memoria: sin la variable, la pantalla dice
 * `[VERIFICAR]` y el botón no lleva a ningún sitio. Tiene que ser https y del
 * dominio del proveedor.
 */
export function enlacePago(proveedor: ProveedorClave, entorno: NodeJS.ProcessEnv): EnlacePago {
  const { variablePago, dominioPago } = DESCRIPCION_PROVEEDORES[proveedor];
  const texto = (entorno[variablePago] ?? '').trim();
  if (!texto) {
    return { url: null, aviso: 'Falta el enlace oficial de pago de este proveedor.' };
  }
  let url: URL;
  try {
    url = new URL(texto);
  } catch {
    return { url: null, aviso: 'El enlace de pago de este proveedor está mal escrito.' };
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || (host !== dominioPago && !host.endsWith(`.${dominioPago}`)) || url.username || url.password) {
    return { url: null, aviso: `El enlace de pago tiene que ser https y de ${dominioPago}.` };
  }
  return { url: url.toString(), aviso: null };
}

/**
 * 2.15 /: los proveedores autorizados en la lista, una lista en la configuración
 * del CRM (`CRM_PROVEEDORES_PERMITIDOS`, separada por comas). Es el techo: lo que no está aquí no se puede cargar en
 * «Proveedores y claves» ni marcar como autorizado en «Modelo y protección», y el agente no lo recibe en su lista
 * aunque la base diga otra cosa. Por defecto, los dos que la lista enviada nombra y que ya están en uso (DeepSeek
 * y ElevenLabs); Anthropic, OpenAI y Gemini quedan fuera hasta que el negocio los autorice por escrito.
 */
export const VARIABLE_PROVEEDORES_PERMITIDOS = 'CRM_PROVEEDORES_PERMITIDOS';
export const PROVEEDORES_PERMITIDOS_POR_DEFECTO: readonly ProveedorClave[] = ['deepseek', 'elevenlabs'];

/** La lista del entorno (vacía o sin la variable: la de por defecto). Los nombres desconocidos se ignoran. Pura. */
export function proveedoresPermitidos(entorno: NodeJS.ProcessEnv = process.env): ReadonlySet<ProveedorClave> {
  const texto = entorno[VARIABLE_PROVEEDORES_PERMITIDOS];
  if (texto === undefined || texto.trim() === '') return new Set(PROVEEDORES_PERMITIDOS_POR_DEFECTO);
  const pedidos = texto.split(',').map(p => p.trim().toLowerCase()).filter(p => p !== '' && p !== 'ninguno');
  return new Set(pedidos.filter(esProveedorClave));
}

/**
 * El texto para el negocio cuando un proveedor no está en la lista de autorizados: qué significa y qué
 * hacer, sin variables, códigos ni citas.
 */
export function textoProveedorNoAutorizado(proveedor: ProveedorClave): string {
  return `${DESCRIPCION_PROVEEDORES[proveedor].nombre} no está entre los servicios que el negocio autorizó para recibir datos de clientes. Para usarlo, la Dirección debe autorizarlo por escrito; con esa autorización lo habilitamos aquí.`;
}

/** Lo que el CRM lee del entorno al arrancar. */
export interface EntornoClavesApi {
  llavePublica: EstadoLlavePublica;
  pagos: Record<ProveedorClave, EnlacePago>;
  /** 2.15 /: los autorizados en la lista (`CRM_PROVEEDORES_PERMITIDOS`). */
  listaPermitida: ReadonlySet<ProveedorClave>;
}

export function entornoClavesApiDesde(entorno: NodeJS.ProcessEnv): EntornoClavesApi {
  return {
    listaPermitida: proveedoresPermitidos(entorno),
    llavePublica: leerLlavePublica(entorno[VARIABLE_LLAVE_PUBLICA]),
    // Uno por proveedor de la lista: un proveedor nuevo no puede quedarse sin su enlace (ni sin su `[VERIFICAR]`).
    pagos: Object.fromEntries(PROVEEDORES_CLAVES.map(p => [p, enlacePago(p, entorno)])) as Record<ProveedorClave, EnlacePago>,
  };
}
