import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, HttpCode, Inject, Injectable, Logger, Optional, type OnModuleInit, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import {
  ACCIONES_LISTA_ESPERA,
  AJUSTES_LISTA_ESPERA_INICIALES,
  FRANJAS_LISTA_ESPERA,
  LIMITES_LISTA_ESPERA,
  erroresCambioAjustesListaEspera,
  franjaEncajaListaEspera,
  type AccionListaEspera,
  type AjustesListaEspera,
  type EntradaListaEspera,
  type EstadoListaEspera,
  type FranjaListaEspera,
  type PeticionAnotarListaEspera,
  type RespuestaAnotarListaEspera,
  type VistaListaEspera,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Colas } from '../../nucleo/colas';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso, Publico } from '../../nucleo/decoradores';
import { ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { GuardiaServicio } from '../../nucleo/guardia-servicio';
import { puedeEfectivo } from '../../nucleo/guardia';
import { CasosAgendaIa } from '../agenda-ia/casos-agenda-ia';
import { exigirCuenta } from '../exigir';
import { RELOJ_PREVISIBLES, type RelojPrevisibles } from './alertas-turno';

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ES_FECHA = /^\d{4}-\d{2}-\d{2}$/;
export const TRABAJO_LISTA_ESPERA = 'lista-espera:revisar';
/** Cada 5 minutos, hora del negocio: marca los cupos liberados y vence lo que ya no vale. */
export const CRON_LISTA_ESPERA = '*/5 * * * *';
const DIAS_SIN_FECHA = 14;
const TOPE_REVISION = 200;
/** Cuánto vale una revisión hecha al abrir la pantalla (evita consultar la agenda en cada refresco). */
const ENFRIAMIENTO_MS = 60_000;

interface Fila {
  id: string;
  chatwoot_conversacion_id: string;
  servicio: string | null;
  profesional: string | null;
  fecha: Date | string | null;
  franja: FranjaListaEspera;
  estado: EstadoListaEspera;
  origen: 'ia' | 'persona';
  nota: string | null;
  cupo_inicio: Date | string | null;
  cupo_marcado_en: Date | string | null;
  avisada_en: Date | string | null;
  avisada_por: string | null;
  avisada_por_nombre: string | null;
  avisada_por_ia: boolean;
  aviso_ia_fallo: string | null;
  vence_en: Date | string;
  creado_en: Date | string;
}

const iso = (v: Date | string): string => new Date(v).toISOString();
const dia = (v: Date | string | null): string | null => (v === null ? null : typeof v === 'string' ? v.slice(0, 10) : v.toISOString().slice(0, 10));

/**
 * (B): lista de espera de cupos. Si no hay cupo en lo que pide el cliente, la IA ofrece anotarla (servicio,
 * profesional y día). Cuando la agenda de la IA vuelve a tener un cupo que encaja (una cancelación, una reserva que
 * caducó, un bloqueo que se quitó), el CRM lo marca; avisa la asesora o, si el negocio lo enciende, la IA. Apagada por defecto.
 */
@Injectable()
export class CasosListaEspera implements OnModuleInit {
  private readonly log = new Logger('ListaEspera');
  private enCurso: Promise<number> | null = null;
  private ultima = 0;

  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Auditor) private readonly auditor: Auditor,
    @Inject(RELOJ_PREVISIBLES) private readonly reloj: RelojPrevisibles,
    @Inject(CasosAgendaIa) private readonly agenda: Pick<CasosAgendaIa, 'franjas'>,
    @Optional() @Inject(Colas) private readonly colas?: Pick<Colas, 'registrar' | 'programar'> | null,
  ) {}

  onModuleInit(): void {
    if (!this.colas) return;
    this.colas.registrar(TRABAJO_LISTA_ESPERA, () => this.revisar());
    Promise.resolve(this.colas.programar('scheduled', TRABAJO_LISTA_ESPERA, CRON_LISTA_ESPERA)).catch(error =>
      this.log.warn(`No se pudo programar ${TRABAJO_LISTA_ESPERA}: ${(error as Error).message}`),
    );
  }

  private async cuentaActiva(): Promise<string | null> {
    const r = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en, id LIMIT 1`);
    return r.rows[0]?.id ?? null;
  }

  async ajustes(cuentaId: string): Promise<AjustesListaEspera> {
    const r = await this.db.query<{ activa: boolean; ia_avisa: boolean; vigencia_dias: number }>(`SELECT activa, ia_avisa, vigencia_dias FROM lista_espera_ajustes WHERE cuenta_id = $1`, [cuentaId]);
    const f = r.rows[0];
    return f ? { activa: f.activa, iaAvisa: f.ia_avisa, vigenciaDias: Number(f.vigencia_dias) } : { ...AJUSTES_LISTA_ESPERA_INICIALES };
  }

  //****  Agente (token de servicio)  ****//

  async anotar(cuerpo: unknown): Promise<RespuestaAnotarListaEspera> {
    const o = (cuerpo && typeof cuerpo === 'object' ? cuerpo : {}) as Partial<PeticionAnotarListaEspera>;
    const errores = [];
    if (typeof o.conversacionId !== 'string' || !/^[0-9]{1,20}$/.test(o.conversacionId)) errores.push({ campo: 'conversacionId', mensaje: 'El número de la conversación.' });
    const texto = (k: 'servicio' | 'profesional', max: number) => {
      const v = o[k];
      if (v === undefined || v === null || v === '') return null;
      if (typeof v !== 'string' || v.trim().length > max) errores.push({ campo: k, mensaje: `Hasta ${max} caracteres.` });
      return typeof v === 'string' ? v.trim() : null;
    };
    const servicio = texto('servicio', LIMITES_LISTA_ESPERA.servicio);
    const profesional = texto('profesional', LIMITES_LISTA_ESPERA.profesional);
    if (o.dia !== undefined && o.dia !== null && !(typeof o.dia === 'string' && ES_FECHA.test(o.dia))) errores.push({ campo: 'dia', mensaje: 'Usa AAAA-MM-DD.' });
    if (o.franja !== undefined && o.franja !== null && !(FRANJAS_LISTA_ESPERA as readonly unknown[]).includes(o.franja)) errores.push({ campo: 'franja', mensaje: 'manana, tarde o cualquiera.' });
    for (const k of ['leadId', 'clienteId'] as const) if (o[k] !== undefined && o[k] !== null && !(typeof o[k] === 'string' && ES_UUID.test(o[k]!))) errores.push({ campo: k, mensaje: 'Un identificador válido.' });
    if (errores.length) throw new ErrorValidacion('Revisa la anotación.', errores);
    const cuentaId = await this.cuentaActiva();
    if (!cuentaId) return { estado: 'apagada' };
    const ajustes = await this.ajustes(cuentaId);
    if (!ajustes.activa) return { estado: 'apagada' };
    const ahora = this.reloj();
    const vence = new Date(ahora.getTime() + ajustes.vigenciaDias * 86_400_000).toISOString();
    const r = await this.db.query(
      `INSERT INTO lista_espera (id, cuenta_id, chatwoot_conversacion_id, lead_id, cliente_id, servicio, profesional, fecha, franja, origen, vence_en, creado_en, actualizado_en)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'ia',$10,$11,$11) ON CONFLICT DO NOTHING`,
      [randomUUID(), cuentaId, o.conversacionId, o.leadId ?? null, o.clienteId ?? null, servicio, profesional, o.dia ?? null, o.franja ?? 'cualquiera', vence, ahora.toISOString()],
    );
    return { estado: (r.rowCount ?? 0) > 0 ? 'anotada' : 'ya_estaba' };
  }

  async estadoParaAgente(): Promise<{ activa: boolean }> {
    const cuentaId = await this.cuentaActiva();
    return { activa: cuentaId ? (await this.ajustes(cuentaId)).activa : false };
  }

  /** Las que la IA puede avisar (solo con «La IA avisa» encendido). */
  async porAvisar(): Promise<{ id: string; conversacionId: string; servicio: string | null; cupoInicio: string }[]> {
    const cuentaId = await this.cuentaActiva();
    if (!cuentaId) return [];
    const a = await this.ajustes(cuentaId);
    if (!a.activa || !a.iaAvisa) return [];
    const r = await this.db.query<{ id: string; chatwoot_conversacion_id: string; servicio: string | null; cupo_inicio: Date | string }>(
      `SELECT id, chatwoot_conversacion_id, servicio, cupo_inicio FROM lista_espera
        WHERE cuenta_id = $1 AND estado = 'cupo_liberado' AND aviso_ia_fallo IS NULL AND cupo_inicio IS NOT NULL ORDER BY cupo_marcado_en LIMIT 20`,
      [cuentaId],
    );
    return r.rows.map(f => ({ id: f.id, conversacionId: f.chatwoot_conversacion_id, servicio: f.servicio, cupoInicio: iso(f.cupo_inicio) }));
  }

  /** La IA dice cómo le fue: `enviada` la deja como avisada; `fallo` la deja para la asesora con el motivo. */
  async avisadaPorIa(cuerpo: unknown): Promise<{ ok: true }> {
    const o = (cuerpo && typeof cuerpo === 'object' ? cuerpo : {}) as { id?: unknown; resultado?: unknown; motivo?: unknown };
    if (typeof o.id !== 'string' || !ES_UUID.test(o.id) || (o.resultado !== 'enviada' && o.resultado !== 'fallo')) {
      throw new ErrorValidacion('Revisa el aviso.', [{ campo: 'id', mensaje: 'El id y el resultado (enviada o fallo).' }]);
    }
    const motivo = typeof o.motivo === 'string' ? o.motivo.replace(/[^a-z0-9_ ]/gi, '').slice(0, 30) || 'fallo' : 'fallo';
    if (o.resultado === 'enviada') {
      await this.db.query(`UPDATE lista_espera SET estado = 'avisada', avisada_en = $2, avisada_por_ia = true, actualizado_en = $2 WHERE id = $1 AND estado = 'cupo_liberado'`, [o.id, this.reloj().toISOString()]);
    } else {
      await this.db.query(`UPDATE lista_espera SET aviso_ia_fallo = $2, actualizado_en = $3 WHERE id = $1 AND estado = 'cupo_liberado'`, [o.id, motivo, this.reloj().toISOString()]);
    }
    return { ok: true };
  }

  //****  Marcar los cupos liberados  ****//

  /** Vence lo viejo y marca lo que ya tiene cupo. Devuelve cuántas se marcaron. Nunca dos a la vez y nunca lanza. */
  revisar(): Promise<number> {
    if (this.enCurso) return this.enCurso;
    this.enCurso = this.revisarUna()
      .catch(error => {
        this.log.warn(`La revisión de la lista de espera falló: ${(error as Error).message}`);
        return 0;
      })
      .finally(() => {
        this.enCurso = null;
        this.ultima = Date.now();
      });
    return this.enCurso;
  }

  private async revisarUna(): Promise<number> {
    const cuentaId = await this.cuentaActiva();
    if (!cuentaId) return 0;
    if (!(await this.ajustes(cuentaId)).activa) return 0;
    const ahora = this.reloj().toISOString();
    await this.db.query(`UPDATE lista_espera SET estado = 'vencida', cupo_inicio = NULL, actualizado_en = $2 WHERE cuenta_id = $1 AND estado IN ('esperando', 'cupo_liberado') AND vence_en < $2::timestamptz`, [cuentaId, ahora]);
    const vivas = await this.db.query<Fila>(
      `SELECT l.*, NULL::text AS avisada_por_nombre FROM lista_espera l WHERE l.cuenta_id = $1 AND l.estado IN ('esperando', 'cupo_liberado') ORDER BY l.creado_en, l.id LIMIT ${TOPE_REVISION}`,
      [cuentaId],
    );
    const consultas = new Map<string, { inicio: string; cupoLibre: number }[] | null>();
    const libres = async (e: Fila) => {
      const fecha = dia(e.fecha);
      const clave = `${fecha ?? ''}|${e.servicio ?? ''}`;
      if (!consultas.has(clave)) {
        try {
          const r = await this.agenda.franjas({ ...(fecha ? { desde: fecha, dias: 1 } : { dias: DIAS_SIN_FECHA }), ...(e.servicio ? { servicio: e.servicio } : {}) });
          consultas.set(clave, r.activa ? r.franjas.filter(f => !fecha || f.inicio.slice(0, 10) === fecha).map(f => ({ inicio: f.inicio, cupoLibre: f.cupoLibre })) : null);
        } catch {
          consultas.set(clave, null);
        }
      }
      return consultas.get(clave)!;
    };
    const usados = new Map<number, number>();
    const marca = (iniciot: string | Date) => new Date(iniciot).getTime();
    for (const e of vivas.rows) if (e.estado === 'cupo_liberado' && e.cupo_inicio) usados.set(marca(e.cupo_inicio), (usados.get(marca(e.cupo_inicio)) ?? 0) + 1);
    let marcadas = 0;
    for (const e of vivas.rows) {
      const lista = await libres(e);
      if (lista === null) continue; // no se pudo mirar: no se cambia nada
      const encajan = lista.filter(f => franjaEncajaListaEspera(e.franja, Number(f.inicio.slice(11, 13))));
      if (e.estado === 'cupo_liberado' && e.cupo_inicio) {
        if (encajan.some(f => marca(f.inicio) === marca(e.cupo_inicio!))) continue;
        // Ese cupo se ocupó: vuelve a esperar.
        usados.set(marca(e.cupo_inicio), Math.max(0, (usados.get(marca(e.cupo_inicio)) ?? 1) - 1));
        await this.db.query(`UPDATE lista_espera SET estado = 'esperando', cupo_inicio = NULL, cupo_marcado_en = NULL, aviso_ia_fallo = NULL, actualizado_en = $2 WHERE id = $1`, [e.id, ahora]);
      }
      const f = encajan.find(x => (usados.get(marca(x.inicio)) ?? 0) < x.cupoLibre);
      if (!f) continue;
      usados.set(marca(f.inicio), (usados.get(marca(f.inicio)) ?? 0) + 1);
      await this.db.query(`UPDATE lista_espera SET estado = 'cupo_liberado', cupo_inicio = $2, cupo_marcado_en = $3, actualizado_en = $3 WHERE id = $1`, [e.id, f.inicio, ahora]);
      marcadas += 1;
    }
    return marcadas;
  }

  //****  Panel («Agenda de la IA»)  ****//

  async vista(contexto: Contexto): Promise<VistaListaEspera> {
    const cuentaId = await this.exigirVer(contexto);
    if (Date.now() - this.ultima > ENFRIAMIENTO_MS) await this.revisar();
    const r = await this.db.query<Fila>(
      `SELECT l.*, u.nombre_completo AS avisada_por_nombre FROM lista_espera l LEFT JOIN usuarios u ON u.id = l.avisada_por
        WHERE l.cuenta_id = $1 AND (l.estado IN ('esperando', 'cupo_liberado') OR l.actualizado_en > $2::timestamptz - interval '14 days')
        ORDER BY (l.estado = 'cupo_liberado') DESC, (l.estado = 'esperando') DESC, l.creado_en DESC LIMIT 200`,
      [cuentaId, this.reloj().toISOString()],
    );
    return { ajustes: await this.ajustes(cuentaId), entradas: r.rows.map(f => this.vistaDe(f)) };
  }

  async cambiarAjustes(contexto: Contexto, cuerpo: unknown): Promise<VistaListaEspera> {
    const cuentaId = exigirCuenta(contexto);
    if (!(await puedeEfectivo(this.db, contexto, 'agenda-ia:administrar'))) throw new ErrorProhibido();
    const errores = erroresCambioAjustesListaEspera(cuerpo);
    if (errores.length) throw new ErrorValidacion('Revisa los ajustes.', errores);
    const antes = await this.ajustes(cuentaId);
    const nuevo = { ...antes, ...(cuerpo as Partial<AjustesListaEspera>) };
    await this.db.query(
      `INSERT INTO lista_espera_ajustes (cuenta_id, activa, ia_avisa, vigencia_dias, actualizado_por, actualizado_en) VALUES ($1,$2,$3,$4,$5, now())
       ON CONFLICT (cuenta_id) DO UPDATE SET activa = EXCLUDED.activa, ia_avisa = EXCLUDED.ia_avisa, vigencia_dias = EXCLUDED.vigencia_dias, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`,
      [cuentaId, nuevo.activa, nuevo.iaAvisa, nuevo.vigenciaDias, contexto.actor.id],
    );
    await this.auditor.registrar({ cuentaId, actorId: contexto.actor.id, accion: 'lista_espera_ajustes_cambiados', recurso: 'lista_espera', recursoId: null, solicitudId: contexto.solicitudId, antes: { ...antes }, despues: { ...nuevo } });
    return this.vista(contexto);
  }

  /** Una persona resuelve una anotación: ya le avisó, quedó agendada, la descarta o la devuelve a la espera. */
  async accion(contexto: Contexto, id: string, cuerpo: unknown): Promise<VistaListaEspera> {
    const cuentaId = await this.exigirVer(contexto);
    if (!ES_UUID.test(id)) throw new ErrorNoEncontrado('No encontramos esa anotación.');
    const a = (cuerpo && typeof cuerpo === 'object' ? (cuerpo as { accion?: unknown }).accion : undefined) as AccionListaEspera;
    if (!(ACCIONES_LISTA_ESPERA as readonly unknown[]).includes(a)) throw new ErrorValidacion('Revisa la acción.', [{ campo: 'accion', mensaje: ACCIONES_LISTA_ESPERA.join(', ') + '.' }]);
    const ahora = this.reloj().toISOString();
    const r =
      a === 'avisada'
        ? await this.db.query(`UPDATE lista_espera SET estado = 'avisada', avisada_en = $3, avisada_por = $4, avisada_por_ia = false, actualizado_en = $3 WHERE id = $1 AND cuenta_id = $2 AND estado IN ('esperando', 'cupo_liberado')`, [id, cuentaId, ahora, contexto.actor.id])
        : a === 'esperando'
          ? await this.db.query(`UPDATE lista_espera SET estado = 'esperando', cupo_inicio = NULL, cupo_marcado_en = NULL, aviso_ia_fallo = NULL, actualizado_en = $3 WHERE id = $1 AND cuenta_id = $2 AND estado IN ('cupo_liberado', 'avisada')`, [id, cuentaId, ahora])
          : await this.db.query(`UPDATE lista_espera SET estado = $4, actualizado_en = $3 WHERE id = $1 AND cuenta_id = $2 AND estado IN ('esperando', 'cupo_liberado', 'avisada')`, [id, cuentaId, ahora, a]);
    if ((r.rowCount ?? 0) === 0) throw new ErrorNoEncontrado('No encontramos esa anotación o ya no admite ese cambio.');
    await this.auditor.registrar({ cuentaId, actorId: contexto.actor.id, accion: 'lista_espera_resuelta', recurso: 'lista_espera', recursoId: id, solicitudId: contexto.solicitudId, despues: { accion: a } });
    return this.vista(contexto);
  }

  private async exigirVer(contexto: Contexto): Promise<string> {
    const cuentaId = exigirCuenta(contexto);
    if (!(await puedeEfectivo(this.db, contexto, 'agenda-ia:ver'))) throw new ErrorProhibido();
    return cuentaId;
  }

  private vistaDe(f: Fila): EntradaListaEspera {
    return {
      id: f.id,
      conversacionId: f.chatwoot_conversacion_id,
      servicio: f.servicio,
      profesional: f.profesional,
      fecha: dia(f.fecha),
      franja: f.franja,
      estado: f.estado,
      origen: f.origen,
      nota: f.nota,
      cupoInicio: f.cupo_inicio ? iso(f.cupo_inicio) : null,
      cupoMarcadoEn: f.cupo_marcado_en ? iso(f.cupo_marcado_en) : null,
      avisadaEn: f.avisada_en ? iso(f.avisada_en) : null,
      avisadaPor: f.avisada_por_nombre,
      avisadaPorIa: f.avisada_por_ia,
      avisoIaFallo: f.aviso_ia_fallo,
      venceEn: iso(f.vence_en),
      creadoEn: iso(f.creado_en),
    };
  }
}

type Peticion = { contexto: Contexto };

/** `/api/agenda-ia/lista-espera`: ver y resolver con `agenda-ia:ver`; las reglas, con `agenda-ia:administrar`. */
@Controller('agenda-ia/lista-espera')
export class ControladorListaEsperaPanel {
  constructor(@Inject(CasosListaEspera) private readonly casos: CasosListaEspera) {}

  @Get()
  @Permiso('agenda-ia:ver')
  vista(@Req() p: Peticion) {
    return this.casos.vista(p.contexto);
  }

  @Patch('ajustes')
  @Permiso('agenda-ia:administrar')
  ajustes(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.cambiarAjustes(p.contexto, cuerpo);
  }

  @Post(':id/accion')
  @HttpCode(200)
  @Permiso('agenda-ia:ver')
  accion(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.accion(p.contexto, id, cuerpo);
  }
}

/** `/api/interno/agente/lista-espera/*`: el agente (token de servicio). */
@Controller('interno/agente/lista-espera')
@Publico()
@UseGuards(GuardiaServicio)
export class ControladorListaEsperaAgente {
  constructor(@Inject(CasosListaEspera) private readonly casos: CasosListaEspera) {}

  /** ¿Está encendida? El agente solo la ofrece si sí. */
  @Get('estado')
  estado() {
    return this.casos.estadoParaAgente();
  }

  @Post('anotar')
  @HttpCode(200)
  anotar(@Body() cuerpo: unknown) {
    return this.casos.anotar(cuerpo);
  }

  @Get('por-avisar')
  porAvisar() {
    return this.casos.porAvisar();
  }

  @Post('avisada')
  @HttpCode(200)
  avisada(@Body() cuerpo: unknown) {
    return this.casos.avisadaPorIa(cuerpo);
  }
}
