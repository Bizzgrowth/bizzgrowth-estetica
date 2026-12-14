/**
 * Avisos de la plataforma (migración 162): los correos que reciben los avisos del monitoreo del servidor
 * cuando algo falla (el respaldo, el espacio en disco, el CRM o el asistente sin responder). Antes era un archivo en el
 * servidor; ahora se edita en «Conexiones» › «Avisos de la plataforma».
 *
 * Lo comparten la API (`backend/src/modulos/conectores-servicios/avisos-plataforma.ts`), que valida y guarda, y el panel
 * (`frontend-crm/src/app/paginas/panel/conexiones/avisos-plataforma/`), que valida lo mismo antes de enviar.
 * El script del servidor la lee por `GET /api/interno/respaldo/avisos-destinatarios` (`AvisosParaServidor`).
 */

/**
 * Los dos grupos de correos, con la misma forma y las mismas reglas: `plataforma` (162, los avisos del monitoreo) y
 * `marketing` (168, el aviso cuando alguien apaga el envío a Meta, con el motivo).
 */
export type GrupoAvisos = 'plataforma' | 'marketing';

/** Como mucho tantos correos (la CHECK de la 162 y de la 168). */
export const MAX_DESTINATARIOS_AVISOS = 10;

/**
 * La forma que se acepta, ya en minúsculas: parte local de letras, números y `._%+-` (sin punto al inicio, al final ni
 * dos seguidos), arroba y un dominio con al menos un punto y terminación de letras. Más estricta que la del correo
 * corriente a propósito: el script del servidor pasa estos correos al programa de envío.
 */
const PATRON_CORREO_AVISO = /^(?!\.)(?!.*\.\.)[a-z0-9._%+-]{1,64}(?<!\.)@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/u;

/** El correo limpio (sin espacios a los lados y en minúsculas), o null si no tiene forma de correo. */
export function correoAvisoDesde(texto: string | null | undefined): string | null {
  const valor = (texto ?? '').trim().toLowerCase();
  if (valor.length > 254) return null;
  return PATRON_CORREO_AVISO.test(valor) ? valor : null;
}

export type LecturaDestinatarios = { ok: true; destinatarios: string[] } | { ok: false; motivo: string };

/**
 * Valida la lista completa: cada correo con forma válida (se pasa a minúsculas), sin repetidos y como mucho
 * `MAX_DESTINATARIOS_AVISOS`. La lista vacía vale: entonces no le llega ningún aviso a nadie. El motivo es para personas.
 */
export function leerDestinatariosAvisos(valor: unknown): LecturaDestinatarios {
  if (!Array.isArray(valor)) return { ok: false, motivo: 'Falta la lista de correos.' };
  if (valor.length > MAX_DESTINATARIOS_AVISOS) {
    return { ok: false, motivo: `Caben como mucho ${MAX_DESTINATARIOS_AVISOS} correos. Quita alguno antes de guardar.` };
  }
  const destinatarios: string[] = [];
  for (const crudo of valor) {
    const correo = typeof crudo === 'string' ? correoAvisoDesde(crudo) : null;
    if (!correo) {
      const visto = typeof crudo === 'string' && crudo.trim() ? `«${crudo.trim().slice(0, 60)}»` : 'Uno de los correos';
      return { ok: false, motivo: `${visto} no parece un correo. Revísalo: debe verse como nombre@dominio.com.` };
    }
    if (destinatarios.includes(correo)) return { ok: false, motivo: `«${correo}» está repetido.` };
    destinatarios.push(correo);
  }
  return { ok: true, destinatarios };
}

/** Lo que ve el panel. `actualizadoEn`/`actualizadoPor` null: nadie la ha guardado desde el CRM. */
export interface VistaAvisosPlataforma {
  destinatarios: string[];
  actualizadoEn: string | null;
  /** El nombre de quien la cambió por última vez (null si nadie, o si esa persona ya no existe). */
  actualizadoPor: string | null;
  maximo: number;
}

/** Lo que se manda al guardar: la lista completa (reemplaza la anterior). */
export interface CambioAvisosPlataforma {
  destinatarios: string[];
}

/**
 * Lo que lee el script del monitoreo del servidor (contrato fijo). `actualizadoEn` null: nunca se configuró desde el
 * CRM (la lista viene vacía y el script decide qué hacer).
 */
export interface AvisosParaServidor {
  destinatarios: string[];
  actualizadoEn: string | null;
}

/**
 * 168: un correo a marketing en cola (`GET /api/interno/respaldo/avisos-marketing`). El texto lo arma el CRM; el
 * monitoreo del servidor solo lo envía con el servidor de correo de la plataforma y devuelve el resultado
 * (`POST /api/interno/respaldo/avisos-marketing/:id`, `ResultadoAvisoMarketing`).
 */
export interface AvisoMarketingParaServidor {
  id: string;
  asunto: string;
  titulo: string;
  /** Pares «etiqueta, texto» en el orden en que se leen. */
  filas: Array<[string, string]>;
  nota: string;
  destinatarios: string[];
  /**
   * 182: solo en los reportes («Agendadas hoy» por correo): `reporte` (el monitoreo lo pinta como reporte, no como «Envío
   * a Meta apagado») y el pie con quién lo envía y dónde se cambia. Sin ellos, el aviso de marketing de siempre.
   */
  tipo?: 'reporte';
  pie?: string;
}

/** Lo que devuelve el monitoreo tras intentar el envío. `error`: solo el tipo de error, sin datos. */
export interface ResultadoAvisoMarketing {
  enviado: boolean;
  error?: string | null;
}
