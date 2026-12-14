import { ZONA_HORARIA } from '../../nucleo/zona';
import type {
  EstadoCita,
  EstadoConfirmacionProfesional,
  FaltaCanalProfesional,
  FranjaHoraria,
  HuecoVista,
  MotivoPropuestaInvalida,
  TipoCita,
} from '../../comun/contratos';
import { CalendarioZona } from '../../agenda/calendario';
import { interruptorDelPanelEncendido, textoNegocio } from '../interruptores/estado';

/**
 * Reglas puras de la confirmación del profesional (
 * E-P2E). Sin base de datos ni red: el servicio
 * (`casos-confirmacion-profesional.ts`) lee, llama aquí y escribe.
 */

//*************************************************//
//****  Configuración                          ****//
//*************************************************//

/**
 * Interruptor del canal externo. **Apagado por defecto** (vacío, `apagado` o
 * cualquier otro valor): no se envía nada a ningún profesional. La solicitud,
 * el panel, el registro manual y los avisos a recepción funcionan igual; como
 * la escalada cuenta avisos que salieron, apagado nunca escala ni libera.
 */
export const INTERRUPTOR_CONFIRMACION_PROFESIONAL = 'CRM_CONFIRMACION_PROFESIONAL';

/**
 * Nombre de la plantilla de WhatsApp (categoría UTILITY, aprobada por Meta)
 * con los tres botones de respuesta rápida «Confirmar», «Rechazar» y
 * «Proponer otra», y tres variables en el cuerpo: {{1}} nombre del
 * profesional, {{2}} fecha y hora, {{3}} tipo de cita. Vacía por defecto:
 * [PENDIENTE PROVEEDOR] (no existe todavía; sin ella no se envía).
 */
export const VARIABLE_PLANTILLA_CONFIRMACION_PROFESIONAL = 'CRM_PLANTILLA_CONFIRMACION_PROFESIONAL';

/**
 * Minutos entre un aviso y el siguiente, y entre el tercero y la escalada.
 * Es el tiempo máximo de respuesta antes de escalar, que define el negocio.
 * Vacía: {@link ESPACIO_MINUTOS_POR_DEFECTO}.
 */
export const VARIABLE_ESPACIO_CONFIRMACION_PROFESIONAL = 'CRM_CONFIRMACION_PROFESIONAL_ESPACIO_MIN';

/**
 * Valor provisional del espaciamiento mientras el negocio no responda d5: dos
 * horas. Con tres avisos, la escalada llega unas seis horas después del
 * primero. No sale de ninguna fuente: es un valor de arranque para poder
 * probar, configurable sin tocar código.
 */
export const ESPACIO_MINUTOS_POR_DEFECTO = 120;
export const ESPACIO_MINUTOS_MINIMO = 15;
export const ESPACIO_MINUTOS_MAXIMO = 1440;

/** Tres avisos sin respuesta y se escala (misma regla de tres). */
export const MAX_INTENTOS_PROFESIONAL = 3;

export interface OpcionesConfirmacionProfesional {
  encendido: boolean;
  /** Nombre de la plantilla; null si la variable está vacía. */
  plantilla: string | null;
  espacioMinutos: number;
}

export const OPCIONES_CONFIRMACION_PROFESIONAL = Symbol('OpcionesConfirmacionProfesional');
export type RelojConfirmacionProfesional = () => Date;
export const RELOJ_CONFIRMACION_PROFESIONAL = Symbol('RelojConfirmacionProfesional');

/** Nombres de plantilla que acepta Meta: minúsculas, dígitos y guion bajo. */
const NOMBRE_PLANTILLA = /^[a-z0-9_]{1,512}$/;

export function opcionesConfirmacionProfesionalDesdeEntorno(
  entorno: NodeJS.ProcessEnv = process.env,
): OpcionesConfirmacionProfesional {
  const espacio = (entorno[VARIABLE_ESPACIO_CONFIRMACION_PROFESIONAL] ?? '').trim();
  const minutos = /^\d+$/.test(espacio) ? Number(espacio) : NaN;
  // El interruptor y la plantilla los decide el negocio en Campañas › Plantillas (195); se leen en cada uso.
  return {
    get encendido() {
      return interruptorDelPanelEncendido('confirmacion_profesional', entorno);
    },
    // Un nombre que Meta no aceptaría es como no tener plantilla: no se envía.
    get plantilla() {
      const nombre = textoNegocio('confirmacion_profesional', 'plantilla', entorno);
      return nombre && NOMBRE_PLANTILLA.test(nombre) ? nombre : null;
    },
    espacioMinutos:
      Number.isInteger(minutos) && minutos >= ESPACIO_MINUTOS_MINIMO && minutos <= ESPACIO_MINUTOS_MAXIMO
        ? minutos
        : ESPACIO_MINUTOS_POR_DEFECTO,
  };
}

/** Lo que falta para que el aviso salga por WhatsApp, en el orden del panel. */
export function faltasCanal(opciones: OpcionesConfirmacionProfesional, tieneTelefono: boolean): FaltaCanalProfesional[] {
  const faltas: FaltaCanalProfesional[] = [];
  if (!opciones.encendido) faltas.push('interruptor');
  if (!tieneTelefono) faltas.push('telefono');
  if (!opciones.plantilla) faltas.push('plantilla');
  return faltas;
}

/** Código que queda en `sin_canal_motivo` por la primera falta. */
export const MOTIVO_SIN_CANAL: Readonly<Record<FaltaCanalProfesional, string>> = {
  interruptor: 'interruptor_apagado',
  telefono: 'sin_telefono',
  plantilla: 'sin_plantilla',
};

//*************************************************//
//****  Qué toca hacer con una solicitud       ****//
//*************************************************//

/** Estados de la cita que la sacan de la agenda: ya no hay nada que confirmar. */
const CITA_FUERA_DE_AGENDA: readonly EstadoCita[] = ['cancelada', 'liberada', 'asistio', 'no_asistio'];

export type AccionSolicitud =
  | { tipo: 'nada' }
  | { tipo: 'esperar'; hasta: Date }
  | { tipo: 'avisar'; numero: number }
  | { tipo: 'escalar' }
  | { tipo: 'cerrar'; motivo: string };

/**
 * Qué hace el trabajo programado con una solicitud.
 *
 * - Solo actúa sobre `pendiente`. Una `escalada` queda en manos de supervisión
 *   y el sistema no la vuelve a tocar; una respondida, tampoco.
 * - Si la cita salió de la agenda (cancelada, liberada, atendida) o su hora
 *   ya pasó, se cierra como `sin_respuesta`: no queda nada que pedir.
 * - Si no ha pasado el espaciamiento desde el último aviso, espera.
 * - Con menos de tres avisos, manda el siguiente; con tres y el espaciamiento
 *   cumplido, escala.
 */
export function decidirSolicitud(
  solicitud: { estado: EstadoConfirmacionProfesional; intentos: number; ultimoIntentoEn: Date | null },
  cita: { estado: EstadoCita; inicio: Date },
  ahora: Date,
  espacioMinutos: number,
): AccionSolicitud {
  if (solicitud.estado !== 'pendiente') return { tipo: 'nada' };
  if (CITA_FUERA_DE_AGENDA.includes(cita.estado)) return { tipo: 'cerrar', motivo: `cita_${cita.estado}` };
  if (cita.inicio.getTime() <= ahora.getTime()) return { tipo: 'cerrar', motivo: 'cita_ocurrio' };
  if (solicitud.ultimoIntentoEn) {
    const hasta = new Date(solicitud.ultimoIntentoEn.getTime() + espacioMinutos * 60_000);
    if (hasta.getTime() > ahora.getTime()) return { tipo: 'esperar', hasta };
  }
  if (solicitud.intentos >= MAX_INTENTOS_PROFESIONAL) return { tipo: 'escalar' };
  return { tipo: 'avisar', numero: solicitud.intentos + 1 };
}

//*************************************************//
//****  Respuestas                             ****//
//*************************************************//

/** Estado de la solicitud que deja cada respuesta. */
export const ESTADO_POR_RESPUESTA = {
  confirmar: 'confirmada',
  rechazar: 'rechazada',
  proponer_otra: 'propone_otra',
} as const satisfies Record<string, EstadoConfirmacionProfesional>;

/**
 * Desde qué estados se acepta una respuesta nueva:
 * - `pendiente` y `escalada`: cualquiera (la escalada sigue aceptando la
 *   respuesta tardía del profesional).
 * - `propone_otra`: la conversación sigue abierta; recepción llama y el
 *   profesional termina confirmando, rechazando o proponiendo otra hora.
 * - `confirmada`, `rechazada`, `sin_respuesta`: no (cerradas).
 */
export function aceptaRespuesta(estado: EstadoConfirmacionProfesional): boolean {
  return estado === 'pendiente' || estado === 'escalada' || estado === 'propone_otra';
}

/**
 * Estado al que pasa la cita con cada respuesta, sin inventar estados (máquina
 * de `agenda/maquina-citas.ts`):
 * - confirmar: `propuesta` → `confirmada_local` (el siguiente del flujo); si
 *   ya estaba confirmada por el cliente, no cambia.
 * - rechazar: `propuesta` → `liberada` (el hueco vuelve a la agenda); una
 *   `confirmada_local` solo puede ir a `cancelada` (decisión de alguien: el
 *   profesional).
 * - proponer otra: la cita no cambia hasta que recepción decida.
 * null: la cita no está en un estado que admita esa respuesta.
 */
export function citaTrasRespuesta(
  respuesta: keyof typeof ESTADO_POR_RESPUESTA,
  estadoCita: EstadoCita,
): EstadoCita | null {
  if (estadoCita !== 'propuesta' && estadoCita !== 'confirmada_local') return null;
  if (respuesta === 'confirmar') return 'confirmada_local';
  // [: si el cliente pulsó «Confirmo» (citas.confirmo_cliente_en), ¿el rechazo del profesional libera la propuesta y el aviso a recepción lo dice? Por defecto se libera y avisa como hoy]
  if (respuesta === 'rechazar') return estadoCita === 'propuesta' ? 'liberada' : 'cancelada';
  return estadoCita;
}

//*************************************************//
//****  Disponibilidad                         ****//
//*************************************************//

export interface FranjaSemanal {
  diaSemana: number;
  horaInicio: string;
  horaFin: string;
}

const calendario = new CalendarioZona(ZONA_HORARIA);

function minutosDeHora(hora: string): number {
  const [h, m] = hora.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/**
 * ¿Cabe la hora propuesta en la agenda del profesional? En este orden: que
 * sea futura, que caiga entera dentro de una franja de su jornada de ese día
 * (hora del negocio) y que no se cruce con otra cita viva suya.
 */
export function validarPropuesta(
  propuesta: { inicio: Date; fin: Date },
  ahora: Date,
  franjas: readonly FranjaSemanal[],
  ocupadas: readonly { inicio: Date; fin: Date }[],
): MotivoPropuestaInvalida | null {
  if (propuesta.inicio.getTime() <= ahora.getTime()) return 'pasada';
  const ini = calendario.partes(propuesta.inicio);
  const fin = calendario.partes(propuesta.fin);
  const mismoDia = ini.anio === fin.anio && ini.mes === fin.mes && ini.dia === fin.dia;
  const desde = ini.hora * 60 + ini.minuto;
  const hasta = fin.hora * 60 + fin.minuto;
  const enFranja =
    mismoDia &&
    franjas.some(f => f.diaSemana === ini.diaSemana && minutosDeHora(f.horaInicio) <= desde && hasta <= minutosDeHora(f.horaFin));
  if (!enFranja) return 'fuera_de_franja';
  const cruza = ocupadas.some(o => propuesta.inicio < o.fin && propuesta.fin > o.inicio);
  return cruza ? 'cruce' : null;
}

/**
 * Siguiente disponibilidad tras un rechazo: el primer hueco futuro que no se
 * cruce con la hora rechazada. Los huecos los calcula `casos-agenda` (jornada,
 * preferencia 9/8 y citas vivas); aquí solo se elige.
 */
export function siguienteHueco(
  huecos: readonly HuecoVista[],
  ahora: Date,
  rechazada: { inicio: Date; fin: Date },
): FranjaHoraria | null {
  const candidatos = huecos
    .map(h => ({ inicio: new Date(h.inicio), fin: new Date(h.fin) }))
    .filter(h => h.inicio.getTime() > ahora.getTime())
    .filter(h => !(h.inicio < rechazada.fin && h.fin > rechazada.inicio))
    .sort((a, b) => a.inicio.getTime() - b.inicio.getTime());
  const primero = candidatos[0];
  return primero ? { inicio: primero.inicio.toISOString(), fin: primero.fin.toISOString() } : null;
}

/** Duración que acepta `casos-agenda.huecos` (múltiplo de 5 entre 10 y 240) más cercana a la de la cita. */
export function duracionParaHuecos(inicio: Date, fin: Date): number {
  const minutos = Math.round((fin.getTime() - inicio.getTime()) / 60_000);
  const redondeada = Math.ceil(minutos / 5) * 5;
  return Math.min(240, Math.max(10, Number.isFinite(redondeada) ? redondeada : 30));
}

/** AAAA-MM-DD del negocio de un instante, y el de N días después. */
export function diaBogota(fecha: Date, sumarDias = 0): string {
  const p = calendario.partes(fecha);
  const d = calendario.sumarDias(p.anio, p.mes, p.dia, sumarDias);
  return `${d.anio}-${String(d.mes).padStart(2, '0')}-${String(d.dia).padStart(2, '0')}`;
}

//*************************************************//
//****  Mensaje                                ****//
//*************************************************//

const NOMBRE_TIPO: Readonly<Record<TipoCita, string>> = {
  asesoria: 'asesoría',
  servicio: 'servicio',
  control: 'control',
};

/** «miércoles, 4 de noviembre, 09:00 a. m.» en hora del negocio. */
export function fechaLegible(inicio: Date): string {
  return inicio.toLocaleString('es-CO', {
    timeZone: ZONA_HORARIA,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Variables {{1}}, {{2}} y {{3}} de la plantilla: nombre del profesional,
 * fecha y hora, tipo de cita. **Sin datos del cliente** (ni nombre ni
 * motivo, que puede ser sensible): el profesional ve el detalle en el CRM.
 */
export function variablesAviso(profesional: string, inicio: Date, tipo: TipoCita): string[] {
  return [profesional, fechaLegible(inicio), NOMBRE_TIPO[tipo] ?? tipo];
}

/** Texto del mensaje (lo que Chatwoot muestra en la conversación); la plantilla manda en WhatsApp. */
export function textoAviso(profesional: string, inicio: Date, tipo: TipoCita): string {
  const [nombre, cuando, tipoTexto] = variablesAviso(profesional, inicio, tipo);
  return `Hola ${nombre}: hay una cita de ${tipoTexto} propuesta en tu agenda el ${cuando}. Responde Confirmar, Rechazar o Proponer otra.`;
}
