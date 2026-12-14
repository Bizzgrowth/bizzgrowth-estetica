/**
 * Configuración del simulador. Todo por entorno; lo obligatorio no
 * tiene valor por defecto: un simulador mal configurado no debe arrancar a
 * medias y firmar con un secreto que Chatwoot no conoce.
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { esClienteDelSimulador } from './clientes';

export type Entorno = Record<string, string | undefined>;

/** Carpeta de meta-simulador, se ejecute desde `src/` (tsx) o desde `dist/src/`. */
export const RAIZ_PAQUETE = (() => {
  let dir = __dirname;
  while (!existsSync(join(dir, 'muestras')) && dirname(dir) !== dir) dir = dirname(dir);
  return dir;
})();

export class Configuracion {
  /** API Graph simulada: la usa Chatwoot por la red `interna`. */
  readonly puertoGraph: number;
  /** Página y API de pruebas, con Basic Auth: solo en 127.0.0.1 del servidor, por túnel SSH. */
  readonly puertoPagina: number;
  /** Contraseña de la página (usuario `simulador`). */
  readonly clave: string;
  readonly negocio: {
    /** App secret ficticio: el mismo que `provider_config.app_secret` en Chatwoot. */
    appSecret: string;
    verifyToken: string;
    phoneNumberId: string;
    wabaId: string;
    /** E.164 con «+», tal como lo guarda Chatwoot en `channel_whatsapp.phone_number`. */
    numero: string;
    /** Solo dígitos: `metadata.display_phone_number`. */
    numeroVisible: string;
    nombreVerificado: string;
  };
  /** Chatwoot por la red `interna` (`http://chatwoot:3000`). */
  readonly chatwootUrl: string;
  /** `FRONTEND_URL` de Chatwoot: sus enlaces de adjuntos se bajan por `chatwootUrl`. */
  readonly chatwootUrlPublica: string | null;
  /** Base de las URL de descarga que entrega el simulador (`http://meta-simulador:4300`). */
  readonly urlPropia: string;
  readonly datosDir: string;
  /** Directorio de los archivos de muestra (los únicos adjuntos que puede mandar una «cliente»). */
  readonly muestrasDir: string;
  readonly publicoDir: string;
  readonly ttlHoras: number;
  /** Espera antes de `sent`, `delivered` y `read`. */
  readonly retardosEstadosMs: [number, number, number];
  /** Esperas entre reintentos de un webhook a Chatwoot. Acotados: nunca para siempre. */
  readonly reintentosWebhookMs: number[];
  /** Validez de una URL de descarga de media. `[VERIFICAR]` la de Meta. */
  readonly validezDescargaS: number;
  /** Peticiones por minuto y por IP al puerto Graph (DoS). */
  readonly limiteGraphPorMinuto: number;
  /** Descargas de enlaces de adjuntos por minuto (SSRF/DoS), en total. */
  readonly limiteDescargasPorMinuto: number;
  /** Contraseñas equivocadas por minuto y por IP en la página antes de responder 429. */
  readonly limiteIntentosClavePorMinuto: number;

  constructor(env: Entorno = process.env) {
    this.puertoGraph = entero(env.PUERTO_GRAPH ?? '4300', 'PUERTO_GRAPH', 0);
    this.puertoPagina = entero(env.PUERTO_PAGINA ?? '4301', 'PUERTO_PAGINA', 0);
    this.clave = exigir(env, 'SIMULADOR_CLAVE');
    if (this.clave.length < 16) throw new Error('SIMULADOR_CLAVE debe tener al menos 16 caracteres.');

    const appSecret = exigir(env, 'META_APP_SECRET');
    if (appSecret.length < 16) throw new Error('META_APP_SECRET debe tener al menos 16 caracteres.');
    const numero = exigir(env, 'META_NUMERO');
    if (!/^\+[1-9]\d{6,14}$/.test(numero)) throw new Error('META_NUMERO debe ir en E.164 con «+» (p. ej. +573909990001).');
    this.negocio = {
      appSecret,
      verifyToken: exigir(env, 'META_VERIFY_TOKEN'),
      phoneNumberId: digitos(exigir(env, 'META_PHONE_NUMBER_ID'), 'META_PHONE_NUMBER_ID'),
      wabaId: digitos(exigir(env, 'META_WABA_ID'), 'META_WABA_ID'),
      numero,
      numeroVisible: numero.slice(1),
      nombreVerificado: (env.META_NOMBRE_VERIFICADO ?? 'Negocio Ejemplo (SIMULADOR)').trim(),
    };

    this.chatwootUrl = sinBarra(exigir(env, 'CHATWOOT_URL'));
    const publica = (env.CHATWOOT_URL_PUBLICA ?? '').trim();
    this.chatwootUrlPublica = publica ? sinBarra(publica) : null;
    this.urlPropia = sinBarra(exigir(env, 'URL_PROPIA'));
    this.datosDir = exigir(env, 'DATOS_DIR');
    this.muestrasDir = (env.MUESTRAS_DIR ?? '').trim() || join(RAIZ_PAQUETE, 'muestras');
    this.publicoDir = (env.PUBLICO_DIR ?? '').trim() || join(RAIZ_PAQUETE, 'publico');
    this.ttlHoras = entero(env.TTL_HORAS ?? '72', 'TTL_HORAS', 1);

    const retardos = lista(env.RETARDOS_ESTADOS_MS ?? '1000,1500,2000', 'RETARDOS_ESTADOS_MS');
    if (retardos.length !== 3) throw new Error('RETARDOS_ESTADOS_MS: tres valores (sent, delivered, read).');
    this.retardosEstadosMs = [retardos[0]!, retardos[1]!, retardos[2]!];
    this.reintentosWebhookMs = lista(env.REINTENTOS_WEBHOOK_MS ?? '1000,3000,9000', 'REINTENTOS_WEBHOOK_MS');
    if (this.reintentosWebhookMs.length > 5) throw new Error('REINTENTOS_WEBHOOK_MS: como mucho cinco reintentos.');
    this.validezDescargaS = entero(env.VALIDEZ_DESCARGA_S ?? '300', 'VALIDEZ_DESCARGA_S', 1);
    this.limiteGraphPorMinuto = entero(env.LIMITE_GRAPH_POR_MINUTO ?? '240', 'LIMITE_GRAPH_POR_MINUTO', 1);
    this.limiteDescargasPorMinuto = entero(env.LIMITE_DESCARGAS_POR_MINUTO ?? '30', 'LIMITE_DESCARGAS_POR_MINUTO', 1);
    this.limiteIntentosClavePorMinuto = entero(env.LIMITE_INTENTOS_CLAVE_POR_MINUTO ?? '20', 'LIMITE_INTENTOS_CLAVE_POR_MINUTO', 1);
  }

  /** URL del webhook de la bandeja, igual que la arma Chatwoot para Meta (con «+»). */
  get urlWebhook(): string {
    return `${this.chatwootUrl}/webhooks/whatsapp/${this.negocio.numero}`;
  }

  /** ¿El número (solo dígitos) es una de las cinco clientes del simulador? */
  esSintetico(telefono: string): boolean {
    return esClienteDelSimulador(telefono);
  }

  /** Orígenes de los que se aceptan enlaces de adjuntos: solo Chatwoot (SSRF). */
  get origenesDeAdjuntos(): string[] {
    return [this.chatwootUrl, this.chatwootUrlPublica].filter((x): x is string => !!x).map((u) => new URL(u).origin);
  }
}

function exigir(env: Entorno, clave: string): string {
  const valor = (env[clave] ?? '').trim();
  if (!valor) throw new Error(`Falta la variable de entorno ${clave}.`);
  return valor;
}

function entero(valor: string, clave: string, minimo: number): number {
  const n = Number(valor);
  if (!Number.isInteger(n) || n < minimo) throw new Error(`${clave} debe ser un entero ≥ ${minimo}.`);
  return n;
}

function lista(valor: string, clave: string): number[] {
  const partes = valor.split(',').map((p) => p.trim()).filter(Boolean);
  return partes.map((p) => entero(p, clave, 0));
}

function digitos(valor: string, clave: string): string {
  if (!/^\d{5,20}$/.test(valor)) throw new Error(`${clave} debe ser numérico.`);
  return valor;
}

function sinBarra(url: string): string {
  return url.replace(/\/+$/, '');
}
