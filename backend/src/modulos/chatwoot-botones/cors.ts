import type { CorsOptions, CorsOptionsDelegate } from '@nestjs/common/interfaces/external/cors-options.interface';

/**
 * CORS de las rutas que llama el script de Chatwoot (`/api/chatwoot-botones/*`).
 *
 * El script corre en el origen de Chatwoot (chat.<dominio>) y llama al CRM (crm.<dominio>) con la
 * sesión de Chatwoot en `X-Cw-*`. Solo para esas rutas se acepta el origen de Chatwoot
 * (`CRM_CHATWOOT_ORIGEN`), sin cookies; el resto del CRM conserva exactamente su CORS de siempre
 * (`CORS_ORIGEN`, en `main.ts`). Sin `CRM_CHATWOOT_ORIGEN`, esas rutas no dan CORS a nadie: el
 * navegador no las puede llamar desde Chatwoot (apagado).
 */
export const PREFIJO_BOTONES_IA = '/api/chatwoot-botones/';

// `X-Dispositivo`, la marca aleatoria del navegador (la guarda el script en el localStorage de Chatwoot; no es secreta).
const CABECERAS = ['Content-Type', 'X-Cw-Access-Token', 'X-Cw-Client', 'X-Cw-Uid', 'X-Dispositivo'];

/** `https://chat.<dominio>` (origen exacto, sin ruta ni barra final) o `null` si falta o está mal. */
export function origenChatwootDe(entorno: NodeJS.ProcessEnv = process.env): string | null {
  const crudo = (entorno.CRM_CHATWOOT_ORIGEN ?? '').trim();
  if (!crudo) return null;
  if (!/^https?:\/\/[^/\s]+$/.test(crudo)) return null;
  try {
    const u = new URL(crudo);
    return u.origin === crudo ? crudo : null;
  } catch {
    return null;
  }
}

interface PeticionCors {
  url?: string;
  originalUrl?: string;
}

/** Las opciones de `enableCors`: las de siempre, salvo en `/api/chatwoot-botones/*`. */
export function corsConBotonesIa(general: CorsOptions, origenChatwoot: string | null): CorsOptionsDelegate<PeticionCors> {
  const botones: CorsOptions = {
    origin: origenChatwoot ? [origenChatwoot] : false,
    // PATCH: la ficha del panel «Contacto» guarda los datos que faltan (`PATCH /api/chatwoot-botones/ficha/datos`).
    methods: ['GET', 'POST', 'PATCH'],
    allowedHeaders: CABECERAS,
    credentials: false,
    maxAge: 600,
  };
  return (peticion, listo) => {
    const ruta = peticion.originalUrl ?? peticion.url ?? '';
    listo(null, ruta.startsWith(PREFIJO_BOTONES_IA) ? botones : general);
  };
}
