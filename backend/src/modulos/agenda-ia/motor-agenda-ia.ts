import {
  LIMITES_AGENDA_IA,
  MOTIVO_DE_BLOQUEO_AGENDA_IA,
  ZONA_AGENDA_IA,
  type MotivoAgendaIa,
  type TipoBloqueoAgendaIa,
} from '../../comun/contratos';
import { CalendarioZona } from '../../agenda/calendario';
import { antesDeLlenarDesde, esHoraLlenarDesde } from '../../agenda/llenar-desde';

/**
 * Reglas de la agenda propia de la IA, sin base de datos.
 *
 * Todo se calcula en la zona horaria del negocio (Andrés  «Zona horaria»): la fecha y
 * la hora de una franja son las del negocio aunque en UTC ya sea el día
 * siguiente (una franja de las 19:00 del negocio empieza a las 00:00 UTC).
 *
 * El orden de los motivos sigue a Andrés  («validar día activo → validar
 * horario → validar cupo < 4 → validar inicio ≥ ahora + 2 h»); está escrito en
 * `MOTIVOS_AGENDA_IA` (`contratos/src/agenda-ia.ts`).
 *
 * Festivos: los nacionales son los de `FESTIVOS_NACIONALES`
 * (`modulos/protocolos/motor-protocolos.ts`), la única lista de festivos del
 * CRM; aquí no se escribe ninguna fecha. Después del último festivo que esa
 * lista conoce no se ofrece nada (`fuera_de_horizonte`): un día que podría ser
 * festivo no se promete, como hace el envío de campañas con
 * `FESTIVOS_CONOCIDOS_HASTA`. Los bloqueos de tipo `festivo` de la agenda son
 * solo los extra o locales que el negocio marque a mano.
 */

export interface AjustesMotor {
  activo: boolean;
  capacidadFranja: number;
  franjaMin: number;
  margenMin: number;
  horizonteDias: number;
}

/** `inicio` y `fin` en `HH:MM` del negocio. */
export interface HorarioMotor {
  diaSemana: number;
  activo: boolean;
  inicio: string;
  fin: string;
}

export interface BloqueoMotor {
  id: string;
  /** AAAA-MM-DD del negocio. */
  fecha: string;
  /** `null` y `null`: el día completo. */
  desde: string | null;
  hasta: string | null;
  tipo: TipoBloqueoAgendaIa;
  motivo: string | null;
}

/** Lo que ocupa cupo: reservas apartadas o confirmadas y citas del CRM vivas. */
export interface Intervalo {
  inicio: Date;
  fin: Date;
}

export interface FranjaMotor {
  fecha: string;
  inicio: Date;
  fin: Date;
  /** `HH:MM` del negocio. */
  desde: string;
  hasta: string;
}

/** la agenda de un profesional que hace el servicio: su jornada (`disponibilidad`) y lo que la cierra (067). */
export interface ProfesionalMotor {
  /** su nombre, para el aviso «sin horario cargado» (no se usa para decidir nada). */
  nombre?: string;
  /**
   * Su jornada semanal habitual. Vacía: no está cargada y, si el negocio lo deja así (
   * `ReglaMotor.sinHorarioDisponible`, por defecto sí), cuenta en todo el horario del negocio.
   */
  jornada: { diaSemana: number; desde: string; hasta: string }[];
  /** Ausencias con fecha (congreso, vacaciones…). */
  puntuales: Intervalo[];
  /** Lo que se repite cada semana (el almuerzo): día 0 domingo … 6 sábado, horas `HH:MM` del negocio. */
  semanales: { diaSemana: number; desde: string; hasta: string }[];
  /**
   * «Llenar el día desde» (`HH:MM` del negocio): antes de esa hora solo cuenta cuando ese día ya no le queda ningún cupo
   * que la IA pueda ofrecer desde esa hora. Ausente o `null`: sin orden.
   */
  llenarDesde?: string | null;
}

/**
 * (144): la regla del negocio para el servicio que se agenda. Cada campo `null` no limita. Sin regla
 * (`DatosMotor.regla` ausente), el motor es exactamente el de antes.
 */
export interface ReglaMotor {
  /** Días en que se ofrece (0 domingo … 6 sábado). */
  dias: readonly number[] | null;
  /** Desde qué hora puede empezar y hasta qué hora debe haber terminado (`HH:MM` del negocio). */
  desde: string | null;
  hasta: string | null;
  /** Minutos del cupo; sin él, una franja. Ocupa un cupo en cada franja que toca. */
  duracionMin: number | null;
  /** Con lista: solo se ofrece si alguno de ellos está libre en todo el cupo. `null`: no se miran. */
  profesionales: readonly ProfesionalMotor[] | null;
  /**
   * un profesional sin jornada cargada cuenta como disponible en todo el horario del negocio (opción de «Reglas
   * de la agenda de la IA», por defecto sí). Ausente: sí, como antes de.
   */
  sinHorarioDisponible?: boolean;
  /**
   * La regla que escribió el negocio en «Reglas de la agenda de la IA», para el resumen que lee el agente. `null`: el
   * servicio no tiene regla y solo se mira que atienda algún profesional. Ausente: como `{ segunProfesionales }`
   * según `profesionales`.
   */
  delNegocio?: { segunProfesionales: boolean } | null;
}

/**
 * ¿el servicio se queda sin ningún cupo porque ninguno de sus profesionales tiene horario cargado y el negocio
 * apagó «contarlo como disponible»? Devuelve sus nombres, o `null` si no es el caso. Pura.
 */
export function profesionalesSinHorario(regla: ReglaMotor | null | undefined): string[] | null {
  if (!regla?.profesionales || regla.profesionales.length === 0 || regla.sinHorarioDisponible !== false) return null;
  if (regla.profesionales.some(e => e.jornada.length > 0)) return null;
  return regla.profesionales.map(e => e.nombre ?? '').filter(Boolean);
}

export interface DatosMotor {
  ajustes: AjustesMotor;
  horario: HorarioMotor[];
  bloqueos: BloqueoMotor[];
  ocupados: Intervalo[];
  ahora: Date;
  /** Festivos nacionales AAAA-MM-DD: en el CRM, `FESTIVOS_NACIONALES`. */
  festivos: ReadonlySet<string>;
  /** la regla del servicio que se agenda, si tiene. */
  regla?: ReglaMotor | null;
}

/** El último festivo que conoce la lista (vacía: ninguno, y no se ofrece ningún día). */
export function ultimoFestivoConocido(festivos: ReadonlySet<string>): string {
  return [...festivos].sort().reverse()[0] ?? '0000-00-00';
}

export const calendarioBogota = new CalendarioZona(ZONA_AGENDA_IA);

const ES_FECHA = /^(\d{4})-(\d{2})-(\d{2})$/;
const ES_HORA = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** AAAA-MM-DD que existe en el calendario (rechaza). */
export function esFecha(valor: unknown): valor is string {
  if (typeof valor !== 'string') return false;
  const m = ES_FECHA.exec(valor);
  if (!m) return false;
  const fecha = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return fecha.toISOString().slice(0, 10) === valor;
}

export function esHora(valor: unknown): valor is string {
  return typeof valor === 'string' && ES_HORA.test(valor);
}

/** «09:30» → 570. */
export function minutosDe(hora: string): number {
  const [h, m] = hora.split(':');
  return Number(h) * 60 + Number(m);
}

/** 570 → «09:30». */
export function horaDe(minutos: number): string {
  return `${String(Math.floor(minutos / 60)).padStart(2, '0')}:${String(minutos % 60).padStart(2, '0')}`;
}

function partesFecha(fecha: string): { anio: number; mes: number; dia: number } {
  const [anio, mes, dia] = fecha.split('-').map(Number);
  return { anio: anio ?? 0, mes: mes ?? 0, dia: dia ?? 0 };
}

/** Fecha del negocio de un instante. */
export function fechaBogota(instante: Date): string {
  const p = calendarioBogota.partes(instante);
  return `${p.anio}-${String(p.mes).padStart(2, '0')}-${String(p.dia).padStart(2, '0')}`;
}

export function sumarDias(fecha: string, dias: number): string {
  const p = partesFecha(fecha);
  return new Date(Date.UTC(p.anio, p.mes - 1, p.dia + dias)).toISOString().slice(0, 10);
}

/** Días de calendario de `desde` a `hasta` (negativo si `hasta` es anterior). */
export function diasEntre(desde: string, hasta: string): number {
  const a = partesFecha(desde);
  const b = partesFecha(hasta);
  return Math.round((Date.UTC(b.anio, b.mes - 1, b.dia) - Date.UTC(a.anio, a.mes - 1, a.dia)) / 86_400_000);
}

/** 0 domingo … 6 sábado, del día civil (no depende de la zona). */
export function diaSemanaDe(fecha: string): number {
  const p = partesFecha(fecha);
  return new Date(Date.UTC(p.anio, p.mes - 1, p.dia)).getUTCDay();
}

/** El instante de una hora del negocio en una fecha del negocio. */
export function instanteBogota(fecha: string, minutosDelDia: number): Date {
  const p = partesFecha(fecha);
  return calendarioBogota.armar(p.anio, p.mes, p.dia, Math.floor(minutosDelDia / 60), minutosDelDia % 60);
}

/**
 * `T19:00:00-05:00`: la fecha y la hora de la zona del negocio con su desfase,
 * calculado (no escrito a mano); `FORMATO_INSTANTE_AGENDA_IA` lo exige.
 */
export function isoBogota(instante: Date): string {
  const p = calendarioBogota.partes(instante);
  const segundos = instante.getUTCSeconds();
  const local = Date.UTC(p.anio, p.mes - 1, p.dia, p.hora, p.minuto, segundos);
  const desfase = Math.round((local - (instante.getTime() - instante.getUTCMilliseconds())) / 60_000);
  const signo = desfase < 0 ? '-' : '+';
  const absoluto = Math.abs(desfase);
  const dos = (n: number) => String(n).padStart(2, '0');
  return `${p.anio}-${dos(p.mes)}-${dos(p.dia)}T${dos(p.hora)}:${dos(p.minuto)}:${dos(segundos)}${signo}${dos(Math.floor(absoluto / 60))}:${dos(absoluto % 60)}`;
}

/** Cómo mira `motivoRegla` a los profesionales del servicio. */
interface OpcionesProfesionales {
  /** Aplicar su «llenar el día desde» (la Agenda de la IA). */
  conLlenarDesde?: boolean;
  /** Para el interruptor general, igual que `evaluar`. */
  ignorarApagado?: boolean;
  /** Mirar solo a este profesional, sin su orden de llenado (para saber si le queda cupo desde su hora). */
  solo?: ProfesionalMotor;
}

export interface Evaluacion {
  motivo: MotivoAgendaIa | null;
  /** La franja del horario que contiene la hora pedida, si la hay. */
  franja: FranjaMotor | null;
}

export interface FranjaValida {
  franja: FranjaMotor;
  cupoLibre: number;
}

export class MotorAgendaIa {
  constructor(private readonly datos: DatosMotor) {}

  get ajustes(): AjustesMotor {
    return this.datos.ajustes;
  }

  /** la regla del servicio con que se armó el motor, o `null`. */
  get regla(): ReglaMotor | null {
    return this.datos.regla ?? null;
  }

  /** minutos de una cita: los de la regla del servicio o, sin ella, los de una franja. */
  get duracionCita(): number {
    return this.datos.regla?.duracionMin ?? this.datos.ajustes.franjaMin;
  }

  /**
   * ¿la regla del servicio deja ofrecer `[inicio, fin)`? Días, horas y profesionales (la duración la aplica
   * quien arma el intervalo). `null` si la deja o no hay regla.
   */
  motivoRegla(inicio: Date, fin: Date, opciones: OpcionesProfesionales = {}): MotivoAgendaIa | null {
    const regla = this.datos.regla;
    if (!regla) return null;
    const fecha = fechaBogota(inicio);
    if (regla.dias && !regla.dias.includes(diaSemanaDe(fecha))) return 'dia_off';
    const p = calendarioBogota.partes(inicio);
    const desde = p.hora * 60 + p.minuto;
    const hasta = desde + Math.round((fin.getTime() - inicio.getTime()) / 60_000);
    if (regla.desde && desde < minutosDe(regla.desde)) return 'fuera_de_horario';
    if (regla.hasta && hasta > minutosDe(regla.hasta)) return 'fuera_de_horario';
    const sinHorario = regla.sinHorarioDisponible !== false;
    if (regla.profesionales) {
      const quienes = opciones.solo ? [opciones.solo] : regla.profesionales;
      const alguno = quienes.some(
        e =>
          profesionalLibre(e, fecha, inicio, fin, desde, hasta, sinHorario) &&
          (opciones.solo || !opciones.conLlenarDesde || !antesDeLlenarDesde(e.llenarDesde, desde) || !this.quedaCupoDesde(e, fecha, opciones.ignorarApagado === true)),
      );
      if (!alguno) return 'lleno';
    }
    return null;
  }

  /** Por profesional, fecha e interruptor: ¿le queda algún cupo que la IA pueda ofrecer desde su «llenar el día desde»? */
  private readonly memoLlenar = new Map<ProfesionalMotor, Map<string, boolean>>();

  /**
   * ¿La IA podría ofrecer ese día algún cupo con `e` desde su «llenar el día desde»? Se evalúa cada franja del horario
   * desde esa hora como si solo existiera `e` y sin su propio orden de llenado (cupo, bloqueos, margen, regla y su
   * jornada). Se guarda por profesional y fecha: los datos del motor no cambian.
   */
  private quedaCupoDesde(e: ProfesionalMotor, fecha: string, ignorarApagado: boolean): boolean {
    if (!esHoraLlenarDesde(e.llenarDesde)) return false;
    const porFecha = this.memoLlenar.get(e) ?? new Map<string, boolean>();
    this.memoLlenar.set(e, porFecha);
    const clave = `${fecha}|${ignorarApagado}`;
    const guardado = porFecha.get(clave);
    if (guardado !== undefined) return guardado;
    const desde = minutosDe(e.llenarDesde);
    const queda = this.franjasDelDia(fecha).some(base => {
      if (minutosDe(base.desde) < desde) return false;
      const { motivo, franja } = this.evaluar(base.inicio, { ignorarApagado, solo: e });
      return motivo === null && franja !== null;
    });
    porFecha.set(clave, queda);
    return queda;
  }

  get hoy(): string {
    return fechaBogota(this.datos.ahora);
  }

  /** Hasta qué día se sabe qué es festivo: después no se ofrece nada. */
  get festivosConocidosHasta(): string {
    return ultimoFestivoConocido(this.datos.festivos);
  }

  esFestivoNacional(fecha: string): boolean {
    return this.datos.festivos.has(fecha);
  }

  horarioDe(diaSemana: number): HorarioMotor | null {
    return this.datos.horario.find(h => h.diaSemana === diaSemana) ?? null;
  }

  /** Las franjas del horario base de una fecha, aunque ese día esté bloqueado. */
  franjasDelDia(fecha: string): FranjaMotor[] {
    const horario = this.horarioDe(diaSemanaDe(fecha));
    if (!horario || !horario.activo) return [];
    const paso = this.datos.ajustes.franjaMin;
    const fin = minutosDe(horario.fin);
    const franjas: FranjaMotor[] = [];
    for (let desde = minutosDe(horario.inicio); desde + paso <= fin; desde += paso) {
      franjas.push(this.franja(fecha, desde, desde + paso));
    }
    return franjas;
  }

  bloqueoDelDia(fecha: string): BloqueoMotor | null {
    return this.datos.bloqueos.find(b => b.fecha === fecha && b.desde === null) ?? null;
  }

  /** Por qué no se atiende ese día, o `null` si se atiende. */
  motivoDelDia(fecha: string): MotivoAgendaIa | null {
    if (this.esFestivoNacional(fecha)) return 'festivo';
    const bloqueo = this.bloqueoDelDia(fecha);
    if (bloqueo) return MOTIVO_DE_BLOQUEO_AGENDA_IA[bloqueo.tipo];
    const horario = this.horarioDe(diaSemanaDe(fecha));
    if (!horario || !horario.activo) return 'dia_off';
    return null;
  }

  /** El bloqueo de franja que se cruza con `[desde, hasta)` (minutos del día), si lo hay. */
  bloqueoDeFranja(fecha: string, desde: number, hasta: number): BloqueoMotor | null {
    return (
      this.datos.bloqueos.find(
        b => b.fecha === fecha && b.desde !== null && b.hasta !== null && minutosDe(b.desde) < hasta && minutosDe(b.hasta) > desde,
      ) ?? null
    );
  }

  /**
   * (auditoría O2): ¿sigue valiendo una reserva YA apartada en `[inicio, fin)`? Solo lo que el panel puede cambiar
   * después de apartar: festivo, cierre, vacaciones, día off o bloqueo del día; el horario del día (la reserva ya no cabe
   * entre la apertura y el cierre) y un bloqueo que se cruce con la reserva. No mira el cupo (la propia reserva lo
   * ocupa), ni el margen ni el horizonte (pasa el tiempo), ni el interruptor general, ni la rejilla de franjas (se mira
   * el intervalo de la reserva). `null` si sigue valiendo.
   */
  motivoParaConfirmar(inicio: Date, fin: Date): MotivoAgendaIa | null {
    const fecha = fechaBogota(inicio);
    const motivoDia = this.motivoDelDia(fecha);
    if (motivoDia) return motivoDia;
    const horario = this.horarioDe(diaSemanaDe(fecha)) as HorarioMotor;
    const p = calendarioBogota.partes(inicio);
    const desde = p.hora * 60 + p.minuto;
    const hasta = desde + Math.round((fin.getTime() - inicio.getTime()) / 60_000);
    if (desde < minutosDe(horario.inicio) || hasta > minutosDe(horario.fin)) return 'fuera_de_horario';
    if (this.bloqueoDeFranja(fecha, desde, hasta)) return 'bloqueado';
    return null;
  }

  /** Cuántos intervalos ocupados se cruzan con `[inicio, fin)`. */
  ocupacion(inicio: Date, fin: Date): number {
    return this.datos.ocupados.filter(o => o.inicio.getTime() < fin.getTime() && o.fin.getTime() > inicio.getTime()).length;
  }

  /**
   * Por qué la IA no puede ofrecer ni apartar `inicio`, o `null` si puede.
   * `ignorarApagado` es para el calendario del panel, que muestra cómo quedaría
   * cada franja aunque el interruptor general esté apagado.
   */
  evaluar(inicio: Date, opciones: { ignorarApagado?: boolean; solo?: ProfesionalMotor } = {}): Evaluacion {
    const { ajustes, ahora } = this.datos;
    if (!opciones.ignorarApagado && !ajustes.activo) return { motivo: 'agenda_apagada', franja: null };
    if (inicio.getTime() <= ahora.getTime()) return { motivo: 'pasado', franja: null };

    const fecha = fechaBogota(inicio);
    if (diasEntre(this.hoy, fecha) >= ajustes.horizonteDias) return { motivo: 'fuera_de_horizonte', franja: null };
    if (fecha > this.festivosConocidosHasta) return { motivo: 'fuera_de_horizonte', franja: null };

    const motivoDia = this.motivoDelDia(fecha);
    if (motivoDia) return { motivo: motivoDia, franja: null };

    // El día se atiende, así que hay horario activo.
    const horario = this.horarioDe(diaSemanaDe(fecha)) as HorarioMotor;
    const p = calendarioBogota.partes(inicio);
    const minuto = p.hora * 60 + p.minuto;
    const abre = minutosDe(horario.inicio);
    const cierra = minutosDe(horario.fin);
    if (minuto < abre || minuto >= cierra) return { motivo: 'fuera_de_horario', franja: null };

    const desde = abre + Math.floor((minuto - abre) / ajustes.franjaMin) * ajustes.franjaMin;
    if (desde + ajustes.franjaMin > cierra) return { motivo: 'fuera_de_horario', franja: null };
    // la cita dura lo de la regla del servicio (sin regla, una franja: lo de siempre) y tiene que caber antes
    // del cierre.
    const hasta = desde + this.duracionCita;
    if (hasta > cierra) return { motivo: 'fuera_de_horario', franja: null };
    const franja = this.franja(fecha, desde, hasta);
    // «Llenar el día desde» de cada profesional.
    const motivoRegla = this.motivoRegla(franja.inicio, franja.fin, { conLlenarDesde: true, ignorarApagado: opciones.ignorarApagado, solo: opciones.solo });
    if (motivoRegla === 'dia_off') return { motivo: motivoRegla, franja: null };
    if (motivoRegla === 'fuera_de_horario') return { motivo: motivoRegla, franja };

    if (this.bloqueoDeFranja(fecha, desde, hasta)) return { motivo: 'bloqueado', franja };
    if (this.ocupacionMaxima(fecha, abre, desde, hasta) >= ajustes.capacidadFranja) return { motivo: 'lleno', franja };
    if (motivoRegla) return { motivo: motivoRegla, franja };
    // La hora pedida, no la de la franja: «en 90 minutos» va a una persona (prueba 4).
    if (inicio.getTime() < ahora.getTime() + ajustes.margenMin * 60_000) return { motivo: 'menos_de_margen', franja };
    // La IA solo aparta franjas enteras: una hora a mitad de franja no es una franja.
    if (inicio.getTime() !== franja.inicio.getTime()) return { motivo: 'fuera_de_horario', franja };
    return { motivo: null, franja };
  }

  cupoLibre(franja: FranjaMotor): number {
    const horario = this.horarioDe(diaSemanaDe(franja.fecha));
    const ocupacion = horario ? this.ocupacionMaxima(franja.fecha, minutosDe(horario.inicio), minutosDe(franja.desde), minutosDe(franja.hasta)) : this.ocupacion(franja.inicio, franja.fin);
    return Math.max(0, this.datos.ajustes.capacidadFranja - ocupacion);
  }

  /**
   * la ocupación de la franja más llena que toca la cita `[desde, hasta)` (minutos del día; las franjas salen de
   * `abre` con la duración de la franja). Una cita de una franja toca solo la suya: es `ocupacion` de siempre.
   */
  private ocupacionMaxima(fecha: string, abre: number, desde: number, hasta: number): number {
    const paso = this.datos.ajustes.franjaMin;
    let maxima = 0;
    for (let t = abre + Math.floor((desde - abre) / paso) * paso; t < hasta; t += paso) {
      maxima = Math.max(maxima, this.ocupacion(instanteBogota(fecha, t), instanteBogota(fecha, t + paso)));
    }
    return maxima;
  }

  /** Las franjas que la IA puede ofrecer de `desde` en adelante, `dias` días, en orden. */
  franjasValidas(desde: string, dias: number): FranjaValida[] {
    const validas: FranjaValida[] = [];
    for (let i = 0; i < dias; i++) {
      const fecha = sumarDias(desde, i);
      if (this.motivoDelDia(fecha)) continue;
      for (const base of this.franjasDelDia(fecha)) {
        // la franja que se ofrece es la de la cita (con la duración de la regla, si la hay).
        const { motivo, franja } = this.evaluar(base.inicio);
        if (motivo === null && franja) validas.push({ franja, cupoLibre: this.cupoLibre(franja) });
      }
    }
    return validas;
  }

  /**
   * Hasta 3 franjas válidas para ofrecer en lugar de `inicio` (Andrés 
   * «Si falla por cierre/cupo: ofrecer las siguientes franjas válidas»): las
   * siguientes a la pedida; si no hay ninguna, las primeras del horizonte.
   */
  alternativas(inicio: Date): FranjaValida[] {
    if (!this.datos.ajustes.activo) return [];
    const todas = this.franjasValidas(this.hoy, this.datos.ajustes.horizonteDias);
    const despues = todas.filter(v => v.franja.inicio.getTime() > inicio.getTime());
    return (despues.length > 0 ? despues : todas).slice(0, LIMITES_AGENDA_IA.alternativas);
  }

  private franja(fecha: string, desde: number, hasta: number): FranjaMotor {
    return { fecha, inicio: instanteBogota(fecha, desde), fin: instanteBogota(fecha, hasta), desde: horaDe(desde), hasta: horaDe(hasta) };
  }
}

/** ¿el profesional está libre en todo `[inicio, fin)` (minutos `desde`–`hasta` del día `fecha`)? */
function profesionalLibre(e: ProfesionalMotor, fecha: string, inicio: Date, fin: Date, desde: number, hasta: number, sinHorarioDisponible = true): boolean {
  // sin jornada cargada, cuenta solo si el negocio lo deja (por defecto sí).
  if (e.jornada.length === 0 && !sinHorarioDisponible) return false;
  if (e.puntuales.some(b => b.inicio.getTime() < fin.getTime() && b.fin.getTime() > inicio.getTime())) return false;
  const dia = diaSemanaDe(fecha);
  if (e.jornada.length > 0 && !e.jornada.some(j => j.diaSemana === dia && minutosDe(j.desde) <= desde && minutosDe(j.hasta) >= hasta)) return false;
  return !e.semanales.some(b => b.diaSemana === dia && minutosDe(b.desde) < hasta && minutosDe(b.hasta) > desde);
}
