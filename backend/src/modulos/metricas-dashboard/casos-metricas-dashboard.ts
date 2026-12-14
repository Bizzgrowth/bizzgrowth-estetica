import { ZONA_HORARIA } from '../../nucleo/zona';
import { Inject, Injectable } from '@nestjs/common';
import {
  CANALES,
  ESTADOS_CITA_QUE_NO_OCUPAN,
  ESTADOS_RESERVA_QUE_OCUPAN,
  ETAPAS_EMBUDO_DASHBOARD,
  PERIODOS_DASHBOARD,
  PERIODO_DASHBOARD_POR_DEFECTO,
  type Canal,
  type CodigoPermiso,
  type EtapaEmbudoDashboard,
  type MetricasDashboard,
  type PeriodoDashboard,
} from '../../comun/contratos';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorAplicacion } from '../../nucleo/errores-http';
import { ambitoDe, filtroPropios, type Ambito } from '../../nucleo/ambito-propios';
import { diaBogota } from '../crm/conversaciones-derivadas';
import { exigirCuenta } from '../exigir';
import { CasosScoring } from '../scoring/casos-scoring';
import { sqlLeadActivo, sqlLeadEnEtapaGanada } from '../crm/lead-activo';
import { sqlPorcentajeSla, UMBRALES_SLA } from '../scoring/motor-scoring';

type Consultable = Pick<BaseDatos, 'query'>;

/**
 * Un `dias` que no es uno de los periodos del selector. 400 con el formato de
 * error de siempre (`codigo`, `mensaje`, `detalles`), como el rango de fechas
 * de la auditoría (`ErrorRangoAuditoria`).
 */
export class ErrorPeriodoDashboard extends ErrorAplicacion {
  readonly codigo = 'validacion' as const;
  readonly estadoHttp = 400;
}

/** `?dias=`: ausente → el periodo por defecto; `7`, `14` o `30` → ese; lo demás, 400. */
export function leerPeriodo(crudo: unknown): PeriodoDashboard {
  if (crudo === undefined) return PERIODO_DASHBOARD_POR_DEFECTO;
  const periodo = PERIODOS_DASHBOARD.find(valor => typeof crudo === 'string' && crudo.trim() === String(valor));
  if (periodo === undefined) {
    throw new ErrorPeriodoDashboard('Revisa el periodo.', [
      { campo: 'dias', mensaje: `Elige ${PERIODOS_DASHBOARD.slice(0, -1).join(', ')} o ${PERIODOS_DASHBOARD[PERIODOS_DASHBOARD.length - 1]} días.` },
    ]);
  }
  return periodo;
}

const redondear1 = (valor: number): number => Math.round(valor * 10) / 10;

/**
 * DASHBOARD-METRICAS: las cifras y gráficas del Dashboard en una
 * sola respuesta (`GET /api/panel/metricas?dias=7|14|30`, contrato en
 * `contratos/src/metricas-dashboard.ts`). **Solo lectura**: no escribe, no
 * audita (no hay datos de personas, solo conteos) y no cambia nada.
 *
 * Cada sección se calcula con la misma definición y el mismo alcance que la
 * API que la alimentaba, y llega en `null` sin su permiso:
 *
 * - `leads`, `embudo`, `conversion` (`lead:leer`): todos los leads de la cuenta,
 *   sin alcance por rol, como `GET /api/conversaciones/leads`
 *   (`CasosConversaciones.leads`). Fecha de entrada = `leads.creado_en`.
 * - `porCanal`, `sla` (`lead:leer`, como su API desde la 080): los leads activos (`sqlLeadActivo`:
 * ni convertidos ni perdidos, decisión 3, ni en una etapa del
 * pipeline que cierra el lead) con el alcance de
 *   `GET /api/scoring/panel-leads`
 *   (`CasosPanelLeads.panel` sin filtros): todo con `panel:ejecutivo`; si no,
 *   los propios (`asignado_a`) y los sin asignar. Minutos del SLA de
 *   `CasosScoring.umbralesDe`. El panel lee como mucho `TOPE_PANEL_LEADS`
 *   leads; aquí se cuentan todos.
 * - `clientes` (`cliente:leer`): `count(*)` de `clientes` de la cuenta.
 * - `citasHoy` (`cita:leer`): citas que empiezan hoy en la zona del negocio, sin las que ya
 *   no ocupan la agenda (`ESTADOS_CITA_QUE_NO_OCUPAN`), con el alcance de
 *   `GET /api/agenda/citas` (`profesionalesPropios`: el PROFESIONAL solo ve
 *   su agenda).
 *   «Confirmadas» = `confirmada_local`; «por confirmar» = `propuesta`.
 *
 * Embudo por cohorte: los leads que entraron en el periodo. Cada etapa cuenta
 * los de la cohorte que llegaron a ella **o a una posterior**, así que nunca
 * sube. Definición decidida por el usuario, con los datos que
 * ya existen:
 *
 * - nuevos: todo lead de la cohorte;
 * - contactados: tiene primera respuesta (`primera_respuesta_en`) o ya fue
 *   atendido (`estado` `en_atencion` o `convertido`);
 * - asesoría agendada: se convirtió (`estado = 'convertido'`), o su cliente
 *   (`leads.cliente_id`) tiene alguna cita en `citas` (cualquier tipo y
 *   estado), o la IA le apartó una hora (`agenda_ia_reservas.lead_id` en
 *   `ESTADOS_RESERVA_QUE_OCUPAN`: `apartada` o `confirmada`);
 * - asistieron: su cliente asistió a alguna cita (`citas.estado = 'asistio'`);
 * - clientes: hizo un servicio o pagó: su cliente asistió a una cita de
 *   tipo servicio (`citas.tipo = 'servicio'` y `estado = 'asistio'`;
 *   no asesoría ni control) o tiene un pago validado por una persona
 *   (`pagos.estado = 'validado_humano'`), o el equipo lo dejó en una etapa del
 *   pipeline que cierra como venta lograda (`pipeline_etapas.resultado =
 * 'ganado'`: la posición es la fuente del resultado, no `leads.estado`).
 *   «Orden de servicio pagada» no existe
 *   como dato: `ordenes_servicio` no tiene estado de pago ni `pagos` apunta a
 *   la orden (005), así que el pago se mira en `pagos` del cliente.
 *
 * Solo cuentan las citas y los pagos creados desde que el lead entró
 * (`creado_en`): al convertirse, un lead puede quedar con un cliente que ya
 * existía (mismo teléfono, `CasosCrm.convertirLead`), y su historia anterior
 * no es de esta cohorte.
 *
 * Permisos: el Inicio no es un módulo, es la portada de la sesión (080): la
 * ruta pide solo la sesión y cada sección sale si la persona tiene el módulo
 * del que viene (Leads, Clientes, Agenda); si no, llega en `null`. Se
 * comprueban con el ámbito de cada módulo (`ambito-propios.ts`): con
 * «propios», cada número cuenta solo sus leads, sus clientes y sus citas.
 */
@Injectable()
export class CasosMetricasDashboard {
  constructor(
    @Inject(BaseDatos) private readonly db: Consultable,
    @Inject(CasosScoring) private readonly scoring: Pick<CasosScoring, 'umbralesDe'>,
  ) {}

  async metricas(contexto: Contexto, diasCrudo?: unknown, ahora: number = Date.now()): Promise<MetricasDashboard> {
    const cuentaId = exigirCuenta(contexto);
    const periodo = leerPeriodo(diasCrudo);

    const ambito = (permiso: CodigoPermiso) => ambitoDe(this.db, contexto, [permiso]);
    const [leads, clientesAmbito, citas] = await Promise.all([ambito('lead:leer'), ambito('cliente:leer'), ambito('cita:leer')]);
    const yo = contexto.actor.id;

    // Hoy en la zona del negocio con el ayudante del panel de leads; el resto de fechas, en SQL desde este día.
    const hoy = diaBogota(ahora);
    const [serie, embudo, activos, clientes, citasHoy] = await Promise.all([
      leads ? this.serie(cuentaId, periodo, hoy, leads, yo) : null,
      leads ? this.embudo(cuentaId, periodo, hoy, leads, yo) : null,
      leads ? this.activos(cuentaId, ahora, leads, yo) : null,
      clientesAmbito ? this.clientes(cuentaId, clientesAmbito, yo) : null,
      citas ? this.citasHoy(cuentaId, hoy, citas, yo) : null,
    ]);

    // Los límites del periodo salen de la serie si se calculó; si no, de la base igual.
    const limites = serie ? { desde: serie.desde, hasta: serie.hasta } : await this.limites(periodo, hoy);
    const total = serie?.puntos.reduce((suma, punto) => suma + punto.leads, 0) ?? 0;
    const cohorte = embudo?.[0]?.cantidad ?? 0;
    const clientesCohorte = embudo?.[embudo.length - 1]?.cantidad ?? 0;

    return {
      periodo,
      desde: limites.desde,
      hasta: limites.hasta,
      generadoEn: new Date(ahora).toISOString(),
      leads: serie
        ? { serie: serie.puntos, total, totalAnterior: serie.totalAnterior, promedioDiario: redondear1(total / periodo) }
        : null,
      embudo,
      conversion: embudo
        ? { leads: cohorte, clientes: clientesCohorte, porcentaje: cohorte === 0 ? 0 : redondear1((clientesCohorte / cohorte) * 100) }
        : null,
      porCanal: activos?.porCanal ?? null,
      sla: activos?.sla ?? null,
      clientes,
      citasHoy,
    };
  }

  /**
   * Leads que entraron por día del negocio en el periodo y en el anterior de
   * igual largo, en una consulta: `generate_series` da los `2 × periodo` días
   * (los que no tienen leads quedan en 0) y se parten aquí.
   */
  private async serie(
    cuentaId: string,
    periodo: PeriodoDashboard,
    hoy: string,
    ambito: Ambito,
    yo: string,
  ): Promise<{ puntos: { fecha: string; leads: number }[]; totalAnterior: number; desde: string; hasta: string }> {
    const consulta = await this.db.query<{ fecha: string; leads: number }>(
      `WITH dias AS (
         -- Fechas sin zona (timestamp, no timestamptz): el día no depende de la zona de la sesión.
         SELECT g.dia::date AS fecha
         FROM generate_series(($3::date - (2 * $2::int - 1))::timestamp, $3::date::timestamp, interval '1 day') AS g(dia)
       ),
       conteo AS (
         SELECT (l.creado_en AT TIME ZONE '${ZONA_HORARIA}')::date AS fecha, count(*)::int AS leads
         FROM leads l
         WHERE l.cuenta_id = $1
           AND l.creado_en >= (($3::date - (2 * $2::int - 1))::timestamp AT TIME ZONE '${ZONA_HORARIA}')
           AND l.creado_en < (($3::date + 1)::timestamp AT TIME ZONE '${ZONA_HORARIA}')${filtroPropios('lead', ambito, 'l', '$1', '$4::uuid')}
         GROUP BY 1
       )
       SELECT to_char(d.fecha, 'YYYY-MM-DD') AS fecha, coalesce(c.leads, 0)::int AS leads
       FROM dias d
       LEFT JOIN conteo c ON c.fecha = d.fecha
       ORDER BY d.fecha`,
      [cuentaId, periodo, hoy, yo],
    );
    const filas = consulta.rows.map(fila => ({ fecha: fila.fecha, leads: Number(fila.leads) }));
    const puntos = filas.slice(periodo);
    return {
      puntos,
      totalAnterior: filas.slice(0, periodo).reduce((suma, fila) => suma + fila.leads, 0),
      desde: puntos[0]?.fecha ?? hoy,
      hasta: puntos[puntos.length - 1]?.fecha ?? hoy,
    };
  }

  /** Primer y último día del periodo cuando no se pidió la serie (sin `lead:leer`). */
  private async limites(periodo: PeriodoDashboard, hoy: string): Promise<{ desde: string; hasta: string }> {
    const consulta = await this.db.query<{ desde: string; hasta: string }>(
      `SELECT to_char($2::date - ($1::int - 1), 'YYYY-MM-DD') AS desde, to_char($2::date, 'YYYY-MM-DD') AS hasta`,
      [periodo, hoy],
    );
    const fila = consulta.rows[0];
    return { desde: fila?.desde ?? hoy, hasta: fila?.hasta ?? hoy };
  }

  /** El embudo de la cohorte del periodo (ver la definición de cada etapa arriba). Una consulta. */
  private async embudo(cuentaId: string, periodo: PeriodoDashboard, hoy: string, ambito: Ambito, yo: string): Promise<{ etapa: EtapaEmbudoDashboard; cantidad: number }[]> {
    const consulta = await this.db.query<Record<EtapaEmbudoDashboard, number>>(
      `WITH cohorte AS (
         SELECT l.id, l.estado, l.primera_respuesta_en, l.cliente_id, l.creado_en,
                ${sqlLeadEnEtapaGanada('l')} AS ganada
         FROM leads l
         WHERE l.cuenta_id = $1
           AND l.creado_en >= (($3::date - ($2::int - 1))::timestamp AT TIME ZONE '${ZONA_HORARIA}')
           AND l.creado_en < (($3::date + 1)::timestamp AT TIME ZONE '${ZONA_HORARIA}')${filtroPropios('lead', ambito, 'l', '$1', '$5::uuid')}
       ),
       -- Citas del cliente del lead creadas desde que el lead entró.
       citas_cohorte AS (
         SELECT c.id AS lead_id,
                bool_or(ci.estado = 'asistio') AS asistio,
                bool_or(ci.estado = 'asistio' AND ci.tipo = 'servicio') AS servicio
         FROM cohorte c
         JOIN citas ci ON ci.cuenta_id = $1 AND ci.cliente_id = c.cliente_id AND ci.creado_en >= c.creado_en
         GROUP BY c.id
       ),
       -- Pagos validados por una persona del cliente del lead, desde que el lead entró.
       pagos_cohorte AS (
         SELECT DISTINCT c.id AS lead_id
         FROM cohorte c
         JOIN pagos p ON p.cuenta_id = $1 AND p.cliente_id = c.cliente_id AND p.estado = 'validado_humano' AND p.creado_en >= c.creado_en
       ),
       reservas_cohorte AS (
         SELECT DISTINCT r.lead_id
         FROM agenda_ia_reservas r
         WHERE r.cuenta_id = $1 AND r.estado = ANY($4::text[]) AND r.lead_id IN (SELECT id FROM cohorte)
       ),
       etapas AS (
         SELECT (coalesce(ci.servicio, false) OR pa.lead_id IS NOT NULL OR c.ganada) AS cliente,
                coalesce(ci.asistio, false) AS asistio,
                (c.estado = 'convertido' OR ci.lead_id IS NOT NULL OR r.lead_id IS NOT NULL) AS agendada,
                (c.primera_respuesta_en IS NOT NULL OR c.estado IN ('en_atencion', 'convertido')) AS contactado
         FROM cohorte c
         LEFT JOIN citas_cohorte ci ON ci.lead_id = c.id
         LEFT JOIN pagos_cohorte pa ON pa.lead_id = c.id
         LEFT JOIN reservas_cohorte r ON r.lead_id = c.id
       )
       SELECT count(*)::int AS nuevos,
              count(*) FILTER (WHERE contactado OR agendada OR asistio OR cliente)::int AS contactados,
              count(*) FILTER (WHERE agendada OR asistio OR cliente)::int AS asesoria_agendada,
              count(*) FILTER (WHERE asistio OR cliente)::int AS asistieron,
              count(*) FILTER (WHERE cliente)::int AS clientes
       FROM etapas`,
      [cuentaId, periodo, hoy, [...ESTADOS_RESERVA_QUE_OCUPAN], yo],
    );
    const fila = consulta.rows[0];
    return ETAPAS_EMBUDO_DASHBOARD.map(etapa => ({ etapa, cantidad: Number(fila?.[etapa] ?? 0) }));
  }

  /**
   * Leads activos por canal y por grupo del SLA, con el alcance del panel de
   * leads. Una consulta agrupada por canal; los 5 canales de `CANALES`, en su
   * orden, también los que están en 0. Un canal fuera del catálogo cuenta en
   * el SLA pero no tiene porción en la dona.
   *
   * El porcentaje es `sqlPorcentajeSla` y los umbrales, `UMBRALES_SLA`, los
   * dos de `scoring/motor-scoring.ts` (la regla de `estadoSla()`),
   * agrupados como `grupoDe()` del panel de leads: «vencido» junta vencido y
   * crítico (≥ `UMBRALES_SLA.vencido`); «por vencer» es ≥
   * `UMBRALES_SLA.porVencer`. Se cuentan en SQL para no traer los leads a
   * memoria; la prueba
   * `metricas-dashboard.test.ts` compara el resultado con
   * `grupoDe(slaDeLead())` y con `GET /api/scoring/panel-leads`, para que no
   * se separen.
   */
  private async activos(
    cuentaId: string,
    ahora: number,
    ambito: Ambito,
    yo: string,
  ): Promise<{ porCanal: { canal: Canal; cantidad: number }[]; sla: { vencidos: number; porVencer: number; aTiempo: number } }> {
    const umbrales = await this.scoring.umbralesDe(cuentaId);
    const consulta = await this.db.query<{ canal: string; activos: number; vencidos: number; por_vencer: number }>(
      `SELECT l.canal,
              count(*)::int AS activos,
              count(*) FILTER (WHERE s.porcentaje >= $5::numeric)::int AS vencidos,
              count(*) FILTER (WHERE s.porcentaje >= $6::numeric AND s.porcentaje < $5::numeric)::int AS por_vencer
       FROM leads l
       CROSS JOIN LATERAL (
         SELECT ${sqlPorcentajeSla({ creadoEn: 'l.creado_en', primeraRespuestaEn: 'l.primera_respuesta_en', slaMinutos: '$4::numeric', ahora: '$3::timestamptz' })} AS porcentaje
       ) s
       WHERE l.cuenta_id = $1 AND ${sqlLeadActivo('l')}${filtroPropios('lead', ambito, 'l', '$1', '$2::uuid')}
       GROUP BY l.canal`,
      [cuentaId, yo, new Date(ahora).toISOString(), umbrales.slaMinutos, UMBRALES_SLA.vencido, UMBRALES_SLA.porVencer],
    );
    const porCanal = new Map<string, number>();
    let activos = 0;
    let vencidos = 0;
    let porVencer = 0;
    for (const fila of consulta.rows) {
      porCanal.set(fila.canal, Number(fila.activos));
      activos += Number(fila.activos);
      vencidos += Number(fila.vencidos);
      porVencer += Number(fila.por_vencer);
    }
    return {
      porCanal: CANALES.map(canal => ({ canal, cantidad: porCanal.get(canal) ?? 0 })),
      sla: { vencidos, porVencer, aTiempo: activos - vencidos - porVencer },
    };
  }

  /** Los clientes de la cuenta que ve (con «propios», las suyas, y lo dice para que el panel no diga «del negocio»). */
  private async clientes(cuentaId: string, ambito: Ambito, yo: string): Promise<{ total: number; propios: boolean }> {
    const consulta = await this.db.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM clientes p WHERE p.cuenta_id = $1${filtroPropios('cliente', ambito, 'p', '$1', '$2::uuid')}`,
      [cuentaId, yo],
    );
    return { total: Number(consulta.rows[0]?.total ?? 0), propios: ambito === 'propios' };
  }

  /** Citas que empiezan hoy en la zona del negocio, con el alcance de `GET /api/agenda/citas`. */
  private async citasHoy(
    cuentaId: string,
    hoy: string,
    ambito: Ambito,
    yo: string,
  ): Promise<{ total: number; confirmadas: number; porConfirmar: number }> {
    const consulta = await this.db.query<{ total: number; confirmadas: number; por_confirmar: number }>(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE c.estado = 'confirmada_local')::int AS confirmadas,
              count(*) FILTER (WHERE c.estado = 'propuesta')::int AS por_confirmar
       FROM citas c
       WHERE c.cuenta_id = $1
         AND c.estado <> ALL($3::text[])
         AND c.inicio >= ($2::date::timestamp AT TIME ZONE '${ZONA_HORARIA}')
         AND c.inicio < (($2::date + 1)::timestamp AT TIME ZONE '${ZONA_HORARIA}')${filtroPropios('cita', ambito, 'c', '$1', '$4::uuid')}`,
      [cuentaId, hoy, [...ESTADOS_CITA_QUE_NO_OCUPAN], yo],
    );
    const fila = consulta.rows[0];
    return {
      total: Number(fila?.total ?? 0),
      confirmadas: Number(fila?.confirmadas ?? 0),
      porConfirmar: Number(fila?.por_confirmar ?? 0),
    };
  }
}
