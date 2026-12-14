import {
  FRESCURA_MENSAJE_MS,
  TOPE_CORRIDA_POR_DEFECTO,
  esProgramada,
  hoyColombia,
  instanteDeFecha,
  coincideMensaje,
  cumplenCondiciones,
  detalleCondicion,
  miraLinea,
  type AccionDisparador,
  type CampoWebhookDisparador,
  type CombinarCondiciones,
  type CondicionDisparador,
  type CampoDatoRegla,
  type CondicionExtraValidada,
  type FrecuenciaRegla,
  type HechosCondicion,
  type ModoPalabras,
  type ProgramacionRegla,
  type ResponsableTareaRegla,
  type NivelLead,
  type OrigenDisparador,
  type PasoEjecucionVista,
  type RamaDisparador,
} from '../../comun/contratos';
import { interruptorEncendido } from './interruptores-automatizacion';

/**
 * Reglas puras de los disparadores por mensaje o por condición (contrato en `contratos/src/disparadores.ts`):
 * el interruptor, qué mensaje dispara qué y qué conversación cumple una condición. Sin base ni red: las usan el motor
 * (`motor-disparadores.ts`) y sus pruebas.
 */

/**
 * ¿Miran y ejecutan? Lo decide el negocio en Pipeline › Automatizaciones; `CRM_DISPARADORES=apagado` frena (180,
 * `interruptores-automatizacion.ts`). Sin decisión del CRM: solo con `encendido`, como siempre.
 */
export function disparadoresEncendidos(entorno: NodeJS.ProcessEnv = process.env): boolean {
  return interruptorEncendido('disparadores', entorno);
}

/** Intentos de una ejecución antes de quedar «fallida». */
export const MAX_INTENTOS_DISPARADOR = 3;
/** Espera antes del siguiente intento: 1 min, 2 min, 4 min… (tope 30 min). */
export const ESPERA_BASE_DISPARADOR_MS = 60_000;
export const ESPERA_MAX_DISPARADOR_MS = 30 * 60_000;
/** Lo nuevo que se encola por vuelta de condiciones, como mucho (lo demás, en la vuelta siguiente). */
export const TOPE_CONDICIONES_POR_VUELTA = 50;

/** Un disparador como lo lee el motor de la base. */
export interface DisparadorMotor {
  id: string;
  cuentaId: string;
  nombre: string;
  condicion: CondicionDisparador;
  palabras: string[];
  modoPalabras: ModoPalabras;
  lineas: number[];
  horas: number | null;
  temperatura: NivelLead | null;
  origen: OrigenDisparador | null;
  /** `en_etapa`: la etapa que mira y la etiqueta de excepción. */
  etapaCondicionId: string | null;
  salvoEtiqueta: string | null;
  unaVez: boolean;
  accion: AccionDisparador;
  /** ms epoch. */
  activoDesde: number;
}

/** Lo que el motor encola: una por disparador y conversación (y clave). */
export interface Disparo {
  disparador: DisparadorMotor;
  conversacionId: number;
  clave: string;
  detalle: string;
}

/** Un mensaje del cliente, como lo entrega el sincronizador (`MensajesEntrantes`). `en` en ms epoch. */
export interface MensajeEntrante {
  id: number;
  en: number;
  texto: string;
}

/**
 * Los disparos que producen unos mensajes nuevos del cliente en una conversación. Solo los disparadores por
 * mensaje, de esa línea, y solo mensajes posteriores a `activoDesde` y de las últimas {@link FRESCURA_MENSAJE_MS}
 * (lo que el CRM relee al arrancar no dispara otra vez: además, la clave lo hace idempotente). Con «una vez», la
 * clave es `una` (el primero que coincida); si no, `m:<id del mensaje>`. El texto NO sale de aquí: solo la palabra.
 */
export function disparosPorMensajes(
  disparadores: readonly DisparadorMotor[],
  lectura: { conversacionId: number; bandejaId: number; mensajes: readonly MensajeEntrante[] },
  ahora: number,
): Disparo[] {
  const disparos: Disparo[] = [];
  for (const d of disparadores) {
    if (d.condicion !== 'mensaje' || !miraLinea(d.lineas, lectura.bandejaId)) continue;
    for (const m of [...lectura.mensajes].sort((a, b) => a.id - b.id)) {
      if (m.en < d.activoDesde || ahora - m.en > FRESCURA_MENSAJE_MS) continue;
      const halladas = coincideMensaje(m.texto, d);
      if (!halladas) continue;
      disparos.push({ disparador: d, conversacionId: lectura.conversacionId, clave: d.unaVez ? 'una' : `m:${m.id}`, detalle: detalleCondicion(d, halladas) });
      if (d.unaVez) break;
    }
  }
  return disparos;
}

/** Lo que el motor sabe de una conversación (del sincronizador) y de su lead (de la base). Tiempos en ms epoch. */
export interface ConversacionCondicion {
  id: number;
  bandejaId: number;
  estado: string;
  creadaEn: number;
  ultimaActividad: number;
  ultimoEntrante: number | null;
  ultimoNegocio: number | null;
  /** Llegó por un anuncio de Meta. */
  anuncio: boolean;
  /** Del lead de la conversación, si tiene: su temperatura y su canal. */
  lead: { nivel: NivelLead | null; canal: string | null } | null;
}

const ABIERTA = new Set(['open', 'pending']);

/**
 * ¿La conversación cumple el disparador por condición? Devuelve la clave y el detalle, o `null`. Reglas:
 * - solo conversaciones abiertas o pendientes, de las líneas del disparador;
 * - nada de antes de `activoDesde` (al crearlo no se dispara sobre todo lo que ya existía);
 * - `sin_respuesta`: el último mensaje público es del negocio, es posterior a `activoDesde` y lleva al menos
 *   `horas` sin respuesta. Con «una vez», clave `una`; si no, `s:<ese mensaje>` (una vez por cada espera);
 * - `sin_atender`: al revés: el último mensaje público es del cliente (nadie del negocio, ni la IA, le contestó
 *   después), es posterior a `activoDesde` y lleva al menos `horas` esperando. Clave `una` o `a:<ese mensaje>`;
 * - `temperatura`: el lead tiene ese nivel y la conversación se movió después de `activoDesde`;
 * - `origen`: la conversación es nueva (después de `activoDesde`) y llegó por un anuncio o por ese canal.
 */
export function cumpleCondicion(d: DisparadorMotor, c: ConversacionCondicion, ahora: number): { clave: string; detalle: string } | null {
  // «En una etapa» mira personas, no conversaciones: va por {@link estanciaQueVence}.
  // Las de fecha u hora miran personas a una hora: van por la corrida del motor.
  if (d.condicion === 'mensaje' || d.condicion === 'en_etapa' || esProgramada(d.condicion)) return null;
  if (!ABIERTA.has(c.estado) || !miraLinea(d.lineas, c.bandejaId)) return null;
  const detalle = detalleCondicion(d);
  switch (d.condicion) {
    case 'sin_respuesta': {
      if (c.ultimoNegocio === null || d.horas === null) return null;
      if (c.ultimoNegocio < d.activoDesde) return null;
      if (c.ultimoEntrante !== null && c.ultimoEntrante >= c.ultimoNegocio) return null;
      if (ahora - c.ultimoNegocio < d.horas * 3_600_000) return null;
      return { clave: d.unaVez ? 'una' : `s:${c.ultimoNegocio}`, detalle };
    }
    case 'sin_atender': {
      if (c.ultimoEntrante === null || d.horas === null) return null;
      if (c.ultimoEntrante < d.activoDesde) return null;
      if (c.ultimoNegocio !== null && c.ultimoNegocio >= c.ultimoEntrante) return null;
      if (ahora - c.ultimoEntrante < d.horas * 3_600_000) return null;
      return { clave: d.unaVez ? 'una' : `a:${c.ultimoEntrante}`, detalle };
    }
    case 'temperatura':
      if (!c.lead || c.lead.nivel !== d.temperatura || c.ultimaActividad < d.activoDesde) return null;
      return { clave: 'una', detalle };
    case 'origen': {
      if (c.creadaEn < d.activoDesde) return null;
      const cumple = d.origen === 'anuncio' ? c.anuncio : c.lead !== null && c.lead.canal === d.origen;
      return cumple ? { clave: 'una', detalle } : null;
    }
  }
}

//****  «Lleva un tiempo en una etapa»  ****//

/** Cuántas estancias nuevas se programan por vuelta, como mucho (las demás, en la vuelta siguiente). */
export const TOPE_ESTANCIAS_POR_VUELTA = 200;

/** Dónde está una persona: su etapa y desde cuándo (`pipeline_posiciones.movido_en`, ms epoch). */
export interface PosicionEtapa {
  tipo: 'lead' | 'cliente';
  personaId: string;
  etapaId: string;
  movidoEn: number;
}

/** Lo que se programa para una estancia: la clave (una por persona y entrada), el detalle y cuándo vence. */
export interface Estancia {
  clave: string;
  detalle: string;
  /** ms epoch: entrada + plazo. */
  venceEn: number;
}

/** Una estancia = la persona y el momento exacto en que entró a la etapa. */
export function claveEstancia(p: Pick<PosicionEtapa, 'tipo' | 'personaId' | 'movidoEn'>): string {
  return `e:${p.tipo === 'lead' ? 'l' : 'p'}:${p.personaId.toLowerCase()}:${p.movidoEn}`;
}

/**
 * ¿Esta estancia se programa para este disparador? Solo si la persona está en la etapa que mira y entró a ella desde
 * que el disparador está activo (al crearlo o reactivarlo no actúa sobre quien ya estaba). Se programa en cuanto se ve,
 * aunque falte para vencer: así queda «pendiente» en el registro y se cancela si sale antes.
 */
export function estanciaQueVence(d: DisparadorMotor, p: PosicionEtapa, etapaNombre?: string | null): Estancia | null {
  if (d.condicion !== 'en_etapa' || d.etapaCondicionId === null || d.horas === null) return null;
  if (p.etapaId.toLowerCase() !== d.etapaCondicionId.toLowerCase()) return null;
  if (p.movidoEn < d.activoDesde) return null;
  return { clave: claveEstancia(p), detalle: detalleCondicion(d, undefined, etapaNombre), venceEn: p.movidoEn + d.horas * 3_600_000 };
}

/**
 * Justo antes de ejecutar (y en cada vuelta mientras está pendiente): por qué ya no se hace, o `null` si sigue en pie.
 * - la persona ya no está en esa etapa, o salió y volvió a entrar (es otra estancia, con su propio plazo);
 * - su conversación tiene la etiqueta de excepción (solo se mira si se conoce: `etiquetas` en `null`, no se sabe).
 */
export function motivoParaNoEjecutar(
  esperado: { etapaId: string; etapaDesde: number; salvoEtiqueta: string | null },
  actual: Pick<PosicionEtapa, 'etapaId' | 'movidoEn'> | null,
  etiquetas: readonly string[] | null,
): string | null {
  if (!actual || actual.etapaId.toLowerCase() !== esperado.etapaId.toLowerCase() || actual.movidoEn !== esperado.etapaDesde) {
    return 'Salió de la etapa antes de cumplir el plazo: se canceló.';
  }
  if (esperado.salvoEtiqueta && etiquetas?.includes(esperado.salvoEtiqueta)) {
    return `Tiene la etiqueta «${esperado.salvoEtiqueta}»: se canceló.`;
  }
  return null;
}

//****  Acciones en orden, condiciones de «y además» y aviso a otro sistema  ****//

/** Una acción como se guarda en `disparadores.acciones` / `acciones_si_no` (174). La clave del aviso, cifrada. */
export interface AccionGuardada {
  tipo: AccionDisparador;
  pipelineId?: string | null;
  etapaId?: string | null;
  etiqueta?: string | null;
  equipoId?: number | null;
  equipoNombre?: string | null;
  nota?: string | null;
  url?: string | null;
  campos?: CampoWebhookDisparador[];
  secretoCifrado?: string | null;
  /** `plantilla`: el mensaje automático (campaña de tipo `automatico`) y su nombre al elegirlo. */
  campanaId?: string | null;
  campanaNombre?: string | null;
  /** `asignar` y `tarea` de una persona: la persona del CRM y su nombre al elegirla. */
  usuarioId?: string | null;
  usuarioNombre?: string | null;
  /** `asignar` a quien menos leads tenga de un equipo del CRM, y su nombre al elegirlo. */
  equipoCrmId?: string | null;
  equipoCrmNombre?: string | null;
  /** `tarea`: qué hay que hacer, en cuántos días y de quién es. */
  titulo?: string | null;
  dias?: number | null;
  responsable?: ResponsableTareaRegla | null;
  /** `cambiar_dato`: el dato (de la lista blanca) y su valor (o la etiqueta que se quita). */
  campo?: CampoDatoRegla | null;
  valor?: string | null;
}

/** Las columnas de una regla de fecha u hora (194). */
export interface ColumnasProgramada {
  condicion: CondicionDisparador;
  programada_para: Date | string | null;
  frecuencia: FrecuenciaRegla | null;
  dia_semana: number | null;
  dia_mes: number | null;
  hora_programada: string | null;
  tope_corrida: number | null;
}

/** Cuándo llega la hora de una regla, desde sus columnas; `null` si no es de fecha u hora. */
export function programacionDeFila(f: ColumnasProgramada): ProgramacionRegla | null {
  if (!esProgramada(f.condicion) || !f.hora_programada) return null;
  return {
    fecha: f.condicion === 'fecha_hora' && f.programada_para ? hoyColombia(new Date(f.programada_para)) : null,
    hora: f.hora_programada,
    frecuencia: f.condicion === 'recurrente' ? f.frecuencia : null,
    diaSemana: f.dia_semana === null ? null : Number(f.dia_semana),
    diaMes: f.dia_mes === null ? null : Number(f.dia_mes),
    tope: Number(f.tope_corrida ?? TOPE_CORRIDA_POR_DEFECTO),
  };
}

/** Las columnas que se guardan de una regla de fecha u hora (todas `null` si no lo es). */
export function columnasDeProgramacion(p: ProgramacionRegla | null): {
  programadaPara: string | null;
  frecuencia: FrecuenciaRegla | null;
  diaSemana: number | null;
  diaMes: number | null;
  hora: string | null;
  tope: number | null;
} {
  if (!p) return { programadaPara: null, frecuencia: null, diaSemana: null, diaMes: null, hora: null, tope: null };
  return {
    programadaPara: p.fecha ? new Date(instanteDeFecha(p.fecha, p.hora)).toISOString() : null,
    frecuencia: p.frecuencia,
    diaSemana: p.diaSemana,
    diaMes: p.diaMes,
    hora: p.hora,
    tope: p.tope,
  };
}

/** Si una corrida que se pasó (el CRM estaba apagado) llega más tarde que esto, no se hace: espera la siguiente. */
export const GRACIA_CORRIDA_MS = 6 * 3_600_000;

/**
 * El orden de una corrida: primero quien esta regla nunca tocó, después quien tocó hace más tiempo; a igualdad, quien
 * lleva más tiempo en su etapa. Así el tope no deja siempre por fuera a las mismas personas.
 */
export function ordenCorrida<T extends { movidoEn: number; ultimaVez: number | null }>(personas: readonly T[]): T[] {
  return [...personas].sort((a, b) => {
    const ua = a.ultimaVez ?? -Infinity;
    const ub = b.ultimaVez ?? -Infinity;
    if (ua !== ub) return ua < ub ? -1 : 1;
    return a.movidoEn - b.movidoEn;
  });
}

/** Las columnas de siempre de un disparador: su única acción antes de la 174 (y la primera, después). */
export interface ColumnasAccionSuelta {
  accion: AccionDisparador;
  pipeline_id: string | null;
  etapa_id: string | null;
  etiqueta: string | null;
  equipo_chatwoot_id: number | null;
  equipo_nombre: string | null;
  nota: string | null;
}

/** JSON de PostgreSQL: un valor (pg, PGlite) o su texto. */
function json(valor: unknown): unknown {
  if (typeof valor === 'string') {
    try {
      return JSON.parse(valor);
    } catch {
      return null;
    }
  }
  return valor;
}

/** Las acciones guardadas en orden. Si la lista está vacía (un disparador de antes de la 174), la única de siempre. */
export function accionesGuardadas(lista: unknown, suelta?: ColumnasAccionSuelta | null): AccionGuardada[] {
  const valor = json(lista);
  if (Array.isArray(valor) && valor.length > 0) return valor.filter((a): a is AccionGuardada => Boolean(a) && typeof a === 'object' && typeof (a as AccionGuardada).tipo === 'string');
  if (!suelta) return [];
  return [
    {
      tipo: suelta.accion,
      pipelineId: suelta.pipeline_id,
      etapaId: suelta.etapa_id,
      etiqueta: suelta.etiqueta,
      equipoId: suelta.equipo_chatwoot_id === null ? null : Number(suelta.equipo_chatwoot_id),
      equipoNombre: suelta.equipo_nombre,
      nota: suelta.nota,
    },
  ];
}

export function condicionesGuardadas(lista: unknown): CondicionExtraValidada[] {
  const valor = json(lista);
  if (!Array.isArray(valor)) return [];
  return valor
    .filter((c): c is Record<string, unknown> => Boolean(c) && typeof c === 'object')
    .map(c => ({
      tipo: c['tipo'] as CondicionExtraValidada['tipo'],
      etapaId: typeof c['etapaId'] === 'string' ? c['etapaId'] : null,
      etiqueta: typeof c['etiqueta'] === 'string' ? c['etiqueta'] : null,
      temperatura: typeof c['temperatura'] === 'string' ? (c['temperatura'] as NivelLead) : null,
    }));
}

export function pasosGuardados(lista: unknown): PasoEjecucionVista[] {
  const valor = json(lista);
  return Array.isArray(valor) ? (valor as PasoEjecucionVista[]) : [];
}

/**
 * Qué rama toca: la ya fijada (un reintento no cambia de rama); si no hay condiciones o se cumplen, `si`; si no, `si_no`
 * cuando hay algo que hacer en ese caso, y `null` (no se hace nada) cuando no.
 */
export function ramaQueToca(
  fijada: RamaDisparador | null,
  condiciones: readonly CondicionExtraValidada[],
  combinar: CombinarCondiciones,
  hechos: HechosCondicion | null,
  haySiNo: boolean,
): RamaDisparador | null {
  if (fijada) return fijada;
  if (condiciones.length === 0 || (hechos !== null && cumplenCondiciones(condiciones, combinar, hechos))) return 'si';
  return haySiNo ? 'si_no' : null;
}

/** Lo que el motor sabe al avisar a otro sistema. Solo identificadores y datos de gestión. */
export interface HechosAviso {
  ejecucionId: string;
  disparadorId: string;
  disparadorNombre: string;
  rama: RamaDisparador;
  paso: number;
  /** ISO: cuándo se cumplió el disparador. */
  ocurridoEn: string;
  conversacionId: number | null;
  persona: { tipo: 'lead' | 'cliente'; id: string } | null;
  etapa: { pipelineId: string; etapaId: string } | null;
  lineaId: number | null;
  temperatura: NivelLead | null;
}

/**
 * El cuerpo del aviso a otro sistema: siempre el disparador y la ejecución; además, SOLO los campos que el negocio eligió
 * de {@link CAMPOS_WEBHOOK_DISPARADOR} (y solo si se conocen). Nunca textos, nombres, teléfonos, palabras ni etiquetas.
 */
export function cuerpoAvisoDisparador(campos: readonly CampoWebhookDisparador[], h: HechosAviso): Record<string, unknown> {
  const cuerpo: Record<string, unknown> = {
    evento: 'disparador',
    id: h.ejecucionId,
    paso: h.paso,
    rama: h.rama,
    ocurridoEn: h.ocurridoEn,
    disparador: { id: h.disparadorId, nombre: h.disparadorNombre },
  };
  for (const campo of campos) {
    switch (campo) {
      case 'conversacion':
        if (h.conversacionId !== null) cuerpo['conversacion'] = { id: h.conversacionId };
        break;
      case 'persona':
        if (h.persona) cuerpo['persona'] = { tipo: h.persona.tipo, id: h.persona.id };
        break;
      case 'etapa':
        if (h.etapa) cuerpo['etapa'] = { pipelineId: h.etapa.pipelineId, etapaId: h.etapa.etapaId };
        break;
      case 'linea':
        if (h.lineaId !== null) cuerpo['linea'] = { id: h.lineaId };
        break;
      case 'temperatura':
        if (h.temperatura) cuerpo['temperatura'] = h.temperatura;
        break;
    }
  }
  return cuerpo;
}
