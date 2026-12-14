import { inicioDiaEnZona } from '../../nucleo/zona';
import {
  CATEGORIAS_CORRECCION_IA,
  MESES_INFORME_IA_MAXIMOS,
  MESES_INFORME_IA_POR_DEFECTO,
  NOMBRE_CATEGORIA_CORRECCION_IA,
  type CategoriaCorreccionIa,
  type ConteoCorreccionesIa,
  type FilaInformeCorreccionesIa,
  type InformeCorreccionesIa,
} from '../../comun/contratos';
import { ErrorValidacion } from '../../nucleo/errores-http';
import { diaBogota, percentil } from '../crm/conversaciones-derivadas';
import { aCsv } from '../ordenes/csv';
import { validarIdChatwoot } from './respuestas-ia';

/**
 * Informe mensual de correcciones de la IA (31B;, escenario
 * «reporte de calidad»: «se resumen por categoría, canal y agente para
 * priorizar correcciones del cerebro»). Funciones puras: sin red, sin base y
 * sin reloj propio.
 *
 * - **Mes:** el de la marca (`marcada_en`) en la zona del negocio. Volver a marcar una
 *   respuesta pone la marca de nuevo en la cola y la cuenta en el mes nuevo.
 * - **Canal:** la bandeja de Chatwoot de la conversación (`chatwoot_bandeja_id`).
 * - **Agente:** hoy hay un solo agent bot, así que no hay columna por agente.
 * - **Tiempo hasta atender:** minutos enteros de `marcada_en` a `atendida_en`,
 *   solo de las atendidas (mediana por rango más cercano y promedio).
 *
 * Nada de la conversación ni de las personas entra aquí: solo categoría,
 * bandeja y fechas. El CSV es el mismo informe, fila a fila.
 */

/** Lo único que el informe lee de `correcciones_agente`. */
export interface MarcaParaInforme {
  categoria: CategoriaCorreccionIa;
  bandejaId: number | null;
  /** ms epoch. */
  marcadaEn: number;
  atendidaEn: number | null;
}

export interface RangoMeses {
  desde: string;
  hasta: string;
  meses: string[];
  /** 00:00 del día 1 de `desde` en la zona del negocio, ms. */
  inicio: number;
  /** 00:00 del día 1 del mes siguiente a `hasta` en la zona del negocio, ms (excluido). */
  finExcluido: number;
}

const MES = /^(\d{4})-(0[1-9]|1[0-2])$/;
const UN_MINUTO = 60_000;

/** AAAA-MM del negocio de un instante. */
export function mesBogota(ms: number): string {
  return diaBogota(ms).slice(0, 7);
}

/** 00:00 del día 1 de ese mes en la zona del negocio. */
export function inicioMesBogota(mes: string): number {
  return inicioDiaEnZona(`${mes}-01`).getTime();
}

/** El mes `n` meses después (o antes, con `n` negativo). */
export function sumarMeses(mes: string, n: number): string {
  const [anio, numero] = mes.split('-').map(Number) as [number, number];
  const total = anio * 12 + (numero - 1) + n;
  return `${String(Math.floor(total / 12)).padStart(4, '0')}-${String((total % 12) + 1).padStart(2, '0')}`;
}

function mes(valor: unknown, campo: string, porDefecto: string): string {
  const crudo = typeof valor === 'string' ? valor.trim() : '';
  if (!crudo) return porDefecto;
  if (!MES.test(crudo)) throw new ErrorValidacion('Mes inválido.', [{ campo, mensaje: 'Usa el formato AAAA-MM.' }]);
  return crudo;
}

/** Rango de meses del informe. Por defecto, los últimos {@link MESES_INFORME_IA_POR_DEFECTO} del negocio contando el actual. */
export function leerRangoMeses(consulta: Record<string, unknown>, ahora: number): RangoMeses {
  const hasta = mes(consulta['hasta'], 'hasta', mesBogota(ahora));
  const desde = mes(consulta['desde'], 'desde', sumarMeses(hasta, -(MESES_INFORME_IA_POR_DEFECTO - 1)));
  if (desde > hasta) {
    throw new ErrorValidacion('Rango de meses inválido.', [{ campo: 'desde', mensaje: '«Desde» no puede ser posterior a «hasta».' }]);
  }
  const meses: string[] = [];
  for (let m = desde; m <= hasta; m = sumarMeses(m, 1)) {
    meses.push(m);
    if (meses.length > MESES_INFORME_IA_MAXIMOS) {
      throw new ErrorValidacion('Rango de meses demasiado largo.', [{ campo: 'desde', mensaje: `Como mucho ${MESES_INFORME_IA_MAXIMOS} meses.` }]);
    }
  }
  return { desde, hasta, meses, inicio: inicioMesBogota(desde), finExcluido: inicioMesBogota(sumarMeses(hasta, 1)) };
}

/** `?bandeja=<id>` opcional. */
export function leerBandejaInforme(valor: unknown): number | null {
  const crudo = typeof valor === 'number' ? String(valor) : typeof valor === 'string' ? valor.trim() : '';
  return crudo ? validarIdChatwoot(crudo, 'bandeja') : null;
}

export function leerSeparadorCsv(valor: unknown): ',' | ';' {
  if (valor === undefined || valor === null || valor === '' || valor === ',') return ',';
  if (valor === ';') return ';';
  throw new ErrorValidacion('Separador inválido.', [{ campo: 'separador', mensaje: 'Usa «,» o «;».' }]);
}

function conteo(marcas: readonly MarcaParaInforme[]): ConteoCorreccionesIa {
  const minutos = marcas
    .filter(m => m.atendidaEn !== null)
    .map(m => Math.max(0, Math.round(((m.atendidaEn as number) - m.marcadaEn) / UN_MINUTO)));
  const atendidas = minutos.length;
  return {
    marcadas: marcas.length,
    atendidas,
    pendientes: marcas.length - atendidas,
    minutosHastaAtenderMediana: percentil(minutos, 50),
    minutosHastaAtenderPromedio: atendidas === 0 ? null : Math.round(minutos.reduce((a, b) => a + b, 0) / atendidas),
  };
}

/**
 * El informe del rango: una fila por mes, bandeja y categoría con marcas, y
 * los totales por mes, por categoría y general, calculados aquí (ningún total
 * se escribe a mano). Lo que caiga fuera del rango se descarta.
 */
export function informeMensual(
  marcas: readonly MarcaParaInforme[],
  rango: RangoMeses,
  bandeja: number | null,
  nombreBandeja: (id: number) => string,
): InformeCorreccionesIa {
  const delRango = marcas.filter(
    m => m.marcadaEn >= rango.inicio && m.marcadaEn < rango.finExcluido && (bandeja === null || m.bandejaId === bandeja),
  );
  const orden = new Map(CATEGORIAS_CORRECCION_IA.map((c, i) => [c, i]));
  const nombre = (id: number | null) => (id === null ? 'Sin bandeja' : nombreBandeja(id));

  const grupos = new Map<string, { mes: string; bandejaId: number | null; categoria: CategoriaCorreccionIa; marcas: MarcaParaInforme[] }>();
  for (const m of delRango) {
    const mesMarca = mesBogota(m.marcadaEn);
    const clave = `${mesMarca}|${m.bandejaId ?? ''}|${m.categoria}`;
    let grupo = grupos.get(clave);
    if (!grupo) {
      grupo = { mes: mesMarca, bandejaId: m.bandejaId, categoria: m.categoria, marcas: [] };
      grupos.set(clave, grupo);
    }
    grupo.marcas.push(m);
  }
  const filas: FilaInformeCorreccionesIa[] = [...grupos.values()]
    .map(g => ({ mes: g.mes, bandejaId: g.bandejaId, bandeja: nombre(g.bandejaId), categoria: g.categoria, ...conteo(g.marcas) }))
    .sort(
      (a, b) =>
        a.mes.localeCompare(b.mes) ||
        a.bandeja.localeCompare(b.bandeja, 'es') ||
        (a.bandejaId ?? 0) - (b.bandejaId ?? 0) ||
        (orden.get(a.categoria) ?? 0) - (orden.get(b.categoria) ?? 0),
    );

  return {
    desde: rango.desde,
    hasta: rango.hasta,
    meses: rango.meses,
    bandeja,
    filas,
    porMes: rango.meses.map(m => ({ mes: m, ...conteo(delRango.filter(x => mesBogota(x.marcadaEn) === m)) })),
    porCategoria: CATEGORIAS_CORRECCION_IA.map(c => ({ categoria: c, ...conteo(delRango.filter(x => x.categoria === c)) })),
    total: conteo(delRango),
  };
}

export const COLUMNAS_CSV_INFORME = [
  'mes',
  'bandeja_id',
  'bandeja',
  'categoria',
  'categoria_nombre',
  'marcadas',
  'atendidas',
  'pendientes',
  'minutos_hasta_atender_mediana',
  'minutos_hasta_atender_promedio',
] as const;

/**
 * El informe en CSV (`aCsv`: comillas, BOM y fórmulas neutralizadas). Solo
 * las columnas de {@link COLUMNAS_CSV_INFORME}: ni textos de la conversación,
 * ni comentarios de quien marca, ni nombres de personas, ni ids de
 * conversaciones o mensajes. Los minutos son enteros para que Excel no dependa
 * del separador decimal.
 */
export function informeCsv(informe: InformeCorreccionesIa, separador: ',' | ';'): string {
  return aCsv(
    [...COLUMNAS_CSV_INFORME],
    informe.filas.map(f => [
      f.mes,
      f.bandejaId,
      f.bandeja,
      f.categoria,
      NOMBRE_CATEGORIA_CORRECCION_IA[f.categoria],
      f.marcadas,
      f.atendidas,
      f.pendientes,
      f.minutosHastaAtenderMediana,
      f.minutosHastaAtenderPromedio,
    ]),
    separador,
  );
}
