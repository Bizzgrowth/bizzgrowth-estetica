/**
 * Precios por servicio con reglas (frente F-PRECIOS).
 *
 * Contrato de `/api/precios-servicio/**` entre el backend
 * (`backend/src/modulos/precios/`) y el panel. Desde las reglas
 * se editan en Servicios (`frontend-crm/src/app/paginas/panel/servicios/precios/`,
 * botón «Precios» de cada fila). Tablas en `backend/sql/040_precios_por_rango.sql`.
 *
 * La cotización interna (`/api/cotizaciones/**` y la pantalla del panel) se
 * retiró por decisión del usuario. Sin migración: las tablas
 * `cotizaciones` y `cotizacion_lineas` siguen en la base, sin uso.
 *
 *: lo ve quien tiene `servicio:ver-precio`; ni las
 * plantillas ni las campañas lo leen. El agente de IA solo recibe las reglas
 * vigentes de los servicios con `precio_decible` (CATALOGO-AGENTE,
 * `backend/src/modulos/precios/precios-decibles.ts`).
 *
 * Qué significa cada tipo es una interpretación de [ENT l.458–465] a
 * confirmar con la lista real del negocio (entrego 32): ver la 040.
 */

export const TIPOS_PRECIO = ['por_cantidad', 'por_rango', 'por_zona'] as const;
export type TipoPrecio = (typeof TIPOS_PRECIO)[number];

export const NOMBRE_TIPO_PRECIO: Readonly<Record<TipoPrecio, string>> = {
  por_cantidad: 'Por cantidad exacta',
  por_rango: 'Por rango de cantidad',
  por_zona: 'Por zona o tamaño',
};

/** `total`: el valor es el de la línea entera. `por_unidad`: se multiplica por la cantidad. */
export const FORMAS_VALOR = ['total', 'por_unidad'] as const;
export type FormaValor = (typeof FORMAS_VALOR)[number];

export const NOMBRE_FORMA_VALOR: Readonly<Record<FormaValor, string>> = {
  total: 'Valor total',
  por_unidad: 'Valor por unidad',
};

/** Límites que también exige la base (040). */
export const VALOR_MAXIMO_COP = 1_000_000_000;
export const CANTIDAD_MAXIMA = 1000;
export const LARGO_ZONA = 80;
export const LARGO_UNIDAD = 30;
export const LARGO_NOTA_PRECIO = 300;

/** Marca de los datos inventados. Reservada: una persona no la puede escribir. */
export const MARCA_EJEMPLO_PRECIOS = '[EJEMPLO]';
/** Prefijo del código de los servicios de ejemplo (`crm-precios-cargar.sql`). */
export const PREFIJO_CODIGO_EJEMPLO = 'EJEMPLO-';

export function esServicioDeEjemplo(servicio: { nombre: string; codigo: string }): boolean {
  return servicio.nombre.startsWith(MARCA_EJEMPLO_PRECIOS) || servicio.codigo.startsWith(PREFIJO_CODIGO_EJEMPLO);
}

/** Cabecera exacta del CSV de importación, en este orden. */
export const CABECERA_CSV_PRECIOS = [
  'codigo_servicio',
  'tipo',
  'cantidad_desde',
  'cantidad_hasta',
  'zona',
  'unidad',
  'valor_cop',
  'forma_valor',
  'vigente_desde',
  'vigente_hasta',
  'nota',
] as const;
export const FILAS_MAXIMAS_CSV = 1000;
/** El cuerpo JSON del servidor admite ~100 kB; el CSV, un poco menos. */
export const CARACTERES_MAXIMOS_CSV = 90_000;

export type EstadoVigencia = 'vigente' | 'programada' | 'vencida';
export const NOMBRE_ESTADO_VIGENCIA: Readonly<Record<EstadoVigencia, string>> = {
  vigente: 'Vigente',
  programada: 'Programada',
  vencida: 'Vencida',
};

/** Los límites de una regla, como los guarda la 040. */
export interface LimitesPrecio {
  tipo: TipoPrecio;
  cantidadDesde: number | null;
  cantidadHasta: number | null;
  zona: string | null;
  unidad: string;
}

/** «2 sesiones», «de 3 a 5 unidades», «10 unidades o más», «Zona: rostro completo». */
export function describirLimites(regla: LimitesPrecio): string {
  const plural = (n: number) => (n === 1 ? regla.unidad : pluralizar(regla.unidad));
  if (regla.tipo === 'por_zona') return `Zona: ${regla.zona ?? '—'}`;
  const desde = regla.cantidadDesde ?? 1;
  if (regla.tipo === 'por_cantidad') return `${desde} ${plural(desde)}`;
  if (regla.cantidadHasta === null) return `${desde} ${plural(desde)} o más`;
  if (regla.cantidadHasta === desde) return `${desde} ${plural(desde)}`;
  return `de ${desde} a ${regla.cantidadHasta} ${pluralizar(regla.unidad)}`;
}

function pluralizar(palabra: string): string {
  if (!palabra) return palabra;
  // Abreviaturas sin vocal («ml», «cc») no cambian.
  if (!/[aeiouáéíóú]/i.test(palabra)) return palabra;
  if (/[aeiouáéíóú]$/i.test(palabra)) return `${palabra}s`;
  if (/ión$/i.test(palabra)) return `${palabra.slice(0, -3)}iones`;
  return `${palabra}es`;
}

export interface PrecioServicioVista extends LimitesPrecio {
  id: string;
  servicioId: string;
  servicioCodigo: string;
  servicioNombre: string;
  servicioActivo: boolean;
  esEjemplo: boolean;
  valorCop: number;
  formaValor: FormaValor;
  vigenteDesde: string;
  vigenteHasta: string | null;
  nota: string | null;
  version: number;
  estado: EstadoVigencia;
  creadoPor: string | null;
  creadoEn: string;
  actualizadoPor: string | null;
  actualizadoEn: string;
}

export interface ListaPreciosServicio {
  items: PrecioServicioVista[];
  /** Fecha de Bogotá con la que se calculó el estado de cada regla. */
  hoy: string;
}

/** Crear una regla. Los valores van en pesos enteros, sin decimales. */
export interface PrecioEntrada {
  servicioId: string;
  tipo: TipoPrecio;
  cantidadDesde: number | null;
  cantidadHasta: number | null;
  zona: string | null;
  unidad: string;
  valorCop: number;
  formaValor: FormaValor;
  vigenteDesde: string;
  vigenteHasta: string | null;
  nota: string | null;
}

/** Editar una regla: lo mismo salvo el servicio, y el motivo es obligatorio. */
export type PrecioEdicion = Omit<PrecioEntrada, 'servicioId'> & { motivo: string };

/** Cambiar el valor desde una fecha: cierra la regla el día anterior y abre otra igual con el valor nuevo. */
export interface NuevoValorEntrada {
  valorCop: number;
  desde: string;
  motivo: string;
}

export interface HistorialPrecioVista {
  version: number;
  operacion: 'creado' | 'editado';
  antes: Record<string, unknown> | null;
  despues: Record<string, unknown>;
  origen: 'panel' | 'csv' | 'sql';
  motivo: string | null;
  hechoPor: string | null;
  hechoEn: string;
}

export interface ErrorFilaCsv {
  /** Línea del archivo (la cabecera es la 1). */
  linea: number;
  campo: string;
  mensaje: string;
}

export interface ResultadoImportacionPrecios {
  simulado: boolean;
  /** Filas de datos leídas. */
  filas: number;
  /** Reglas creadas (0 si es simulación o si hubo errores). */
  creadas: number;
  errores: ErrorFilaCsv[];
}
