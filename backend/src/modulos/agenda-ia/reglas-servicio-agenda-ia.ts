import { Body, Controller, Delete, Get, Inject, Injectable, Param, Put, Req } from '@nestjs/common';
import {
  reglaServicioLimita,
  validarReglaServicioAgendaIa,
  type PeticionReglaServicioAgendaIa,
  type ReglaServicioAgendaIa,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import { ErrorNoEncontrado, ErrorValidacion } from '../../nucleo/errores-http';
import { exigirCuenta } from '../exigir';
import type { ProfesionalMotor, Intervalo, ReglaMotor } from './motor-agenda-ia';
import { profesionalVigente } from '../agenda/ficha-profesional';
import { llenarDesdeDe } from '../../agenda/llenar-desde';

/**
 * (144): reglas de la Agenda de la IA por servicio: días, horas, duración del cupo y si solo se ofrece cuando
 * atiende alguno de sus profesionales. Contrato en `contratos/src/agenda-ia-reglas.ts`.
 *
 * Lo que no es de aquí se lee de su dueño y no se copia: los profesionales (`matriz_routing`, «Servicios › quién
 * lo atiende»), su jornada (`disponibilidad`) y sus ausencias (`bloqueos_profesional`).
 */

interface Consultable {
  query<T extends object = Record<string, unknown>>(texto: string, params?: unknown[]): Promise<{ rows: T[]; rowCount?: number | null }>;
}

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface FilaRegla {
  dias: number[] | null;
  hora_desde: string | null;
  hora_hasta: string | null;
  duracion_min: number | null;
  segun_profesionales: boolean;
}

function hhmm(valor: string | null): string | null {
  return valor ? valor.slice(0, 5) : null;
}

/** Los profesionales activos que hacen el servicio (como `consultarProfesionalesIa`: usuario activo y asignación activa). */
const SQL_PROFESIONALES_DEL_SERVICIO = `SELECT e.id, e.nombre_visible AS nombre, e.preferencias_agenda
   FROM matriz_routing m
   JOIN profesionales e ON e.id = m.profesional_id AND e.cuenta_id = m.cuenta_id AND ${profesionalVigente('e')}
  WHERE m.cuenta_id = $1 AND m.servicio_id = $2 AND m.activo
  ORDER BY m.prioridad, e.nombre_visible`;

/** Todos los profesionales vigentes de la cuenta (sin los de demostración): los que pueden atender una asesoría. */
const SQL_PROFESIONALES_DE_LA_CUENTA = `SELECT e.id, e.nombre_visible AS nombre, e.preferencias_agenda
   FROM profesionales e
  WHERE e.cuenta_id = $1 AND ${profesionalVigente('e')} AND NOT e.es_demo
  ORDER BY e.nombre_visible`;

/**
 * La regla del servicio para el motor, con la agenda de sus profesionales entre `desde` y `hasta` si la regla lo
 * pide. `null` si no tiene regla. Con «solo cuando atiende alguno de sus profesionales» y nadie marcado en
 * Servicios, no se miran (`profesionales: null`).
 *
 * `siempreJornada` (lo que la IA ofrece y aparta): la IA nunca ofrece una hora en que no atiende nadie. Aunque el
 * servicio no tenga regla (o no la tenga marcada), se miran la jornada y las ausencias de quienes lo hacen y, si no
 * lo hace nadie en particular (o no se sabe qué servicio es), de todos los profesionales del negocio. Un
 * profesional sin horario cargado cuenta según «Profesionales sin horario cargado» (`sinHorarioDisponible`).
 */
export async function cargarReglaMotor(
  q: Consultable,
  cuentaId: string,
  servicioId: string | null,
  desde: Date,
  hasta: Date,
  sinHorarioDisponible = true,
  siempreJornada = false,
): Promise<ReglaMotor | null> {
  const fila = servicioId
    ? (
        await q.query<FilaRegla>(
          `SELECT dias, hora_desde::text, hora_hasta::text, duracion_min, segun_profesionales
             FROM agenda_ia_reglas_servicio WHERE cuenta_id = $1 AND servicio_id = $2`,
          [cuentaId, servicioId],
        )
      ).rows[0]
    : undefined;
  if (!fila && !siempreJornada) return null;
  let profesionales: ProfesionalMotor[] | null = null;
  if (fila?.segun_profesionales || siempreJornada) {
    let marcados = servicioId
      ? (await q.query<{ id: string; nombre: string; preferencias_agenda: unknown }>(SQL_PROFESIONALES_DEL_SERVICIO, [cuentaId, servicioId])).rows
      : [];
    if (marcados.length === 0 && siempreJornada) {
      marcados = (await q.query<{ id: string; nombre: string; preferencias_agenda: unknown }>(SQL_PROFESIONALES_DE_LA_CUENTA, [cuentaId])).rows;
    }
    const ids = marcados.map(f => f.id);
    if (ids.length > 0) {
      const jornada = await q.query<{ profesional_id: string; dia_semana: number; hora_inicio: string; hora_fin: string }>(
        `SELECT profesional_id, dia_semana, hora_inicio::text, hora_fin::text FROM disponibilidad
          WHERE cuenta_id = $1 AND profesional_id = ANY($2::uuid[]) AND tipo = 'habitual'`,
        [cuentaId, ids],
      );
      const bloqueos = await q.query<{ profesional_id: string; clase: string; inicio: Date | string | null; fin: Date | string | null; dia_semana: number | null; hora_inicio: string | null; hora_fin: string | null }>(
        `SELECT profesional_id, clase, inicio, fin, dia_semana, hora_inicio::text, hora_fin::text FROM bloqueos_profesional
          WHERE cuenta_id = $1 AND profesional_id = ANY($2::uuid[]) AND NOT es_demo
            AND (clase = 'semanal' OR (inicio < $4 AND fin > $3))`,
        [cuentaId, ids, desde.toISOString(), hasta.toISOString()],
      );
      profesionales = ids.map(id => ({
        nombre: marcados.find(m => m.id === id)?.nombre ?? '',
        jornada: unirFranjas(
          jornada.rows
            .filter(j => j.profesional_id === id)
            .map(j => ({ diaSemana: Number(j.dia_semana), desde: j.hora_inicio.slice(0, 5), hasta: j.hora_fin.slice(0, 5) })),
        ),
        puntuales: bloqueos.rows
          .filter(b => b.profesional_id === id && b.clase === 'puntual' && b.inicio && b.fin)
          .map((b): Intervalo => ({ inicio: new Date(b.inicio as string), fin: new Date(b.fin as string) })),
        semanales: bloqueos.rows
          .filter(b => b.profesional_id === id && b.clase === 'semanal' && b.dia_semana !== null && b.hora_inicio && b.hora_fin)
          .map(b => ({ diaSemana: Number(b.dia_semana), desde: (b.hora_inicio as string).slice(0, 5), hasta: (b.hora_fin as string).slice(0, 5) })),
        llenarDesde: llenarDesdeDe(marcados.find(m => m.id === id)?.preferencias_agenda),
      }));
    }
  }
  return {
    dias: fila?.dias?.map(Number) ?? null,
    desde: hhmm(fila?.hora_desde ?? null),
    hasta: hhmm(fila?.hora_hasta ?? null),
    duracionMin: fila?.duracion_min === null || fila?.duracion_min === undefined ? null : Number(fila.duracion_min),
    profesionales,
    sinHorarioDisponible,
    // Lo que dice la regla del negocio (el resumen para el agente): sin regla, nada que decir.
    delNegocio: fila ? { segunProfesionales: fila.segun_profesionales } : null,
  };
}

/**
 * Las franjas de cada día unidas cuando se tocan o se pisan (8:00–9:00 y 9:00–13:00 son 8:00–13:00): una cita de
 * 8:45 a 9:15 cabe en la jornada aunque cruce el borde de dos franjas.
 */
export function unirFranjas(franjas: readonly { diaSemana: number; desde: string; hasta: string }[]): { diaSemana: number; desde: string; hasta: string }[] {
  const ordenadas = [...franjas].sort((a, b) => a.diaSemana - b.diaSemana || a.desde.localeCompare(b.desde));
  const salida: { diaSemana: number; desde: string; hasta: string }[] = [];
  for (const f of ordenadas) {
    const ultima = salida[salida.length - 1];
    if (ultima && ultima.diaSemana === f.diaSemana && f.desde <= ultima.hasta) {
      if (f.hasta > ultima.hasta) ultima.hasta = f.hasta;
    } else {
      salida.push({ ...f });
    }
  }
  return salida;
}

/**
 * el aviso de «contar como disponible a un profesional sin horario cargado»: los profesionales activos que hacen
 * algún servicio y no tienen jornada habitual cargada en «Agenda», y los servicios con «solo cuando atiende
 * alguno de sus profesionales» cuyos profesionales marcados no tienen ninguno horario (se quedarían sin cupos si la opción
 * está en No). Solo lectura.
 */
export async function avisoProfesionalesSinHorario(q: Consultable, cuentaId: string): Promise<{ profesionales: { id: string; nombre: string }[]; servicios: { id: string; nombre: string }[] }> {
  const profesionales = await q.query<{ id: string; nombre: string }>(
    `SELECT DISTINCT e.id, e.nombre_visible AS nombre
       FROM matriz_routing m
       JOIN profesionales e ON e.id = m.profesional_id AND e.cuenta_id = m.cuenta_id AND ${profesionalVigente('e')}
       JOIN servicios p ON p.id = m.servicio_id AND p.cuenta_id = m.cuenta_id AND p.activo AND NOT p.es_demo
      WHERE m.cuenta_id = $1 AND m.activo
        AND NOT EXISTS (SELECT 1 FROM disponibilidad d WHERE d.cuenta_id = e.cuenta_id AND d.profesional_id = e.id AND d.tipo = 'habitual')
      ORDER BY 2`,
    [cuentaId],
  );
  const servicios = await q.query<{ id: string; nombre: string }>(
    `SELECT p.id, p.nombre
       FROM agenda_ia_reglas_servicio r
       JOIN servicios p ON p.id = r.servicio_id AND p.cuenta_id = r.cuenta_id AND p.activo AND NOT p.es_demo
      WHERE r.cuenta_id = $1 AND r.segun_profesionales
        AND EXISTS (SELECT 1 FROM matriz_routing m JOIN profesionales e ON e.id = m.profesional_id AND e.cuenta_id = m.cuenta_id AND ${profesionalVigente('e')}
                    WHERE m.cuenta_id = p.cuenta_id AND m.servicio_id = p.id AND m.activo)
        AND NOT EXISTS (SELECT 1 FROM matriz_routing m JOIN profesionales e ON e.id = m.profesional_id AND e.cuenta_id = m.cuenta_id AND ${profesionalVigente('e')}
                         JOIN disponibilidad d ON d.cuenta_id = e.cuenta_id AND d.profesional_id = e.id AND d.tipo = 'habitual'
                        WHERE m.cuenta_id = p.cuenta_id AND m.servicio_id = p.id AND m.activo)
      ORDER BY 2`,
    [cuentaId],
  );
  return { profesionales: profesionales.rows, servicios: servicios.rows };
}

/** Panel «Reglas de la agenda de la IA › Por servicio». */
@Injectable()
export class CasosReglasServicioAgendaIa {
  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
  ) {}

  /** Todos los servicios activos del catálogo (sin los de demostración), con su regla si la tienen. */
  async listar(contexto: Contexto): Promise<ReglaServicioAgendaIa[]> {
    const cuentaId = exigirCuenta(contexto);
    const filas = await this.db.query<{
      id: string; nombre: string; categoria: string | null; tiene: boolean; dias: number[] | null; hora_desde: string | null; hora_hasta: string | null;
      duracion_min: number | null; segun_profesionales: boolean | null; actualizado_por: string | null; actualizado_en: Date | string | null;
      profesionales: string[] | null;
    }>(
      `SELECT p.id, p.nombre, p.categoria, (r.servicio_id IS NOT NULL) AS tiene, r.dias, r.hora_desde::text, r.hora_hasta::text,
              r.duracion_min, r.segun_profesionales, u.nombre_completo AS actualizado_por, r.actualizado_en,
              (SELECT array_agg(x.nombre ORDER BY x.prioridad, x.nombre) FROM (
                 SELECT e.nombre_visible AS nombre, m.prioridad FROM matriz_routing m
                   JOIN profesionales e ON e.id = m.profesional_id AND e.cuenta_id = m.cuenta_id AND ${profesionalVigente('e')}
                  WHERE m.cuenta_id = p.cuenta_id AND m.servicio_id = p.id AND m.activo) x) AS profesionales
         FROM servicios p
         LEFT JOIN agenda_ia_reglas_servicio r ON r.cuenta_id = p.cuenta_id AND r.servicio_id = p.id
         LEFT JOIN usuarios u ON u.id = r.actualizado_por
         LEFT JOIN servicio_ficha_agente f ON f.servicio_id = p.id
        WHERE p.cuenta_id = $1 AND p.activo AND NOT p.es_demo
        ORDER BY (r.servicio_id IS NULL), p.nombre`,
      [cuentaId],
    );
    return filas.rows.map(f => ({
      servicioId: f.id,
      servicio: f.nombre,
      categoria: f.categoria,
      tieneRegla: f.tiene,
      dias: f.dias?.map(Number) ?? null,
      desde: hhmm(f.hora_desde),
      hasta: hhmm(f.hora_hasta),
      duracionMin: f.duracion_min === null ? null : Number(f.duracion_min),
      segunProfesionales: f.segun_profesionales ?? false,
      profesionales: f.profesionales ?? [],
      actualizadoPor: f.actualizado_por,
      actualizadoEn: f.actualizado_en ? new Date(f.actualizado_en).toISOString() : null,
    }));
  }

  /** Guarda la regla. Una regla que no limita nada es lo mismo que no tenerla: se quita. */
  async guardar(contexto: Contexto, servicioId: string, cuerpo: unknown): Promise<ReglaServicioAgendaIa> {
    const cuentaId = exigirCuenta(contexto);
    const { valor, detalles } = validarReglaServicioAgendaIa(cuerpo);
    if (!valor) throw new ErrorValidacion('Revisa la regla.', detalles);
    await this.exigirServicio(cuentaId, servicioId);
    if (!reglaServicioLimita(valor)) return this.quitar(contexto, servicioId);
    const antes = await this.leer(cuentaId, servicioId);
    await this.db.query(
      `INSERT INTO agenda_ia_reglas_servicio (cuenta_id, servicio_id, dias, hora_desde, hora_hasta, duracion_min, segun_profesionales, actualizado_por, actualizado_en)
       VALUES ($1, $2, $3::smallint[], $4::time, $5::time, $6, $7, $8, now())
       ON CONFLICT (cuenta_id, servicio_id) DO UPDATE SET dias = EXCLUDED.dias, hora_desde = EXCLUDED.hora_desde, hora_hasta = EXCLUDED.hora_hasta,
         duracion_min = EXCLUDED.duracion_min, segun_profesionales = EXCLUDED.segun_profesionales, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`,
      [cuentaId, servicioId, valor.dias, valor.desde, valor.hasta, valor.duracionMin, valor.segunProfesionales, contexto.actor.id],
    );
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'agenda_ia_regla_servicio_cambiada',
      recurso: 'agenda_ia_regla_servicio',
      recursoId: servicioId,
      antes: antes ? { ...antes } : null,
      despues: { ...valor, origen: 'panel' },
      solicitudId: contexto.solicitudId,
    });
    return this.una(contexto, servicioId);
  }

  /** Quita la regla: el servicio se agenda como los demás. Sin regla, no hace nada. */
  async quitar(contexto: Contexto, servicioId: string): Promise<ReglaServicioAgendaIa> {
    const cuentaId = exigirCuenta(contexto);
    await this.exigirServicio(cuentaId, servicioId);
    const antes = await this.leer(cuentaId, servicioId);
    if (antes) {
      await this.db.query(`DELETE FROM agenda_ia_reglas_servicio WHERE cuenta_id = $1 AND servicio_id = $2`, [cuentaId, servicioId]);
      await this.auditor.registrar({
        cuentaId,
        actorId: contexto.actor.id,
        accion: 'agenda_ia_regla_servicio_quitada',
        recurso: 'agenda_ia_regla_servicio',
        recursoId: servicioId,
        antes: { ...antes },
        despues: { origen: 'panel' },
        solicitudId: contexto.solicitudId,
      });
    }
    return this.una(contexto, servicioId);
  }

  private async una(contexto: Contexto, servicioId: string): Promise<ReglaServicioAgendaIa> {
    const fila = (await this.listar(contexto)).find(r => r.servicioId === servicioId);
    if (!fila) throw new ErrorNoEncontrado('No encontramos ese servicio.');
    return fila;
  }

  private async leer(cuentaId: string, servicioId: string): Promise<PeticionReglaServicioAgendaIa | null> {
    const f = (
      await this.db.query<FilaRegla>(
        `SELECT dias, hora_desde::text, hora_hasta::text, duracion_min, segun_profesionales FROM agenda_ia_reglas_servicio WHERE cuenta_id = $1 AND servicio_id = $2`,
        [cuentaId, servicioId],
      )
    ).rows[0];
    if (!f) return null;
    return { dias: f.dias?.map(Number) ?? null, desde: hhmm(f.hora_desde), hasta: hhmm(f.hora_hasta), duracionMin: f.duracion_min === null ? null : Number(f.duracion_min), segunProfesionales: f.segun_profesionales };
  }

  /** Un servicio activo de la cuenta (no de demostración); si no, 404 (otra cuenta tampoco se distingue). */
  private async exigirServicio(cuentaId: string, servicioId: string): Promise<void> {
    if (!ES_UUID.test(servicioId)) throw new ErrorNoEncontrado('No encontramos ese servicio.');
    const r = await this.db.query(`SELECT 1 FROM servicios WHERE id = $1 AND cuenta_id = $2 AND activo AND NOT es_demo`, [servicioId, cuentaId]);
    if ((r.rowCount ?? 0) === 0) throw new ErrorNoEncontrado('No encontramos ese servicio.');
  }
}

type Peticion = { contexto: Contexto };

/**
 * `/api/agenda-ia/servicios`: ver, quien ve la agenda (`agenda-ia:ver`, un permiso por módulo; ADMIN, el
 * único con `agenda-ia:administrar`, también lo tiene); cambiar, quien administra las reglas
 * (`agenda-ia:administrar`, como el horario y los bloqueos). Igual en el panel: la sección vive en «Reglas de la agenda
 * de la IA», que solo abre con `agenda-ia:administrar`.
 */
@Controller('agenda-ia/servicios')
export class ControladorReglasServicioAgendaIa {
  constructor(@Inject(CasosReglasServicioAgendaIa) private readonly casos: CasosReglasServicioAgendaIa) {}

  @Get()
  @Permiso('agenda-ia:ver')
  listar(@Req() p: Peticion) {
    return this.casos.listar(p.contexto);
  }

  @Put(':id/regla')
  @Permiso('agenda-ia:administrar')
  guardar(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.guardar(p.contexto, id, cuerpo);
  }

  @Delete(':id/regla')
  @Permiso('agenda-ia:administrar')
  quitar(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.quitar(p.contexto, id);
  }
}
