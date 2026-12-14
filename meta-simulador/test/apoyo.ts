import { mkdtempSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Configuracion, type Entorno } from '../src/configuracion';
import { chatwootAceptaFirma, chatwootEncuentraCanal } from './oraculo-chatwoot';

export const SECRETO = 'secreto-de-app-ficticio-0123456789';
export const VERIFY = 'verify-token-ficticio';
export const CLAVE = 'clave-de-la-pagina-0123456789';
export const PNID = '990000000000001';
export const WABA = '990000000000002';
export const NUMERO = '+573909990001';
export const ANA = '573909990101';

export function entornoDePrueba(extra: Entorno = {}): Entorno {
  return {
    PUERTO_GRAPH: '0',
    PUERTO_PAGINA: '0',
    SIMULADOR_CLAVE: CLAVE,
    META_APP_SECRET: SECRETO,
    META_VERIFY_TOKEN: VERIFY,
    META_PHONE_NUMBER_ID: PNID,
    META_WABA_ID: WABA,
    META_NUMERO: NUMERO,
    CHATWOOT_URL: 'http://127.0.0.1:9',
    URL_PROPIA: 'http://127.0.0.1:9',
    DATOS_DIR: mkdtempSync(join(tmpdir(), 'meta-simulador-')),
    RETARDOS_ESTADOS_MS: '1,1,1',
    REINTENTOS_WEBHOOK_MS: '1,1,1',
    ...extra,
  };
}

export function configuracion(extra: Entorno = {}): Configuracion {
  return new Configuracion(entornoDePrueba(extra));
}

export interface Recibido {
  ruta: string;
  metodo: string;
  cuerpo: string;
  firma: string | undefined;
  /** Lo que haría Chatwoot: ¿acepta la firma y encuentra el canal? */
  firmaValida: boolean;
  canalEncontrado: boolean;
  json: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/**
 * Chatwoot falso: recibe webhooks como `/webhooks/whatsapp/:phone_number`,
 * los juzga con el oráculo (firma y canal) y responde lo que diga `responder`.
 * También sirve archivos en `/rails/active_storage/…` (enlaces de adjuntos) y
 * el GET de verificación (hub.challenge).
 */
export class ChatwootFalso {
  readonly recibidos: Recibido[] = [];
  responder: (r: Recibido) => number = (r) => (r.firmaValida ? 200 : 401);
  archivos = new Map<string, { tipo: string; datos: Buffer }>();
  /** Rutas que responden 302 a otra URL (para probar que no se siguen). */
  redirecciones = new Map<string, string>();
  /** Peticiones GET a /rails/active_storage/ recibidas (para probar que no se descargó nada). */
  descargas: string[] = [];
  private servidor: Server | null = null;
  url = '';

  async iniciar(): Promise<this> {
    this.servidor = createServer(async (req, res) => {
      const cuerpo = await leer(req);
      const u = new URL(req.url ?? '/', 'http://x');
      if (req.method === 'GET' && u.pathname.startsWith('/rails/active_storage/')) {
        this.descargas.push(u.pathname);
        const destino = this.redirecciones.get(u.pathname);
        if (destino) return void res.writeHead(302, { Location: destino }).end();
        if (u.pathname.endsWith('/enorme')) {
          // 17 MB por partes y sin Content-Length: solo un tope por streaming lo corta.
          res.writeHead(200, { 'Content-Type': 'image/jpeg' });
          const parte = Buffer.alloc(64 * 1024, 1);
          let enviados = 0;
          const escribir = () => {
            while (enviados < 17 * 1024 * 1024) {
              enviados += parte.length;
              if (!res.write(parte)) return void res.once('drain', escribir);
            }
            res.end();
          };
          res.on('error', () => undefined);
          escribir();
          return;
        }
        const a = this.archivos.get(u.pathname);
        if (!a) return void res.writeHead(404).end();
        res.writeHead(200, { 'Content-Type': a.tipo }).end(a.datos);
        return;
      }
      if (req.method === 'GET' && u.pathname.startsWith('/webhooks/whatsapp/')) {
        // whatsapp_controller.rb:19-23 + meta_token_verify_concern.rb:9-17
        const ok = u.searchParams.get('hub.verify_token') === VERIFY;
        res.writeHead(ok ? 200 : 401, { 'Content-Type': 'application/json' }).end(ok ? u.searchParams.get('hub.challenge') : '{"error":"wrong verify token"}');
        return;
      }
      let json: unknown = null;
      try {
        json = JSON.parse(cuerpo);
      } catch {
        json = null;
      }
      const firma = req.headers['x-hub-signature-256'] as string | undefined;
      const r: Recibido = {
        ruta: decodeURIComponent(u.pathname),
        metodo: req.method ?? '',
        cuerpo,
        firma,
        firmaValida: chatwootAceptaFirma([SECRETO], cuerpo, firma),
        canalEncontrado: !!json && chatwootEncuentraCanal(json as Record<string, unknown>, { numero: NUMERO, phoneNumberId: PNID }),
        json,
      };
      this.recibidos.push(r);
      const codigo = this.responder(r);
      res.writeHead(codigo, { 'Content-Type': 'application/json' }).end(codigo === 200 ? '' : '{"error":"x"}');
    });
    await new Promise<void>((ok) => this.servidor!.listen(0, '127.0.0.1', ok));
    this.url = `http://127.0.0.1:${(this.servidor.address() as AddressInfo).port}`;
    return this;
  }

  /** Estados recibidos para un wamid, en orden de llegada. */
  estados(wamid: string): string[] {
    return this.recibidos
      .map((r) => r.json?.entry?.[0]?.changes?.[0]?.value?.statuses?.[0])
      .filter((s) => s?.id === wamid)
      .map((s) => s.status as string);
  }

  async cerrar(): Promise<void> {
    if (!this.servidor) return;
    this.servidor.closeAllConnections();
    await new Promise<void>((ok) => this.servidor!.close(() => ok()));
  }
}

function leer(req: IncomingMessage): Promise<string> {
  return new Promise((ok) => {
    const partes: Buffer[] = [];
    req.on('data', (p: Buffer) => partes.push(p));
    req.on('end', () => ok(Buffer.concat(partes).toString('utf8')));
  });
}

/** Espera a que se cumpla una condición (sondeo corto); falla con el mensaje si no. */
export async function esperar(condicion: () => boolean, mensaje: string, ms = 3000): Promise<void> {
  const fin = Date.now() + ms;
  while (Date.now() < fin) {
    if (condicion()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`Tiempo agotado: ${mensaje}`);
}

export const basic = (clave = CLAVE) => `Basic ${Buffer.from(`simulador:${clave}`).toString('base64')}`;
export const sinRegistro = () => undefined;
