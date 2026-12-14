import { ZONA_HORARIA } from '../../nucleo/zona';
import { randomUUID } from 'crypto';
import { Body, Controller, Get, Header, Inject, Injectable, Logger, type OnModuleInit, Optional, Put, Req } from '@nestjs/common';
import {
  DIAS_DESERCION_MAX,
  DIAS_DESERCION_MIN,
  DIAS_DESERCION_POR_DEFECTO,
  DIAS_INDICADORES_CORREO,
  DIAS_SEMANA,
  MAX_DESTINATARIOS_AVISOS,
  NOMBRE_DIA_SEMANA,
  NOMBRE_PASO_RECORRIDO,
  REPORTE_SEMANAL_POR_DEFECTO,
  horaEnPalabras,
  leerDestinatariosAvisos,
  textoPorcentaje,
  type AgendadasVista,
  type AjustesIndicadores,
  type AjustesIndicadoresVista,
  type AvisoMarketingParaServidor,
  type DetalleCampo,
  type DiaSemana,
  type IndicadoresGestionVista,
  type Proporcion,
  type ReporteSemanal,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Colas } from '../../nucleo/colas';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import { ErrorValidacion } from '../../nucleo/errores-http';
import { diaBogota } from '../crm/conversaciones-derivadas';
import { exigirCuenta } from '../exigir';
import { CasosAgendadas } from './agendadas';
import { contextoDelSistema, horaBogota, inicioDeHora } from './envio-agendadas';
import { CasosIndicadoresGestion, inicioDiaBogota, sumarDiasFecha } from './indicadores-gestion';

/** El trabajo que revisa cada hora a quién le toca el resumen semanal. Diez minutos después de la hora en punto. */
export const TRABAJO_REPORTE_SEMANAL = 'supervision:reporte-semanal';
export const CRON_REPORTE_SEMANAL = '10 * * * *';

const DIA_CORTO_A_NUMERO: Readonly<Record<string, DiaSemana>> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
const DIA_SEMANA_BOGOTA = new Intl.DateTimeFormat('en-US', { timeZone: ZONA_HORARIA, weekday: 'short' });
const FECHA_CORTA = new Intl.DateTimeFormat('es-CO', { timeZone: 'UTC', day: 'numeric', month: 'long' });
const N = (n: number) => n.toLocaleString('es-CO');

/** El día de la semana en la zona del negocio (1 lunes … 7 domingo). Pura. */
export function diaSemanaBogota(ahora: Date): DiaSemana {
  return DIA_CORTO_A_NUMERO[DIA_SEMANA_BOGOTA.format(ahora)] ?? 1;
}

/** Si a esta hora le toca salir al resumen. Pura. */
export function tocaReporteSemanal(r: ReporteSemanal, ahora: Date): boolean {
  return r.activo && r.destinatarios.length > 0 && diaSemanaBogota(ahora) === r.dia && horaBogota(ahora) === r.hora;
}

/** Valida lo que manda el panel. Lanza `ErrorValidacion` con el detalle por campo. Pura. */
export function validarAjustesIndicadores(cuerpo: unknown): AjustesIndicadores {
  const o = typeof cuerpo === 'object' && cuerpo !== null && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : {};
  const r = typeof o['reporte'] === 'object' && o['reporte'] !== null ? (o['reporte'] as Record<string, unknown>) : {};
  const detalles: DetalleCampo[] = [];
  const dias = o['diasDesercion'];
  if (typeof dias !== 'number' || !Number.isInteger(dias) || dias < DIAS_DESERCION_MIN || dias > DIAS_DESERCION_MAX) {
    detalles.push({ campo: 'diasDesercion', mensaje: `Un número de días entre ${DIAS_DESERCION_MIN} y ${DIAS_DESERCION_MAX}.` });
  }
  if (typeof r['activo'] !== 'boolean') detalles.push({ campo: 'activo', mensaje: 'Sí o no.' });
  if (!DIAS_SEMANA.includes(r['dia'] as DiaSemana)) detalles.push({ campo: 'dia', mensaje: 'Un día de la semana.' });
  const hora = r['hora'];
  if (typeof hora !== 'number' || !Number.isInteger(hora) || hora < 0 || hora > 23) detalles.push({ campo: 'hora', mensaje: 'Una hora del día, de 0 a 23.' });
  const lectura = leerDestinatariosAvisos(r['destinatarios']);
  if (!lectura.ok) detalles.push({ campo: 'destinatarios', mensaje: lectura.motivo });
  if (lectura.ok && r['activo'] === true && lectura.destinatarios.length === 0) detalles.push({ campo: 'destinatarios', mensaje: 'Agrega al menos un correo para encenderlo.' });
  if (detalles.length > 0) throw new ErrorValidacion('Revisa los ajustes de los indicadores.', detalles);
  return {
    diasDesercion: dias as number,
    reporte: { activo: r['activo'] as boolean, dia: r['dia'] as DiaSemana, hora: hora as number, destinatarios: lectura.ok ? lectura.destinatarios : [] },
  };
}

/** Lo que entra en el correo: la semana, la anterior y los indicadores. */
export interface DatosReporteSemanal {
  desde: string;
  hasta: string;
  leads: { semana: number; anterior: number };
  agendadas: { semana: AgendadasVista['totales']; anterior: number };
  indicadores: IndicadoresGestionVista;
}

const fechaCorta = (dia: string) => FECHA_CORTA.format(new Date(`${dia}T12:00:00Z`));
const conBase = (p: Proporcion, de: string) => (p.base === 0 ? `sin ${de} en el periodo` : `${textoPorcentaje(p)} (${N(p.cumplen)} de ${N(p.base)} ${de})`);

/**
 * El correo del resumen semanal, sin nombres de clientes: leads y asesorías agendadas de la semana frente a la
 * anterior, y los indicadores de gestión de los últimos 90 días. Pura.
 */
export function redactarReporteSemanal(d: DatosReporteSemanal, r: ReporteSemanal): Omit<AvisoMarketingParaServidor, 'id' | 'destinatarios'> {
  const i = d.indicadores;
  const a = d.agendadas.semana;
  const filas: Array<[string, string]> = [
    ['Semana', `del ${fechaCorta(d.desde)} al ${fechaCorta(d.hasta)}`],
    ['Leads nuevos', `${N(d.leads.semana)} (semana anterior: ${N(d.leads.anterior)})`],
    ['Asesorías agendadas', `${N(a.agendadas)}: ${N(a.porIa)} por la IA y ${N(a.porPersonas)} por el equipo (semana anterior: ${N(d.agendadas.anterior)})`],
    ['Indicadores de gestión', `últimos ${i.dias} días, del ${fechaCorta(i.desde)} al ${fechaCorta(i.hasta)}`],
    ['Servicio más frecuente', i.masFrecuente ? `${i.masFrecuente.nombre} (${N(i.masFrecuente.veces)} ${i.masFrecuente.veces === 1 ? 'vez' : 'veces'})` : 'ninguno realizado en el periodo'],
    ['Aceptación de la primera sesión', conBase(i.primeraSesion, 'asesorías con asistencia')],
    ['Deserción', conBase(i.desercion, `órdenes empezadas; abandonada: más de ${i.diasDesercion} días sin nada realizado`)],
    ['Aceptación de órdenes', conBase(i.aceptacionOrdenes, 'órdenes emitidas')],
    ['Ítems realizados', conBase(i.itemsRealizados, 'ítems de las órdenes del periodo')],
  ];
  for (const p of i.servicios.filter(x => x.items.base > 0).slice(0, 5)) {
    filas.push([`Ítems realizados · ${p.nombre}`, `${textoPorcentaje(p.items)} (${N(p.items.cumplen)} de ${N(p.items.base)})`]);
  }
  filas.push(['Recorrido de la asesoría', i.recorrido.map(p => `${NOMBRE_PASO_RECORRIDO[p.paso].toLowerCase()}: ${N(p.cantidad)}`).join(' → ')]);
  return {
    tipo: 'reporte',
    asunto: `Resumen semanal: ${N(a.agendadas)} asesorías agendadas, ${N(d.leads.semana)} leads (${fechaCorta(d.desde)} al ${fechaCorta(d.hasta)})`,
    titulo: `Resumen de la semana del ${fechaCorta(d.desde)} al ${fechaCorta(d.hasta)}`,
    filas,
    nota: 'Las cifras salen de las citas, órdenes y pagos registrados en el CRM. La definición de cada indicador está en el CRM, en Supervisión › Indicadores de gestión.',
    pie: `Este resumen lo envía el CRM cada ${NOMBRE_DIA_SEMANA[r.dia]} a las ${horaEnPalabras(r.hora)}. Quién lo recibe y cuándo se cambia en Supervisión › Indicadores de gestión › Resumen semanal por correo.`,
  };
}

interface FilaAjustes {
  dias_desercion: number;
  envio_activo: boolean;
  envio_dia: number;
  envio_hora: number;
  destinatarios: string[] | null;
  ultimo_envio_hora: Date | string | null;
  actualizado_en: Date | string;
  actualizado_por_nombre: string | null;
}

const iso = (v: Date | string | null): string | null => (v ? new Date(v).toISOString() : null);

/**
 * Ajustes de «Indicadores de gestión» (191): el plazo de deserción y el resumen semanal por correo. El trabajo
 * {@link TRABAJO_REPORTE_SEMANAL} corre cada hora y, el día y a la hora elegidos, deja el correo en la cola de los avisos
 * (`avisos_marketing_envios`, alcance `reporte`), la misma que usa «Agendadas hoy». Una sola vez por hora y negocio.
 */
@Injectable()
export class CasosReporteSemanal implements OnModuleInit {
  private readonly log = new Logger('ReporteSemanal');

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
    @Inject(CasosIndicadoresGestion) private readonly indicadores: Pick<CasosIndicadoresGestion, 'calcular'>,
    @Inject(CasosAgendadas) private readonly agendadas: Pick<CasosAgendadas, 'vista'>,
    @Optional() @Inject(Colas) private readonly colas?: Pick<Colas, 'registrar' | 'programar'> | null,
  ) {}

  onModuleInit(): void {
    if (!this.colas) return;
    this.colas.registrar(TRABAJO_REPORTE_SEMANAL, () => this.enviarLosQueTocan());
    void this.colas.programar('scheduled', TRABAJO_REPORTE_SEMANAL, CRON_REPORTE_SEMANAL);
  }

  async vista(contexto: Contexto): Promise<AjustesIndicadoresVista> {
    const fila = await this.leer(exigirCuenta(contexto));
    const a = fila ? this.desdeFila(fila) : { diasDesercion: DIAS_DESERCION_POR_DEFECTO, reporte: REPORTE_SEMANAL_POR_DEFECTO };
    return {
      diasDesercion: a.diasDesercion,
      reporte: {
        ...a.reporte,
        maximo: MAX_DESTINATARIOS_AVISOS,
        actualizadoPor: fila?.actualizado_por_nombre ?? null,
        actualizadoEn: fila ? iso(fila.actualizado_en) : null,
        ultimoEnvio: fila ? iso(fila.ultimo_envio_hora) : null,
      },
    };
  }

  async guardar(contexto: Contexto, cuerpo: unknown): Promise<AjustesIndicadoresVista> {
    const cuentaId = exigirCuenta(contexto);
    const nuevo = validarAjustesIndicadores(cuerpo);
    const antes = await this.leer(cuentaId);
    const r = nuevo.reporte;
    await this.db.query(
      `INSERT INTO indicadores_gestion_ajustes (cuenta_id, dias_desercion, envio_activo, envio_dia, envio_hora, destinatarios, actualizado_por, actualizado_en)
       VALUES ($1, $2, $3, $4, $5, $6::text[], $7, now())
       ON CONFLICT (cuenta_id) DO UPDATE SET dias_desercion = EXCLUDED.dias_desercion, envio_activo = EXCLUDED.envio_activo,
         envio_dia = EXCLUDED.envio_dia, envio_hora = EXCLUDED.envio_hora, destinatarios = EXCLUDED.destinatarios,
         actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`,
      [cuentaId, nuevo.diasDesercion, r.activo, r.dia, r.hora, r.destinatarios, contexto.actor.id],
    );
    // Sin los correos en la auditoría: cuántos y sus dominios, como en «Agendadas hoy».
    const resumen = (a: AjustesIndicadores) => ({
      diasDesercion: a.diasDesercion,
      activo: a.reporte.activo,
      dia: a.reporte.dia,
      hora: a.reporte.hora,
      correos: a.reporte.destinatarios.length,
      dominios: [...new Set(a.reporte.destinatarios.map(c => c.slice(c.lastIndexOf('@') + 1)))].sort(),
    });
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'indicadores_ajustes_cambiados',
      recurso: 'indicadores_gestion_ajustes',
      recursoId: null,
      antes: antes ? resumen(this.desdeFila(antes)) : null,
      despues: resumen(nuevo),
      solicitudId: contexto.solicitudId,
    });
    return this.vista(contexto);
  }

  /** Arma los datos del correo de un negocio: la semana que termina ayer, la anterior y los indicadores. */
  async datos(cuentaId: string, diasDesercion: number, ahora: Date): Promise<DatosReporteSemanal> {
    const hasta = sumarDiasFecha(diaBogota(ahora.getTime()), -1);
    const desde = sumarDiasFecha(hasta, -6);
    const desdeAnterior = sumarDiasFecha(desde, -7);
    const hastaAnterior = sumarDiasFecha(desde, -1);
    const contexto = contextoDelSistema(cuentaId);
    const [leads, semana, anterior, indicadores] = await Promise.all([
      this.db.query<{ semana: number; anterior: number }>(
        `SELECT count(*) FILTER (WHERE creado_en >= $3)::int AS semana, count(*) FILTER (WHERE creado_en < $3)::int AS anterior
           FROM leads WHERE cuenta_id = $1 AND NOT es_demo AND creado_en >= $2 AND creado_en < $4`,
        [cuentaId, inicioDiaBogota(desdeAnterior).toISOString(), inicioDiaBogota(desde).toISOString(), inicioDiaBogota(sumarDiasFecha(hasta, 1)).toISOString()],
      ),
      this.agendadas.vista(contexto, desde, hasta, undefined, undefined, ahora.getTime()),
      this.agendadas.vista(contexto, desdeAnterior, hastaAnterior, undefined, undefined, ahora.getTime()),
      this.indicadores.calcular(cuentaId, sumarDiasFecha(hasta, -(DIAS_INDICADORES_CORREO - 1)), hasta, diasDesercion, ahora.getTime()),
    ]);
    const l = leads.rows[0] ?? { semana: 0, anterior: 0 };
    return {
      desde,
      hasta,
      leads: { semana: Number(l.semana), anterior: Number(l.anterior) },
      agendadas: { semana: semana.totales, anterior: anterior.totales.agendadas },
      indicadores,
    };
  }

  /** El trabajo de cada hora: deja en la cola el correo de cada negocio a la que le toca. Devuelve cuántos encoló. */
  async enviarLosQueTocan(ahora: Date = new Date()): Promise<{ encolados: number }> {
    const llave = inicioDeHora(ahora);
    const filas = await this.db.query<FilaAjustes & { cuenta_id: string }>(
      `SELECT cuenta_id, dias_desercion, envio_activo, envio_dia, envio_hora, destinatarios, ultimo_envio_hora, actualizado_en,
              NULL AS actualizado_por_nombre
         FROM indicadores_gestion_ajustes WHERE envio_activo`,
    );
    let encolados = 0;
    for (const fila of filas.rows) {
      const a = this.desdeFila(fila);
      if (!tocaReporteSemanal(a.reporte, ahora)) continue;
      // Se reclama la hora antes de armar el correo: otra vuelta del trabajo en la misma hora no lo repite.
      const reclamada = await this.db.query(
        `UPDATE indicadores_gestion_ajustes SET ultimo_envio_hora = $2
          WHERE cuenta_id = $1 AND envio_activo AND ultimo_envio_hora IS DISTINCT FROM $2::timestamptz`,
        [fila.cuenta_id, llave.toISOString()],
      );
      if ((reclamada.rowCount ?? 0) === 0) continue;
      try {
        const datos = await this.datos(fila.cuenta_id, a.diasDesercion, ahora);
        const correo = redactarReporteSemanal(datos, a.reporte);
        const id = randomUUID();
        await this.db.query(
          `INSERT INTO avisos_marketing_envios (id, cuenta_id, creado_por, alcance, motivo, quien, destinatarios, estado, correo)
           VALUES ($1, $2, NULL, 'reporte', NULL, 'CRM', $3::text[], 'pendiente', $4::jsonb)`,
          [id, fila.cuenta_id, a.reporte.destinatarios, JSON.stringify(correo)],
        );
        await this.auditor.registrar({
          cuentaId: fila.cuenta_id,
          actorId: null,
          accion: 'reporte_semanal_encolado',
          recurso: 'aviso_marketing',
          recursoId: id,
          antes: null,
          despues: { desde: datos.desde, hasta: datos.hasta, correos: a.reporte.destinatarios.length },
          solicitudId: randomUUID(),
        });
        encolados += 1;
      } catch (error) {
        this.log.error(`No se pudo armar el resumen semanal: ${(error as Error).message}`);
      }
    }
    return { encolados };
  }

  private async leer(cuentaId: string): Promise<FilaAjustes | null> {
    const r = await this.db.query<FilaAjustes>(
      `SELECT a.dias_desercion, a.envio_activo, a.envio_dia, a.envio_hora, a.destinatarios, a.ultimo_envio_hora, a.actualizado_en,
              u.nombre_completo AS actualizado_por_nombre
         FROM indicadores_gestion_ajustes a LEFT JOIN usuarios u ON u.id = a.actualizado_por WHERE a.cuenta_id = $1`,
      [cuentaId],
    );
    return r.rows[0] ?? null;
  }

  private desdeFila(f: FilaAjustes): AjustesIndicadores {
    return {
      diasDesercion: Number(f.dias_desercion),
      reporte: {
        activo: f.envio_activo === true,
        dia: Number(f.envio_dia) as DiaSemana,
        hora: Number(f.envio_hora),
        destinatarios: Array.isArray(f.destinatarios) ? f.destinatarios : [],
      },
    };
  }
}

type Peticion = { contexto: Contexto };

/** `GET|PUT /api/ejecutivo/indicadores-gestion/ajustes`: con el permiso de Supervisión; Auditoría solo lee. */
@Controller('ejecutivo/indicadores-gestion/ajustes')
export class ControladorReporteSemanal {
  constructor(@Inject(CasosReporteSemanal) private readonly casos: CasosReporteSemanal) {}

  @Get()
  @Permiso('panel:ejecutivo')
  @Header('Cache-Control', 'no-store')
  vista(@Req() p: Peticion) {
    return this.casos.vista(p.contexto);
  }

  @Put()
  @Permiso('panel:ejecutivo')
  guardar(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.guardar(p.contexto, cuerpo);
  }
}
