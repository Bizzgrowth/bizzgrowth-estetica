/**
 * («siempre ajustable en el CRM, no fijo así por así»): lo de la operación que
 * el agente usa en muchos sitios y antes estaba fijo en su código o en variables del servidor, tomado de lo PUBLICADO en
 * el CRM y renovado en caliente cada vez que se lee una versión nueva (`ConfiguracionIaEnCaliente`).
 *
 *  · nombre y dirección del negocio («Inteligencia artificial › Datos del negocio»): también en el camino de reglas
 *    (la vuelta atrás), la voz y la seudonimización, que no reciben la configuración del turno;
 *  · el aviso de tratamiento de datos y el enlace de la política («Datos personales»);
 *  · el horario en que el equipo atiende el chat: el del negocio («Agenda › Lo que agenda la IA»), con sus festivos;
 *  · el horario en que responde la IA («Comportamiento › Cuándo responde la IA»; `AGENTE_HORARIO_IA` queda solo de respaldo si el
 *    agente nunca pudo leer el CRM);
 *  · el seguimiento cuando el cliente deja de responder (texto, espera y hasta cuándo);
 *  · el margen mínimo y las horas que se guarda un cupo apartado («Reglas de la agenda de la IA», un solo dueño);
 *  · el horario laboral publicado (Agenda de la IA), para el camino de reglas.
 *
 * Sin leer nunca el CRM (o en las pruebas que no lo dan), todo es lo de siempre (`IA_POR_DEFECTO`, los valores que tenía
 * el código): desplegar no cambia el comportamiento. Pura salvo el estado del módulo (`aplicarOperacionNegocio`).
 */
import { AJUSTES_INICIALES_AGENDA_IA, IA_POR_DEFECTO, textoAvisoDatosIa, type AtencionAgenteIa } from '../comun/contratos';

/** Ventanas por día de la semana (0 domingo … 6 sábado), en minutos del negocio; sin entrada: no atiende. */
export type VentanasPorDia = Readonly<Record<number, readonly [number, number]>>;

/** El horario de la IA en el formato de `turnos/horario.ts` (1 lunes … 7 domingo). */
export interface HorarioIaOperacion {
  modo: '24-7' | 'en-horario';
  ventana: readonly { dia: number; desde: number; hasta: number }[];
}

export interface OperacionNegocio {
  nombre: string;
  direccion: string;
  /** El aviso entero (palabras y enlace) del primer mensaje. */
  avisoDatos: string;
  enlacePolitica: string;
  /** Cuándo atienden las personas del equipo. */
  horarioPersonas: VentanasPorDia;
  personasAtiendenFestivos: boolean;
  /** Los festivos del negocio (además de los nacionales), publicados por el CRM. */
  festivosNegocio: ReadonlySet<string>;
  /** El horario laboral publicado (Agenda de la IA) en ventanas; `null`: no publicado (el de respaldo del código). */
  horarioLaboral: VentanasPorDia | null;
  /** El horario laboral publicado tal cual (para decirlo en palabras); vacío si no está publicado. */
  laboralPublicado: readonly { dia: number; activo: boolean; desde: string; hasta: string }[];
  /** Cuándo responde la IA; `null`: nunca se leyó el CRM y manda `AGENTE_HORARIO_IA` (respaldo). */
  horarioIa: HorarioIaOperacion | null;
  seguimiento: { texto: string; esperaMin: number | null; hastaHoras: number };
  margenMin: number;
  caducidadHoras: number;
}

/** Lo que el agente lee de la configuración publicada para armar la operación (un subconjunto de `ConfiguracionIaEfectiva`). */
export interface FuenteOperacionNegocio {
  origen?: 'crm' | 'cache' | 'por_defecto';
  negocio?: { nombre: string | null; direccion: string | null } | null;
  avisoDatos?: { texto: string | null; enlace: string | null; contacto?: string | null } | null;
  horarioLaboral?: readonly { dia: number; activo: boolean; desde: string; hasta: string }[];
  atencionAgente?: AtencionAgenteIa | null;
  festivos?: readonly string[];
  seguimiento?: { texto: string | null; esperaMin: number | null; hastaHoras: number | null } | null;
  agenda?: { margenMin: number | null; caducidadHoras: number | null } | null;
}

/** «HH:MM» a minutos del día; `null` si no vale. Pura. */
function aMinutos(t: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/**
 * Los días publicados (`{ dia, activo, desde, hasta }`) en ventanas por día; solo los activos con una ventana válida. `null`
 * si no queda ninguno. Pura. Es la única conversión: la usan también `horarioDelEquipo` (turnos/horario.ts) y el calendario.
 */
export function ventanasDeDias(dias: readonly { dia: number; activo: boolean; desde: string; hasta: string }[] | null | undefined): VentanasPorDia | null {
  if (!dias?.length) return null;
  const horario: Record<number, readonly [number, number]> = {};
  for (const d of dias) {
    const desde = aMinutos(d.desde);
    const hasta = aMinutos(d.hasta);
    if (d.activo && Number.isInteger(d.dia) && d.dia >= 0 && d.dia <= 6 && desde !== null && hasta !== null && hasta > desde) horario[d.dia] = [desde, hasta];
  }
  return Object.keys(horario).length ? horario : null;
}

/** El horario de la IA del CRM (`24x7` o franjas 0 domingo … 6 sábado) en el de `turnos/horario.ts`. Pura. */
export function horarioIaDelCrm(atencion: AtencionAgenteIa | null | undefined): HorarioIaOperacion {
  const a = atencion ?? IA_POR_DEFECTO.horarios.atencionAgente;
  if (a.modo !== 'franjas') return { modo: '24-7', ventana: [] };
  const ventana = a.franjas
    .map((f) => ({ dia: f.dia === 0 ? 7 : f.dia, desde: aMinutos(f.desde), hasta: aMinutos(f.hasta) }))
    .filter((f): f is { dia: number; desde: number; hasta: number } => f.desde !== null && f.hasta !== null && f.hasta > f.desde);
  // Por franjas sin ninguna franja válida sería dejar a la IA callada: el CRM no lo deja guardar; si llegara, 24/7.
  return ventana.length ? { modo: 'en-horario', ventana } : { modo: '24-7', ventana: [] };
}

const D = IA_POR_DEFECTO;

/** Lo de siempre: los valores que tenía el código antes de. */
export const OPERACION_POR_DEFECTO: Readonly<OperacionNegocio> = Object.freeze({
  nombre: D.negocio.nombre,
  direccion: D.negocio.direccion,
  avisoDatos: textoAvisoDatosIa(null),
  enlacePolitica: D.datosPersonales.enlacePolitica,
  horarioPersonas: ventanasDeDias(D.horarios.atencionPersonas.dias) ?? {},
  personasAtiendenFestivos: D.horarios.atencionPersonas.atiendeFestivos,
  festivosNegocio: new Set<string>(),
  horarioLaboral: null,
  laboralPublicado: [],
  horarioIa: null,
  seguimiento: { texto: D.horarios.seguimiento.texto, esperaMin: null, hastaHoras: D.horarios.seguimiento.hastaHoras },
  margenMin: AJUSTES_INICIALES_AGENDA_IA.margenMin,
  caducidadHoras: AJUSTES_INICIALES_AGENDA_IA.caducidadHoras,
});

/** La operación con lo publicado en el CRM; cada campo sin valor, el de siempre. Pura. */
export function operacionDe(fuente: FuenteOperacionNegocio | null | undefined): OperacionNegocio {
  if (!fuente || fuente.origen === 'por_defecto') return OPERACION_POR_DEFECTO;
  const fecha = /^\d{4}-\d{2}-\d{2}$/;
  return {
    nombre: fuente.negocio?.nombre ?? D.negocio.nombre,
    direccion: fuente.negocio?.direccion ?? D.negocio.direccion,
    avisoDatos: textoAvisoDatosIa({ avisoDatos: fuente.avisoDatos?.texto ?? null, enlacePolitica: fuente.avisoDatos?.enlace ?? null, contactoPrivacidad: fuente.avisoDatos?.contacto ?? null }, fuente.negocio?.nombre ?? null),
    enlacePolitica: fuente.avisoDatos?.enlace ?? D.datosPersonales.enlacePolitica,
    // (un solo horario): el equipo atiende el chat en el horario del negocio («Agenda › Lo que agenda la IA ›
    // Horario del negocio»), con sus festivos. El horario aparte de las personas (`atencionPersonas`) ya no se edita
    // en el CRM ni se lee aquí. Sin horario del negocio cargado, el de siempre.
    horarioPersonas: ventanasDeDias(fuente.horarioLaboral) ?? OPERACION_POR_DEFECTO.horarioPersonas,
    personasAtiendenFestivos: false,
    festivosNegocio: new Set((fuente.festivos ?? []).filter((f) => fecha.test(f))),
    horarioLaboral: ventanasDeDias(fuente.horarioLaboral),
    laboralPublicado: [...(fuente.horarioLaboral ?? [])],
    horarioIa: horarioIaDelCrm(fuente.atencionAgente),
    seguimiento: {
      texto: fuente.seguimiento?.texto ?? D.horarios.seguimiento.texto,
      esperaMin: fuente.seguimiento?.esperaMin ?? null,
      hastaHoras: fuente.seguimiento?.hastaHoras ?? D.horarios.seguimiento.hastaHoras,
    },
    margenMin: fuente.agenda?.margenMin ?? AJUSTES_INICIALES_AGENDA_IA.margenMin,
    caducidadHoras: fuente.agenda?.caducidadHoras ?? AJUSTES_INICIALES_AGENDA_IA.caducidadHoras,
  };
}

const estado: { actual: OperacionNegocio } = { actual: OPERACION_POR_DEFECTO };

/** La operación vigente (lo último publicado que leyó el agente, o lo de siempre). */
export function operacionNegocio(): OperacionNegocio {
  return estado.actual;
}

/** La renueva con lo publicado (solo lo hace `ConfiguracionIaEnCaliente` con la PUBLICADA, nunca con un borrador). */
export function aplicarOperacionNegocio(fuente: FuenteOperacionNegocio | null | undefined): void {
  estado.actual = operacionDe(fuente);
}

/** Pruebas: vuelve a lo de siempre. */
export function reiniciarOperacionNegocio(): void {
  estado.actual = OPERACION_POR_DEFECTO;
}
