import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import {
  PALETA_PROFESIONALES,
  colorProfesional,
  type ProfesionalAgenda,
  type ProfesionalesAgenda,
} from '../../comun/contratos';
import { llenarDesdeDe } from '../../agenda/llenar-desde';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { dependenciasEnPalabras } from '../../nucleo/dependencias-borrado';
import { ErrorConflicto, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion, esViolacionUnica } from '../../nucleo/errores-http';
import { esDeSoloLectura } from '../../nucleo/guardia';
import { exigirCuenta } from '../exigir';
import { agendasQueAdministra } from './agendas-que-administra';
import { profesionalesPropios } from './casos-agenda';

const PATRON_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface FilaProfesionalAgenda {
  id: string;
  nombre_visible: string;
  color: string | null;
  activo: boolean;
  usuario_id: string | null;
  usuario_nombre: string | null;
  servicios: { id: string; nombre: string }[] | null;
  citas: number;
  tiene_horario: boolean;
  preferencias_agenda: unknown;
}

/** Los datos que se guardan: lo que vino, ya validado (al editar, `undefined` es «no cambia»). */
interface CambioProfesional {
  nombre?: string;
  color?: string | null;
  usuarioId?: string | null;
  activo?: boolean;
}

/**
 * (ampliación; el coordinador: «los demás profesionales del negocio no tienen usuario en el CRM, y
 * muchos no lo van a tener»): agregar, editar, desactivar y borrar profesionales desde «Agenda › Horario de los
 * profesionales», con lo mínimo: nombre, color opcional y vínculo OPCIONAL con un usuario del CRM.
 *
 * - Es parte del módulo «Agenda» (`cita:leer`, un permiso por módulo). Administrar la lista es de quien ve la agenda
 *   entera y no es de solo lectura (la guardia ya niega las escrituras a los roles de solo lectura): quien solo ve la
 *   suya (ámbito «propios», el Profesional y el Asesor) no administra a los demás. `puedeGestionar` le dice al panel lo
 *   mismo, para no enseñar botones que la API negaría.
 * - Los servicios que hace NO se escriben aquí: se leen de su dueño («Asignación y
 *   calificación»), que el panel llama con su propio permiso.
 * - Borrar solo sin citas; con citas (o con historial que no se puede perder: órdenes, seguimientos), desactivar.
 */
@Injectable()
export class CasosProfesionalesAgenda {
  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
  ) {}

  async listar(contexto: Contexto): Promise<ProfesionalesAgenda> {
    const cuentaId = exigirCuenta(contexto);
    const propios = await profesionalesPropios(this.db, contexto);
    const puedeGestionar = await this.puedeGestionar(contexto);
    const filas = await this.filas(cuentaId, propios);
    const usuariosLibres = puedeGestionar
      ? (
          await this.db.query<{ id: string; nombre: string }>(
            `SELECT u.id, u.nombre_completo AS nombre FROM usuarios u
              WHERE u.cuenta_id = $1 AND u.rol = 'user' AND u.tipo = 'humano' AND u.estado = 'activo'
                AND NOT EXISTS (SELECT 1 FROM profesionales e WHERE e.usuario_id = u.id)
              ORDER BY u.nombre_completo`,
            [cuentaId],
          )
        ).rows
      : [];
    return { items: filas.map(vista), puedeGestionar, usuariosLibres };
  }

  async crear(contexto: Contexto, cuerpo: unknown): Promise<ProfesionalAgenda> {
    const cuentaId = exigirCuenta(contexto);
    await this.exigirGestion(contexto);
    const datos = leer(cuerpo, true);
    await this.exigirUsuario(cuentaId, datos.usuarioId);
    const id = randomUUID();
    try {
      await this.db.query(
        `INSERT INTO profesionales (id, cuenta_id, usuario_id, nombre_visible, color, activo) VALUES ($1,$2,$3,$4,$5,true)`,
        [id, cuentaId, datos.usuarioId ?? null, datos.nombre, datos.color ?? null],
      );
    } catch (error) {
      if (esViolacionUnica(error)) throw new ErrorConflicto('Esa persona ya está vinculada a otro profesional.', [{ campo: 'usuarioId', mensaje: 'Ya vinculada.' }]);
      throw error;
    }
    await this.auditar(contexto, 'profesional_creado', id, null, datos);
    return this.una(cuentaId, id);
  }

  async editar(contexto: Contexto, id: string, cuerpo: unknown): Promise<ProfesionalAgenda> {
    const cuentaId = exigirCuenta(contexto);
    await this.exigirGestion(contexto);
    const antes = await this.una(cuentaId, id);
    const datos = leer(cuerpo, false);
    if (datos.usuarioId !== undefined && datos.usuarioId !== antes.usuarioId) await this.exigirUsuario(cuentaId, datos.usuarioId);
    try {
      await this.db.query(
        `UPDATE profesionales
            SET nombre_visible = coalesce($3, nombre_visible),
                color = CASE WHEN $4::boolean THEN $5 ELSE color END,
                usuario_id = CASE WHEN $6::boolean THEN $7::uuid ELSE usuario_id END,
                activo = coalesce($8, activo),
                actualizado_en = now()
          WHERE id = $1 AND cuenta_id = $2`,
        [
          id,
          cuentaId,
          datos.nombre ?? null,
          datos.color !== undefined,
          datos.color ?? null,
          datos.usuarioId !== undefined,
          datos.usuarioId ?? null,
          datos.activo ?? null,
        ],
      );
    } catch (error) {
      if (esViolacionUnica(error)) throw new ErrorConflicto('Esa persona ya está vinculada a otro profesional.', [{ campo: 'usuarioId', mensaje: 'Ya vinculada.' }]);
      throw error;
    }
    const accion = datos.activo === false && antes.activo ? 'profesional_desactivado' : datos.activo === true && !antes.activo ? 'profesional_reactivado' : 'profesional_editado';
    await this.auditar(contexto, accion, id, antes, datos);
    return this.una(cuentaId, id);
  }

  /**
   * Borrar: solo sin citas, órdenes de servicio ni seguimientos que lo nombren (se conservan); con ellos, se desactiva.
   * Los leads y clientes que lo tenían asignado o preferido quedan sin ese dato.
   */
  async borrar(contexto: Contexto, id: string): Promise<{ borrado: true }> {
    const cuentaId = exigirCuenta(contexto);
    await this.exigirGestion(contexto);
    const antes = await this.una(cuentaId, id);
    const ligados = (
      await this.db.query<{ ordenes: number; seguimientos: number }>(
        `SELECT (SELECT count(*)::int FROM ordenes_servicio WHERE profesional_id = $1 AND cuenta_id = $2) AS ordenes,
                (SELECT count(*)::int FROM instancias_protocolo WHERE profesional_id = $1 AND cuenta_id = $2) AS seguimientos`,
        [id, cuentaId],
      )
    ).rows[0];
    const impide = dependenciasEnPalabras([
      [antes.citas, 'cita', 'citas'],
      [ligados?.ordenes ?? 0, 'orden de servicio', 'órdenes de servicio'],
      [ligados?.seguimientos ?? 0, 'seguimiento', 'seguimientos'],
    ]);
    if (impide) throw new ErrorConflicto(`No se puede borrar porque tiene ${impide}, que se conservan. En su lugar, desactívalo.`);
    try {
      await this.db.transaccion(async cliente => {
        await cliente.query(`UPDATE leads SET profesional_asignado_id = NULL WHERE profesional_asignado_id = $1 AND cuenta_id = $2`, [id, cuentaId]);
        await cliente.query(`UPDATE leads SET profesional_preferido_id = NULL WHERE profesional_preferido_id = $1 AND cuenta_id = $2`, [id, cuentaId]);
        await cliente.query(`UPDATE clientes SET profesional_preferido_id = NULL WHERE profesional_preferido_id = $1 AND cuenta_id = $2`, [id, cuentaId]);
        await cliente.query(`DELETE FROM disponibilidad WHERE profesional_id = $1 AND cuenta_id = $2`, [id, cuentaId]);
        await cliente.query(`DELETE FROM profesionales WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
      });
    } catch (error) {
      if ((error as { code?: string })?.code === '23503') {
        throw new ErrorConflicto('No se puede borrar porque tiene registros en el CRM que se conservan. En su lugar, desactívalo.');
      }
      throw error;
    }
    await this.auditar(contexto, 'profesional_borrado', id, antes, null);
    return { borrado: true };
  }

  //****  Apoyo  ****//

  /**
   * Quien cambia cualquier agenda (ámbito «todos» en Agenda, `agendasQueAdministra`) y no es de solo lectura. El
   * Profesional y el Asesor comercial (ámbito «propios») no administran la lista.
   */
  private async puedeGestionar(contexto: Contexto): Promise<boolean> {
    if ((await agendasQueAdministra(this.db, contexto)) !== null) return false;
    return !(await esDeSoloLectura(this.db, contexto.actor.id));
  }

  private async exigirGestion(contexto: Contexto): Promise<void> {
    if (!(await this.puedeGestionar(contexto))) throw new ErrorProhibido('Solo quien ve la agenda de todos agrega o cambia profesionales.');
  }

  /** El usuario a vincular: de este negocio, una persona activa (no una cuenta de servicio). */
  private async exigirUsuario(cuentaId: string, usuarioId: string | null | undefined): Promise<void> {
    if (!usuarioId) return;
    const fila = await this.db.query(
      `SELECT 1 FROM usuarios WHERE id = $1 AND cuenta_id = $2 AND rol = 'user' AND tipo = 'humano' AND estado = 'activo'`,
      [usuarioId, cuentaId],
    );
    if ((fila.rowCount ?? 0) === 0) throw new ErrorValidacion('Revisa el usuario.', [{ campo: 'usuarioId', mensaje: 'Debe ser una persona activa del negocio.' }]);
  }

  private async una(cuentaId: string, id: string): Promise<ProfesionalAgenda> {
    if (!PATRON_UUID.test(id)) throw new ErrorNoEncontrado('No encontramos ese profesional.');
    const fila = (await this.filas(cuentaId, null, id))[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos ese profesional.');
    return vista(fila);
  }

  private async filas(cuentaId: string, propios: string[] | null, id?: string): Promise<FilaProfesionalAgenda[]> {
    const parametros: unknown[] = [cuentaId];
    let filtro = '';
    if (id) {
      parametros.push(id);
      filtro += ` AND e.id = $${parametros.length}`;
    }
    if (propios !== null) {
      parametros.push(propios);
      filtro += ` AND e.id = ANY($${parametros.length}::uuid[])`;
    }
    const r = await this.db.query<FilaProfesionalAgenda>(
      `SELECT e.id, e.nombre_visible, e.color, e.activo, e.usuario_id, u.nombre_completo AS usuario_nombre,
              (SELECT json_agg(json_build_object('id', p.id, 'nombre', p.nombre) ORDER BY p.nombre)
                 FROM matriz_routing m JOIN servicios p ON p.id = m.servicio_id
                WHERE m.profesional_id = e.id AND m.activo AND p.activo AND NOT p.es_demo) AS servicios,
              (SELECT count(*)::int FROM citas c WHERE c.profesional_id = e.id) AS citas,
              EXISTS (SELECT 1 FROM disponibilidad d WHERE d.profesional_id = e.id AND d.tipo = 'habitual') AS tiene_horario,
              e.preferencias_agenda
         FROM profesionales e
         LEFT JOIN usuarios u ON u.id = e.usuario_id
        WHERE e.cuenta_id = $1 AND NOT e.es_demo${filtro}
        ORDER BY e.activo DESC, e.nombre_visible, e.id`,
      parametros,
    );
    return r.rows;
  }

  private async auditar(contexto: Contexto, accion: string, id: string, antes: ProfesionalAgenda | null, despues: CambioProfesional | null): Promise<void> {
    await this.auditor.registrar({
      cuentaId: contexto.cuentaId,
      actorId: contexto.actor.id,
      accion,
      recurso: 'profesional',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      antes: antes ? { nombre: antes.nombre, color: antes.colorElegido, activo: antes.activo, usuarioId: antes.usuarioId } : null,
      despues: despues ? { ...despues } : null,
    });
  }
}

function vista(f: FilaProfesionalAgenda): ProfesionalAgenda {
  return {
    id: f.id,
    nombre: f.nombre_visible,
    color: f.color ?? colorProfesional(f.id),
    colorElegido: f.color,
    activo: f.activo,
    usuarioId: f.usuario_id,
    usuarioNombre: f.usuario_nombre,
    servicios: f.servicios ?? [],
    citas: Number(f.citas ?? 0),
    tieneHorario: f.tiene_horario === true,
    llenarDesde: llenarDesdeDe(f.preferencias_agenda),
  };
}

/** Valida el cuerpo. Al crear, el nombre es obligatorio; al editar, lo que no viene no cambia. */
export function leer(cuerpo: unknown, creando: boolean): CambioProfesional {
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) throw new ErrorValidacion('Revisa el profesional.', [{ campo: 'cuerpo', mensaje: 'Debe ser un objeto.' }]);
  const o = cuerpo as Record<string, unknown>;
  const detalles: { campo: string; mensaje: string }[] = [];
  const salida: CambioProfesional = {};
  if (o.nombre !== undefined || creando) {
    const nombre = typeof o.nombre === 'string' ? o.nombre.replace(/\s+/g, ' ').trim() : '';
    if (nombre.length < 3 || nombre.length > 200) detalles.push({ campo: 'nombre', mensaje: 'Entre 3 y 200 caracteres.' });
    else salida.nombre = nombre;
  }
  if (o.color !== undefined) {
    if (o.color === null || o.color === '') salida.color = null;
    else if (typeof o.color === 'string' && (PALETA_PROFESIONALES as readonly string[]).includes(o.color.toUpperCase())) salida.color = o.color.toUpperCase();
    else detalles.push({ campo: 'color', mensaje: 'Elige uno de los colores de la lista.' });
  }
  if (o.usuarioId !== undefined) {
    if (o.usuarioId === null || o.usuarioId === '') salida.usuarioId = null;
    else if (typeof o.usuarioId === 'string' && PATRON_UUID.test(o.usuarioId)) salida.usuarioId = o.usuarioId;
    else detalles.push({ campo: 'usuarioId', mensaje: 'Usuario no válido.' });
  }
  if (o.activo !== undefined) {
    if (typeof o.activo === 'boolean') salida.activo = o.activo;
    else detalles.push({ campo: 'activo', mensaje: 'Sí o no.' });
  }
  if (detalles.length > 0) throw new ErrorValidacion('Revisa el profesional.', detalles);
  return salida;
}
