/**
 * Saldo y consumo de los proveedores de pago (modelos de IA y voz) y el umbral «Avisarme cuando baje de X».
 *
 * Dónde se ven (un solo lugar cada uno):
 *  - los modelos de IA (DeepSeek, Anthropic, OpenAI, Gemini): «Inteligencia artificial › Modelo y claves», en
 *    `GET /api/claves-api` → `proveedores[i].saldo | umbralAviso | bajoUmbral`; el umbral se guarda con
 *    `PUT /api/claves-api/proveedores/:proveedor/umbral` (permiso `ia:gestionar`, segundo factor activo);
 *  - la voz de las notas (ElevenLabs): «Conexiones › Voz», en `GET /api/conectores/elevenlabs`
 *    (`VistaVozElevenlabs`); el umbral con `PUT /api/conectores/elevenlabs/umbral` (permiso `conexiones:administrar`).
 *
 * Cuerpo del PUT: `{ valor: number | null }` (null quita el aviso). Responde la vista del proveedor ya guardada.
 *
 * La clave del proveedor nunca llega al navegador ni al CRM para leer el saldo de los modelos y de la voz: lo lee el
 * servidor cada 5 minutos y lo deja en la base. El aviso por correo sale por «Avisos de la plataforma»: una vez al cruzar el umbral
 * y otra, «Se recuperó», cuando vuelve a estar por encima.
 */

/** Cuántos minutos vale una lectura del saldo antes de volver a pedirlo (el servidor lo lee cada 5). */
export const MINUTOS_CACHE_SALDO = 5;

/** El tope del umbral: un número razonable, no un error de dedo. */
export const UMBRAL_MAXIMO = 100_000_000;

export interface ConsumoPlanVista {
  /** Lo usado en el periodo del plan. */
  usado: number;
  /** El límite del plan en el periodo. */
  limite: number;
  /** En qué se mide («créditos»). */
  unidad: string;
  /** Cuándo se renueva el periodo (ISO), si el proveedor lo dice. */
  renuevaEn: string | null;
}

export interface SaldoProveedorVista {
  /**
   * El saldo se ve aquí. `false`: el proveedor no lo publica por API, o el servidor no puede leerlo con la clave
   * puesta; la pantalla dice que se revisa en la página del proveedor y enlaza a `paginaFacturacion`.
   */
  disponible: boolean;
  /** Lo que queda: dinero (DeepSeek), o créditos que quedan del plan (ElevenLabs = límite − usado). */
  valor: number | null;
  /** La moneda o la unidad de `valor` («USD», «CNY», «créditos»). */
  moneda: string | null;
  /** Cuándo se leyó por última vez (ISO), o null si nunca. */
  leidoEn: string | null;
  /** Por qué no hay valor aunque el proveedor lo publique (texto corto para el negocio), o null. */
  motivo: string | null;
  /** El consumo del plan (ElevenLabs), o null si el proveedor no lo da así. */
  consumo: ConsumoPlanVista | null;
  /** La página del proveedor donde se ve la facturación o se recarga. */
  paginaFacturacion: string | null;
}

export interface UmbralAvisoVista {
  /** «Avisarme cuando baje de X»; null = sin aviso. */
  valor: number | null;
  /**
   * La misma moneda o unidad del saldo; antes de la primera lectura, la de siempre del proveedor (los créditos de la
   * voz). null si el proveedor la da con la lectura (la moneda de la cuenta de un modelo de IA).
   */
  moneda: string | null;
  actualizadoEn: string | null;
  actualizadoPor: string | null;
  /**
   * Cuántos correos tiene la lista de «Avisos de la plataforma», que es la que recibe este aviso. 0: nadie lo recibirá,
   * y la pantalla lo dice. null si no se pudo saber.
   */
  destinatarios: number | null;
}

/** Lo que llevan las vistas de un proveedor con saldo (sumado a la vista de cada pantalla). */
export interface SaldoYUmbralVista {
  saldo: SaldoProveedorVista;
  umbralAviso: UmbralAvisoVista;
  /** El saldo leído está por debajo del umbral. */
  bajoUmbral: boolean;
}

/** Cuerpo de `PUT …/umbral`. */
export interface CambioUmbralAviso {
  valor: number | null;
}

/** Valida el cuerpo del PUT. Devuelve el valor (null quita el aviso) o un texto de error para el negocio. Pura. */
export function leerUmbralAviso(cuerpo: unknown): { ok: true; valor: number | null } | { ok: false; error: string } {
  const origen = cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : null;
  if (!origen || !('valor' in origen)) return { ok: false, error: 'Escribe un número o deja el campo vacío para quitar el aviso.' };
  const v = origen['valor'];
  if (v === null || v === '') return { ok: true, valor: null };
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(',', '.')) : Number.NaN;
  if (!Number.isFinite(n) || n < 0 || n > UMBRAL_MAXIMO) {
    return { ok: false, error: 'Escribe un número de 0 en adelante, o deja el campo vacío para quitar el aviso.' };
  }
  return { ok: true, valor: Math.round(n * 100) / 100 };
}

/** ¿El saldo leído está por debajo del umbral? Sin saldo o sin umbral, no. Pura. */
export function estaBajoUmbral(valor: number | null, umbral: number | null): boolean {
  return valor !== null && umbral !== null && Number.isFinite(valor) && valor < umbral;
}

/** La fila «ElevenLabs» de Conexiones › Voz (`GET /api/conectores/elevenlabs`). La clave se cambia en «Modelo y claves». */
export interface VistaVozElevenlabs extends SaldoYUmbralVista {
  /** `conectado` (hay clave), `sin_credito` (se acabaron los créditos del plan), `falta_clave`, `sin_revisar` o `no_autorizado`. */
  estado: 'conectado' | 'sin_credito' | 'falta_clave' | 'sin_revisar' | 'no_autorizado';
  /** Una línea para la fila cerrada. */
  resumen: string;
  /** Los 4 últimos caracteres de la clave puesta, o null. */
  huellaClave: string | null;
  /** La ruta del panel donde se cambia la clave. */
  rutaClave: string;
}
