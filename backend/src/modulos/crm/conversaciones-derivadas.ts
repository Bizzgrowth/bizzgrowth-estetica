import { ZONA_HORARIA } from '../../nucleo/zona';
import { ETIQUETAS_AGENDA_IA, PASOS_AGENDA, type EtapaEmbudo, type PasoAgenda, type QuienResponde } from '../../comun/contratos';
import type { ConversacionChatwootLeida, MensajeChatwootLeido } from '../../integraciones/lector-chatwoot';
import { primerAnuncio, type AnuncioDerivado } from './anuncio-derivado';
import { esDmInstagram } from './bandejas-redes';
import { botonesEn, esIdServicio, INTENCION_DEL_BOTON, intencionesEn, tratamientosEn } from './clasificar';
import { identidadDeContacto } from './telefono-normalizado';

/**
 * Lo que el CRM deriva de una conversación de Chatwoot (frente A, demo del
 * ). Funciones puras: sin red, sin base, sin reloj.
 *
 * **Minimización.** De los mensajes del cliente solo quedan contadores, la
 * hora del primero, sus intenciones y los tratamientos que nombra (por el
 * clasificador del cerebro) y, si llegó por un anuncio de Meta, los datos de ese
 * anuncio (CRM-ANUNCIO; sin el `ctwa_clid`); el texto se descarta en cuanto se clasifica. Las
 * notas privadas sí se guardan (máx. {@link NOTAS_MAXIMAS}): las escribe el
 * equipo o el agente para el equipo, y son lo que la ficha tiene que enseñar.
 */

export const NOTAS_MAXIMAS = 10;
const LARGO_NOTA = 600;
/** Casos que se guardan por conversación (los más recientes).. */
export const CASOS_MAXIMOS = 20;
/** Intereses del atributo `interes` que se leen (el agente escribe como mucho 6: `MAX_INTERES` de `agente-ia`). */
const INTERESES_MAXIMOS = 6;

/**
 * Un caso de la conversación (-2026,
 * [ENT l.670–678]): un periodo **sin resolver**, desde que se abre hasta que
 * Chatwoot la marca resuelta. `resueltoEn: null` = sigue abierto. ms epoch.
 *
 * - El primero empieza al crearse la conversación (`creadaEn`): en la bandeja
 *   con el agente nace «pendiente» y en una sin agente nace «abierta»; las dos
 *   están sin resolver.
 * - Termina con la actividad de Chatwoot «resuelta».
 * - Empieza otro si, ya resuelta, Chatwoot la vuelve a abrir (actividad
 *   `open`, `pending` o `snoozed`) o el cliente vuelve a escribir: en una
 *   bandeja con agente Chatwoot la pasa a pendiente **sin** mensaje de
 *   actividad (`Message#reopen_resolved_conversation` y
 *   `ActivityMessageHandler#user_status_change_activity_content` de v4.17.1,
 * leídos), así que el mensaje entrante es la única marca.
 * - Pasar a la IA o ponerla en espera no corta el caso: sigue sin resolver.
 */
export interface CasoDerivado {
  abiertoEn: number;
  resueltoEn: number | null;
}

/** Cómo llegó a la ficha del CRM: el atributo `ficha_crm` que pone el agente. */
export interface FichaCrm {
  tipo: 'lead' | 'cliente';
  id: string;
}

export interface NotaDerivada {
  autor: string;
  tipo: 'agente' | 'asesora';
  texto: string;
  en: number;
}

/** Estado derivado de una conversación. Se actualiza mensaje a mensaje (idempotente por id). */
export interface ConversacionDerivada {
  id: number;
  bandejaId: number;
  estado: string;
  /** ms epoch. */
  creadaEn: number;
  ultimaActividad: number;
  /** `updated_at` de Chatwoot: si no cambia, no hay nada nuevo que leer. */
  marca: string;
  etiquetas: string[];
  contactoId: number | null;
  /** HMAC del teléfono (o de `chatwoot:<contacto>`), el mismo que usa el CRM para buscar personas. */
  identidadHash: string | null;
  ficha: FichaCrm | null;
  ultimoMensajeId: number;
  /** La lectura de mensajes llegó al final (si no, la siguiente pasada sigue). */
  mensajesCompletos: boolean;
  mensajesCliente: number;
  primerEntrante: number | null;
  primeraAgente: number | null;
  primeraAsesora: number | null;
  mensajesAgente: number;
  /**
   * Por nombre de Chatwoot: mensajes y el primero (ms epoch). `id`: el usuario de Chatwoot que escribió, para unirlo con
   * su usuario del CRM por el vínculo de «Asesoras en Chatwoot», no por el nombre.
   */
  asesoras: Record<string, { mensajes: number; primera: number | null; id?: number | null }>;
  intenciones: string[];
  tratamientos: Record<string, { veces: number; ultima: number }>;
  notas: NotaDerivada[];
  /** Casos de la conversación, del más antiguo al más reciente (máx. {@link CASOS_MAXIMOS}).. */
  casos: CasoDerivado[];
  /**
   * Los tratamientos de interés que el agente anota en la conversación
   * (atributo `interes` de Chatwoot, desde: V-08, B-6), como
   * identificadores del cerebro y en el orden en que el cliente los nombró.
   * Vacío si el agente no lo anotó..
   */
  interesAgente: string[];
  /** El primer tratamiento que nombró el cliente, según el clasificador del CRM (el mismo del agente).. */
  primerTratamiento: string | null;
  /**
   * PIPELINE-AUTO: la persona del equipo a la que está asignada
   * (id de usuario de Chatwoot), o `null` si no tiene o la tiene el bot.
   */
  asignadaA: number | null;
  /** PIPELINE-AUTO: el paso de la agenda que publica el agente (atributo `paso_agenda`), o `null`. */
  pasoAgenda: PasoAgenda | null;
  /** PIPELINE-AUTO: el último mensaje público del cliente (ms epoch), o `null` si no ha escrito. */
  ultimoEntrante: number | null;
  /** PIPELINE-AUTO: el último mensaje público del negocio (agente, asesora o envío del CRM; ms epoch), o `null`. */
  ultimoNegocio: number | null;
  /**
   * CRM-ANUNCIO: el anuncio de clic a WhatsApp del PRIMER mensaje del cliente que trae uno
   * (`anuncio-derivado.ts`): id, titular, enlace, medio y fecha; nunca el `ctwa_clid`. `null` si no llegó por
   * un anuncio. Opcional: una foto anterior a este campo se lee como `null`.
   */
  anuncio?: AnuncioDerivado | null;
  /**
   * un mensaje directo de Instagram que entró por la bandeja de una página de Facebook
   * (`additional_attributes.type = instagram_direct_message`, `crm/bandejas-redes.ts`). Solo aparece cuando es `true`:
   * una foto anterior, o cualquier otra conversación, no lo trae.
   */
  dmInstagram?: true;
}

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `…/panel/leads?ficha=<uuid>` o `…/panel/clientes?ficha=<uuid>` (`atributosConversacion` del agente). */
export function fichaDe(atributos: Record<string, unknown> | null | undefined): FichaCrm | null {
  const enlace = atributos?.['ficha_crm'];
  if (typeof enlace !== 'string') return null;
  const coincide = /\/panel\/(leads|clientes)\?ficha=([^&#\s]+)/.exec(enlace);
  if (!coincide) return null;
  const id = decodeURIComponent(coincide[2] ?? '');
  if (!ES_UUID.test(id)) return null;
  return { tipo: coincide[1] === 'clientes' ? 'cliente' : 'lead', id: id.toLowerCase() };
}

/**
 * Los tratamientos del atributo `interes` que escribe el agente
 * (`atributosConversacion` de `agente-ia/src/turnos/decidir.ts`): los ids del
 * cerebro con los guiones cambiados por espacios y separados por coma
 * («corte de cabello, barba»). Se devuelven como ids (`corte-de-cabello`),
 * en el mismo orden y sin repetir. Lo que no sea un id del clasificador se descarta.
 */
export function interesDe(atributos: Record<string, unknown> | null | undefined): string[] {
  const crudo = atributos?.['interes'];
  if (typeof crudo !== 'string') return [];
  const ids = crudo
    .split(',')
    .map(parte =>
      parte
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, '-'),
    )
    // Solo ids del clasificador: el equipo puede editar el atributo a mano en
    // Chatwoot, y una palabra suelta no es un servicio (A-KPI).
    .filter(id => esIdServicio(id));
  return [...new Set(ids)].slice(0, INTERESES_MAXIMOS);
}

/**
 * PIPELINE-AUTO: el paso de la
 * agenda que el agente escribe en el atributo `paso_agenda` (`PASOS_AGENDA`).
 * Un valor que no sea uno de esos (una asesora puede editarlo a mano) se ignora.
 */
export function pasoAgendaDe(atributos: Record<string, unknown> | null | undefined): PasoAgenda | null {
  const crudo = atributos?.['paso_agenda'];
  if (typeof crudo !== 'string') return null;
  const valor = crudo.trim().toLowerCase();
  return (PASOS_AGENDA as readonly string[]).includes(valor) ? (valor as PasoAgenda) : null;
}

/** PIPELINE-AUTO: la persona del equipo asignada (`meta.assignee` con `assignee_type` 'User'); el bot no cuenta. */
export function asignadaDe(c: ConversacionChatwootLeida): number | null {
  const id = c.meta?.assignee?.id;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return null;
  const tipo = c.meta?.assignee_type;
  return tipo === undefined || tipo === null || tipo === 'User' ? id : null;
}

/**
 * La identidad que usa el agente al pedir el contexto al CRM: el teléfono
 * normalizado, o `chatwoot:<id del contacto>` (v-07: la misma regla que el
 * alta del agente, `identidadDeContacto` en `telefono-normalizado.ts`).
 */
export function identidadDe(conversacion: ConversacionChatwootLeida): string | null {
  const contacto = conversacion.meta?.sender?.id;
  return identidadDeContacto(conversacion.meta?.sender?.phone_number ?? null, typeof contacto === 'number' ? contacto : null);
}

/** Una conversación nueva en el caché (sin mensajes leídos). */
export function conversacionNueva(c: ConversacionChatwootLeida, identidadHash: string | null): ConversacionDerivada {
  return {
    id: c.id,
    bandejaId: c.inbox_id,
    estado: c.status,
    creadaEn: c.created_at * 1000,
    ultimaActividad: (c.last_activity_at ?? c.created_at) * 1000,
    marca: '',
    etiquetas: [],
    contactoId: c.meta?.sender?.id ?? null,
    identidadHash,
    ficha: null,
    ultimoMensajeId: 0,
    mensajesCompletos: false,
    mensajesCliente: 0,
    primerEntrante: null,
    primeraAgente: null,
    primeraAsesora: null,
    mensajesAgente: 0,
    asesoras: {},
    intenciones: [],
    tratamientos: {},
    notas: [],
    casos: [],
    interesAgente: interesDe(c.custom_attributes),
    primerTratamiento: null,
    asignadaA: asignadaDe(c),
    pasoAgenda: pasoAgendaDe(c.custom_attributes),
    ultimoEntrante: null,
    ultimoNegocio: null,
    anuncio: null,
    ...(esDmInstagram(c.additional_attributes) ? { dmInstagram: true as const } : {}),
  };
}

/** Marca de cambio de una conversación: sin cambio, no se vuelve a leer. */
export function marcaDe(c: ConversacionChatwootLeida): string {
  return `${c.updated_at ?? ''}|${c.last_activity_at ?? ''}|${c.status}|${(c.labels ?? []).join(',')}`;
}

/** Copia los metadatos de la conversación (estado, etiquetas, ficha) sobre lo derivado. */
export function conMetadatos(d: ConversacionDerivada, c: ConversacionChatwootLeida, identidadHash: string | null): ConversacionDerivada {
  const { dmInstagram: _previo, ...resto } = d;
  return {
    ...resto,
    bandejaId: c.inbox_id,
    estado: c.status,
    creadaEn: c.created_at * 1000,
    ultimaActividad: (c.last_activity_at ?? c.created_at) * 1000,
    etiquetas: [...(c.labels ?? [])].sort(),
    contactoId: c.meta?.sender?.id ?? null,
    identidadHash,
    ficha: fichaDe(c.custom_attributes),
    interesAgente: interesDe(c.custom_attributes),
    asignadaA: asignadaDe(c),
    pasoAgenda: pasoAgendaDe(c.custom_attributes),
    ...(esDmInstagram(c.additional_attributes) ? { dmInstagram: true as const } : {}),
  };
}

/** Quién escribió un mensaje: el cliente, el agente, una asesora o el sistema (usuario técnico, plantilla, actividad). */
export function autorDe(m: MensajeChatwootLeido, tecnicos: ReadonlySet<number>): 'cliente' | 'agente' | 'asesora' | 'sistema' {
  if (m.message_type === 0) return 'cliente';
  if (m.message_type !== 1) return 'sistema';
  const tipo = (m.sender?.type ?? '').toLowerCase();
  if (tipo === 'agent_bot') return 'agente';
  if (tipo === 'user') return typeof m.sender?.id === 'number' && tecnicos.has(m.sender.id) ? 'sistema' : 'asesora';
  return 'sistema';
}

function nombreDe(m: MensajeChatwootLeido): string {
  return (m.sender?.available_name || m.sender?.name || 'Asesora').trim().slice(0, 80);
}

/**
 * El estado al que pasó la conversación si el mensaje es la actividad de un
 * cambio de estado; si no, `null`.
 *
 * Chatwoot v4.17.1 (`ActivityMessageHandler#status_change_activity`, leído en
 * `app/models/concerns/activity_message_handler.rb`) crea un
 * mensaje `message_type` 2 con `content_attributes.activity =
 * { type: 'conversation_status_changed', status }`, y `GET …/messages` lo
 * devuelve (`api/v1/models/_message.json.jbuilder`). Se lee ese campo y no el
 * texto, que cambia con el idioma de la cuenta.
 */
export function estadoDeActividad(m: MensajeChatwootLeido): string | null {
  if (m.message_type !== 2) return null;
  const atributos = (m as MensajeChatwootLeido & { content_attributes?: unknown }).content_attributes;
  if (!atributos || typeof atributos !== 'object') return null;
  const actividad = (atributos as { activity?: unknown }).activity;
  if (!actividad || typeof actividad !== 'object') return null;
  const { type, status } = actividad as { type?: unknown; status?: unknown };
  return type === 'conversation_status_changed' && typeof status === 'string' ? status : null;
}

/** Estados de Chatwoot que vuelven a abrir una conversación resuelta. */
const ESTADOS_SIN_RESOLVER = new Set(['open', 'pending', 'snoozed']);

/** Abre un caso nuevo si el último está resuelto (o si no hay ninguno). */
function abrirCaso(casos: CasoDerivado[], en: number): void {
  const ultimo = casos[casos.length - 1];
  if (ultimo && ultimo.resueltoEn === null) return;
  casos.push({ abiertoEn: en, resueltoEn: null });
  if (casos.length > CASOS_MAXIMOS) casos.splice(0, casos.length - CASOS_MAXIMOS);
}

/**
 * Suma los mensajes nuevos a lo derivado. Idempotente: un mensaje con id ya
 * visto no cuenta dos veces (una reentrega o una pasada repetida no infla nada).
 */
export function acumular(
  d: ConversacionDerivada,
  mensajes: readonly MensajeChatwootLeido[],
  tecnicos: ReadonlySet<number>,
): ConversacionDerivada {
  const r: ConversacionDerivada = {
    ...d,
    asesoras: Object.fromEntries(Object.entries(d.asesoras).map(([k, v]) => [k, { ...v }])),
    tratamientos: Object.fromEntries(Object.entries(d.tratamientos).map(([k, v]) => [k, { ...v }])),
    intenciones: [...d.intenciones],
    notas: [...d.notas],
    casos: d.casos.map(c => ({ ...c })),
    interesAgente: [...d.interesAgente],
  };
  const intenciones = new Set(r.intenciones);
  for (const m of [...mensajes].sort((a, b) => a.id - b.id)) {
    if (m.id <= r.ultimoMensajeId) continue;
    r.ultimoMensajeId = m.id;
    const en = m.created_at * 1000;
    // el primer caso empieza al crearse la conversación.
    if (r.casos.length === 0) r.casos.push({ abiertoEn: r.creadaEn, resueltoEn: null });
    const estado = estadoDeActividad(m);
    if (estado !== null) {
      // Un cambio de estado nunca es una respuesta: solo mueve los casos.
      const ultimo = r.casos[r.casos.length - 1]!;
      if (estado === 'resolved') {
        if (ultimo.resueltoEn === null) ultimo.resueltoEn = Math.max(en, ultimo.abiertoEn);
      } else if (ESTADOS_SIN_RESOLVER.has(estado)) {
        abrirCaso(r.casos, en);
      }
      continue;
    }
    const autor = autorDe(m, tecnicos);
    const texto = m.content ?? '';

    if (m.private) {
      // Notas privadas: del agente o de una persona del equipo. Nunca cuentan como respuesta.
      if (m.message_type === 1 && texto.trim() && (autor === 'agente' || autor === 'asesora')) {
        r.notas.unshift({ autor: autor === 'agente' ? 'Agente de IA' : nombreDe(m), tipo: autor, texto: texto.trim().slice(0, LARGO_NOTA), en });
        r.notas = r.notas.slice(0, NOTAS_MAXIMAS);
      }
      continue;
    }

    // PIPELINE-AUTO: quién escribió el último mensaje público (solo la hora; el texto no se guarda).
    if (m.message_type === 0) r.ultimoEntrante = Math.max(r.ultimoEntrante ?? 0, en);
    else if (m.message_type === 1 || m.message_type === 3) r.ultimoNegocio = Math.max(r.ultimoNegocio ?? 0, en);

    if (autor === 'cliente') {
      r.mensajesCliente += 1;
      if (r.primerEntrante === null) r.primerEntrante = en;
      // CRM-ANUNCIO: el primero que trae anuncio se queda; los siguientes no lo cambian (primer toque).
      if (!r.anuncio) r.anuncio = primerAnuncio([m]);
      // Escribe en una conversación ya resuelta: Chatwoot la reabre.
      abrirCaso(r.casos, en);
      const deBotones = botonesEn(texto).map(b => INTENCION_DEL_BOTON[b]);
      for (const i of [...intencionesEn(texto), ...deBotones]) intenciones.add(i);
      for (const t of tratamientosEn(texto)) {
        const previo = r.tratamientos[t] ?? { veces: 0, ultima: 0 };
        r.tratamientos[t] = { veces: previo.veces + 1, ultima: Math.max(previo.ultima, en) };
        r.primerTratamiento ??= t;
      }
    } else if (autor === 'agente') {
      r.mensajesAgente += 1;
      if (r.primeraAgente === null && r.primerEntrante !== null) r.primeraAgente = en;
    } else if (autor === 'asesora') {
      const nombre = nombreDe(m);
      const previo = r.asesoras[nombre] ?? { mensajes: 0, primera: null };
      const id = typeof m.sender?.id === 'number' ? m.sender.id : null;
      r.asesoras[nombre] = {
        mensajes: previo.mensajes + 1,
        primera: previo.primera ?? (r.primerEntrante !== null ? en : null),
        id: previo.id ?? id,
      };
      if (r.primeraAsesora === null && r.primerEntrante !== null) r.primeraAsesora = en;
    }
  }
  r.intenciones = [...intenciones].sort();
  return r;
}

/** Intenciones (del clasificador) que ponen la conversación en cada etapa. */
const INTENCIONES_CITA = ['confirma_asistencia', 'estado_cita', 'llegada_indicaciones', 'reprogramar', 'cancelar', 'control', 'post_servicio'];
const INTENCIONES_PAGO = ['envia_comprobante', 'como_pagar', 'pendientes_cotizacion'];
const INTENCIONES_AGENDAR = ['quiere_agendar', 'disponibilidad', 'elige_horario', 'envia_datos'];
/** Lo que no dice nada del interés: saludar, agradecer, dar el nombre, un adjunto sin texto. */
const INTENCIONES_VACIAS = ['saludo', 'acuse', 'otro', 'adjunto_sin_texto', 'da_nombre', 'no_interesa', 'empleo_proveedor'];

/** Etiquetas del agente (o del negocio) que fijan una etapa. */
const ETIQUETAS_ETAPA: Record<string, EtapaEmbudo> = {
  'recordatorio-cita': 'cita',
  [ETIQUETAS_AGENDA_IA.agendada]: 'agendar',
  // la IA está agendando, o no pudo cerrar y sigue una asesora: las dos son «agendar».
  [ETIQUETAS_AGENDA_IA.agendando]: 'agendar',
  [ETIQUETAS_AGENDA_IA.asesora]: 'agendar',
  precio: 'informacion',
};

const ORDEN_ETAPA: Record<EtapaEmbudo, number> = { saludo: 0, informacion: 1, agendar: 2, pago: 3, cita: 4 };

export function masAvanzada(a: EtapaEmbudo, b: EtapaEmbudo | null | undefined): EtapaEmbudo {
  return b && ORDEN_ETAPA[b] > ORDEN_ETAPA[a] ? b : a;
}

export function alcanzo(etapa: EtapaEmbudo, minima: EtapaEmbudo): boolean {
  return ORDEN_ETAPA[etapa] >= ORDEN_ETAPA[minima];
}

/**
 * Etapa del embudo de una conversación: la más avanzada a la que llegó
 * (saludo → información → agendar → pago → cita). Salen de:
 *  1. las etiquetas del agente (`agendar-asesoria`, `ia-agendando`, `agenda-asesora`, `recordatorio-cita`, `precio`);
 *  2. las intenciones de los mensajes del cliente (clasificador del cerebro);
 *  3. lo que sabe el CRM (`senalCrm`: una cita o un pago de esa persona).
 */
export function etapaDe(d: Pick<ConversacionDerivada, 'etiquetas' | 'intenciones' | 'tratamientos'>, senalCrm: EtapaEmbudo | null = null): EtapaEmbudo {
  let etapa: EtapaEmbudo = 'saludo';
  for (const e of d.etiquetas) etapa = masAvanzada(etapa, ETIQUETAS_ETAPA[e]);
  const intenciones = new Set(d.intenciones);
  const alguna = (lista: string[]) => lista.some(i => intenciones.has(i));
  if (alguna(INTENCIONES_CITA)) etapa = masAvanzada(etapa, 'cita');
  if (alguna(INTENCIONES_PAGO)) etapa = masAvanzada(etapa, 'pago');
  if (alguna(INTENCIONES_AGENDAR)) etapa = masAvanzada(etapa, 'agendar');
  const informativa = d.intenciones.some(i => !INTENCIONES_VACIAS.includes(i)) || Object.keys(d.tratamientos).length > 0;
  if (informativa) etapa = masAvanzada(etapa, 'informacion');
  return masAvanzada(etapa, senalCrm);
}

/** El tratamiento que más nombró el cliente; a igualdad, el último que nombró. */
export function tratamientoDe(tratamientos: Record<string, { veces: number; ultima: number }>): string | null {
  let mejor: [string, { veces: number; ultima: number }] | null = null;
  for (const par of Object.entries(tratamientos)) {
    if (!mejor || par[1].veces > mejor[1].veces || (par[1].veces === mejor[1].veces && par[1].ultima > mejor[1].ultima)) mejor = par;
  }
  return mejor?.[0] ?? null;
}

export function tratamientosOrdenados(tratamientos: Record<string, { veces: number; ultima: number }>): string[] {
  return Object.entries(tratamientos)
    .sort((a, b) => b[1].veces - a[1].veces || b[1].ultima - a[1].ultima)
    .map(([t]) => t);
}

export function respondeDe(d: Pick<ConversacionDerivada, 'mensajesAgente' | 'asesoras'>): QuienResponde {
  const agente = d.mensajesAgente > 0;
  const asesora = Object.values(d.asesoras).some(a => a.mensajes > 0);
  if (agente && asesora) return 'ambos';
  if (agente) return 'agente';
  if (asesora) return 'asesora';
  return 'nadie';
}

/** Segundos entre dos instantes en ms, o `null`. Nunca negativo. */
export function segundosEntre(desde: number | null, hasta: number | null): number | null {
  if (desde === null || hasta === null) return null;
  return Math.max(0, Math.round((hasta - desde) / 1000));
}

/** Percentil por el método del rango más cercano (sin interpolar): el valor es uno observado. */
export function percentil(valores: readonly number[], p: number): number | null {
  if (valores.length === 0) return null;
  const orden = [...valores].sort((a, b) => a - b);
  const rango = Math.ceil((p / 100) * orden.length);
  return orden[Math.min(orden.length, Math.max(1, rango)) - 1] ?? null;
}

const FORMATO_DIA = new Intl.DateTimeFormat('en-CA', { timeZone: ZONA_HORARIA, year: 'numeric', month: '2-digit', day: '2-digit' });

/** Día del negocio (AAAA-MM-DD) de un instante en ms. */
export function diaBogota(ms: number): string {
  return FORMATO_DIA.format(new Date(ms));
}
