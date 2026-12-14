/**
 * TRAZABILIDAD: de dónde viene cada petición de una persona (IP, navegador, equipo, marca del
 * dispositivo y, si llamó desde Chatwoot, quién es allí), guardado durante la petición para que la auditoría y el
 * historial de accesos lo lean sin pasarlo de mano en mano.
 *
 * Cómo: el middleware de `app.module.ts` abre un `AsyncLocalStorage` por petición (salvo webhooks y la API interna,
 * que no los hace una persona). `Auditor.registrar` y `RegistroAccesos` lo leen con {@link trazaActual}. Un trabajo del
 * worker no tiene traza: su auditoría sale sin contexto, como siempre.
 *
 * ── La IP pública (proxies de confianza)
 *
 * En producción la petición llega por Caddy (contenedor del proxy, medido el
 * ) y por el nginx del panel (`frontend-crm/nginx.conf`, `$proxy_add_x_forwarded_for`), así que el backend
 * recibe `X-Forwarded-For: <cliente>, <IP de Caddy en la red edge>` y `req.ip` es la del nginx. Caddy, sin
 * `trusted_proxies`, descarta el X-Forwarded-For que mande el navegador: «the proxy will ignore their values from
 * incoming requests, to prevent spoofing» (caddyserver.com/docs/caddyfile/directives/reverse_proxy, consultado el
 * ). Los proxies de confianza son los saltos con IP privada (las redes Docker): la IP del cliente es la
 * primera PÚBLICA leyendo la cadena de derecha a izquierda. Aunque Caddy un día dejara pasar la cabecera, un valor
 * inventado quedaría a la IZQUIERDA del que añade Caddy y no se elegiría. Si todo es privado (desarrollo, red local),
 * vale la primera de la izquierda. La cadena entera se guarda aparte (`ip_cadena`).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import type { TipoEquipo } from '../comun/contratos';

/** Quién es en Chatwoot quien llama (verificado contra Chatwoot por `quienEnChatwoot`). */
export interface PersonaTrazada {
  id: number;
  nombre: string;
  rol: string;
  /** SHA-256 (16 caracteres) del `client` de su sesión de Chatwoot: une las peticiones de un mismo inicio de sesión. */
  sesionRef: string | null;
}

export interface Traza {
  ip: string | null;
  ipCadena: string | null;
  userAgent: string | null;
  navegador: string | null;
  sistema: string | null;
  equipo: TipoEquipo;
  dispositivo: string | null;
  /** `panel` (el CRM) o `chatwoot` (lo llamó el script inyectado en Chatwoot con la sesión de una persona). */
  origen: 'panel' | 'chatwoot';
  chatwoot: PersonaTrazada | null;
}

const almacen = new AsyncLocalStorage<Traza>();

/** La traza de la petición en curso, o `null` fuera de una petición de una persona (worker, webhooks, pruebas). */
export function trazaActual(): Traza | null {
  return almacen.getStore() ?? null;
}

/** Corre `trabajo` con esta traza (el middleware; las pruebas). */
export function conTraza<T>(traza: Traza, trabajo: () => T): T {
  return almacen.run(traza, trabajo);
}

/**
 * Anota en la traza de la petición quién es en Chatwoot quien llama. Lo llama `quienEnChatwoot` cuando Chatwoot
 * confirma la sesión: todo lo que se audite después en esa petición lleva a esa persona. Fuera de una petición, nada.
 */
export function fijarPersonaChatwoot(persona: { id: number; nombre: string; rol: string }, client: string | null): void {
  const traza = almacen.getStore();
  if (!traza) return;
  traza.origen = 'chatwoot';
  traza.chatwoot = {
    id: persona.id,
    nombre: persona.nombre.slice(0, 200),
    rol: persona.rol.slice(0, 30),
    sesionRef: client ? resumenSesion(client) : null,
  };
}

/** SHA-256 recortado de un identificador de sesión: sirve para comparar, no para volver a la sesión. */
export function resumenSesion(valor: string): string {
  return createHash('sha256').update(valor).digest('hex').slice(0, 16);
}

type Cabeceras = Record<string, string | string[] | undefined>;

const una = (v: string | string[] | undefined): string => (Array.isArray(v) ? v.join(',') : (v ?? ''));

/** La traza de una petición: IP elegida, user-agent leído y marca del dispositivo (validada). */
export function trazaDePeticion(cabeceras: Cabeceras, ipSocket: string | undefined): Traza {
  const { ip, cadena } = ipDelCliente(una(cabeceras['x-forwarded-for']), ipSocket);
  const userAgent = una(cabeceras['user-agent']).slice(0, 400) || null;
  const leido = leerAgente(userAgent);
  return {
    ip,
    ipCadena: cadena,
    userAgent,
    ...leido,
    dispositivo: marcaDispositivo(una(cabeceras['x-dispositivo'])),
    origen: 'panel',
    chatwoot: null,
  };
}

// ─────────────────────────────── IP ───────────────────────────────

/** IPv4 o IPv6 sin puerto; `::ffff:1.2.3.4` queda en `1.2.3.4`. `null` si no tiene forma de IP. */
export function normalizarIp(crudo: string): string | null {
  let v = crudo.trim().replace(/^\[|\]$/g, '');
  if (/^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(v)) v = v.slice(7);
  // IPv4 con puerto («1.2.3.4:5678»).
  const conPuerto = /^(\d+\.\d+\.\d+\.\d+):\d+$/.exec(v);
  if (conPuerto) v = conPuerto[1]!;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(v)) return v.split('.').every((n) => Number(n) <= 255) ? v : null;
  if (/^[0-9a-f:]+$/i.test(v) && v.includes(':') && v.length <= 45) return v.toLowerCase();
  return null;
}

/** Privada, de bucle local o de enlace local: un salto de las redes internas (Docker), de confianza. */
export function esIpPrivada(ip: string): boolean {
  if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) {
    const [a, b] = ip.split('.').map(Number) as [number, number];
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127) || a === 0;
  }
  return ip === '::1' || ip === '::' || /^f[cd]/.test(ip) || /^fe[89ab]/.test(ip);
}

/**
 * La IP del cliente: la primera pública de derecha a izquierda en `X-Forwarded-For` seguida de la del socket; si todas
 * son privadas, la primera de la izquierda. `cadena` es lo que llegó, recortado a 300 caracteres.
 */
export function ipDelCliente(xff: string, ipSocket: string | undefined): { ip: string | null; cadena: string | null } {
  const partes = xff.split(',').map((p) => p.trim()).filter(Boolean);
  const cadena = partes.length ? partes.join(', ').slice(0, 300) : null;
  const direccionesIp = [...partes, ipSocket ?? ''].map(normalizarIp).filter((x): x is string => x !== null);
  for (let i = direccionesIp.length - 1; i >= 0; i--) if (!esIpPrivada(direccionesIp[i]!)) return { ip: direccionesIp[i]!, cadena };
  return { ip: direccionesIp[0] ?? null, cadena };
}

// ─────────────────────────────── navegador ───────────────────────────────

/**
 * Navegador, sistema y tipo de equipo, leídos del user-agent. Es lo que el navegador declara, sin huellas: sirve para
 * distinguir «el Chrome del computador» de «el Safari del celular», no para identificar a nadie por sí solo.
 * Límite conocido: el Safari de un iPad moderno se presenta como un Mac (queda «computador»).
 */
export function leerAgente(ua: string | null): { navegador: string | null; sistema: string | null; equipo: TipoEquipo } {
  if (!ua) return { navegador: null, sistema: null, equipo: 'desconocido' };
  const version = (re: RegExp) => re.exec(ua)?.[1]?.split('.')[0] ?? '';
  const con = (nombre: string, v: string) => (v ? `${nombre} ${v}` : nombre);
  let navegador: string | null = null;
  if (/Edg(e|A|iOS)?\//.test(ua)) navegador = con('Edge', version(/Edg(?:e|A|iOS)?\/([\d.]+)/));
  else if (/OPR\/|Opera/.test(ua)) navegador = con('Opera', version(/OPR\/([\d.]+)/));
  else if (/SamsungBrowser\//.test(ua)) navegador = con('Samsung Internet', version(/SamsungBrowser\/([\d.]+)/));
  else if (/Firefox\/|FxiOS\//.test(ua)) navegador = con('Firefox', version(/(?:Firefox|FxiOS)\/([\d.]+)/));
  else if (/CriOS\//.test(ua)) navegador = con('Chrome', version(/CriOS\/([\d.]+)/));
  else if (/Chrome\//.test(ua)) navegador = con('Chrome', version(/Chrome\/([\d.]+)/));
  else if (/Safari\//.test(ua) && /Version\//.test(ua)) navegador = con('Safari', version(/Version\/([\d.]+)/));
  else if (/^Mozilla\//.test(ua)) navegador = 'Otro navegador';
  else navegador = ua.split(/[\s/]/)[0]!.slice(0, 40) || null;

  let sistema: string | null = null;
  if (/Windows NT 10/.test(ua)) sistema = 'Windows 10/11';
  else if (/Windows NT/.test(ua)) sistema = 'Windows';
  else if (/iPad/.test(ua)) sistema = con('iPadOS', version(/OS (\d+)_/));
  else if (/iPhone|iPod/.test(ua)) sistema = con('iOS', version(/OS (\d+)_/));
  else if (/Android/.test(ua)) sistema = con('Android', version(/Android (\d+)/));
  else if (/CrOS/.test(ua)) sistema = 'ChromeOS';
  else if (/Mac OS X|Macintosh/.test(ua)) sistema = 'macOS';
  else if (/Linux/.test(ua)) sistema = 'Linux';

  let equipo: TipoEquipo = 'desconocido';
  if (/iPad|Tablet/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua))) equipo = 'tableta';
  else if (/Mobi|iPhone|iPod|Android/.test(ua)) equipo = 'celular';
  else if (/Windows|Macintosh|X11|CrOS|Linux/.test(ua)) equipo = 'computador';
  return { navegador: navegador?.slice(0, 60) ?? null, sistema: sistema?.slice(0, 60) ?? null, equipo };
}

/** La marca del dispositivo que manda el navegador (`X-Dispositivo`): letras, números y guiones, 8 a 64. Si no, nula. */
export function marcaDispositivo(crudo: string): string | null {
  const v = crudo.trim();
  return /^[A-Za-z0-9-]{8,64}$/.test(v) ? v : null;
}
