import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { PeticionContextoAgente } from '../comun/contratos';
import { BaseDatos } from '../nucleo/base-datos';
import { Configuracion } from '../nucleo/configuracion';
import { festivosDePersonas, horarioChatPersonas } from '../motor/negocio';
import { enZonaNegocio, fueraDelHorarioPublicado, margenMinimoMin } from '../motor/agenda-tiempo';
import { operacionNegocio } from '../nucleo/operacion-negocio';
import {
  CLAVE_PIDE_DATOS_IA,
  ETIQUETA_AGENDA_ASESORA,
  ETIQUETA_IA_AGENDANDO,
  FLAG_ESPERA_CONFIRMAR,
  FLAG_APARTADA,
  FLAG_IA_PIDE_DATOS,
  ofrecidasDeFlags,
  PREFIJO_OFRECIDA,
  PREFIJO_PIDE_CONFIRMAR,
  reservaDeFlags,
  TEXTO_SEGUIMIENTO_OFERTA,
  flagsDeOfrecidas,
  textoOfrecer,
  tresOpciones,
  TEXTO_SEGUIMIENTO_OFERTA_VENCIDA,
  textoSeguimientoDatos,
  textoSeguimientoResumen,
} from '../motor/agenda-ia';
import { FLAG_OFRECIO_AGENDAR, PREFIJO_PREGUNTA_AGENDA } from '../motor/reglas';
import type { ParteDelPerfilAgendaIa } from '../comun/contratos';
import { memoriaDeFlags } from '../motor/memoria';
import { HORAS_AGENDA_VIGENTE } from './casos-turno';
import { ETIQUETA_IA_APAGADA, ETIQUETAS_DEL_AGENTE, PREFIJO_INTERES } from './decidir';
import { interesReciente, textoSeguimientoConInteres } from '../cerebro/como-asesoras';
import { nombreDelManualPorId } from '../conocimiento/manual';
import { PUERTO_CHATWOOT, PUERTO_CRM, type PuertoChatwoot, type PuertoCrm } from './puertos';
import type { EstadoChatwoot } from './relectura';

/**
 * («Seguimiento si no responde»). Medido: 4 de cada 10 clientes
 * no volvían a escribir tras la primera respuesta de la IA. Si el cliente no contesta a la última respuesta de la IA,
 * se le escribe UNA sola vez por conversación:
 * - entre DESDE_HORAS y HASTA_HORAS después de esa respuesta Y del mensaje del cliente que la originó (dentro de la
 *   ventana de 24 h de WhatsApp, que cuenta desde su último mensaje);
 * - solo en horario de chat con personas (HORARIO_CHAT_PERSONAS y los festivos del CRM, hora del negocio);
 * - solo en las bandejas de AGENTE_SEGUIMIENTO_BANDEJAS (por defecto la bandeja principal);
 * - solo si la conversación sigue con la IA (`bot` aquí y `pending` en Chatwoot), sin etiquetas de traspaso, agenda,
 *   pago, baja o `ia-apagada`, y el último mensaje REAL (sin notas privadas ni actividades) es de la IA;
 * - nunca si algún turno de la sesión (desde que una persona se la devolvió, o las últimas HORAS_AGENDA_VIGENTE) tuvo
 *   riesgo, salud, embarazo, rechazo, baja, queja, contenido sexual, agenda, cita, pago, datos, traspaso, inglés
 *   o aviso al equipo (`turnoPermiteSeguimiento`), ni si su memoria dice que dijo que no (`n:1`);
 * - nunca con el corte del CRM (global, de cuenta o de canal) activo: entonces no se envía ni se deja fila.
 * `sombra` registra a quién se le escribiría (fila `sombra`) sin enviar nada; `encendido` envía. Un fallo nunca reintenta
 * en bucle: la fila se escribe antes de enviar (`omitido` si Chatwoot ya no lo permite). Vuelta atrás: AGENTE_SEGUIMIENTO=
 * apagado y recrear el contenedor del agente.
 */
export const TEXTO_SEGUIMIENTO = '¿Pudiste ver la información? Si quieres, te cuento cómo es la asesoría 💕';
/**
 * (B): el aviso de la lista de espera. No promete el cupo (puede ocupárselo otra persona): invita a ver los horarios.
 * Sin días ni horas: lo que hay se lo da la herramienta de horarios cuando ella responda.
 */
export function textoAvisoListaEspera(servicio: string | null): string {
  return servicio
    ? `Te escribo porque se pudo abrir un espacio para tu asesoría de ${servicio} 🌸 Si te interesa, dime y te muestro los horarios disponibles.`
    : 'Te escribo porque se pudo abrir un espacio para tu asesoría 🌸 Si te interesa, dime y te muestro los horarios disponibles.';
}
export const DESDE_HORAS = 3;
export const HASTA_HORAS = 22;
/*
 * el texto, la espera y hasta cuándo son los de «Inteligencia artificial › Horarios › Seguimiento»,
 * en caliente (`operacionNegocio().seguimiento`); los de arriba son los de siempre (los mismos de `IA_POR_DEFECTO`). La
 * espera publicada manda sobre `AGENTE_SEGUIMIENTO_DESDE_MIN`, que queda de respaldo. Una vez por conversación y
 * el encendido (`AGENTE_SEGUIMIENTO`) siguen en el servidor.
 */
/**
 * desde cuántos minutos sin respuesta se escribe el seguimiento (`AGENTE_SEGUIMIENTO_DESDE_MIN`).
 * Sin la variable, DESDE_HORAS (3 h, como siempre). Las asesoras del negocio retoman a quien no contestó con una mediana de
 * 21 min; el negocio puede acercarlo, nunca por debajo de 30 min ni por encima de 10 h (la ventana de WhatsApp es de 24 h).
 */
export const VARIABLE_DESDE_MIN = 'AGENTE_SEGUIMIENTO_DESDE_MIN';
export const DESDE_MIN_MINIMO = 30;
export const DESDE_MIN_MAXIMO = 600;
/** `AGENTE_SEGUIMIENTO_DESDE_MIN` en minutos. Vacía: 180. Un valor fuera de 30 a 600 hace fallar el arranque (como las bandejas). */
export function desdeMinDeSeguimiento(entorno: Record<string, string | undefined>): number {
  const crudo = (entorno[VARIABLE_DESDE_MIN] ?? '').trim();
  if (!crudo) return DESDE_HORAS * 60;
  const n = Number(crudo);
  if (!/^\d{1,4}$/.test(crudo) || n < DESDE_MIN_MINIMO || n > DESDE_MIN_MAXIMO) {
    throw new Error(`${VARIABLE_DESDE_MIN} debe ser un número de minutos entre ${DESDE_MIN_MINIMO} y ${DESDE_MIN_MAXIMO}, no «${crudo.slice(0, 20)}».`);
  }
  return n;
}
/**
 * (B1): el texto del seguimiento de una candidata: con el servicio del que habló (la marca `interes:` más reciente
 * de su sesión) o, sin él, TEXTO_SEGUIMIENTO. Pura salvo la lectura del manual.
 */
export function textoDeSeguimiento(flags: readonly string[], sesion: readonly { flags: readonly string[] }[]): string {
  const interes = interesReciente([flags, ...sesion.map((t) => t.flags)], PREFIJO_INTERES);
  return textoSeguimientoConInteres(operacionNegocio().seguimiento.texto, interes, nombreDelManualPorId);
}
const CADA_MS = 10 * 60_000;
/** Lecturas de Chatwoot por vuelta (después de filtrar por flags). */
const TOPE_POR_VUELTA = 20;
const CANDIDATAS_MAX = 2000;
/**
 * conversaciones sin bandeja guardada (filas anteriores a la migración 013) que se leen en
 * Chatwoot por vuelta para saber su bandeja. No cuentan para el tope; la bandeja leída se guarda y la siguiente vuelta ya
 * filtra por ella en el SQL.
 */
const SIN_BANDEJA_MAX = 200;
/** El tope de la visibilidad por vuelta (conversaciones de las bandejas permitidas). */
const TOPE_VISIBLES = 50;
/** El filtro de bandeja en el SQL de candidatas: la guardada en la conversación, o NULL (se averigua leyendo Chatwoot). */
const FILTRO_BANDEJA = (n: number) => `(c.inbox_id IS NULL OR c.inbox_id = ANY($${n}::bigint[]))`;
/** Cuánto atrás se leen los mensajes de Chatwoot para saber quién escribió lo último (una página de 20). */
const LECTURA_MS = 48 * 3_600_000;
const PLAZO_LECTURA_MS = 5_000;

/**
 * en la bandeja 6 (línea 304) las asesoras responden desde otra herramienta y Chatwoot no
 * lo ve: el seguimiento le escribiría a quien ya atendió una persona. Por eso, por defecto, solo la 4 (línea 300). La 6
 * entra solo si alguien la pone a mano, cuando esa herramienta deje de responder en el chat. Nunca la 5 de pruebas salvo a mano.
 */
export const VARIABLE_BANDEJAS = 'AGENTE_SEGUIMIENTO_BANDEJAS';
export const BANDEJAS_POR_DEFECTO: ReadonlySet<number> = new Set([4]);

/** `AGENTE_SEGUIMIENTO_BANDEJAS` («4», «4,6»…). Vacía: la 4. Un valor que no es una lista de números hace fallar el arranque. */
export function bandejasDeSeguimiento(entorno: Record<string, string | undefined>): ReadonlySet<number> {
  const crudo = (entorno[VARIABLE_BANDEJAS] ?? '').trim();
  if (!crudo) return BANDEJAS_POR_DEFECTO;
  const partes = crudo.split(',').map((p) => p.trim());
  if (partes.some((p) => !/^\d{1,6}$/.test(p) || Number(p) === 0)) {
    throw new Error(`${VARIABLE_BANDEJAS} debe ser una lista de ids de bandeja separados por comas («4» o «4,6»), no «${crudo.slice(0, 40)}».`);
  }
  return new Set(partes.map(Number));
}

/**
 * Lo que impide el seguimiento en los flags o el motivo de un turno. Medido sobre 172 candidatas: no se usan
 * subcadenas sueltas («agend» casaba con la marca de estado `agenda:nat=…`, que llevan casi todos los turnos; «salud»
 * con `saludo`; «negocio» con `informacion_negocio`). Por palabra entre separadores, sin mirar las marcas descriptivas
 * (`agenda:`, `base:`, `interes:`, `rafaga…`, `nat:`), más unos flags exactos de agenda y de rechazo.
 * «ofrecio_agendar» NO impide: es justo donde conviene el seguimiento.
 * (auditoría): también `pagos*`, `datos`, `cita`, `personas`, todo `agenda_*` (`agenda_ia:apagada` incluido:
 * solo sale en un paso de la agenda, medido 59 de 59), el inglés (`idioma:` distinto de `es`: el texto es en español) y la
 * memoria que dice que dijo que no o se despidió (`agenda:nat=…n:1`).
 */
export const PALABRAS_QUE_IMPIDEN =
  /(^|[_:-])(riesgo|urgencia|urgente|salud|medicamento|embarazo|rechazo|baja|queja|sexual|apagada|fuera|traspaso|persona|personas|escalado|aviso|despedida|realiza|alcance|pago|pagos|abono|consentimiento|datos|cita|citas)($|[_:-])/;
export const FLAGS_EXACTOS_QUE_IMPIDEN: ReadonlySet<string> = new Set(['agenda', 'agenda_en_curso', 'cita_sin_reserva', 'agendar_completo', 'datos_personales']);
/** Flags que casan con una palabra de arriba pero no impiden: el horario o la dirección del negocio dichos por código y el
 * indicio de menor (solo cuenta para el paso a personas). */
const FLAGS_QUE_NO_IMPIDEN: ReadonlySet<string> = new Set(['datos_negocio_por_codigo']);
const MARCAS_DESCRIPTIVAS = /^(agenda:|base:|interes:|rafaga|nat:|modo:|idioma:|anuncio)/;
const MOTIVOS_QUE_IMPIDEN = /^(agendar|agenda|riesgo|urgen|salud|rechaz|baja|queja|pago|abono|persona|traspaso|sexual|embaraz|gestion_cita)/;

/**
 * ¿Está ahora en horario de chat con personas? (hora del negocio). El horario del negocio publicado
 * («Agenda › Lo que agenda la IA»; sin cargar, el de siempre: sábado hasta la 1:00 p. m.), con los festivos nacionales y
 * los del negocio. Pura salvo la operación vigente.
 */
export function enHorarioDeSeguimiento(ahora: Date): boolean {
  const hoy = enZonaNegocio(ahora);
  return fueraDelHorarioPublicado(hoy.fecha, hoy.minutos, ahora, festivosDePersonas(), horarioChatPersonas()) === null;
}

/** ¿Los flags y el motivo de un turno permiten el seguimiento? Pura. */
export function turnoPermiteSeguimiento(flags: readonly string[], motivo: string | null): boolean {
  if (motivo) {
    const m = motivo.toLowerCase();
    if (MOTIVOS_QUE_IMPIDEN.test(m) || (!FLAGS_QUE_NO_IMPIDEN.has(m) && PALABRAS_QUE_IMPIDEN.test(m))) return false;
  }
  // La memoria de la naturalidad: dijo que no o se despidió (no se le vuelve a ofrecer agendar).
  if (memoriaDeFlags(flags.map(String))?.n) return false;
  for (const crudo of flags) {
    const f = String(crudo).toLowerCase();
    if (FLAGS_QUE_NO_IMPIDEN.has(f)) continue;
    if (FLAGS_EXACTOS_QUE_IMPIDEN.has(f) || f.startsWith('agenda_')) return false;
    if (f.startsWith('idioma:') && f !== 'idioma:es') return false;
    if (MARCAS_DESCRIPTIVAS.test(f)) continue;
    if (PALABRAS_QUE_IMPIDEN.test(f)) return false;
  }
  return true;
}

/*
 * ─── seguimiento de la agenda ─────────────────────────────────────────────────────
 * Medido el 10–: la IA ofreció horarios en 32 conversaciones y 16 no respondieron; no las toca (cualquier flag
 * de agenda lo impide). Este seguimiento es para ellas: la IA quedó esperando tras la oferta de horarios, la petición de los
 * datos o el resumen de confirmación. Mismas exclusiones de seguridad que, salvo las de la propia agenda.
 */
/** Desde cuándo y hasta cuándo, en minutos tras la última respuesta de la IA (dentro de la ventana de 24 h y de la reserva). */
export const AGENDA_DESDE_MIN = 120;
export const AGENDA_HASTA_MIN = 20 * 60;
/** Lo que en un turno de la agenda no impide su seguimiento (la propia agenda). */
const DE_LA_AGENDA = /^(agenda|agenda_|cita_sin_reserva$|agenda_perfil|ofrecio_agendar$)/;
/** ¿Los flags y el motivo de un turno permiten el seguimiento de la agenda? Como turnoPermiteSeguimiento, sin la agenda. Pura. */
export function turnoPermiteSeguimientoAgenda(flags: readonly string[], motivo: string | null): boolean {
  if (motivo && motivo !== 'agendar') {
    const m = motivo.toLowerCase();
    if (MOTIVOS_QUE_IMPIDEN.test(m) || (!FLAGS_QUE_NO_IMPIDEN.has(m) && PALABRAS_QUE_IMPIDEN.test(m))) return false;
  }
  if (memoriaDeFlags(flags.map(String))?.n) return false;
  for (const crudo of flags) {
    const f = String(crudo).toLowerCase();
    if (FLAGS_QUE_NO_IMPIDEN.has(f) || DE_LA_AGENDA.test(f)) continue;
    if (f.startsWith('idioma:') && f !== 'idioma:es') return false;
    if (MARCAS_DESCRIPTIVAS.test(f)) continue;
    if (FLAGS_EXACTOS_QUE_IMPIDEN.has(f) || PALABRAS_QUE_IMPIDEN.test(f)) return false;
  }
  return true;
}
export type EtapaAgenda = 'resumen' | 'datos' | 'oferta' | 'espera';
/** La etapa de la agenda en que la IA quedó esperando (por los flags de su última respuesta), o `null`. Pura. */
export function etapaDeAgenda(flags: readonly string[]): EtapaAgenda | null {
  // «déjame pensarlo» / «después te confirmo» tras el resumen también es una espera.
  if (flags.includes(FLAG_ESPERA_CONFIRMAR)) return 'espera';
  if (flags.some((f) => f.startsWith(PREFIJO_PIDE_CONFIRMAR))) return 'resumen';
  if (flags.includes(FLAG_IA_PIDE_DATOS)) return 'datos';
  if (flags.some((f) => f.startsWith(PREFIJO_OFRECIDA))) return 'oferta';
  return null;
}
/**
 * El texto del seguimiento de la agenda (o `null` si ya no tiene sentido: la reserva del resumen ya pasó o está a menos
 * de 2 h). `sesion`: los flags de los turnos de la sesión, del más nuevo al más viejo (para la reserva de la etapa de datos).
 */
export function textoSeguimientoAgenda(
  etapa: EtapaAgenda,
  flags: readonly string[],
  sesion: readonly (readonly string[])[],
  ahora: Date,
  /** cuándo se apartó la reserva (ms), si se sabe. Pasada la caducidad, se ofrecen otros espacios. */
  apartadaEnMs: number | null = null,
): string | null {
  const vigente = (inicio: string) => Date.parse(inicio) >= ahora.getTime() + margenMinimoMin() * 60_000;
  // Con una hora de margen: a punto de caducar ya no se dice «sigue separado».
  const caducada = apartadaEnMs !== null && ahora.getTime() - apartadaEnMs > (operacionNegocio().caducidadHoras - 1) * 3_600_000;
  if (etapa === 'resumen' || etapa === 'espera') {
    const inicio =
      etapa === 'resumen' ? flags.find((f) => f.startsWith(PREFIJO_PIDE_CONFIRMAR))!.slice(PREFIJO_PIDE_CONFIRMAR.length) : (reservaDeFlags([...flags, FLAG_APARTADA])?.inicio ?? null);
    if (!inicio) return null;
    // con la cita a menos de 2 h o ya pasada, el cliente no queda en silencio: la oferta de
    // franjas nuevas, como con la reserva caducada (vueltaAgenda la arma con el calendario; sin él, el texto genérico).
    if (!vigente(inicio)) return TEXTO_SEGUIMIENTO_OFERTA_VENCIDA;
    return caducada ? TEXTO_SEGUIMIENTO_OFERTA_VENCIDA : textoSeguimientoResumen(inicio, ahora);
  }
  if (etapa === 'datos') {
    const apartada = sesion.find((f) => f.includes(FLAG_APARTADA));
    const reserva = apartada ? reservaDeFlags(apartada) : null;
    // la reserva a menos de 2 h o pasada: también la oferta de franjas nuevas.
    if ((reserva && !vigente(reserva.inicio)) || caducada) return TEXTO_SEGUIMIENTO_OFERTA_VENCIDA;
    const pregunta = flags.find((f) => f.startsWith(`${PREFIJO_PREGUNTA_AGENDA}${CLAVE_PIDE_DATOS_IA}:`));
    const faltan = (pregunta?.split(':').at(-1)?.split('+') ?? []).filter((p): p is ParteDelPerfilAgendaIa => ['nombre', 'documento', 'fecha', 'correo'].includes(p));
    return textoSeguimientoDatos(reserva?.inicio ?? null, faltan, ahora);
  }
  return ofrecidasDeFlags(flags).some(vigente) ? TEXTO_SEGUIMIENTO_OFERTA : TEXTO_SEGUIMIENTO_OFERTA_VENCIDA;
}

/** Un turno de la sesión, con lo que mira el filtro. */
export interface TurnoDeSesion {
  flags: readonly string[];
  motivo: string | null;
  escalar: boolean;
  estado: string;
}

/**
 * ¿Permite la sesión entera el seguimiento? (todos sus turnos, no solo el último: tras un turno de riesgo, de agenda o
 * de salud y otro neutro, no se escribe). Un turno que pasó a personas, o que se cerró `incierto` o `fallido` (también
 * pasan a personas), lo impide. Pura.
 */
export function sesionPermiteSeguimiento(sesion: readonly TurnoDeSesion[]): boolean {
  return sesion.every((t) => !t.escalar && !['escalado', 'incierto', 'fallido'].includes(t.estado) && turnoPermiteSeguimiento(t.flags ?? [], t.motivo));
}

/** Etiquetas de Chatwoot de un traspaso, una marca para el equipo, una cita, un pago o una baja. */
const ETIQUETAS_QUE_IMPIDEN: ReadonlySet<string> = new Set<string>([
  ...ETIQUETAS_DEL_AGENTE,
  ETIQUETA_IA_APAGADA,
  // backend: vigilancia de traspasos sin respuesta (`regla-traspasos.ts`) y la cita agendada del CRM.
  'sin-respuesta',
  'cita-agendada',
  'recordatorio-cita',
  'seguimiento',
  'no-contactar',
]);

/** ¿Impide esta etiqueta el seguimiento? Las de arriba, cualquier «baja» y el resultado del evento «Schedule» de Meta (`capi_*`,: agendó). Pura. */
export function etiquetaImpideSeguimiento(etiqueta: string): boolean {
  const e = etiqueta.trim().toLowerCase();
  return ETIQUETAS_QUE_IMPIDEN.has(e) || /baja/.test(e) || e.startsWith('capi_');
}

/** horas de espera antes de hacer visible la agenda, y tras el seguimiento si lo hubo. */
export const VISIBLE_TRAS_HORAS = 6;
export const VISIBLE_TRAS_SEGUIMIENTO_HORAS = 3;
/** el turno de un seguimiento con la reserva caducada corta la agenda vieja (sin PIDE_CONFIRMAR). */
// sin el día ni la hora viejos (`agenda:dia=` vacío): un «sí» no vuelve a apartar la hora caducada.
const FLAGS_TURNO_VENCIDA = ['agenda', 'agenda_ia:agendando', 'agenda_ia:sin_reserva', 'agenda_ia:seguimiento', 'agenda:dia=', 'agenda:hora='];
/** Los flags del turno que deja el seguimiento de la espera (es el resumen: el «sí» siguiente confirma). */
const FLAGS_SEGUIMIENTO_RESUMEN = ['agenda', 'agenda_en_curso', 'agenda_ia:agendando', 'agenda_ia:pide_confirmar', 'agenda_pregunta:confirmar_ia', 'agenda_ia:seguimiento'];
/** La nota para la asesora cuando la agenda se hace visible (sin valores personales). Pura. */
export function notaAgendaEsperando(etapa: EtapaAgenda | null, flags: readonly string[]): string {
  const que = { oferta: 'le ofreció horarios', datos: 'le apartó un cupo y le pidió sus datos', resumen: 'le pidió confirmar la cita', espera: 'le apartó un cupo y el cliente dijo que lo pensaba' }[etapa ?? 'oferta'];
  const reserva = flags.find((f) => f.startsWith('agenda_ia:reserva='))?.slice('agenda_ia:reserva='.length);
  return `La IA ${que} y el cliente no ha respondido${reserva ? ` (reserva ${reserva} en la Agenda de la IA; caduca a las ${operacionNegocio().caducidadHoras} h de apartada)` : ''}. Escríbele por este chat para terminar de agendar o libera la reserva en el panel.`;
}

/** Punto 8: la etiqueta de la agenda en curso no impide el seguimiento de la agenda. */
const ETIQUETAS_DE_LA_AGENDA: ReadonlySet<string> = new Set([ETIQUETA_IA_AGENDANDO]);

interface Candidata {
  conversacion: string;
  /** ¿la conversación tiene la bandeja guardada (y por eso ya pasó el filtro del SQL)? */
  conBandeja?: boolean;
  flags: string[];
  motivo: string | null;
  /** Todos los turnos de la sesión (el último incluido). */
  sesion: TurnoDeSesion[];
}

/** Lo que dice la relectura: por qué no escribir (o `null`) y, si se puede, con qué se pregunta el corte al CRM. */
interface Relectura {
  motivo: string | null;
  peticion?: PeticionContextoAgente;
}

type Objeto = Record<string, unknown>;
const objeto = (valor: unknown): Objeto | null => (valor && typeof valor === 'object' && !Array.isArray(valor) ? (valor as Objeto) : null);
const texto = (valor: unknown): string | null => (valor === null || valor === undefined || String(valor).trim() === '' ? null : String(valor).trim());

/**
 * el tope de una vuelta cuenta SOLO las conversaciones de las bandejas permitidas. Las que no
 * tienen la bandeja guardada (filas anteriores a la migración 013) se leen en Chatwoot hasta SIN_BANDEJA_MAX por vuelta, y
 * las que resultan de otra bandeja no ocupan puesto.
 */
class TopeDeVuelta {
  private atendidas = 0;
  private sinGuardar = 0;
  constructor(private readonly maximo: number) {}
  get lleno(): boolean {
    return this.atendidas >= this.maximo;
  }
  /** ¿Se puede leer esta candidata? Las sin bandeja guardada, solo hasta SIN_BANDEJA_MAX lecturas que no cuentan. */
  puedeLeer(conBandeja: boolean): boolean {
    return conBandeja || this.sinGuardar < SIN_BANDEJA_MAX;
  }
  /** Una de otra bandeja (o sin respuesta de Chatwoot): no ocupa puesto. */
  sinBandeja(conBandeja: boolean): void {
    if (!conBandeja) this.sinGuardar++;
  }
  /** Una de una bandeja permitida: ocupa puesto. */
  contar(conBandeja: boolean): void {
    void conBandeja;
    this.atendidas++;
  }
}

@Injectable()
export class Seguimiento implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Seguimiento');
  private reloj: NodeJS.Timeout | null = null;
  private enCurso = false;
  /** Las bandejas donde se hace el seguimiento (AGENTE_SEGUIMIENTO_BANDEJAS; en pruebas, `seguimientoBandejas` de la configuración). */
  readonly bandejas: ReadonlySet<number>;
  /** desde cuántos minutos sin respuesta (AGENTE_SEGUIMIENTO_DESDE_MIN; en pruebas, `seguimientoDesdeMin`). */
  readonly desdeMin: number;

  constructor(
    private readonly db: BaseDatos,
    private readonly configuracion: Configuracion,
    @Inject(PUERTO_CHATWOOT) private readonly chatwoot: PuertoChatwoot,
    @Inject(PUERTO_CRM) private readonly crm: PuertoCrm,
  ) {
    const dada = (configuracion as unknown as { seguimientoBandejas?: Iterable<number> } | undefined)?.seguimientoBandejas;
    // E2E (08:00): con AGENTE_SEGUIMIENTO=apagado y el de la agenda encendido se ignoraba AGENTE_SEGUIMIENTO_BANDEJAS
    // (solo la 4). Se lee si cualquiera de los tres está activo:, el seguimiento de la agenda o su visibilidad.
    // 195: «panel» también cuenta: el negocio puede encenderlos desde el CRM sin reiniciar.
    const servidores = configuracion as unknown as { seguimientoServidor?: string; seguimientoAgendaServidor?: string } | undefined;
    const alguno =
      (configuracion?.seguimiento ?? 'apagado') !== 'apagado' ||
      (configuracion?.seguimientoAgenda ?? 'apagado') !== 'apagado' ||
      configuracion?.agendaVisible === true ||
      servidores?.seguimientoServidor === 'panel' ||
      servidores?.seguimientoAgendaServidor === 'panel';
    this.bandejas = dada ? new Set(dada) : alguno ? bandejasDeSeguimiento(process.env) : BANDEJAS_POR_DEFECTO;
    const desde = (configuracion as unknown as { seguimientoDesdeMin?: number } | undefined)?.seguimientoDesdeMin;
    this.desdeMin = desde ?? desdeMinDeSeguimiento(process.env);
  }

  /** la espera publicada en «Horarios › Seguimiento» o, sin publicar, la del servidor (`AGENTE_SEGUIMIENTO_DESDE_MIN`). */
  esperaMin(): number {
    return operacionNegocio().seguimiento.esperaMin ?? this.desdeMin;
  }

  onModuleInit(): void {
    const modo = this.configuracion.seguimiento ?? 'apagado';
    const agenda = this.configuracion.seguimientoAgenda ?? 'apagado';
    // la vuelta de la agenda corre siempre (la visibilidad de lo que quedó esperando no depende
    // del seguimiento); el mensaje al cliente, solo con AGENTE_SEGUIMIENTO_AGENDA en sombra o encendido.
    if (this.db) {
      this.log.log(`Agenda que espera: visible a las asesoras tras ${VISIBLE_TRAS_HORAS} h; AGENTE_SEGUIMIENTO_AGENDA=${agenda}.`);
      const vueltaAgenda = () => {
        this.vueltaAgenda().catch((error) => this.log.warn(`La vuelta de seguimiento de la agenda falló: ${String(error)}`));
        // (B): el aviso de la lista de espera (vacío si el negocio no la encendió ni encendió «La IA avisa»).
        void this.vueltaListaEspera();
      };
      setTimeout(vueltaAgenda, 120_000).unref();
      this.relojAgenda = setInterval(vueltaAgenda, CADA_MS);
      this.relojAgenda.unref();
    }
    // 195: con la variable vacía o «panel» lo decide el negocio en el CRM: se programa igual y cada vuelta mira el modo.
    // Solo «apagado» en el servidor (el freno) deja de programarlo.
    const servidor = (this.configuracion as unknown as { seguimientoServidor?: string }).seguimientoServidor;
    if (modo === 'apagado' && (servidor === undefined || servidor === 'apagado')) return;
    this.log.log(
      `Seguimiento (${modo}; servidor ${servidor ?? modo}): una vez por conversación, entre ${this.esperaMin()} min y ${operacionNegocio().seguimiento.hastaHoras} h sin respuesta (lo publicado en «Inteligencia artificial › Comportamiento»), en horario de chat, bandejas ${[...this.bandejas].join(',')}${modo === 'sombra' ? ' (sombra: no se envía nada)' : ''}.`,
    );
    const vuelta = () => {
      this.vuelta().catch((error) => this.log.warn(`La vuelta de seguimiento falló: ${String(error)}`));
    };
    setTimeout(vuelta, 90_000).unref();
    this.reloj = setInterval(vuelta, CADA_MS);
    this.reloj.unref();
  }

  onModuleDestroy(): void {
    if (this.reloj) clearInterval(this.reloj);
    if (this.relojAgenda) clearInterval(this.relojAgenda);
  }

  private relojAgenda: NodeJS.Timeout | null = null;
  private enCursoAgenda = false;

  /**
   * una vuelta del seguimiento de la agenda. Candidatas por la base (la última respuesta de la IA es
   * de la agenda y quedó esperando entre AGENDA_DESDE_MIN y AGENDA_HASTA_MIN), sesión sin riesgo ni salud, relectura
   * de Chatwoot (pending, sin etiqueta de traspaso salvo `ia-agendando`, lo último es de la IA), corte del CRM y envío.
   */
  async vueltaAgenda(ahora: Date = new Date()): Promise<{ sombra: number; enviados: number; omitidos: number; visibles: number }> {
    const resumen = { sombra: 0, enviados: 0, omitidos: 0, visibles: 0 };
    const modo = this.configuracion.seguimientoAgenda ?? 'apagado';
    if (this.enCursoAgenda) return resumen;
    this.enCursoAgenda = true;
    try {
      resumen.visibles = await this.hacerVisibles(ahora);
      if (modo === 'apagado') return resumen;
      const enHorario = enHorarioDeSeguimiento(ahora);
      if (modo === 'encendido' && !enHorario) return resumen;
      const yaTieneFila = modo === 'sombra' ? 'true' : `s.modo <> 'sombra'`;
      const r = await this.db.query<{ conversacion: string; turno: string; flags: unknown; motivo: string | null; sesion: unknown; bandeja: string | null }>(
        `SELECT c.chatwoot_conversacion_id::text AS conversacion, t.id::text AS turno, t.flags, t.motivo, c.inbox_id::text AS bandeja,
                COALESCE((
                  SELECT jsonb_agg(jsonb_build_object('flags', p.flags, 'motivo', p.motivo, 'escalar', p.escalar, 'estado', p.estado, 'en', p.recibido_en) ORDER BY p.recibido_en DESC)
                    FROM turnos p
                   WHERE p.chatwoot_conversacion_id = c.chatwoot_conversacion_id
                     AND p.recibido_en > GREATEST(c.devuelta_al_bot_en, now() - make_interval(hours => $4))
                ), '[]'::jsonb) AS sesion
           FROM conversaciones c
           JOIN LATERAL (
             SELECT id, estado, escalar, flags, motivo, recibido_en, terminado_en FROM turnos
              WHERE chatwoot_conversacion_id = c.chatwoot_conversacion_id
              ORDER BY recibido_en DESC, (estado = 'omitido') ASC, terminado_en DESC NULLS LAST
              LIMIT 1
           ) t ON true
          WHERE c.estado = 'bot' AND c.consentimiento <> 'rechazado'
            AND ${FILTRO_BANDEJA(5)}
            AND t.estado = 'enviado' AND NOT t.escalar
            AND t.terminado_en < now() - make_interval(mins => $1)
            AND t.terminado_en > now() - make_interval(mins => $2)
            AND t.recibido_en > now() - make_interval(hours => 23)
            AND (c.devuelta_al_bot_en IS NULL OR t.recibido_en > c.devuelta_al_bot_en)
            AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(t.flags) f
                         WHERE f = '${FLAG_IA_PIDE_DATOS}' OR f = '${FLAG_ESPERA_CONFIRMAR}' OR f LIKE '${PREFIJO_PIDE_CONFIRMAR}%' OR f LIKE '${PREFIJO_OFRECIDA}%')
            AND NOT EXISTS (SELECT 1 FROM seguimientos_agenda s WHERE s.turno_id = t.id AND ${yaTieneFila})
            AND NOT EXISTS (SELECT 1 FROM seguimientos_agenda s WHERE s.chatwoot_conversacion_id = c.chatwoot_conversacion_id
                              AND s.modo = 'enviado' AND s.creado_en > now() - interval '24 hours')
          ORDER BY t.terminado_en DESC
          LIMIT $3`,
        [AGENDA_DESDE_MIN, AGENDA_HASTA_MIN, CANDIDATAS_MAX, HORAS_AGENDA_VIGENTE, [...this.bandejas]],
      );
      const lista = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
      const candidatas = r.rows
        .map((x) => {
          const sesion = (Array.isArray(x.sesion) ? x.sesion : []).map((p) => {
            const o = objeto(p) ?? {};
            return { flags: lista(o['flags']), motivo: texto(o['motivo']), escalar: o['escalar'] === true, estado: String(o['estado'] ?? ''), en: texto(o['en']) };
          });
          return { conversacion: x.conversacion, turno: x.turno, flags: lista(x.flags), motivo: x.motivo, sesion, conBandeja: x.bandeja !== null };
        })
        .filter((c) => c.sesion.every((t) => !t.escalar && !['escalado', 'incierto', 'fallido'].includes(t.estado) && turnoPermiteSeguimientoAgenda(t.flags, t.motivo)));
      // el tope cuenta solo las de las bandejas permitidas; las sin bandeja guardada se leen aparte.
      const tope = new TopeDeVuelta(TOPE_POR_VUELTA);
      for (const c of candidatas) {
        if (tope.lleno || !tope.puedeLeer(c.conBandeja)) {
          if (tope.lleno) break;
          continue;
        }
        const etapa = etapaDeAgenda(c.flags);
        if (!etapa) continue;
        // cuándo se apartó la reserva de esta agenda (el turno más nuevo con FLAG_APARTADA).
        const apartada = c.sesion.find((t) => t.flags.includes(FLAG_APARTADA));
        const apartadaEnMs = apartada?.en ? Date.parse(apartada.en) : null;
        const mensaje = textoSeguimientoAgenda(etapa, c.flags, c.sesion.map((t) => t.flags), ahora, Number.isFinite(apartadaEnMs) ? apartadaEnMs : null);
        const fila = (modoFila: 'sombra' | 'enviado' | 'omitido', motivo: string | null) =>
          this.db.query(
            `INSERT INTO seguimientos_agenda (chatwoot_conversacion_id, turno_id, etapa, modo, motivo) VALUES ($1, $2, $3, $4, $5)
               ON CONFLICT (turno_id) DO UPDATE SET modo = EXCLUDED.modo, motivo = EXCLUDED.motivo, actualizado_en = now()
               WHERE seguimientos_agenda.modo = 'sombra'`,
            [c.conversacion, c.turno, etapa, modoFila, motivo],
          );
        if (!mensaje) {
          await fila('omitido', 'reserva_vencida');
          resumen.omitidos++;
          continue;
        }
        // con la reserva caducada (o la oferta vencida), el seguimiento no puede
        // dejar como último turno el resumen viejo (su «sí» confirmaba la cita caducada). Se envía una oferta NUEVA de la
        // Agenda de la IA (3 franjas, texto del código) y queda como turno con sus ofrecidas y FLAG_SIN_RESERVA; si el
        // calendario no responde, el texto de siempre con FLAG_SIN_RESERVA y «ofreció agendar» (el «sí» abre la oferta).
        let flagsTurno: string[] | null = null;
        let texto = mensaje;
        // la reserva vieja de esta agenda (para liberarla al mandar la oferta nueva) y si su hora ya está a
        // menos de 2 h o pasó (entonces el texto dice que ya no se puede confirmar, no que caducó).
        const vieja = apartada ? reservaDeFlags(apartada.flags) : null;
        const inicioViejo = vieja?.inicio ?? (etapa === 'resumen' ? (c.flags.find((f) => f.startsWith(PREFIJO_PIDE_CONFIRMAR))?.slice(PREFIJO_PIDE_CONFIRMAR.length) ?? null) : null);
        const yaNoSePuede = inicioViejo !== null && Date.parse(inicioViejo) < ahora.getTime() + margenMinimoMin() * 60_000;
        if (mensaje === TEXTO_SEGUIMIENTO_OFERTA_VENCIDA) {
          const nueva = await this.ofertaNueva(ahora, yaNoSePuede ? 'Ese espacio ya no se puede confirmar 🌸 Si quieres, te agendo en otro:' : undefined);
          if (nueva) {
            texto = nueva.texto;
            flagsTurno = [...FLAGS_TURNO_VENCIDA, 'agenda_ia:ofrecidas', 'agenda_en_curso', 'agenda_pregunta:franja', ...nueva.flags];
          } else {
            flagsTurno = [...FLAGS_TURNO_VENCIDA, FLAG_OFRECIO_AGENDAR];
          }
        } else if (etapa === 'espera') {
          const inicio = reservaDeFlags([...c.flags, FLAG_APARTADA])?.inicio ?? null;
          if (inicio) flagsTurno = [...FLAGS_SEGUIMIENTO_RESUMEN, `${PREFIJO_PIDE_CONFIRMAR}${inicio}`];
        }
        const { motivo, peticion } = await this.relectura(c.conversacion, ahora, ETIQUETAS_DE_LA_AGENDA, true);
        // E2E: «otra bandeja» no consume la espera (si después cambia AGENTE_SEGUIMIENTO_BANDEJAS, se vuelve a mirar).
        if (motivo === 'chatwoot_no_responde' || motivo === 'otra_bandeja') {
          tope.sinBandeja(c.conBandeja);
          continue;
        }
        tope.contar(c.conBandeja);
        if (modo === 'sombra') {
          const ins = await fila('sombra', motivo ?? (enHorario ? null : 'fuera_de_horario'));
          if ((ins.rowCount ?? 0) > 0) resumen.sombra++;
          this.log.log(`Seguimiento de la agenda (sombra, ${etapa}): conversación ${c.conversacion}${motivo ? ` no tocaba (${motivo})` : ''}.`);
          continue;
        }
        if (motivo) {
          await fila('omitido', motivo);
          resumen.omitidos++;
          continue;
        }
        const corte = await this.corteActivo(peticion);
        if (corte === 'activo') break;
        if (corte === 'desconocido') continue;
        const ins = await fila('enviado', null);
        if ((ins.rowCount ?? 0) === 0) continue;
        try {
          const id = await this.chatwoot.enviar(c.conversacion, texto);
          await this.db.query(`UPDATE seguimientos_agenda SET respuesta_chatwoot_id = $2, actualizado_en = now() WHERE turno_id = $1`, [c.turno, Number(id) || null]);
          // y el mensaje del seguimiento queda como turno (con el id de
          // Chatwoot) cuando cambia lo que espera la agenda: tras la espera, el resumen con su PIDE_CONFIRMAR; con la reserva
          // caducada, la oferta nueva sin la reserva vieja.
          if (flagsTurno && Number(id)) {
            await this.db.query(
              `INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado, motivo, flags, terminado_en)
               VALUES (gen_random_uuid(), $1, $2, 'enviado', NULL, $3::jsonb, now()) ON CONFLICT (chatwoot_mensaje_id) DO NOTHING`,
              [Number(id), c.conversacion, JSON.stringify(flagsTurno)],
            );
          }
          // con la oferta nueva enviada, la reserva vieja se libera (no deja el cupo ocupado hasta que caduque).
          if (mensaje === TEXTO_SEGUIMIENTO_OFERTA_VENCIDA && vieja) await this.liberar(vieja.id, c.conversacion);
          resumen.enviados++;
          this.log.log(`Seguimiento de la agenda (${etapa}) enviado en la conversación ${c.conversacion}.`);
        } catch (error) {
          await this.db.query(`UPDATE seguimientos_agenda SET modo = 'omitido', motivo = 'fallo_envio', actualizado_en = now() WHERE turno_id = $1`, [c.turno]);
          this.log.warn(`No se pudo enviar el seguimiento de la agenda en ${c.conversacion}: ${String(error)}`);
        }
      }
      if (resumen.sombra || resumen.enviados || resumen.omitidos) this.log.log(`Seguimiento de la agenda: ${JSON.stringify(resumen)}`);
      return resumen;
    } finally {
      this.enCursoAgenda = false;
    }
  }

  /** tres franjas vigentes de la Agenda de la IA y su texto, o `null`. Nunca lanza. */
  private async ofertaNueva(ahora: Date, entrada = 'Tu espacio anterior ya no está separado 🌸 Si quieres, te agendo en otro:'): Promise<{ texto: string; flags: string[] } | null> {
    try {
      if (!this.crm.agendaIaFranjas) return null;
      const r = await this.crm.agendaIaFranjas({ dias: 14 });
      const ofrecer = r.activa ? tresOpciones(r.franjas) : [];
      if (!ofrecer.length) return null;
      return { texto: textoOfrecer(ofrecer, ahora, entrada), flags: flagsDeOfrecidas(ofrecer) };
    } catch (error) {
      this.log.warn(`Seguimiento: sin franjas nuevas de la Agenda de la IA: ${String(error).slice(0, 160)}`);
      return null;
    }
  }

  /**
   * la agenda cuyo último turno quedó esperando al cliente
   * (oferta, datos, resumen o espera) más de VISIBLE_TRAS_HORAS, y VISIBLE_TRAS_SEGUIMIENTO_HORAS después del seguimiento si
   * lo hubo, recibe `agenda-asesora` y una nota (sin valores personales), UNA vez por espera. Solo si sigue en `pending`
   * con el bot. No le escribe nada al cliente. Nunca lanza.
   */
  /**
   * y nunca mira esperas anteriores al PRIMER arranque con la visibilidad
   * encendida (guardado en agenda_ajustes: no se reinicia con cada despliegue). `null`: el de la base. Público para pruebas.
   */
  visibleDesde: Date | null = null;

  /** La fecha del primer arranque con la visibilidad encendida (la crea la primera vez). */
  private async desdeVisible(): Promise<Date> {
    if (this.visibleDesde) return this.visibleDesde;
    await this.db.query(`INSERT INTO agenda_ajustes (clave, valor) VALUES ('visible_desde', now()) ON CONFLICT (clave) DO NOTHING`);
    const r = await this.db.query<{ valor: Date | string }>(`SELECT valor FROM agenda_ajustes WHERE clave = 'visible_desde'`);
    const valor = r.rows[0]?.valor;
    const fecha = valor instanceof Date ? valor : new Date(String(valor));
    return Number.isNaN(fecha.getTime()) ? new Date() : fecha;
  }

  async hacerVisibles(ahora: Date = new Date()): Promise<number> {
    void ahora;
    let hechas = 0;
    if (!(this.configuracion.agendaVisible ?? false)) return 0;
    try {
      const r = await this.db.query<{ conversacion: string; turno: string; flags: unknown; sesion: unknown; bandeja: string | null }>(
        `SELECT c.chatwoot_conversacion_id::text AS conversacion, t.id::text AS turno, t.flags, c.inbox_id::text AS bandeja,
                COALESCE((
                  SELECT jsonb_agg(jsonb_build_object('flags', p.flags, 'motivo', p.motivo, 'escalar', p.escalar, 'estado', p.estado))
                    FROM turnos p
                   WHERE p.chatwoot_conversacion_id = c.chatwoot_conversacion_id
                     AND p.recibido_en > GREATEST(c.devuelta_al_bot_en, now() - make_interval(hours => $5))
                ), '[]'::jsonb) AS sesion
           FROM conversaciones c
           JOIN LATERAL (
             SELECT id, estado, escalar, flags, recibido_en, terminado_en FROM turnos
              WHERE chatwoot_conversacion_id = c.chatwoot_conversacion_id
              ORDER BY recibido_en DESC, (estado = 'omitido') ASC, terminado_en DESC NULLS LAST
              LIMIT 1
           ) t ON true
          WHERE c.estado = 'bot' AND c.consentimiento <> 'rechazado' AND t.estado = 'enviado' AND NOT t.escalar
            AND ${FILTRO_BANDEJA(7)}
            AND t.terminado_en < now() - make_interval(hours => $1)
            AND t.terminado_en > GREATEST(now() - make_interval(hours => $3), $4::timestamptz)
            AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(t.flags) f
                         WHERE f = '${FLAG_IA_PIDE_DATOS}' OR f = '${FLAG_ESPERA_CONFIRMAR}' OR f LIKE '${PREFIJO_PIDE_CONFIRMAR}%' OR f LIKE '${PREFIJO_OFRECIDA}%')
            AND NOT EXISTS (SELECT 1 FROM agenda_visible v WHERE v.turno_id = t.id)
            AND NOT EXISTS (SELECT 1 FROM seguimientos_agenda s WHERE s.chatwoot_conversacion_id = c.chatwoot_conversacion_id
                              AND s.modo = 'enviado' AND s.creado_en > now() - make_interval(hours => $2))
          ORDER BY t.terminado_en DESC
          LIMIT $6`,
        [VISIBLE_TRAS_HORAS, VISIBLE_TRAS_SEGUIMIENTO_HORAS, 3 * 24, (await this.desdeVisible()).toISOString(), HORAS_AGENDA_VIGENTE, CANDIDATAS_MAX, [...this.bandejas]],
      );
      // antes, LIMIT 50 y el filtro de bandeja después: 50 esperas de otra bandeja dejaban fuera, en cada
      // vuelta, a la de la bandeja permitida. Ahora el SQL filtra por la bandeja guardada y el tope cuenta solo las permitidas.
      const tope = new TopeDeVuelta(TOPE_VISIBLES);
      for (const x of r.rows) {
        const conBandeja = x.bandeja !== null;
        if (tope.lleno) break;
        if (!tope.puedeLeer(conBandeja)) continue;
        const flags = Array.isArray(x.flags) ? x.flags.map(String) : [];
        // la misma comprobación de sesión que el seguimiento (riesgo, salud, inglés…).
        const sesion = (Array.isArray(x.sesion) ? x.sesion : []).map((p) => {
          const o = objeto(p) ?? {};
          return { flags: Array.isArray(o['flags']) ? (o['flags'] as unknown[]).map(String) : [], motivo: texto(o['motivo']), escalar: o['escalar'] === true, estado: String(o['estado'] ?? '') };
        });
        if (!sesion.every((t) => !t.escalar && !['escalado', 'incierto', 'fallido'].includes(t.estado) && turnoPermiteSeguimientoAgenda(t.flags, t.motivo))) {
          await this.db.query(`INSERT INTO agenda_visible (turno_id, chatwoot_conversacion_id, motivo) VALUES ($1, $2, 'sesion') ON CONFLICT DO NOTHING`, [x.turno, x.conversacion]);
          continue;
        }
        let estado: EstadoChatwoot;
        let bandeja: number | null = conBandeja ? Number(x.bandeja) : null;
        try {
          // Con la bandeja guardada, una sola lectura de Chatwoot; sin ella, primero la bandeja (y se guarda).
          if (bandeja === null) {
            const cruda = this.chatwoot.conversacionCruda ? objeto(await this.chatwoot.conversacionCruda(x.conversacion)) : null;
            bandeja = cruda && Number.isInteger(Number(cruda['inbox_id'])) && cruda['inbox_id'] !== null ? Number(cruda['inbox_id']) : null;
            if (bandeja !== null) await this.guardarBandeja(x.conversacion, bandeja);
            if (bandeja === null || !this.bandejas.has(bandeja)) {
              tope.sinBandeja(conBandeja);
              continue;
            }
          }
          estado = await this.chatwoot.conversacion(x.conversacion);
        } catch {
          tope.sinBandeja(conBandeja);
          continue;
        }
        tope.contar(conBandeja);
        const etiquetas = (estado.etiquetas ?? []).map((e) => e.trim().toLowerCase());
        const motivo =
          estado.estado !== 'pending'
            ? `estado_${estado.estado}`
            : bandeja === null || !this.bandejas.has(bandeja)
              ? 'otra_bandeja'
              : etiquetas.includes(ETIQUETA_IA_APAGADA)
                ? 'ia_apagada'
                : etiquetas.includes(ETIQUETA_AGENDA_ASESORA)
                  ? 'ya_visible'
                  : null;
        if (!motivo) {
          try {
            await this.chatwoot.sumarEtiquetas(x.conversacion, [ETIQUETA_AGENDA_ASESORA]);
            await this.chatwoot.nota(x.conversacion, notaAgendaEsperando(etapaDeAgenda(flags), flags));
            hechas++;
          } catch (error) {
            this.log.warn(`No se pudo hacer visible la agenda de ${x.conversacion}: ${String(error).slice(0, 160)}`);
            continue;
          }
        }
        // E2E: «otra bandeja» tampoco consume la visibilidad (se vuelve a mirar si cambia la configuración).
        if (motivo === 'otra_bandeja') continue;
        await this.db.query(`INSERT INTO agenda_visible (turno_id, chatwoot_conversacion_id, motivo) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [x.turno, x.conversacion, motivo]);
      }
      if (hechas) this.log.log(`Agenda que espera: ${hechas} conversación(es) visibles para las asesoras (agenda-asesora).`);
    } catch (error) {
      this.log.warn(`La visibilidad de la agenda falló: ${String(error).slice(0, 160)}`);
    }
    return hechas;
  }

  /**
   * Las conversaciones que hoy cumplen la regla por la base del agente (sin preguntar a Chatwoot), con los turnos de su
   * sesión. En `sombra`, una conversación que ya tiene fila no vuelve (si no, las filas ya mostradas ocupaban las plazas
   * de la vuelta y las nuevas nunca llegaban); en `encendido`, solo vuelven las que tienen fila `sombra` (se convierten).
   */
  async candidatas(modo: 'sombra' | 'encendido' = this.configuracion.seguimiento === 'encendido' ? 'encendido' : 'sombra'): Promise<Candidata[]> {
    const yaTieneFila = modo === 'sombra' ? 'true' : `s.modo <> 'sombra'`;
    const r = await this.db.query<{ conversacion: string; flags: unknown; motivo: string | null; sesion: unknown; bandeja: string | null }>(
      `SELECT c.chatwoot_conversacion_id::text AS conversacion, t.flags, t.motivo, c.inbox_id::text AS bandeja,
              COALESCE((
                SELECT jsonb_agg(jsonb_build_object('flags', p.flags, 'motivo', p.motivo, 'escalar', p.escalar, 'estado', p.estado) ORDER BY p.recibido_en DESC)
                  FROM turnos p
                 WHERE p.chatwoot_conversacion_id = c.chatwoot_conversacion_id
                   AND p.recibido_en > GREATEST(c.devuelta_al_bot_en, now() - make_interval(hours => $4))
              ), '[]'::jsonb) AS sesion
         FROM conversaciones c
         JOIN LATERAL (
           SELECT estado, escalar, flags, motivo, recibido_en, terminado_en FROM turnos
            WHERE chatwoot_conversacion_id = c.chatwoot_conversacion_id
            ORDER BY recibido_en DESC, (estado = 'omitido') ASC, terminado_en DESC NULLS LAST
            LIMIT 1
         ) t ON true
        WHERE c.estado = 'bot' AND c.consentimiento <> 'rechazado'
          AND ${FILTRO_BANDEJA(5)}
          AND t.estado = 'enviado' AND NOT t.escalar
          AND t.terminado_en < now() - make_interval(mins => $1)
          AND t.terminado_en > now() - make_interval(hours => $2)
          AND t.recibido_en > now() - make_interval(hours => $2)
          AND (c.devuelta_al_bot_en IS NULL OR t.recibido_en > c.devuelta_al_bot_en)
          AND NOT EXISTS (SELECT 1 FROM seguimientos s WHERE s.chatwoot_conversacion_id = c.chatwoot_conversacion_id AND ${yaTieneFila})
        ORDER BY t.terminado_en DESC
        LIMIT $3`,
      // (medido en sombra: 0 filas en 3 h): el tope va DESPUÉS de filtrar (vuelta), no aquí; si no, las 20 más
      // antiguas (del banco o bloqueadas por flags) se volvían a tomar en cada vuelta y las reales nunca llegaban.
      // la espera y hasta cuándo, los publicados en «Horarios › Seguimiento» (la espera, sin publicar, la del servidor).
      [this.esperaMin(), operacionNegocio().seguimiento.hastaHoras, CANDIDATAS_MAX, HORAS_AGENDA_VIGENTE, [...this.bandejas]],
    );
    const lista = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
    return r.rows.map((x) => ({
      conversacion: x.conversacion,
      conBandeja: x.bandeja !== null && x.bandeja !== undefined,
      flags: lista(x.flags),
      motivo: x.motivo,
      sesion: (Array.isArray(x.sesion) ? x.sesion : []).map((p) => {
        const o = objeto(p) ?? {};
        return { flags: lista(o['flags']), motivo: texto(o['motivo']), escalar: o['escalar'] === true, estado: String(o['estado'] ?? '') };
      }),
    }));
  }

  /** Una vuelta: lee candidatas, relee Chatwoot y registra (sombra) o, sin corte del CRM, envía (encendido). */
  async vuelta(ahora: Date = new Date()): Promise<{ sombra: number; enviados: number; omitidos: number }> {
    const resumen = { sombra: 0, enviados: 0, omitidos: 0 };
    const modo = this.configuracion.seguimiento ?? 'apagado';
    if (modo === 'apagado' || this.enCurso) return resumen;
    this.enCurso = true;
    try {
      const enHorario = enHorarioDeSeguimiento(ahora);
      // En `encendido`, fuera de horario no se lee nada: se espera a la siguiente vuelta en horario.
      if (modo === 'encendido' && !enHorario) return resumen;
      const permitidas = (await this.candidatas(modo)).filter((c) => turnoPermiteSeguimiento(c.flags, c.motivo) && sesionPermiteSeguimiento(c.sesion));
      // el tope cuenta solo las de las bandejas permitidas.
      const tope = new TopeDeVuelta(TOPE_POR_VUELTA);
      for (const c of permitidas) {
        if (tope.lleno) break;
        if (!tope.puedeLeer(c.conBandeja === true)) continue;
        const { motivo, peticion } = await this.relectura(c.conversacion, ahora);
        if (motivo === 'chatwoot_no_responde' || motivo === 'otra_bandeja') tope.sinBandeja(c.conBandeja === true);
        else tope.contar(c.conBandeja === true);
        // Fuera de las bandejas del seguimiento o ya no existe en Chatwoot: `omitido` para no volver a mirarla.
        if (motivo === 'chatwoot_no_responde' || motivo === 'otra_bandeja') {
          await this.db.query(
            `INSERT INTO seguimientos (chatwoot_conversacion_id, modo, motivo) VALUES ($1, 'omitido', $2)
               ON CONFLICT (chatwoot_conversacion_id) DO UPDATE SET modo = 'omitido', motivo = EXCLUDED.motivo, actualizado_en = now()
               WHERE seguimientos.modo = 'sombra' AND EXCLUDED.motivo = 'otra_bandeja'`,
            [c.conversacion, motivo],
          );
          continue;
        }
        if (modo === 'sombra') {
          // Una fila por conversación: la sombra no se repite en cada vuelta.
          const ins = await this.db.query(
            `INSERT INTO seguimientos (chatwoot_conversacion_id, modo, motivo) VALUES ($1, 'sombra', $2) ON CONFLICT DO NOTHING`,
            [c.conversacion, motivo ?? (enHorario ? null : 'fuera_de_horario')],
          );
          if ((ins.rowCount ?? 0) > 0) {
            resumen.sombra++;
            this.log.log(`Seguimiento (sombra): conversación ${c.conversacion}${motivo ? ` no tocaba (${motivo})` : enHorario ? ' se le escribiría ahora' : ' se le escribiría en horario de chat'}.`);
          }
          continue;
        }
        // Encendido. (auditoría, alta): el corte del CRM, justo antes de enviar. Con el corte (o sin poder
        // saberlo) no se envía NI se deja fila: se vuelve a mirar en la siguiente vuelta, dentro de la ventana de 22 h.
        if (!motivo) {
          const corte = await this.corteActivo(peticion);
          if (corte === 'activo') {
            this.log.log('Seguimiento: el corte del CRM está activo; no se envía nada en esta vuelta.');
            break;
          }
          if (corte === 'desconocido') continue;
        }
        // La fila antes de enviar (si el envío falla, no se reintenta en bucle).
        const ins = await this.db.query(
          `INSERT INTO seguimientos (chatwoot_conversacion_id, modo, motivo) VALUES ($1, $2, $3)
             ON CONFLICT (chatwoot_conversacion_id) DO UPDATE SET modo = EXCLUDED.modo, motivo = EXCLUDED.motivo, actualizado_en = now()
             WHERE seguimientos.modo = 'sombra'`,
          [c.conversacion, motivo ? 'omitido' : 'enviado', motivo],
        );
        if ((ins.rowCount ?? 0) === 0) continue;
        if (motivo) {
          resumen.omitidos++;
          continue;
        }
        try {
          // (B1): con el servicio del que habló, si se sabe.
          const id = await this.chatwoot.enviar(c.conversacion, textoDeSeguimiento(c.flags, c.sesion));
          await this.db.query(`UPDATE seguimientos SET respuesta_chatwoot_id = $2, actualizado_en = now() WHERE chatwoot_conversacion_id = $1`, [c.conversacion, Number(id) || null]);
          resumen.enviados++;
          this.log.log(`Seguimiento enviado en la conversación ${c.conversacion}.`);
        } catch (error) {
          await this.db.query(`UPDATE seguimientos SET modo = 'omitido', motivo = 'fallo_envio', actualizado_en = now() WHERE chatwoot_conversacion_id = $1`, [c.conversacion]);
          this.log.warn(`No se pudo enviar el seguimiento en la conversación ${c.conversacion}: ${String(error)}`);
        }
      }
      if (resumen.sombra || resumen.enviados || resumen.omitidos) this.log.log(`Seguimiento: ${JSON.stringify(resumen)}`);
      return resumen;
    } finally {
      this.enCurso = false;
    }
  }

  /**
   * (B): aviso de la lista de espera. Solo con «La IA avisa» encendido en el CRM (si no, `por-avisar` viene vacío): a la
   * cliente cuyo cupo se liberó se le escribe UNA vez, dentro de las 23 h desde su último mensaje (la ventana de WhatsApp), en
   * horario de chat, sin corte del CRM y con la conversación todavía con la IA (pending, sin persona asignada ni etiquetas de
   * traspaso). Lo que no cumple queda en el CRM con su motivo para que la asesora le avise. El texto no promete el cupo: ofrece
   * ver horarios. Nunca lanza ni reintenta en bucle (el CRM guarda el resultado).
   */
  async vueltaListaEspera(ahora: Date = new Date()): Promise<{ enviados: number; fallos: number }> {
    const resumen = { enviados: 0, fallos: 0 };
    if (this.enCursoEspera || !this.crm.listaEsperaPorAvisar || !this.crm.listaEsperaAvisada) return resumen;
    this.enCursoEspera = true;
    try {
      const pendientes = (await this.crm.listaEsperaPorAvisar()).slice(0, 5);
      if (pendientes.length === 0 || !enHorarioDeSeguimiento(ahora)) return resumen;
      for (const e of pendientes) {
        const resultado = await this.avisarListaEspera(e, ahora);
        if (resultado === 'esperar') continue;
        await this.crm.listaEsperaAvisada({ id: e.id, resultado: resultado === 'enviada' ? 'enviada' : 'fallo', ...(resultado === 'enviada' ? {} : { motivo: resultado }) }).catch((error) =>
          this.log.warn(`Lista de espera: no se pudo guardar el resultado del aviso: ${String(error).slice(0, 120)}`),
        );
        if (resultado === 'enviada') resumen.enviados++;
        else resumen.fallos++;
      }
      return resumen;
    } catch (error) {
      this.log.warn(`La vuelta de la lista de espera falló: ${String(error).slice(0, 160)}`);
      return resumen;
    } finally {
      this.enCursoEspera = false;
    }
  }

  private enCursoEspera = false;

  private async avisarListaEspera(e: { conversacionId: string; servicio: string | null }, ahora: Date): Promise<'enviada' | 'esperar' | string> {
    const { motivo, peticion } = await this.relectura(e.conversacionId, ahora, new Set(), true);
    if (motivo === 'la_cliente_escribio') return 'esperar';
    if (motivo === 'chatwoot_no_responde') return 'esperar';
    if (motivo || !peticion) return `no_${(motivo ?? 'disponible').replace(/[^a-z_]/g, '').slice(0, 24)}`;
    if (typeof this.chatwoot.leerMensajes !== 'function') return 'sin_lectura';
    let ultimaDeElla: number | null = null;
    try {
      const leidos = await this.chatwoot.leerMensajes(e.conversacionId, { ultimoConocido: null, desdeMs: ahora.getTime() - 24 * 3_600_000, tope: 50, plazoMs: PLAZO_LECTURA_MS });
      if (!leidos) return 'esperar';
      for (const m of leidos) if (!m.privado && m.tipo === 0) ultimaDeElla = Math.max(ultimaDeElla ?? 0, m.creadoEnMs ?? ahora.getTime());
    } catch {
      return 'esperar';
    }
    if (ultimaDeElla === null || ahora.getTime() - ultimaDeElla > 23 * 3_600_000) return 'fuera_de_ventana';
    const corte = await this.corteActivo(peticion);
    if (corte !== 'libre') return 'esperar';
    try {
      await this.chatwoot.enviar(e.conversacionId, textoAvisoListaEspera(e.servicio));
      return 'enviada';
    } catch (error) {
      this.log.warn(`Lista de espera: no se pudo enviar el aviso en ${e.conversacionId}: ${String(error).slice(0, 120)}`);
      return 'fallo_envio';
    }
  }

  /** libera la reserva vieja en el CRM. Nunca lanza (si falla, caduca sola). */
  private async liberar(reservaId: string, conversacion: string): Promise<void> {
    try {
      await this.crm.agendaIaLiberar?.({ reservaId });
    } catch (error) {
      this.log.warn(`Seguimiento: no se pudo liberar la reserva vieja de ${conversacion}: ${String(error).slice(0, 160)}`);
    }
  }

  /** guarda la bandeja de una conversación (filas anteriores a la 013). Nunca lanza. */
  private async guardarBandeja(conversacion: string, bandeja: number): Promise<void> {
    try {
      await this.db.query(`UPDATE conversaciones SET inbox_id = $2 WHERE chatwoot_conversacion_id = $1 AND inbox_id IS DISTINCT FROM $2::bigint`, [conversacion, bandeja]);
    } catch (error) {
      this.log.warn(`No se pudo guardar la bandeja de ${conversacion}: ${String(error).slice(0, 160)}`);
    }
  }

  /** El corte del CRM (global, de cuenta o de canal), como CasosTurno antes de enviar. Falla cerrado: sin respuesta, `desconocido`. */
  private async corteActivo(peticion: PeticionContextoAgente | undefined): Promise<'activo' | 'libre' | 'desconocido'> {
    if (!peticion) return 'desconocido';
    try {
      const pausa = await this.crm.pausa(peticion);
      return pausa.global || pausa.cuenta || pausa.canal ? 'activo' : 'libre';
    } catch (error) {
      this.log.warn(`Seguimiento: sin el corte del CRM para la conversación ${peticion.chatwootConversacionId}; no se envía: ${String(error).slice(0, 160)}`);
      return 'desconocido';
    }
  }

  /**
   * Relectura de Chatwoot justo antes: `motivo` `null` si toca escribir; si no, por qué no. Sin la lectura de la bandeja
   * (puerto sin `conversacionCruda`) falla cerrado: `otra_bandeja`.
   */
  private async relectura(conversacion: string, ahora: Date, permitidas: ReadonlySet<string> = new Set(), sinAsignar = false): Promise<Relectura> {
    try {
      if (!this.chatwoot.conversacionCruda) return { motivo: 'otra_bandeja' };
      const cruda = objeto(await this.chatwoot.conversacionCruda(conversacion));
      // la bandeja leída se guarda; la siguiente vuelta ya filtra por ella en el SQL.
      if (cruda && cruda['inbox_id'] !== null && cruda['inbox_id'] !== undefined && Number.isInteger(Number(cruda['inbox_id']))) {
        await this.guardarBandeja(conversacion, Number(cruda['inbox_id']));
      }
      if (!cruda || !this.bandejas.has(Number(cruda['inbox_id']))) return { motivo: 'otra_bandeja' };
      const contacto = objeto(objeto(cruda['meta'])?.['sender']);
      const peticion: PeticionContextoAgente = {
        telefono: texto(contacto?.['phone_number']),
        chatwootContactoId: texto(contacto?.['id']),
        nombre: texto(contacto?.['name']),
        chatwootConversacionId: conversacion,
        bandejaId: texto(cruda['inbox_id']),
      };
      const e = await this.chatwoot.conversacion(conversacion);
      if (e.estado !== 'pending') return { motivo: `estado_${e.estado}` };
      // en el seguimiento de la agenda, tampoco si una persona la tiene asignada.
      if (sinAsignar && e.asignada && e.asignada.tipo !== 'AgentBot') return { motivo: 'asignada' };
      const etiqueta = (e.etiquetas ?? []).find((x) => !permitidas.has(x.trim().toLowerCase()) && etiquetaImpideSeguimiento(x));
      if (etiqueta) return { motivo: `etiqueta:${etiqueta}`.slice(0, 80) };
      const ultimo = await this.ultimoMensajeReal(conversacion, e, ahora);
      if (!ultimo) return { motivo: 'sin_mensajes' };
      if (!ultimo.saliente) return { motivo: ultimo.remitenteTipo === 'contact' || ultimo.remitenteTipo === null ? 'la_cliente_escribio' : 'no_es_de_la_ia' };
      if (ultimo.remitenteTipo !== 'agent_bot') return { motivo: 'respondio_una_persona' };
      return { motivo: null, peticion };
    } catch {
      return { motivo: 'chatwoot_no_responde' };
    }
  }

  /**
   * (auditoría, media): el último mensaje REAL de la conversación, sin notas privadas ni actividades (la
   * etiqueta de temperatura del CRM deja una actividad justo después de la IA, y 21 de 25 «el cliente escribió» eran
   * eso). Primero con el índice de mensajes (token de lectura, una página): `conversations#show` solo trae el último
   * mensaje y el último que no es actividad, que puede ser una nota privada. Sin el token, o si no responde, con `show`.
   */
  private async ultimoMensajeReal(conversacion: string, estado: EstadoChatwoot, ahora: Date): Promise<{ id: number; saliente: boolean; remitenteTipo: string | null } | null> {
    let lista: { id: number; saliente: boolean; remitenteTipo: string | null }[] | null = null;
    if (typeof this.chatwoot.leerMensajes === 'function') {
      try {
        const leidos = await this.chatwoot.leerMensajes(conversacion, { ultimoConocido: null, desdeMs: ahora.getTime() - LECTURA_MS, tope: 20, plazoMs: PLAZO_LECTURA_MS });
        if (leidos) lista = leidos.filter((m) => !m.privado && m.tipo !== 2).map((m) => ({ id: m.id, saliente: m.tipo === 1, remitenteTipo: m.remitenteTipo }));
      } catch (error) {
        this.log.warn(`Seguimiento: no se pudieron leer los mensajes de ${conversacion}; se decide con la conversación: ${String(error).slice(0, 160)}`);
      }
    }
    lista ??= estado.recientes.filter((m) => !m.privado && !m.actividad).map((m) => ({ id: Number(m.id), saliente: m.saliente, remitenteTipo: m.remitenteTipo }));
    // Ni el índice ni `recientes` prometen orden: el último es el de id más alto.
    return lista.filter((m) => Number.isFinite(m.id)).sort((a, b) => a.id - b.id).pop() ?? null;
  }
}
