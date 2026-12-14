import { ZONA_HORARIA } from '../../nucleo/zona';
import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { esIdValido, validarNuevaOrden, type EjecutadosDiaVista, type EntradaOrden, type ItemEjecutadoVista } from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import {
  ErrorNoEncontrado,
  ErrorReglaNegocio,
  ErrorValidacion,
} from '../../nucleo/errores-http';
import { exigirCuenta, limiteDe } from '../exigir';
import { aCsv } from './csv';
// E-P4 (K-24): el protocolo del servicio se abre desde la marca del ítem.
import { Logger } from '@nestjs/common';
import { detenerPorItemDesmarcado, instanciarPorItemEjecutado } from '../protocolos/casos-protocolos';
import { p4Automatico } from '../protocolos/trabajos-protocolos';

/** Cursor de la lista de órdenes: el número de la última orden de la página, opaco para quien consume la API. */
export function cursorDeNumero(numero: number): string {
  return Buffer.from(`n:${numero}`, 'utf8').toString('base64url');
}

/** El número que trae el cursor, o `null` si no hay cursor. Un cursor mal formado es un 422. */
export function numeroDeCursor(valor: unknown): number | null {
  if (valor === undefined || valor === null || valor === '') return null;
  const plano = typeof valor === 'string' ? Buffer.from(valor, 'base64url').toString('utf8') : '';
  const numero = /^n:(\d{1,12})$/.exec(plano)?.[1];
  if (!numero) throw new ErrorValidacion('Cursor inválido.', [{ campo: 'cursor', mensaje: 'Cursor inválido.' }]);
  return Number(numero);
}

/** Zona del negocio: «hoy» es el día del negocio, no el del servidor. */
const ZONA = ZONA_HORARIA;

/** Tope de ítems de un día: un negocio no ejecuta miles; si pasa, se ve. */
const TOPE_EJECUTADOS_DIA = 2000;

export type EstadoOrden = 'borrador' | 'emitida' | 'ejecutada' | 'anulada';

export interface ItemOrdenVista {
  id: string;
  servicioId: string;
  descripcion: string;
  cantidad: number;
  /** Ausente para quien no puede ver valores. */
  precioUnitarioCop?: number;
  subtotalCop?: number;
  ejecutado: boolean;
  ejecutadoEn: string | null;
}

export interface OrdenVista {
  id: string;
  numero: number;
  clienteId: string;
  profesionalId: string | null;
  estado: EstadoOrden;
  emitidaEn: string | null;
  notas: string | null;
  items: ItemOrdenVista[];
  /** una orden de demostración (`es_demo`): el panel la marca «Demostración» y nunca abre un seguimiento. */
  esDemo: boolean;
  /** Totales solo para quien puede ver valores. */
  totalCop?: number;
  ejecutadoCop?: number;
  /** Lo que falta por hacer: total menos lo ejecutado. */
  pendienteCop?: number;
  /** Pagos unidos a la orden y validados por una persona. */
  pagadoCop?: number;
  /** Pagos unidos a la orden que esperan validación: no bajan el saldo todavía. */
  porValidarCop?: number;
  /** Lo que falta por cobrar: total menos lo pagado (nunca negativo). */
  saldoCop?: number;
  /** Lo pagado de más sobre el total: queda a favor del cliente. */
  aFavorCop?: number;
  creadoEn: string;
}

/** Lo pagado y lo que espera validación de una orden. */
export interface PagosDeOrden {
  pagado: number;
  porValidar: number;
}

/** Saldo por cobrar y lo que queda a favor, de un total y lo pagado validado. Pura. */
export function saldoDeOrden(totalCop: number, pagadoCop: number): { saldoCop: number; aFavorCop: number } {
  return { saldoCop: Math.max(totalCop - pagadoCop, 0), aFavorCop: Math.max(pagadoCop - totalCop, 0) };
}

interface FilaOrden {
  id: string;
  numero: number;
  cliente_id: string;
  profesional_id: string | null;
  estado: EstadoOrden;
  emitida_en: Date | null;
  notas: string | null;
  creado_en: Date;
  es_demo: boolean;
}

interface FilaItem {
  id: string;
  orden_id: string;
  servicio_id: string;
  descripcion: string;
  cantidad: number;
  precio_unitario_cop: number | null;
  ejecutado: boolean;
  ejecutado_en: Date | null;
}

/**
 * Órdenes de servicio.
 *
 * Dos reglas de la operación real gobiernan este módulo:
 *
 * 1. **La orden la arma quien tiene el módulo** (Auxiliar de aplicaciones y
 *    Gestión del negocio, 080) con el plan de tratamiento que dejó el
 *    profesional en la asesoría. El profesional no maneja precios
 * así que no tiene el módulo Órdenes: quien lo abre ve los
 *    importes. Los ítems nacen sin precio y lo toman al emitir.
 * 2. **Los precios se congelan al emitir**. Al pasar a `emitida` se
 *    copia el precio vigente del catálogo a cada ítem; si mañana suben los
 *    precios, lo cotizado no cambia.
 */
@Injectable()
export class CasosOrdenes {
  private readonly log = new Logger('CasosOrdenes');

  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
    private readonly cifrador: Cifrador,
  ) {}

  async listar(
    contexto: Contexto,
    estado?: unknown,
    limite?: unknown,
    cursorCrudo?: unknown,
  ): Promise<{ items: OrdenVista[]; siguienteCursor: string | null }> {
    const cuentaId = exigirCuenta(contexto);
    const tope = limiteDe(limite);
    const desdeNumero = numeroDeCursor(cursorCrudo);

    const parametros: unknown[] = [cuentaId];
    let filtro = '';
    if (desdeNumero !== null) {
      parametros.push(desdeNumero);
      filtro += ` AND numero < $${parametros.length}`;
    }
    if (typeof estado === 'string' && estado !== '') {
      parametros.push(estado);
      filtro += ` AND estado = $${parametros.length}`;
    }

    // De la más nueva a la más vieja por su número, que es el que lee el negocio. Sin las de demostración.
    const consulta = await this.db.query<FilaOrden>(
      `SELECT id, numero, cliente_id, profesional_id, estado, emitida_en, notas, creado_en, es_demo
       FROM ordenes_servicio WHERE cuenta_id = $1 AND NOT es_demo${filtro}
       ORDER BY numero DESC LIMIT ${tope + 1}`,
      parametros,
    );
    const hayMas = consulta.rows.length > tope;
    const pagina = hayMas ? consulta.rows.slice(0, tope) : consulta.rows;
    const ultima = pagina[pagina.length - 1];
    const siguienteCursor = hayMas && ultima ? cursorDeNumero(ultima.numero) : null;
    const items = await this.itemsDe(pagina.map(o => o.id));
    const pagos = await this.pagosDe(pagina.map(o => o.id));
    // Órdenes es un módulo entero (080): quien lo abre ve los valores (la auxiliar los asigna; el profesional
    // y recepción no tienen el módulo).
    return {
      items: pagina.map(orden => this.vista(orden, items.get(orden.id) ?? [], true, pagos.get(orden.id))),
      siguienteCursor,
    };
  }

  async obtener(contexto: Contexto, id: string): Promise<OrdenVista> {
    const cuentaId = exigirCuenta(contexto);
    const orden = await this.filaEnCuenta(cuentaId, id);
    const items = await this.itemsDe([id]);
    const pagos = await this.pagosDe([id]);
    return this.vista(orden, items.get(id) ?? [], true, pagos.get(id));
  }

  /**
   * Crea la orden en borrador con sus ítems, sin precios: los servicios
   * del plan de tratamiento que el cliente decide hacerse. El precio de cada
   * ítem se copia del catálogo al emitir.
   */
  async crear(contexto: Contexto, cuerpo: unknown): Promise<OrdenVista> {
    const cuentaId = exigirCuenta(contexto);
    const datos = this.leerNueva(cuerpo);

    const cliente = await this.db.query(
      `SELECT id FROM clientes WHERE id = $1 AND cuenta_id = $2`,
      [datos.clienteId, cuentaId],
    );
    if ((cliente.rowCount ?? 0) === 0) throw new ErrorNoEncontrado('No encontramos ese cliente.');
    // El profesional, si viene, también tiene que ser de esta cuenta.
    if (datos.profesionalId) {
      const profesional = await this.db.query(`SELECT id FROM profesionales WHERE id = $1 AND cuenta_id = $2`, [
        datos.profesionalId,
        cuentaId,
      ]);
      if ((profesional.rowCount ?? 0) === 0) throw new ErrorNoEncontrado('No encontramos ese profesional.');
    }

    const servicios = await this.db.query<{ id: string; nombre: string }>(
      `SELECT id, nombre FROM servicios WHERE cuenta_id = $1 AND id = ANY($2::uuid[])`,
      [cuentaId, datos.items.map(i => i.servicioId)],
    );
    if (servicios.rowCount !== new Set(datos.items.map(i => i.servicioId)).size) {
      throw new ErrorValidacion('Hay servicios que no existen en el catálogo.', [
        { campo: 'items', mensaje: 'Revisa los servicios seleccionados.' },
      ]);
    }
    const nombres = new Map(servicios.rows.map(p => [p.id, p.nombre]));

    const id = randomUUID();
    await this.db.transaccion(async clienteBd => {
      await clienteBd.query(
        `INSERT INTO ordenes_servicio (id, cuenta_id, cliente_id, profesional_id, estado, notas)
         VALUES ($1,$2,$3,$4,'borrador',$5)`,
        [id, cuentaId, datos.clienteId, datos.profesionalId, datos.notas],
      );
      for (const item of datos.items) {
        await clienteBd.query(
          `INSERT INTO items_orden (id, orden_id, servicio_id, descripcion, cantidad, precio_unitario_cop)
           VALUES ($1,$2,$3,$4,$5,NULL)`,
          [randomUUID(), id, item.servicioId, nombres.get(item.servicioId) ?? '', item.cantidad],
        );
      }
    });

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'orden_creada',
      recurso: 'orden',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      despues: { estado: 'borrador', items: datos.items.length },
    });
    return this.obtener(contexto, id);
  }

  /**
   * Emite la orden congelando los precios del catálogo.
   *
   * A partir de aquí los importes de esta orden no cambian, aunque el catálogo
   * suba mañana: es lo que se le cotizó al cliente ese día.
   */
  async emitir(contexto: Contexto, id: string): Promise<OrdenVista> {
    const cuentaId = exigirCuenta(contexto);
    const orden = await this.filaEnCuenta(cuentaId, id);
    if (orden.estado !== 'borrador') {
      throw new ErrorReglaNegocio('Solo se emite una orden en borrador.');
    }

    const items = await this.db.query<FilaItem>(
      `SELECT id, orden_id, servicio_id, descripcion, cantidad, precio_unitario_cop, ejecutado, ejecutado_en
       FROM items_orden WHERE orden_id = $1`,
      [id],
    );
    if (items.rowCount === 0) throw new ErrorReglaNegocio('La orden no tiene ítems.');

    const precios = await this.db.query<{ id: string; precio_referencia_cop: number }>(
      `SELECT id, precio_referencia_cop FROM servicios WHERE cuenta_id = $1 AND id = ANY($2::uuid[])`,
      [cuentaId, items.rows.map(i => i.servicio_id)],
    );
    const porServicio = new Map(precios.rows.map(p => [p.id, p.precio_referencia_cop]));

    await this.db.transaccion(async clienteBd => {
      for (const item of items.rows) {
        // Se copia el precio vigente ahora: eso es «congelar».
        const precio = porServicio.get(item.servicio_id) ?? 0;
        await clienteBd.query(`UPDATE items_orden SET precio_unitario_cop = $2 WHERE id = $1`, [item.id, precio]);
      }
      await clienteBd.query(
        `UPDATE ordenes_servicio SET estado = 'emitida', emitida_en = now(), emitida_por = $2 WHERE id = $1`,
        [id, contexto.actor.id],
      );
    });

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'orden_emitida',
      recurso: 'orden',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      antes: { estado: 'borrador' },
      despues: { estado: 'emitida', itemsConPrecio: items.rowCount },
    });
    return this.obtener(contexto, id);
  }

  /**
   * Borra una orden que sigue en borrador, con sus ítems. Una orden emitida no se borra: ya se le cotizó al cliente
   * y puede tener pagos. Queda en la auditoría con su número, el cliente y lo que tenía.
   */
  async borrarBorrador(contexto: Contexto, id: string): Promise<{ borrada: true }> {
    const cuentaId = exigirCuenta(contexto);
    const orden = await this.filaEnCuenta(cuentaId, id);
    if (orden.estado !== 'borrador') {
      throw new ErrorReglaNegocio('Solo se borra una orden en borrador. Una orden emitida ya se le cotizó al cliente.');
    }
    const items = (await this.itemsDe([id])).get(id) ?? [];
    await this.db.query(`DELETE FROM ordenes_servicio WHERE id = $1 AND cuenta_id = $2 AND estado = 'borrador'`, [id, cuentaId]);
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'orden_borrada',
      recurso: 'orden',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      antes: {
        numero: orden.numero,
        clienteId: orden.cliente_id,
        estado: 'borrador',
        items: items.map(i => ({ servicio: i.descripcion, cantidad: i.cantidad })),
      },
    });
    return { borrada: true };
  }

  /**
   * Marca un ítem como ejecutado. Es la señal que dispara los seguimientos y
   * los controles por protocolo: con `CRM_P4_AUTOMATICO`
   * encendido, marcar abre el protocolo del servicio y desmarcar lo
   * detiene (ver `protocoloDesdeMarca`).
   *
   * Volver a marcar lo que ya está marcado no hace nada: si reescribiera
   * `ejecutado_en` y `ejecutado_por`, el ítem cambiaría de día y de
   * responsable, y el total de un día que gerencia ya cerró cambiaría
   * por debajo. Tampoco vuelve a abrir el protocolo.
   */
  async marcarItem(contexto: Contexto, ordenId: string, itemId: string, ejecutado: boolean): Promise<OrdenVista> {
    const cuentaId = exigirCuenta(contexto);
    const orden = await this.filaEnCuenta(cuentaId, ordenId);
    if (orden.estado === 'borrador') {
      throw new ErrorReglaNegocio('Emite la orden antes de marcar ítems ejecutados.');
    }
    if (orden.estado === 'anulada') throw new ErrorReglaNegocio('La orden está anulada.');
    if (!esIdValido(itemId)) throw new ErrorNoEncontrado('No encontramos ese ítem.');

    const resultado = await this.db.query(
      `UPDATE items_orden
       SET ejecutado = $3,
           ejecutado_en = CASE WHEN $3 THEN now() ELSE NULL END,
           ejecutado_por = CASE WHEN $3 THEN $4::uuid ELSE NULL END
       WHERE id = $1 AND orden_id = $2 AND ejecutado IS DISTINCT FROM $3`,
      [itemId, ordenId, ejecutado, contexto.actor.id],
    );
    if ((resultado.rowCount ?? 0) === 0) {
      const existe = await this.db.query(`SELECT id FROM items_orden WHERE id = $1 AND orden_id = $2`, [itemId, ordenId]);
      if ((existe.rowCount ?? 0) === 0) throw new ErrorNoEncontrado('No encontramos ese ítem.');
      // Ya estaba así: se responde sin cambios y sin nada que auditar.
      return this.obtener(contexto, ordenId);
    }

    // Con todos los ítems ejecutados, la orden queda cumplida.
    const pendientes = await this.db.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM items_orden WHERE orden_id = $1 AND NOT ejecutado`,
      [ordenId],
    );
    const nuevoEstado = Number(pendientes.rows[0]?.total ?? 0) === 0 ? 'ejecutada' : 'emitida';
    await this.db.query(`UPDATE ordenes_servicio SET estado = $2 WHERE id = $1 AND estado <> 'anulada'`, [
      ordenId,
      nuevoEstado,
    ]);

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: ejecutado ? 'item_ejecutado' : 'item_desmarcado',
      recurso: 'orden',
      recursoId: ordenId,
      solicitudId: contexto.solicitudId,
      despues: { itemId, ejecutado, estadoOrden: nuevoEstado },
    });
    // E-P4 (K-24).: una orden de demostración nunca abre ni detiene un seguimiento.
    if (p4Automatico() && !orden.es_demo) await this.protocoloDesdeMarca(contexto, cuentaId, ordenId, itemId, ejecutado);
    return this.obtener(contexto, ordenId);
  }

  /**
   * E-P4 (K-24): abre o detiene el protocolo del servicio del
   * ítem. Nunca deshace la marca: lo marcado es lo que se le hizo al cliente
   * y lo que gerencia cruza con los ingresos. Si el protocolo falla, el
   * fallo queda en auditoría (`protocolo_fallo_automatico`): al marcar, la
   * vuelta horaria de `trabajos-protocolos.ts` abre lo que faltó; al
   * desmarcar, lo detiene una persona (la vuelta no cancela tareas por su
   * cuenta).
   */
  private async protocoloDesdeMarca(
    contexto: Contexto,
    cuentaId: string,
    ordenId: string,
    itemId: string,
    ejecutado: boolean,
  ): Promise<void> {
    const entrada = { cuentaId, itemId, actorId: contexto.actor.id, solicitudId: contexto.solicitudId };
    try {
      if (ejecutado) {
        await instanciarPorItemEjecutado(this.db, this.auditor, { ...entrada, origen: 'item_ejecutado' });
      } else {
        await detenerPorItemDesmarcado(this.db, this.auditor, entrada);
      }
    } catch (error) {
      const mensaje = (error as Error).message;
      this.log.warn(`Protocolo del ítem ${itemId} (${ejecutado ? 'marcado' : 'desmarcado'}): ${mensaje}`);
      await this.auditor
        .registrar({
          cuentaId,
          actorId: contexto.actor.id,
          accion: 'protocolo_fallo_automatico',
          recurso: 'orden',
          recursoId: ordenId,
          solicitudId: contexto.solicitudId,
          despues: { itemId, ejecutado, error: mensaje.slice(0, 300) },
        })
        .catch(() => undefined);
    }
  }

  /**
   * Cartera: lo que cada cliente debe, ordenado por saldo por cobrar.
   *
   * Es la vista que pide la gerencia: a quién hay que llamar
   * primero. Por orden emitida o ejecutada: el saldo es su total menos los
   * pagos validados unidos a ella; lo pendiente es lo que falta por hacer.
   * Sale el cliente que tenga saldo o algo por hacer. Exige ver valores.
   */
  async cartera(contexto: Contexto): Promise<{
    items: { clienteId: string; ordenes: number; pendienteCop: number; saldoCop: number }[];
    totalPendienteCop: number;
    totalSaldoCop: number;
  }> {
    const cuentaId = exigirCuenta(contexto);
    const consulta = await this.db.query<{ cliente_id: string; ordenes: string; pendiente: string; saldo: string }>(
      `WITH por_orden AS (
         SELECT o.id, o.cliente_id,
                coalesce((SELECT sum(i.cantidad * coalesce(i.precio_unitario_cop, 0)) FROM items_orden i WHERE i.orden_id = o.id), 0) AS total,
                coalesce((SELECT sum(i.cantidad * coalesce(i.precio_unitario_cop, 0)) FROM items_orden i
                           WHERE i.orden_id = o.id AND NOT i.ejecutado), 0) AS pendiente,
                coalesce((SELECT sum(p.monto_cop) FROM pagos p
                           WHERE p.orden_id = o.id AND p.cuenta_id = o.cuenta_id AND p.estado = 'validado_humano'), 0) AS pagado
         FROM ordenes_servicio o
         WHERE o.cuenta_id = $1 AND NOT o.es_demo AND o.estado IN ('emitida', 'ejecutada')
       )
       SELECT cliente_id,
              count(*)::text AS ordenes,
              sum(pendiente)::text AS pendiente,
              sum(greatest(total - pagado, 0))::text AS saldo
       FROM por_orden
       GROUP BY cliente_id
       HAVING sum(pendiente) > 0 OR sum(greatest(total - pagado, 0)) > 0
       ORDER BY 4 DESC, 3 DESC
       LIMIT 200`,
      [cuentaId],
    );
    const items = consulta.rows.map(fila => ({
      clienteId: fila.cliente_id,
      ordenes: Number(fila.ordenes),
      pendienteCop: Number(fila.pendiente),
      saldoCop: Number(fila.saldo),
    }));
    return {
      items,
      totalPendienteCop: items.reduce((suma, fila) => suma + fila.pendienteCop, 0),
      totalSaldoCop: items.reduce((suma, fila) => suma + fila.saldoCop, 0),
    };
  }

  /**
   * Ítems ejecutados en un día, por orden, con responsable y valor aplicado
   * .
   *
   * Es el sustituto de la historia en papel que pasa por gerencia: gerencia lo
   * cruza con el cuadro de ingresos, que sigue fuera del CRM. Usa lo que ya
   * guarda la orden: `items_orden.ejecutado_en` y `ejecutado_por`. No existe
   * un «valor ejecutado» aparte —el ítem se marca entero—, así que el valor
   * aplicado es cantidad × precio congelado al emitir.
   *
   * @param diaCrudo AAAA-MM-DD en la zona del negocio; vacío = hoy.
   */
  async ejecutadosDelDia(contexto: Contexto, diaCrudo?: unknown): Promise<EjecutadosDiaVista> {
    const cuentaId = exigirCuenta(contexto);
    const listado = await this.listadoEjecutados(cuentaId, this.leerDia(diaCrudo));
    // Lleva nombres de clientes y valores: consultarlo también deja rastro.
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'ejecutados_consultados',
      recurso: 'orden',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      despues: { dia: listado.dia, filas: listado.items.length, totalCop: listado.totalCop },
    });
    return listado;
  }

  private async listadoEjecutados(cuentaId: string, dia: string): Promise<EjecutadosDiaVista> {
    const consulta = await this.db.query<{
      item_id: string;
      orden_id: string;
      numero: number;
      estado_orden: EstadoOrden;
      cliente_id: string;
      nombres_cifrado: string;
      primer_apellido_cifrado: string;
      segundo_apellido_cifrado: string | null;
      descripcion: string;
      cantidad: number;
      precio_unitario_cop: number | null;
      ejecutado_en: Date;
      ejecutado_por: string | null;
      responsable_nombre: string | null;
      es_demo: boolean;
    }>(
      `SELECT i.id AS item_id, o.id AS orden_id, o.numero, o.estado AS estado_orden, o.cliente_id,
              p.nombres_cifrado, p.primer_apellido_cifrado, p.segundo_apellido_cifrado,
              i.descripcion, i.cantidad, i.precio_unitario_cop, i.ejecutado_en, i.ejecutado_por,
              u.nombre_completo AS responsable_nombre, o.es_demo
       FROM items_orden i
       JOIN ordenes_servicio o ON o.id = i.orden_id
       JOIN clientes p ON p.id = o.cliente_id
       LEFT JOIN usuarios u ON u.id = i.ejecutado_por
       WHERE o.cuenta_id = $1
         AND NOT o.es_demo
         -- Como la cartera: una orden anulada no es nada que cobrar ni cruzar.
         AND o.estado IN ('emitida', 'ejecutada')
         AND i.ejecutado
         AND i.ejecutado_en IS NOT NULL
         AND (i.ejecutado_en AT TIME ZONE '${ZONA}')::date = $2::date
       ORDER BY o.numero, i.ejecutado_en, i.id
       LIMIT ${TOPE_EJECUTADOS_DIA}`,
      [cuentaId, dia],
    );
    const items: ItemEjecutadoVista[] = consulta.rows.map(fila => {
      const segundo = this.cifrador.abrir(fila.segundo_apellido_cifrado);
      return {
        itemId: fila.item_id,
        ordenId: fila.orden_id,
        ordenNumero: Number(fila.numero),
        estadoOrden: fila.estado_orden,
        clienteId: fila.cliente_id,
        clienteNombre: [
          this.cifrador.descifrar(fila.nombres_cifrado),
          this.cifrador.descifrar(fila.primer_apellido_cifrado),
          segundo,
        ]
          .filter(Boolean)
          .join(' '),
        descripcion: fila.descripcion,
        cantidad: fila.cantidad,
        precioUnitarioCop: fila.precio_unitario_cop,
        valorAplicadoCop: fila.cantidad * (fila.precio_unitario_cop ?? 0),
        ejecutadoEn: new Date(fila.ejecutado_en).toISOString(),
        responsableId: fila.ejecutado_por,
        responsableNombre: fila.responsable_nombre,
        esDemo: fila.es_demo === true,
      };
    });
    return { dia, items, totalCop: items.reduce((suma, item) => suma + item.valorAplicadoCop, 0) };
  }

  /**
   * El mismo listado en CSV, con una fila final de total. Cada descarga queda
   * en auditoría: lleva nombres de clientes y valores .
   *
   * @param separadorCrudo `,` (por defecto) o `;`, que es el que suele esperar
   *   Excel con la configuración regional de Colombia [VERIFICAR].
   */
  async exportarEjecutados(
    contexto: Contexto,
    diaCrudo?: unknown,
    separadorCrudo?: unknown,
  ): Promise<{ nombre: string; csv: string }> {
    const cuentaId = exigirCuenta(contexto);
    const separador = this.leerSeparador(separadorCrudo);
    const listado = await this.listadoEjecutados(cuentaId, this.leerDia(diaCrudo));
    const hora = new Intl.DateTimeFormat('es-CO', { timeZone: ZONA, hour: '2-digit', minute: '2-digit', hour12: false });
    const filas: (string | number | null)[][] = listado.items.map(item => [
      listado.dia,
      hora.format(new Date(item.ejecutadoEn)),
      item.ordenNumero,
      item.estadoOrden,
      item.clienteNombre,
      item.descripcion,
      item.cantidad,
      item.precioUnitarioCop,
      item.valorAplicadoCop,
      item.responsableNombre,
    ]);
    filas.push([listado.dia, '', '', '', '', 'TOTAL DEL DÍA', '', '', listado.totalCop, '']);
    const csv = aCsv(
      ['dia', 'hora_ejecucion', 'orden', 'estado_orden', 'cliente', 'item', 'cantidad', 'precio_unitario_cop', 'valor_aplicado_cop', 'responsable'],
      filas,
      separador,
    );
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'ejecutados_exportados',
      recurso: 'orden',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      despues: { dia: listado.dia, filas: listado.items.length, totalCop: listado.totalCop, separador },
    });
    return { nombre: `ejecutados-${listado.dia}.csv`, csv };
  }

  private leerSeparador(valor: unknown): ',' | ';' {
    if (valor === undefined || valor === null || valor === '' || valor === ',') return ',';
    if (valor === ';') return ';';
    throw new ErrorValidacion('Separador no permitido.', [{ campo: 'separador', mensaje: 'Usa «,» o «;».' }]);
  }

  private leerDia(valor: unknown): string {
    if (valor === undefined || valor === null || valor === '') {
      // en-CA da AAAA-MM-DD.
      return new Intl.DateTimeFormat('en-CA', { timeZone: ZONA }).format(new Date());
    }
    // La vuelta por toISOString descarta fechas que no existen,
    // que Date.parse acepta y PostgreSQL rechaza con un 500.
    if (
      typeof valor !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/u.test(valor) ||
      Number.isNaN(Date.parse(valor)) ||
      new Date(`${valor}T12:00:00Z`).toISOString().slice(0, 10) !== valor
    ) {
      throw new ErrorValidacion('Revisa el día.', [{ campo: 'dia', mensaje: 'Usa AAAA-MM-DD.' }]);
    }
    return valor;
  }

  private async itemsDe(ordenIds: string[]): Promise<Map<string, FilaItem[]>> {
    const mapa = new Map<string, FilaItem[]>();
    if (ordenIds.length === 0) return mapa;
    const consulta = await this.db.query<FilaItem>(
      `SELECT id, orden_id, servicio_id, descripcion, cantidad, precio_unitario_cop, ejecutado, ejecutado_en
       FROM items_orden WHERE orden_id = ANY($1::uuid[]) ORDER BY creado_en`,
      [ordenIds],
    );
    for (const fila of consulta.rows) {
      const lista = mapa.get(fila.orden_id) ?? [];
      lista.push(fila);
      mapa.set(fila.orden_id, lista);
    }
    return mapa;
  }

  /** Lo pagado (validado) y lo que espera validación de cada orden, por los pagos unidos a ella. */
  private async pagosDe(ordenIds: string[]): Promise<Map<string, PagosDeOrden>> {
    const mapa = new Map<string, PagosDeOrden>();
    if (!ordenIds.length) return mapa;
    const consulta = await this.db.query<{ orden_id: string; pagado: string; por_validar: string }>(
      `SELECT orden_id,
              coalesce(sum(monto_cop) FILTER (WHERE estado = 'validado_humano'), 0)::text AS pagado,
              coalesce(sum(monto_cop) FILTER (WHERE estado = 'pago_pendiente_validacion'), 0)::text AS por_validar
       FROM pagos WHERE orden_id = ANY($1::uuid[]) GROUP BY orden_id`,
      [ordenIds],
    );
    for (const fila of consulta.rows) mapa.set(fila.orden_id, { pagado: Number(fila.pagado), porValidar: Number(fila.por_validar) });
    return mapa;
  }

  private async filaEnCuenta(cuentaId: string, id: string): Promise<FilaOrden> {
    // Un id sin forma de UUID no existe: se responde 404 sin preguntarle a la base (que fallaría al convertirlo).
    if (!esIdValido(id)) throw new ErrorNoEncontrado('No encontramos esa orden.');
    const consulta = await this.db.query<FilaOrden>(
      `SELECT id, numero, cliente_id, profesional_id, estado, emitida_en, notas, creado_en, es_demo
       FROM ordenes_servicio WHERE id = $1 AND cuenta_id = $2`,
      [id, cuentaId],
    );
    const fila = consulta.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos esa orden.');
    return fila;
  }

  /**
   * Arma la respuesta. Sin permiso de valores, los importes ni siquiera se
   * incluyen: el profesional no los recibe del servidor.
   */
  private vista(orden: FilaOrden, items: FilaItem[], verValores: boolean, pagos?: PagosDeOrden): OrdenVista {
    const vistaItems: ItemOrdenVista[] = items.map(item => {
      const base: ItemOrdenVista = {
        id: item.id,
        servicioId: item.servicio_id,
        descripcion: item.descripcion,
        cantidad: item.cantidad,
        ejecutado: item.ejecutado,
        ejecutadoEn: item.ejecutado_en ? item.ejecutado_en.toISOString() : null,
      };
      if (!verValores || item.precio_unitario_cop === null) return base;
      return {
        ...base,
        precioUnitarioCop: item.precio_unitario_cop,
        subtotalCop: item.precio_unitario_cop * item.cantidad,
      };
    });

    const vista: OrdenVista = {
      id: orden.id,
      numero: orden.numero,
      clienteId: orden.cliente_id,
      profesionalId: orden.profesional_id,
      estado: orden.estado,
      emitidaEn: orden.emitida_en ? orden.emitida_en.toISOString() : null,
      notas: orden.notas,
      items: vistaItems,
      esDemo: orden.es_demo === true,
      creadoEn: orden.creado_en.toISOString(),
    };

    if (!verValores) return vista;
    const total = items.reduce((suma, i) => suma + (i.precio_unitario_cop ?? 0) * i.cantidad, 0);
    const ejecutado = items
      .filter(i => i.ejecutado)
      .reduce((suma, i) => suma + (i.precio_unitario_cop ?? 0) * i.cantidad, 0);
    const pagado = pagos?.pagado ?? 0;
    return {
      ...vista,
      totalCop: total,
      ejecutadoCop: ejecutado,
      pendienteCop: total - ejecutado,
      pagadoCop: pagado,
      porValidarCop: pagos?.porValidar ?? 0,
      ...saldoDeOrden(total, pagado),
    };
  }

  /** Forma, tipos y topes de la orden nueva: los del contrato, que el panel también muestra. */
  private leerNueva(cuerpo: unknown): EntradaOrden {
    const v = validarNuevaOrden(cuerpo);
    if (!v.valor) throw new ErrorValidacion('Revisa la orden.', v.detalles);
    return v.valor;
  }
}
