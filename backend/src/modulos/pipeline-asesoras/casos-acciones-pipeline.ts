import { randomUUID } from 'crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  ACCIONES_POR_ETAPA_MAX,
  ESTADOS_ACCION_PENDIENTE,
  INTERRUPTOR_ACCIONES_PIPELINE,
  PERMISO_PIPELINE,
  type AccionEtapaVista,
  type AccionPendienteVista,
  type CodigoPermiso,
  type EstadoAccionPendiente,
  type EstadoAccionesPipelineVista,
  type TipoAccionEtapa,
  type TipoPersonaPipeline,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { puedeEfectivo } from '../../nucleo/guardia';
import { exigirCuenta } from '../exigir';
import { MAX_INTENTOS, accionesEncendidas, validarCrearAccion, validarEditarAccion } from './acciones-etapa';
import { idValido } from './validar-pipeline';

const REGISTRO_POR_DEFECTO = 50;
const REGISTRO_MAXIMO = 200;

interface FilaAccion {
  id: string;
  pipeline_id: string;
  etapa_id: string;
  tipo: TipoAccionEtapa;
  nombre: string;
  etiqueta: string | null;
  url: string | null;
  activa: boolean;
}

interface FilaPendiente {
  id: string;
  pipeline_id: string;
  pipeline_nombre: string;
  etapa_id: string;
  etapa_nombre: string;
  tipo: TipoAccionEtapa;
  nombre: string;
  etiqueta: string | null;
  url: string | null;
  tipo_persona: TipoPersonaPipeline;
  lead_id: string | null;
  cliente_id: string | null;
  origen: 'panel' | 'chatwoot' | 'automatico';
  estado: EstadoAccionPendiente;
  intentos: number;
  max_intentos: number;
  ultimo_error: string | null;
  creado_en: Date | string;
  proximo_intento_en: Date | string;
  terminado_en: Date | string | null;
}

/**
 * Configurar las acciones de cada etapa y ver qué pasó con las encoladas
 * (opción 5; CIERRE, migración 032).
 *
 * Con el interruptor `CRM_PIPELINE_ACCIONES` apagado (por defecto, hasta
 * ) se pueden configurar, pero mover no encola nada; `estado` lo dice
 * para que la pantalla lo enseñe. Todo exige `pipeline:administrar`.
 */
@Injectable()
export class CasosAccionesPipeline {
  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Auditor) private readonly auditor: Auditor,
  ) {}

  async estado(contexto: Contexto): Promise<EstadoAccionesPipelineVista> {
    await this.exigir(contexto);
    return { encendidas: accionesEncendidas(), interruptor: INTERRUPTOR_ACCIONES_PIPELINE, maxIntentos: MAX_INTENTOS };
  }

  /** Las acciones de las etapas de un pipeline, por etapa y en el orden en que se crearon. */
  async listar(contexto: Contexto, pipelineIdCrudo: unknown): Promise<AccionEtapaVista[]> {
    const cuentaId = await this.exigir(contexto);
    const pipelineId = idValido(pipelineIdCrudo);
    const existe = await this.db.query(`SELECT 1 FROM pipelines WHERE id = $1 AND cuenta_id = $2`, [pipelineId, cuentaId]);
    if (existe.rows.length === 0) throw new ErrorNoEncontrado('No encontramos ese pipeline.');
    const filas = await this.db.query<FilaAccion>(
      `SELECT a.id, a.pipeline_id, a.etapa_id, a.tipo, a.nombre, a.etiqueta, a.url, a.activa
       FROM pipeline_etapa_acciones a JOIN pipeline_etapas e ON e.id = a.etapa_id
       WHERE a.cuenta_id = $1 AND a.pipeline_id = $2
       ORDER BY e.orden, a.creado_en, a.id`,
      [cuentaId, pipelineId],
    );
    return filas.rows.map(vistaAccion);
  }

  /** Una acción nueva en una etapa. Un webhook solo a https público (`validarUrlWebhook`). */
  async crear(contexto: Contexto, etapaIdCrudo: string, cuerpo: unknown): Promise<AccionEtapaVista> {
    const cuentaId = await this.exigir(contexto);
    const etapaId = idValido(etapaIdCrudo);
    const datos = validarCrearAccion(cuerpo);
    const etapa = await this.db.query<{ pipeline_id: string }>(
      `SELECT e.pipeline_id FROM pipeline_etapas e JOIN pipelines p ON p.id = e.pipeline_id WHERE e.id = $1 AND p.cuenta_id = $2`,
      [etapaId, cuentaId],
    );
    const pipelineId = etapa.rows[0]?.pipeline_id;
    if (!pipelineId) throw new ErrorNoEncontrado('No encontramos esa etapa.');
    const id = randomUUID();
    await this.db.transaccion(async cliente => {
      // Bloquea la etapa: dos altas a la vez no se saltan el máximo.
      await cliente.query(`SELECT id FROM pipeline_etapas WHERE id = $1 FOR UPDATE`, [etapaId]);
      const conteo = await cliente.query<{ n: number }>(`SELECT count(*)::int AS n FROM pipeline_etapa_acciones WHERE etapa_id = $1`, [etapaId]);
      if ((conteo.rows[0]?.n ?? 0) >= ACCIONES_POR_ETAPA_MAX) {
        throw new ErrorValidacion(`Una etapa tiene como máximo ${ACCIONES_POR_ETAPA_MAX} acciones.`, [{ campo: 'tipo', mensaje: 'Demasiadas acciones.' }]);
      }
      await cliente.query(
        `INSERT INTO pipeline_etapa_acciones (id, cuenta_id, pipeline_id, etapa_id, tipo, nombre, etiqueta, url, creado_por)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [id, cuentaId, pipelineId, etapaId, datos.tipo, datos.nombre, datos.etiqueta, datos.url, contexto.actor.id],
      );
    });
    await this.registrar(contexto, cuentaId, 'pipeline_accion_creada', 'pipeline_accion', id, null, {
      pipelineId,
      etapaId,
      tipo: datos.tipo,
      etiqueta: datos.etiqueta,
      // Solo el dominio: la ruta de un webhook puede llevar un secreto.
      dominio: datos.url ? new URL(datos.url).hostname : null,
    });
    return this.una(cuentaId, id);
  }

  async editar(contexto: Contexto, accionIdCrudo: string, cuerpo: unknown): Promise<AccionEtapaVista> {
    const cuentaId = await this.exigir(contexto);
    const accionId = idValido(accionIdCrudo);
    const cambios = validarEditarAccion(cuerpo);
    const antes = await this.una(cuentaId, accionId);
    const asignar = Object.entries(cambios).filter(([, valor]) => valor !== undefined);
    await this.db.query(
      `UPDATE pipeline_etapa_acciones SET ${asignar.map(([columna], i) => `${columna} = $${i + 3}`).join(', ')}, actualizado_en = now()
       WHERE id = $1 AND cuenta_id = $2`,
      [accionId, cuentaId, ...asignar.map(([, valor]) => valor)],
    );
    await this.registrar(contexto, cuentaId, 'pipeline_accion_editada', 'pipeline_accion', accionId,
      { accionNombre: antes.nombre, activa: antes.activa },
      { accionNombre: cambios.nombre, activa: cambios.activa },
    );
    return this.una(cuentaId, accionId);
  }

  /** Borra la acción. Lo que ya estaba encolado de ella queda «omitida» al ejecutarse (`accion_id` a NULL). */
  async borrar(contexto: Contexto, accionIdCrudo: string): Promise<{ borrada: true }> {
    const cuentaId = await this.exigir(contexto);
    const accionId = idValido(accionIdCrudo);
    const antes = await this.una(cuentaId, accionId);
    await this.db.query(`DELETE FROM pipeline_etapa_acciones WHERE id = $1 AND cuenta_id = $2`, [accionId, cuentaId]);
    await this.registrar(contexto, cuentaId, 'pipeline_accion_borrada', 'pipeline_accion', accionId,
      { pipelineId: antes.pipelineId, etapaId: antes.etapaId, tipo: antes.tipo },
      null,
    );
    return { borrada: true };
  }

  /** Las acciones encoladas, de la más reciente a la más antigua, con su estado. */
  async registro(contexto: Contexto, estadoCrudo: unknown, limiteCrudo: unknown): Promise<AccionPendienteVista[]> {
    const cuentaId = await this.exigir(contexto);
    const estado = estadoCrudo === undefined || estadoCrudo === '' ? null : estadoCrudo;
    if (estado !== null && (typeof estado !== 'string' || !(ESTADOS_ACCION_PENDIENTE as readonly string[]).includes(estado))) {
      throw new ErrorValidacion('Estado inválido.', [{ campo: 'estado', mensaje: `Uno de: ${ESTADOS_ACCION_PENDIENTE.join(', ')}.` }]);
    }
    const limite = limiteCrudo === undefined || limiteCrudo === '' ? REGISTRO_POR_DEFECTO : Number(limiteCrudo);
    if (!Number.isInteger(limite) || limite < 1 || limite > REGISTRO_MAXIMO) {
      throw new ErrorValidacion('Límite inválido.', [{ campo: 'limite', mensaje: `Entre 1 y ${REGISTRO_MAXIMO}.` }]);
    }
    const filas = await this.db.query<FilaPendiente>(
      `SELECT id, pipeline_id, pipeline_nombre, etapa_id, etapa_nombre, tipo, nombre, etiqueta, url, tipo_persona, lead_id, cliente_id,
              origen, estado, intentos, max_intentos, ultimo_error, creado_en, proximo_intento_en, terminado_en
       FROM pipeline_acciones_pendientes
       WHERE cuenta_id = $1 ${estado ? 'AND estado = $3' : ''}
       ORDER BY creado_en DESC, id
       LIMIT $2`,
      estado ? [cuentaId, limite, estado] : [cuentaId, limite],
    );
    return filas.rows.map(vistaPendiente);
  }

  //****  Apoyo  ****//

  private async una(cuentaId: string, accionId: string): Promise<AccionEtapaVista> {
    const fila = await this.db.query<FilaAccion>(
      `SELECT id, pipeline_id, etapa_id, tipo, nombre, etiqueta, url, activa FROM pipeline_etapa_acciones WHERE id = $1 AND cuenta_id = $2`,
      [accionId, cuentaId],
    );
    const accion = fila.rows[0];
    if (!accion) throw new ErrorNoEncontrado('No encontramos esa acción.');
    return vistaAccion(accion);
  }

  private async exigir(contexto: Contexto): Promise<string> {
    const cuentaId = exigirCuenta(contexto);
    const permiso: CodigoPermiso = PERMISO_PIPELINE.administrar;
    if (!(await puedeEfectivo(this.db, contexto, permiso))) throw new ErrorProhibido();
    return cuentaId;
  }

  private registrar(
    contexto: Contexto,
    cuentaId: string,
    accion: string,
    recurso: string,
    recursoId: string | null,
    antes: Record<string, unknown> | null,
    despues: Record<string, unknown> | null,
  ): Promise<void> {
    return this.auditor.registrar({ cuentaId, actorId: contexto.actor.id, accion, recurso, recursoId, solicitudId: contexto.solicitudId, antes, despues });
  }
}

function vistaAccion(fila: FilaAccion): AccionEtapaVista {
  return {
    id: fila.id,
    pipelineId: fila.pipeline_id,
    etapaId: fila.etapa_id,
    tipo: fila.tipo,
    nombre: fila.nombre,
    etiqueta: fila.etiqueta,
    url: fila.url,
    activa: fila.activa,
  };
}

function iso(valor: Date | string | null): string | null {
  return valor === null ? null : new Date(valor).toISOString();
}

function vistaPendiente(fila: FilaPendiente): AccionPendienteVista {
  let destino = fila.etiqueta ?? '';
  if (fila.url) {
    try {
      destino = new URL(fila.url).hostname;
    } catch {
      destino = '(URL inválida)';
    }
  }
  return {
    id: fila.id,
    pipelineId: fila.pipeline_id,
    pipelineNombre: fila.pipeline_nombre,
    etapaId: fila.etapa_id,
    etapaNombre: fila.etapa_nombre,
    tipo: fila.tipo,
    nombre: fila.nombre,
    destino,
    persona: { tipo: fila.tipo_persona, id: (fila.lead_id ?? fila.cliente_id)! },
    origen: fila.origen,
    estado: fila.estado,
    intentos: Number(fila.intentos),
    maxIntentos: Number(fila.max_intentos),
    ultimoError: fila.ultimo_error,
    creadoEn: new Date(fila.creado_en).toISOString(),
    proximoIntentoEn: fila.estado === 'pendiente' ? iso(fila.proximo_intento_en) : null,
    terminadoEn: iso(fila.terminado_en),
  };
}
