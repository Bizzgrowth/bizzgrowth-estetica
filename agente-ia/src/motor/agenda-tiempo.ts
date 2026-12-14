/**
 * el día y la hora que pide la
 * cliente, en hora del negocio, para validarlos antes de pasar la agenda (sin el calendario de la IA) y para pedir la
 * franja al calendario (con él).
 *
 *  · C-10: con el calendario apagado, el día y la hora se validan contra el horario publicado (`HORARIO_ATENCION` de
 * negocio.ts; sábado con el marcador de) y los festivos del CRM (`FESTIVOS_NACIONALES`, la única lista: se
 *    importa, no se copia). Domingos y festivos, cerrado.
 *  · C-11: una cita a menos de 2 h (también «en 90 minutos», «en una hora y media», «ahorita») no se autoagenda: pasa a
 *    una persona en el mismo turno.
 *
 * Todo puro: el reloj se lee de `relojAgenda` (las pruebas lo fijan). la ciudad no tiene horario de verano (UTC−5).
 */
import { FESTIVOS_NACIONALES, nombreDelFestivo } from '../../../backend/src/modulos/protocolos/motor-protocolos';
import { HORARIO_ATENCION, horarioAtencion } from './negocio';
import { operacionNegocio } from '../nucleo/operacion-negocio';
import { normalizar } from './salida';

/** El reloj de la agenda (las pruebas lo fijan). */
export const relojAgenda = { ahora: (): Date => new Date() };

/** Margen mínimo para autoagendar. */
export const MARGEN_MINIMO_MIN = 120;

/**
 * el margen VIGENTE: el de «Reglas de la agenda de la IA» (un solo dueño, el mismo que aplica la agenda), que el
 * CRM publica al agente; sin leerlo nunca, `MARGEN_MINIMO_MIN` (lo de siempre).
 */
export function margenMinimoMin(): number {
  return operacionNegocio().margenMin;
}

const DESFASE_ZONA_MS = 5 * 3_600_000;
const DIAS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'] as const;
const DIAS_CON_TILDE = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'] as const;
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'] as const;
/** abreviados, en el mismo orden («sep» y «set» van aparte en `mesDe`). */
const MESES_CORTOS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'] as const;
const DAYS_EN = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
const MONTHS_EN = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'] as const;

/** Fecha (AAAA-MM-DD) y minutos del día en la ciudad del negocio de un instante. */
export function enZonaNegocio(instante: Date): { fecha: string; minutos: number; diaSemana: number } {
  const b = new Date(instante.getTime() - DESFASE_ZONA_MS);
  const fecha = b.toISOString().slice(0, 10);
  return { fecha, minutos: b.getUTCHours() * 60 + b.getUTCMinutes(), diaSemana: b.getUTCDay() };
}

/** Suma días a una fecha AAAA-MM-DD. */
export function sumarDias(fecha: string, dias: number): string {
  const d = new Date(`${fecha}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

/** Día de la semana (0 domingo) de una fecha AAAA-MM-DD. */
export function diaSemanaDe(fecha: string): number {
  return new Date(`${fecha}T12:00:00Z`).getUTCDay();
}

/** El instante ISO con el desfase de la ciudad del negocio (el formato de la agenda de la IA: `AAAA-MM-DDTHH:MM:00-05:00`). */
export function instanteNegocio(fecha: string, minutos: number): string {
  const h = String(Math.floor(minutos / 60)).padStart(2, '0');
  const m = String(minutos % 60).padStart(2, '0');
  return `${fecha}T${h}:${m}:00-05:00`;
}

/** Fecha y minutos del negocio de un instante ISO con zona. `null` si no se puede leer. */
export function deInstante(iso: string): { fecha: string; minutos: number } | null {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? enZonaNegocio(new Date(ms)) : null;
}

const NUMEROS: Readonly<Record<string, number>> = { una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };

/**
 * La fecha (AAAA-MM-DD, la ciudad) del día que dijo (`dia` de `datosDeAgenda`: «el jueves», «mañana», «el 25 de
 * diciembre», «lunes 26 octubre», «el 30»), o `null` si no es un día concreto («esta semana», «cualquier día»). Un día de
 * la semana es el próximo (hoy no cuenta: «el martes» dicho un martes es el de la semana siguiente). Una fecha sin año
 * que ya pasó es la del año siguiente.
 */
export function resolverDia(dia: string | null | undefined, ahora: Date = relojAgenda.ahora()): string | null {
  if (!dia) return null;
  const t = normalizar(dia).trim();
  const hoy = enZonaNegocio(ahora);
  // «de hoy en 8» (una semana), «de hoy en 15» (dos), «en 8 días», «dentro de 3 días». Antes que «hoy».
  const enDias = /\bde hoy en (\d{1,2}|ocho|quince)\b|\b(?:dentro de|en) (\d{1,2}|ocho|quince) dias\b/.exec(t);
  if (enDias) {
    const n = enDias[1] ?? enDias[2]!;
    const v = n === 'ocho' ? 8 : n === 'quince' ? 15 : Number(n);
    return sumarDias(hoy.fecha, v === 8 ? 7 : v === 15 ? 14 : v);
  }
  if (/\bpasado manana\b|\bday after tomorrow\b/.test(t)) return sumarDias(hoy.fecha, 2);
  if (/\bmanana\b|\btomorrow\b/.test(t)) return sumarDias(hoy.fecha, 1);
  if (/\bhoy\b|\btoday\b|\btonight\b/.test(t)) return hoy.fecha;
  // «27/11», «18-12», «27/11/2026».
  const barra = /\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?\b/.exec(t);
  if (barra) {
    const dd = Number(barra[1]);
    const mm = Number(barra[2]);
    if (dd < 1 || dd > 31 || mm < 1 || mm > 12) return null;
    const anioDicho = barra[3] ? (barra[3].length === 2 ? 2000 + Number(barra[3]) : Number(barra[3])) : null;
    const anio = anioDicho ?? Number(hoy.fecha.slice(0, 4));
    const f = (a: number) => `${a}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    if (new Date(`${f(anio)}T12:00:00Z`).getUTCDate() !== dd) return null;
    return anioDicho === null && f(anio) < hoy.fecha ? f(anio + 1) : f(anio);
  }
  // meses abreviados («15 dic») y «el primero de diciembre».
  const es = new RegExp(String.raw`\b(\d{1,2}|primero) (?:de )?(${MESES.join('|')}|setiembre|${MESES_CORTOS.join('|')})\b`).exec(t);
  const en = es ? null : new RegExp(String.raw`\b(${MONTHS_EN.join('|')}) (\d{1,2})(?:st|nd|rd|th)?\b`).exec(t);
  const mesDe = (m: string) => (m === 'setiembre' || m === 'set' || m === 'sept' ? 8 : MESES.includes(m as (typeof MESES)[number]) ? MESES.indexOf(m as (typeof MESES)[number]) : MESES_CORTOS.indexOf(m as (typeof MESES_CORTOS)[number]));
  const conMes = es ? { dd: es[1] === 'primero' ? 1 : Number(es[1]), mes: mesDe(es[2]!) } : en ? { dd: Number(en[2]), mes: MONTHS_EN.indexOf(en[1] as (typeof MONTHS_EN)[number]) } : null;
  if (conMes) {
    const { dd, mes } = conMes;
    if (dd < 1 || dd > 31 || mes < 0) return null;
    const anio = Number(hoy.fecha.slice(0, 4));
    const candidata = (a: number) => `${a}-${String(mes + 1).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    const esta = candidata(anio);
    if (new Date(`${esta}T12:00:00Z`).getUTCDate() !== dd) return null;
    return esta < hoy.fecha ? candidata(anio + 1) : esta;
  }
  const semana = new RegExp(String.raw`\b(${DIAS.join('|')}|${DAYS_EN.join('|')})\b`).exec(t);
  const numero = /\b(?:el )?(\d{1,2})\b/.exec(t);
  if (semana) {
    const objetivo = DIAS.includes(semana[1] as (typeof DIAS)[number]) ? DIAS.indexOf(semana[1] as (typeof DIAS)[number]) : DAYS_EN.indexOf(semana[1] as (typeof DAYS_EN)[number]);
    // «el viernes 30»: el número manda si cae ese día de la semana.: si no cae («el martes 18» con el 18 en
    // miércoles), no se adivina cuál de los dos quiso: ninguno (la IA vuelve a preguntar).
    if (numero) {
      const porNumero = resolverNumeroDelMes(Number(numero[1]), hoy.fecha);
      if (porNumero && diaSemanaDe(porNumero) === objetivo) return porNumero;
      if (porNumero) return null;
    }
    // «el viernes de la otra semana», «… de la próxima semana», «… de la semana que viene»: el de la semana
    // (lunes a domingo) que empieza el próximo lunes.
    if (/\bde la (?:otra|proxima|siguiente) semana\b|\bde la semana (?:que viene|entrante|siguiente)\b|\bnext week\b/.test(t)) {
      const hastaElLunes = (1 - hoy.diaSemana + 7) % 7 || 7;
      return sumarDias(hoy.fecha, hastaElLunes + ((objetivo + 6) % 7));
    }
    let delta = (objetivo - hoy.diaSemana + 7) % 7;
    if (delta === 0) delta = /\beste\b|\bthis\b/.test(t) ? 0 : 7;
    // «el otro martes»: el de la semana siguiente al próximo.
    if (/\bel otro\b/.test(t)) delta += 7;
    return sumarDias(hoy.fecha, delta);
  }
  if (numero && /^\W*(?:el )?\d{1,2}\W*$/.test(t)) return resolverNumeroDelMes(Number(numero[1]), hoy.fecha);
  return null;
}

/** «el 30»: ese día de este mes si no pasó; si no, del siguiente. */
function resolverNumeroDelMes(dd: number, hoy: string): string | null {
  if (dd < 1 || dd > 31) return null;
  for (let i = 0; i < 2; i++) {
    const base = new Date(`${hoy.slice(0, 7)}-01T12:00:00Z`);
    base.setUTCMonth(base.getUTCMonth() + i);
    const f = `${base.toISOString().slice(0, 7)}-${String(dd).padStart(2, '0')}`;
    const d = new Date(`${f}T12:00:00Z`);
    if (Number.isNaN(d.getTime()) || d.getUTCDate() !== dd) continue;
    if (f >= hoy) return f;
  }
  return null;
}

/**
 * Los minutos del día (la ciudad) de la hora que dijo (`hora` de `datosDeAgenda`: «a las 3 pm», «15:00», «a las 9»,
 * «a las tres y media», «12m», «al mediodía»), o `null` si no es una hora exacta («en la tarde», «después de las 3»).
 * Sin a. m. ni p. m., de 1 a 7 es de la tarde (el negocio abre a las 8) y de 8 a 11, de la mañana. [SUPUESTO ]
 */
export function resolverHora(hora: string | null | undefined): number | null {
  if (!hora) return null;
  const t = normalizar(hora).replace(/\b([ap])\.? ?m\.?(?=\s|$|[,.!?])/g, '$1m').trim();
  // «desde las 2», «hasta las 11» y «entre 2 y 4» son un rango, no una hora exacta.
  if (/\b(?:despues|antes|luego|a partir) de\b|\b(?:desde|hasta|entre)\b|\bafter\b|\bbefore\b/.test(t)) return null;
  if (/\b(?:al )?medio ?dia\b|\b12 ?m\b|\bnoon\b/.test(t)) return 12 * 60;
  // «a las 2 30» = 2:30.
  const num = /\b(\d{1,2})(?:[:.](\d{2})| (00|15|30|45)\b)?\s*(am|pm)?\b/.exec(t);
  const palabra = /\b(una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b( y media| y cuarto)?/.exec(t);
  let h: number;
  let m = 0;
  let sufijo: string | null = null;
  if (num) {
    h = Number(num[1]);
    m = num[2] ? Number(num[2]) : num[3] ? Number(num[3]) : 0;
    // «7 y media am»: el am/pm puede venir después de la fracción.
    sufijo = num[4] ?? (/\bpm\b/.test(t) ? 'pm' : /\bam\b/.test(t) ? 'am' : null);
  } else if (palabra) {
    h = NUMEROS[palabra[1]!] ?? -1;
    m = palabra[2] === ' y media' ? 30 : palabra[2] === ' y cuarto' ? 15 : 0;
  } else return null;
  // «y media», «y cuarto», «y 15», «menos cuarto» también con la hora en cifras.
  if (m === 0) {
    const fraccion = /\by (media|cuarto|([0-5]\d))\b|\bmenos cuarto\b|\bun cuarto para\b/.exec(t);
    if (fraccion?.[1] === 'media') m = 30;
    else if (fraccion?.[1] === 'cuarto') m = 15;
    else if (fraccion?.[2]) m = Number(fraccion[2]);
    else if (fraccion) {
      h -= 1;
      m = 45;
    }
  }
  if (h < 0 || h > 23 || m > 59) return null;
  const tarde = sufijo === 'pm' || /\bde la (?:tarde|tardecita|noche)\b|\bin the (?:afternoon|evening)\b/.test(t);
  const manana = sufijo === 'am' || /\bde la manan(?:a|ita)\b|\bin the morning\b/.test(t);
  // «a las 12 de la noche» es medianoche (fuera de horario), no mediodía.
  if (h === 12 && /\bde la noche\b|\bmidnight\b/.test(t)) return 0;
  if (h <= 12) {
    if (tarde && h < 12) h += 12;
    else if (manana && h === 12) h = 0;
    else if (!tarde && !manana && h >= 1 && h <= 7) h += 12;
  }
  return h * 60 + m;
}

/**
 * C-11: un tiempo relativo para hoy en minutos desde ahora («en 90 minutos», «dentro de una hora y media», «en media
 * hora», «en 2 horas», «ahorita», «ya mismo»; en inglés «in 90 minutes», «right now»), o `null`. «Ahorita no» no lo es,
 * ni «lo antes posible» (R11, G02).
 */
export function tiempoRelativo(textoNormalizado: string): number | null {
  const t = textoNormalizado;
  if (/\b(?:ahorita|ahora|ya) no\b/.test(t)) return null;
  const minutos = /\b(?:dentro de|en|in) (\d{1,3}) ?(?:minutos?|mins?|minutes?)\b/.exec(t);
  if (minutos) return Number(minutos[1]);
  if (/\b(?:dentro de |en )?(?:una |1 )?hora y media\b|\bin an hour and a half\b|\bin (?:1|one)[.,]5 hours?\b/.test(t) && /\b(?:dentro de|en|in)\b/.test(t)) return 90;
  if (/\b(?:dentro de|en) media hora\b|\bin half an hour\b/.test(t)) return 30;
  const horas = /\b(?:dentro de|en|in) (\d{1,2}|una|un|dos|tres|cuatro|an|one|two|three|four) (?:horas?|hours?)( y media)?\b/.exec(t);
  if (horas) {
    const n = /^\d+$/.test(horas[1]!) ? Number(horas[1]) : horas[1] === 'un' || horas[1] === 'an' ? 1 : (NUMEROS[horas[1]!] ?? 1);
    return n * 60 + (horas[2] ? 30 : 0);
  }
  // R11 (G02, conv. 440): «lo antes posible», «lo más pronto posible» y «asap» piden el primer cupo libre, no una cita
  // ahora mismo: no son un tiempo relativo (antes devolvían 0 y un domingo pasaba a una asesora «para hoy mismo»). Sin día
  // ni hora, la agenda ofrece sus horarios, que empiezan por el más pronto (`tresOpciones`).
  if (/\bahorita\b|\bya mismo\b|\bahora mismo\b|\bde inmediato\b|\bpara ya\b|\bright now\b/.test(t)) return 0;
  return null;
}

/** Por qué el horario publicado no permite ese día u hora (C-10), o `null`. */
export type MotivoHorario = 'festivo' | 'domingo' | 'antes_de_abrir' | 'despues_de_cerrar' | 'pasado';

/**
 * C-10: ¿abre el negocio ese día (y a esa hora, si se sabe)? Contra `HORARIO_ATENCION` y `FESTIVOS_NACIONALES`. Una hora
 * en la última franja (que empieza a la hora de cierre o después) ya está cerrada. `pasado`: la fecha y la hora ya pasaron.
 * `horario`: el publicado salvo para, que pasa `HORARIO_CHAT_PERSONAS` (negocio.ts; sábado hasta la 1:00 p. m.).
 */
export function fueraDelHorarioPublicado(fecha: string, minutos: number | null, ahora: Date = relojAgenda.ahora(), festivos: ReadonlySet<string> = FESTIVOS_NACIONALES, horario: typeof HORARIO_ATENCION = horarioAtencion()): MotivoHorario | null {
  const hoy = enZonaNegocio(ahora);
  if (fecha < hoy.fecha || (fecha === hoy.fecha && minutos !== null && minutos < hoy.minutos)) return 'pasado';
  if (festivos.has(fecha)) return 'festivo';
  const ventana = horario[diaSemanaDe(fecha)];
  if (!ventana) return 'domingo';
  if (minutos === null) return null;
  if (minutos < ventana[0]) return 'antes_de_abrir';
  if (minutos >= ventana[1]) return 'despues_de_cerrar';
  return null;
}

/** C-11: ¿empieza antes del margen (2 h desde ahora)? Sin pasar (lo que ya pasó lo dice `fueraDelHorarioPublicado`). */
export function antesDelMargen(fecha: string, minutos: number, ahora: Date = relojAgenda.ahora(), margenMin = margenMinimoMin()): boolean {
  const pedida = Date.parse(instanteNegocio(fecha, minutos));
  return pedida >= ahora.getTime() - 5 * 60_000 && pedida < ahora.getTime() + margenMin * 60_000;
}

/** «9:00 a. m.», «3:30 p. m.», «12:00 p. m.» (como DATOS_NEGOCIO). */
export function horaHumana(minutos: number): string {
  const h = Math.floor(minutos / 60);
  const m = String(minutos % 60).padStart(2, '0');
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m} ${h < 12 ? 'a. m.' : 'p. m.'}`;
}

/** «a las 9:00 a. m.», «a la 1:00 p. m.». */
/**
 * P2 (NG4: «…el martes desde las 8:00 a. m.. Si es…»): una frase con su punto final, sin duplicarlo cuando ya termina en
 * punto (una hora «a. m.» o «p. m.», una abreviatura). Lo mismo que hace `textoCuandoEscribe`. Pura.
 */
export function conPuntoFinal(frase: string): string {
  return frase.endsWith('.') ? frase : `${frase}.`;
}

export function aLaHora(minutos: number): string {
  const h12 = Math.floor(minutos / 60) % 12 === 0 ? 12 : Math.floor(minutos / 60) % 12;
  return `${h12 === 1 ? 'a la' : 'a las'} ${horaHumana(minutos)}`;
}

/** «hoy», «mañana», «el martes 3 de noviembre». */
export function diaHumano(fecha: string, ahora: Date = relojAgenda.ahora()): string {
  const hoy = enZonaNegocio(ahora).fecha;
  if (fecha === hoy) return 'hoy';
  if (fecha === sumarDias(hoy, 1)) return 'mañana';
  const d = new Date(`${fecha}T12:00:00Z`);
  return `el ${DIAS_CON_TILDE[d.getUTCDay()]} ${d.getUTCDate()} de ${MESES[d.getUTCMonth()]}`;
}

/** «del martes 3 de noviembre», «de hoy», «de mañana» (para «el cupo del …»). */
export function delDia(fecha: string, ahora: Date = relojAgenda.ahora()): string {
  const d = diaHumano(fecha, ahora);
  return d.startsWith('el ') ? `del ${d.slice(3)}` : `de ${d}`;
}

/**
 * Contrae «de el» y «a el» (con «de» o «a» sueltos antes de un día que empieza por «el»): «el cupo de el martes 1 de
 * diciembre» pasa a «el cupo del martes 1 de diciembre». Solo para frases que arma el código con una fecha; no se aplica al
 * texto del modelo ni al del cliente. Pura.
 */
export function contraerDeEl(frase: string): string {
  return frase.replace(/\b(de|a|De|A) el\b/g, (_m, p: string) => `${p}l`);
}

/** «el martes 3 de noviembre a las 9:00 a. m.» de un instante ISO de la agenda. */
export function franjaHumana(iso: string, ahora: Date = relojAgenda.ahora()): string {
  const b = deInstante(iso);
  return b ? `${diaHumano(b.fecha, ahora)} ${aLaHora(b.minutos)}` : iso;
}

/**
 * (sandbox: «¿y el domingo o el lunes?» → «no tengo espacios disponibles», y «¿por qué el lunes no?» → lo mismo,
 * idéntico): POR QUÉ el negocio no atiende ese día, para decírselo al cliente. Festivo con su nombre («El lunes 16 de
 * noviembre es festivo (Independencia de Cartagena)»), domingo («Los domingos no atendemos») o un día sin horario publicado.
 * `null` si ese día sí se atiende (si no hay espacios es por cupo, no por cierre). Pura.
 */
export function porQueNoSeAtiende(fecha: string, ahora: Date = relojAgenda.ahora(), festivos: ReadonlySet<string> = FESTIVOS_NACIONALES, horario: typeof HORARIO_ATENCION = horarioAtencion()): string | null {
  const dia = diaHumano(fecha, ahora);
  const conMayuscula = dia.charAt(0).toUpperCase() + dia.slice(1);
  if (festivos.has(fecha)) {
    const nombre = nombreDelFestivo(fecha);
    return `${conMayuscula} es festivo${nombre ? ` (${nombre})` : ''} y ese día no atendemos`;
  }
  if (diaSemanaDe(fecha) === 0) return dia === 'hoy' || dia === 'mañana' ? `${conMayuscula} es domingo y los domingos no atendemos` : 'Los domingos no atendemos';
  if (!horario[diaSemanaDe(fecha)]) return `${conMayuscula} no atendemos`;
  return null;
}

/** Varias razones en una frase: «Los domingos no atendemos y el lunes 16 de noviembre es festivo (…)». Pura. */
export function unirRazones(razones: readonly string[]): string {
  const todas = [...new Set(razones)];
  if (!todas.length) return '';
  // Con varias, la forma corta del festivo («… es festivo (Navidad)»), para no encadenar «y… y».
  const unicas = todas.length > 1 ? todas.map((r) => r.replace(/ y ese día no atendemos$/, '')) : todas;
  const resto = unicas.slice(1).map((r) => (r.startsWith('Los ') || r.startsWith('El ') || r.startsWith('Hoy') || r.startsWith('Mañana') ? r.charAt(0).toLowerCase() + r.slice(1) : r));
  return [unicas[0], ...resto].join(resto.length > 1 ? ', ' : ' y ').replace(/, ([^,]*)$/, ' y $1') + '.';
}

/** Los festivos de los próximos `dias` días con su nombre: «lunes 16 de noviembre (Independencia de Cartagena)». Pura. */
export function proximosFestivos(ahora: Date = relojAgenda.ahora(), dias = 35, festivos: ReadonlySet<string> = FESTIVOS_NACIONALES): string[] {
  const hoy = enZonaNegocio(ahora).fecha;
  const hasta = sumarDias(hoy, dias);
  return [...festivos]
    .filter((f) => f >= hoy && f <= hasta)
    .sort()
    .map((f) => {
      const d = new Date(`${f}T12:00:00Z`);
      const nombre = nombreDelFestivo(f);
      return `${DIAS_CON_TILDE[d.getUTCDay()]} ${d.getUTCDate()} de ${MESES[d.getUTCMonth()]}${nombre ? ` (${nombre})` : ''}`;
    });
}

/**
 * (auditoría de zona horaria, hallazgo 1; e2e con el modelo real: confundió «mañana» con otro día): la fecha y la
 * hora del negocio para el modelo, que no sabe qué día es. «Hoy es jueves 12 de noviembre de 2026, 3:36 a. m. (hora de
 * la ciudad). Mañana es viernes 13 de noviembre.» y, si hoy o mañana es domingo o festivo, que el negocio no atiende. Pura.
 */
export function fechaParaElModelo(ahora: Date = relojAgenda.ahora(), festivos: ReadonlySet<string> = FESTIVOS_NACIONALES): string {
  const b = enZonaNegocio(ahora);
  const dia = (fecha: string) => {
    const d = new Date(`${fecha}T12:00:00Z`);
    return `${DIAS_CON_TILDE[d.getUTCDay()]} ${d.getUTCDate()} de ${MESES[d.getUTCMonth()]}`;
  };
  const cerrado = (fecha: string) => diaSemanaDe(fecha) === 0 || festivos.has(fecha);
  const manana = sumarDias(b.fecha, 1);
  const avisos = [
    cerrado(b.fecha) ? `Hoy es ${diaSemanaDe(b.fecha) === 0 ? 'domingo' : 'festivo'}: el negocio no atiende hoy.` : '',
    cerrado(manana) ? `Mañana es ${diaSemanaDe(manana) === 0 ? 'domingo' : 'festivo'}: el negocio no atiende mañana.` : '',
  ].filter(Boolean);
  return [
    `FECHA Y HORA: Hoy es ${dia(b.fecha)} de ${b.fecha.slice(0, 4)}, ${horaHumana(b.minutos)} (hora del negocio, Colombia). Mañana es ${dia(manana)}.`,
    ...avisos,
    // (sandbox: «¿por qué no?» → «No tengo la agenda del lunes a la vista»): el modelo sabe que domingos y
    // festivos no se atiende y cuáles son los próximos, para explicar el porqué en vez de decir que no sabe.
    `El negocio no atiende domingos ni festivos de Colombia.${proximosFestivos(ahora, 35, festivos).length ? ` Próximos festivos: ${proximosFestivos(ahora, 35, festivos).join(', ')}.` : ''} Si el cliente pregunta por qué un día no hay atención y es domingo o festivo, díselo con ese motivo; nunca digas que no tienes la agenda ni que está fuera de tu alcance.`,
    'Usa esta fecha para entender «hoy», «mañana» o un día de la semana; los horarios disponibles solo los da el sistema.',
    // el modelo reescribía la lista de horarios con el año («jueves 12 de noviembre de 2026»).
    'Al escribirle fechas al cliente no pongas el año.',
  ].join(' ');
}

/**
 * quita el año del año en curso o del siguiente de las fechas que escribe el modelo («12 de noviembre
 * de 2026» → «12 de noviembre»), como las escribe el código. Otro año (una fecha de nacimiento, «en 2019») no se toca. Pura.
 */
export function sinElAnio(texto: string, ahora: Date = relojAgenda.ahora()): string {
  const anio = Number(enZonaNegocio(ahora).fecha.slice(0, 4));
  const meses = [...MESES, 'setiembre'].join('|');
  return texto.replace(new RegExp(String.raw`\b(\d{1,2} de (?:${meses}))(?:,? (?:de|del) |, )(\d{4})\b`, 'giu'), (todo, fecha: string, a: string) =>
    Number(a) === anio || Number(a) === anio + 1 ? fecha : todo,
  );
}

/**
 * (punto 12, e2e: «¿Qué día es hoy?» un jueves → «Hoy es domingo»): corrige «hoy es <día>», «hoy <día>»,
 * «mañana es <día>» y «pasado mañana es <día>» con el día real de la ciudad del negocio. Devuelve el texto (igual si no había error). Pura.
 */
export function conElDiaReal(texto: string, ahora: Date = relojAgenda.ahora()): string {
  const hoy = enZonaNegocio(ahora).fecha;
  const nombre = (fecha: string) => DIAS_CON_TILDE[diaSemanaDe(fecha)]!;
  const reales: Record<string, string> = { hoy: nombre(hoy), 'mañana': nombre(sumarDias(hoy, 1)), 'pasado mañana': nombre(sumarDias(hoy, 2)) };
  return texto.replace(
    /\b(pasado mañana|pasado manana|hoy|mañana|manana)(\s+es|,)?\s+(lunes|martes|miércoles|miercoles|jueves|viernes|sábado|sabado|domingo)\b/giu,
    (todo, cuando: string, verbo: string | undefined, dia: string) => {
      const clave = normalizar(cuando) === 'pasado manana' ? 'pasado mañana' : normalizar(cuando) === 'manana' ? 'mañana' : 'hoy';
      const real = reales[clave]!;
      if (normalizar(dia) === normalizar(real)) return todo;
      const conMayuscula = /^\p{Lu}/u.test(dia) ? real.charAt(0).toUpperCase() + real.slice(1) : real;
      return `${cuando}${verbo ?? ''} ${conMayuscula}`;
    },
  );
}
