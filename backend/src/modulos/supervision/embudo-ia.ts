import { ETIQUETAS_AGENDA_IA } from '../../comun/contratos';
import type { MensajeChatwootLeido } from '../../integraciones/lector-chatwoot';
import { type ConversacionDerivada, percentil } from '../crm/conversaciones-derivadas';
import {
  ETIQUETA_SIN_RESPUESTA,
  ETIQUETAS_TRASPASO,
  esNotaDeTraspaso,
  esRespuestaDePersona,
  esTextoDeTraspaso,
} from '../vigilancia-traspasos/regla-traspasos';

/**
 * Embudo de la IA de WhatsApp
 * «medir por separado conversaciones atendidas, interesados en asesoría, casos con datos completos y citas
 * confirmadas. Una respuesta correcta o una etiqueta no equivalen a una cita»). Funciones puras: sin red, sin base y
 * sin reloj. Lo que se lee se decide aquí.
 *
 * **Medición neutral.** El agente de WhatsApp lo desarrolla otro proveedor. Este embudo solo mira lo que queda en
 * Chatwoot y en el CRM. Las marcas del agente que usa (la nota de traspaso, la nota «sigue atendiendo», su «Por qué»,
 * las etiquetas y el atributo `paso_agenda`) se comprueban contra su código en `test/embudo-ia.test.ts`: si el agente
 * cambia un texto, la prueba falla antes que el número.
 *
 * **Cohorte.** Cada etapa cuenta conversaciones NUEVAS del período (creadas en él) que cumplen su definición. No se
 * exige haber pasado por la etapa anterior (un traspaso por una queja no es un «quiere agendar»), así que el porcentaje
 * frente a la anterior puede pasar de 100 %. Se dice en la respuesta ({@link NOTA_COHORTE}).
 *
 * **Sin datos de clientes.** Solo cuentas, códigos y definiciones. Del texto de una nota solo se lee el «Por qué» del
 * agente (una plantilla suya), hasta antes de «Lo que ya dio» o del «Resumen del agente», y se queda solo su código.
 */

//*********************************//
//****  Líneas, períodos y etapas  ****//
//*********************************//

export interface LineaEmbudo {
  codigo: string;
  bandejaId: number;
  nombre: string;
}

/** Por defecto, dos líneas de WhatsApp con IA: las bandejas 4 y 6 de Chatwoot. */
const LINEAS_POR_DEFECTO: readonly LineaEmbudo[] = [
  { codigo: 'principal', bandejaId: 4, nombre: 'Línea principal' },
  { codigo: 'secundaria', bandejaId: 6, nombre: 'Línea secundaria' },
];

/**
 * Las líneas de WhatsApp con IA y su bandeja de Chatwoot, de `CRM_LINEAS_EMBUDO`: `codigo:bandeja:Nombre`, separadas
 * por coma (p. ej. `ventas:4:Línea de ventas,soporte:6:Línea de soporte`). Un valor mal escrito se ignora. Pura.
 */
export function lineasDelEntorno(crudo: string | undefined): readonly LineaEmbudo[] {
  const lineas = (crudo ?? '')
    .split(',')
    .map(parte => /^\s*([a-z0-9_-]{1,20})\s*:\s*(\d{1,9})\s*:\s*(.{1,60}?)\s*$/i.exec(parte))
    .filter((m): m is RegExpExecArray => m !== null && !['ambas', 'sin_ia'].includes(m[1]!.toLowerCase()))
    .map(m => ({ codigo: m[1]!.toLowerCase(), bandejaId: Number(m[2]), nombre: m[3]! }));
  return lineas.length > 0 ? lineas : LINEAS_POR_DEFECTO;
}

export const LINEAS_EMBUDO: readonly LineaEmbudo[] = lineasDelEntorno(process.env.CRM_LINEAS_EMBUDO);
export type CodigoLinea = string;
export const LINEA_POR_DEFECTO: CodigoLinea = 'ambas';

/** Días del negocio que cubre cada período, contando hoy (la regla de `rangoDeDias`, como el tablero de WhatsApp). */
export const PERIODOS_EMBUDO = { hoy: 1, '7d': 7, '30d': 30 } as const;
export type CodigoPeriodo = keyof typeof PERIODOS_EMBUDO;
export const PERIODO_POR_DEFECTO: CodigoPeriodo = '7d';
/** El período más largo: lo que el servicio recuerda de cada conversación se olvida fuera de él. */
export const DIAS_MAXIMOS = 30;

/** Las bandejas de una línea. */
export function bandejasDeLinea(linea: CodigoLinea): Set<number> {
  return new Set(LINEAS_EMBUDO.filter(l => linea === 'ambas' || l.codigo === linea).map(l => l.bandejaId));
}

export const ETIQUETA_AGENDAR = ETIQUETAS_AGENDA_IA.agendada;
/**
 * las etiquetas que dicen «quiere agendar». `ia-agendando` (la IA está agendando) y
 * `agenda-asesora` (la IA no pudo cerrar y sigue una asesora) además de `agendar-asesoria`, que significa
 * «cita confirmada por la IA con datos completos» (y antes, solo interés).
 */
export const ETIQUETAS_QUIEREN_AGENDAR: readonly string[] = [ETIQUETAS_AGENDA_IA.agendada, ETIQUETAS_AGENDA_IA.agendando, ETIQUETAS_AGENDA_IA.asesora];
/**
 * desde cuándo `agendar-asesoria` es una cita confirmada (la fecha del despliegue), en el `.env` del
 * CRM. Vacía o inválida: no cuenta como cita (lo de antes). Se compara con la creación de la conversación: antes del
 * corte, el agente la ponía al primer interés.
 */
export const VARIABLE_CORTE_AGENDAR_ASESORIA = 'CRM_EMBUDO_CORTE_AGENDAR_ASESORIA';

/** El corte en ms epoch, o `null` si no está o no es un instante ISO 8601 con zona. Puro. */
export function corteAgendarAsesoria(entorno: NodeJS.ProcessEnv): number | null {
  const valor = (entorno[VARIABLE_CORTE_AGENDAR_ASESORIA] ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(valor)) return null;
  const ms = Date.parse(valor);
  return Number.isNaN(ms) ? null : ms;
}
/**
 * La etiqueta de «Datos mínimos». La pone `chatwoot-botones/etiqueta-datos-minimos.ts`
 * (`CRM_ETIQUETA_DATOS_MINIMOS`), que es su dueña; aquí solo se lee.
 */
export const ETIQUETA_DATOS_MINIMOS = 'datos-minimos';
/** La etiqueta de la cita: la misma que dispara el hash a Meta (`meta_capi_envios.etiqueta`). */
export const ETIQUETA_CITA = 'cita-agendada';
/**
 * Pasos de `paso_agenda` (atributo que publica el agente, `PASOS_AGENDA`) que cuentan como «quiere agendar». No cuenta
 * `interes`: el agente también lo pone a quien solo preguntó por un tratamiento (`pasoAgendaDe` de `agente-ia`).
 */
export const PASOS_QUE_QUIEREN_AGENDAR: ReadonlySet<string> = new Set(['dia_hora', 'datos', 'pago', 'cita']);
/** Etapas del pipeline de las asesoras que son «cita confirmada» (nombres del «Contact center», medidos). */
export const ETAPAS_CITA = ['Asesoría', 'Asesoría promo', 'Asesorías del mes'] as const;
/** Orígenes de un movimiento hecho a mano (panel o Chatwoot). No cuentan `automatico` (el motor) ni `etapa_borrada`. */
export const ORIGENES_A_MANO = ['panel', 'chatwoot'] as const;

/** Nombre de etapa comparable: sin tildes, en minúsculas y con un solo espacio («ASesoría  PROMO» = «asesoria promo»). */
export function normalizarEtapa(nombre: string | null | undefined): string {
  return (nombre ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}
const ETAPAS_CITA_NORMALIZADAS = new Set(ETAPAS_CITA.map(normalizarEtapa));
export function esEtapaDeCita(nombre: string | null | undefined): boolean {
  return ETAPAS_CITA_NORMALIZADAS.has(normalizarEtapa(nombre));
}

//*****************************************//
//****  Notas del agente y su motivo  ****//
//*****************************************//

/** La nota de la «marca en silencio»: el agente sigue atendiendo y avisa al equipo (`notaDeEscalado` con `marca`). */
const PREFIJO_MARCA = 'Agente de IA (sigue atendiendo';
/** Lo que el agente añade después del motivo y no es el motivo (`notaDeEscalado`, `loQueYaDio`). */
const FIN_DEL_MOTIVO = /\s(?:También|Además|En horario, el agente la habría marcado así|Lo que ya dio):|\n/;

export type CodigoMotivo =
  | 'agenda'
  | 'precio'
  | 'negocio'
  | 'pide_persona'
  | 'adjunto'
  | 'queja'
  | 'datos'
  | 'riesgo'
  | 'sin_respuesta'
  | 'fallo'
  | 'otro';

/**
 * Motivos del traspaso, en orden: gana el primero que casa con el «Por qué» de la nota. Agrupan los motivos de
 * `notaDeEscalado` (`agente-ia/src/turnos/decidir.ts`) como lo hacen sus etiquetas (`etiquetaDeMotivo`).
 */
export const MOTIVOS: readonly { codigo: Exclude<CodigoMotivo, 'otro'>; etiqueta: string; patron: RegExp }[] = [
  { codigo: 'riesgo', etiqueta: 'Riesgo vital o contenido sensible', patron: /se quite la vida|se haga daño|matar, morir o el suicidio/i },
  {
    codigo: 'fallo',
    etiqueta: 'Fallo, pausa u horario de la IA',
    patron: /WhatsApp rechazó|no se pudo confirmar si la última respuesta|no pudo procesar el último mensaje|el modelo no respondió|superó el tope de turnos|está en pausa|fuera del horario (?:de la IA|en que responde la IA)/i,
  },
  // «la IA dejó agendada su asesoría» (la nota de la cita confirmada por la IA).
  // «sin horario cargado de los profesionales del servicio que pidió» (quería agendar; la IA no tenía horarios).
  { codigo: 'agenda', etiqueta: 'Agendar o gestionar una cita', patron: /quiere agendar|quiere una cita|ya dio el día y la hora|tiene una cita o una asesoría|en el paso del pago|dejó agendada su asesoría|canceló la cita que la IA había pasado al equipo|sin horario cargado de los profesionales/i },
  { codigo: 'negocio', etiqueta: 'Consulta especializada o de salud', patron: /síntoma|su salud|consulta especializada|área especializada|criterio del profesional|el negocio no atiende/i },
  { codigo: 'precio', etiqueta: 'Precio, pagos o promociones', patron: /precio|el valor de cada servicio|medios de pago|promociones/i },
  { codigo: 'pide_persona', etiqueta: 'Pidió hablar con una persona', patron: /pidió hablar con una persona/i },
  { codigo: 'adjunto', etiqueta: 'Envió una foto o un archivo', patron: /envió una foto|envió un archivo/i },
  { codigo: 'queja', etiqueta: 'Queja', patron: /tiene una queja|molesta con la atención/i },
  { codigo: 'datos', etiqueta: 'Datos personales', patron: /autorización de datos/i },
  {
    codigo: 'sin_respuesta',
    etiqueta: 'La IA no tenía la respuesta',
    patron: /no encontró la respuesta|solo podía repetir|aún no confirma|no está en el catálogo|escribe en inglés/i,
  },
];
export const ETIQUETA_MOTIVO_OTRO = 'Otro motivo';
export const ETIQUETAS_MOTIVO: Readonly<Record<CodigoMotivo, string>> = {
  ...(Object.fromEntries(MOTIVOS.map(m => [m.codigo, m.etiqueta])) as Record<Exclude<CodigoMotivo, 'otro'>, string>),
  otro: ETIQUETA_MOTIVO_OTRO,
};

/**
 * El motivo de una nota del agente: lo que va tras «Por qué:» hasta lo que el agente añade después (nunca el «Resumen
 * del agente» ni «Lo que ya dio», que pueden llevar lo que escribió el cliente). Sin «Por qué» (la nota de WhatsApp
 * rechazada, `avisarRechazo`), el texto hasta el primer paréntesis. Solo se devuelve el código.
 */
export function motivoDeNota(texto: string | null | undefined): CodigoMotivo {
  if (typeof texto !== 'string') return 'otro';
  const porQue = /Por qué: /.exec(texto);
  const desde = porQue ? texto.slice(porQue.index + porQue[0].length) : texto.split('(')[0]!;
  const fin = FIN_DEL_MOTIVO.exec(desde);
  const detalle = fin ? desde.slice(0, fin.index) : desde;
  return MOTIVOS.find(m => m.patron.test(detalle))?.codigo ?? 'otro';
}

/** ¿Es una nota del agente con motivo: la de traspaso o la de la marca «sigue atendiendo»? */
export function esNotaConMotivo(texto: string | null | undefined): boolean {
  return typeof texto === 'string' && (esTextoDeTraspaso(texto) || texto.startsWith(PREFIJO_MARCA));
}

/** Una nota del agente (traspaso o marca) cuyo motivo es agendar o gestionar una cita. */
export function esNotaDeAgenda(texto: string | null | undefined): boolean {
  return esNotaConMotivo(texto) && motivoDeNota(texto) === 'agenda';
}

//******************************************************//
//****  Lo que se lee mensaje a mensaje (incremental)  ****//
//******************************************************//

/** Lo que el embudo sabe de una conversación leída. Idempotente por id de mensaje. */
export interface SeguimientoEmbudo {
  /** Último id de mensaje leído. */
  cursor: number;
  /** La lectura llegó al final (si no, el cálculo siguiente sigue leyendo y la conversación cuenta como pendiente). */
  completo: boolean;
  /** El PRIMER traspaso del agente (id, ms epoch y motivo). */
  traspaso: { id: number; en: number; motivo: CodigoMotivo } | null;
  /** La primera respuesta pública de una persona del equipo después del primer traspaso (ms epoch). */
  respondidaEn: number | null;
  /** Alguna nota del agente (traspaso o marca) con motivo de agenda. */
  notaAgenda: boolean;
}

export function seguimientoEmbudoNuevo(): SeguimientoEmbudo {
  return { cursor: 0, completo: false, traspaso: null, respondidaEn: null, notaAgenda: false };
}

/**
 * Suma los mensajes nuevos. «Persona» y «traspaso» son las de la vigilancia de traspasos (`esRespuestaDePersona`,
 * `esNotaDeTraspaso`): ni el agent bot, ni un usuario técnico, ni una nota privada responden.
 */
export function acumularEmbudo(
  s: SeguimientoEmbudo,
  mensajes: readonly MensajeChatwootLeido[],
  tecnicos: ReadonlySet<number>,
  completo: boolean,
): SeguimientoEmbudo {
  const r: SeguimientoEmbudo = { ...s, traspaso: s.traspaso ? { ...s.traspaso } : null, completo };
  for (const m of [...mensajes].sort((a, b) => a.id - b.id)) {
    if (m.id <= r.cursor) continue;
    r.cursor = m.id;
    const delAgente = m.message_type === 1 && m.private === true && (m.sender?.type ?? '').toLowerCase() === 'agent_bot';
    if (delAgente && esNotaDeAgenda(m.content)) r.notaAgenda = true;
    if (esNotaDeTraspaso(m)) {
      r.traspaso ??= { id: m.id, en: m.created_at * 1000, motivo: motivoDeNota(m.content) };
      continue;
    }
    if (r.traspaso && r.respondidaEn === null && m.id > r.traspaso.id && esRespuestaDePersona(m, tecnicos)) {
      r.respondidaEn = Math.max(r.traspaso.en, m.created_at * 1000);
    }
  }
  return r;
}

/**
 * ¿Hay que leer los mensajes de esta conversación? Las que tienen señal de traspaso: una etiqueta de traspaso del agente
 * o `sin-respuesta`, o una nota de traspaso entre las notas que guarda el sincronizador. Es el filtro de
 * `hayQueVigilar` sin exigir que esté abierta. Sin señal, no hubo traspaso y no hay nada que leer.
 */
export function hayQueLeer(c: Pick<ConversacionDerivada, 'etiquetas' | 'notas'>): boolean {
  if (c.etiquetas.includes(ETIQUETA_SIN_RESPUESTA)) return true;
  return c.etiquetas.some(e => ETIQUETAS_TRASPASO.has(e)) || c.notas.some(n => n.tipo === 'agente' && esTextoDeTraspaso(n.texto));
}

//************************//
//****  El cálculo  ****//
//************************//

export type CodigoEtapa =
  | 'nuevas'
  | 'atendidas_ia'
  | 'quieren_agendar'
  | 'datos_completos'
  | 'traspasadas'
  | 'respondidas'
  | 'cita_confirmada'
  | 'hash_meta';

export interface DesgloseEtapa {
  codigo: string;
  etiqueta: string;
  total: number;
}

export interface EtapaEmbudoIa {
  codigo: CodigoEtapa;
  etiqueta: string;
  /** `null`: no hay dato (nunca un 0 inventado). */
  total: number | null;
  /** Total ÷ total de la etapa anterior × 100, con un decimal; `null` si alguna de las dos no tiene dato o la anterior es 0. */
  porcentajeAnterior: number | null;
  definicion: string;
  fuente: string;
  /** Por qué no hay dato, si `total` es `null`. */
  sinDato: string | null;
  desglose: DesgloseEtapa[];
  /** Solo en «respondidas»: mediana de minutos desde el primer traspaso y número de casos. */
  medianaMinutos?: number | null;
  n?: number;
}


export const NOTA_COHORTE =
  'Cada etapa cuenta las conversaciones nuevas del período que cumplen su definición; no se exige haber pasado por la ' +
  'etapa anterior, así que un porcentaje frente a la anterior puede pasar de 100 %.';

/** Lo que el servicio resolvió de cada conversación de la cohorte (por su id de Chatwoot). */
export interface EntradaEmbudo {
  /** Conversaciones nuevas del período en la línea (ya filtradas). */
  cohorte: readonly ConversacionDerivada[];
  /** Seguimiento de las conversaciones leídas por completo. */
  seguimientos: ReadonlyMap<number, SeguimientoEmbudo>;
  /** Con los cinco datos en la ficha del CRM. */
  datosEnFicha: ReadonlySet<number>;
  /** Movidas a mano a una etapa de cita después de crearse. */
  citaEnPipeline: ReadonlySet<number>;
  /** Con un envío «enviado» a Meta, y en qué modos. */
  hashEnviado: ReadonlyMap<number, ReadonlySet<'prueba' | 'encendido'>>;
  /** con una reserva de la agenda de la IA confirmada por la IA. Ausente = ninguna. */
  reservaIaConfirmada?: ReadonlySet<number>;
  /** desde cuándo (ms epoch) `agendar-asesoria` es una cita confirmada. Ausente o `null`: no cuenta. */
  corteAgendarAsesoria?: number | null;
}

export interface ResultadoEmbudo {
  etapas: EtapaEmbudoIa[];
  /** Candidatas a leer (con señal de traspaso), cuántas están leídas al día y cuántas faltan. */
  cobertura: { candidatas: number; leidas: number; pendientes: number };
}

const contar = <T>(lista: readonly T[], f: (x: T) => boolean) => lista.reduce((n, x) => n + (f(x) ? 1 : 0), 0);

/** Porcentaje con un decimal, o `null` si no hay base. */
export function porcentajeDe(parte: number | null, base: number | null): number | null {
  if (parte === null || base === null || base <= 0) return null;
  return Math.round((parte / base) * 1000) / 10;
}

/** El primer traspaso de una conversación sin seguimiento completo, por las notas que guarda el sincronizador (las 10 últimas). */
function traspasoEnNotas(c: ConversacionDerivada): { motivo: CodigoMotivo } | null {
  const notas = c.notas.filter(n => n.tipo === 'agente' && esTextoDeTraspaso(n.texto)).sort((a, b) => a.en - b.en);
  return notas[0] ? { motivo: motivoDeNota(notas[0].texto) } : null;
}

export function calcularEmbudo(e: EntradaEmbudo): ResultadoEmbudo {
  const cohorte = e.cohorte;
  const leida = (c: ConversacionDerivada) => {
    const s = e.seguimientos.get(c.id);
    return s && s.completo && s.cursor >= c.ultimoMensajeId ? s : null;
  };
  const candidatas = cohorte.filter(hayQueLeer);
  const leidas = candidatas.filter(c => leida(c) !== null);

  // 2. Atendidas por la IA.
  const atendidas = contar(cohorte, c => c.mensajesAgente > 0);

  // 3. Quieren agendar: etiqueta, nota de agenda del agente o paso de la agenda.
  const porEtiqueta = (c: ConversacionDerivada) => c.etiquetas.some(etiqueta => ETIQUETAS_QUIEREN_AGENDAR.includes(etiqueta));
  const porNota = (c: ConversacionDerivada) => (leida(c)?.notaAgenda ?? false) || c.notas.some(n => n.tipo === 'agente' && esNotaDeAgenda(n.texto));
  const porPaso = (c: ConversacionDerivada) => c.pasoAgenda !== null && PASOS_QUE_QUIEREN_AGENDAR.has(c.pasoAgenda);
  const quieren = contar(cohorte, c => porEtiqueta(c) || porNota(c) || porPaso(c));

  // 4. Datos completos.
  const porDatosEtiqueta = (c: ConversacionDerivada) => c.etiquetas.includes(ETIQUETA_DATOS_MINIMOS);
  const porFicha = (c: ConversacionDerivada) => e.datosEnFicha.has(c.id);
  const datos = contar(cohorte, c => porDatosEtiqueta(c) || porFicha(c));

  // 5 y 6. Traspasos (del seguimiento si está leída; si no, de las notas del sincronizador) y respuestas.
  const motivos = new Map<CodigoMotivo, number>();
  const minutos: number[] = [];
  let traspasadas = 0;
  let respondidas = 0;
  for (const c of cohorte) {
    const s = leida(c);
    const traspaso = s ? s.traspaso : hayQueLeer(c) ? traspasoEnNotas(c) : null;
    if (!traspaso) continue;
    traspasadas += 1;
    motivos.set(traspaso.motivo, (motivos.get(traspaso.motivo) ?? 0) + 1);
    if (s?.traspaso && s.respondidaEn !== null) {
      respondidas += 1;
      minutos.push((s.respondidaEn - s.traspaso.en) / 60_000);
    }
  }
  const pendientesDeLeer = candidatas.length - leidas.length;
  const sinLeerConTraspaso = contar(candidatas, c => leida(c) === null && traspasoEnNotas(c) !== null);
  const mediana = percentil(minutos, 50);

  // 7. Cita confirmada.
  const porCitaEtiqueta = (c: ConversacionDerivada) => c.etiquetas.includes(ETIQUETA_CITA);
  const porPipeline = (c: ConversacionDerivada) => e.citaEnPipeline.has(c.id);
  // `agendar-asesoria` en una conversación creada desde el corte, o una reserva confirmada por la IA.
  const corte = e.corteAgendarAsesoria ?? null;
  const porAgendada = (c: ConversacionDerivada) => corte !== null && c.creadaEn >= corte && c.etiquetas.includes(ETIQUETA_AGENDAR);
  const porReservaIa = (c: ConversacionDerivada) => e.reservaIaConfirmada?.has(c.id) ?? false;
  const citas = contar(cohorte, c => porCitaEtiqueta(c) || porPipeline(c) || porAgendada(c) || porReservaIa(c));
  const totalAgendada = contar(cohorte, porAgendada);
  const totalReservaIa = contar(cohorte, porReservaIa);

  // 8. Hash a Meta.
  const conHash = cohorte.filter(c => (e.hashEnviado.get(c.id)?.size ?? 0) > 0);
  const enModo = (modo: 'prueba' | 'encendido') => contar(conHash, c => e.hashEnviado.get(c.id)!.has(modo));

  const etapas: Omit<EtapaEmbudoIa, 'porcentajeAnterior'>[] = [
    {
      codigo: 'nuevas',
      etiqueta: 'Conversaciones nuevas',
      total: cohorte.length,
      definicion:
        'Conversaciones creadas en Chatwoot en el período (días del negocio, contando hoy) en la línea elegida (una de las líneas con IA) o todas.',
      fuente: 'Chatwoot, leído por el sincronizador del CRM (fecha de creación y bandeja).',
      sinDato: null,
      desglose: LINEAS_EMBUDO.map(l => ({ codigo: l.codigo, etiqueta: l.nombre, total: contar(cohorte, c => c.bandejaId === l.bandejaId) })).filter(d => d.total > 0),
    },
    {
      codigo: 'atendidas_ia',
      etiqueta: 'Atendidas por la IA',
      total: atendidas,
      definicion: 'De las nuevas, las que tienen al menos un mensaje público (el que ve el cliente) del agent bot de Chatwoot.',
      fuente: 'Mensajes de Chatwoot leídos por el sincronizador del CRM (remitente agent_bot, no privados).',
      sinDato: null,
      desglose: [],
    },
    {
      codigo: 'quieren_agendar',
      etiqueta: 'Quieren agendar',
      total: quieren,
      definicion:
        `De las nuevas, las que tienen la etiqueta «${ETIQUETAS_QUIEREN_AGENDAR.join('», «')}», o una nota de la IA (la de traspaso o la de «sigue atendiendo») ` +
        'cuyo motivo es agendar o gestionar una cita, o el paso de la agenda en día y hora, datos, pago o cita. No cuenta el paso ' +
        '«interés», que la IA pone también a quien solo preguntó por un tratamiento.',
      fuente: 'Etiquetas, notas privadas de la IA y paso de la agenda en Chatwoot.',
      sinDato: null,
      desglose: [
        { codigo: 'etiqueta', etiqueta: `Etiqueta «${ETIQUETAS_QUIEREN_AGENDAR.join('», «')}»`, total: contar(cohorte, porEtiqueta) },
        { codigo: 'nota', etiqueta: 'Nota de la IA con motivo de agenda', total: contar(cohorte, porNota) },
        { codigo: 'paso_agenda', etiqueta: 'Paso de la agenda (día y hora o más)', total: contar(cohorte, porPaso) },
      ],
    },
    {
      codigo: 'datos_completos',
      etiqueta: 'Datos completos',
      total: datos,
      definicion:
        `De las nuevas, las que tienen la etiqueta «${ETIQUETA_DATOS_MINIMOS}», o cuya persona en el CRM (el lead o el cliente de la ` +
        'ficha que enlazó la IA o del mismo teléfono) tiene los cinco datos: nombres, primer apellido, tipo y número de documento ' +
        'y celular, guardados (aquí no se valida su formato; la etiqueta sí exige que sean válidos). Se mira la ficha de hoy, ' +
        'no cuándo se completó.',
      fuente: 'Etiquetas de Chatwoot y tablas leads y clientes del CRM (solo si cada dato está o no; nunca su valor).',
      sinDato: null,
      desglose: [
        { codigo: 'etiqueta', etiqueta: `Etiqueta «${ETIQUETA_DATOS_MINIMOS}»`, total: contar(cohorte, porDatosEtiqueta) },
        { codigo: 'ficha', etiqueta: 'Cinco datos en la ficha del CRM', total: contar(cohorte, porFicha) },
      ],
    },
    {
      codigo: 'traspasadas',
      etiqueta: 'Pasaron a una asesora',
      total: traspasadas,
      definicion:
        'De las nuevas, las que tienen la nota privada con la que la IA pasa la conversación a una persona («…paso esta ' +
        'conversación a una persona…» o «…Paso la conversación a una persona.»). La ' +
        'nota «sigue atendiendo» no es un traspaso. El motivo es el «Por qué» del primer traspaso.',
      fuente: 'Notas privadas de la IA en Chatwoot.',
      sinDato: null,
      desglose: [...motivos.entries()]
        .map(([codigo, total]) => ({ codigo, etiqueta: ETIQUETAS_MOTIVO[codigo], total }))
        .sort((a, b) => b.total - a.total || a.etiqueta.localeCompare(b.etiqueta)),
    },
    {
      codigo: 'respondidas',
      etiqueta: 'Respondidas por una asesora',
      total: respondidas,
      definicion:
        'De las que pasaron a una asesora, las que tienen una respuesta pública de una persona del equipo después del primer ' +
        'traspaso. No cuentan el agent bot, los usuarios técnicos ni las notas privadas (la definición de la vigilancia de ' +
        'traspasos). Mediana: minutos entre el primer traspaso y esa respuesta.',
      fuente: 'Mensajes de Chatwoot que el CRM lee para este embudo (caché de 5 min).',
      sinDato: null,
      desglose: [
        { codigo: 'sin_respuesta', etiqueta: 'Sin respuesta de una persona', total: traspasadas - respondidas - sinLeerConTraspaso },
        ...(sinLeerConTraspaso > 0 ? [{ codigo: 'sin_leer', etiqueta: 'Aún sin leer (no se cuentan)', total: sinLeerConTraspaso }] : []),
      ],
      medianaMinutos: mediana === null ? null : Math.round(mediana * 10) / 10,
      n: minutos.length,
    },
    {
      codigo: 'cita_confirmada',
      etiqueta: 'Cita confirmada',
      total: citas,
      definicion:
        `De las nuevas, las que tienen la etiqueta «${ETIQUETA_CITA}», o cuya persona movió una asesora a mano (desde el panel o ` +
        `desde Chatwoot; no el motor automático) a «${ETAPAS_CITA.join('», «')}» del pipeline después de crearse la conversación, ` +
        `o con una reserva de la agenda de la IA confirmada por la IA, o con la etiqueta «${ETIQUETA_AGENDAR}» si la ` +
        `conversación se creó desde ${corte === null ? 'el corte de la Agenda de la IA (sin configurar: no cuenta)' : `el ${new Date(corte).toISOString()} (corte de la Agenda de la IA)`}.`,
      fuente: 'Etiquetas de Chatwoot y tablas pipeline_movimientos y agenda_ia_reservas del CRM.',
      sinDato: null,
      desglose: [
        { codigo: 'etiqueta', etiqueta: `Etiqueta «${ETIQUETA_CITA}»`, total: contar(cohorte, porCitaEtiqueta) },
        { codigo: 'pipeline', etiqueta: 'Movida a una etapa de asesoría', total: contar(cohorte, porPipeline) },
        // solo si hay alguna (las anteriores a no las tienen).
        ...(totalReservaIa > 0 ? [{ codigo: 'reserva_ia', etiqueta: 'Reserva confirmada por la IA', total: totalReservaIa }] : []),
        ...(totalAgendada > 0 ? [{ codigo: 'agendar_asesoria', etiqueta: `Etiqueta «${ETIQUETA_AGENDAR}» (desde el corte de la Agenda de la IA)`, total: totalAgendada }] : []),
      ],
    },
    {
      codigo: 'hash_meta',
      etiqueta: 'Hash enviado a Meta',
      total: conHash.length,
      definicion: 'De las nuevas, las que tienen al menos un evento «enviado» a la API de conversiones de Meta, en modo prueba o encendido.',
      fuente: 'Tabla meta_capi_envios del CRM (estado «enviado»).',
      sinDato: null,
      desglose: [
        { codigo: 'encendido', etiqueta: 'Modo encendido', total: enModo('encendido') },
        { codigo: 'prueba', etiqueta: 'Modo prueba', total: enModo('prueba') },
      ],
    },
  ];

  return {
    etapas: etapas.map((etapa, i) => ({
      ...etapa,
      porcentajeAnterior: i === 0 ? null : porcentajeDe(etapa.total, etapas[i - 1]!.total),
    })),
    cobertura: { candidatas: candidatas.length, leidas: leidas.length, pendientes: pendientesDeLeer },
  };
}
