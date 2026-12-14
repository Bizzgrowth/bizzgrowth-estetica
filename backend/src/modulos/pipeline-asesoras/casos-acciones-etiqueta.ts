import { randomUUID } from 'crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  ESTADOS_ACCION_PENDIENTE,
  INTERRUPTOR_ACCIONES_ETIQUETA,
  INTERRUPTOR_ACCIONES_PIPELINE,
  PERMISO_PIPELINE,
  PROFUNDIDAD_CADENA_MAX,
  REGLAS_POR_ETIQUETA_MAX,
  RUTA_RECEPTOR_CHATWOOT,
  type AccionEtiquetaPendienteVista,
  type EstadoAccionPendiente,
  type EstadoAccionesEtiquetaVista,
  type ReglaEtiquetaVista,
  type TipoAccionEtiqueta,
  type TipoPersonaPipeline,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { puedeEfectivo } from '../../nucleo/guardia';
import { exigirCuenta } from '../exigir';
import { MAX_INTENTOS, accionesEncendidas } from './acciones-etapa';
import {
  RegistroReceptorEtiquetas,
  accionesEtiquetaEncendidas,
  configuracionReceptor,
  validarCrearRegla,
  validarEditarRegla,
} from './acciones-etiqueta';
import { idValido } from './validar-pipeline';

const REGISTRO_POR_DEFECTO = 50;
const REGISTRO_MAXIMO = 200;

interface FilaRegla {
  id: string;
  etiqueta: string;
  tipo: TipoAccionEtiqueta;
  nombre: string;
  pipeline_id: string | null;
  pipeline_nombre: string | null;
  etapa_id: string | null;
  etapa_nombre: string | null;
  url: string | null;
  activa: boolean;
}

interface FilaPendienteEtiqueta {
  id: string;
  regla_id: string | null;
  tipo: TipoAccionEtiqueta;
  nombre: string;
  etiqueta: string;
  pipeline_nombre: string | null;
  etapa_nombre: string | null;
  url: string | null;
  chatwoot_conversacion_id: number;
  profundidad: number;
  tipo_persona: TipoPersonaPipeline | null;
  lead_id: string | null;
  cliente_id: string | null;
  estado: EstadoAccionPendiente;
  intentos: number;
  max_intentos: number;
  ultimo_error: string | null;
  creado_en: Date | string;
  proximo_intento_en: Date | string;
  terminado_en: Date | string | null;
}

const SELECT_REGLA = `SELECT r.id, r.etiqueta, r.tipo, r.nombre, r.pipeline_id, p.nombre AS pipeline_nombre, r.etapa_id, e.nombre AS etapa_nombre, r.url, r.activa
  FROM etiqueta_reglas r
  LEFT JOIN pipelines p ON p.id = r.pipeline_id
  LEFT JOIN pipeline_etapas e ON e.id = r.etapa_id`;

/**
 * Configurar las reglas «al añadirse la etiqueta X…» y ver qué pasó con lo
 * encolado (migración 035). Se gestionan en el Pipeline («Automatizaciones»),
 * cuyos disparadores de etapa se configuran en el tablero. Todo exige `pipeline:administrar`.
 *
 * Con `CRM_ACCIONES_ETIQUETA` apagado (por defecto) se pueden configurar,
 * pero el receptor no encola nada; `estado` lo dice para que la pantalla lo
 * enseñe, junto con lo que le falta al receptor (secreto, bandejas).
 */
@Injectable()
export class CasosAccionesEtiqueta {
  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Auditor) private readonly auditor: Auditor,
    @Inject(RegistroReceptorEtiquetas) private readonly receptor: RegistroReceptorEtiquetas,
  ) {}

  async estado(contexto: Contexto, entorno: NodeJS.ProcessEnv = process.env): Promise<EstadoAccionesEtiquetaVista> {
    await this.exigir(contexto);
    const config = configuracionReceptor(entorno);
    return {
      encendidas: accionesEtiquetaEncendidas(entorno),
      interruptor: INTERRUPTOR_ACCIONES_ETIQUETA,
      ejecutorEncendido: accionesEncendidas(entorno),
      interruptorEjecutor: INTERRUPTOR_ACCIONES_PIPELINE,
      secretoConfigurado: config.secreto !== null,
      cuentaChatwoot: config.cuentaChatwoot,
      bandejas: config.bandejas,
      profundidadMax: PROFUNDIDAD_CADENA_MAX,
      maxIntentos: MAX_INTENTOS,
      ruta: RUTA_RECEPTOR_CHATWOOT,
      ultimoEvento: this.receptor.ultimoEvento(),
    };
  }

  /** Las reglas de la cuenta, por etiqueta y en el orden en que se crearon. */
  async listar(contexto: Contexto): Promise<ReglaEtiquetaVista[]> {
    const cuentaId = await this.exigir(contexto);
    const filas = await this.db.query<FilaRegla>(`${SELECT_REGLA} WHERE r.cuenta_id = $1 ORDER BY r.etiqueta, r.creado_en, r.id`, [cuentaId]);
    return filas.rows.map(vistaRegla);
  }

  /**
   * Una regla nueva. Mover: a una etapa de un pipeline ACTIVO de la cuenta.
   * Webhook: solo https público (`validarUrlWebhook`, la regla de las acciones
   * de etapa). Como máximo {@link REGLAS_POR_ETIQUETA_MAX} por etiqueta.
   */
  async crear(contexto: Contexto, cuerpo: unknown): Promise<ReglaEtiquetaVista> {
    const cuentaId = await this.exigir(contexto);
    const datos = validarCrearRegla(cuerpo);
    let pipelineId: string | null = null;
    if (datos.tipo === 'mover_etapa') {
      const etapa = await this.db.query<{ pipeline_id: string; activo: boolean }>(
        `SELECT e.pipeline_id, p.activo FROM pipeline_etapas e JOIN pipelines p ON p.id = e.pipeline_id WHERE e.id = $1 AND p.cuenta_id = $2`,
        [datos.etapaId, cuentaId],
      );
      const fila = etapa.rows[0];
      if (!fila) throw new ErrorNoEncontrado('No encontramos esa etapa.');
      if (!fila.activo) throw new ErrorValidacion('Ese pipeline está desactivado.', [{ campo: 'etapaId', mensaje: 'Elige una etapa de un pipeline activo.' }]);
      pipelineId = fila.pipeline_id;
    }
    const id = randomUUID();
    await this.db.transaccion(async cliente => {
      // Bloquea la cuenta: dos altas a la vez no se saltan el máximo por etiqueta.
      await cliente.query(`SELECT id FROM cuentas WHERE id = $1 FOR UPDATE`, [cuentaId]);
      const conteo = await cliente.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM etiqueta_reglas WHERE cuenta_id = $1 AND etiqueta = $2`,
        [cuentaId, datos.etiqueta],
      );
      if ((conteo.rows[0]?.n ?? 0) >= REGLAS_POR_ETIQUETA_MAX) {
        throw new ErrorValidacion(`Una etiqueta tiene como máximo ${REGLAS_POR_ETIQUETA_MAX} reglas.`, [{ campo: 'etiqueta', mensaje: 'Demasiadas reglas.' }]);
      }
      await cliente.query(
        `INSERT INTO etiqueta_reglas (id, cuenta_id, etiqueta, tipo, nombre, pipeline_id, etapa_id, url, creado_por)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [id, cuentaId, datos.etiqueta, datos.tipo, datos.nombre, pipelineId, datos.etapaId, datos.url, contexto.actor.id],
      );
    });
    await this.registrar(contexto, cuentaId, 'etiqueta_regla_creada', id, null, {
      etiqueta: datos.etiqueta,
      tipo: datos.tipo,
      pipelineId,
      etapaId: datos.etapaId,
      // Solo el dominio: la ruta de un webhook puede llevar un secreto.
      dominio: datos.url ? new URL(datos.url).hostname : null,
    });
    return this.una(cuentaId, id);
  }

  async editar(contexto: Contexto, reglaIdCrudo: string, cuerpo: unknown): Promise<ReglaEtiquetaVista> {
    const cuentaId = await this.exigir(contexto);
    const reglaId = idValido(reglaIdCrudo);
    const cambios = validarEditarRegla(cuerpo);
    const antes = await this.una(cuentaId, reglaId);
    const asignar = Object.entries(cambios).filter(([, valor]) => valor !== undefined);
    await this.db.query(
      `UPDATE etiqueta_reglas SET ${asignar.map(([columna], i) => `${columna} = $${i + 3}`).join(', ')}, actualizado_en = now()
       WHERE id = $1 AND cuenta_id = $2`,
      [reglaId, cuentaId, ...asignar.map(([, valor]) => valor)],
    );
    await this.registrar(contexto, cuentaId, 'etiqueta_regla_editada', reglaId,
      { reglaNombre: antes.nombre, activa: antes.activa },
      { reglaNombre: cambios.nombre, activa: cambios.activa },
    );
    return this.una(cuentaId, reglaId);
  }

  /** Borra la regla. Lo que ya estaba encolado de ella queda «omitida» al ejecutarse (`regla_id` a NULL). */
  async borrar(contexto: Contexto, reglaIdCrudo: string): Promise<{ borrada: true }> {
    const cuentaId = await this.exigir(contexto);
    const reglaId = idValido(reglaIdCrudo);
    const antes = await this.una(cuentaId, reglaId);
    await this.db.query(`DELETE FROM etiqueta_reglas WHERE id = $1 AND cuenta_id = $2`, [reglaId, cuentaId]);
    await this.registrar(contexto, cuentaId, 'etiqueta_regla_borrada', reglaId, { etiqueta: antes.etiqueta, tipo: antes.tipo }, null);
    return { borrada: true };
  }

  /** Lo encolado por etiquetas, de lo más reciente a lo más antiguo, con su estado. */
  async registro(contexto: Contexto, estadoCrudo: unknown, limiteCrudo: unknown): Promise<AccionEtiquetaPendienteVista[]> {
    const cuentaId = await this.exigir(contexto);
    const estado = estadoCrudo === undefined || estadoCrudo === '' ? null : estadoCrudo;
    if (estado !== null && (typeof estado !== 'string' || !(ESTADOS_ACCION_PENDIENTE as readonly string[]).includes(estado))) {
      throw new ErrorValidacion('Estado inválido.', [{ campo: 'estado', mensaje: `Uno de: ${ESTADOS_ACCION_PENDIENTE.join(', ')}.` }]);
    }
    const limite = limiteCrudo === undefined || limiteCrudo === '' ? REGISTRO_POR_DEFECTO : Number(limiteCrudo);
    if (!Number.isInteger(limite) || limite < 1 || limite > REGISTRO_MAXIMO) {
      throw new ErrorValidacion('Límite inválido.', [{ campo: 'limite', mensaje: `Entre 1 y ${REGISTRO_MAXIMO}.` }]);
    }
    const filas = await this.db.query<FilaPendienteEtiqueta>(
      `SELECT id, regla_id, tipo, nombre, etiqueta, pipeline_nombre, etapa_nombre, url, chatwoot_conversacion_id, profundidad,
              tipo_persona, lead_id, cliente_id, estado, intentos, max_intentos, ultimo_error, creado_en, proximo_intento_en, terminado_en
       FROM etiqueta_acciones_pendientes
       WHERE cuenta_id = $1 ${estado ? 'AND estado = $3' : ''}
       ORDER BY creado_en DESC, id
       LIMIT $2`,
      estado ? [cuentaId, limite, estado] : [cuentaId, limite],
    );
    return filas.rows.map(vistaPendiente);
  }

  //****  Apoyo  ****//

  private async una(cuentaId: string, reglaId: string): Promise<ReglaEtiquetaVista> {
    const fila = await this.db.query<FilaRegla>(`${SELECT_REGLA} WHERE r.id = $1 AND r.cuenta_id = $2`, [reglaId, cuentaId]);
    const regla = fila.rows[0];
    if (!regla) throw new ErrorNoEncontrado('No encontramos esa regla.');
    return vistaRegla(regla);
  }

  private async exigir(contexto: Contexto): Promise<string> {
    const cuentaId = exigirCuenta(contexto);
    if (!(await puedeEfectivo(this.db, contexto, PERMISO_PIPELINE.administrar))) throw new ErrorProhibido();
    return cuentaId;
  }

  private registrar(
    contexto: Contexto,
    cuentaId: string,
    accion: string,
    recursoId: string,
    antes: Record<string, unknown> | null,
    despues: Record<string, unknown> | null,
  ): Promise<void> {
    return this.auditor.registrar({ cuentaId, actorId: contexto.actor.id, accion, recurso: 'etiqueta_regla', recursoId, solicitudId: contexto.solicitudId, antes, despues });
  }
}

function vistaRegla(fila: FilaRegla): ReglaEtiquetaVista {
  return {
    id: fila.id,
    etiqueta: fila.etiqueta,
    tipo: fila.tipo,
    nombre: fila.nombre,
    pipelineId: fila.pipeline_id,
    pipelineNombre: fila.pipeline_nombre,
    etapaId: fila.etapa_id,
    etapaNombre: fila.etapa_nombre,
    url: fila.url,
    activa: fila.activa,
  };
}

function iso(valor: Date | string | null): string | null {
  return valor === null ? null : new Date(valor).toISOString();
}

function vistaPendiente(fila: FilaPendienteEtiqueta): AccionEtiquetaPendienteVista {
  let destino = `${fila.pipeline_nombre ?? '—'} · ${fila.etapa_nombre ?? '—'}`;
  if (fila.url) {
    try {
      destino = new URL(fila.url).hostname;
    } catch {
      destino = '(URL inválida)';
    }
  }
  const personaId = fila.lead_id ?? fila.cliente_id;
  return {
    id: fila.id,
    reglaId: fila.regla_id,
    tipo: fila.tipo,
    nombre: fila.nombre,
    etiqueta: fila.etiqueta,
    destino,
    conversacionId: Number(fila.chatwoot_conversacion_id),
    profundidad: Number(fila.profundidad),
    persona: fila.tipo_persona && personaId ? { tipo: fila.tipo_persona, id: personaId } : null,
    estado: fila.estado,
    intentos: Number(fila.intentos),
    maxIntentos: Number(fila.max_intentos),
    ultimoError: fila.ultimo_error,
    creadoEn: new Date(fila.creado_en).toISOString(),
    proximoIntentoEn: fila.estado === 'pendiente' ? iso(fila.proximo_intento_en) : null,
    terminadoEn: iso(fila.terminado_en),
  };
}
