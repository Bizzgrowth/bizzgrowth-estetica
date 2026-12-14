import { Inject, Injectable } from '@nestjs/common';
import {
  DIAS_AVISO_VENCIMIENTO_POR_DEFECTO,
  NOMBRE_GRUPO_INVENTARIO,
  TIPOS_MOVIMIENTO,
  TIPOS_PRODUCTO,
  bodegaAdmite,
  diasParaVencer,
  esUuid,
  estadoVencimiento,
  exigeLote,
  fechaBogota,
  grupoDeTipo,
  limpiarCodigoBarras,
  validarAjuste,
  validarBodega,
  validarConteo,
  validarDiasAviso,
  validarMovimiento,
  validarProducto,
  type ArqueoResumen,
  type ArqueoVista,
  type BodegaVista,
  type EntradaBodega,
  type EntradaProducto,
  type EstadoArqueo,
  type ExistenciaVista,
  type GrupoInventario,
  type MotivoSalida,
  type MovimientoVista,
  type ProductoVista,
  type ResumenInventario,
  type TipoBodega,
  type TipoMovimiento,
  type TipoProducto,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorNoEncontrado, ErrorReglaNegocio, ErrorValidacion } from '../../nucleo/errores-http';
import { exigirCuenta } from '../exigir';

/** Lo mínimo para consultar: `BaseDatos`, el cliente de una transacción o PGlite en pruebas. */
interface Consultable {
  query: (texto: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }>;
}

/**
 * Las existencias de la cuenta `$1` por producto, bodega y lote: lo que entra a una bodega suma y lo que sale resta
 * (`existenciasDesde` del contrato es la misma regla). Solo las que no dan cero.
 */
const EXISTENCIAS = `
  SELECT producto_id, bodega_id, lote_id, sum(n)::int AS cantidad
    FROM (
      SELECT producto_id, lote_id, bodega_destino_id AS bodega_id, cantidad AS n
        FROM inventario_movimientos WHERE cuenta_id = $1 AND bodega_destino_id IS NOT NULL
      UNION ALL
      SELECT producto_id, lote_id, bodega_origen_id, -cantidad
        FROM inventario_movimientos WHERE cuenta_id = $1 AND bodega_origen_id IS NOT NULL
    ) m
   GROUP BY producto_id, bodega_id, lote_id
  HAVING sum(n) <> 0`;

interface FilaProducto {
  id: string;
  tipo: TipoProducto;
  nombre: string;
  casa_comercial: string;
  presentacion: string;
  unidad: string;
  unidades_por_presentacion: number;
  codigo_barras: string | null;
  registro_sanitario: string | null;
  requiere_frio: boolean;
  stock_minimo: number;
  activo: boolean;
  existencias?: number | null;
}

interface FilaBodega {
  id: string;
  nombre: string;
  tipo: TipoBodega;
  grupo: GrupoInventario | null;
  activa: boolean;
  unidades?: number | null;
}

interface FilaLote {
  id: string;
  producto_id: string;
  codigo: string;
  vence: string | null;
}

function aProducto(f: FilaProducto): ProductoVista {
  const existencias = Number(f.existencias ?? 0);
  return {
    id: f.id,
    tipo: f.tipo,
    nombre: f.nombre,
    casaComercial: f.casa_comercial,
    presentacion: f.presentacion,
    unidad: f.unidad,
    unidadesPorPresentacion: f.unidades_por_presentacion,
    codigoBarras: f.codigo_barras,
    registroSanitario: f.registro_sanitario,
    requiereFrio: f.requiere_frio,
    stockMinimo: f.stock_minimo,
    activo: f.activo,
    existencias,
    bajoMinimo: f.activo && f.stock_minimo > 0 && existencias < f.stock_minimo,
  };
}

function aBodega(f: FilaBodega): BodegaVista {
  return { id: f.id, nombre: f.nombre, tipo: f.tipo, grupo: f.grupo, activa: f.activa, unidades: Number(f.unidades ?? 0) };
}

/** Lo que va a la auditoría de un producto (sin la clave `nombre`, que el auditor quita). */
function productoParaAuditoria(p: EntradaProducto) {
  return { producto: p.nombre, tipo: p.tipo, casaComercial: p.casaComercial, presentacion: p.presentacion, unidad: p.unidad, unidadesPorPresentacion: p.unidadesPorPresentacion, codigoBarras: p.codigoBarras, registroSanitario: p.registroSanitario, requiereFrio: p.requiereFrio, stockMinimo: p.stockMinimo, activo: p.activo };
}

const esUnicoRepetido = (e: unknown) => !!e && typeof e === 'object' && (e as { code?: string }).code === '23505';

const COLUMNAS_PRODUCTO = `p.id, p.tipo, p.nombre, p.casa_comercial, p.presentacion, p.unidad, p.unidades_por_presentacion, p.codigo_barras,
       p.registro_sanitario, p.requiere_frio, p.stock_minimo, p.activo`;

const SELECT_MOVIMIENTO = `
  SELECT m.id, m.tipo, m.producto_id, p.nombre AS producto, p.unidad, l.codigo AS lote, l.vence::text AS vence, m.cantidad,
         bo.nombre AS origen, bd.nombre AS destino, m.motivo, m.referencia, m.proveedor, m.sin_costo, m.nota,
         u.nombre_completo AS persona, a.nombre_completo AS aprobado_por, m.arqueo_id, m.creado_en
    FROM inventario_movimientos m
    JOIN inventario_productos p ON p.id = m.producto_id
    JOIN inventario_lotes l ON l.id = m.lote_id
    LEFT JOIN inventario_bodegas bo ON bo.id = m.bodega_origen_id
    LEFT JOIN inventario_bodegas bd ON bd.id = m.bodega_destino_id
    LEFT JOIN usuarios u ON u.id = m.usuario_id
    LEFT JOIN usuarios a ON a.id = m.aprobado_por`;

function aMovimiento(f: any): MovimientoVista {
  return {
    id: f.id,
    tipo: f.tipo,
    productoId: f.producto_id,
    producto: f.producto,
    unidad: f.unidad,
    lote: f.lote,
    vence: f.vence,
    cantidad: f.cantidad,
    origen: f.origen,
    destino: f.destino,
    motivo: f.motivo,
    referencia: f.referencia,
    proveedor: f.proveedor,
    sinCosto: f.sin_costo,
    nota: f.nota,
    persona: f.persona,
    aprobadoPor: f.aprobado_por,
    arqueoId: f.arqueo_id,
    creadoEn: new Date(f.creado_en).toISOString(),
  };
}

/** Los datos de un movimiento por insertar. */
interface NuevoMovimiento {
  tipo: TipoMovimiento;
  productoId: string;
  loteId: string;
  origen: string | null;
  destino: string | null;
  cantidad: number;
  motivo?: MotivoSalida | null;
  referencia?: string | null;
  proveedor?: string | null;
  sinCosto?: boolean;
  nota?: string | null;
  arqueoId?: string | null;
  aprobadoPor?: string | null;
}

/**
 * Módulo «Inventario» (166): productos, bodegas, movimientos, existencias, alertas y arqueos. Todo va con el permiso del
 * módulo salvo los ajustes y aprobar un arqueo (`inventario:aprobar-ajustes`, la guardia lo exige en la ruta). Cada
 * cambio queda en la auditoría con la persona; cada movimiento, además, con su persona en la propia fila.
 */
@Injectable()
export class CasosInventario {
  constructor(
    @Inject(BaseDatos) private readonly db: Consultable & Pick<BaseDatos, 'transaccion'>,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
  ) {}

  private async auditar(contexto: Contexto, cuentaId: string, accion: string, recurso: string, recursoId: string | null, antes: Record<string, unknown> | null, despues: Record<string, unknown> | null) {
    await this.auditor.registrar({ cuentaId, actorId: contexto.actor.id, accion, recurso, recursoId, antes, despues, solicitudId: contexto.solicitudId });
  }

  //*********************************************************//
  //****  Configuración y alertas                          ****//
  //*********************************************************//

  private async diasAviso(db: Consultable, cuentaId: string): Promise<number> {
    const r = await db.query(`SELECT dias_aviso_vencimiento FROM inventario_configuracion WHERE cuenta_id = $1`, [cuentaId]);
    return r.rows[0]?.dias_aviso_vencimiento ?? DIAS_AVISO_VENCIMIENTO_POR_DEFECTO;
  }

  async guardarConfiguracion(contexto: Contexto, cuerpo: unknown): Promise<{ diasAvisoVencimiento: number }> {
    const cuentaId = exigirCuenta(contexto);
    const v = validarDiasAviso(cuerpo);
    if (!v.valor) throw new ErrorValidacion('Revisa los días de aviso.', v.detalles);
    const antes = await this.diasAviso(this.db, cuentaId);
    await this.db.query(
      `INSERT INTO inventario_configuracion (cuenta_id, dias_aviso_vencimiento, actualizado_por, actualizado_en) VALUES ($1, $2, $3, now())
       ON CONFLICT (cuenta_id) DO UPDATE SET dias_aviso_vencimiento = EXCLUDED.dias_aviso_vencimiento, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`,
      [cuentaId, v.valor.diasAvisoVencimiento, contexto.actor.id],
    );
    await this.auditar(contexto, cuentaId, 'inventario:configuracion', 'inventario_configuracion', null, { diasAvisoVencimiento: antes }, v.valor);
    return v.valor;
  }

  /** Las alertas: productos activos bajo su mínimo y lotes con existencias vencidos o por vencer. */
  async resumen(contexto: Contexto, hoy: string = fechaBogota()): Promise<ResumenInventario> {
    const cuentaId = exigirCuenta(contexto);
    const dias = await this.diasAviso(this.db, cuentaId);
    const bajo = await this.db.query(
      `WITH e AS (${EXISTENCIAS})
       SELECT p.id, p.nombre, p.unidad, p.stock_minimo, coalesce(sum(e.cantidad), 0)::int AS existencias
         FROM inventario_productos p LEFT JOIN e ON e.producto_id = p.id
        WHERE p.cuenta_id = $1 AND p.activo AND p.stock_minimo > 0
        GROUP BY p.id
       HAVING coalesce(sum(e.cantidad), 0) < p.stock_minimo
        ORDER BY lower(p.nombre)`,
      [cuentaId],
    );
    const limite = new Date(Date.parse(`${hoy}T00:00:00Z`) + dias * 86400000).toISOString().slice(0, 10);
    const vencen = await this.db.query(
      `WITH e AS (${EXISTENCIAS})
       SELECT p.id AS producto_id, p.nombre AS producto, l.id AS lote_id, l.codigo AS lote, l.vence::text AS vence, b.nombre AS bodega, e.cantidad
         FROM e
         JOIN inventario_lotes l ON l.id = e.lote_id
         JOIN inventario_productos p ON p.id = e.producto_id
         JOIN inventario_bodegas b ON b.id = e.bodega_id
        WHERE e.cantidad > 0 AND l.vence IS NOT NULL AND l.vence <= $2::date
        ORDER BY l.vence, lower(p.nombre), lower(b.nombre)`,
      [cuentaId, limite],
    );
    return {
      diasAvisoVencimiento: dias,
      bajoMinimo: bajo.rows.map(f => ({ productoId: f.id, producto: f.nombre, unidad: f.unidad, existencias: f.existencias, stockMinimo: f.stock_minimo })),
      porVencer: vencen.rows.map(f => {
        const d = diasParaVencer(f.vence, hoy);
        return { productoId: f.producto_id, producto: f.producto, loteId: f.lote_id, lote: f.lote, vence: f.vence, dias: d, bodega: f.bodega, cantidad: f.cantidad, vencido: d < 0 };
      }),
    };
  }

  //*********************************************************//
  //****  Productos                                        ****//
  //*********************************************************//

  async listarProductos(contexto: Contexto, filtros: { buscar?: unknown; tipo?: unknown; inactivos?: unknown } = {}): Promise<ProductoVista[]> {
    const cuentaId = exigirCuenta(contexto);
    const buscar = typeof filtros.buscar === 'string' ? filtros.buscar.trim().toLowerCase().slice(0, 80) : '';
    const tipo = typeof filtros.tipo === 'string' && (TIPOS_PRODUCTO as readonly string[]).includes(filtros.tipo) ? filtros.tipo : null;
    const conInactivos = filtros.inactivos === 'si' || filtros.inactivos === true;
    const r = await this.db.query(
      `WITH e AS (${EXISTENCIAS})
       SELECT ${COLUMNAS_PRODUCTO}, coalesce((SELECT sum(e.cantidad) FROM e WHERE e.producto_id = p.id), 0)::int AS existencias
         FROM inventario_productos p
        WHERE p.cuenta_id = $1
          AND ($2 = '' OR lower(p.nombre) LIKE '%' || $2 || '%' OR lower(p.casa_comercial) LIKE '%' || $2 || '%' OR p.codigo_barras = $2)
          AND ($3::text IS NULL OR p.tipo = $3)
          AND ($4 OR p.activo)
        ORDER BY lower(p.nombre)
        LIMIT 500`,
      [cuentaId, buscar, tipo, conInactivos],
    );
    return r.rows.map(aProducto);
  }

  private async producto(db: Consultable, cuentaId: string, id: string): Promise<ProductoVista> {
    if (!esUuid(id)) throw new ErrorNoEncontrado('No encontramos ese producto.');
    const r = await db.query(
      `WITH e AS (${EXISTENCIAS})
       SELECT ${COLUMNAS_PRODUCTO}, coalesce((SELECT sum(e.cantidad) FROM e WHERE e.producto_id = p.id), 0)::int AS existencias
         FROM inventario_productos p WHERE p.cuenta_id = $1 AND p.id = $2`,
      [cuentaId, id],
    );
    if (!r.rows[0]) throw new ErrorNoEncontrado('No encontramos ese producto.');
    return aProducto(r.rows[0]);
  }

  /** El producto de un código de barras (lo que manda el lector). 404 si no existe: el panel ofrece crearlo. */
  async productoPorCodigo(contexto: Contexto, codigo: string): Promise<ProductoVista> {
    const cuentaId = exigirCuenta(contexto);
    const limpio = limpiarCodigoBarras(codigo);
    if (!limpio) throw new ErrorNoEncontrado('Ese código no corresponde a ningún producto.');
    const r = await this.db.query(`SELECT id FROM inventario_productos WHERE cuenta_id = $1 AND codigo_barras = $2`, [cuentaId, limpio]);
    if (!r.rows[0]) throw new ErrorNoEncontrado('Ese código no corresponde a ningún producto.');
    return this.producto(this.db, cuentaId, r.rows[0].id);
  }

  private async conflictoCodigo(cuentaId: string, codigo: string | null, salvo: string | null): Promise<void> {
    if (!codigo) return;
    const r = await this.db.query(`SELECT nombre FROM inventario_productos WHERE cuenta_id = $1 AND codigo_barras = $2 AND ($3::uuid IS NULL OR id <> $3)`, [cuentaId, codigo, salvo]);
    if (r.rows[0]) throw new ErrorConflicto(`Ese código de barras ya es de «${r.rows[0].nombre}».`, [{ campo: 'codigoBarras', mensaje: `Ya es de «${r.rows[0].nombre}».` }]);
  }

  async crearProducto(contexto: Contexto, cuerpo: unknown): Promise<ProductoVista> {
    const cuentaId = exigirCuenta(contexto);
    const v = validarProducto(cuerpo);
    if (!v.valor) throw new ErrorValidacion('Revisa los datos del producto.', v.detalles);
    const p = v.valor;
    await this.conflictoCodigo(cuentaId, p.codigoBarras, null);
    let id: string;
    try {
      const r = await this.db.query(
        `INSERT INTO inventario_productos (cuenta_id, tipo, nombre, casa_comercial, presentacion, unidad, unidades_por_presentacion, codigo_barras, registro_sanitario, requiere_frio, stock_minimo, activo, creado_por)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [cuentaId, p.tipo, p.nombre, p.casaComercial, p.presentacion, p.unidad, p.unidadesPorPresentacion, p.codigoBarras, p.registroSanitario, p.requiereFrio, p.stockMinimo, p.activo, contexto.actor.id],
      );
      id = r.rows[0].id;
    } catch (e) {
      if (esUnicoRepetido(e)) throw new ErrorConflicto('Ese código de barras ya es de otro producto.', [{ campo: 'codigoBarras', mensaje: 'Ya es de otro producto.' }]);
      throw e;
    }
    await this.auditar(contexto, cuentaId, 'inventario:producto-creado', 'inventario_producto', id, null, productoParaAuditoria(p));
    return this.producto(this.db, cuentaId, id);
  }

  async editarProducto(contexto: Contexto, id: string, cuerpo: unknown): Promise<ProductoVista> {
    const cuentaId = exigirCuenta(contexto);
    const antes = await this.producto(this.db, cuentaId, id);
    const v = validarProducto(cuerpo);
    if (!v.valor) throw new ErrorValidacion('Revisa los datos del producto.', v.detalles);
    const p = v.valor;
    if (grupoDeTipo(p.tipo) !== grupoDeTipo(antes.tipo) && antes.existencias !== 0) {
      throw new ErrorReglaNegocio('Este producto tiene existencias en bodegas de su grupo: no se puede pasar de insumo a producto con registro o de uso controlado, ni al revés.', [{ campo: 'tipo', mensaje: 'Tiene existencias.' }]);
    }
    await this.conflictoCodigo(cuentaId, p.codigoBarras, id);
    try {
      await this.db.query(
        `UPDATE inventario_productos SET tipo = $3, nombre = $4, casa_comercial = $5, presentacion = $6, unidad = $7, unidades_por_presentacion = $8, codigo_barras = $9,
                registro_sanitario = $10, requiere_frio = $11, stock_minimo = $12, activo = $13, actualizado_en = now()
          WHERE cuenta_id = $1 AND id = $2`,
        [cuentaId, id, p.tipo, p.nombre, p.casaComercial, p.presentacion, p.unidad, p.unidadesPorPresentacion, p.codigoBarras, p.registroSanitario, p.requiereFrio, p.stockMinimo, p.activo],
      );
    } catch (e) {
      if (esUnicoRepetido(e)) throw new ErrorConflicto('Ese código de barras ya es de otro producto.', [{ campo: 'codigoBarras', mensaje: 'Ya es de otro producto.' }]);
      throw e;
    }
    await this.auditar(contexto, cuentaId, 'inventario:producto-editado', 'inventario_producto', id, productoParaAuditoria(antes), productoParaAuditoria(p));
    return this.producto(this.db, cuentaId, id);
  }

  /** Los lotes de un producto, con sus existencias totales (para elegir el lote al contar o al ajustar). */
  async lotesDeProducto(contexto: Contexto, productoId: string, hoy: string = fechaBogota()) {
    const cuentaId = exigirCuenta(contexto);
    await this.producto(this.db, cuentaId, productoId);
    const dias = await this.diasAviso(this.db, cuentaId);
    const r = await this.db.query(
      `WITH e AS (${EXISTENCIAS})
       SELECT l.id, l.codigo, l.vence::text AS vence, coalesce((SELECT sum(e.cantidad) FROM e WHERE e.lote_id = l.id), 0)::int AS cantidad
         FROM inventario_lotes l WHERE l.cuenta_id = $1 AND l.producto_id = $2
        ORDER BY l.vence NULLS LAST, l.codigo`,
      [cuentaId, productoId],
    );
    return r.rows.map(f => ({ id: f.id as string, lote: f.codigo as string, vence: f.vence as string | null, cantidad: f.cantidad as number, estado: estadoVencimiento(f.vence, hoy, dias) }));
  }

  //*********************************************************//
  //****  Bodegas                                          ****//
  //*********************************************************//

  async listarBodegas(contexto: Contexto): Promise<BodegaVista[]> {
    const cuentaId = exigirCuenta(contexto);
    const r = await this.db.query(
      `WITH e AS (${EXISTENCIAS})
       SELECT b.id, b.nombre, b.tipo, b.grupo, b.activa, coalesce((SELECT sum(e.cantidad) FROM e WHERE e.bodega_id = b.id), 0)::int AS unidades
         FROM inventario_bodegas b WHERE b.cuenta_id = $1
        ORDER BY b.activa DESC, array_position(ARRAY['principal','secundaria','consultorio'], b.tipo), lower(b.nombre)`,
      [cuentaId],
    );
    return r.rows.map(aBodega);
  }

  private async bodega(db: Consultable, cuentaId: string, id: string): Promise<BodegaVista> {
    if (!esUuid(id)) throw new ErrorNoEncontrado('No encontramos esa bodega.');
    const r = await db.query(
      `WITH e AS (${EXISTENCIAS})
       SELECT b.id, b.nombre, b.tipo, b.grupo, b.activa, coalesce((SELECT sum(e.cantidad) FROM e WHERE e.bodega_id = b.id), 0)::int AS unidades
         FROM inventario_bodegas b WHERE b.cuenta_id = $1 AND b.id = $2`,
      [cuentaId, id],
    );
    if (!r.rows[0]) throw new ErrorNoEncontrado('No encontramos esa bodega.');
    return aBodega(r.rows[0]);
  }

  async crearBodega(contexto: Contexto, cuerpo: unknown): Promise<BodegaVista> {
    const cuentaId = exigirCuenta(contexto);
    const v = validarBodega(cuerpo);
    if (!v.valor) throw new ErrorValidacion('Revisa los datos de la bodega.', v.detalles);
    const b = v.valor;
    let id: string;
    try {
      const r = await this.db.query(`INSERT INTO inventario_bodegas (cuenta_id, nombre, tipo, grupo, activa) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [cuentaId, b.nombre, b.tipo, b.grupo, b.activa]);
      id = r.rows[0].id;
    } catch (e) {
      if (esUnicoRepetido(e)) throw new ErrorConflicto('Ya hay una bodega con ese nombre.', [{ campo: 'nombre', mensaje: 'Ya existe.' }]);
      throw e;
    }
    await this.auditar(contexto, cuentaId, 'inventario:bodega-creada', 'inventario_bodega', id, null, { bodega: b.nombre, tipo: b.tipo, grupo: b.grupo, activa: b.activa });
    return this.bodega(this.db, cuentaId, id);
  }

  async editarBodega(contexto: Contexto, id: string, cuerpo: unknown): Promise<BodegaVista> {
    const cuentaId = exigirCuenta(contexto);
    const antes = await this.bodega(this.db, cuentaId, id);
    const v = validarBodega(cuerpo);
    if (!v.valor) throw new ErrorValidacion('Revisa los datos de la bodega.', v.detalles);
    const b: EntradaBodega = v.valor;
    if (!b.activa && antes.unidades !== 0) {
      throw new ErrorReglaNegocio('La bodega todavía tiene existencias. Trasládalas o regístralas como salida antes de desactivarla.', [{ campo: 'activa', mensaje: 'Tiene existencias.' }]);
    }
    if (b.grupo && b.grupo !== antes.grupo) {
      const otro = await this.db.query(
        `WITH e AS (${EXISTENCIAS})
         SELECT p.nombre FROM e JOIN inventario_productos p ON p.id = e.producto_id WHERE e.bodega_id = $2 AND e.cantidad <> 0 AND
                CASE WHEN p.tipo = 'insumo' THEN 'insumos' ELSE 'productos_registrados' END <> $3 LIMIT 1`,
        [cuentaId, id, b.grupo],
      );
      if (otro.rows[0]) {
        throw new ErrorReglaNegocio(`La bodega guarda «${otro.rows[0].nombre}», que no es de ${NOMBRE_GRUPO_INVENTARIO[b.grupo].toLowerCase()}. Trasládalo antes de cambiar lo que guarda.`, [{ campo: 'grupo', mensaje: 'Tiene productos del otro grupo.' }]);
      }
    }
    try {
      await this.db.query(`UPDATE inventario_bodegas SET nombre = $3, tipo = $4, grupo = $5, activa = $6, actualizado_en = now() WHERE cuenta_id = $1 AND id = $2`, [cuentaId, id, b.nombre, b.tipo, b.grupo, b.activa]);
    } catch (e) {
      if (esUnicoRepetido(e)) throw new ErrorConflicto('Ya hay una bodega con ese nombre.', [{ campo: 'nombre', mensaje: 'Ya existe.' }]);
      throw e;
    }
    await this.auditar(contexto, cuentaId, 'inventario:bodega-editada', 'inventario_bodega', id, { bodega: antes.nombre, tipo: antes.tipo, grupo: antes.grupo, activa: antes.activa }, { bodega: b.nombre, tipo: b.tipo, grupo: b.grupo, activa: b.activa });
    return this.bodega(this.db, cuentaId, id);
  }

  //*********************************************************//
  //****  Existencias y movimientos                        ****//
  //*********************************************************//

  async existencias(contexto: Contexto, filtros: { bodegaId?: unknown; productoId?: unknown } = {}, hoy: string = fechaBogota()): Promise<ExistenciaVista[]> {
    const cuentaId = exigirCuenta(contexto);
    const bodegaId = esUuid(filtros.bodegaId) ? filtros.bodegaId : null;
    const productoId = esUuid(filtros.productoId) ? filtros.productoId : null;
    const dias = await this.diasAviso(this.db, cuentaId);
    const r = await this.db.query(
      `WITH e AS (${EXISTENCIAS})
       SELECT e.producto_id, p.nombre AS producto, p.tipo, p.unidad, e.bodega_id, b.nombre AS bodega, e.lote_id, l.codigo AS lote, l.vence::text AS vence, e.cantidad
         FROM e
         JOIN inventario_productos p ON p.id = e.producto_id
         JOIN inventario_bodegas b ON b.id = e.bodega_id
         JOIN inventario_lotes l ON l.id = e.lote_id
        WHERE ($2::uuid IS NULL OR e.bodega_id = $2) AND ($3::uuid IS NULL OR e.producto_id = $3)
        ORDER BY lower(p.nombre), lower(b.nombre), l.vence NULLS LAST, l.codigo`,
      [cuentaId, bodegaId, productoId],
    );
    return r.rows.map(f => ({
      productoId: f.producto_id,
      producto: f.producto,
      tipo: f.tipo,
      unidad: f.unidad,
      bodegaId: f.bodega_id,
      bodega: f.bodega,
      loteId: f.lote_id,
      lote: f.lote,
      vence: f.vence,
      estado: estadoVencimiento(f.vence, hoy, dias),
      cantidad: f.cantidad,
    }));
  }

  async movimientos(contexto: Contexto, filtros: { bodegaId?: unknown; productoId?: unknown; tipo?: unknown; limite?: unknown } = {}): Promise<MovimientoVista[]> {
    const cuentaId = exigirCuenta(contexto);
    const bodegaId = esUuid(filtros.bodegaId) ? filtros.bodegaId : null;
    const productoId = esUuid(filtros.productoId) ? filtros.productoId : null;
    const tipo = typeof filtros.tipo === 'string' && (TIPOS_MOVIMIENTO as readonly string[]).includes(filtros.tipo) ? filtros.tipo : null;
    const limite = Math.min(Math.max(Number(filtros.limite) || 100, 1), 300);
    const r = await this.db.query(
      `${SELECT_MOVIMIENTO}
        WHERE m.cuenta_id = $1 AND ($2::uuid IS NULL OR m.bodega_origen_id = $2 OR m.bodega_destino_id = $2)
          AND ($3::uuid IS NULL OR m.producto_id = $3) AND ($4::text IS NULL OR m.tipo = $4)
        ORDER BY m.creado_en DESC, m.id
        LIMIT $5`,
      [cuentaId, bodegaId, productoId, tipo, limite],
    );
    return r.rows.map(aMovimiento);
  }

  /** Las unidades de ese lote en esa bodega, con el lote bloqueado hasta el final de la transacción. */
  private async enBodega(db: Consultable, cuentaId: string, loteId: string, bodegaId: string): Promise<number> {
    await db.query(`SELECT id FROM inventario_lotes WHERE id = $1 FOR UPDATE`, [loteId]);
    const r = await db.query(
      `SELECT coalesce(sum(CASE WHEN bodega_destino_id = $3 THEN cantidad ELSE 0 END) - sum(CASE WHEN bodega_origen_id = $3 THEN cantidad ELSE 0 END), 0)::int AS n
         FROM inventario_movimientos WHERE cuenta_id = $1 AND lote_id = $2 AND (bodega_destino_id = $3 OR bodega_origen_id = $3)`,
      [cuentaId, loteId, bodegaId],
    );
    return r.rows[0]?.n ?? 0;
  }

  private async insertar(db: Consultable, cuentaId: string, usuarioId: string, m: NuevoMovimiento): Promise<string> {
    const r = await db.query(
      `INSERT INTO inventario_movimientos (cuenta_id, tipo, producto_id, lote_id, bodega_origen_id, bodega_destino_id, cantidad, motivo, referencia, proveedor, sin_costo, nota, arqueo_id, usuario_id, aprobado_por)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
      [cuentaId, m.tipo, m.productoId, m.loteId, m.origen, m.destino, m.cantidad, m.motivo ?? null, m.referencia ?? null, m.proveedor ?? null, m.sinCosto ?? false, m.nota ?? null, m.arqueoId ?? null, usuarioId, m.aprobadoPor ?? null],
    );
    return r.rows[0].id;
  }

  private async lote(db: Consultable, cuentaId: string, loteId: string, productoId: string): Promise<FilaLote> {
    const r = await db.query(`SELECT id, producto_id, codigo, vence::text AS vence FROM inventario_lotes WHERE cuenta_id = $1 AND id = $2`, [cuentaId, loteId]);
    const l = r.rows[0] as FilaLote | undefined;
    if (!l || l.producto_id !== productoId) throw new ErrorValidacion('Ese lote no es de este producto.', [{ campo: 'loteId', mensaje: 'Elige un lote del producto.' }]);
    return l;
  }

  private exigirBodegaUtil(b: BodegaVista, tipo: TipoProducto, campo: string): void {
    if (!b.activa) throw new ErrorReglaNegocio(`La bodega «${b.nombre}» está desactivada.`, [{ campo, mensaje: 'Está desactivada.' }]);
    if (!bodegaAdmite(b.grupo, tipo)) {
      throw new ErrorReglaNegocio(`«${b.nombre}» guarda solo ${NOMBRE_GRUPO_INVENTARIO[b.grupo!].toLowerCase()}: no se mezclan productos con registro o de uso controlado con insumos.`, [{ campo, mensaje: 'No admite este producto.' }]);
    }
  }

  /** Entrada, salida o traslado. Las existencias nunca quedan negativas. */
  async registrarMovimiento(contexto: Contexto, cuerpo: unknown, hoy: string = fechaBogota()): Promise<MovimientoVista> {
    const cuentaId = exigirCuenta(contexto);
    const v = validarMovimiento(cuerpo, hoy);
    if (!v.valor) throw new ErrorValidacion('Revisa el movimiento.', v.detalles);
    const m = v.valor;
    const id = await this.db.transaccion(async tx => {
      const db = tx as unknown as Consultable;
      const producto = await this.producto(db, cuentaId, m.productoId);
      if (m.tipo === 'entrada') {
        if (!producto.activo) throw new ErrorReglaNegocio('Este producto está desactivado. Actívalo antes de registrar una entrada.', [{ campo: 'productoId', mensaje: 'Está desactivado.' }]);
        const destino = await this.bodega(db, cuentaId, m.bodegaDestinoId!);
        this.exigirBodegaUtil(destino, producto.tipo, 'bodegaDestinoId');
        if (exigeLote(producto.tipo)) {
          const faltan = [
            ...(m.lote ? [] : [{ campo: 'lote', mensaje: 'Escribe el lote.' }]),
            ...(m.vence ? [] : [{ campo: 'vence', mensaje: 'Escribe la fecha de vencimiento.' }]),
          ];
          if (faltan.length) throw new ErrorValidacion('Los productos con registro y los de uso controlado entran con lote y fecha de vencimiento.', faltan);
        }
        const codigo = m.lote ?? '';
        await db.query(`INSERT INTO inventario_lotes (cuenta_id, producto_id, codigo, vence) VALUES ($1,$2,$3,$4) ON CONFLICT (producto_id, codigo) DO NOTHING`, [cuentaId, producto.id, codigo, m.vence]);
        const l = (await db.query(`SELECT id, producto_id, codigo, vence::text AS vence FROM inventario_lotes WHERE producto_id = $1 AND codigo = $2`, [producto.id, codigo])).rows[0] as FilaLote;
        if (m.vence && l.vence && l.vence !== m.vence) {
          throw new ErrorReglaNegocio(`El lote ${codigo} ya está registrado con vencimiento ${l.vence}. Revisa la fecha.`, [{ campo: 'vence', mensaje: `Este lote vence el ${l.vence}.` }]);
        }
        if (m.vence && !l.vence) await db.query(`UPDATE inventario_lotes SET vence = $2 WHERE id = $1`, [l.id, m.vence]);
        return this.insertar(db, cuentaId, contexto.actor.id, { tipo: 'entrada', productoId: producto.id, loteId: l.id, origen: null, destino: destino.id, cantidad: m.cantidad, proveedor: m.proveedor, sinCosto: m.sinCosto, nota: m.nota });
      }
      const l = await this.lote(db, cuentaId, m.loteId!, producto.id);
      const origen = await this.bodega(db, cuentaId, m.bodegaOrigenId!);
      let destino: BodegaVista | null = null;
      if (m.tipo === 'traslado') {
        destino = await this.bodega(db, cuentaId, m.bodegaDestinoId!);
        this.exigirBodegaUtil(destino, producto.tipo, 'bodegaDestinoId');
      }
      if (m.tipo === 'salida' && m.motivo === 'cliente' && l.vence && estadoVencimiento(l.vence, hoy, 0) === 'vencido') {
        throw new ErrorReglaNegocio(`El lote ${l.codigo || 'sin lote'} venció el ${l.vence}: no se usa en clientes. Regístralo como salida por vencido.`, [{ campo: 'motivo', mensaje: 'El lote está vencido.' }]);
      }
      const hay = await this.enBodega(db, cuentaId, l.id, origen.id);
      if (m.cantidad > hay) {
        throw new ErrorReglaNegocio(`En «${origen.nombre}» hay ${hay} ${producto.unidad} de ese lote. No alcanza para ${m.cantidad}.`, [{ campo: 'cantidad', mensaje: `Hay ${hay}.` }]);
      }
      return this.insertar(db, cuentaId, contexto.actor.id, {
        tipo: m.tipo,
        productoId: producto.id,
        loteId: l.id,
        origen: origen.id,
        destino: destino?.id ?? null,
        cantidad: m.cantidad,
        motivo: m.motivo,
        referencia: m.referencia,
        nota: m.nota,
      });
    });
    const vista = await this.movimiento(cuentaId, id);
    await this.auditar(contexto, cuentaId, `inventario:${vista.tipo}`, 'inventario_movimiento', id, null, this.movimientoParaAuditoria(vista));
    return vista;
  }

  /** Ajuste a mano (la ruta pide `inventario:aprobar-ajustes`): quien lo hace es quien lo aprueba. */
  async ajustar(contexto: Contexto, cuerpo: unknown): Promise<MovimientoVista> {
    const cuentaId = exigirCuenta(contexto);
    const v = validarAjuste(cuerpo);
    if (!v.valor) throw new ErrorValidacion('Revisa el ajuste.', v.detalles);
    const a = v.valor;
    const id = await this.db.transaccion(async tx => {
      const db = tx as unknown as Consultable;
      const producto = await this.producto(db, cuentaId, a.productoId);
      const l = await this.lote(db, cuentaId, a.loteId, producto.id);
      const bodega = await this.bodega(db, cuentaId, a.bodegaId);
      const hay = await this.enBodega(db, cuentaId, l.id, bodega.id);
      if (a.diferencia > 0) this.exigirBodegaUtil(bodega, producto.tipo, 'bodegaId');
      if (hay + a.diferencia < 0) throw new ErrorReglaNegocio(`En «${bodega.nombre}» hay ${hay} de ese lote: no se pueden restar ${-a.diferencia}.`, [{ campo: 'diferencia', mensaje: `Hay ${hay}.` }]);
      return this.insertar(db, cuentaId, contexto.actor.id, {
        tipo: 'ajuste',
        productoId: producto.id,
        loteId: l.id,
        origen: a.diferencia < 0 ? bodega.id : null,
        destino: a.diferencia > 0 ? bodega.id : null,
        cantidad: Math.abs(a.diferencia),
        nota: a.nota,
        aprobadoPor: contexto.actor.id,
      });
    });
    const vista = await this.movimiento(cuentaId, id);
    await this.auditar(contexto, cuentaId, 'inventario:ajuste', 'inventario_movimiento', id, null, this.movimientoParaAuditoria(vista));
    return vista;
  }

  private async movimiento(cuentaId: string, id: string): Promise<MovimientoVista> {
    const r = await this.db.query(`${SELECT_MOVIMIENTO} WHERE m.cuenta_id = $1 AND m.id = $2`, [cuentaId, id]);
    return aMovimiento(r.rows[0]);
  }

  private movimientoParaAuditoria(m: MovimientoVista): Record<string, unknown> {
    return { tipo: m.tipo, producto: m.producto, lote: m.lote, vence: m.vence, cantidad: m.cantidad, origen: m.origen, destino: m.destino, motivo: m.motivo, proveedor: m.proveedor, sinCosto: m.sinCosto, arqueoId: m.arqueoId };
  }

  //*********************************************************//
  //****  Arqueos                                          ****//
  //*********************************************************//

  async arqueos(contexto: Contexto): Promise<ArqueoResumen[]> {
    const cuentaId = exigirCuenta(contexto);
    const r = await this.db.query(`SELECT id FROM inventario_arqueos WHERE cuenta_id = $1 ORDER BY creado_en DESC LIMIT 50`, [cuentaId]);
    const salida: ArqueoResumen[] = [];
    for (const f of r.rows) {
      const { lineas, ...resto } = await this.arqueoVista(this.db, cuentaId, f.id);
      void lineas;
      salida.push(resto);
    }
    return salida;
  }

  async arqueo(contexto: Contexto, id: string): Promise<ArqueoVista> {
    return this.arqueoVista(this.db, exigirCuenta(contexto), id);
  }

  /**
   * El arqueo con sus líneas: cada lote con existencias en la bodega y cada lote contado. «Sistema» es lo que dice el
   * sistema ahora (abierto) o lo que decía al aprobarlo (aprobado: lo contado menos el ajuste que se hizo).
   */
  private async arqueoVista(db: Consultable, cuentaId: string, id: string): Promise<ArqueoVista> {
    if (!esUuid(id)) throw new ErrorNoEncontrado('No encontramos ese arqueo.');
    const a = (
      await db.query(
        `SELECT a.id, a.bodega_id, b.nombre AS bodega, a.estado, c.nombre_completo AS creado_por, a.creado_en, x.nombre_completo AS cerrado_por, a.cerrado_en
           FROM inventario_arqueos a JOIN inventario_bodegas b ON b.id = a.bodega_id
           LEFT JOIN usuarios c ON c.id = a.creado_por LEFT JOIN usuarios x ON x.id = a.cerrado_por
          WHERE a.cuenta_id = $1 AND a.id = $2`,
        [cuentaId, id],
      )
    ).rows[0];
    if (!a) throw new ErrorNoEncontrado('No encontramos ese arqueo.');
    const estado = a.estado as EstadoArqueo;
    const lineas = await db.query(
      `WITH e AS (${EXISTENCIAS}),
            sistema AS (SELECT lote_id, cantidad FROM e WHERE bodega_id = $2),
            ajustes AS (
              SELECT lote_id, sum(CASE WHEN bodega_destino_id IS NOT NULL THEN cantidad ELSE -cantidad END)::int AS d
                FROM inventario_movimientos WHERE cuenta_id = $1 AND arqueo_id = $3 GROUP BY lote_id),
            lotes AS (SELECT lote_id FROM sistema UNION SELECT lote_id FROM inventario_arqueo_conteos WHERE arqueo_id = $3)
       SELECT p.id AS producto_id, p.nombre AS producto, p.unidad, p.codigo_barras, l.id AS lote_id, l.codigo AS lote, l.vence::text AS vence,
              coalesce(s.cantidad, 0)::int AS sistema_hoy, c.contado, coalesce(aj.d, 0)::int AS ajustado
         FROM lotes x
         JOIN inventario_lotes l ON l.id = x.lote_id
         JOIN inventario_productos p ON p.id = l.producto_id
         LEFT JOIN sistema s ON s.lote_id = x.lote_id
         LEFT JOIN inventario_arqueo_conteos c ON c.arqueo_id = $3 AND c.lote_id = x.lote_id
         LEFT JOIN ajustes aj ON aj.lote_id = x.lote_id
        WHERE $4 = 'abierto' OR c.lote_id IS NOT NULL
        ORDER BY lower(p.nombre), l.vence NULLS LAST, l.codigo`,
      [cuentaId, a.bodega_id, id, estado],
    );
    const vistas = lineas.rows.map(f => {
      const contado = f.contado === null || f.contado === undefined ? null : Number(f.contado);
      const sistema = estado === 'aprobado' && contado !== null ? contado - f.ajustado : f.sistema_hoy;
      return {
        productoId: f.producto_id,
        producto: f.producto,
        unidad: f.unidad,
        codigoBarras: f.codigo_barras,
        loteId: f.lote_id,
        lote: f.lote,
        vence: f.vence,
        sistema,
        contado,
        diferencia: contado === null ? null : contado - sistema,
      };
    });
    return {
      id: a.id,
      bodegaId: a.bodega_id,
      bodega: a.bodega,
      estado,
      creadoPor: a.creado_por,
      creadoEn: new Date(a.creado_en).toISOString(),
      cerradoPor: a.cerrado_por,
      cerradoEn: a.cerrado_en ? new Date(a.cerrado_en).toISOString() : null,
      lineas: vistas,
      sinContar: vistas.filter(l => l.contado === null).length,
      conDiferencia: vistas.filter(l => l.diferencia !== null && l.diferencia !== 0).length,
    };
  }

  async abrirArqueo(contexto: Contexto, cuerpo: unknown): Promise<ArqueoVista> {
    const cuentaId = exigirCuenta(contexto);
    const bodegaId = (cuerpo as Record<string, unknown> | null)?.['bodegaId'];
    if (!esUuid(bodegaId)) throw new ErrorValidacion('Elige la bodega.', [{ campo: 'bodegaId', mensaje: 'Elige la bodega.' }]);
    const bodega = await this.bodega(this.db, cuentaId, bodegaId);
    if (!bodega.activa) throw new ErrorReglaNegocio(`La bodega «${bodega.nombre}» está desactivada.`);
    let id: string;
    try {
      id = (await this.db.query(`INSERT INTO inventario_arqueos (cuenta_id, bodega_id, creado_por) VALUES ($1,$2,$3) RETURNING id`, [cuentaId, bodega.id, contexto.actor.id])).rows[0].id;
    } catch (e) {
      if (esUnicoRepetido(e)) throw new ErrorConflicto(`Ya hay un arqueo en curso en «${bodega.nombre}». Termínalo o descártalo antes de abrir otro.`);
      throw e;
    }
    await this.auditar(contexto, cuentaId, 'inventario:arqueo-abierto', 'inventario_arqueo', id, null, { bodega: bodega.nombre });
    return this.arqueoVista(this.db, cuentaId, id);
  }

  private async arqueoAbierto(db: Consultable, cuentaId: string, id: string, bloquear = false) {
    if (!esUuid(id)) throw new ErrorNoEncontrado('No encontramos ese arqueo.');
    const r = await db.query(`SELECT id, bodega_id, estado FROM inventario_arqueos WHERE cuenta_id = $1 AND id = $2${bloquear ? ' FOR UPDATE' : ''}`, [cuentaId, id]);
    if (!r.rows[0]) throw new ErrorNoEncontrado('No encontramos ese arqueo.');
    if (r.rows[0].estado !== 'abierto') throw new ErrorReglaNegocio('Este arqueo ya se cerró.');
    return r.rows[0] as { id: string; bodega_id: string };
  }

  /** Lo contado de un lote (reemplaza lo anterior de ese lote en el arqueo). */
  async contar(contexto: Contexto, id: string, cuerpo: unknown): Promise<ArqueoVista> {
    const cuentaId = exigirCuenta(contexto);
    const v = validarConteo(cuerpo);
    if (!v.valor) throw new ErrorValidacion('Revisa el conteo.', v.detalles);
    await this.arqueoAbierto(this.db, cuentaId, id);
    const lote = await this.db.query(`SELECT l.id, l.codigo, p.nombre FROM inventario_lotes l JOIN inventario_productos p ON p.id = l.producto_id WHERE l.cuenta_id = $1 AND l.id = $2`, [cuentaId, v.valor.loteId]);
    if (!lote.rows[0]) throw new ErrorValidacion('No encontramos ese lote.', [{ campo: 'loteId', mensaje: 'Elige un lote.' }]);
    await this.db.query(
      `INSERT INTO inventario_arqueo_conteos (arqueo_id, lote_id, contado, contado_por) VALUES ($1,$2,$3,$4)
       ON CONFLICT (arqueo_id, lote_id) DO UPDATE SET contado = EXCLUDED.contado, contado_por = EXCLUDED.contado_por, contado_en = now()`,
      [id, v.valor.loteId, v.valor.contado, contexto.actor.id],
    );
    await this.auditar(contexto, cuentaId, 'inventario:arqueo-conteo', 'inventario_arqueo', id, null, { producto: lote.rows[0].nombre, lote: lote.rows[0].codigo, contado: v.valor.contado });
    return this.arqueoVista(this.db, cuentaId, id);
  }

  /**
   * Aprueba el arqueo (la ruta pide `inventario:aprobar-ajustes`): cada lote con existencias debe estar contado, y cada
   * diferencia se vuelve un ajuste con el arqueo, la persona que aprueba y la nota «Arqueo». Lo hace contra lo que dice
   * el sistema en el momento de aprobar.
   */
  async aprobarArqueo(contexto: Contexto, id: string): Promise<ArqueoVista> {
    const cuentaId = exigirCuenta(contexto);
    const ajustes = await this.db.transaccion(async tx => {
      const db = tx as unknown as Consultable;
      const a = await this.arqueoAbierto(db, cuentaId, id, true);
      const vista = await this.arqueoVista(db, cuentaId, id);
      if (vista.sinContar > 0) {
        throw new ErrorReglaNegocio(`Faltan ${vista.sinContar} ${vista.sinContar === 1 ? 'línea' : 'líneas'} por contar. Si no hay unidades de un lote, cuéntalo en 0.`);
      }
      let n = 0;
      for (const l of vista.lineas) {
        const sistema = await this.enBodega(db, cuentaId, l.loteId, a.bodega_id);
        const d = (l.contado ?? 0) - sistema;
        if (d === 0) continue;
        await this.insertar(db, cuentaId, contexto.actor.id, {
          tipo: 'ajuste',
          productoId: l.productoId,
          loteId: l.loteId,
          origen: d < 0 ? a.bodega_id : null,
          destino: d > 0 ? a.bodega_id : null,
          cantidad: Math.abs(d),
          nota: 'Arqueo',
          arqueoId: id,
          aprobadoPor: contexto.actor.id,
        });
        n += 1;
      }
      await db.query(`UPDATE inventario_arqueos SET estado = 'aprobado', cerrado_por = $2, cerrado_en = now() WHERE id = $1`, [id, contexto.actor.id]);
      return n;
    });
    const vista = await this.arqueoVista(this.db, cuentaId, id);
    await this.auditar(contexto, cuentaId, 'inventario:arqueo-aprobado', 'inventario_arqueo', id, null, { bodega: vista.bodega, ajustes, lineas: vista.lineas.length });
    return vista;
  }

  async descartarArqueo(contexto: Contexto, id: string): Promise<ArqueoVista> {
    const cuentaId = exigirCuenta(contexto);
    await this.arqueoAbierto(this.db, cuentaId, id);
    await this.db.query(`UPDATE inventario_arqueos SET estado = 'descartado', cerrado_por = $2, cerrado_en = now() WHERE id = $1`, [id, contexto.actor.id]);
    const vista = await this.arqueoVista(this.db, cuentaId, id);
    await this.auditar(contexto, cuentaId, 'inventario:arqueo-descartado', 'inventario_arqueo', id, null, { bodega: vista.bodega });
    return vista;
  }
}
