import { randomUUID } from 'crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  NOMBRE_EQUIPO_PIPELINE,
  PERMISO_PIPELINE,
  areaAdmiteTipo,
  type AccesoPipelineVista,
  type CandidatoEquipoVista,
  type CodigoPermiso,
  type EquipoPipeline,
  type EquipoVista,
  type TipoPersonaPipeline,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { puedeEfectivo } from '../../nucleo/guardia';
import { exigirCuenta } from '../exigir';
import { booleano, cuerpoObjeto, equipo, idDeCampo, idValido, texto } from './validar-pipeline';

const NOMBRE_EQUIPO_MAX = 80;
/** Personas por equipo y equipos por pipeline, como máximo (el negocio tiene decenas de personas). */
const MIEMBROS_MAX = 200;
const EQUIPOS_POR_PIPELINE_MAX = 20;

const ES_VIOLACION_UNICA = (error: unknown) => (error as { code?: string } | null)?.code === '23505';

interface FilaEquipo {
  id: string;
  nombre: string;
  area: EquipoPipeline;
  activo: boolean;
}

/**
 * Equipos del CRM y qué equipos ven cada pipeline (
 * CIERRE, migración 032).
 *
 * Equipos de la cuenta, cada uno de un área de (contact center,
 *   recepción, aplicaciones, marketing), con personas usuarias del CRM en uno
 *   o varios. No se borran: se desactivan (si se borrara el único equipo de
 *   un pipeline, ese pipeline pasaría a verlo todo el mundo).
 * - El acceso de cada pipeline: la lista de equipos que lo ven. Vacía, lo ve
 * todo el que tiene `pipeline:leer`.: un equipo de contact center no
 *   entra en un pipeline de clientes, ni recepción o aplicaciones en uno de
 *   leads (también lo impide la base).
 *
 * Todo exige `pipeline:administrar`: es la misma persona que crea y edita los
 * pipelines. Lo aplica `visibilidad-equipos.ts` en el servidor.
 */
@Injectable()
export class CasosEquiposPipeline {
  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Auditor) private readonly auditor: Auditor,
  ) {}

  async listarEquipos(contexto: Contexto): Promise<EquipoVista[]> {
    const cuentaId = await this.exigir(contexto);
    const equipos = await this.db.query<FilaEquipo>(
      `SELECT id, nombre, area, activo FROM equipos WHERE cuenta_id = $1 ORDER BY lower(nombre)`,
      [cuentaId],
    );
    return this.conMiembros(cuentaId, equipos.rows);
  }

  /** Personas usuarias activas de la cuenta que se pueden poner en un equipo. */
  async candidatos(contexto: Contexto): Promise<CandidatoEquipoVista[]> {
    const cuentaId = await this.exigir(contexto);
    const filas = await this.db.query<{ id: string; nombre_completo: string }>(
      `SELECT id, nombre_completo FROM usuarios
       WHERE cuenta_id = $1 AND rol = 'user' AND tipo = 'humano' AND estado = 'activo' AND NOT es_demo
       ORDER BY lower(nombre_completo)`,
      [cuentaId],
    );
    return filas.rows.map(f => ({ usuarioId: f.id, nombre: f.nombre_completo }));
  }

  async crearEquipo(contexto: Contexto, cuerpo: unknown): Promise<EquipoVista> {
    const cuentaId = await this.exigir(contexto);
    const c = cuerpoObjeto(cuerpo);
    const nombre = texto(c['nombre'], 'nombre', NOMBRE_EQUIPO_MAX, 'el nombre del equipo');
    const area = equipo(c['area'], 'area');
    const id = randomUUID();
    try {
      await this.db.query(`INSERT INTO equipos (id, cuenta_id, nombre, area) VALUES ($1, $2, $3, $4)`, [id, cuentaId, nombre, area]);
    } catch (error) {
      if (ES_VIOLACION_UNICA(error)) throw new ErrorConflicto('Ya hay un equipo con ese nombre.', [{ campo: 'nombre', mensaje: 'Repetido.' }]);
      throw error;
    }
    await this.registrar(contexto, cuentaId, 'equipo_creado', 'equipo', id, null, { equipoNombre: nombre, area });
    return this.unEquipo(cuentaId, id);
  }

  /** Renombrar o desactivar. El área no se cambia (el acceso depende de ella). */
  async editarEquipo(contexto: Contexto, equipoIdCrudo: string, cuerpo: unknown): Promise<EquipoVista> {
    const cuentaId = await this.exigir(contexto);
    const equipoId = idValido(equipoIdCrudo);
    const c = cuerpoObjeto(cuerpo);
    if ('area' in c) {
      throw new ErrorValidacion('El área de un equipo no se cambia: crea otro equipo.', [{ campo: 'area', mensaje: 'No editable.' }]);
    }
    const cambios: { nombre?: string; activo?: boolean } = {};
    if (c['nombre'] !== undefined) cambios.nombre = texto(c['nombre'], 'nombre', NOMBRE_EQUIPO_MAX, 'el nombre del equipo');
    if (c['activo'] !== undefined) cambios.activo = booleano(c['activo'], 'activo');
    if (Object.keys(cambios).length === 0) {
      throw new ErrorValidacion('No hay nada que cambiar.', [{ campo: 'cuerpo', mensaje: 'Sin campos editables.' }]);
    }
    const antes = await this.filaEquipo(cuentaId, equipoId);
    const asignar = Object.entries(cambios);
    try {
      await this.db.query(
        `UPDATE equipos SET ${asignar.map(([columna], i) => `${columna} = $${i + 3}`).join(', ')}, actualizado_en = now()
         WHERE id = $1 AND cuenta_id = $2`,
        [equipoId, cuentaId, ...asignar.map(([, valor]) => valor)],
      );
    } catch (error) {
      if (ES_VIOLACION_UNICA(error)) throw new ErrorConflicto('Ya hay un equipo con ese nombre.', [{ campo: 'nombre', mensaje: 'Repetido.' }]);
      throw error;
    }
    await this.registrar(contexto, cuentaId, 'equipo_editado', 'equipo', equipoId,
      { equipoNombre: antes.nombre, activo: antes.activo },
      { equipoNombre: cambios.nombre, activo: cambios.activo },
    );
    return this.unEquipo(cuentaId, equipoId);
  }

  /**
   * Las personas del equipo: la lista completa (las que no estén, salen). Solo
   * personas usuarias de la cuenta; la base lo comprueba también (032).
   */
  async fijarMiembros(contexto: Contexto, equipoIdCrudo: string, cuerpo: unknown): Promise<EquipoVista> {
    const cuentaId = await this.exigir(contexto);
    const equipoId = idValido(equipoIdCrudo);
    const usuarios = listaIds(cuerpoObjeto(cuerpo)['usuarios'], 'usuarios', MIEMBROS_MAX);
    await this.filaEquipo(cuentaId, equipoId);
    if (usuarios.length > 0) {
      const validos = await this.db.query<{ id: string }>(
        `SELECT id FROM usuarios WHERE cuenta_id = $1 AND rol = 'user' AND id = ANY($2::uuid[])`,
        [cuentaId, usuarios],
      );
      if (validos.rows.length !== usuarios.length) {
        throw new ErrorValidacion('Alguna de esas personas no es usuaria del negocio.', [{ campo: 'usuarios', mensaje: 'Solo personas del negocio.' }]);
      }
    }
    const antes = await this.idsMiembros(equipoId);
    await this.db.transaccion(async cliente => {
      await cliente.query(`DELETE FROM equipo_miembros WHERE equipo_id = $1 AND NOT (usuario_id = ANY($2::uuid[]))`, [equipoId, usuarios]);
      if (usuarios.length > 0) {
        await cliente.query(
          `INSERT INTO equipo_miembros (equipo_id, usuario_id, cuenta_id, creado_por)
           SELECT $1, u, $2, $3 FROM unnest($4::uuid[]) AS u
           ON CONFLICT DO NOTHING`,
          [equipoId, cuentaId, contexto.actor.id, usuarios],
        );
      }
    });
    await this.registrar(contexto, cuentaId, 'equipo_miembros_fijados', 'equipo', equipoId, { usuarios: antes }, { usuarios });
    return this.unEquipo(cuentaId, equipoId);
  }

  /** Qué equipos ven cada pipeline de la cuenta (todos los pipelines, también los desactivados). */
  async listarAcceso(contexto: Contexto): Promise<AccesoPipelineVista[]> {
    const cuentaId = await this.exigir(contexto);
    const filas = await this.db.query<{ id: string; equipos: string[] | null }>(
      `SELECT p.id, array_remove(array_agg(a.equipo_id::text ORDER BY a.equipo_id), NULL) AS equipos
       FROM pipelines p LEFT JOIN pipeline_acceso_equipos a ON a.pipeline_id = p.id
       WHERE p.cuenta_id = $1
       GROUP BY p.id, p.orden, p.nombre
       ORDER BY p.orden, lower(p.nombre)`,
      [cuentaId],
    );
    return filas.rows.map(f => ({ pipelineId: f.id, equipos: f.equipos ?? [] }));
  }

  /**
   * Los equipos con acceso a un pipeline: la lista completa. Vacía, el
   * pipeline vuelve a verlo todo el que tiene `pipeline:leer`.: cada
   * equipo tiene que admitir el tipo de persona del pipeline.
   */
  async fijarAcceso(contexto: Contexto, pipelineIdCrudo: string, cuerpo: unknown): Promise<AccesoPipelineVista> {
    const cuentaId = await this.exigir(contexto);
    const pipelineId = idValido(pipelineIdCrudo);
    const equipos = listaIds(cuerpoObjeto(cuerpo)['equipos'], 'equipos', EQUIPOS_POR_PIPELINE_MAX);
    const pipeline = await this.db.query<{ tipo_persona: TipoPersonaPipeline }>(
      `SELECT tipo_persona FROM pipelines WHERE id = $1 AND cuenta_id = $2`,
      [pipelineId, cuentaId],
    );
    const tipo = pipeline.rows[0]?.tipo_persona;
    if (!tipo) throw new ErrorNoEncontrado('No encontramos ese pipeline.');
    if (equipos.length > 0) {
      const filas = await this.db.query<FilaEquipo>(
        `SELECT id, nombre, area, activo FROM equipos WHERE cuenta_id = $1 AND id = ANY($2::uuid[])`,
        [cuentaId, equipos],
      );
      if (filas.rows.length !== equipos.length) {
        throw new ErrorValidacion('Alguno de esos equipos no es del negocio.', [{ campo: 'equipos', mensaje: 'Solo equipos del negocio.' }]);
      }
      const choca = filas.rows.filter(e => !areaAdmiteTipo(e.area, tipo));
      if (choca.length > 0) {
        throw new ErrorValidacion(
          `${choca.map(e => `«${e.nombre}» (${NOMBRE_EQUIPO_PIPELINE[e.area]})`).join(', ')} no trabaja ${tipo === 'lead' ? 'leads' : 'clientes'}.`,
          [{ campo: 'equipos', mensaje: 'El área del equipo no admite el tipo de persona del pipeline.' }],
        );
      }
    }
    const antes = (await this.db.query<{ equipo_id: string }>(
      `SELECT equipo_id FROM pipeline_acceso_equipos WHERE pipeline_id = $1 ORDER BY equipo_id`,
      [pipelineId],
    )).rows.map(f => f.equipo_id);
    await this.db.transaccion(async cliente => {
      await cliente.query(`DELETE FROM pipeline_acceso_equipos WHERE pipeline_id = $1 AND NOT (equipo_id = ANY($2::uuid[]))`, [pipelineId, equipos]);
      if (equipos.length > 0) {
        await cliente.query(
          `INSERT INTO pipeline_acceso_equipos (pipeline_id, equipo_id, cuenta_id, tipo_persona, area, creado_por)
           SELECT $1, e.id, e.cuenta_id, $3, e.area, $4 FROM equipos e
           WHERE e.cuenta_id = $2 AND e.id = ANY($5::uuid[])
           ON CONFLICT DO NOTHING`,
          [pipelineId, cuentaId, tipo, contexto.actor.id, equipos],
        );
      }
    });
    await this.registrar(contexto, cuentaId, 'pipeline_acceso_fijado', 'pipeline', pipelineId, { equipos: antes }, { equipos: [...equipos].sort() });
    return { pipelineId, equipos: [...equipos].sort() };
  }

  //****  Apoyo  ****//

  private async conMiembros(cuentaId: string, equipos: FilaEquipo[]): Promise<EquipoVista[]> {
    if (equipos.length === 0) return [];
    const miembros = await this.db.query<{ equipo_id: string; usuario_id: string; nombre_completo: string }>(
      `SELECT m.equipo_id, m.usuario_id, u.nombre_completo
       FROM equipo_miembros m JOIN usuarios u ON u.id = m.usuario_id
       WHERE m.cuenta_id = $1 AND m.equipo_id = ANY($2::uuid[])
       ORDER BY lower(u.nombre_completo)`,
      [cuentaId, equipos.map(e => e.id)],
    );
    return equipos.map(e => ({
      id: e.id,
      nombre: e.nombre,
      area: e.area,
      activo: e.activo,
      miembros: miembros.rows.filter(m => m.equipo_id === e.id).map(m => ({ usuarioId: m.usuario_id, nombre: m.nombre_completo })),
    }));
  }

  private async unEquipo(cuentaId: string, equipoId: string): Promise<EquipoVista> {
    const [vista] = await this.conMiembros(cuentaId, [await this.filaEquipo(cuentaId, equipoId)]);
    if (!vista) throw new ErrorNoEncontrado();
    return vista;
  }

  private async filaEquipo(cuentaId: string, equipoId: string): Promise<FilaEquipo> {
    const fila = await this.db.query<FilaEquipo>(`SELECT id, nombre, area, activo FROM equipos WHERE id = $1 AND cuenta_id = $2`, [equipoId, cuentaId]);
    const equipoFila = fila.rows[0];
    if (!equipoFila) throw new ErrorNoEncontrado('No encontramos ese equipo.');
    return equipoFila;
  }

  private async idsMiembros(equipoId: string): Promise<string[]> {
    const filas = await this.db.query<{ usuario_id: string }>(`SELECT usuario_id FROM equipo_miembros WHERE equipo_id = $1 ORDER BY usuario_id`, [equipoId]);
    return filas.rows.map(f => f.usuario_id);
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

/** Lista de ids sin repetir, hasta `maximo`. Vacía vale (quita todos). */
function listaIds(valor: unknown, campo: string, maximo: number): string[] {
  if (!Array.isArray(valor) || valor.length > maximo) {
    throw new ErrorValidacion('Envía la lista completa de ids.', [{ campo, mensaje: `Entre 0 y ${maximo} ids.` }]);
  }
  const ids = valor.map(v => idDeCampo(v, campo, 'Id inválido en la lista.'));
  if (new Set(ids).size !== ids.length) {
    throw new ErrorValidacion('Un equipo aparece dos veces en la lista.', [{ campo, mensaje: 'Ids repetidos.' }]);
  }
  return ids;
}
