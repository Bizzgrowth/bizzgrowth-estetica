import { ZONA_HORARIA } from '../../nucleo/zona';
import { CalendarioZona } from '../../agenda/calendario';
import { HORA_MINIMA_RECORDATORIOS, TIPO_CITA_CON_PLANTILLA } from './reglas-avisos-cita';

/**
 * Reglas puras de cuándo sale cada recordatorio de una cita: cuántas horas antes, a qué tipos de cita y qué se ve en
 * el detalle de la cita. Sin base de datos ni red: `casos-confirmaciones.ts` lee, llama aquí y escribe.
 */

/** Los tres tipos que admite `recordatorios_cita` (restricción de la tabla): como mucho tres recordatorios por cita. */
export const TIPOS_RECORDATORIO = ['recordatorio_1', 'recordatorio_2', 'recordatorio_3'] as const;
export type TipoRecordatorio = (typeof TIPOS_RECORDATORIO)[number];

/** Horas antes de la cita, de mayor a menor. `CRM_RECORDATORIO_HORAS`, por ejemplo `24,2`. */
export const VARIABLE_HORAS_RECORDATORIO = 'CRM_RECORDATORIO_HORAS';
/** Tipos de cita que reciben recordatorios. `CRM_RECORDATORIO_TIPOS`, por ejemplo `asesoria,servicio,control`. */
export const VARIABLE_TIPOS_RECORDATORIO = 'CRM_RECORDATORIO_TIPOS';

export const HORAS_RECORDATORIO_POR_DEFECTO: readonly number[] = [48, 24, 3];
export const TIPOS_CITA_RECORDATORIO_POR_DEFECTO: readonly string[] = [TIPO_CITA_CON_PLANTILLA];
const TIPOS_CITA_VALIDOS = new Set(['asesoria', 'servicio', 'control']);

export interface RecordatorioConfigurado {
  tipo: TipoRecordatorio;
  horasAntes: number;
}

export interface ConfiguracionRecordatorios {
  recordatorios: RecordatorioConfigurado[];
  tiposCita: string[];
}

/**
 * Lee las dos variables. Las horas se ordenan de mayor a menor, sin repetidas, y se toman como mucho tres: la primera
 * es `recordatorio_1`, la segunda `recordatorio_2`… Un valor que no se entiende deja el de siempre (48, 24 y 3 h; solo
 * asesorías). Se lee en cada uso: cambiarla no pide más que reiniciar el proceso que la recibe.
 */
export function configuracionRecordatorios(entorno: NodeJS.ProcessEnv = process.env): ConfiguracionRecordatorios {
  return { recordatorios: recordatoriosDeHoras(leerHoras(entorno[VARIABLE_HORAS_RECORDATORIO])), tiposCita: leerTipos(entorno[VARIABLE_TIPOS_RECORDATORIO]) };
}

function leerHoras(crudo: string | undefined): number[] {
  const partes = (crudo ?? '').split(',').map(p => p.trim()).filter(p => p !== '');
  if (partes.length === 0) return [...HORAS_RECORDATORIO_POR_DEFECTO];
  const horas = partes.map(Number);
  if (horas.some(h => !Number.isFinite(h) || h <= 0 || h > 24 * 30)) return [...HORAS_RECORDATORIO_POR_DEFECTO];
  return [...new Set(horas)].sort((a, b) => b - a).slice(0, TIPOS_RECORDATORIO.length);
}

function leerTipos(crudo: string | undefined): string[] {
  const tipos = (crudo ?? '').split(',').map(p => p.trim().toLowerCase()).filter(p => p !== '');
  if (tipos.length === 0 || tipos.some(t => !TIPOS_CITA_VALIDOS.has(t))) return [...TIPOS_CITA_RECORDATORIO_POR_DEFECTO];
  return [...new Set(tipos)];
}

export function recordatoriosDeHoras(horas: readonly number[]): RecordatorioConfigurado[] {
  return horas.slice(0, TIPOS_RECORDATORIO.length).map((horasAntes, i) => ({ tipo: TIPOS_RECORDATORIO[i]!, horasAntes }));
}

/** Horas antes de la cita de ese tipo de recordatorio, o `null` si con esta configuración no existe. */
export function horasDe(config: ConfiguracionRecordatorios, tipo: string): number | null {
  return config.recordatorios.find(r => r.tipo === tipo)?.horasAntes ?? null;
}

const calendario = new CalendarioZona(ZONA_HORARIA);

/** De 0:00 a 6:59 del negocio. */
function deMadrugada(momento: Date): boolean {
  return calendario.partes(momento).hora < HORA_MINIMA_RECORDATORIOS;
}

/** Las 7:00 del mismo día del negocio. */
function aLaHoraMinima(momento: Date): Date {
  const p = calendario.partes(momento);
  return calendario.armar(p.anio, p.mes, p.dia, HORA_MINIMA_RECORDATORIOS, 0);
}

/**
 * «Saltarlo antes de las 7:00»: el último de varios recordatorios cuya hora prevista cae de 0:00 a 6:59 no sale (el
 * cliente ya recibió los anteriores). Con la configuración de siempre es el de 3 h. Con uno solo no se salta: espera a
 * las 7:00 como los demás.
 */
export function saltaPorMadrugada(config: ConfiguracionRecordatorios, tipo: string, inicio: Date): boolean {
  const lista = config.recordatorios;
  if (lista.length < 2 || lista[lista.length - 1]!.tipo !== tipo) return false;
  return deMadrugada(new Date(inicio.getTime() - lista[lista.length - 1]!.horasAntes * 3_600_000));
}

export type EstadoRecordatorioProgramado = 'programado' | 'enviado' | 'omitido' | 'fallido' | 'respondido';

export interface RecordatorioProgramado {
  tipo: TipoRecordatorio;
  horasAntes: number;
  programadoPara: string;
  estado: EstadoRecordatorioProgramado;
  motivo?: string;
}

export interface AvisoYaRegistrado {
  tipo: string;
  estado: string;
  enviadoEn: Date | null;
  respondidoEn: Date | null;
}

export interface EntradaRecordatorios {
  inicio: Date;
  tipoCita: string;
  estadoCita: string;
  esDemo: boolean;
  confirmo: boolean;
  pidioCambio: boolean;
  /** El interruptor `recordatorio_cita`. */
  encendido: boolean;
  ahora: Date;
  registrados: readonly AvisoYaRegistrado[];
}

/**
 * Los recordatorios de una cita, con las mismas reglas que el trabajo de cada hora: lo que ya salió (fila en
 * `recordatorios_cita`) manda; de lo demás, cuándo saldría o por qué no saldrá. `motivo` es un código estable
 * (`apagado`, `tipo_sin_recordatorio`, `demostracion`, `cita_no_vigente`, `cliente_confirmo`, `cliente_pidio_cambio`,
 * `madrugada`, `franja_nocturna`): el panel lo pone en palabras.
 */
export function recordatoriosDeCita(config: ConfiguracionRecordatorios, e: EntradaRecordatorios): { apagado: boolean; items: RecordatorioProgramado[] } {
  const items = config.recordatorios.map(({ tipo, horasAntes }): RecordatorioProgramado => {
    const prevista = new Date(e.inicio.getTime() - horasAntes * 3_600_000);
    const registrado = e.registrados.find(r => r.tipo === tipo);
    if (registrado) {
      const cuando = (registrado.enviadoEn ?? prevista).toISOString();
      if (registrado.estado === 'fallido') return { tipo, horasAntes, programadoPara: cuando, estado: 'fallido' };
      if (registrado.estado === 'encolado') return { tipo, horasAntes, programadoPara: cuando, estado: 'programado' };
      return { tipo, horasAntes, programadoPara: cuando, estado: registrado.respondidoEn ? 'respondido' : 'enviado' };
    }
    const omitido = (motivo: string): RecordatorioProgramado => ({ tipo, horasAntes, programadoPara: prevista.toISOString(), estado: 'omitido', motivo });
    if (!config.tiposCita.includes(e.tipoCita)) return omitido('tipo_sin_recordatorio');
    if (e.esDemo) return omitido('demostracion');
    if (e.estadoCita !== 'propuesta' || e.inicio.getTime() <= e.ahora.getTime()) return omitido('cita_no_vigente');
    if (e.confirmo) return omitido('cliente_confirmo');
    if (e.pidioCambio) return omitido('cliente_pidio_cambio');
    if (saltaPorMadrugada(config, tipo, e.inicio)) return omitido('madrugada');
    if (!e.encendido) return omitido('apagado');
    // «Espera a las 7:00 a. m.»: el que cae de madrugada sale desde las 7:00 de ese día (si la cita no empezó antes).
    let cuando = prevista;
    if (deMadrugada(prevista)) {
      cuando = aLaHoraMinima(prevista);
      if (cuando.getTime() >= e.inicio.getTime()) return omitido('franja_nocturna');
    }
    return { tipo, horasAntes, programadoPara: cuando.toISOString(), estado: 'programado' };
  });
  return { apagado: !e.encendido, items };
}
