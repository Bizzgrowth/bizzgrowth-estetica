import { ZONA_HORARIA } from '../../nucleo/zona';
import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorReglaNegocio, ErrorValidacion } from '../../nucleo/errores-http';
import { ESCALAR_A_PROTOCOLO, type EscalarAProtocolo } from '../../comun/contratos';
import { exigirCuenta } from '../exigir';
import { ambitoClientes, sqlPropio } from '../../nucleo/ambito-propios';
import { CODIGO_SEGUIMIENTO_GENERAL } from './protocolos-semilla';
import {
  calcularTareas,
  clasificarCsat,
  fechaBogota,
  PLAZO_CONTACTO_HUMANO_MS,
  puedeRecibirComercial,
  type ElegibilidadResena,
  type HitoCalculable,
  type TareaCalculada,
} from './motor-protocolos';
// E-P4 (K-26): el trabajo programado se registra desde este proveedor, sin tocar app.module.ts.
import { Inject, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { Colas } from '../../nucleo/colas';
import { registrarTrabajosProtocolos, TrabajosProtocolos } from './trabajos-protocolos';

export interface TareaVista {
  id: string;
  instanciaId: string;
  cliente: string;
  protocolo: string;
  nombre: string;
  tipo: string;
  objetivoEn: string;
  ventanaHasta: string;
  pideFoto: boolean;
  estado: string;
  escalada: boolean;
  motivoEscalada: string | null;
  /** A quién se escaló, o a quién se escalaría (lo que dice el paso del protocolo). */
  escalarA: EscalarAProtocolo;
  profesional: string | null;
  esDemo: boolean;
}

export interface ProtocoloVista {
  id: string;
  codigo: string;
  nombre: string;
  descripcion: string;
  version: number;
  confirmadoPorNegocio: boolean;
  fuente: string;
  /** Servicio del catálogo que lo abre; `null` = no cuelga de uno (el general o el del cliente juicioso). */
  servicioId: string | null;
  servicioNombre: string | null;
  hitos: {
    id: string;
    orden: number;
    nombre: string;
    tipo: string;
    diasDesdeServicio: number;
    ventanaDias: number;
    pideFoto: boolean;
    guiaMensaje: string;
    escalarA: EscalarAProtocolo;
  }[];
}

/** Un hito tal como lo edita el negocio (sin id: el id es de la versión). */
interface HitoEditable {
  nombre: string;
  tipo: HitoCalculable['tipo'];
  diasDesdeServicio: number;
  ventanaDias: number;
  pideFoto: boolean;
  guiaMensaje: string;
  escalarA: EscalarAProtocolo;
}

const TIPOS_HITO: readonly HitoCalculable['tipo'][] = ['seguimiento', 'control', 'reactivacion'];
/** Tope de un hito: cinco años desde el servicio. */
const DIAS_MAXIMOS_HITO = 1825;
const PATRON_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** el código de un protocolo creado por el negocio: «Servicio de ejemplo» → `negocio_plan basico` (máx. 40). */
export function codigoDesdeNombre(nombre: string): string {
  const limpio = nombre
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `negocio_${limpio || 'protocolo'}`.slice(0, 40).replace(/_+$/, '');
}

/**
 * La tarea `t` es de un cliente que ve quien pregunta: `usuario` es el marcador de su id con Clientes «propios» (o
 * `NULL` con «todos»); `$2`, la cuenta.
 */
function tareaVisible(usuario: string): string {
  return `(${usuario} IS NULL OR EXISTS (
    SELECT 1 FROM instancias_protocolo tv_i JOIN clientes tv_p ON tv_p.id = tv_i.cliente_id
     WHERE tv_i.id = t.instancia_id AND ${sqlPropio('cliente', 'tv_p', '$2', usuario)}))`;
}

/**
 * Motor de protocolos post-servicio (P4).
 *
 * El sistema no decide nada sensible: dispara a partir de la marca que pone un
 * humano cuando registra qué se hizo, y cuando aparece un problema
 * escala a una persona en lugar de responder. Las fotos se guardan
 * para que las mire el profesional; el sistema no las interpreta.
 */
@Injectable()
export class CasosProtocolos implements OnModuleInit {
  private readonly log = new Logger('CasosProtocolos');

  constructor(
    private readonly db: BaseDatos,
    private readonly cifrador: Cifrador,
    private readonly auditor: Auditor,
    // E-P4 (K-26): opcional para que quien construye los casos sin colas (pruebas) no cambie.
    @Optional() @Inject(Colas) private readonly colas?: Colas | null,
  ) {}

  /**
   * E-P4 (K-26): la vuelta de seguimiento de los protocolos
   * (`trabajos-protocolos.ts`) se registra aquí, en un proveedor que ya está
   * declarado, para no tocar `app.module.ts` ni `colas.ts`.
   */
  onModuleInit(): void {
    if (!this.colas) return;
    const trabajos = new TrabajosProtocolos(this.db, this.auditor, entrada =>
      instanciarPorItemEjecutado(this.db, this.auditor, entrada),
    );
    registrarTrabajosProtocolos(this.colas, trabajos, this.log);
  }

  /**
   * Los protocolos activos (la versión vigente de cada uno) con sus hitos, y
   * los servicios del catálogo a los que se puede enganchar uno. Los
   * servicios van aquí como relación (id y nombre), sin pedir el permiso
   * del módulo Servicios: un permiso por módulo.
   */
  async listar(contexto: Contexto): Promise<{ items: ProtocoloVista[]; servicios: { id: string; nombre: string }[] }> {
    const cuentaId = exigirCuenta(contexto);
    const protocolos = await this.db.query<{
      id: string;
      codigo: string;
      nombre: string;
      descripcion: string;
      version: number;
      confirmado_por_negocio: boolean;
      fuente: string;
      servicio_id: string | null;
      servicio_nombre: string | null;
    }>(
      `SELECT p.id, p.codigo, p.nombre, p.descripcion, p.version, p.confirmado_por_negocio, p.fuente,
              p.servicio_id, pr.nombre AS servicio_nombre
       FROM protocolos p
       LEFT JOIN servicios pr ON pr.id = p.servicio_id
       WHERE p.cuenta_id = $1 AND p.activo ORDER BY p.nombre`,
      [cuentaId],
    );
    const servicios = await this.db.query<{ id: string; nombre: string }>(
      `SELECT id, nombre FROM servicios WHERE cuenta_id = $1 AND activo ORDER BY nombre`,
      [cuentaId],
    );

    const hitos = await this.db.query<{
      id: string;
      protocolo_id: string;
      orden: number;
      nombre: string;
      tipo: string;
      dias_desde_servicio: number;
      ventana_dias: number;
      pide_foto: boolean;
      guia_mensaje: string;
      escalar_a: EscalarAProtocolo;
    }>(
      `SELECT h.id, h.protocolo_id, h.orden, h.nombre, h.tipo, h.dias_desde_servicio,
              h.ventana_dias, h.pide_foto, h.guia_mensaje, h.escalar_a
       FROM hitos_protocolo h
       JOIN protocolos p ON p.id = h.protocolo_id
       WHERE p.cuenta_id = $1 AND p.activo ORDER BY h.orden`,
      [cuentaId],
    );

    return {
      items: protocolos.rows.map(fila => ({
        id: fila.id,
        codigo: fila.codigo,
        nombre: fila.nombre,
        descripcion: fila.descripcion,
        version: fila.version,
        confirmadoPorNegocio: fila.confirmado_por_negocio,
        fuente: fila.fuente,
        servicioId: fila.servicio_id,
        servicioNombre: fila.servicio_nombre,
        hitos: hitos.rows
          .filter(hito => hito.protocolo_id === fila.id)
          .map(hito => ({
            id: hito.id,
            orden: hito.orden,
            nombre: hito.nombre,
            tipo: hito.tipo,
            diasDesdeServicio: hito.dias_desde_servicio,
            ventanaDias: hito.ventana_dias,
            pideFoto: hito.pide_foto,
            guiaMensaje: hito.guia_mensaje,
            escalarA: hito.escalar_a,
          })),
      })),
      servicios: servicios.rows,
    };
  }

  /**
   * El negocio edita un protocolo sin tocar código («plantilla de
   * protocolo configurable», «motor de flujos por protocolo
   * parametrizable»).
   *
   * - Si cambian los hitos, nace una **versión nueva** y la anterior queda
   *   inactiva (no se borra): los flujos ya iniciados siguen con la versión
   *   con la que nacieron y sus fechas no se mueven, porque ese calendario ya
   *   se le comunicó a un cliente. Las altas siguientes usan la nueva.
   * - Si solo cambia el nombre, la descripción, el servicio que lo abre o
   *   la confirmación del negocio, se actualiza la misma versión.
   *
   * Cada cambio queda en auditoría con quién, cuándo, lo de antes y lo de
   * después. Las cifras que el negocio aún no confirma por escrito (
   * C-10) van con `confirmadoPorNegocio: false` y se ejecutan igual.
   */
  async guardar(contexto: Contexto, protocoloId: string, cuerpo: unknown): Promise<ProtocoloVista> {
    const cuentaId = exigirCuenta(contexto);
    if (!PATRON_UUID.test(protocoloId)) throw new ErrorNoEncontrado('No encontramos ese protocolo.');
    const datos = this.leerProtocolo(cuerpo);

    const actual = (await this.listar(contexto)).items.find(protocolo => protocolo.id === protocoloId);
    if (!actual) throw new ErrorNoEncontrado('No encontramos ese protocolo (o ya tiene una versión más nueva).');
    if (datos.servicioId) {
      const servicio = await this.db.query(`SELECT 1 FROM servicios WHERE id = $1 AND cuenta_id = $2 AND activo`, [
        datos.servicioId,
        cuentaId,
      ]);
      if ((servicio.rowCount ?? 0) === 0) {
        throw new ErrorValidacion('Revisa el servicio.', [{ campo: 'servicioId', mensaje: 'Ese servicio no está en el catálogo.' }]);
      }
    }

    const hitosAntes: HitoEditable[] = actual.hitos.map(hito => ({
      nombre: hito.nombre,
      tipo: hito.tipo as HitoCalculable['tipo'],
      diasDesdeServicio: hito.diasDesdeServicio,
      ventanaDias: hito.ventanaDias,
      pideFoto: hito.pideFoto,
      guiaMensaje: hito.guiaMensaje,
      escalarA: hito.escalarA,
    }));
    const cambianHitos = JSON.stringify(hitosAntes) !== JSON.stringify(datos.hitos);

    const vigenteId = await this.db.transaccion(async clienteBd => {
      if (!cambianHitos) {
        await clienteBd.query(
          `UPDATE protocolos SET nombre = $3, descripcion = $4, servicio_id = $5, confirmado_por_negocio = $6
           WHERE id = $1 AND cuenta_id = $2 AND activo`,
          [protocoloId, cuentaId, datos.nombre, datos.descripcion, datos.servicioId, datos.confirmadoPorNegocio],
        );
        return protocoloId;
      }
      // Dos ediciones a la vez del mismo protocolo: la segunda espera y, si la
      // primera ya dejó inactiva esta versión, falla limpio.
      await clienteBd.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`protocolo:${cuentaId}:${actual.codigo}`]);
      const apagado = await clienteBd.query(`UPDATE protocolos SET activo = false WHERE id = $1 AND cuenta_id = $2 AND activo`, [
        protocoloId,
        cuentaId,
      ]);
      if ((apagado.rowCount ?? 0) === 0) throw new ErrorReglaNegocio('Otra persona cambió este protocolo mientras tanto. Recarga para verlo.');
      const siguiente = await clienteBd.query<{ version: number }>(
        `SELECT coalesce(max(version), 0) + 1 AS version FROM protocolos WHERE cuenta_id = $1 AND codigo = $2`,
        [cuentaId, actual.codigo],
      );
      const nuevoId = randomUUID();
      const version = Number(siguiente.rows[0]?.version ?? actual.version + 1);
      await clienteBd.query(
        `INSERT INTO protocolos
           (id, cuenta_id, codigo, nombre, descripcion, servicio_id, version, confirmado_por_negocio, fuente)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          nuevoId,
          cuentaId,
          actual.codigo,
          datos.nombre,
          datos.descripcion,
          datos.servicioId,
          version,
          datos.confirmadoPorNegocio,
          // Las cifras de esta versión ya son del negocio; la fuente anterior queda en la auditoría.
          `Editado por el negocio en el CRM (versión ${version})`,
        ],
      );
      for (const [indice, hito] of datos.hitos.entries()) {
        await clienteBd.query(
          `INSERT INTO hitos_protocolo
             (id, protocolo_id, orden, nombre, tipo, dias_desde_servicio, ventana_dias, pide_foto, guia_mensaje, escalar_a)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            randomUUID(),
            nuevoId,
            indice + 1,
            hito.nombre,
            hito.tipo,
            hito.diasDesdeServicio,
            hito.ventanaDias,
            hito.pideFoto,
            hito.guiaMensaje,
            hito.escalarA,
          ],
        );
      }
      return nuevoId;
    });

    const despues = (await this.listar(contexto)).items.find(protocolo => protocolo.id === vigenteId);
    if (!despues) throw new ErrorNoEncontrado('No encontramos ese protocolo.');
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'protocolo_editado',
      recurso: 'protocolo',
      recursoId: vigenteId,
      solicitudId: contexto.solicitudId,
      antes: {
        protocoloId,
        version: actual.version,
        protocolo: actual.nombre,
        servicioId: actual.servicioId,
        confirmadoPorNegocio: actual.confirmadoPorNegocio,
        fuente: actual.fuente,
        hitos: hitosAntes,
      },
      despues: {
        protocoloId: vigenteId,
        version: despues.version,
        protocolo: despues.nombre,
        servicioId: despues.servicioId,
        confirmadoPorNegocio: despues.confirmadoPorNegocio,
        versionNueva: cambianHitos,
        hitos: datos.hitos,
      },
    });
    return despues;
  }

  /**
   * el negocio crea un protocolo nuevo desde «Seguimiento» (antes solo había los de la semilla y
   * solo se podían editar). Mismos datos y validación que editar; nace en la versión 1 con un código propio sacado del
   * nombre (`negocio_<nombre>`, con sufijo si ya existe en la cuenta). Queda en la auditoría.
   */
  async crear(contexto: Contexto, cuerpo: unknown): Promise<ProtocoloVista> {
    const cuentaId = exigirCuenta(contexto);
    const datos = this.leerProtocolo(cuerpo);
    await this.exigirServicio(cuentaId, datos.servicioId);
    const id = randomUUID();
    await this.db.transaccion(async clienteBd => {
      const base = codigoDesdeNombre(datos.nombre);
      await clienteBd.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`protocolo-nuevo:${cuentaId}:${base}`]);
      const usados = await clienteBd.query<{ codigo: string }>(`SELECT DISTINCT codigo FROM protocolos WHERE cuenta_id = $1 AND codigo LIKE $2`, [
        cuentaId,
        `${base}%`,
      ]);
      const ocupados = new Set(usados.rows.map(f => f.codigo));
      let codigo = base;
      for (let n = 2; ocupados.has(codigo); n++) codigo = `${base.slice(0, 40 - String(n).length - 1)}_${n}`;
      await clienteBd.query(
        `INSERT INTO protocolos (id, cuenta_id, codigo, nombre, descripcion, servicio_id, version, confirmado_por_negocio, fuente)
         VALUES ($1,$2,$3,$4,$5,$6,1,$7,$8)`,
        [id, cuentaId, codigo, datos.nombre, datos.descripcion, datos.servicioId, datos.confirmadoPorNegocio, 'Creado por el negocio en el CRM'],
      );
      for (const [indice, hito] of datos.hitos.entries()) {
        await clienteBd.query(
          `INSERT INTO hitos_protocolo
             (id, protocolo_id, orden, nombre, tipo, dias_desde_servicio, ventana_dias, pide_foto, guia_mensaje, escalar_a)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [randomUUID(), id, indice + 1, hito.nombre, hito.tipo, hito.diasDesdeServicio, hito.ventanaDias, hito.pideFoto, hito.guiaMensaje, hito.escalarA],
        );
      }
    });
    const creado = (await this.listar(contexto)).items.find(protocolo => protocolo.id === id);
    if (!creado) throw new ErrorNoEncontrado('No encontramos ese protocolo.');
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'protocolo_creado',
      recurso: 'protocolo',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      despues: { protocolo: creado.nombre, codigo: creado.codigo, servicioId: creado.servicioId, confirmadoPorNegocio: creado.confirmadoPorNegocio, hitos: datos.hitos },
    });
    return creado;
  }

  /**
   * el negocio borra un protocolo. No se pierde nada de lo ya hecho: la versión vigente queda inactiva (como
   * al editar) y los clientes que ya lo empezaron siguen con su calendario; solo deja de abrirse con los
   * servicios nuevos. El general de los días 1 a 3 no se borra: es el que se abre cuando un servicio no tiene
   * protocolo propio (se puede editar).
   */
  async borrar(contexto: Contexto, protocoloId: string): Promise<{ borrado: true }> {
    const cuentaId = exigirCuenta(contexto);
    if (!PATRON_UUID.test(protocoloId)) throw new ErrorNoEncontrado('No encontramos ese protocolo.');
    const actual = (await this.listar(contexto)).items.find(protocolo => protocolo.id === protocoloId);
    if (!actual) throw new ErrorNoEncontrado('No encontramos ese protocolo (o ya tiene una versión más nueva).');
    if (actual.codigo === CODIGO_SEGUIMIENTO_GENERAL) {
      throw new ErrorReglaNegocio('Este protocolo no se borra: es el que se abre cuando un servicio no tiene uno propio. Puedes editarlo.');
    }
    const apagado = await this.db.query(`UPDATE protocolos SET activo = false WHERE id = $1 AND cuenta_id = $2 AND activo`, [protocoloId, cuentaId]);
    if ((apagado.rowCount ?? 0) === 0) throw new ErrorReglaNegocio('Otra persona cambió este protocolo mientras tanto. Recarga para verlo.');
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'protocolo_borrado',
      recurso: 'protocolo',
      recursoId: protocoloId,
      solicitudId: contexto.solicitudId,
      antes: { protocolo: actual.nombre, codigo: actual.codigo, version: actual.version, servicioId: actual.servicioId },
    });
    return { borrado: true };
  }

  private async exigirServicio(cuentaId: string, servicioId: string | null): Promise<void> {
    if (!servicioId) return;
    const servicio = await this.db.query(`SELECT 1 FROM servicios WHERE id = $1 AND cuenta_id = $2 AND activo`, [servicioId, cuentaId]);
    if ((servicio.rowCount ?? 0) === 0) {
      throw new ErrorValidacion('Revisa el servicio.', [{ campo: 'servicioId', mensaje: 'Ese servicio no está en el catálogo.' }]);
    }
  }

  /**
   * El negocio confirma un protocolo tal como está: deja de ser
   * «Propuesto: por confirmar por el negocio». No cambia los pasos ni la
   * versión, y queda en la auditoría con quién y cuándo. Solo Gestión de la
   * negocio (`protocolo:configurar`, lo exige la ruta).
   */
  async confirmar(contexto: Contexto, protocoloId: string): Promise<ProtocoloVista> {
    const cuentaId = exigirCuenta(contexto);
    if (!PATRON_UUID.test(protocoloId)) throw new ErrorNoEncontrado('No encontramos ese protocolo.');
    const cambio = await this.db.query<{ version: number; nombre: string; confirmado_antes: boolean }>(
      `UPDATE protocolos p SET confirmado_por_negocio = true
         FROM (SELECT id, confirmado_por_negocio AS confirmado_antes FROM protocolos WHERE id = $1) a
        WHERE p.id = a.id AND p.cuenta_id = $2 AND p.activo
        RETURNING p.version, p.nombre, a.confirmado_antes`,
      [protocoloId, cuentaId],
    );
    const fila = cambio.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos ese protocolo (o ya tiene una versión más nueva).');
    if (!fila.confirmado_antes) {
      await this.auditor.registrar({
        cuentaId,
        actorId: contexto.actor.id,
        accion: 'protocolo_confirmado',
        recurso: 'protocolo',
        recursoId: protocoloId,
        solicitudId: contexto.solicitudId,
        antes: { confirmadoPorNegocio: false, version: fila.version, protocolo: fila.nombre },
        despues: { confirmadoPorNegocio: true, version: fila.version, protocolo: fila.nombre },
      });
    }
    const vista = (await this.listar(contexto)).items.find(protocolo => protocolo.id === protocoloId);
    if (!vista) throw new ErrorNoEncontrado('No encontramos ese protocolo.');
    return vista;
  }

  /**
   * Abre el protocolo de un servicio ejecutado.
   *
   * Siempre hay un humano que marca qué se hizo, y el sistema dispara desde
   * esa marca. Es idempotente por `(item_orden_id, protocolo_id)`: un
   * reintento del worker no puede duplicarle los mensajes al cliente.
   */
  async instanciar(contexto: Contexto, cuerpo: unknown): Promise<{ instanciaId: string; tareas: number }> {
    const cuentaId = exigirCuenta(contexto);
    const datos = this.leerInstancia(cuerpo);

    const protocolo = await this.db.query<{ id: string; nombre: string }>(
      `SELECT id, nombre FROM protocolos WHERE id = $1 AND cuenta_id = $2 AND activo`,
      [datos.protocoloId, cuentaId],
    );
    if ((protocolo.rowCount ?? 0) === 0) throw new ErrorNoEncontrado('No encontramos ese protocolo.');

    await this.exigirCliente(contexto, cuentaId, datos.clienteId);

    // El ítem de orden y el profesional, si vienen, también tienen que ser de
    // esta cuenta: las llaves foráneas solas admiten los de cualquier
    // institución.
    if (datos.itemOrdenId) {
      const item = await this.db.query(
        `SELECT i.id FROM items_orden i JOIN ordenes_servicio o ON o.id = i.orden_id WHERE i.id = $1 AND o.cuenta_id = $2`,
        [datos.itemOrdenId, cuentaId],
      );
      if ((item.rowCount ?? 0) === 0) throw new ErrorNoEncontrado('No encontramos ese ítem de la orden.');
    }
    if (datos.profesionalId) {
      const profesional = await this.db.query(`SELECT id FROM profesionales WHERE id = $1 AND cuenta_id = $2`, [
        datos.profesionalId,
        cuentaId,
      ]);
      if ((profesional.rowCount ?? 0) === 0) throw new ErrorNoEncontrado('No encontramos ese profesional.');
    }

    // Si ya existe la instancia para ese ítem, se devuelve la que hay en vez
    // de crear otra: el cliente no debe recibir el seguimiento dos veces.
    if (datos.itemOrdenId) {
      const previa = await this.db.query<{ id: string }>(
        `SELECT id FROM instancias_protocolo WHERE item_orden_id = $1 AND protocolo_id = $2`,
        [datos.itemOrdenId, datos.protocoloId],
      );
      const existente = previa.rows[0];
      if (existente) {
        const tareas = await this.db.query(
          `SELECT id FROM tareas_protocolo WHERE instancia_id = $1`,
          [existente.id],
        );
        return { instanciaId: existente.id, tareas: tareas.rowCount ?? 0 };
      }
    }

    const hitos = await this.db.query<{
      id: string;
      orden: number;
      nombre: string;
      tipo: HitoCalculable['tipo'];
      dias_desde_servicio: number;
      ventana_dias: number;
      pide_foto: boolean;
    }>(
      `SELECT id, orden, nombre, tipo, dias_desde_servicio, ventana_dias, pide_foto
       FROM hitos_protocolo WHERE protocolo_id = $1 ORDER BY orden`,
      [datos.protocoloId],
    );
    if ((hitos.rowCount ?? 0) === 0) {
      throw new ErrorReglaNegocio('Ese protocolo no tiene hitos configurados todavía.');
    }

    const horaContacto = await this.horaContacto(cuentaId);
    const calculadas = calcularTareas(
      datos.ejecutadoEn,
      hitos.rows.map(fila => ({
        hitoId: fila.id,
        orden: fila.orden,
        nombre: fila.nombre,
        tipo: fila.tipo,
        diasDesdeServicio: fila.dias_desde_servicio,
        ventanaDias: fila.ventana_dias,
        pideFoto: fila.pide_foto,
      })),
      horaContacto,
    );

    const instanciaId = await this.db.transaccion(clienteBd =>
      insertarInstancia(
        clienteBd,
        {
          cuentaId,
          protocoloId: datos.protocoloId,
          clienteId: datos.clienteId,
          itemOrdenId: datos.itemOrdenId,
          profesionalId: datos.profesionalId,
          ejecutadoEn: datos.ejecutadoEn,
          esDemo: false,
        },
        calculadas,
      ),
    );

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'protocolo_instanciado',
      recurso: 'cliente',
      recursoId: datos.clienteId,
      solicitudId: contexto.solicitudId,
      despues: { protocoloId: datos.protocoloId, tareas: calculadas.length },
    });

    return { instanciaId, tareas: calculadas.length };
  }

  /**
   * Si quien pregunta ve solo sus clientes en Clientes, su id: el seguimiento y las encuestas se acotan a las
   * clientes que ve allí, con la misma regla (`ambitoClientes`). Si las ve todas (p. ej. la Auxiliar, por Agenda u
   * Órdenes de todos), `null`.
   */
  private async soloDe(contexto: Contexto): Promise<string | null> {
    return (await ambitoClientes(this.db, contexto)) === 'propios' ? contexto.actor.id : null;
  }

  /** El cliente existe en la cuenta y quien pregunta la ve; si no, 404 (lo ajeno no se distingue de lo que no existe). */
  private async exigirCliente(contexto: Contexto, cuentaId: string, clienteId: string): Promise<void> {
    const cliente = PATRON_UUID.test(clienteId)
      ? await this.db.query(
          `SELECT pa.id FROM clientes pa WHERE pa.id = $1 AND pa.cuenta_id = $2
              AND ($3::uuid IS NULL OR ${sqlPropio('cliente', 'pa', '$2', '$3::uuid')})`,
          [clienteId, cuentaId, await this.soloDe(contexto)],
        )
      : { rowCount: 0 };
    if ((cliente.rowCount ?? 0) === 0) throw new ErrorNoEncontrado('No encontramos ese cliente.');
  }

  /** Agenda de seguimiento: lo que toca hacer y con quién. Con Clientes «propios», solo de sus clientes. */
  async agenda(contexto: Contexto, hasta?: string): Promise<{ items: TareaVista[] }> {
    const cuentaId = exigirCuenta(contexto);
    const soloDe = await this.soloDe(contexto);
    const limite = hasta ? new Date(hasta) : new Date(Date.now() + 7 * 86_400_000);
    if (Number.isNaN(limite.getTime())) {
      throw new ErrorValidacion('Revisa la fecha.', [{ campo: 'hasta', mensaje: 'Fecha no válida.' }]);
    }

    const consulta = await this.db.query<{
      id: string;
      instancia_id: string;
      nombres_cifrado: string;
      primer_apellido_cifrado: string;
      protocolo: string;
      nombre: string;
      tipo: string;
      objetivo_en: Date;
      ventana_hasta: Date;
      pide_foto: boolean;
      estado: string;
      escalada_en: Date | null;
      motivo_escalada: string | null;
      escalar_a: EscalarAProtocolo;
      profesional: string | null;
      es_demo: boolean;
    }>(
      `SELECT t.id, t.instancia_id, pa.nombres_cifrado, pa.primer_apellido_cifrado,
              pr.nombre AS protocolo, t.nombre, t.tipo, t.objetivo_en, t.ventana_hasta,
              t.pide_foto, t.estado, t.escalada_en, t.motivo_escalada,
              coalesce(t.escalada_a, h.escalar_a) AS escalar_a, e.nombre_visible AS profesional, (t.es_demo OR i.es_demo) AS es_demo
       FROM tareas_protocolo t
       JOIN instancias_protocolo i ON i.id = t.instancia_id
       JOIN hitos_protocolo h ON h.id = t.hito_id
       JOIN clientes pa ON pa.id = i.cliente_id
       JOIN protocolos pr ON pr.id = i.protocolo_id
       LEFT JOIN profesionales e ON e.id = i.profesional_id
       WHERE t.cuenta_id = $1 AND t.estado IN ('pendiente','enviada','respondida')
         AND t.objetivo_en <= $2
         AND ($3::uuid IS NULL OR ${sqlPropio('cliente', 'pa', '$1', '$3::uuid')})
       ORDER BY t.escalada_en NULLS LAST, t.objetivo_en
       LIMIT 300`,
      [cuentaId, limite, soloDe],
    );

    return {
      items: consulta.rows.map(fila => ({
        id: fila.id,
        instanciaId: fila.instancia_id,
        cliente: `${this.cifrador.descifrar(fila.nombres_cifrado)} ${this.cifrador.descifrar(fila.primer_apellido_cifrado)}`,
        protocolo: fila.protocolo,
        nombre: fila.nombre,
        tipo: fila.tipo,
        objetivoEn: fila.objetivo_en.toISOString(),
        ventanaHasta: fila.ventana_hasta.toISOString(),
        pideFoto: fila.pide_foto,
        estado: fila.estado,
        escalada: fila.escalada_en !== null,
        motivoEscalada: fila.motivo_escalada,
        escalarA: fila.escalar_a,
        profesional: fila.profesional,
        esDemo: fila.es_demo === true,
      })),
    };
  }

  /** Marca una tarea de seguimiento como hecha, con responsable. */
  async completar(contexto: Contexto, tareaId: string, cuerpo: unknown): Promise<{ estado: string }> {
    const cuentaId = exigirCuenta(contexto);
    const origen = this.objeto(cuerpo);
    const estado = origen.estado === 'respondida' ? 'respondida' : 'cumplida';

    const resultado = await this.db.query(
      `UPDATE tareas_protocolo t
       SET estado = $3::text, completada_en = now(), completada_por = $4
       WHERE t.id = $1 AND t.cuenta_id = $2 AND t.estado IN ('pendiente','enviada','respondida')
         AND ${tareaVisible('$5::uuid')}`,
      [tareaId, cuentaId, estado, contexto.actor.id, await this.soloDe(contexto)],
    );
    if ((resultado.rowCount ?? 0) === 0) {
      throw new ErrorNoEncontrado('No encontramos esa tarea pendiente.');
    }

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'seguimiento_completado',
      recurso: 'tarea_protocolo',
      recursoId: tareaId,
      solicitudId: contexto.solicitudId,
      despues: { estado },
    });
    return { estado };
  }

  /**
   * Escala una tarea a una persona.
   *
   * El sistema no interpreta problemas ni fotos: los pasa a quien sabe. Por eso
   * escalar no cambia nada sensible, solo marca que alguien tiene que mirarlo.
   */
  async escalar(contexto: Contexto, tareaId: string, cuerpo: unknown): Promise<{ escalada: true }> {
    const cuentaId = exigirCuenta(contexto);
    const origen = this.objeto(cuerpo);
    const motivo = typeof origen.motivo === 'string' ? origen.motivo.trim() : '';
    if (motivo.length < 3 || motivo.length > 200) {
      throw new ErrorValidacion('Revisa el motivo.', [
        { campo: 'motivo', mensaje: 'Entre 3 y 200 caracteres.' },
      ]);
    }

    // Le llega a quien dice el paso del protocolo: por defecto, el profesional que hizo el servicio.
    const resultado = await this.db.query<{ escalada_a: EscalarAProtocolo }>(
      `UPDATE tareas_protocolo t SET escalada_en = now(), motivo_escalada = $3, escalada_a = h.escalar_a
         FROM hitos_protocolo h
        WHERE t.id = $1 AND t.cuenta_id = $2 AND h.id = t.hito_id
          AND ${tareaVisible('$4::uuid')}
        RETURNING t.escalada_a`,
      [tareaId, cuentaId, motivo, await this.soloDe(contexto)],
    );
    if ((resultado.rowCount ?? 0) === 0) throw new ErrorNoEncontrado('No encontramos esa tarea.');

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'seguimiento_escalado',
      recurso: 'tarea_protocolo',
      recursoId: tareaId,
      solicitudId: contexto.solicitudId,
      despues: { motivo, escaladaA: resultado.rows[0]?.escalada_a ?? null },
    });
    return { escalada: true };
  }

  /**
   * ¿Se le puede escribir a este cliente por motivo comercial?.
   *
   * Lo consulta P5 antes de incluirlo en una campaña. Devuelve también el
   * motivo, porque «no» sin explicación hace que alguien lo salte a mano.
   */
  async puedeContactoComercial(
    contexto: Contexto,
    clienteId: string,
  ): Promise<{ permitido: boolean; motivo: string }> {
    const cuentaId = exigirCuenta(contexto);
    await this.exigirCliente(contexto, cuentaId, clienteId);
    const control = await this.db.query(
      `SELECT 1 FROM clientes_sin_acoso WHERE cuenta_id = $1 AND cliente_id = $2`,
      [cuentaId, clienteId],
    );
    const excepcion = await this.db.query(
      `SELECT 1 FROM excepciones_acoso
       WHERE cuenta_id = $1 AND cliente_id = $2 AND vence_en > now()`,
      [cuentaId, clienteId],
    );

    const tieneControl = (control.rowCount ?? 0) > 0;
    const hayExcepcion = (excepcion.rowCount ?? 0) > 0;
    const permitido = puedeRecibirComercial(tieneControl, hayExcepcion);

    return {
      permitido,
      motivo: permitido
        ? hayExcepcion
          ? 'Excepción vigente aprobada por una persona.'
          : 'Sin control pendiente.'
        : 'Tiene un control pendiente: no se le persigue hasta después.',
    };
  }

  /** Autoriza por excepción un contacto comercial. Con nombre y motivo. */
  async excepcionar(contexto: Contexto, clienteId: string, cuerpo: unknown): Promise<{ venceEn: string }> {
    const cuentaId = exigirCuenta(contexto);
    const origen = this.objeto(cuerpo);
    const justificacion = typeof origen.justificacion === 'string' ? origen.justificacion.trim() : '';
    const dias = Number(origen.dias ?? 7);
    const detalles: { campo: string; mensaje: string }[] = [];
    if (justificacion.length < 10 || justificacion.length > 300) {
      detalles.push({ campo: 'justificacion', mensaje: 'Entre 10 y 300 caracteres.' });
    }
    // La excepción caduca a propósito: una excepción sin fecha deja de ser
    // excepción y se convierte en la norma.
    if (!Number.isInteger(dias) || dias < 1 || dias > 30) {
      detalles.push({ campo: 'dias', mensaje: 'Entre 1 y 30 días.' });
    }
    if (detalles.length > 0) throw new ErrorValidacion('Revisa la excepción.', detalles);

    const cliente = await this.db.query(
      `SELECT id FROM clientes WHERE id = $1 AND cuenta_id = $2`,
      [clienteId, cuentaId],
    );
    if ((cliente.rowCount ?? 0) === 0) throw new ErrorNoEncontrado('No encontramos ese cliente.');

    const venceEn = new Date(Date.now() + dias * 86_400_000);
    await this.db.query(
      `INSERT INTO excepciones_acoso (id, cuenta_id, cliente_id, justificacion, aprobada_por, vence_en)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [randomUUID(), cuentaId, clienteId, justificacion, contexto.actor.id, venceEn],
    );

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'acoso_excepcionado',
      recurso: 'cliente',
      recursoId: clienteId,
      solicitudId: contexto.solicitudId,
      despues: { justificacion, venceEn: venceEn.toISOString() },
    });
    return { venceEn: venceEn.toISOString() };
  }

  /**
   * Registra un CSAT tras un control.
   *
   * La candidatura a reseña sale del gating operativo de y no de la
   * nota (ver `clasificarCsat`). Con 1-2 se devuelve además el plazo del
   * contacto humano.
   */
  async registrarCsat(contexto: Contexto, cuerpo: unknown): Promise<{
    id: string;
    requiereRecuperacion: boolean;
    candidataResena: boolean;
    /** Límite del contacto humano (24 h) si la nota fue 1-2; si no, `null`. */
    contactoHumanoAntesDe: string | null;
  }> {
    const cuentaId = exigirCuenta(contexto);
    const origen = this.objeto(cuerpo);
    const clienteId = typeof origen.clienteId === 'string' ? origen.clienteId : '';
    const puntaje = Number(origen.puntaje);
    const comentario = typeof origen.comentario === 'string' ? origen.comentario.trim() : null;

    const detalles: { campo: string; mensaje: string }[] = [];
    if (!clienteId) detalles.push({ campo: 'clienteId', mensaje: 'Indica el cliente.' });
    if (!Number.isInteger(puntaje) || puntaje < 1 || puntaje > 5) {
      detalles.push({ campo: 'puntaje', mensaje: 'Entre 1 y 5.' });
    }
    if (detalles.length > 0) throw new ErrorValidacion('Revisa la encuesta.', detalles);

    await this.exigirCliente(contexto, cuentaId, clienteId);

    const clasificacion = clasificarCsat(puntaje, await this.elegibilidadResena(cuentaId, clienteId));
    const id = randomUUID();
    const insertada = await this.db.query<{ respondida_en: Date }>(
      `INSERT INTO encuestas_csat
         (id, cuenta_id, cliente_id, puntaje, comentario, requiere_recuperacion, candidata_resena, respondida_en)
       VALUES ($1,$2,$3,$4,$5,$6,$7, now())
       RETURNING respondida_en`,
      [
        id,
        cuentaId,
        clienteId,
        puntaje,
        comentario,
        clasificacion.requiereRecuperacion,
        clasificacion.candidataResena,
      ],
    );
    const respondidaEn = insertada.rows[0]?.respondida_en ?? new Date();
    const contactoHumanoAntesDe = clasificacion.requiereRecuperacion
      ? new Date(new Date(respondidaEn).getTime() + PLAZO_CONTACTO_HUMANO_MS).toISOString()
      : null;

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'csat_registrado',
      recurso: 'cliente',
      recursoId: clienteId,
      solicitudId: contexto.solicitudId,
      despues: {
        puntaje,
        requiereRecuperacion: clasificacion.requiereRecuperacion,
        candidataResena: clasificacion.candidataResena,
      },
    });

    return { id, ...clasificacion, contactoHumanoAntesDe };
  }

  /** Gating operativo de: ver `medirElegibilidadResena`, al final del archivo. */
  private async elegibilidadResena(cuentaId: string, clienteId: string): Promise<ElegibilidadResena> {
    return medirElegibilidadResena(this.db, cuentaId, clienteId);
  }

  /**
   * CSAT que esperan recuperación humana, el más antiguo primero. Cada uno
   * lleva su límite de contacto humano: 24 h desde la respuesta. Con
   * Clientes «propios», solo los de sus clientes.
   */
  async csatPendientes(contexto: Contexto): Promise<{
    items: {
      id: string;
      clienteId: string;
      cliente: string;
      puntaje: number;
      comentario: string | null;
      creadoEn: string;
      contactoHumanoAntesDe: string;
    }[];
  }> {
    const cuentaId = exigirCuenta(contexto);
    const consulta = await this.db.query<{
      id: string;
      cliente_id: string;
      nombres_cifrado: string;
      primer_apellido_cifrado: string;
      puntaje: number;
      comentario: string | null;
      creado_en: Date;
      respondida_en: Date | null;
    }>(
      `SELECT c.id, c.cliente_id, p.nombres_cifrado, p.primer_apellido_cifrado, c.puntaje, c.comentario, c.creado_en,
              c.respondida_en
       FROM encuestas_csat c
       JOIN clientes p ON p.id = c.cliente_id
       WHERE c.cuenta_id = $1 AND c.requiere_recuperacion AND c.atendida_en IS NULL
         AND ($2::uuid IS NULL OR ${sqlPropio('cliente', 'p', '$1', '$2::uuid')})
       ORDER BY c.creado_en
       LIMIT 100`,
      [cuentaId, await this.soloDe(contexto)],
    );
    return {
      items: consulta.rows.map(fila => ({
        id: fila.id,
        clienteId: fila.cliente_id,
        cliente: `${this.cifrador.descifrar(fila.nombres_cifrado)} ${this.cifrador.descifrar(fila.primer_apellido_cifrado)}`,
        puntaje: fila.puntaje,
        comentario: fila.comentario,
        creadoEn: fila.creado_en.toISOString(),
        contactoHumanoAntesDe: new Date(
          (fila.respondida_en ?? fila.creado_en).getTime() + PLAZO_CONTACTO_HUMANO_MS,
        ).toISOString(),
      })),
    };
  }

  /**
   * «Ya la llamé»: la encuesta baja sale de «Esperan una llamada» (`atendida_en`, `atendida_por`). Una nota opcional
   * de qué se habló queda en la auditoría. Marcarla dos veces no cambia nada. Con Clientes «propios», solo las de sus
   * clientes (las demás, 404).
   */
  async marcarCsatAtendida(contexto: Contexto, id: string, cuerpo: unknown): Promise<{ atendida: true }> {
    const cuentaId = exigirCuenta(contexto);
    const crudo = (cuerpo && typeof cuerpo === 'object' ? (cuerpo as Record<string, unknown>).nota : undefined) ?? null;
    if (crudo !== null && (typeof crudo !== 'string' || crudo.trim().length > 500)) {
      throw new ErrorValidacion('Revisa la nota.', [{ campo: 'nota', mensaje: 'Hasta 500 caracteres.' }]);
    }
    const nota = typeof crudo === 'string' && crudo.trim() ? crudo.trim() : null;
    if (!PATRON_UUID.test(id)) throw new ErrorNoEncontrado();
    const existe = await this.db.query<{ atendida_en: Date | null }>(
      `SELECT c.atendida_en FROM encuestas_csat c JOIN clientes p ON p.id = c.cliente_id
        WHERE c.id = $1 AND c.cuenta_id = $2 AND ($3::uuid IS NULL OR ${sqlPropio('cliente', 'p', '$2', '$3::uuid')})`,
      [id, cuentaId, await this.soloDe(contexto)],
    );
    if ((existe.rowCount ?? 0) === 0) throw new ErrorNoEncontrado();
    if (existe.rows[0]!.atendida_en) return { atendida: true };
    await this.db.query(`UPDATE encuestas_csat SET atendida_en = now(), atendida_por = $3 WHERE id = $1 AND cuenta_id = $2 AND atendida_en IS NULL`, [
      id,
      cuentaId,
      contexto.actor.id,
    ]);
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'csat_atendida',
      recurso: 'encuesta_csat',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      despues: { atendida: true, ...(nota ? { nota } : {}) },
    });
    return { atendida: true };
  }

  /** Hora local de contacto configurada por el negocio. */
  private async horaContacto(cuentaId: string): Promise<number> {
    return horaContactoDe(this.db, cuentaId);
  }

  /** Lo que el negocio puede editar de un protocolo, validado. Los pasos quedan en el orden del calendario. */
  private leerProtocolo(cuerpo: unknown): {
    nombre: string;
    descripcion: string;
    servicioId: string | null;
    confirmadoPorNegocio: boolean;
    hitos: HitoEditable[];
  } {
    const origen = this.objeto(cuerpo);
    const texto = (valor: unknown) => (typeof valor === 'string' ? valor.replace(/\s+/g, ' ').trim() : '');
    const nombre = texto(origen.nombre);
    const descripcion = typeof origen.descripcion === 'string' ? origen.descripcion.trim() : '';
    const crudoServicio = origen.servicioId;
    const servicioId = crudoServicio === null || crudoServicio === undefined || crudoServicio === '' ? null : crudoServicio;
    const detalles: { campo: string; mensaje: string }[] = [];
    if (nombre.length < 3 || nombre.length > 120) detalles.push({ campo: 'nombre', mensaje: 'Entre 3 y 120 caracteres.' });
    if (descripcion.length > 1000) detalles.push({ campo: 'descripcion', mensaje: 'Hasta 1000 caracteres.' });
    if (servicioId !== null && (typeof servicioId !== 'string' || !PATRON_UUID.test(servicioId))) {
      detalles.push({ campo: 'servicioId', mensaje: 'Servicio no válido.' });
    }
    if (typeof origen.confirmadoPorNegocio !== 'boolean') {
      detalles.push({ campo: 'confirmadoPorNegocio', mensaje: 'Indica si el negocio ya confirmó estas cifras.' });
    }
    const crudos: unknown[] = Array.isArray(origen.hitos) ? origen.hitos : [];
    if (crudos.length === 0 || crudos.length > 30) detalles.push({ campo: 'hitos', mensaje: 'Entre 1 y 30 pasos.' });
    const hitos: HitoEditable[] = [];
    crudos.forEach((crudo, indice) => {
      const hito = (crudo ?? {}) as Record<string, unknown>;
      const campo = `hitos.${indice}`;
      const paso = `Paso ${indice + 1}`;
      const nombreHito = texto(hito.nombre);
      const tipo = hito.tipo as HitoCalculable['tipo'];
      const dias = Number(hito.diasDesdeServicio);
      const ventana = Number(hito.ventanaDias);
      const guia = typeof hito.guiaMensaje === 'string' ? hito.guiaMensaje.trim() : '';
      // Sin el campo (un panel anterior), el profesional: es lo que dice.
      const escalarA = (hito.escalarA === undefined || hito.escalarA === null || hito.escalarA === '' ? 'profesional' : hito.escalarA) as EscalarAProtocolo;
      if (nombreHito.length < 3 || nombreHito.length > 120) detalles.push({ campo, mensaje: `${paso}: el nombre va de 3 a 120 caracteres.` });
      if (!TIPOS_HITO.includes(tipo)) detalles.push({ campo, mensaje: `${paso}: elige seguimiento, control o aviso de nueva aplicación.` });
      if (!Number.isInteger(dias) || dias < 0 || dias > DIAS_MAXIMOS_HITO) {
        detalles.push({ campo, mensaje: `${paso}: los días van de 0 a ${DIAS_MAXIMOS_HITO}.` });
      }
      if (!Number.isInteger(ventana) || ventana < 0 || ventana > 365) detalles.push({ campo, mensaje: `${paso}: el margen va de 0 a 365 días.` });
      if (typeof hito.pideFoto !== 'boolean') detalles.push({ campo, mensaje: `${paso}: indica si pide foto.` });
      if (guia.length > 1000) detalles.push({ campo, mensaje: `${paso}: la guía va hasta 1000 caracteres.` });
      if (!ESCALAR_A_PROTOCOLO.includes(escalarA)) {
        detalles.push({ campo, mensaje: `${paso}: elige a quién se escala (profesional, auxiliar, recepción o asesora comercial).` });
      }
      hitos.push({ nombre: nombreHito, tipo, diasDesdeServicio: dias, ventanaDias: ventana, pideFoto: hito.pideFoto === true, guiaMensaje: guia, escalarA });
    });
    if (detalles.length > 0) throw new ErrorValidacion('Revisa el protocolo.', detalles);
    // Estable: dos pasos del mismo día conservan el orden en que se escribieron.
    hitos.sort((a, b) => a.diasDesdeServicio - b.diasDesdeServicio);
    return {
      nombre,
      descripcion,
      servicioId: servicioId as string | null,
      confirmadoPorNegocio: origen.confirmadoPorNegocio as boolean,
      hitos,
    };
  }

  private leerInstancia(cuerpo: unknown): {
    protocoloId: string;
    clienteId: string;
    itemOrdenId: string | null;
    profesionalId: string | null;
    ejecutadoEn: Date;
  } {
    const origen = this.objeto(cuerpo);
    const protocoloId = typeof origen.protocoloId === 'string' ? origen.protocoloId : '';
    const clienteId = typeof origen.clienteId === 'string' ? origen.clienteId : '';
    const itemOrdenId = typeof origen.itemOrdenId === 'string' ? origen.itemOrdenId : null;
    const profesionalId = typeof origen.profesionalId === 'string' ? origen.profesionalId : null;
    const ejecutadoEn = origen.ejecutadoEn ? new Date(String(origen.ejecutadoEn)) : new Date();

    const detalles: { campo: string; mensaje: string }[] = [];
    if (!protocoloId) detalles.push({ campo: 'protocoloId', mensaje: 'Indica el protocolo.' });
    if (!clienteId) detalles.push({ campo: 'clienteId', mensaje: 'Indica el cliente.' });
    const esUuid = (valor: string) => /^[0-9a-f-]{36}$/iu.test(valor);
    if (itemOrdenId && !esUuid(itemOrdenId)) detalles.push({ campo: 'itemOrdenId', mensaje: 'Ítem no válido.' });
    if (profesionalId && !esUuid(profesionalId)) {
      detalles.push({ campo: 'profesionalId', mensaje: 'Profesional no válido.' });
    }
    if (Number.isNaN(ejecutadoEn.getTime())) {
      detalles.push({ campo: 'ejecutadoEn', mensaje: 'Fecha no válida.' });
    }
    // Una fecha futura abriría un calendario que aún no puede haber empezado.
    if (ejecutadoEn.getTime() > Date.now() + 86_400_000) {
      detalles.push({ campo: 'ejecutadoEn', mensaje: 'El servicio no puede ser futuro.' });
    }
    if (detalles.length > 0) throw new ErrorValidacion('Revisa los datos.', detalles);
    return { protocoloId, clienteId, itemOrdenId, profesionalId, ejecutadoEn };
  }

  private objeto(cuerpo: unknown): Record<string, unknown> {
    if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
      throw new ErrorValidacion('El cuerpo debe ser un objeto.', [
        { campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' },
      ]);
    }
    return cuerpo as Record<string, unknown>;
  }
}

/**
 * Gating operativo de la invitación a reseñar, medido en la base:
 *
 * - **control asistido:** una cita de control con la llegada marcada
 * («asistio»), que la registra una persona;
 * - **avance del plan:** ítems ejecutados sobre ítems de sus órdenes
 *   emitidas o ejecutadas (las anuladas y los borradores no cuentan).
 *
 * Es el criterio de `candidata_resena` de `registrarCsat`no la nota.
 */
export async function medirElegibilidadResena(
  db: Pick<BaseDatos, 'query'>,
  cuentaId: string,
  clienteId: string,
): Promise<ElegibilidadResena> {
  const consulta = await db.query<{ control_asistido: boolean; ejecutados: number; total: number }>(
    `SELECT
       EXISTS (
         SELECT 1 FROM citas c
         WHERE c.cuenta_id = $1 AND c.cliente_id = $2 AND c.tipo = 'control' AND c.estado = 'asistio'
       ) AS control_asistido,
       (SELECT count(*) FILTER (WHERE i.ejecutado) FROM items_orden i
          JOIN ordenes_servicio o ON o.id = i.orden_id
         WHERE o.cuenta_id = $1 AND o.cliente_id = $2 AND o.estado IN ('emitida', 'ejecutada'))::int AS ejecutados,
       (SELECT count(*) FROM items_orden i
          JOIN ordenes_servicio o ON o.id = i.orden_id
         WHERE o.cuenta_id = $1 AND o.cliente_id = $2 AND o.estado IN ('emitida', 'ejecutada'))::int AS total`,
    [cuentaId, clienteId],
  );
  const fila = consulta.rows[0];
  const total = Number(fila?.total ?? 0);
  return {
    controlAsistido: fila?.control_asistido === true,
    avancePlan: total > 0 ? Number(fila?.ejecutados ?? 0) / total : null,
  };
}

//***********************************************************************//
//****  E-P4 (K-24): el protocolo se abre desde la marca     ****//
//***********************************************************************//

/** Lo mínimo para escribir dentro de una transacción (`pg` o PGlite en las pruebas). */
type ClienteSql = Pick<BaseDatos, 'query'>;

/** Lo que necesita el alta automática: leer, escribir en una transacción y auditar. */
export type BaseProtocolos = Pick<BaseDatos, 'query' | 'transaccion'>;
export type AuditorProtocolos = Pick<Auditor, 'registrar'>;

/** Hora local de contacto configurada por el negocio; 10 si no hay ajuste. */
export async function horaContactoDe(db: ClienteSql, cuentaId: string): Promise<number> {
  const consulta = await db.query<{ hora_seguimiento: number | null }>(
    `SELECT hora_seguimiento FROM ajustes_cuenta WHERE cuenta_id = $1`,
    [cuentaId],
  );
  return consulta.rows[0]?.hora_seguimiento ?? 10;
}

async function hitosDe(db: ClienteSql, protocoloId: string): Promise<HitoCalculable[]> {
  const hitos = await db.query<{
    id: string;
    orden: number;
    nombre: string;
    tipo: HitoCalculable['tipo'];
    dias_desde_servicio: number;
    ventana_dias: number;
    pide_foto: boolean;
  }>(
    `SELECT id, orden, nombre, tipo, dias_desde_servicio, ventana_dias, pide_foto
     FROM hitos_protocolo WHERE protocolo_id = $1 ORDER BY orden`,
    [protocoloId],
  );
  return hitos.rows.map(fila => ({
    hitoId: fila.id,
    orden: fila.orden,
    nombre: fila.nombre,
    tipo: fila.tipo,
    diasDesdeServicio: fila.dias_desde_servicio,
    ventanaDias: fila.ventana_dias,
    pideFoto: fila.pide_foto,
  }));
}

/**
 * Crea la instancia y sus tareas dentro de la transacción de quien llama. Es
 * la misma escritura para el alta manual (`instanciar`) y la automática.
 */
export async function insertarInstancia(
  clienteBd: ClienteSql,
  datos: {
    cuentaId: string;
    protocoloId: string;
    clienteId: string;
    itemOrdenId: string | null;
    profesionalId: string | null;
    ejecutadoEn: Date;
    esDemo: boolean;
  },
  calculadas: TareaCalculada[],
): Promise<string> {
  const instanciaId = randomUUID();
  await clienteBd.query(
    `INSERT INTO instancias_protocolo
       (id, cuenta_id, protocolo_id, cliente_id, item_orden_id, profesional_id, ejecutado_en, es_demo)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      instanciaId,
      datos.cuentaId,
      datos.protocoloId,
      datos.clienteId,
      datos.itemOrdenId,
      datos.profesionalId,
      datos.ejecutadoEn,
      datos.esDemo,
    ],
  );
  for (const tarea of calculadas) {
    await clienteBd.query(
      `INSERT INTO tareas_protocolo
         (id, cuenta_id, instancia_id, hito_id, tipo, nombre, objetivo_en, ventana_hasta, pide_foto, es_demo)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        randomUUID(),
        datos.cuentaId,
        instanciaId,
        tarea.hitoId,
        tarea.tipo,
        tarea.nombre,
        tarea.objetivoEn,
        tarea.ventanaHasta,
        tarea.pideFoto,
        datos.esDemo,
      ],
    );
  }
  return instanciaId;
}

export interface EntradaAutomatica {
  cuentaId: string;
  itemId: string;
  /** Quien marcó o desmarcó el ítem; `null` cuando lo recupera la vuelta programada. */
  actorId: string | null;
  solicitudId: string;
  origen: 'item_ejecutado' | 'recuperacion';
}

export interface ResultadoAutomatico {
  /** Una fila por protocolo (código) del servicio del ítem. */
  protocolos: {
    codigo: string;
    resultado: 'creada' | 'reabierta' | 'existente' | 'sin_hitos';
    instanciaId: string | null;
    tareas: number;
  }[];
  /** El servicio no tiene ningún protocolo propio: queda registrado en auditoría y se abre el seguimiento general de los días 1-3 (083). */
  sinPlantilla: boolean;
}

/**
 * Abre el protocolo del servicio de un ítem que se acaba de marcar
 * ejecutado (escenario «instancia de flujo por servicio
 * ejecutado»). Lo llama `CasosOrdenes.marcarItem` con `CRM_P4_AUTOMATICO`
 * encendido, y la vuelta programada (`trabajos-protocolos.ts`) para recuperar
 * lo que no se abrió.
 *
 * **Una sola vez.** Por cada protocolo (código) del servicio hay como
 * mucho una instancia por cliente, servicio y día del negocio, y una por
 * ítem: marcar dos veces, o marcar dos ítems del mismo servicio el mismo
 * día, no le duplica el seguimiento al cliente. Dos marcas simultáneas se
 * serializan con un candado de transacción sobre esa clave.
 *
 * Si el ítem se había desmarcado (instancia `abandonada`), la reabre con las
 * fechas recalculadas desde la marca nueva: las tareas que se cancelaron
 * vuelven a `pendiente`; las hechas no se tocan. Las versiones del protocolo
 * se respetan: una instancia nueva usa la versión activa más alta, y una
 * reabierta, la suya (los flujos iniciados siguen con su versión).
 */
export async function instanciarPorItemEjecutado(
  db: BaseProtocolos,
  auditor: AuditorProtocolos,
  entrada: EntradaAutomatica,
): Promise<ResultadoAutomatico> {
  const { cuentaId, itemId } = entrada;
  const item = await db.query<{
    servicio_id: string;
    ejecutado: boolean;
    ejecutado_en: Date | null;
    cliente_id: string;
    profesional_id: string | null;
    es_demo: boolean;
  }>(
    `SELECT i.servicio_id, i.ejecutado, i.ejecutado_en, o.cliente_id, o.profesional_id,
            (i.es_demo OR o.es_demo) AS es_demo
     FROM items_orden i
     JOIN ordenes_servicio o ON o.id = i.orden_id
     WHERE i.id = $1 AND o.cuenta_id = $2 AND o.estado IN ('emitida', 'ejecutada')`,
    [itemId, cuentaId],
  );
  const fila = item.rows[0];
  if (!fila || !fila.ejecutado || !fila.ejecutado_en) return { protocolos: [], sinPlantilla: false };

  // La versión activa más alta de cada protocolo enganchado al servicio.
  let protocolos = await db.query<{ id: string; codigo: string; servicio_id: string | null }>(
    `SELECT DISTINCT ON (codigo) id, codigo, servicio_id FROM protocolos
     WHERE cuenta_id = $1 AND servicio_id = $2 AND activo
     ORDER BY codigo, version DESC`,
    [cuentaId, fila.servicio_id],
  );
  const sinPlantilla = protocolos.rows.length === 0;
  if (sinPlantilla) {
    // «servicio sin plantilla»: el evento queda registrado
    // para que coordinación cree la plantilla, y el cliente no se queda sin
    // seguimiento: se abre el general de los días 1-3 si la
    // cuenta lo tiene activo.
    protocolos = await db.query<{ id: string; codigo: string; servicio_id: string | null }>(
      `SELECT id, codigo, servicio_id FROM protocolos
       WHERE cuenta_id = $1 AND codigo = $2 AND activo
       ORDER BY version DESC LIMIT 1`,
      [cuentaId, CODIGO_SEGUIMIENTO_GENERAL],
    );
    await auditor.registrar({
      cuentaId,
      actorId: entrada.actorId,
      accion: 'protocolo_sin_plantilla',
      recurso: 'servicio',
      recursoId: fila.servicio_id,
      solicitudId: entrada.solicitudId,
      despues: {
        itemOrdenId: itemId,
        clienteId: fila.cliente_id,
        origen: entrada.origen,
        seguimientoGeneral: protocolos.rows.length > 0,
      },
    });
    if (protocolos.rows.length === 0) return { protocolos: [], sinPlantilla: true };
  }

  const ejecutadoEn = new Date(fila.ejecutado_en);
  const dia = fechaBogota(ejecutadoEn);
  const hora = await horaContactoDe(db, cuentaId);
  const salida: ResultadoAutomatico['protocolos'] = [];

  for (const protocolo of protocolos.rows) {
    const resultado = await db.transaccion(async clienteBd => {
      await clienteBd.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
        `p4:${cuentaId}:${fila.cliente_id}:${protocolo.servicio_id ?? 'general'}:${protocolo.codigo}:${dia}`,
      ]);

      // ¿Este ítem ya abrió este protocolo (cualquier versión)?
      const delItem = await clienteBd.query<{ id: string; estado: string; protocolo_id: string }>(
        `SELECT i.id, i.estado, i.protocolo_id FROM instancias_protocolo i
         JOIN protocolos p ON p.id = i.protocolo_id
         WHERE i.cuenta_id = $1 AND i.item_orden_id = $2 AND p.codigo = $3
         ORDER BY i.creado_en DESC LIMIT 1`,
        [cuentaId, itemId, protocolo.codigo],
      );
      const previa = delItem.rows[0];
      if (previa && previa.estado === 'abandonada') {
        const calculadas = calcularTareas(ejecutadoEn, await hitosDe(clienteBd, previa.protocolo_id), hora);
        let reabiertas = 0;
        for (const tarea of calculadas) {
          const cambio = await clienteBd.query(
            `UPDATE tareas_protocolo SET estado = 'pendiente', objetivo_en = $3, ventana_hasta = $4
             WHERE instancia_id = $1 AND hito_id = $2 AND estado = 'cancelada'`,
            [previa.id, tarea.hitoId, tarea.objetivoEn, tarea.ventanaHasta],
          );
          reabiertas += cambio.rowCount ?? 0;
        }
        await clienteBd.query(`UPDATE instancias_protocolo SET estado = 'en_curso', ejecutado_en = $2 WHERE id = $1`, [
          previa.id,
          ejecutadoEn,
        ]);
        return { resultado: 'reabierta' as const, instanciaId: previa.id, tareas: reabiertas, protocoloId: previa.protocolo_id };
      }
      if (previa) return { resultado: 'existente' as const, instanciaId: previa.id, tareas: 0, protocoloId: previa.protocolo_id };

      // ¿Otro ítem del mismo servicio ya lo abrió hoy para este cliente?
      // Con el seguimiento general (sin servicio), basta uno por cliente
      // y día: dos servicios sin protocolo el mismo día comparten los
      // mismos días 1-3.
      const delDia = await clienteBd.query<{ id: string; protocolo_id: string }>(
        `SELECT i.id, i.protocolo_id FROM instancias_protocolo i
         JOIN protocolos p ON p.id = i.protocolo_id
         WHERE i.cuenta_id = $1 AND i.cliente_id = $2 AND p.servicio_id IS NOT DISTINCT FROM $3::uuid AND p.codigo = $4
           AND i.estado <> 'abandonada'
           AND (i.ejecutado_en AT TIME ZONE '${ZONA_HORARIA}')::date = $5::date
         LIMIT 1`,
        [cuentaId, fila.cliente_id, protocolo.servicio_id, protocolo.codigo, dia],
      );
      const mismoDia = delDia.rows[0];
      if (mismoDia) return { resultado: 'existente' as const, instanciaId: mismoDia.id, tareas: 0, protocoloId: mismoDia.protocolo_id };

      const hitos = await hitosDe(clienteBd, protocolo.id);
      if (hitos.length === 0) return { resultado: 'sin_hitos' as const, instanciaId: null, tareas: 0, protocoloId: protocolo.id };
      const calculadas = calcularTareas(ejecutadoEn, hitos, hora);
      const instanciaId = await insertarInstancia(
        clienteBd,
        {
          cuentaId,
          protocoloId: protocolo.id,
          clienteId: fila.cliente_id,
          itemOrdenId: itemId,
          profesionalId: fila.profesional_id,
          ejecutadoEn,
          esDemo: fila.es_demo,
        },
        calculadas,
      );
      return { resultado: 'creada' as const, instanciaId, tareas: calculadas.length, protocoloId: protocolo.id };
    });

    if (resultado.resultado !== 'existente') {
      await auditor.registrar({
        cuentaId,
        actorId: entrada.actorId,
        accion:
          resultado.resultado === 'creada'
            ? 'protocolo_instanciado'
            : resultado.resultado === 'reabierta'
              ? 'protocolo_reabierto'
              : 'protocolo_sin_hitos',
        recurso: 'cliente',
        recursoId: fila.cliente_id,
        solicitudId: entrada.solicitudId,
        despues: {
          protocoloId: resultado.protocoloId,
          instanciaId: resultado.instanciaId,
          tareas: resultado.tareas,
          itemOrdenId: itemId,
          origen: entrada.origen,
        },
      });
    }
    salida.push({
      codigo: protocolo.codigo,
      resultado: resultado.resultado,
      instanciaId: resultado.instanciaId,
      tareas: resultado.tareas,
    });
  }
  return { protocolos: salida, sinPlantilla };
}

/**
 * Detiene los protocolos que abrió un ítem cuando alguien lo desmarca.
 *
 * No borra nada: las tareas pendientes pasan a `cancelada` y la instancia a
 * `abandonada`. Las hechas (`cumplida`, `respondida`, `vencida`) se quedan
 * como están, y una tarea **escalada** tampoco se cancela: alguien reportó
 * algo y está esperando a una persona, desmarcar un ítem no lo
 * resuelve. Si el ítem se vuelve a marcar, `instanciarPorItemEjecutado` la
 * reabre.
 */
export async function detenerPorItemDesmarcado(
  db: BaseProtocolos,
  auditor: AuditorProtocolos,
  entrada: Omit<EntradaAutomatica, 'origen'>,
): Promise<{ instancias: number; tareasCanceladas: number }> {
  const detenidas = await db.transaccion(async clienteBd => {
    const instancias = await clienteBd.query<{ id: string; cliente_id: string }>(
      `SELECT id, cliente_id FROM instancias_protocolo
       WHERE cuenta_id = $1 AND item_orden_id = $2 AND estado = 'en_curso'
       FOR UPDATE`,
      [entrada.cuentaId, entrada.itemId],
    );
    const salida: { instanciaId: string; clienteId: string; canceladas: number }[] = [];
    for (const instancia of instancias.rows) {
      const canceladas = await clienteBd.query(
        `UPDATE tareas_protocolo SET estado = 'cancelada'
         WHERE instancia_id = $1 AND estado IN ('pendiente', 'enviada') AND escalada_en IS NULL`,
        [instancia.id],
      );
      await clienteBd.query(`UPDATE instancias_protocolo SET estado = 'abandonada' WHERE id = $1`, [instancia.id]);
      salida.push({ instanciaId: instancia.id, clienteId: instancia.cliente_id, canceladas: canceladas.rowCount ?? 0 });
    }
    return salida;
  });

  for (const detenida of detenidas) {
    await auditor.registrar({
      cuentaId: entrada.cuentaId,
      actorId: entrada.actorId,
      accion: 'protocolo_detenido',
      recurso: 'cliente',
      recursoId: detenida.clienteId,
      solicitudId: entrada.solicitudId,
      despues: { instanciaId: detenida.instanciaId, itemOrdenId: entrada.itemId, tareasCanceladas: detenida.canceladas },
    });
  }
  return {
    instancias: detenidas.length,
    tareasCanceladas: detenidas.reduce((suma, detenida) => suma + detenida.canceladas, 0),
  };
}
