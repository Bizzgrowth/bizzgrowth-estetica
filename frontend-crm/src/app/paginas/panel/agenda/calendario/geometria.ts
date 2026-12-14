import type {
  BloqueoCalendario,
  CalendarioAgenda,
  CitaCalendario,
  ProfesionalCalendario,
  EstadoVisualCita,
  ReservaIaCalendario,
  TipoCita,
} from '@bizzgrowth-crm/contratos';
import {
  ETIQUETA_DIA_SEMANA,
  ETIQUETA_TIPO_CITA as ETIQUETA_TIPO_CITA_GENERAL,
  NOMBRES_MES,
  hoyNegocio,
  sumarDias, desfaseNegocio } from '../../../../core/shared/utilidades/formato';

/**
 * Geometría del calendario de la agenda (vistas Día y Semana).
 *
 * Funciones puras: convierten horas e instantes en píxeles y arman las
 * columnas a partir de `CalendarioAgenda`. Viven aparte de los componentes
 * para probarlas sin pintar nada y para que la rejilla (Q) y la página (R)
 * calculen igual.
 *
 * Todo va en hora del negocio (la zona de `config.js`); el desfase de cada día
 * se calcula con `desfaseNegocio`. La hora del navegador no cuenta.
 */

/** Alto de una hora en la rejilla. 58 px dejan legibles tres líneas en un bloque de una hora. */
export const PX_POR_HORA = 58;

const MS_MINUTO = 60_000;
const MINUTOS_DIA = 24 * 60;

/** Primera y última hora de la rejilla, `HH:MM` del negocio (el fin puede ser `24:00`). */
export interface HorarioRejilla {
  inicio: string;
  fin: string;
}

/**
 * Tramo de una columna fuera de la jornada o en pausa, ya en píxeles.
 *
 * **Solo informa**: se pinta para que se vea, pero no impide agendar ahí.
 * a mano solo se impide agendar a un
 * profesional que ya está ocupado (otra cita que se cruza). La jornada, los
 * bloqueos del profesional, los festivos y los cierres del negocio no
 * frenan al personal; el backend tampoco los valida.
 */
export interface ZonaNoDisponible {
  top: number;
  alto: number;
  /** Texto en español para el rótulo y el lector de pantalla («Almuerzo», «Festivo»…). */
  motivo: string;
  tipo: 'fuera_de_horario' | 'almuerzo' | 'congreso' | 'vacaciones' | 'otro' | 'festivo' | 'cierre' | 'bloqueo' | 'off';
}

export interface CabeceraColumna {
  tipo: 'profesional' | 'dia' | 'ia';
  titulo: string;
  subtitulo: string | null;
  iniciales: string | null;
  color: string | null;
  foto: string | null;
  /** Citas (o reservas, en la columna de la IA) de la columna. */
  conteo: number;
  esHoy: boolean;
  /** Número del día del mes en la vista Semana; null en las demás. */
  numeroDia: number | null;
  /** profesional sin horario habitual cargado: la cabecera lo dice con «Sin horario · Configurar». */
  sinHorario?: boolean;
}

export interface ColumnaAgenda {
  clave: string;
  /** AAAA-MM-DD. */
  fecha: string;
  profesionalId: string | null;
  intervaloMinutos: number;
  cabecera: CabeceraColumna;
  citas: CitaCalendario[];
  zonas: ZonaNoDisponible[];
  reservasIa: ReservaIaCalendario[];
  /** Se puede crear una cita haciendo clic en ella (la de la IA no). */
  agendable: boolean;
}

//*********************************//
//****  Rótulos                ****//
//*********************************//

/** Texto de cada estado visual de la cita, el que nombró el usuario. */
export const ETIQUETA_ESTADO_VISUAL: Readonly<Record<EstadoVisualCita, string>> = {
  por_confirmar: 'Por confirmar',
  confirmada: 'Confirmada',
  en_atencion: 'En atención',
  atendida: 'Atendida',
  sin_llegar: 'Sin llegar',
  no_asistio: 'No asistió',
};

/**
 * Lo que se pinta cuando la API no manda el nombre del cliente: quien
 * consulta ve la cita (`cita:leer`) pero no tiene `cliente:leer` sobre ella
 * (protección de datos). El panel no tiene de dónde sacar más: no recibe nada cifrado.
 */
export const CLIENTE_SIN_NOMBRE = 'Cliente';

/** Cuando la cita es de otra persona del equipo y quien mira solo ve las suyas: dice por qué no va el nombre. */
export const CLIENTE_DE_OTRA = 'Cliente de otra asesora';

/** Nombre del cliente de una cita; si no se puede ver, «Cliente de otra asesora» o «Cliente». */
export function nombreClienteVisible(cita: Pick<CitaCalendario, 'clienteNombre' | 'sinNombre'>): string {
  if (cita.clienteNombre) return cita.clienteNombre;
  return cita.sinNombre === 'otra_persona' ? CLIENTE_DE_OTRA : CLIENTE_SIN_NOMBRE;
}

const DIAS_PLURAL = ['domingos', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábados'];

/**
 * Si la cita cae fuera del horario del profesional, la frase que lo dice con el horario de ese día; `null` si cabe
 * entera en una franja (las que se tocan cuentan como una) o si no tiene horario cargado. Se puede agendar igual.
 */
export function fueraDeHorario(cita: Pick<CitaCalendario, 'inicio' | 'fin'>, profesional: Pick<ProfesionalCalendario, 'nombre' | 'franjas'> | null): string | null {
  if (!profesional || profesional.franjas.length === 0) return null;
  const fecha = fechaNegocioDe(cita.inicio);
  const dia = new Date(`${fecha}T12:00:00Z`).getUTCDay();
  const desde = minutoNegocio(cita.inicio);
  const hasta = fechaNegocioDe(cita.fin) === fecha ? minutoNegocio(cita.fin) : 24 * 60;
  const aMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  const unidas: { desde: number; hasta: number }[] = [];
  for (const f of profesional.franjas
    .filter(f => f.diaSemana === dia)
    .map(f => ({ desde: aMin(f.horaInicio), hasta: aMin(f.horaFin) }))
    .sort((a, b) => a.desde - b.desde)) {
    const ultima = unidas[unidas.length - 1];
    if (ultima && f.desde <= ultima.hasta) ultima.hasta = Math.max(ultima.hasta, f.hasta);
    else unidas.push(f);
  }
  if (unidas.some(f => f.desde <= desde && f.hasta >= hasta)) return null;
  if (unidas.length === 0) return `Fuera del horario de ${profesional.nombre}: los ${DIAS_PLURAL[dia]} no atiende.`;
  const legible = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
  return `Fuera del horario de ${profesional.nombre}: ese día atiende de ${unidas.map(f => `${legible(f.desde)} a ${legible(f.hasta)}`).join(' y de ')}.`;
}

/** Minuto del día en hora del negocio (UTC−5 todo el año). */
function minutoNegocio(iso: string): number {
  const local = new Date(Date.parse(iso) - 5 * 3_600_000);
  return local.getUTCHours() * 60 + local.getUTCMinutes();
}

/** Los mismos rótulos de `formato.ts` (un solo sitio), con el tipo cerrado de la cita. */
export const ETIQUETA_TIPO_CITA = ETIQUETA_TIPO_CITA_GENERAL as Readonly<Record<TipoCita, string>>;

/** Rótulo de cada clase de zona no disponible. */
const ETIQUETA_ZONA: Readonly<Record<ZonaNoDisponible['tipo'], string>> = {
  fuera_de_horario: 'Fuera de horario',
  almuerzo: 'Almuerzo',
  congreso: 'Congreso',
  vacaciones: 'Vacaciones',
  otro: 'Bloqueado',
  festivo: 'Festivo',
  cierre: 'Cierre del negocio',
  bloqueo: 'Bloqueo del negocio',
  off: 'Día sin atención',
};

/** Especialidades conocidas; las demás se leen del código («consultoria» → «Consultoria»). */
const ETIQUETA_ESPECIALIDAD: Readonly<Record<string, string>> = {
  consultoria: 'Consultoría',
  dermatologia: 'Dermatología',
  cosmetologia: 'Cosmetología',
};

export function especialidadLegible(codigo: string | undefined): string | null {
  if (!codigo) return null;
  const conocida = ETIQUETA_ESPECIALIDAD[codigo];
  if (conocida) return conocida;
  const texto = codigo.replace(/_/gu, ' ').trim();
  return texto ? texto.charAt(0).toLocaleUpperCase('es-CO') + texto.slice(1) : null;
}

//*********************************//
//****  Horas e instantes      ****//
//*********************************//

/** «09:30» → 570. Acepta «24:00» como fin del día. */
export function minutosDeHora(hora: string): number {
  const [h, m] = hora.split(':');
  return Number(h) * 60 + Number(m ?? 0);
}

/** Instante de la medianoche del negocio de una fecha AAAA-MM-DD, en ms. */
function medianoche(fecha: string): number {
  return Date.parse(`${fecha}T00:00:00${desfaseNegocio(fecha, '00:00')}`);
}

/** Minutos de un instante contados desde la medianoche de `fecha` (pueden salir del día). */
function minutosDesde(fecha: string, iso: string): number {
  return (Date.parse(iso) - medianoche(fecha)) / MS_MINUTO;
}

/** Día del negocio de un instante, AAAA-MM-DD. */
export function fechaNegocioDe(instante: Date | string): string {
  const ms = typeof instante === 'string' ? Date.parse(instante) : instante.getTime();
  return new Date(ms - 5 * 60 * MS_MINUTO).toISOString().slice(0, 10);
}

/** 0 domingo … 6 sábado de una fecha AAAA-MM-DD, como `FranjaCalendario.diaSemana`. */
export function diaSemanaDe(fecha: string): number {
  return new Date(`${fecha}T12:00:00Z`).getUTCDay();
}

/** El lunes (AAAA-MM-DD) de la semana de una fecha del negocio. La semana va de lunes a domingo. */
export function lunesDe(fecha: string): string {
  // Domingo (0) retrocede 6 días; lunes (1), 0; sábado (6), 5.
  return sumarDias(fecha, -((diaSemanaDe(fecha) + 6) % 7));
}

/** Lunes a domingo de la semana de `fecha`: 7 días, dentro del máximo de 14 de la API. */
export function rangoSemana(fecha: string): { desde: string; hasta: string } {
  const desde = lunesDe(fecha);
  return { desde, hasta: sumarDias(desde, 6) };
}

/**
 * Título de la vista Semana: «16 – 21 de noviembre»; si cruza de mes,
 * «30 de noviembre – 5 de diciembre»; si cruza de año, cada extremo con su
 * año.
 *
 * @param ultimoConColumna Último día con columna (el último que se atiende).
 *   Si llega, el título termina ahí y no en el domingo que nadie ve.
 */
export function textoPeriodoSemana(desde: string, hasta: string, ultimoConColumna?: string | null): string {
  const fin = ultimoConColumna ?? hasta;
  const [a1, m1, d1] = desde.split('-').map(Number) as [number, number, number];
  const [a2, m2, d2] = fin.split('-').map(Number) as [number, number, number];
  // Meses de la única lista (formato.ts), no de `toLocaleDateString`: el texto
  // se arma por piezas y así no depende de cómo formatee cada navegador.
  const mes = (numero: number) => NOMBRES_MES[numero - 1] ?? '';
  if (desde === fin) return `${d1} de ${mes(m1)}`;
  if (a1 !== a2) return `${d1} de ${mes(m1)} de ${a1} – ${d2} de ${mes(m2)} de ${a2}`;
  if (m1 !== m2) return `${d1} de ${mes(m1)} – ${d2} de ${mes(m2)}`;
  return `${d1} – ${d2} de ${mes(m2)}`;
}

/**
 * «9:05» de un instante, en hora del negocio: la hora corta de los bloques y
 * de cualquier pieza del calendario que necesite la hora sin «a. m.». Una
 * sola conversión para que el bloque, el panel y la rejilla no difieran.
 */
export function horaCortaNegocio(iso: string): string {
  const pared = new Date(Date.parse(iso) - 5 * 60 * MS_MINUTO);
  return `${pared.getUTCHours()}:${String(pared.getUTCMinutes()).padStart(2, '0')}`;
}

function aPx(minutos: number): number {
  return (minutos * PX_POR_HORA) / 60;
}

/**
 * Posición de un tramo dentro de la columna de `fecha`, recortado a la
 * rejilla: lo que empieza antes de la primera hora o termina después de la
 * última se dibuja hasta el borde, no fuera de la columna.
 */
export function posicion(inicioIso: string, finIso: string, fecha: string, horario: HorarioRejilla): { top: number; alto: number } {
  const desde = minutosDeHora(horario.inicio);
  const hasta = minutosDeHora(horario.fin);
  const a = Math.max(minutosDesde(fecha, inicioIso), desde);
  const b = Math.min(minutosDesde(fecha, finIso), hasta);
  return { top: aPx(Math.min(a, hasta) - desde), alto: aPx(Math.max(0, b - a)) };
}

/** Minutos desde la medianoche que corresponden a un desplazamiento en px, sin salirse de la rejilla. */
export function minutosEnRejilla(offsetPx: number, horario: HorarioRejilla): number {
  const desde = minutosDeHora(horario.inicio);
  const hasta = minutosDeHora(horario.fin);
  const minutos = desde + (offsetPx * 60) / PX_POR_HORA;
  return Math.round(Math.min(hasta, Math.max(desde, minutos)));
}

/**
 * Lleva unos minutos al inicio de su intervalo (contado desde la medianoche):
 * un clic a las 9:47 con intervalo de 30 propone las 9:30, la casilla en la
 * que cayó, y no las 10:00.
 */
export function ajustarAIntervalo(minutos: number, intervalo: number): number {
  if (!Number.isFinite(intervalo) || intervalo <= 0) return minutos;
  return Math.floor(minutos / intervalo) * intervalo;
}

/** Instante ISO de una fecha y unos minutos desde su medianoche del negocio. */
export function isoEn(fecha: string, minutosDesdeMedianoche: number): string {
  return new Date(medianoche(fecha) + minutosDesdeMedianoche * MS_MINUTO).toISOString();
}

/** Top de la línea de la hora actual, o null si `ahora` no es de ese día o cae fuera de la rejilla. */
export function lineaAhora(ahora: Date, fecha: string, horario: HorarioRejilla): number | null {
  if (fechaNegocioDe(ahora) !== fecha) return null;
  const minutos = minutosDesde(fecha, ahora.toISOString());
  const desde = minutosDeHora(horario.inicio);
  const hasta = minutosDeHora(horario.fin);
  if (minutos < desde || minutos > hasta) return null;
  return aPx(minutos - desde);
}

//*********************************//
//****  Zonas no disponibles   ****//
//*********************************//

/** Motivo para leer: el rótulo del tipo y, si trae uno propio que no lo repite, también ese. */
function motivoLegible(tipo: ZonaNoDisponible['tipo'], propio: string | null): string {
  const rotulo = ETIQUETA_ZONA[tipo];
  const texto = propio?.trim();
  if (!texto) return rotulo;
  if (texto.toLocaleLowerCase('es-CO').includes(rotulo.toLocaleLowerCase('es-CO'))) return texto;
  return `${rotulo} · ${texto}`;
}

/** Zona en px de un tramo en minutos del día, recortada a la rejilla; null si no se ve. */
function zona(
  desdeMin: number,
  hastaMin: number,
  horario: HorarioRejilla,
  tipo: ZonaNoDisponible['tipo'],
  motivo: string,
): ZonaNoDisponible | null {
  const desde = minutosDeHora(horario.inicio);
  const hasta = minutosDeHora(horario.fin);
  const a = Math.max(desdeMin, desde);
  const b = Math.min(hastaMin, hasta);
  if (b <= a) return null;
  return { top: aPx(a - desde), alto: aPx(b - a), motivo, tipo };
}

/**
 * Lo que se pinta rayado en la columna de un profesional ese día, solo para
 * informar (no impide agendar: ver `ZonaNoDisponible`):
 * - lo que queda fuera de sus franjas (todo el día si ese día no atiende);
 * - sus bloqueos (almuerzo, congreso, vacaciones…);
 * - los cierres del negocio y los festivos, que valen para todos.
 *
 * Las zonas pueden solaparse (un almuerzo dentro de unas vacaciones): la
 * rejilla las pinta una encima de otra y el motivo de cada una se lee igual.
 */
export function zonasNoDisponibles(
  profesional: ProfesionalCalendario,
  fecha: string,
  horario: HorarioRejilla,
  bloqueosNegocio: BloqueoCalendario[],
): ZonaNoDisponible[] {
  const salida: ZonaNoDisponible[] = [];
  const agregar = (valor: ZonaNoDisponible | null) => {
    if (valor) salida.push(valor);
  };

  const franjas = profesional.franjas
    .filter(franja => franja.diaSemana === diaSemanaDe(fecha))
    .map(franja => [minutosDeHora(franja.horaInicio), minutosDeHora(franja.horaFin)] as const)
    .sort((x, y) => x[0] - y[0]);
  if (franjas.length === 0) {
    agregar(zona(0, MINUTOS_DIA, horario, 'fuera_de_horario', 'No atiende este día'));
  } else {
    // Los huecos entre franjas, y antes de la primera y después de la última.
    let cursor = 0;
    for (const [inicio, fin] of franjas) {
      agregar(zona(cursor, inicio, horario, 'fuera_de_horario', ETIQUETA_ZONA.fuera_de_horario));
      cursor = Math.max(cursor, fin);
    }
    agregar(zona(cursor, MINUTOS_DIA, horario, 'fuera_de_horario', ETIQUETA_ZONA.fuera_de_horario));
  }

  for (const bloqueo of [...profesional.bloqueos, ...bloqueosNegocio]) {
    const inicio = minutosDesde(fecha, bloqueo.inicio);
    const fin = minutosDesde(fecha, bloqueo.fin);
    if (fin <= 0 || inicio >= MINUTOS_DIA) continue;
    agregar(zona(inicio, fin, horario, bloqueo.tipo, motivoLegible(bloqueo.tipo, bloqueo.motivo)));
  }

  return salida.sort((x, y) => x.top - y.top || y.alto - x.alto);
}

//*********************************//
//****  Columnas               ****//
//*********************************//

/** El tramo [inicio, fin) cruza el día del negocio `fecha`. */
function cruzaElDia(inicio: string, fin: string, fecha: string): boolean {
  return minutosDesde(fecha, inicio) < MINUTOS_DIA && minutosDesde(fecha, fin) > 0;
}

function citasDelDia(citas: CitaCalendario[], fecha: string): CitaCalendario[] {
  return citas.filter(cita => cruzaElDia(cita.inicio, cita.fin, fecha)).sort((a, b) => a.inicio.localeCompare(b.inicio));
}

function horarioDe(cal: CalendarioAgenda): HorarioRejilla {
  return { inicio: cal.horario.inicio, fin: cal.horario.fin };
}

/**
 * Vista Día: una columna por profesional visible, en el orden del
 * calendario, y al final una columna «Agenda IA», de solo lectura, si la IA
 * apartó o confirmó algo ese día.
 *
 * @param hoy El día de hoy en hora del negocio; por defecto el del reloj. Va como
 *   parámetro para que las pruebas no dependan de la fecha en que corren.
 */
export function columnasDia(
  cal: CalendarioAgenda,
  fecha: string,
  visibles: ReadonlySet<string>,
  hoy: string = hoyNegocio(),
): ColumnaAgenda[] {
  const horario = horarioDe(cal);
  const columnas: ColumnaAgenda[] = cal.profesionales
    .filter(profesional => visibles.has(profesional.id))
    .map((profesional): ColumnaAgenda => {
      const citas = citasDelDia(profesional.citas, fecha);
      return {
        clave: `${profesional.id}|${fecha}`,
        fecha,
        profesionalId: profesional.id,
        intervaloMinutos: profesional.intervaloMinutos,
        cabecera: {
          tipo: 'profesional',
          titulo: profesional.nombre,
          subtitulo: especialidadLegible(profesional.especialidades[0]),
          iniciales: profesional.iniciales,
          color: profesional.color,
          foto: profesional.foto,
          conteo: citas.length,
          esHoy: fecha === hoy,
          numeroDia: null,
          sinHorario: profesional.franjas.length === 0,
        },
        citas,
        zonas: zonasNoDisponibles(profesional, fecha, horario, cal.bloqueosNegocio),
        reservasIa: [],
        agendable: true,
      };
    });

  const reservas = cal.reservasIa
    .filter(reserva => cruzaElDia(reserva.inicio, reserva.fin, fecha))
    .sort((a, b) => a.inicio.localeCompare(b.inicio));
  if (reservas.length > 0) {
    columnas.push({
      clave: `ia|${fecha}`,
      fecha,
      profesionalId: null,
      // No se agenda aquí; el valor solo sirve para que la columna tenga la misma forma.
      intervaloMinutos: 30,
      cabecera: {
        tipo: 'ia',
        titulo: 'Agenda de la IA',
        subtitulo: 'Solo lectura',
        iniciales: 'IA',
        color: null,
        foto: null,
        conteo: reservas.length,
        esHoy: fecha === hoy,
        numeroDia: null,
      },
      citas: [],
      zonas: [],
      reservasIa: reservas,
      agendable: false,
    });
  }
  return columnas;
}

/**
 * Vista Semana de un profesional: una columna por cada día, de lunes a
 * domingo, en que atiende. Un día sin franjas pero con citas (una cita puesta
 * fuera de la jornada) también sale, para que esas citas no desaparezcan.
 */
export function columnasSemana(
  cal: CalendarioAgenda,
  profesionalId: string,
  lunes: string,
  hoy: string = hoyNegocio(),
): ColumnaAgenda[] {
  const profesional = cal.profesionales.find(e => e.id === profesionalId);
  if (!profesional) return [];
  const horario = horarioDe(cal);
  const dias = new Set(profesional.franjas.map(franja => franja.diaSemana));
  const columnas: ColumnaAgenda[] = [];
  for (let i = 0; i < 7; i++) {
    const fecha = sumarDias(lunes, i);
    const citas = citasDelDia(profesional.citas, fecha);
    if (!dias.has(diaSemanaDe(fecha)) && citas.length === 0) continue;
    columnas.push({
      clave: `${profesional.id}|${fecha}`,
      fecha,
      profesionalId: profesional.id,
      intervaloMinutos: profesional.intervaloMinutos,
      cabecera: {
        tipo: 'dia',
        titulo: ETIQUETA_DIA_SEMANA[diaSemanaDe(fecha)] ?? fecha,
        subtitulo: null,
        iniciales: null,
        color: profesional.color,
        foto: null,
        conteo: citas.length,
        esHoy: fecha === hoy,
        numeroDia: Number(fecha.slice(8, 10)),
      },
      citas,
      zonas: zonasNoDisponibles(profesional, fecha, horario, cal.bloqueosNegocio),
      reservasIa: [],
      agendable: true,
    });
  }
  return columnas;
}
