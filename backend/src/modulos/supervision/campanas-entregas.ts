/**
 * Si el mensaje de campaña le llegó a la persona.
 *
 * El CRM guarda `enviado` cuando Chatwoot acepta el mensaje. Chatwoot lo manda a
 * Meta después, en un trabajo aparte, y Meta le avisa a Chatwoot si lo entregó,
 * si la persona lo leyó o si no lo entregó (y por qué). Aquí vive lo que no toca
 * la base ni la red: cómo se lee un mensaje de Chatwoot, qué estado de entrega
 * es, el motivo en español de cada código de Meta y el resumen por campaña. El
 * trabajo que pregunta está en `trabajo-entregas-campanas.ts`.
 *
 * **Chatwoot v4.17.1** (descargado de github.com/chatwoot/chatwoot, etiqueta
 * v4.17.1):
 * - `app/models/message.rb:104`: `enum status: { sent: 0, delivered: 1, read: 2, failed: 3 }`.
 * - `app/views/api/v1/models/_message.json.jbuilder:8-9`: `GET …/messages`
 *   devuelve `status` con su NOMBRE («sent», «failed»…) y `content_attributes`,
 *   donde va `external_error` (`message.rb:112-113`, `store :content_attributes`).
 * - `app/services/messages/status_update_service.rb:34-48`: el error solo queda
 *   con `failed`, y un leído nunca vuelve a entregado.
 * - `app/finders/message_finder.rb:89-91`: `?after=X` da hasta 100 mensajes con
 *   id mayor que X, por orden de creación.
 * - `Message#webhook_data` (`message.rb:181-197`, lo que manda el webhook
 *   `message_updated`) **no trae `status`**: por el webhook solo se sabría que
 *   falló (por `external_error`), nunca si llegó o si lo leyeron. Por eso el CRM
 * pregunta.
 *
 * **Códigos de Meta**: los de la documentación de códigos de error de la API de
 * WhatsApp de Meta; 131049, además, el de sus límites por usuario. Chatwoot guarda el error como
 * «código: título» (el del webhook de estado) o «(#código) título» (el de la
 * respuesta de la API): se aceptan los dos.
 *
 * **«No se cobra».** Meta cobra «per message we deliver»
 * (documentación de precios de Meta): un mensaje
 * que no entregó no se cobra. Por eso las métricas no cuentan los no entregados
 * en el costo.
 */

/** Estados de entrega en el CRM (columna `envios_campana.entrega_estado`, 113). `null`: aún no se preguntó. */
export type EstadoEntrega = 'enviado' | 'entregado' | 'leido' | 'no_entregado';

export const ESTADOS_ENTREGA: readonly EstadoEntrega[] = ['enviado', 'entregado', 'leido', 'no_entregado'];

/** Leído y no entregado ya no cambian: el trabajo deja de preguntar por ellos. */
export function entregaDefinitiva(estado: EstadoEntrega | null | undefined): boolean {
  return estado === 'leido' || estado === 'no_entregado';
}

/** `Message.statuses` de v4.17.1, por nombre y por número. */
const DE_CHATWOOT: Readonly<Record<string, EstadoEntrega>> = {
  sent: 'enviado',
  delivered: 'entregado',
  read: 'leido',
  failed: 'no_entregado',
  '0': 'enviado',
  '1': 'entregado',
  '2': 'leido',
  '3': 'no_entregado',
};

/** Lo que el CRM saca de un mensaje de Chatwoot: su id, su estado y, si no se entregó, el código y el texto de Meta. */
export interface EntregaLeida {
  id: number;
  estado: EstadoEntrega;
  codigo: string | null;
  error: string | null;
}

/** `content_attributes` llega como objeto o como texto JSON (así está en la base de Chatwoot). */
function atributos(valor: unknown): Record<string, unknown> {
  if (typeof valor === 'string') {
    try {
      const leido: unknown = JSON.parse(valor);
      return leido && typeof leido === 'object' && !Array.isArray(leido) ? (leido as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return valor && typeof valor === 'object' && !Array.isArray(valor) ? (valor as Record<string, unknown>) : {};
}

/**
 * El texto de Meta, guardable: recortado a 300 y con las cifras largas (8 o más,
 * como un teléfono) cambiadas por «[número]». Los títulos de Meta no llevan
 * datos de la persona; esto es por si algún día llega uno que sí.
 */
export function errorGuardable(texto: string | null | undefined): string | null {
  const limpio = (texto ?? '').replace(/\s+/g, ' ').trim();
  if (!limpio) return null;
  return limpio.replace(/\+?\d[\d\s-]{6,}\d/g, m => (m.replace(/\D/g, '').length >= 8 ? '[número]' : m)).slice(0, 300);
}

/** El código de Meta al principio del error: «131049: …», «(#131026) …» o «131047». */
export function codigoDeError(texto: string | null | undefined): string | null {
  const m = /^\s*\(?#?(\d{3,7})\)?(?:\s*[:\s]|$)/.exec(texto ?? '');
  return m ? m[1]! : null;
}

/**
 * Lee un mensaje de `GET …/messages` (`_message.json.jbuilder`). `null` si no
 * se entiende (sin id o con un estado que v4.17.1 no tiene): mejor no anotar
 * nada que anotar algo inventado.
 */
export function entregaDeMensaje(mensaje: unknown): EntregaLeida | null {
  if (!mensaje || typeof mensaje !== 'object') return null;
  const m = mensaje as Record<string, unknown>;
  const id = Number(m['id']);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const estado = DE_CHATWOOT[String(m['status'] ?? '').trim().toLowerCase()];
  if (!estado) return null;
  if (estado !== 'no_entregado') return { id, estado, codigo: null, error: null };
  const crudo = atributos(m['content_attributes'])['external_error'];
  const error = errorGuardable(typeof crudo === 'string' ? crudo : crudo === undefined || crudo === null ? null : JSON.stringify(crudo));
  return { id, estado, codigo: codigoDeError(error), error };
}

//*************************************************//
//****  Motivos en español (los ve el negocio) ****//
//*************************************************//

/**
 * Por qué Meta no entregó, en palabras del negocio. Cada línea, con la de
 *  de la que sale. Lo que no está aquí dice el texto genérico
 * con el código ({@link motivoNoEntregado}).
 */
export const MOTIVOS_META: Readonly<Record<string, string>> = {
  // l.174 y : tope de marketing por persona («healthy ecosystem engagement»). Texto del equipo.
  '131049': 'Meta no lo entregó para no saturar a la persona con mensajes de marketing',
  // l.169: no es un número de WhatsApp, no aceptó las condiciones nuevas o tiene una versión vieja.
  '131026': 'el número no tiene WhatsApp o no pudo recibirlo',
  // l.173: pasaron más de 24 horas desde que la persona escribió por última vez (solo sale una plantilla aprobada).
  '131047': 'pasaron más de 24 horas desde el último mensaje de la persona y, en ese caso, WhatsApp solo deja escribirle con una plantilla aprobada',
  // l.175: la persona dejó de recibir mensajes de marketing del negocio en WhatsApp.
  '131050': 'la persona pidió en WhatsApp no recibir mensajes de marketing del negocio',
  // l.162: el mensaje no salió porque la persona está en un experimento de Meta con los mensajes de marketing.
  '130472': 'Meta no lo entregó porque la persona está en un grupo de prueba de Meta que no recibe algunos mensajes de marketing',
  // l.161: el negocio bloqueó a esa persona en WhatsApp.
  '130403': 'el negocio tiene bloqueado ese número en WhatsApp',
  // l.163: error desconocido de Meta.
  '131000': 'Meta tuvo un error al enviarlo y no dijo cuál',
  // l.167: un servicio de Meta no estaba disponible en ese momento.
  '131016': 'WhatsApp no estaba disponible en ese momento',
  // l.168: el número del negocio y el de la persona son el mismo.
  '131021': 'el número de la persona es el mismo del negocio',
  // l.171: problema con el método de pago de la cuenta de WhatsApp.
  '131042': 'hay un problema con el método de pago de la cuenta de WhatsApp del negocio',
  // l.148: restricción del número por mensajes bloqueados o reportados antes.
  '131048': 'Meta está limitando los envíos de la línea porque antes muchas personas bloquearon o reportaron sus mensajes',
  // l.149: demasiados mensajes a la misma persona en poco tiempo.
  '131056': 'se le mandaron demasiados mensajes a la misma persona en poco tiempo',
  // l.147: se pasó el ritmo máximo de la API de WhatsApp.
  '130429': 'se pasó el ritmo máximo de envío de WhatsApp',
  // l.181: la cantidad de variables no coincide con la plantilla.
  '132000': 'la plantilla y los datos que se rellenaron no coinciden',
  // l.182: la plantilla no existe en ese idioma o no está aprobada.
  '132001': 'la plantilla no existe en ese idioma o no está aprobada en Meta',
  // l.186: plantilla pausada por baja calidad.
  '132015': 'Meta pausó la plantilla por baja calidad',
  // l.187: plantilla desactivada de forma permanente por baja calidad.
  '132016': 'Meta desactivó la plantilla por baja calidad',
  // l.180: las plantillas de marketing están desactivadas en la configuración de la cuenta.
  '131063': 'la cuenta de WhatsApp del negocio tiene desactivadas las plantillas de marketing',
};

/** Sin código (Chatwoot lo marcó fallido sin decir por qué). */
export const NO_ENTREGADO_SIN_CODIGO = 'Meta no lo entregó y no dijo por qué';

/** El motivo en español de un no entregado; un código que no está en la lista, con su número. */
export function motivoNoEntregado(codigo: string | null | undefined): string {
  if (!codigo) return NO_ENTREGADO_SIN_CODIGO;
  return MOTIVOS_META[codigo] ?? `Meta no lo entregó (código de Meta ${codigo}, sin explicación en el CRM todavía)`;
}

/** La palabra para el negocio: «entregado», «leído», «no entregado» o «sin confirmar» (aún sin respuesta de Meta). */
export function textoEntrega(estado: EstadoEntrega | null | undefined): string {
  if (estado === 'entregado') return 'entregado';
  if (estado === 'leido') return 'leído';
  if (estado === 'no_entregado') return 'no entregado';
  return 'sin confirmar';
}

//*************************************************//
//****  Resumen por campaña                    ****//
//*************************************************//

/** Lo que se sabe de la entrega de los mensajes que salieron de una campaña. */
export interface ResumenEntrega {
  /** Le llegaron: entregados y leídos. */
  entregados: number;
  /** De los que le llegaron, los que la persona abrió. */
  leidos: number;
  noEntregados: number;
  /** Meta aún no ha dicho (o el CRM no ha preguntado). */
  sinConfirmar: number;
  /** Los no entregados por motivo, del más frecuente al menos. `codigo` `null`: sin código. */
  porMotivo: { codigo: string | null; motivo: string; total: number }[];
}

export function resumirEntregas(envios: readonly { entrega?: EstadoEntrega | null; codigo?: string | null }[]): ResumenEntrega {
  let entregados = 0;
  let leidos = 0;
  let noEntregados = 0;
  let sinConfirmar = 0;
  const motivos = new Map<string, number>();
  for (const envio of envios) {
    if (envio.entrega === 'leido') {
      entregados += 1;
      leidos += 1;
    } else if (envio.entrega === 'entregado') {
      entregados += 1;
    } else if (envio.entrega === 'no_entregado') {
      noEntregados += 1;
      const llave = envio.codigo ?? '';
      motivos.set(llave, (motivos.get(llave) ?? 0) + 1);
    } else {
      sinConfirmar += 1;
    }
  }
  const porMotivo = [...motivos.entries()]
    .map(([llave, total]) => ({ codigo: llave || null, motivo: motivoNoEntregado(llave || null), total }))
    .sort((a, b) => b.total - a.total || (a.codigo ?? '').localeCompare(b.codigo ?? ''));
  return { entregados, leidos, noEntregados, sinConfirmar, porMotivo };
}

//*************************************************//
//****  Configuración (entorno)                ****//
//*************************************************//

/** Solo `apagado` lo apaga: preguntar a Chatwoot solo lee y no le escribe a nadie. */
export const VARIABLE_ENTREGAS = 'CRM_ENTREGAS_CAMPANAS';
/** Consultas a Chatwoot por minuto, como mucho. */
export const VARIABLE_ENTREGAS_POR_MINUTO = 'CRM_ENTREGAS_CAMPANAS_POR_MINUTO';
/**
 * 120 por minuto (2 por segundo, una detrás de otra): 1.000 mensajes recién
 * enviados quedan revisados en ~8 min y 10.000 en ~1,5 h. Cada consulta es un
 * `GET …/messages?after=` de una conversación, de las más baratas de Chatwoot.
 */
export const ENTREGAS_POR_MINUTO_POR_DEFECTO = 120;
const ENTREGAS_POR_MINUTO_MAXIMO = 600;

export interface OpcionesEntregas {
  activo: boolean;
  porMinuto: number;
  avisos: string[];
}

export function opcionesEntregasDesdeEntorno(entorno: NodeJS.ProcessEnv = process.env): OpcionesEntregas {
  const avisos: string[] = [];
  const valor = (entorno[VARIABLE_ENTREGAS] ?? '').trim().toLowerCase();
  if (valor !== '' && valor !== 'encendido' && valor !== 'apagado') {
    avisos.push('El interruptor de las entregas de campañas tiene un valor que no entendemos: sigue encendido.');
  }
  // Sin leer Chatwoot no se lee nada de Chatwoot (mismo interruptor que el sincronizador).
  const sinLectura = (entorno.CRM_LEER_CHATWOOT ?? '').trim().toLowerCase() === 'apagado';
  const crudo = (entorno[VARIABLE_ENTREGAS_POR_MINUTO] ?? '').trim();
  let porMinuto = ENTREGAS_POR_MINUTO_POR_DEFECTO;
  if (crudo !== '') {
    const n = /^\d{1,4}$/.test(crudo) ? Number(crudo) : NaN;
    if (n >= 1 && n <= ENTREGAS_POR_MINUTO_MAXIMO) porMinuto = n;
    else avisos.push(`Las entregas por minuto están mal configuradas (van de 1 a ${ENTREGAS_POR_MINUTO_MAXIMO}): se usan ${ENTREGAS_POR_MINUTO_POR_DEFECTO}.`);
  }
  return { activo: valor !== 'apagado' && !sinLectura, porMinuto, avisos };
}

//*************************************************//
//****  Cuándo volver a preguntar              ****//
//*************************************************//

const MINUTO = 60_000;
const HORA = 60 * MINUTO;

/** Se sigue preguntando por un mensaje hasta 72 h después de enviarlo (lo normal: Meta responde en segundos o minutos). */
export const SEGUIMIENTO_MS = 72 * HORA;
/** Un mensaje por el que nunca se preguntó (enviado antes de la 113) se mira una vez si es de los últimos 30 días. */
export const PRIMERA_LECTURA_MS = 30 * 24 * HORA;
export const REVISION_MINIMA_MS = 5 * MINUTO;
export const REVISION_MAXIMA_MS = 6 * HORA;

/**
 * Cada cuánto se vuelve a preguntar por un mensaje sin entrega definitiva: un
 * cuarto de su edad, entre 5 min y 6 h (a la hora, cada 15 min; al día, cada
 * 6 h). Así un mensaje cuesta unas 20 consultas en 72 h, casi todas en la
 * primera hora, y lo que ya se leyó o no se entregó no cuesta ninguna más.
 */
export function esperaRevision(edadMs: number): number {
  return Math.min(REVISION_MAXIMA_MS, Math.max(REVISION_MINIMA_MS, Math.floor(edadMs / 4)));
}
