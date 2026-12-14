import { ZONA_HORARIA, inicioDiaEnZona } from '../../nucleo/zona';
import { Controller, Get, Header, Inject, Injectable, Query, Req } from '@nestjs/common';
import {
  DIAS_DESERCION_POR_DEFECTO,
  MAX_SERVICIOS_INDICADORES,
  PERIODOS_INDICADORES,
  PERIODO_INDICADORES_POR_DEFECTO,
  proporcion,
  type IndicadoresGestionVista,
  type PeriodoIndicadores,
  type ServicioIndicador,
} from '../../comun/contratos';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import { ErrorValidacion } from '../../nucleo/errores-http';
import { diaBogota } from '../crm/conversaciones-derivadas';
import { exigirCuenta } from '../exigir';

const DIA_MS = 86_400_000;

/** El periodo pedido (`dias`), o el de por defecto si no viene. Lanza `ErrorValidacion` si no es uno de la lista. Pura. */
export function leerPeriodoIndicadores(valor: unknown): PeriodoIndicadores {
  if (valor === undefined || valor === null || valor === '') return PERIODO_INDICADORES_POR_DEFECTO;
  const n = Number(valor);
  if (!PERIODOS_INDICADORES.includes(n as PeriodoIndicadores)) {
    throw new ErrorValidacion('Periodo inválido.', [{ campo: 'dias', mensaje: `Elige ${PERIODOS_INDICADORES.join(', ')} días.` }]);
  }
  return n as PeriodoIndicadores;
}

/** AAAA-MM-DD sumando días (días de calendario). Pura. */
export function sumarDiasFecha(dia: string, dias: number): string {
  return new Date(Date.parse(`${dia}T12:00:00Z`) + dias * DIA_MS).toISOString().slice(0, 10);
}

/** El instante en que empieza un día en la zona del negocio. Pura. */
export function inicioDiaBogota(dia: string): Date {
  return inicioDiaEnZona(dia);
}

interface FilaServicio {
  id: string;
  nombre: string;
  realizados?: number;
  total?: number;
  hechos?: number;
}

/**
 * Une los servicios realizados en el periodo con los ítems de las órdenes emitidas en el periodo, y los ordena por
 * lo realizado y después por lo ordenado. Pura.
 */
export function unirServicios(realizados: readonly FilaServicio[], deOrdenes: readonly FilaServicio[]): ServicioIndicador[] {
  const mapa = new Map<string, { nombre: string; realizadosPeriodo: number; total: number; hechos: number }>();
  for (const r of realizados) mapa.set(r.id, { nombre: r.nombre, realizadosPeriodo: Number(r.realizados ?? 0), total: 0, hechos: 0 });
  for (const o of deOrdenes) {
    const actual = mapa.get(o.id) ?? { nombre: o.nombre, realizadosPeriodo: 0, total: 0, hechos: 0 };
    actual.total = Number(o.total ?? 0);
    actual.hechos = Number(o.hechos ?? 0);
    mapa.set(o.id, actual);
  }
  return [...mapa.entries()]
    .map(([id, p]) => ({ id, nombre: p.nombre, realizadosPeriodo: p.realizadosPeriodo, items: proporcion(p.hechos, p.total) }))
    .sort((a, b) => b.realizadosPeriodo - a.realizadosPeriodo || b.items.base - a.items.base || a.nombre.localeCompare(b.nombre, 'es'));
}

/**
 * «Indicadores de gestión» (Supervisión): se calculan al pedirlos, desde las citas, las órdenes de servicio y los
 * pagos del CRM, sin lo marcado como demostración. La definición de cada uno, en palabras, está en
 * `definicionIndicador` (contratos), la misma que ve el negocio.
 */
@Injectable()
export class CasosIndicadoresGestion {
  constructor(@Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>) {}

  /** El plazo de deserción del negocio (60 si nunca lo cambió). */
  async diasDesercion(cuentaId: string): Promise<number> {
    const r = await this.db.query<{ dias_desercion: number }>(`SELECT dias_desercion FROM indicadores_gestion_ajustes WHERE cuenta_id = $1`, [cuentaId]);
    return r.rows[0] ? Number(r.rows[0].dias_desercion) : DIAS_DESERCION_POR_DEFECTO;
  }

  /** `GET /api/ejecutivo/indicadores-gestion?dias=30|90|180|365`: del día `hoy − dias + 1` a hoy, días del negocio. */
  async vista(contexto: Contexto, diasCrudo?: unknown, ahora: number = Date.now()): Promise<IndicadoresGestionVista> {
    const cuentaId = exigirCuenta(contexto);
    const dias = leerPeriodoIndicadores(diasCrudo);
    const hasta = diaBogota(ahora);
    return this.calcular(cuentaId, sumarDiasFecha(hasta, -(dias - 1)), hasta, await this.diasDesercion(cuentaId), ahora);
  }

  /** Los seis indicadores de `desde` a `hasta` (AAAA-MM-DD, incluidos), contados hasta `ahora`. */
  async calcular(cuentaId: string, desde: string, hasta: string, diasDesercion: number, ahora: number = Date.now()): Promise<IndicadoresGestionVista> {
    const inicio = inicioDiaBogota(desde).toISOString();
    const fin = inicioDiaBogota(sumarDiasFecha(hasta, 1)).toISOString();
    const momento = new Date(ahora).toISOString();

    const [realizados, deOrdenes, ordenes, asesorías] = await Promise.all([
      this.db.query<FilaServicio>(
        `SELECT i.servicio_id::text AS id, p.nombre, count(*)::int AS realizados
           FROM items_orden i
           JOIN ordenes_servicio o ON o.id = i.orden_id
           JOIN servicios p ON p.id = i.servicio_id
          WHERE o.cuenta_id = $1 AND NOT o.es_demo AND NOT i.es_demo AND o.estado <> 'anulada'
            AND i.ejecutado AND i.ejecutado_en >= $2 AND i.ejecutado_en < $3
          GROUP BY i.servicio_id, p.nombre`,
        [cuentaId, inicio, fin],
      ),
      this.db.query<FilaServicio>(
        `SELECT i.servicio_id::text AS id, p.nombre, count(*)::int AS total, count(*) FILTER (WHERE i.ejecutado)::int AS hechos
           FROM items_orden i
           JOIN ordenes_servicio o ON o.id = i.orden_id
           JOIN servicios p ON p.id = i.servicio_id
          WHERE o.cuenta_id = $1 AND NOT o.es_demo AND NOT i.es_demo AND o.estado IN ('emitida', 'ejecutada')
            AND o.emitida_en >= $2 AND o.emitida_en < $3
          GROUP BY i.servicio_id, p.nombre`,
        [cuentaId, inicio, fin],
      ),
      this.db.query<{ emitidas: number; aceptadas: number; empezadas: number; abandonadas: number }>(
        `WITH o AS (
           SELECT o.id,
                  EXISTS (SELECT 1 FROM items_orden i WHERE i.orden_id = o.id AND NOT i.es_demo AND i.ejecutado) AS empezada,
                  EXISTS (SELECT 1 FROM items_orden i WHERE i.orden_id = o.id AND NOT i.es_demo AND NOT i.ejecutado) AS pendiente,
                  (SELECT max(i.ejecutado_en) FROM items_orden i WHERE i.orden_id = o.id AND NOT i.es_demo AND i.ejecutado) AS ultimo,
                  EXISTS (SELECT 1 FROM pagos g WHERE g.orden_id = o.id AND NOT g.es_demo AND g.estado = 'validado_humano') AS pagada
             FROM ordenes_servicio o
            WHERE o.cuenta_id = $1 AND NOT o.es_demo AND o.estado IN ('emitida', 'ejecutada')
              AND o.emitida_en >= $2 AND o.emitida_en < $3
         )
         SELECT count(*)::int AS emitidas,
                count(*) FILTER (WHERE empezada OR pagada)::int AS aceptadas,
                count(*) FILTER (WHERE empezada)::int AS empezadas,
                count(*) FILTER (WHERE empezada AND pendiente AND ultimo < $4::timestamptz - make_interval(days => $5::int))::int AS abandonadas
           FROM o`,
        [cuentaId, inicio, fin, momento, diasDesercion],
      ),
      this.db.query<{ asesorías: number; asistieron: number; mismo_dia: number; con_orden: number; con_pago: number; con_realizado: number }>(
        `WITH v AS (
           SELECT c.id, c.cliente_id, c.estado = 'asistio' AS asistio,
                  (c.inicio AT TIME ZONE '${ZONA_HORARIA}')::date AS dia,
                  ((c.inicio AT TIME ZONE '${ZONA_HORARIA}')::date::timestamp AT TIME ZONE '${ZONA_HORARIA}') AS desde_dia
             FROM citas c
            WHERE c.cuenta_id = $1 AND NOT c.es_demo AND c.tipo = 'asesoria' AND c.estado NOT IN ('cancelada', 'liberada')
              AND c.inicio >= $2 AND c.inicio < $3 AND c.inicio <= $4::timestamptz
         ), m AS (
           SELECT v.asistio,
                  EXISTS (SELECT 1 FROM items_orden i JOIN ordenes_servicio o ON o.id = i.orden_id
                           WHERE o.cuenta_id = $1 AND o.cliente_id = v.cliente_id AND NOT o.es_demo AND NOT i.es_demo AND o.estado <> 'anulada'
                             AND i.ejecutado AND (i.ejecutado_en AT TIME ZONE '${ZONA_HORARIA}')::date = v.dia)
                  OR EXISTS (SELECT 1 FROM citas p
                              WHERE p.cuenta_id = $1 AND p.cliente_id = v.cliente_id AND NOT p.es_demo AND p.tipo = 'servicio'
                                AND p.estado = 'asistio' AND (p.inicio AT TIME ZONE '${ZONA_HORARIA}')::date = v.dia) AS mismo_dia,
                  EXISTS (SELECT 1 FROM ordenes_servicio o
                           WHERE o.cuenta_id = $1 AND o.cliente_id = v.cliente_id AND NOT o.es_demo
                             AND o.estado IN ('emitida', 'ejecutada') AND o.emitida_en >= v.desde_dia) AS orden,
                  EXISTS (SELECT 1 FROM pagos g
                           WHERE g.cuenta_id = $1 AND g.cliente_id = v.cliente_id AND NOT g.es_demo AND g.estado = 'validado_humano'
                             AND g.cita_id IS DISTINCT FROM v.id AND coalesce(g.validado_en, g.creado_en) >= v.desde_dia) AS pago,
                  EXISTS (SELECT 1 FROM items_orden i JOIN ordenes_servicio o ON o.id = i.orden_id
                           WHERE o.cuenta_id = $1 AND o.cliente_id = v.cliente_id AND NOT o.es_demo AND NOT i.es_demo AND o.estado <> 'anulada'
                             AND i.ejecutado AND i.ejecutado_en >= v.desde_dia) AS realizado
             FROM v
         )
         SELECT count(*)::int AS asesorías,
                count(*) FILTER (WHERE asistio)::int AS asistieron,
                count(*) FILTER (WHERE asistio AND mismo_dia)::int AS mismo_dia,
                count(*) FILTER (WHERE asistio AND orden)::int AS con_orden,
                count(*) FILTER (WHERE asistio AND orden AND pago)::int AS con_pago,
                count(*) FILTER (WHERE asistio AND orden AND pago AND realizado)::int AS con_realizado
           FROM m`,
        [cuentaId, inicio, fin, momento],
      ),
    ]);

    const todos = unirServicios(realizados.rows, deOrdenes.rows);
    const top = todos[0];
    const o = ordenes.rows[0] ?? { emitidas: 0, aceptadas: 0, empezadas: 0, abandonadas: 0 };
    const v = asesorías.rows[0] ?? { asesorías: 0, asistieron: 0, mismo_dia: 0, con_orden: 0, con_pago: 0, con_realizado: 0 };
    const totalItems = todos.reduce((s, p) => s + p.items.base, 0);
    const hechos = todos.reduce((s, p) => s + p.items.cumplen, 0);

    return {
      dias: Math.round((Date.parse(`${hasta}T12:00:00Z`) - Date.parse(`${desde}T12:00:00Z`)) / DIA_MS) + 1,
      desde,
      hasta,
      diasDesercion,
      masFrecuente: top && top.realizadosPeriodo > 0 ? { nombre: top.nombre, veces: top.realizadosPeriodo } : null,
      primeraSesion: proporcion(Number(v.mismo_dia), Number(v.asistieron)),
      desercion: proporcion(Number(o.abandonadas), Number(o.empezadas)),
      aceptacionOrdenes: proporcion(Number(o.aceptadas), Number(o.emitidas)),
      itemsRealizados: proporcion(hechos, totalItems),
      servicios: todos.slice(0, MAX_SERVICIOS_INDICADORES),
      recorrido: [
        { paso: 'asesorías', cantidad: Number(v.asesorías) },
        { paso: 'asistieron', cantidad: Number(v.asistieron) },
        { paso: 'con_orden', cantidad: Number(v.con_orden) },
        { paso: 'con_pago', cantidad: Number(v.con_pago) },
        { paso: 'con_realizado', cantidad: Number(v.con_realizado) },
      ],
      calculadoEn: momento,
    };
  }
}

type Peticion = { contexto: Contexto };

/** `GET /api/ejecutivo/indicadores-gestion?dias=…`: solo lectura, con el permiso de Supervisión (`panel:ejecutivo`). */
@Controller('ejecutivo/indicadores-gestion')
export class ControladorIndicadoresGestion {
  constructor(@Inject(CasosIndicadoresGestion) private readonly casos: CasosIndicadoresGestion) {}

  @Get()
  @Permiso('panel:ejecutivo')
  @Header('Cache-Control', 'no-store')
  vista(@Req() p: Peticion, @Query('dias') dias?: string) {
    return this.casos.vista(p.contexto, dias);
  }
}
