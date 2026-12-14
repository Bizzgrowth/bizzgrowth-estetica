import type { Configuracion } from '../../nucleo/configuracion';
import { DESCRIPCION_PROVEEDORES, esProveedorClave } from '../claves-api/claves-api';
import { urlDelAgente } from '../prompt-agente/cliente-agente-prompt';

/**
 * Sondas del semáforo de integraciones ( M6, «semáforo de
 * integraciones incluido Chatwoot»;, paquete K-12).
 *
 * Cada sonda hace UNA lectura barata contra el servicio real, con tiempo
 * máximo, y devuelve un estado que se puede discutir:
 *
 * | Estado | Qué significa |
 * |---|---|
 * | `ok` | Respondió bien ahora mismo. |
 * | `error` | No respondió a tiempo, rechazó al CRM o respondió mal. |
 * | `sin_configurar` | Faltan variables en el servidor: no se llamó a nada. |
 * | `apagado` | El interruptor lo apaga a propósito (Mercado Pago apagado en «Conexiones»). |
 * | `simulado` | Conector simulado: no hay nada conectado (Mercado Pago sin conectar). |
 *
 * Nada de lo que se devuelve lleva un token, una URL ni el cuerpo de una
 * respuesta: solo el código HTTP, el tiempo y un texto fijo.
 */

export type EstadoIntegracion = 'ok' | 'error' | 'sin_configurar' | 'apagado' | 'simulado';

export interface ItemIntegracion {
  codigo: string;
  nombre: string;
  estado: EstadoIntegracion;
  detalle: string;
  /** Milisegundos que tardó la sonda; null si no se llamó a nada. */
  ms: number | null;
  /** solo en «Modelo de IA» (`llm-gateway`), lo que dice el agente de sus proveedores. */
  modelo?: ResumenModelo | null;
  /** (fila 18): un aviso en palabras del negocio que no cambia el color (p. ej. una línea que el CRM no lee). */
  aviso?: string | null;
}

/**
 * el modelo de IA visto desde el agente (bloque `modelo` de su `/salud`), en palabras del negocio: los
 * proveedores con su nombre, sin códigos ni variables.
 */
export interface ResumenModelo {
  /** El proveedor que responde ahora (nombre), o null si ninguno está disponible. */
  enUso: string | null;
  /** El último que respondió y cuándo. */
  ultimo: string | null;
  ultimoEn: string | null;
  /** «En orden» o «Rotar». */
  modo: 'orden' | 'rotar';
  respaldos24h: number;
  /**
   * Los que fallaron en las últimas 24 h (sin decir por qué; antes «sin saldo»). El motivo exacto queda en el
   * `/salud` del agente y en el monitoreo interno, no en el panel.
   */
  fallaron: string[];
  /** Los que tuvieron la clave rechazada en las últimas 24 h. */
  claveRechazada: string[];
  /** Los que están en pausa ahora. */
  enPausa: string[];
  /** Lo que hay que mirar, en una frase; null si todo va bien. */
  aviso: string | null;
}

/**
 * Tiempo máximo de cada sonda. El criterio de K-12 es que un servicio caído se
 * vea como «error» en 5 s o menos; las sondas corren en paralelo, así que el
 * semáforo entero tarda como la más lenta.
 */
export const TIEMPO_SONDA_MS = 4_000;

/** Lo máximo que se lee de una respuesta: las sondas solo miran un campo. */
const BYTES_MAXIMOS = 256 * 1024;

/** Dónde vive la pasarela del modelo para el CRM (red `interna`, alias `llm-gateway`; ops/compose/prod/llm.yml). */
export const URL_PASARELA_POR_DEFECTO = 'http://llm-gateway:4000';
/** Salud de LiteLLM sin autenticación y sin llamar a ningún modelo (ops/compose/prod/llm.yml, «salud»). */
export const RUTA_SALUD_PASARELA = '/health/liveliness';
/** Salud del agente (agente-ia/src/http/controladores.ts, `ControladorSalud`; la usa su healthcheck). */
export const RUTA_SALUD_AGENTE = '/salud';
/**
 * dónde sondea el CRM su propia API. `api` es el alias de
 * crm-api en la red `crm-privada` (ops/compose/prod/crm.yml), la misma
 * dirección a la que el nginx del panel manda `/api/` (`proxy_pass
 * http://api:4000`, frontend-crm/nginx.conf). El worker, que es quien muestrea
 * el histórico, está en `crm-privada`; `127.0.0.1` no serviría desde él (no
 * tiene HTTP). `CRM_SONDA_API_URL` la cambia (p. ej. en desarrollo fuera de Docker).
 */
export const URL_API_CRM_POR_DEFECTO = 'http://api:4000';
/**
 * Salud del CRM, pública (backend/src/modulos/http/controladores.ts,
 * `ControladorSalud`: `{ estado: 'ok', servicio: 'crm' }`). La miran el
 * healthcheck de crm-api en crm.yml y ops/compose/prod/smoke-test.sh.
 */
export const RUTA_SALUD_CRM = '/api/salud';

export type FetchSonda = (url: string, init: RequestInit) => Promise<Response>;

export interface DependenciasSondas {
  entorno: Record<string, string | undefined>;
  configuracion: Pick<Configuracion, 'chatwoot' | 'agenteTokenServicio'>;
  consultarBase: () => Promise<unknown>;
  fetch: FetchSonda;
  tiempoMs: number;
  /** La pasarela de pagos conmutable (`PagosMercadoPago`). Sin ella, Mercado Pago se informa como simulado. */
  mercadoPago?: { estadoSemaforo(tiempoMs: number): Promise<{ estado: EstadoIntegracion; detalle: string; ms: number | null; aviso?: string | null }> };
}

//****  Utilidades  ****//

type Respuesta = { ok: true; status: number; cuerpo: unknown; ms: number } | { ok: false; motivo: string; ms: number };

function segundos(ms: number): string {
  return `${Math.round(ms / 100) / 10} s`.replace('.', ',');
}

/**
 * GET con tiempo máximo. No sigue redirecciones (un token no viaja a otro
 * sitio) y nunca devuelve el cuerpo crudo ni la URL en el motivo.
 */
async function pedir(dep: DependenciasSondas, url: string, encabezados: Record<string, string> = {}): Promise<Respuesta> {
  const inicio = Date.now();
  let respuesta: Response;
  try {
    respuesta = await dep.fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json', ...encabezados },
      redirect: 'error',
      signal: AbortSignal.timeout(dep.tiempoMs),
    });
  } catch (error) {
    const nombre = (error as { name?: string } | null)?.name;
    const vencido = nombre === 'TimeoutError' || nombre === 'AbortError';
    return { ok: false, motivo: vencido ? `no respondió en ${segundos(dep.tiempoMs)}` : 'no se pudo conectar', ms: Date.now() - inicio };
  }
  let cuerpo: unknown = null;
  try {
    const texto = await respuesta.text();
    if (texto.length <= BYTES_MAXIMOS) cuerpo = JSON.parse(texto);
  } catch {
    cuerpo = null;
  }
  return { ok: true, status: respuesta.status, cuerpo, ms: Date.now() - inicio };
}

/** Una promesa que no es `fetch` (base) con el mismo tiempo máximo. */
async function conTope<T>(promesa: Promise<T>, tiempoMs: number): Promise<{ valor: T } | { vencido: true } | { error: unknown }> {
  let reloj: NodeJS.Timeout | undefined;
  const vencido = new Promise<{ vencido: true }>(resolver => {
    reloj = setTimeout(() => resolver({ vencido: true }), tiempoMs);
  });
  try {
    return await Promise.race([promesa.then(valor => ({ valor }), (error: unknown) => ({ error })), vencido]);
  } finally {
    if (reloj) clearTimeout(reloj);
  }
}

/** Solo un servicio de la red interna o de la propia máquina, sin usuario, ruta ni consulta (como `AGENTE_IA_URL`). */
function urlInterna(crudo: string): string | null {
  let url: URL;
  try {
    url = new URL(crudo);
  } catch {
    return null;
  }
  const interno = /^[a-z0-9][a-z0-9-]*$/i.test(url.hostname) || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (!['http:', 'https:'].includes(url.protocol) || !interno || url.username || url.password) return null;
  if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) return null;
  return url.origin;
}

function tokenLecturaChatwoot(dep: DependenciasSondas): string {
  const lectura = (dep.entorno['CHATWOOT_TOKEN_LECTURA'] ?? '').trim();
  return lectura || (dep.configuracion.chatwoot?.token ?? '');
}

function item(codigo: string, nombre: string, estado: EstadoIntegracion, detalle: string, ms: number | null): ItemIntegracion {
  return { codigo, nombre, estado, detalle, ms };
}

//****  Las sondas  ****//

export async function sondaBase(dep: DependenciasSondas): Promise<ItemIntegracion> {
  const inicio = Date.now();
  const resultado = await conTope(dep.consultarBase(), dep.tiempoMs);
  const ms = Date.now() - inicio;
  if ('valor' in resultado) return item('postgres', 'Base de datos', 'ok', 'PostgreSQL con los datos del CRM responde.', ms);
  const motivo = 'vencido' in resultado ? `no respondió en ${segundos(dep.tiempoMs)}` : 'falló la consulta';
  return item('postgres', 'Base de datos', 'error', `PostgreSQL ${motivo}.`, ms);
}

/** Chatwoot: `GET /api/v1/profile` con el token de lectura del CRM (el mismo de `LectorChatwoot`). */
export async function sondaChatwoot(dep: DependenciasSondas): Promise<ItemIntegracion> {
  const nombre = 'Chatwoot (conversaciones de las asesoras)';
  const config = dep.configuracion.chatwoot;
  if (!config) {
    return item('chatwoot', nombre, 'sin_configurar', 'Chatwoot no está conectado al CRM: se usa el simulador.', null);
  }
  const r = await pedir(dep, `${config.url}/api/v1/profile`, { api_access_token: tokenLecturaChatwoot(dep) });
  if (!r.ok) return item('chatwoot', nombre, 'error', `Chatwoot ${r.motivo}.`, r.ms);
  if (r.status === 200) {
    const ok = item('chatwoot', nombre, 'ok', 'Responde y acepta la conexión del CRM.', r.ms);
    const aviso = await lineasQueNoLee(dep);
    return aviso ? { ...ok, aviso } : ok;
  }
  if (r.status === 401) return item('chatwoot', nombre, 'error', 'Chatwoot no acepta la conexión del CRM.', r.ms);
  return item('chatwoot', nombre, 'error', `Chatwoot respondió ${r.status}.`, r.ms);
}

/**
 * (lista única fila 18; medido en producción): el CRM lee Chatwoot con `CHATWOOT_TOKEN_LECTURA`,
 * un usuario agente que solo ve las bandejas de las que es miembro. Una línea nueva (p. ej. una por QR) de la que no es
 * miembro no entra al CRM: sin leads, sin pipeline y sin envío a Meta, y nadie se entera. Aquí se comparan las bandejas
 * que ve ese token con las que ve el de administración (`CHATWOOT_TOKEN`) y se dice cuáles no lee, sin cambiar el color
 * (Chatwoot sí responde). Si `CHATWOOT_BANDEJAS_CRM` está puesta y la bandeja no está, no se avisa (es a propósito).
 * Sin token de lectura propio, o si una de las dos lecturas falla, no se dice nada.
 */
async function lineasQueNoLee(dep: DependenciasSondas): Promise<string | null> {
  const config = dep.configuracion.chatwoot;
  const lectura = (dep.entorno['CHATWOOT_TOKEN_LECTURA'] ?? '').trim();
  if (!config || !lectura || lectura === config.token) return null;
  const ruta = `${config.url}/api/v1/accounts/${config.cuentaId}/inboxes`;
  const [conLectura, conAdmin] = await Promise.all([pedir(dep, ruta, { api_access_token: lectura }), pedir(dep, ruta, { api_access_token: config.token })]);
  if (!conLectura.ok || !conAdmin.ok || conLectura.status !== 200 || conAdmin.status !== 200) return null;
  const leidas = bandejasDe(conLectura.cuerpo);
  const todas = bandejasDe(conAdmin.cuerpo);
  if (!leidas || !todas) return null;
  const permitidas = (dep.entorno['CHATWOOT_BANDEJAS_CRM'] ?? '').split(',').map(x => Number(x.trim())).filter(x => Number.isInteger(x) && x > 0);
  const vistas = new Set(leidas.map(b => b.id));
  const faltan = todas.filter(b => Number.isInteger(b.id) && b.id > 0 && !vistas.has(b.id) && (permitidas.length === 0 || permitidas.includes(b.id) || b.channel_type === 'Channel::Api'));
  if (faltan.length === 0) return null;
  const lista = faltan.map(b => `${b.id} «${b.name}»`).join(', ');
  return `El CRM no lee ${faltan.length === 1 ? 'la línea' : 'las líneas'} ${lista}: sus conversaciones no entran al CRM ni al pipeline. Se registra en Conexiones, con «Registrar en el CRM».`;
}

interface BandejaLeida {
  id: number;
  name: string;
  channel_type: string;
  reauthorization_required: boolean | null;
}

function bandejasDe(cuerpo: unknown): BandejaLeida[] | null {
  const payload = (cuerpo as { payload?: unknown } | null)?.payload;
  if (!Array.isArray(payload)) return null;
  // Solo estos cuatro campos: el resto de la bandeja (provider_config, con el
  // token de Meta para un administrador) no se copia a ningún sitio.
  return payload.map(b => {
    const bandeja = (b ?? {}) as Record<string, unknown>;
    return {
      id: Number(bandeja['id']),
      name: String(bandeja['name'] ?? ''),
      channel_type: String(bandeja['channel_type'] ?? ''),
      reauthorization_required: typeof bandeja['reauthorization_required'] === 'boolean' ? (bandeja['reauthorization_required'] as boolean) : null,
    };
  });
}

/**
 * WhatsApp, mirado en la bandeja de Chatwoot (`Channel::Whatsapp`), que es la
 * que habla con Meta. Si `CHATWOOT_BANDEJAS_CRM` está puesta, solo cuentan esas.
 * `reauthorization_required` se usa si Chatwoot lo informa en `GET /inboxes`
 * [VERIFICAR contra el código de Chatwoot v4.17.1]; si no viene, no cambia el
 * estado. Este semáforo no ve los envíos que Meta rechaza: esos están en la
 * conversación de Chatwoot.
 */
export async function sondaWhatsapp(dep: DependenciasSondas): Promise<ItemIntegracion> {
  const nombre = 'WhatsApp (línea en Chatwoot)';
  const config = dep.configuracion.chatwoot;
  if (!config) {
    return item('whatsapp', nombre, 'sin_configurar', 'Se revisa en Chatwoot, y Chatwoot no está conectado al CRM.', null);
  }
  const r = await pedir(dep, `${config.url}/api/v1/accounts/${config.cuentaId}/inboxes`, { api_access_token: tokenLecturaChatwoot(dep) });
  if (!r.ok) return item('whatsapp', nombre, 'error', `No se pudo leer la línea: Chatwoot ${r.motivo}.`, r.ms);
  if (r.status !== 200) return item('whatsapp', nombre, 'error', `No se pudo leer la línea: Chatwoot respondió con un error (${r.status}).`, r.ms);
  const bandejas = bandejasDe(r.cuerpo);
  if (!bandejas) return item('whatsapp', nombre, 'error', 'Chatwoot respondió algo que no es la lista de líneas.', r.ms);

  const permitidas = (dep.entorno['CHATWOOT_BANDEJAS_CRM'] ?? '')
    .split(',')
    .map(x => Number(x.trim()))
    .filter(x => Number.isInteger(x) && x > 0);
  const deWhatsapp = bandejas.filter(
    b => b.channel_type === 'Channel::Whatsapp' && (permitidas.length === 0 || permitidas.includes(b.id)),
  );
  if (deWhatsapp.length === 0) {
    const donde = permitidas.length > 0 ? ` entre las que lee el CRM (${permitidas.join(', ')})` : '';
    return item('whatsapp', nombre, 'error', `No hay ninguna línea de WhatsApp en Chatwoot${donde}.`, r.ms);
  }
  const porReconectar = deWhatsapp.find(b => b.reauthorization_required === true);
  if (porReconectar) {
    return item('whatsapp', nombre, 'error', `Chatwoot pide volver a conectar la línea ${porReconectar.id} «${porReconectar.name}».`, r.ms);
  }
  const lista = deWhatsapp.map(b => `${b.id} «${b.name}»`).join(', ');
  const plural = deWhatsapp.length === 1 ? 'Línea' : 'Líneas';
  return item('whatsapp', nombre, 'ok', `${plural} ${lista} de WhatsApp activa${deWhatsapp.length === 1 ? '' : 's'} en Chatwoot. Los envíos que Meta rechace se ven en la conversación.`, r.ms);
}

/**
 * La propia API del CRM (; duda de E-P8H: «la solución» del
 * incluye el CRM, y el semáforo solo miraba su base). `GET /api/salud`
 * sin token, con el mismo tope y los mismos colores que las demás. Exige
 * `servicio: 'crm'`: si la dirección apunta a otro servicio que también dice
 * «ok», no se da por buena.
 */
export async function sondaCrm(dep: DependenciasSondas): Promise<ItemIntegracion> {
  const nombre = 'API del CRM';
  const crudo = (dep.entorno['CRM_SONDA_API_URL'] ?? '').trim() || URL_API_CRM_POR_DEFECTO;
  const origen = urlInterna(crudo);
  if (!origen) return item('crm-api', nombre, 'error', 'La dirección para revisar la API del CRM está mal configurada.', null);
  const r = await pedir(dep, `${origen}${RUTA_SALUD_CRM}`);
  if (!r.ok) return item('crm-api', nombre, 'error', `La API del CRM ${r.motivo}.`, r.ms);
  const cuerpo = (r.cuerpo ?? {}) as { estado?: unknown; servicio?: unknown };
  if (r.status === 200 && cuerpo.estado === 'ok' && cuerpo.servicio === 'crm') {
    return item('crm-api', nombre, 'ok', 'Responde su salud, la misma que miran el despliegue y la prueba de humo.', r.ms);
  }
  if (r.status === 200) return item('crm-api', nombre, 'error', 'En esa dirección responde algo que no es la salud del CRM.', r.ms);
  return item('crm-api', nombre, 'error', `La API del CRM respondió ${r.status}.`, r.ms);
}

/**
 * La salud del agente, pedida UNA vez por comprobación aunque la lean dos sondas (el agente y, el modelo de
 * IA, que toma de ahí el bloque `modelo`).
 */
const saludesDelAgente = new WeakMap<DependenciasSondas, Promise<Respuesta | { error: string }>>();
function saludDelAgente(dep: DependenciasSondas): Promise<Respuesta | { error: string }> {
  let promesa = saludesDelAgente.get(dep);
  if (!promesa) {
    const destino = urlDelAgente(dep.entorno);
    promesa = 'error' in destino ? Promise.resolve({ error: destino.error }) : pedir(dep, `${destino.url}${RUTA_SALUD_AGENTE}`);
    saludesDelAgente.set(dep, promesa);
  }
  return promesa;
}

const nombreProveedor = (p: unknown): string | null => (esProveedorClave(p) ? DESCRIPCION_PROVEEDORES[p].nombre : null);
const nombres = (lista: unknown): string[] => (Array.isArray(lista) ? lista.map(nombreProveedor).filter((x): x is string => x !== null) : []);
const juntar = (lista: string[]): string => (lista.length <= 1 ? (lista[0] ?? '') : `${lista.slice(0, -1).join(', ')} y ${lista.at(-1)}`);

/**
 * el bloque `modelo` del `/salud` del agente, en palabras del negocio. `null` si el agente no lo trae
 * (un agente anterior) o no respondió. Pura.
 */
export function resumenModelo(cuerpo: unknown): ResumenModelo | null {
  const m = (cuerpo as { modelo?: unknown } | null)?.modelo as Record<string, unknown> | undefined;
  if (!m || typeof m !== 'object') return null;
  const ultimas = (m['ultimas24h'] ?? {}) as Record<string, unknown>;
  const ultimo = (m['ultimo'] ?? null) as { proveedor?: unknown; en?: unknown } | null;
  const enUso = nombreProveedor(m['enUso']);
  // el agente lo llama `saldoAgotado`; al panel llega como una falla más, sin saldo ni recargas.
  const fallaron = nombres(ultimas['saldoAgotado']);
  const claveRechazada = nombres(ultimas['claveRechazada']);
  const enPausa = nombres(Array.isArray(m['enPausa']) ? (m['enPausa'] as { proveedor?: unknown }[]).map(p => p?.proveedor) : []);
  const respaldos = typeof ultimas['respaldos'] === 'number' ? (ultimas['respaldos'] as number) : 0;
  const lista = Array.isArray(m['lista']) ? (m['lista'] as unknown[]) : [];
  const avisos: string[] = [];
  if (!enUso && lista.length > 0) avisos.push('Ningún proveedor responde ahora: las conversaciones pasan a una persona.');
  if (lista.length === 0) avisos.push('No hay ningún proveedor autorizado y con clave: las conversaciones pasan a una persona.');
  // el negocio no ve el saldo ni el motivo; el equipo técnico recibe el aviso por correo (monitoreo,
  // negocio-saldo-ia).
  if (fallaron.length) avisos.push(`${juntar(fallaron)} dejó de responder en las últimas 24 horas. Ya se avisó para revisarlo.`);
  if (claveRechazada.length) avisos.push(`La clave de ${juntar(claveRechazada)} fue rechazada en las últimas 24 horas: revísala en «Proveedores y claves».`);
  if (respaldos > 0) avisos.push(`${respaldos === 1 ? 'Una respuesta salió' : `${respaldos} respuestas salieron`} con un proveedor de respaldo en las últimas 24 horas.`);
  return {
    enUso,
    ultimo: nombreProveedor(ultimo?.proveedor),
    ultimoEn: typeof ultimo?.en === 'string' ? ultimo.en : null,
    modo: m['modo'] === 'rotar' ? 'rotar' : 'orden',
    respaldos24h: respaldos,
    fallaron,
    claveRechazada,
    enPausa,
    aviso: avisos.length ? avisos.join(' ') : null,
  };
}

/** Agente de IA: `GET /salud` (sin token). Sin `AGENTE_TOKEN_SERVICIO` el CRM no tiene agente. */
export async function sondaAgente(dep: DependenciasSondas): Promise<ItemIntegracion> {
  const nombre = 'La IA';
  if (!dep.configuracion.agenteTokenServicio) {
    return item('agente-ia', nombre, 'sin_configurar', 'La IA no está conectada a este CRM.', null);
  }
  const r = await saludDelAgente(dep);
  if ('error' in r) return item('agente-ia', nombre, 'error', r.error, null);
  if (!r.ok) return item('agente-ia', nombre, 'error', `La IA ${r.motivo}.`, r.ms);
  const estado = (r.cuerpo as { estado?: unknown } | null)?.estado;
  if (r.status === 200 && estado === 'ok') return item('agente-ia', nombre, 'ok', 'Responde, con su base y su cola.', r.ms);
  if (r.status === 503) return item('agente-ia', nombre, 'error', 'La IA responde, pero su base o su cola no contestan.', r.ms);
  return item('agente-ia', nombre, 'error', `La IA respondió con un error (${r.status}).`, r.ms);
}

/**
 * Pasarela del modelo (LiteLLM): `GET /health/liveliness`, sin clave y sin
 * gastar tokens. `CRM_SONDA_LLM_URL` cambia la dirección (por defecto
 * `http://llm-gateway:4000`); la pasarela solo existe para el agente, así que
 * sin agente no se sondea.
 */
export async function sondaPasarela(dep: DependenciasSondas): Promise<ItemIntegracion> {
  const nombre = 'Servicio de la IA';
  if (!dep.configuracion.agenteTokenServicio) {
    return item('llm-gateway', nombre, 'sin_configurar', 'Sin la IA conectada no se usa este servicio.', null);
  }
  const crudo = (dep.entorno['CRM_SONDA_LLM_URL'] ?? '').trim() || URL_PASARELA_POR_DEFECTO;
  const origen = urlInterna(crudo);
  if (!origen) return item('llm-gateway', nombre, 'error', 'La dirección para revisar el servicio de la IA está mal configurada.', null);
  // además de la pasarela, lo que dice el agente de sus proveedores (en uso, último, respaldos y fallas en 24 h).
  const [r, salud] = await Promise.all([pedir(dep, `${origen}${RUTA_SALUD_PASARELA}`), saludDelAgente(dep)]);
  const modelo = 'ok' in salud && salud.ok && salud.status === 200 ? resumenModelo(salud.cuerpo) : null;
  const conModelo = (i: ItemIntegracion): ItemIntegracion => (modelo ? { ...i, modelo } : i);
  if (!r.ok) return conModelo(item('llm-gateway', nombre, 'error', `El servicio de la IA ${r.motivo}.`, r.ms));
  if (r.status !== 200) return conModelo(item('llm-gateway', nombre, 'error', `El servicio de la IA respondió con un error (${r.status}).`, r.ms));
  // Ningún proveedor disponible: el asistente no puede contestar, aunque la pasarela esté viva.
  if (modelo && !modelo.enUso) return conModelo(item('llm-gateway', nombre, 'error', modelo.aviso ?? 'Ningún proveedor responde ahora.', r.ms));
  return conModelo(item('llm-gateway', nombre, 'ok', 'Responde. Esta revisión no le escribe a la IA.', r.ms));
}

/** Mercado Pago sin conectar: los enlaces de pago son de prueba. Se dice así y no «en verde». */
export const DETALLE_MERCADO_PAGO_SIN_CONECTAR = 'Sin conectar: los enlaces de pago son de prueba y no cobran nada de verdad.';

/**
 * Mercado Pago según su fila de «Conexiones» (`PagosMercadoPago.estadoSemaforo`): sin conectar, `simulado`; apagada,
 * `apagado`; encendida sin terminar, `sin_configurar`; conectada, una búsqueda que solo lee, con el tiempo máximo.
 */
export async function sondaMercadoPago(dep: DependenciasSondas): Promise<ItemIntegracion> {
  const nombre = 'Mercado Pago';
  if (!dep.mercadoPago) return item('mercadopago', nombre, 'simulado', DETALLE_MERCADO_PAGO_SIN_CONECTAR, null);
  const inicio = Date.now();
  const r = await conTope(dep.mercadoPago.estadoSemaforo(dep.tiempoMs), dep.tiempoMs + 500);
  if ('vencido' in r) return item('mercadopago', nombre, 'error', `Mercado Pago no respondió en ${segundos(dep.tiempoMs)}.`, Date.now() - inicio);
  if ('error' in r) return item('mercadopago', nombre, 'error', 'No se pudo leer la conexión de Mercado Pago en el CRM.', Date.now() - inicio);
  const salida = item('mercadopago', nombre, r.valor.estado, r.valor.detalle, r.valor.ms);
  return r.valor.aviso ? { ...salida, aviso: r.valor.aviso } : salida;
}

/** Todas las sondas en paralelo: el semáforo tarda como la más lenta, nunca la suma. */
export async function sondearTodo(dep: DependenciasSondas): Promise<ItemIntegracion[]> {
  return Promise.all([
    // la propia API del CRM, primera de la lista.
    sondaCrm(dep),
    sondaBase(dep),
    sondaChatwoot(dep),
    sondaWhatsapp(dep),
    sondaAgente(dep),
    sondaPasarela(dep),
    sondaMercadoPago(dep),
  ]);
}
