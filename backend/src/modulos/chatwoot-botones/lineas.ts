/**
 * Requerimiento 05 del negocio, «Líneas conectadas e IA por cuenta»: lo que el menú «IA de WhatsApp»
 * enseña de cada línea, además del interruptor que ya existía (`interruptores.ts`):
 *
 *  · identificación: el nombre de la bandeja en Chatwoot, el número y el canal (Cloud API, API…);
 *  · estado de conexión: «conectada», «revisar» o «sin-actividad», con la regla de `REGLA_ESTADO_CONEXION`;
 *  · agente de IA: el nombre del AgentBot conectado a la bandeja, o ninguno (la atienden las asesoras);
 *  · el interruptor: el de la línea en `CRM_INTERRUPTORES_IA` (el bot y el equipo que usa al apagar salen de ahí).
 *
 * (la IA solo en la línea con IA): se miden y enseñan SOLO las bandejas con
 * interruptor, que son las de IA (`bandejas-ia.ts`, `CRM_BANDEJAS_IA`). Hasta entonces salían todas las de la cuenta;
 * las demás, las de QR y las de pruebas ya no salen en el menú «IA de WhatsApp».
 *
 * Todo sale de Chatwoot con el token del CRM y SOLO con GET. No se llama a Meta: `GET /inboxes/:id/health` de Chatwoot
 * 4.17.1 consulta la Graph API en vivo con el token del negocio (`whatsapp_health_management.rb#health`), así que no se
 * usa. Al navegador solo salen datos de la línea: nunca `provider_config` (lleva la clave de Meta), ni contactos, ni
 * contenido de mensajes; de los mensajes solo se leen `message_type`, `status` y `created_at`.
 *
 * Lo que dice Chatwoot 4.17.1 de la conexión de un canal (leído en el código de producción):
 *  · `reauthorization_required` (`_inbox.json.jbuilder`): en WhatsApp solo vale si la línea se conectó por registro
 *    insertado de Meta (`provider_config.source == 'embedded_signup'`); con claves manuales, como las líneas oficiales,
 *    siempre es false. Se usa igual: si un día dice true, la línea pide reautorizar.
 *  · El estado de los envíos: un saliente que Meta rechaza queda `failed` (enum de `message.rb`).
 *  · La salud del número (`phone_number_health`) la guarda Chatwoot cada 6 h, pero la API solo la da con la llamada en
 *    vivo a Meta de arriba: no está a nuestro alcance sin llamar a Meta.
 */
import { api, type CuentaChatwoot, type InterruptorDeLinea } from './interruptores';

type Obj = Record<string, unknown>;
const o = (x: unknown): Obj => (x && typeof x === 'object' ? (x as Obj) : {});
const lista = (x: unknown): Obj[] => (Array.isArray(x) ? (x as unknown[]).map(o) : []);

/** Horas sin ningún mensaje entrante a partir de las cuales la línea sale «Sin actividad desde …». */
export const SIN_ACTIVIDAD_HORAS = 24;
/** Cuántos de los últimos envíos tienen que haber fallado seguidos para «Revisar conexión». */
export const SALIENTES_FALLIDOS_PARA_REVISAR = 2;
/** Tope de conversaciones cuyos mensajes se leen por línea (cada una es una llamada a Chatwoot). */
export const MAX_CONVERSACIONES_POR_LINEA = 8;
/** `MessageFinder#messages_latest` de 4.17.1: los 20 últimos mensajes de una conversación. */
const VENTANA_MENSAJES = 20;
/** `ConversationFinder`: 25 conversaciones por página. */
const POR_PAGINA = 25;

/**
 * La regla, tal cual se enseña en el `title` del estado. Si cambia una constante de arriba, cambia aquí sola.
 * Medido para elegirla: en los 10 días anteriores, el hueco más largo entre dos entrantes fue de 23,5 h en
 * unas horas; nunca hubo dos salientes fallidos seguidos en ninguna.
 */
export const REGLA_ESTADO_CONEXION =
  `Conectada: entró al menos un mensaje en las últimas ${SIN_ACTIVIDAD_HORAS} h, Chatwoot no pide reautorizar la línea ` +
  `y sus ${SALIENTES_FALLIDOS_PARA_REVISAR} últimos envíos no fallaron. ` +
  `Revisar conexión: Chatwoot pide reautorizar la línea (solo lo calcula en las conectadas por registro insertado de Meta) ` +
  `o los ${SALIENTES_FALLIDOS_PARA_REVISAR} últimos mensajes enviados quedaron «fallidos» (Meta los rechazó). ` +
  `Sin actividad desde …: ningún mensaje entrante en ${SIN_ACTIVIDAD_HORAS} h; no prueba una desconexión, puede ser una línea sin clientes. ` +
  `Se mide con lo que Chatwoot ya tiene, sin consultar a Meta.`;

export type EstadoConexion = 'conectada' | 'revisar' | 'sin-actividad' | 'sin-medida';

export interface Actividad {
  /** Hora (epoch s) del último mensaje entrante de la bandeja; null si no hay ninguno. */
  ultimoEntrante: number | null;
  /** Hora (epoch s) del último mensaje enviado (no notas privadas); null si no hay ninguno. */
  ultimoSaliente: number | null;
  /** Los últimos envíos, del más nuevo al más viejo (hasta SALIENTES_FALLIDOS_PARA_REVISAR): true = `failed`. */
  ultimosFallidos: boolean[];
  /** true si el entrante es seguro el último (ninguno sin leer puede ser más nuevo). */
  entranteExacto: boolean;
  /** true si los últimos envíos son seguro los últimos. */
  salientesExactos: boolean;
  /** Si no es exacto: ningún mensaje sin leer es posterior a esta hora (epoch s). */
  cota: number | null;
  conversacionesLeidas: number;
}

/**
 * El último entrante y los últimos envíos de una bandeja, leyendo lo mínimo. Se recorren sus conversaciones de la
 * actividad más reciente a la más vieja (`last_activity_at`, que Chatwoot pone en cada mensaje: `set_conversation_activity`
 * de `message.rb`) y de cada una los 20 últimos mensajes visibles (`filter_internal_messages`: sin notas ni actividad).
 * Se para en cuanto ningún mensaje sin leer puede ser más nuevo que lo encontrado: la siguiente conversación tuvo su
 * última actividad antes, y de una conversación con la ventana llena solo quedan sin leer mensajes más viejos que el más
 * viejo leído. Con tráfico normal basta una o dos conversaciones; el tope es MAX_CONVERSACIONES_POR_LINEA.
 */
export async function medirActividad(c: CuentaChatwoot, bandeja: string): Promise<Actividad> {
  const r = await api(c, `/conversations?inbox_id=${encodeURIComponent(bandeja)}&status=all&assignee_type=all&sort_by=last_activity_at_desc&page=1`);
  const convs = lista(o(r.data).payload);
  const actividad = (x: Obj) => Number(x.last_activity_at ?? x.timestamp ?? 0) || 0;
  // Después de la última de la página: si venía llena, puede haber más en la página 2, ninguna más nueva que la 25.ª.
  const cotaDe = (i: number) => (i < convs.length ? actividad(convs[i]!) : convs.length >= POR_PAGINA ? actividad(convs[convs.length - 1]!) : -Infinity);
  const entrantes: number[] = [];
  const salientes: { t: number; fallido: boolean }[] = [];
  let cotaVentanas = -Infinity;
  let leidas = 0;
  let i = 0;
  const K = SALIENTES_FALLIDOS_PARA_REVISAR;
  const resueltos = (cota: number) => {
    const ent = cota === -Infinity || (entrantes.length > 0 && Math.max(...entrantes) >= cota);
    const sal = cota === -Infinity || (salientes.length >= K && salientes[K - 1]!.t >= cota);
    return { ent, sal };
  };
  for (;;) {
    const cota = Math.max(cotaDe(i), cotaVentanas);
    const { ent, sal } = resueltos(cota);
    if ((ent && sal) || i >= convs.length || leidas >= MAX_CONVERSACIONES_POR_LINEA) {
      return {
        ultimoEntrante: entrantes.length ? Math.max(...entrantes) : null,
        ultimoSaliente: salientes.length ? salientes[0]!.t : null,
        ultimosFallidos: salientes.slice(0, K).map((s) => s.fallido),
        entranteExacto: ent,
        salientesExactos: sal,
        cota: ent && sal ? null : cota,
        conversacionesLeidas: leidas,
      };
    }
    const id = Number(convs[i]!.id);
    i += 1;
    if (!Number.isInteger(id) || id <= 0) continue;
    const m = await api(c, `/conversations/${id}/messages?filter_internal_messages=true`);
    leidas += 1;
    const mensajes = lista(m.payload);
    for (const x of mensajes) {
      if (x.private === true) continue;
      const t = Number(x.created_at);
      if (!Number.isFinite(t) || t <= 0) continue;
      if (Number(x.message_type) === 0) entrantes.push(t);
      else if (Number(x.message_type) === 1) salientes.push({ t, fallido: x.status === 'failed' });
    }
    salientes.sort((a, b) => b.t - a.t);
    if (mensajes.length >= VENTANA_MENSAJES) {
      const masViejo = Math.min(...mensajes.map((x) => Number(x.created_at)).filter((t) => Number.isFinite(t) && t > 0));
      if (Number.isFinite(masViejo)) cotaVentanas = Math.max(cotaVentanas, masViejo);
    }
  }
}

export interface Conexion {
  estado: EstadoConexion;
  /** Por qué, en palabras, con lo medido. */
  motivo: string;
  ultimoEntrante: number | null;
  ultimoSaliente: number | null;
  /** Solo en «sin-actividad» y si es exacto: la hora del último entrante («Sin actividad desde …»). */
  desde: number | null;
  reautorizar: boolean;
  /** false si lo medido no es el último seguro (tope de conversaciones): el motivo lo dice. */
  exacta: boolean;
}

/** La regla de REGLA_ESTADO_CONEXION, sobre lo medido. `ahora` en epoch s. */
export function estadoDeConexion(reautorizar: boolean, a: Actividad, ahora: number): Conexion {
  const base = { ultimoEntrante: a.ultimoEntrante, ultimoSaliente: a.ultimoSaliente, desde: null, reautorizar, exacta: a.entranteExacto && a.salientesExactos };
  if (reautorizar) return { ...base, estado: 'revisar', motivo: 'Chatwoot pide volver a autorizar la línea (reauthorization_required).' };
  const K = SALIENTES_FALLIDOS_PARA_REVISAR;
  if (a.salientesExactos && a.ultimosFallidos.length >= K && a.ultimosFallidos.every(Boolean)) {
    return { ...base, estado: 'revisar', motivo: `Los ${K} últimos mensajes enviados por la línea quedaron «fallidos» en Chatwoot.` };
  }
  const umbral = ahora - SIN_ACTIVIDAD_HORAS * 3600;
  if (a.ultimoEntrante !== null && a.ultimoEntrante >= umbral) {
    return { ...base, estado: 'conectada', motivo: `Entró un mensaje en las últimas ${SIN_ACTIVIDAD_HORAS} h.` };
  }
  if (a.entranteExacto || (a.cota !== null && a.cota < umbral)) {
    return {
      ...base,
      estado: 'sin-actividad',
      desde: a.entranteExacto ? a.ultimoEntrante : null,
      motivo:
        a.ultimoEntrante === null && a.entranteExacto
          ? 'Esta línea no tiene ningún mensaje entrante.'
          : `Ningún mensaje entrante en las últimas ${SIN_ACTIVIDAD_HORAS} h.`,
    };
  }
  return {
    ...base,
    estado: 'sin-medida',
    motivo: `No se pudo saber si entró algo en las últimas ${SIN_ACTIVIDAD_HORAS} h: las ${a.conversacionesLeidas} conversaciones más recientes no lo dicen.`,
  };
}

/** `+573001112222` → `+57 300 111 2222`; otro formato, tal cual. */
export function formatearNumero(crudo: unknown): string | null {
  const t = typeof crudo === 'string' ? crudo.trim() : '';
  if (!t) return null;
  const m = /^\+57(\d{3})(\d{3})(\d{4})$/.exec(t);
  return m ? `+57 ${m[1]} ${m[2]} ${m[3]}` : t;
}

/** El canal en palabras, con lo que dice Chatwoot de la bandeja (`channel_type`, `provider`, `medium`). */
export function canalDe(bandeja: Obj): string {
  const tipo = String(bandeja.channel_type ?? '');
  const proveedor = String(bandeja.provider ?? '');
  const origen = String(o(bandeja.provider_config).source ?? '');
  if (tipo === 'Channel::Whatsapp') {
    if (proveedor === 'whatsapp_cloud') return origen === 'embedded_signup' ? 'WhatsApp Cloud API (registro insertado de Meta)' : 'WhatsApp Cloud API (claves de Meta)';
    return 'WhatsApp por 360dialog';
  }
  if (tipo === 'Channel::TwilioSms') return String(bandeja.medium ?? '') === 'whatsapp' ? 'WhatsApp por Twilio' : 'SMS por Twilio';
  if (tipo === 'Channel::Api') return 'API (canal propio, sin Meta)';
  if (tipo === 'Channel::WebWidget') return 'Chat de la web';
  return tipo.replace(/^Channel::/, '') || 'desconocido';
}

export interface LineaDetallada {
  bandeja: string;
  /** El nombre del interruptor (CRM_INTERRUPTORES_IA) o, si no tiene, el de la bandeja. */
  nombre: string;
  /** El nombre de la bandeja en Chatwoot. */
  nombreBandeja: string;
  numero: string | null;
  canal: string;
  /** El AgentBot conectado a la bandeja; null = ninguno, la atienden las asesoras (o no se pudo leer: `agenteIaError`). */
  agenteIa: string | null;
  agenteIaError?: string;
  /** El interruptor de la IA (encendida = el bot del interruptor conectado); null = no se pudo leer el bot (`agenteIaError`). */
  interruptor: { encendido: boolean } | null;
  conexion: Conexion;
}

export interface Lineas {
  medidoEn: number;
  regla: string;
  lineas: LineaDetallada[];
}

/**
 * Las bandejas con interruptor (las de IA), con su identificación, conexión, agente de IA e interruptor. Una del
 * interruptor que Chatwoot no tiene no sale. Lanza si no se puede leer la lista de bandejas; si falla la medida de una
 * sola, esa sale «sin-medida» con el motivo.
 */
export async function medirLineas(c: CuentaChatwoot, interruptores: InterruptorDeLinea[], ahora = Math.floor(Date.now() / 1000)): Promise<Lineas> {
  const conInterruptor = new Set(interruptores.map((l) => l.bandeja));
  const bandejas = lista((await api(c, '/inboxes')).payload)
    .filter((b) => conInterruptor.has(String(Number(b.id))))
    .sort((a, b) => Number(a.id) - Number(b.id));
  const lineas = await Promise.all(
    bandejas.map(async (b): Promise<LineaDetallada> => {
      const id = String(Number(b.id));
      const interruptor = interruptores.find((l) => l.bandeja === id);
      const nombreBandeja = String(b.name ?? `Bandeja ${id}`);
      const reautorizar = b.reauthorization_required === true;
      let errorBot = '';
      const [bot, conexion] = await Promise.all([
        api(c, `/inboxes/${id}/agent_bot`).then(
          (r) => o(r.agent_bot),
          (e: Error) => {
            errorBot = e.message;
            return null;
          },
        ),
        medirActividad(c, id).then(
          (a) => estadoDeConexion(reautorizar, a, ahora),
          (e: Error): Conexion => ({
            estado: 'sin-medida',
            motivo: `No se pudo medir: ${e.message}`,
            ultimoEntrante: null,
            ultimoSaliente: null,
            desde: null,
            reautorizar,
            exacta: false,
          }),
        ),
      ]);
      // La misma regla que `estadoDeLinea` (interruptores.ts): encendida = el bot del interruptor conectado.
      const botId = bot ? Number(bot.id) : NaN;
      return {
        bandeja: id,
        nombre: interruptor?.nombre ?? nombreBandeja,
        nombreBandeja,
        numero: formatearNumero(b.phone_number),
        canal: canalDe(b),
        agenteIa: bot !== null && Number.isInteger(botId) && botId > 0 ? String(bot.name ?? `Bot ${botId}`) : null,
        ...(bot === null ? { agenteIaError: `No se pudo leer (${errorBot})` } : {}),
        // Sin leer el bot no se sabe si está encendida: sin interruptor hasta la próxima medida.
        interruptor: interruptor && bot !== null ? { encendido: botId === interruptor.botId } : null,
        conexion,
      };
    }),
  );
  return { medidoEn: ahora, regla: REGLA_ESTADO_CONEXION, lineas };
}
