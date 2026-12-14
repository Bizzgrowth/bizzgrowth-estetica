import { randomUUID } from 'crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  CRITICIDADES_VENCIMIENTO,
  ESTADOS_VENCIMIENTO,
  FabricaRol,
  MINIMO_RESPONSABLES,
  type AvisoDocumentalVista,
  type ConfirmacionVista,
  type CriticidadVencimiento,
  type DetalleVencimiento,
  type DetalleCampo,
  type EstadoVencimiento,
  type ListaVencimientos,
  type PapelDestinatario,
  type ResponsablePosible,
  type ResponsableVista,
  type TipoAvisoDocumental,
  type VencimientoVista,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorProhibido, ErrorReglaNegocio, ErrorValidacion } from '../../nucleo/errores-http';
import { ambitoEfectivo, puedeEfectivo } from '../../nucleo/guardia';
import { exigirCuenta } from '../exigir';
import { categoriasVisibles, exigirPermiso } from './acceso-documental';
import { CLASES_CON_CHECK } from './reglas-alarmas';
import { ES_UUID, diaBogota, diasEntre, esFecha, semaforoVencimiento } from './reglas-documental';

type Consultable = Pick<BaseDatos, 'query'>;
type Cliente = { query: (texto: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> };

const MAXIMO_RESPONSABLES = 10;
const LARGO_NOTA = 500;

export interface VencimientoValidado {
  titulo: string;
  categoria: string;
  fechaLimite: string;
  criticidad: CriticidadVencimiento;
  responsables: string[];
  escalamientoUsuarioId: string | null;
  documentoId: string | null;
}

function objeto(valor: unknown): Record<string, unknown> {
  if (typeof valor === 'string') {
    try {
      return objeto(JSON.parse(valor));
    } catch {
      return {};
    }
  }
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor) ? (valor as Record<string, unknown>) : {};
}

function lista(valor: unknown): unknown[] {
  if (typeof valor === 'string') {
    try {
      return lista(JSON.parse(valor));
    } catch {
      return [];
    }
  }
  return Array.isArray(valor) ? valor : [];
}

/**
 * ¿Ve y confirma todos los vencimientos de la cuenta? Es el ámbito «todos» de
 * Documentos (`documento:leer`), no un permiso de otro módulo: con «propios»
 * ve los de las categorías de su rol y los que tiene a su cargo (080).
 */
async function veTodosLosVencimientos(db: Pick<BaseDatos, 'query'>, contexto: Contexto): Promise<boolean> {
  return (await ambitoEfectivo(db, contexto, 'documento:leer')) === 'todos';
}

/** Usuarios activos de la cuenta que tienen `documento:leer` (pueden ver su aviso y confirmarlo). */
async function usuariosQuePuedenLeer(db: Consultable, cuentaId: string, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const filas = await db.query<{ id: string; rol: 'owner' | 'admin' | 'user' }>(
    `SELECT id, rol FROM usuarios WHERE id = ANY($1::uuid[]) AND cuenta_id = $2 AND estado = 'activo'`,
    [ids, cuentaId],
  );
  const validos = new Set<string>();
  for (const fila of filas.rows) {
    if (await puedeEfectivo(db, { actor: { id: fila.id }, rol: FabricaRol.desde(fila.rol) }, 'documento:leer')) validos.add(fila.id);
  }
  return validos;
}

/**
 * Valida un vencimiento: fecha límite, categoría, criticidad, al
 * menos {@link MINIMO_RESPONSABLES} responsables distintos que son usuarios
 * activos de la cuenta con `documento:leer`, y el siguiente nivel opcional.
 * `base` trae lo que hereda del documento que se carga a la vez.
 */
export async function validarVencimiento(
  db: Consultable,
  cuentaId: string,
  cuerpo: unknown,
  base: { titulo?: string; categoria?: string; fechaLimite?: string | null; documentoId?: string | null } = {},
): Promise<VencimientoValidado> {
  const origen = objeto(cuerpo);
  const detalles: DetalleCampo[] = [];
  const titulo = typeof origen.titulo === 'string' && origen.titulo.trim() ? origen.titulo.trim() : (base.titulo ?? '');
  if (titulo.length < 3 || titulo.length > 200) detalles.push({ campo: 'titulo', mensaje: 'Entre 3 y 200 caracteres.' });
  const categoria = typeof origen.categoria === 'string' && origen.categoria ? origen.categoria : (base.categoria ?? '');
  const filaCategoria = categoria
    ? (await db.query<{ criticidad_defecto: CriticidadVencimiento | null }>(
        `SELECT criticidad_defecto FROM documental_categorias WHERE codigo = $1`,
        [categoria],
      )).rows[0]
    : undefined;
  if (!filaCategoria) detalles.push({ campo: 'categoria', mensaje: 'Elige una categoría del catálogo.' });
  const fechaLimite = esFecha(origen.fechaLimite) ? origen.fechaLimite : (base.fechaLimite ?? null);
  if (!esFecha(fechaLimite)) detalles.push({ campo: 'fechaLimite', mensaje: 'Fecha límite AAAA-MM-DD.' });
  const criticidadPedida = origen.criticidad;
  let criticidad: CriticidadVencimiento = filaCategoria?.criticidad_defecto ?? 'alto';
  if (criticidadPedida !== undefined && criticidadPedida !== null && criticidadPedida !== '') {
    if ((CRITICIDADES_VENCIMIENTO as readonly unknown[]).includes(criticidadPedida)) criticidad = criticidadPedida as CriticidadVencimiento;
    else detalles.push({ campo: 'criticidad', mensaje: 'crítico o alto.' });
  }
  const responsables = [...new Set(lista(origen.responsables).filter((id): id is string => typeof id === 'string' && ES_UUID.test(id)))];
  if (responsables.length < MINIMO_RESPONSABLES) {
    detalles.push({ campo: 'responsables', mensaje: `Al menos ${MINIMO_RESPONSABLES} responsables distintos.` });
  } else if (responsables.length > MAXIMO_RESPONSABLES) {
    detalles.push({ campo: 'responsables', mensaje: `Como mucho ${MAXIMO_RESPONSABLES}.` });
  }
  const escalamiento =
    typeof origen.escalamientoUsuarioId === 'string' && origen.escalamientoUsuarioId ? origen.escalamientoUsuarioId : null;
  if (escalamiento !== null && !ES_UUID.test(escalamiento)) detalles.push({ campo: 'escalamientoUsuarioId', mensaje: 'Identificador inválido.' });
  if (detalles.length > 0) throw new ErrorValidacion('Revisa el vencimiento.', detalles);

  const pueden = await usuariosQuePuedenLeer(db, cuentaId, [...responsables, ...(escalamiento ? [escalamiento] : [])]);
  const ajenos = responsables.filter(id => !pueden.has(id));
  if (ajenos.length > 0) {
    throw new ErrorValidacion('Revisa el vencimiento.', [
      { campo: 'responsables', mensaje: 'Cada responsable debe ser un usuario activo del negocio con acceso a «Documentos y vencimientos».' },
    ]);
  }
  if (escalamiento && !pueden.has(escalamiento)) {
    throw new ErrorValidacion('Revisa el vencimiento.', [
      { campo: 'escalamientoUsuarioId', mensaje: 'El siguiente nivel debe ser un usuario activo con acceso a «Documentos y vencimientos».' },
    ]);
  }
  return {
    titulo,
    categoria,
    fechaLimite: fechaLimite as string,
    criticidad,
    responsables,
    escalamientoUsuarioId: escalamiento,
    documentoId: base.documentoId ?? null,
  };
}

/** Inserta el vencimiento y sus responsables. Va dentro de una transacción: la base exige ≥ 2 al confirmar. */
export async function insertarVencimiento(cliente: Cliente, cuentaId: string, actorId: string, v: VencimientoValidado): Promise<string> {
  const id = randomUUID();
  await cliente.query(
    `INSERT INTO documental_vencimientos (id, cuenta_id, documento_id, categoria, titulo, fecha_limite, criticidad, escalamiento_usuario_id, creado_por)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [id, cuentaId, v.documentoId, v.categoria, v.titulo, v.fechaLimite, v.criticidad, v.escalamientoUsuarioId, actorId],
  );
  for (const usuarioId of v.responsables) {
    await cliente.query(`INSERT INTO documental_responsables (vencimiento_id, usuario_id) VALUES ($1,$2)`, [id, usuarioId]);
  }
  return id;
}

const SQL_VENCIMIENTO = `
  SELECT v.id, v.titulo, v.categoria, c.nombre AS categoria_nombre, v.documento_id,
         to_char(v.fecha_limite, 'YYYY-MM-DD') AS fecha_limite, v.criticidad, v.estado,
         v.escalamiento_usuario_id, ue.nombre_completo AS escalamiento_nombre,
         (SELECT count(*) FROM documental_avisos a
           WHERE a.vencimiento_id = v.id AND a.tipo IN ('hito', 'diario', 'alta_tardia') AND a.confirmado_en IS NULL)::int AS por_confirmar,
         EXISTS (SELECT 1 FROM documental_avisos a
                  WHERE a.vencimiento_id = v.id AND a.tipo IN ('hito', 'diario', 'alta_tardia')
                    AND a.confirmado_en IS NULL AND a.sin_atender_en IS NOT NULL) AS sin_atender,
         EXISTS (SELECT 1 FROM documental_avisos a WHERE a.vencimiento_id = v.id AND a.tipo = 'incidente') AS incidente,
         coalesce((SELECT json_agg(json_build_object('usuarioId', u.id, 'nombre', u.nombre_completo) ORDER BY u.nombre_completo)
                     FROM documental_responsables r JOIN usuarios u ON u.id = r.usuario_id
                    WHERE r.vencimiento_id = v.id AND u.estado = 'activo'), '[]'::json) AS responsables
    FROM documental_vencimientos v
    JOIN documental_categorias c ON c.codigo = v.categoria
    LEFT JOIN usuarios ue ON ue.id = v.escalamiento_usuario_id AND ue.estado = 'activo'`;

interface FilaVencimiento {
  id: string;
  titulo: string;
  categoria: string;
  categoria_nombre: string;
  documento_id: string | null;
  fecha_limite: string;
  criticidad: CriticidadVencimiento;
  estado: EstadoVencimiento;
  escalamiento_usuario_id: string | null;
  escalamiento_nombre: string | null;
  por_confirmar: number;
  sin_atender: boolean;
  incidente: boolean;
  responsables: ResponsableVista[] | string;
}

function json<T>(valor: T | string): T {
  return typeof valor === 'string' ? (JSON.parse(valor) as T) : valor;
}

function vistaVencimiento(fila: FilaVencimiento, hoy: string, quien: { usuarioId: string; administra: boolean }): VencimientoVista {
  const diasRestantes = diasEntre(hoy, fila.fecha_limite);
  const responsables = json<ResponsableVista[]>(fila.responsables);
  const escalamiento = fila.escalamiento_usuario_id && fila.escalamiento_nombre
    ? { usuarioId: fila.escalamiento_usuario_id, nombre: fila.escalamiento_nombre }
    : null;
  return {
    id: fila.id,
    titulo: fila.titulo,
    categoria: fila.categoria,
    categoriaNombre: fila.categoria_nombre,
    documentoId: fila.documento_id,
    fechaLimite: fila.fecha_limite,
    diasRestantes,
    criticidad: fila.criticidad,
    estado: fila.estado,
    semaforo: semaforoVencimiento({ diasRestantes, estado: fila.estado, sinAtender: fila.sin_atender }),
    sinAtender: fila.sin_atender,
    avisosPorConfirmar: Number(fila.por_confirmar),
    incidente: fila.incidente,
    responsables,
    faltanResponsables: responsables.length < MINIMO_RESPONSABLES,
    escalamiento,
    puedeConfirmar: fila.estado !== 'resuelto' && (quien.administra || responsables.some(r => r.usuarioId === quien.usuarioId)),
  };
}

/**
 * Vencimientos: registrar con ≥ 2 responsables, listar con
 * semáforo y filtros, ver el historial de avisos y confirmar el check («en
 * trámite» o «resuelto»).
 *
 * Quién ve un vencimiento: quien ve su categoría, sus responsables, su siguiente
 * nivel y quien tiene Documentos con ámbito «todos» (ADMIN y la plataforma, 080).
 * Quién confirma: un responsable o quien tiene ese ámbito.
 */
@Injectable()
export class CasosVencimientos {
  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Auditor) private readonly auditor: Auditor,
  ) {}

  /** Usuarios activos de la cuenta con `documento:leer`: los que pueden ser responsables. */
  async responsablesPosibles(contexto: Contexto): Promise<ResponsablePosible[]> {
    const cuentaId = exigirCuenta(contexto);
    const filas = await this.db.query<{ id: string; nombre_completo: string }>(
      `SELECT id, nombre_completo FROM usuarios WHERE cuenta_id = $1 AND estado = 'activo' ORDER BY nombre_completo`,
      [cuentaId],
    );
    const pueden = await usuariosQuePuedenLeer(this.db, cuentaId, filas.rows.map(f => f.id));
    return filas.rows.filter(f => pueden.has(f.id)).map(f => ({ id: f.id, nombre: f.nombre_completo }));
  }

  async listar(contexto: Contexto, consulta: Record<string, unknown> = {}): Promise<ListaVencimientos> {
    const cuentaId = exigirCuenta(contexto);
    const hoy = diaBogota(new Date());
    const administra = await veTodosLosVencimientos(this.db, contexto);
    const visibles = [...(await categoriasVisibles(this.db, contexto, cuentaId))];
    const parametros: unknown[] = [cuentaId, visibles, administra, contexto.actor.id];
    let donde = `WHERE v.cuenta_id = $1
      AND (v.categoria = ANY($2::text[]) OR $3::boolean OR v.escalamiento_usuario_id = $4
           OR EXISTS (SELECT 1 FROM documental_responsables r WHERE r.vencimiento_id = v.id AND r.usuario_id = $4))`;
    const detalles: DetalleCampo[] = [];
    const estado = typeof consulta.estado === 'string' && consulta.estado ? consulta.estado : 'abiertos';
    if (estado === 'abiertos') donde += ` AND v.estado <> 'resuelto'`;
    else if ((ESTADOS_VENCIMIENTO as readonly string[]).includes(estado)) {
      parametros.push(estado);
      donde += ` AND v.estado = $${parametros.length}`;
    } else if (estado !== 'todos') detalles.push({ campo: 'estado', mensaje: 'abiertos, todos, pendiente, en_tramite o resuelto.' });
    if (typeof consulta.categoria === 'string' && consulta.categoria) {
      parametros.push(consulta.categoria);
      donde += ` AND v.categoria = $${parametros.length}`;
    }
    if (typeof consulta.responsableId === 'string' && consulta.responsableId) {
      if (!ES_UUID.test(consulta.responsableId)) detalles.push({ campo: 'responsableId', mensaje: 'Identificador inválido.' });
      else {
        parametros.push(consulta.responsableId);
        donde += ` AND EXISTS (SELECT 1 FROM documental_responsables r2 WHERE r2.vencimiento_id = v.id AND r2.usuario_id = $${parametros.length})`;
      }
    }
    if (detalles.length > 0) throw new ErrorValidacion('Filtro inválido.', detalles);
    const filas = await this.db.query<FilaVencimiento>(`${SQL_VENCIMIENTO} ${donde} ORDER BY v.fecha_limite, v.titulo LIMIT 500`, parametros);
    const quien = { usuarioId: contexto.actor.id, administra };
    return { items: filas.rows.map(fila => vistaVencimiento(fila, hoy, quien)), hoy };
  }

  async detalle(contexto: Contexto, id: string): Promise<DetalleVencimiento> {
    const cuentaId = exigirCuenta(contexto);
    const vista = await this.vista(contexto, cuentaId, id);
    const avisos = await this.db.query<{
      id: string; tipo: TipoAvisoDocumental; dia: string; dias_restantes: number; emitido_en: Date | string;
      confirmado_en: Date | string | null; sin_atender_en: Date | string | null;
      destinatarios: { usuarioId: string; nombre: string; papel: PapelDestinatario }[] | string;
    }>(
      `SELECT a.id, a.tipo, to_char(a.dia, 'YYYY-MM-DD') AS dia, a.dias_restantes, a.emitido_en, a.confirmado_en, a.sin_atender_en,
              coalesce((SELECT json_agg(json_build_object('usuarioId', u.id, 'nombre', u.nombre_completo, 'papel', d.papel) ORDER BY d.papel, u.nombre_completo)
                          FROM documental_avisos_destinatarios d JOIN usuarios u ON u.id = d.usuario_id
                         WHERE d.aviso_id = a.id), '[]'::json) AS destinatarios
         FROM documental_avisos a WHERE a.vencimiento_id = $1 AND a.cuenta_id = $2
        ORDER BY a.emitido_en DESC, a.tipo LIMIT 200`,
      [id, cuentaId],
    );
    const confirmaciones = await this.db.query<{ usuario_nombre: string; estado: 'en_tramite' | 'resuelto'; nota: string | null; confirmado_en: Date | string }>(
      `SELECT usuario_nombre, estado, nota, confirmado_en FROM documental_confirmaciones
        WHERE vencimiento_id = $1 AND cuenta_id = $2 ORDER BY confirmado_en DESC`,
      [id, cuentaId],
    );
    const fecha = (valor: Date | string | null) => (valor === null ? null : new Date(valor).toISOString());
    const listaAvisos: AvisoDocumentalVista[] = avisos.rows.map(a => ({
      id: a.id,
      tipo: a.tipo,
      dia: a.dia,
      diasRestantes: Number(a.dias_restantes),
      emitidoEn: new Date(a.emitido_en).toISOString(),
      pideCheck: CLASES_CON_CHECK.has(a.tipo),
      confirmadoEn: fecha(a.confirmado_en),
      sinAtenderEn: fecha(a.sin_atender_en),
      destinatarios: json(a.destinatarios),
    }));
    const listaConfirmaciones: ConfirmacionVista[] = confirmaciones.rows.map(c => ({
      usuarioNombre: c.usuario_nombre,
      estado: c.estado,
      nota: c.nota,
      confirmadoEn: new Date(c.confirmado_en).toISOString(),
    }));
    return { ...vista, avisos: listaAvisos, confirmaciones: listaConfirmaciones };
  }

  async registrar(contexto: Contexto, cuerpo: unknown): Promise<VencimientoVista> {
    const cuentaId = exigirCuenta(contexto);
    await exigirPermiso(this.db, contexto, 'documento:leer');
    const origen = objeto(cuerpo);
    let documentoId: string | null = null;
    let base: { titulo?: string; categoria?: string; fechaLimite?: string | null } = {};
    if (typeof origen.documentoId === 'string' && origen.documentoId) {
      if (!ES_UUID.test(origen.documentoId)) throw new ErrorValidacion('Revisa el vencimiento.', [{ campo: 'documentoId', mensaje: 'Identificador inválido.' }]);
      const doc = (await this.db.query<{ id: string; titulo: string; categoria: string; fecha_vencimiento: string | null }>(
        `SELECT id, titulo, categoria, to_char(fecha_vencimiento, 'YYYY-MM-DD') AS fecha_vencimiento
           FROM documental_documentos WHERE id = $1 AND cuenta_id = $2`,
        [origen.documentoId, cuentaId],
      )).rows[0];
      if (!doc) throw new ErrorNoEncontrado('No encontramos ese documento.');
      documentoId = doc.id;
      base = { titulo: doc.titulo, categoria: doc.categoria, fechaLimite: doc.fecha_vencimiento };
    }
    const validado = await validarVencimiento(this.db, cuentaId, origen, { ...base, documentoId });
    if (!(await categoriasVisibles(this.db, contexto, cuentaId)).has(validado.categoria)) {
      throw new ErrorProhibido('Tu rol no tiene acceso a esa categoría de documentos.');
    }
    const id = await this.db.transaccion(cliente => insertarVencimiento(cliente, cuentaId, contexto.actor.id, validado));
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'documental_vencimiento_registrado',
      recurso: 'documental_vencimiento',
      recursoId: id,
      despues: { categoria: validado.categoria, fechaLimite: validado.fechaLimite, criticidad: validado.criticidad, responsables: validado.responsables.length },
      solicitudId: contexto.solicitudId,
    });
    return this.vista(contexto, cuentaId, id);
  }

  /** El check: «en trámite» o «resuelto», por un responsable o por quien administra. */
  async confirmar(contexto: Contexto, id: string, cuerpo: unknown): Promise<DetalleVencimiento> {
    const cuentaId = exigirCuenta(contexto);
    const origen = objeto(cuerpo);
    const estado = origen.estado;
    if (estado !== 'en_tramite' && estado !== 'resuelto') {
      throw new ErrorValidacion('Revisa la confirmación.', [{ campo: 'estado', mensaje: 'en_tramite o resuelto.' }]);
    }
    const nota = typeof origen.nota === 'string' && origen.nota.trim() ? origen.nota.trim() : null;
    if (nota !== null && nota.length > LARGO_NOTA) {
      throw new ErrorValidacion('Revisa la confirmación.', [{ campo: 'nota', mensaje: `Como mucho ${LARGO_NOTA} caracteres.` }]);
    }
    if (!ES_UUID.test(id)) throw new ErrorNoEncontrado();
    const fila = (await this.db.query<{ estado: EstadoVencimiento; es_responsable: boolean }>(
      `SELECT v.estado, EXISTS (SELECT 1 FROM documental_responsables r WHERE r.vencimiento_id = v.id AND r.usuario_id = $3) AS es_responsable
         FROM documental_vencimientos v WHERE v.id = $1 AND v.cuenta_id = $2`,
      [id, cuentaId, contexto.actor.id],
    )).rows[0];
    if (!fila) throw new ErrorNoEncontrado();
    if (!fila.es_responsable && !(await veTodosLosVencimientos(this.db, contexto))) {
      // Uno que no ve (otra categoría, sin ser responsable): 404, como si no existiera. Uno que ve sin ser responsable: 403.
      await this.vista(contexto, cuentaId, id);
      throw new ErrorProhibido('Solo un responsable de este vencimiento o la administración lo confirma.');
    }
    if (fila.estado === 'resuelto') throw new ErrorReglaNegocio('Este vencimiento ya está resuelto.');
    await this.db.transaccion(async cliente => {
      await cliente.query(
        `INSERT INTO documental_confirmaciones (id, cuenta_id, vencimiento_id, usuario_id, usuario_nombre, estado, nota)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [randomUUID(), cuentaId, id, contexto.actor.id, contexto.actor.nombreCompleto.slice(0, 200), estado, nota],
      );
      await cliente.query(
        `UPDATE documental_vencimientos SET estado = $3::varchar, resuelto_en = CASE WHEN $3::varchar = 'resuelto' THEN now() ELSE NULL END
          WHERE id = $1 AND cuenta_id = $2`,
        [id, cuentaId, estado],
      );
      await cliente.query(
        `UPDATE documental_avisos SET confirmado_en = now()
          WHERE vencimiento_id = $1 AND cuenta_id = $2 AND tipo IN ('hito', 'diario', 'alta_tardia') AND confirmado_en IS NULL`,
        [id, cuentaId],
      );
    });
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'documental_vencimiento_confirmado',
      recurso: 'documental_vencimiento',
      recursoId: id,
      antes: { estado: fila.estado },
      despues: { estado },
      solicitudId: contexto.solicitudId,
    });
    return this.detalle(contexto, id);
  }

  /**
   * Cambia los responsables (al menos {@link MINIMO_RESPONSABLES}) y el siguiente nivel de un vencimiento abierto. Es
   * cómo se arregla «Faltan responsables» cuando alguien sale del equipo. Lo hace un responsable actual o quien ve todos
   * los vencimientos; queda en Auditoría con el antes y el después.
   */
  async asignarResponsables(contexto: Contexto, id: string, cuerpo: unknown): Promise<VencimientoVista> {
    const cuentaId = exigirCuenta(contexto);
    const actual = await this.vista(contexto, cuentaId, id);
    const esResponsable = actual.responsables.some(r => r.usuarioId === contexto.actor.id);
    if (!esResponsable && !(await veTodosLosVencimientos(this.db, contexto))) {
      throw new ErrorProhibido('Solo un responsable de este vencimiento o la administración cambia sus responsables.');
    }
    if (actual.estado === 'resuelto') throw new ErrorReglaNegocio('Este vencimiento ya está resuelto.');
    const origen = objeto(cuerpo);
    const validado = await validarVencimiento(
      this.db,
      cuentaId,
      { responsables: origen.responsables, escalamientoUsuarioId: origen.escalamientoUsuarioId, criticidad: actual.criticidad },
      { titulo: actual.titulo, categoria: actual.categoria, fechaLimite: actual.fechaLimite },
    );
    await this.db.transaccion(async cliente => {
      await cliente.query(`DELETE FROM documental_responsables WHERE vencimiento_id = $1`, [id]);
      for (const usuarioId of validado.responsables) {
        await cliente.query(`INSERT INTO documental_responsables (vencimiento_id, usuario_id) VALUES ($1,$2)`, [id, usuarioId]);
      }
      await cliente.query(`UPDATE documental_vencimientos SET escalamiento_usuario_id = $3 WHERE id = $1 AND cuenta_id = $2`, [
        id,
        cuentaId,
        validado.escalamientoUsuarioId,
      ]);
    });
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'documental_responsables_cambiados',
      recurso: 'documental_vencimiento',
      recursoId: id,
      antes: { responsables: actual.responsables.map(r => r.usuarioId), escalamientoUsuarioId: actual.escalamiento?.usuarioId ?? null },
      despues: { responsables: validado.responsables, escalamientoUsuarioId: validado.escalamientoUsuarioId },
      solicitudId: contexto.solicitudId,
    });
    return this.vista(contexto, cuentaId, id);
  }

  private async vista(contexto: Contexto, cuentaId: string, id: string): Promise<VencimientoVista> {
    if (!ES_UUID.test(id)) throw new ErrorNoEncontrado();
    const administra = await veTodosLosVencimientos(this.db, contexto);
    const fila = (await this.db.query<FilaVencimiento>(`${SQL_VENCIMIENTO} WHERE v.id = $1 AND v.cuenta_id = $2`, [id, cuentaId])).rows[0];
    if (!fila) throw new ErrorNoEncontrado();
    const vista = vistaVencimiento(fila, diaBogota(new Date()), { usuarioId: contexto.actor.id, administra });
    const visible =
      administra ||
      vista.responsables.some(r => r.usuarioId === contexto.actor.id) ||
      vista.escalamiento?.usuarioId === contexto.actor.id ||
      (await categoriasVisibles(this.db, contexto, cuentaId)).has(vista.categoria);
    // Fuera de su ámbito «propios»: 404, como si no existiera (no se confirma que existe).
    if (!visible) throw new ErrorNoEncontrado();
    return vista;
  }
}
