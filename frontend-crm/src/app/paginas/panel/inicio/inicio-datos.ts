import type { CalendarioAgenda, CitaVista, ResumenPagos, TareaProtocoloVista } from '@bizzgrowth-crm/contratos';
import { horaNegocio, sumarDias } from '../../../core/shared/utilidades/formato';
import { participacion } from './metricas';

/**
 * Cuentas del Inicio rediseñado. Solo dan forma a lo que devolvieron las APIs que ya existen (agenda, pagos,
 * seguimiento): aquí no se estima ni se inventa ningún número. Van aparte del componente para probarlas sin pintar.
 */

/** Tonos de apoyo de la paleta (`--crm-tono-*`), para anillos, barras y estados. */
export type TonoInicio = 'azul' | 'teal' | 'ambar' | 'verde' | 'morado' | 'rosa';

/** Las citas que no cuentan como pedidas: se cancelaron o se liberó el cupo. */
const ESTADOS_DESCARTADOS = new Set(['cancelada', 'liberada']);

/** Día del negocio (`AAAA-MM-DD`) de un instante ISO. */
export function diaNegocio(iso: string): string {
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
}

/** Citas que siguen en pie (ni canceladas ni liberadas). */
export function citasVigentes(citas: readonly CitaVista[]): CitaVista[] {
  return citas.filter(cita => !ESTADOS_DESCARTADOS.has(cita.estado));
}

/** ¿La agendó el agente de IA? (`canalCreacion`, migración 024). El resto es del equipo: asesora, recepción o sin dato. */
export function esDeLaIa(cita: Pick<CitaVista, 'canalCreacion'>): boolean {
  return cita.canalCreacion === 'agente_ia';
}

//*********************************//
//**** CITAS: IA FRENTE AL EQUIPO ****//
//*********************************//

export interface ResumenIaEquipo {
  total: number;
  ia: number;
  equipo: number;
  /** Parte de la IA en %, entero; 0 sin citas. */
  porcentajeIa: number;
}

export function resumenIaEquipo(citas: readonly CitaVista[]): ResumenIaEquipo {
  const vigentes = citasVigentes(citas);
  const ia = vigentes.filter(esDeLaIa).length;
  return { total: vigentes.length, ia, equipo: vigentes.length - ia, porcentajeIa: participacion(ia, vigentes.length) };
}

export interface PuntoIaEquipo {
  fecha: string;
  ia: number;
  equipo: number;
}

/** Citas por día (día de la cita, hora del negocio) de `desde` a `hasta`, ambos incluidos; días sin citas en 0. */
export function serieIaEquipo(citas: readonly CitaVista[], desde: string, hasta: string): PuntoIaEquipo[] {
  const puntos = new Map<string, PuntoIaEquipo>();
  for (let fecha = desde; fecha <= hasta; fecha = sumarDias(fecha, 1)) puntos.set(fecha, { fecha, ia: 0, equipo: 0 });
  for (const cita of citasVigentes(citas)) {
    const punto = puntos.get(diaNegocio(cita.inicio));
    if (!punto) continue;
    if (esDeLaIa(cita)) punto.ia += 1;
    else punto.equipo += 1;
  }
  return sinDiasCerrados([...puntos.values()]);
}

/**
 * Quita los días de la semana en que el negocio no abre: los que salen dos o más veces en el periodo y nunca tienen
 * citas (el domingo de una clínica). Sin esto la curva cae a cero cada semana y sube de golpe al día siguiente.
 * Un día sin citas entre semana se queda: es un dato.
 */
export function sinDiasCerrados(serie: readonly PuntoIaEquipo[]): PuntoIaEquipo[] {
  const vecesPorDia = new Map<number, { veces: number; citas: number }>();
  for (const punto of serie) {
    const dia = new Date(`${punto.fecha}T12:00:00Z`).getUTCDay();
    const cuenta = vecesPorDia.get(dia) ?? { veces: 0, citas: 0 };
    cuenta.veces += 1;
    cuenta.citas += punto.ia + punto.equipo;
    vecesPorDia.set(dia, cuenta);
  }
  return serie.filter(punto => {
    const cuenta = vecesPorDia.get(new Date(`${punto.fecha}T12:00:00Z`).getUTCDay());
    return !cuenta || cuenta.veces < 2 || cuenta.citas > 0;
  });
}

//*********************************//
//**** TRATAMIENTOS MÁS PEDIDOS ****//
//*********************************//

export interface FilaTratamiento {
  nombre: string;
  total: number;
  /** Ancho de la barra frente al más pedido (100 %). */
  ancho: number;
  tono: TonoInicio;
}

const TONOS_FILAS: readonly TonoInicio[] = ['azul', 'teal', 'ambar', 'verde', 'morado'];

/** Los tratamientos con más citas (por el motivo de la cita, que es el nombre del tratamiento), de más a menos. */
export function tratamientosMasPedidos(citas: readonly CitaVista[], cuantos = 5): FilaTratamiento[] {
  const conteo = new Map<string, number>();
  for (const cita of citasVigentes(citas)) {
    const nombre = cita.motivo?.trim();
    if (!nombre) continue;
    conteo.set(nombre, (conteo.get(nombre) ?? 0) + 1);
  }
  const filas = [...conteo.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'es')).slice(0, cuantos);
  const maximo = filas[0]?.[1] ?? 0;
  return filas.map(([nombre, total], indice) => ({
    nombre,
    total,
    ancho: maximo > 0 ? Math.round((total / maximo) * 100) : 0,
    tono: TONOS_FILAS[indice % TONOS_FILAS.length]!,
  }));
}

//*********************************//
//**** CITAS DE HOY             ****//
//*********************************//

export type EstadoCitaHoy = 'por_confirmar' | 'confirmada' | 'atendida' | 'no_asistio';

export interface CitaDeHoy {
  id: string;
  hora: string;
  inicio: string;
  tratamiento: string;
  clienta: string;
  profesional: string;
  /** Color del profesional (ya pasado a la paleta visible por el servicio de agenda). */
  color: string;
  estado: EstadoCitaHoy;
}

const ESTADO_HOY: Readonly<Record<string, EstadoCitaHoy | undefined>> = {
  propuesta: 'por_confirmar',
  confirmada_local: 'confirmada',
  asistio: 'atendida',
  no_asistio: 'no_asistio',
};

export const ETIQUETA_ESTADO_HOY: Readonly<Record<EstadoCitaHoy, string>> = {
  por_confirmar: 'Por confirmar',
  confirmada: 'Confirmada',
  atendida: 'Atendida',
  no_asistio: 'No asistió',
};

export const TONO_ESTADO_HOY: Readonly<Record<EstadoCitaHoy, 'aviso' | 'exito' | 'info' | 'error'>> = {
  por_confirmar: 'aviso',
  confirmada: 'exito',
  atendida: 'info',
  no_asistio: 'error',
};

/** Las citas del día del calendario (todas las profesionales), por hora, sin canceladas ni liberadas. */
export function citasDeHoy(calendario: CalendarioAgenda): CitaDeHoy[] {
  const filas: CitaDeHoy[] = [];
  for (const profesional of calendario.profesionales) {
    for (const cita of profesional.citas) {
      const estado = ESTADO_HOY[cita.estado];
      if (!estado) continue;
      filas.push({
        id: cita.id,
        hora: horaNegocio(cita.inicio),
        inicio: cita.inicio,
        tratamiento: cita.motivo?.trim() || (cita.tipo === 'asesoria' ? 'Valoración' : 'Cita'),
        // Sin permiso sobre esa clienta, la API no manda el nombre: como en la agenda, «Cliente».
        clienta: cita.clienteNombre ?? 'Cliente',
        profesional: profesional.nombre,
        color: profesional.color,
        estado,
      });
    }
  }
  return filas.sort((a, b) => a.inicio.localeCompare(b.inicio));
}

export interface TasaConfirmacion {
  /** Confirmadas, más las que ya se atendieron (también confirmaron). */
  confirmadas: number;
  porConfirmar: number;
  /** Confirmadas sobre las que esperan respuesta o ya la dieron, en % entero. */
  porcentaje: number;
}

export function tasaConfirmacion(citas: readonly CitaDeHoy[]): TasaConfirmacion {
  const confirmadas = citas.filter(c => c.estado === 'confirmada' || c.estado === 'atendida').length;
  const porConfirmar = citas.filter(c => c.estado === 'por_confirmar').length;
  return { confirmadas, porConfirmar, porcentaje: participacion(confirmadas, confirmadas + porConfirmar) };
}

//*********************************//
//**** SEÑAS                     ****//
//*********************************//

export interface ResumenSenas {
  /** Las que esperan algo: comprobante por validar o pago por llegar. */
  pendientes: number;
  porValidar: number;
  esperandoPago: number;
  /** Validadas sobre validadas + pendientes, en % entero. */
  porcentajeValidadas: number;
}

export function resumenSenas(resumen: ResumenPagos): ResumenSenas {
  const porValidar = resumen.porValidar.cantidad;
  const esperandoPago = resumen.esperandoPago.cantidad;
  const pendientes = porValidar + esperandoPago;
  return {
    pendientes,
    porValidar,
    esperandoPago,
    porcentajeValidadas: participacion(resumen.validados.cantidad, resumen.validados.cantidad + pendientes),
  };
}

//*********************************//
//**** SEGUIMIENTO               ****//
//*********************************//

export interface ResumenSeguimiento {
  pendientes: number;
  fueraDePlazo: number;
  /** Las que siguen dentro de su ventana, en % entero. */
  porcentajeEnPlazo: number;
}

/**
 * Tareas de seguimiento (próxima sesión, control, llamada) que tocan hasta hoy: `GET /api/protocolos/agenda` ya
 * devuelve solo las abiertas. Fuera de plazo: su ventana ya cerró.
 */
export function resumenSeguimiento(tareas: readonly TareaProtocoloVista[], ahora: Date = new Date()): ResumenSeguimiento {
  const abiertas = tareas;
  const fuera = abiertas.filter(t => Date.parse(t.ventanaHasta) < ahora.getTime()).length;
  return {
    pendientes: abiertas.length,
    fueraDePlazo: fuera,
    porcentajeEnPlazo: participacion(abiertas.length - fuera, abiertas.length),
  };
}

/** Iniciales para el avatar pastel: «Valentina Ríos» → «VR». */
export function iniciales(nombre: string): string {
  // Solo palabras que empiezan con letra: «Carlos (ejemplo)» → «C», no «C(».
  const partes = nombre.trim().split(/\s+/).filter(parte => /^\p{L}/u.test(parte));
  return ((partes[0]?.[0] ?? '') + (partes.length > 1 ? (partes[partes.length - 1]?.[0] ?? '') : '')).toUpperCase();
}
