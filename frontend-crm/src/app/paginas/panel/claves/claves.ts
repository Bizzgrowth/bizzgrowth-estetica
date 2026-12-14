/**
 * «Servicios y claves»: lo que devuelve `GET /api/claves-api`
 * (`backend/src/modulos/claves-api/casos-claves-api.ts`, `VistaClavesApi`).
 *
 * Ningún tipo de aquí lleva la clave ni su cifrado: el CRM no los devuelve
 * nunca. La clave solo existe en el formulario, el tiempo de enviarla.
 */

/**
 * Mismos proveedores que `PROVEEDORES_CLAVES` del backend. La lista que se
 * pinta llega de la API; este tipo solo sirve para que el compilador avise si
 * algo del panel nombra uno que no existe.
 */
export type ProveedorClave = 'deepseek' | 'elevenlabs' | 'anthropic' | 'openai' | 'gemini';

export type EstadoSolicitudClave =
  | 'pendiente'
  | 'aplicando'
  | 'aplicada'
  | 'rechazada'
  | 'fallida'
  | 'sustituida'
  | 'caducada';

export interface SolicitudClave {
  id: string;
  proveedor: ProveedorClave;
  estado: EstadoSolicitudClave;
  /** Los 4 últimos caracteres de la clave pedida. */
  huella: string;
  solicitadaPor: string | null;
  solicitadaEn: string;
  procesadaEn: string | null;
  motivo: string | null;
}

export interface ProveedorClaveVista {
  id: ProveedorClave;
  nombre: string;
  uso: string;
  servicio: string;
  clavePresente: boolean | null;
  huellaActual: string | null;
  /** Cómo está, para la insignia. Opcional: una API anterior no lo manda. */
  estado?: EstadoProveedorClave;
  /** Dónde se consigue la clave, en pasos cortos, y la página del proveedor donde se crea. */
  pasos?: string[];
  paginaClaves?: string | null;
  /** Es un servicio que escribe las respuestas: «Probar» lo hace responder de verdad. */
  esModelo?: boolean;
  /**
   * El saldo de la cuenta del proveedor, cuando el proveedor lo da por su API (hoy DeepSeek). Opcional: una API anterior
   * no lo manda. `disponible: false`: el proveedor no publica su saldo.
   */
  saldo?: SaldoProveedor | null;
  /** «Avisarme cuando baje de X». `null` o sin valor: sin aviso; la moneda es la del saldo. Opcional: una API anterior no lo manda. */
  umbralAviso?: { valor: number | null; moneda: string | null; actualizadoEn?: string | null; actualizadoPor?: string | null; destinatarios?: number | null } | null;
  /** El saldo ya está por debajo del aviso (si no viene, el panel lo calcula). */
  bajoUmbral?: boolean;
  enCurso: SolicitudClave | null;
  /** 2.15 /: está autorizado en la lista (lista del servidor). Opcional: una API anterior no lo manda. */
  permitidoPorLista?: boolean;
  /** Por qué no se puede cargar su clave, en palabras del negocio, o null. */
  avisoListaPermitida?: string | null;
}

/**
 * El saldo de un proveedor, con la forma de `SaldoProveedorVista` del backend (`contratos/src/saldos-proveedores.ts`).
 * Todo opcional aquí: una API anterior no lo manda.
 */
export interface SaldoProveedor {
  /** `false`: el proveedor no informa su saldo por API (se enlaza su página de facturación). */
  disponible: boolean;
  valor: number | null;
  /** La que da el proveedor (DeepSeek puede dar USD o CNY). */
  moneda: string | null;
  /** Cuándo se leyó (ISO). */
  leidoEn: string | null;
  /** Por qué no hay cifra aunque el proveedor la dé («Todavía no se ha leído», «Falta la clave»…). */
  motivo?: string | null;
  /** Dónde ver el saldo y recargar en la página del proveedor. */
  paginaFacturacion?: string | null;
}

export interface VistaClaves {
  llavePublica: { estado: 'sin_configurar' | 'invalida' | 'lista'; huella: string | null; aviso: string | null };
  aplicador: {
    instalado: boolean;
    ultimaCorrida: string | null;
    version: string | null;
    resultado: 'ok' | 'con_errores' | null;
    retrasado: boolean;
    llaveCoincide: boolean | null;
    aviso: string | null;
  };
  formulario: { habilitado: boolean; motivo: string | null };
  proveedores: ProveedorClaveVista[];
  historial: SolicitudClave[];
  fueraDeAlcance: string;
  /** Cuántos minutos tarda, como mucho, en aplicarse una clave nueva. Opcional: una API anterior no lo manda. */
  minutosAplicar?: number;
  /**
   * La persona tiene el código de seguridad activo. Sin él ve el estado, el saldo y guarda el aviso, pero no prueba ni
   * cambia claves: la pantalla lo explica y lleva a activarlo. Opcional: una API anterior no lo manda (y sin él no veía).
   */
  segundoFactorActivo?: boolean;
}

export type EstadoProveedorClave = 'conectado' | 'sin_credito' | 'falta_clave' | 'en_espera' | 'sin_revisar' | 'no_autorizado';

/** Lo que responde «Probar» (`POST /api/claves-api/probar`). Nunca lleva la clave ni cifras de la cuenta. */
export interface ResultadoProbar {
  proveedor: ProveedorClave;
  que: 'clave_nueva' | 'clave_puesta';
  resultado: 'sirve' | 'sin_credito' | 'rechazada' | 'sin_respuesta' | 'dudosa' | 'falla';
  mensaje: string;
}

/** La insignia de cada estado: palabra y color. */
export const INSIGNIA_ESTADO: Record<EstadoProveedorClave, { etiqueta: string; tono: 'exito' | 'aviso' | 'error' | 'neutro' }> = {
  conectado: { etiqueta: 'Conectado', tono: 'exito' },
  sin_credito: { etiqueta: 'Sin crédito', tono: 'error' },
  falta_clave: { etiqueta: 'Falta la clave', tono: 'aviso' },
  en_espera: { etiqueta: 'Clave nueva en camino', tono: 'aviso' },
  sin_revisar: { etiqueta: 'Sin revisar', tono: 'neutro' },
  no_autorizado: { etiqueta: 'No autorizado', tono: 'neutro' },
};

/** Qué hacer según el estado, en una frase (o null si no hay nada que hacer). */
export function queHacer(estado: EstadoProveedorClave, nombre: string, minutos: number): string | null {
  switch (estado) {
    case 'sin_credito':
      return `La cuenta de ${nombre} se quedó sin crédito. Recarga en su página; mientras tanto la IA sigue con el siguiente de la lista.`;
    case 'falta_clave':
      return `Pega la clave de ${nombre} con «Pegar clave»: queda puesta sola en unos ${minutos} minutos.`;
    case 'sin_revisar':
      return `Se revisa sola en unos ${minutos} minutos.`;
    default:
      return null;
  }
}

export interface SolicitarClaveEntrada {
  proveedor: ProveedorClave;
  clave: string;
  codigo: string;
}

export const NOMBRE_ESTADO_SOLICITUD: Record<EstadoSolicitudClave, string> = {
  pendiente: 'Pendiente',
  aplicando: 'Aplicándose',
  aplicada: 'Aplicada',
  rechazada: 'Rechazada',
  fallida: 'Fallida',
  sustituida: 'Sustituida',
  caducada: 'Caducada',
};

/** El mismo patrón que valida el servidor (`PATRON_CLAVE`); aquí solo para avisar antes de enviar. */
export const PATRON_CLAVE = /^[A-Za-z0-9._~:+/=-]{16,200}$/u;

/** Por qué no se puede enviar (o null si se puede). Nunca repite la clave. */
export function errorSolicitud(clave: string, codigo: string): string | null {
  if (!clave) return 'Escribe la clave nueva.';
  if (!PATRON_CLAVE.test(clave)) {
    return 'La clave debe tener entre 16 y 200 caracteres: letras, números y . _ ~ : + / = -, sin espacios ni comillas.';
  }
  if (!/^\d{6}$/u.test(codigo)) return 'Escribe los 6 dígitos del código de seguridad.';
  return null;
}

/** Qué pasa al guardar la clave (lo dice el formulario): cuándo queda puesta y qué nota el negocio. */
export function efectoAlAplicar(proveedor: ProveedorClave, minutos = 5): string {
  const cuando = `Queda puesta sola en unos ${minutos} minutos, sin que hagas nada más.`;
  if (proveedor === 'elevenlabs') return `${cuando} En ese momento la IA se reinicia y deja de responder unos segundos.`;
  const reinicio = `${cuando} En ese momento la IA se reconecta en unos segundos.`;
  // Anthropic, OpenAI y Gemini son alternativas: su clave no cambia nada
  // hasta que alguien los elige. Decirlo evita creer que cargarla ya los activa.
  return proveedor === 'deepseek'
    ? reinicio
    : `${reinicio} Tener la clave no cambia el servicio que usa la IA: se elige en «Modelo y protección».`;
}
