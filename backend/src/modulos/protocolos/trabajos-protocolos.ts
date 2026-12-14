import { ZONA_HORARIA } from '../../nucleo/zona';
import { randomUUID } from 'crypto';
import type { Logger } from '@nestjs/common';
import { estadoDelInterruptor, modoDelInterruptor } from '../interruptores/estado';
import type { Auditor } from '../../nucleo/auditor';
import type { BaseDatos } from '../../nucleo/base-datos';
import type { Colas } from '../../nucleo/colas';
import type { EntradaAutomatica, ResultadoAutomatico } from './casos-protocolos';
import { fechaBogota } from './motor-protocolos';
import { CODIGO_SEGUIMIENTO_GENERAL } from './protocolos-semilla';

/**
 * Vuelta programada del seguimiento de los protocolos (E-P4, K-26;
 * parte que no depende de Meta).
 *
 * Cada hora, en el worker:
 *
 * 1. **Recupera** las instancias que no se abrieron al marcar el ítem (un
 *    fallo, o ítems marcados con el interruptor apagado en los últimos
 *    `DIAS_RECUPERACION` días). Es la ruta de recuperación de K-24.
 * 2. **Llamada:** al cierre del día 3 (del negocio) sin ninguna respuesta
 *    registrada en los seguimientos de los días 1-3, la última de esas tareas
 *    se escala con el motivo `MOTIVO_LLAMADA`: es la «tarea de contacto
 * telefónico para la auxiliar» de. Se escala una tarea que ya
 *    existe porque el esquema no admite otra tarea del mismo hito
 *    (`tarea_hito_unica`) y la columna `escalada_en` está pensada para esto
 *    (protocolos: «silencio al cierre del día 3»). Los festivos y los
 * domingos no la corren.
 * 3. **Vence** las tareas de seguimiento abiertas cuyo día ya cerró. Solo las
 *    de tipo `seguimiento`: los controles y las reactivaciones vencidos los
 *    deducen P5 (`control_vencido`) y el panel de la ventana, y cambiarles el
 *    estado los sacaría de esos segmentos.
 *
 * **Idempotente:** no inserta filas; cada escritura lleva en el `WHERE` la
 * misma condición que la decidió, así que repetir la vuelta (reintento,
 * redespliegue, dos workers) no cambia nada más. **Nunca lanza:** un fallo se
 * cuenta y se registra, y la vuelta siguiente lo vuelve a intentar; no hay
 * reintentos de BullMQ que repetir sin fin.
 *
 * Todo depende de «Abrir los seguimientos solos» (Seguimiento, interruptor `protocolos_automaticos`, 195; apagado por
 * defecto). `CRM_P4_AUTOMATICO=apagado` lo frena en el servidor.
 */

/** Freno del servidor de la automatización de P4: alta desde la marca (K-24) y esta vuelta (K-26). */
export const INTERRUPTOR_P4_AUTOMATICO = 'CRM_P4_AUTOMATICO';

/** `encendido`, `apagado` (vacío) o `desconocido` (cualquier otro valor, que cuenta como apagado). */
export function estadoP4Automatico(entorno: NodeJS.ProcessEnv = process.env): 'encendido' | 'apagado' | 'desconocido' {
  const modo = modoDelInterruptor('protocolos_automaticos', entorno);
  return modo === 'encendido' || modo === 'desconocido' ? modo : 'apagado';
}

export function p4Automatico(entorno: NodeJS.ProcessEnv = process.env): boolean {
  return estadoP4Automatico(entorno) === 'encendido';
}

export const TRABAJO_SEGUIMIENTO_PROTOCOLOS = 'protocolos:seguimiento';

/** A los 5 minutos de cada hora del negocio: la llamada aparece en la primera hora del día 4. */
export const CRON_SEGUIMIENTO_PROTOCOLOS = '5 * * * *';

/**
 * Días hacia atrás que mira la vuelta para recuperar instancias y para crear
 * la llamada. Más atrás, una llamada de «¿cómo sigues?» ya no es el
 * seguimiento de los días 1-3. Es un valor de arranque, no una
 * regla del negocio.
 */
export const DIAS_RECUPERACION = 7;

export const MOTIVO_LLAMADA = 'Llamar por teléfono: sin respuesta al cierre del día 3';

/** Tope de instancias por vuelta: el volumen del negocio es de decenas al día. */
const TOPE_POR_VUELTA = 2000;

const DIA_MS = 86_400_000;
const HECHAS = new Set(['respondida', 'cumplida']);
const ABIERTAS = new Set(['pendiente', 'enviada']);

export interface TareaSeguimiento {
  id: string;
  /** Orden del hito en el protocolo. */
  orden: number;
  objetivoEn: Date;
  ventanaHasta: Date;
  estado: string;
  escalada: boolean;
}

export interface InstanciaSeguimiento {
  instanciaId: string;
  cuentaId: string;
  ejecutadoEn: Date;
  /** Solo las tareas de tipo `seguimiento`. */
  tareas: TareaSeguimiento[];
}

export interface DecisionSeguimiento {
  vencer: string[];
  llamar: { tareaId: string; instanciaId: string; cuentaId: string }[];
}

/** AAAA-MM-DD más `dias` días de calendario. */
function sumarDias(fecha: string, dias: number): string {
  const momento = new Date(`${fecha}T00:00:00Z`);
  momento.setUTCDate(momento.getUTCDate() + dias);
  return momento.toISOString().slice(0, 10);
}

/** Último día (del negocio) del seguimiento de los días 1-3: el mismo cálculo que `calcularTareas`. */
export function diaTres(ejecutadoEn: Date): string {
  return fechaBogota(new Date(ejecutadoEn.getTime() + 3 * DIA_MS));
}

/**
 * Qué hacer en esta vuelta, sin base ni reloj: todo sale de `ahora` en
 * la zona horaria del negocio, para poder probar el día 1, 2, 3 y un festivo con fechas
 * simuladas.
 */
export function decidirSeguimiento(
  instancias: InstanciaSeguimiento[],
  ahora: Date,
  diasRecuperacion: number = DIAS_RECUPERACION,
): DecisionSeguimiento {
  const hoy = fechaBogota(ahora);
  const desde = sumarDias(hoy, -diasRecuperacion);
  const decision: DecisionSeguimiento = { vencer: [], llamar: [] };

  for (const instancia of instancias) {
    const dia3 = diaTres(instancia.ejecutadoEn);
    const primeros = instancia.tareas.filter(tarea => fechaBogota(tarea.objetivoEn) <= dia3);
    const sinRespuesta = primeros.length > 0 && !primeros.some(tarea => HECHAS.has(tarea.estado) || tarea.escalada);

    let llamada: string | null = null;
    if (dia3 < hoy && dia3 >= desde && sinRespuesta) {
      const ultima = [...primeros].sort((a, b) => b.orden - a.orden)[0]!;
      if (ABIERTAS.has(ultima.estado) || ultima.estado === 'vencida') {
        llamada = ultima.id;
        decision.llamar.push({ tareaId: ultima.id, instanciaId: instancia.instanciaId, cuentaId: instancia.cuentaId });
      }
    }

    for (const tarea of instancia.tareas) {
      if (tarea.id === llamada) continue;
      // «Al cierre del día»: vence cuando el día del negocio de su ventana ya pasó, no a la hora del contacto.
      if (ABIERTAS.has(tarea.estado) && !tarea.escalada && fechaBogota(tarea.ventanaHasta) < hoy) {
        decision.vencer.push(tarea.id);
      }
    }
  }
  return decision;
}

export interface ResumenVuelta {
  estado: 'apagado' | 'en_curso' | 'hecha';
  recuperadas: number;
  llamadas: number;
  vencidas: number;
  fallidas: number;
}

type InstanciarItem = (entrada: EntradaAutomatica) => Promise<ResultadoAutomatico>;

/**
 * Ítems ejecutados hace poco cuyo protocolo no se abrió (ni por el ítem ni por
 * otro del mismo día). Si el servicio no tiene protocolo propio, el que
 * falta es el seguimiento general de los días 1-3, con la
 * misma regla de «uno por cliente y día» que usa `instanciarPorItemEjecutado`.
 */
const SQL_SIN_INSTANCIA = `
  SELECT i.id, o.cuenta_id
  FROM items_orden i
  JOIN ordenes_servicio o ON o.id = i.orden_id
  WHERE i.ejecutado AND i.ejecutado_en >= $1
    AND NOT i.es_demo AND NOT o.es_demo
    AND o.estado IN ('emitida', 'ejecutada')
    AND (
      EXISTS (
        SELECT 1 FROM protocolos p
        WHERE p.cuenta_id = o.cuenta_id AND p.servicio_id = i.servicio_id AND p.activo
          AND EXISTS (SELECT 1 FROM hitos_protocolo h WHERE h.protocolo_id = p.id)
          AND NOT EXISTS (
            SELECT 1 FROM instancias_protocolo x JOIN protocolos px ON px.id = x.protocolo_id
            WHERE x.item_orden_id = i.id AND px.codigo = p.codigo AND x.estado <> 'abandonada')
          AND NOT EXISTS (
            SELECT 1 FROM instancias_protocolo y JOIN protocolos py ON py.id = y.protocolo_id
            WHERE y.cuenta_id = o.cuenta_id AND y.cliente_id = o.cliente_id
              AND py.servicio_id = i.servicio_id AND py.codigo = p.codigo
              AND y.estado <> 'abandonada'
              AND (y.ejecutado_en AT TIME ZONE '${ZONA_HORARIA}')::date = (i.ejecutado_en AT TIME ZONE '${ZONA_HORARIA}')::date))
      OR (
        NOT EXISTS (
          SELECT 1 FROM protocolos p
          WHERE p.cuenta_id = o.cuenta_id AND p.servicio_id = i.servicio_id AND p.activo)
        AND EXISTS (
          SELECT 1 FROM protocolos g
          WHERE g.cuenta_id = o.cuenta_id AND g.codigo = '${CODIGO_SEGUIMIENTO_GENERAL}' AND g.activo
            AND EXISTS (SELECT 1 FROM hitos_protocolo h WHERE h.protocolo_id = g.id))
        AND NOT EXISTS (
          SELECT 1 FROM instancias_protocolo x JOIN protocolos px ON px.id = x.protocolo_id
          WHERE x.cuenta_id = o.cuenta_id AND px.codigo = '${CODIGO_SEGUIMIENTO_GENERAL}' AND x.estado <> 'abandonada'
            AND (x.item_orden_id = i.id
                 OR (x.cliente_id = o.cliente_id
                     AND (x.ejecutado_en AT TIME ZONE '${ZONA_HORARIA}')::date = (i.ejecutado_en AT TIME ZONE '${ZONA_HORARIA}')::date)))))
  ORDER BY i.ejecutado_en
  LIMIT $2`;

/** Instancias en curso con algún seguimiento abierto y sin escalar, las más urgentes primero. */
const SQL_SEGUIMIENTOS = `
  SELECT i.id AS instancia_id, i.cuenta_id, i.ejecutado_en,
         t.id, h.orden, t.objetivo_en, t.ventana_hasta, t.estado, t.escalada_en
  FROM instancias_protocolo i
  JOIN tareas_protocolo t ON t.instancia_id = i.id AND t.tipo = 'seguimiento'
  JOIN hitos_protocolo h ON h.id = t.hito_id
  WHERE i.id IN (
    SELECT a.instancia_id FROM tareas_protocolo a
    JOIN instancias_protocolo b ON b.id = a.instancia_id
    WHERE a.tipo = 'seguimiento' AND a.estado IN ('pendiente', 'enviada') AND a.escalada_en IS NULL
      AND b.estado = 'en_curso' AND NOT b.es_demo
    GROUP BY a.instancia_id
    ORDER BY min(a.ventana_hasta)
    LIMIT $1)
  ORDER BY i.id, h.orden`;

/** La llamada: la misma condición que la decidió, repetida en el WHERE. Le llega a la auxiliar. */
const SQL_LLAMAR = `
  UPDATE tareas_protocolo t
  SET estado = 'pendiente', escalada_en = $2, motivo_escalada = $3, escalada_a = 'auxiliar'
  WHERE t.id = $1 AND t.tipo = 'seguimiento' AND t.escalada_en IS NULL
    AND t.estado IN ('pendiente', 'enviada', 'vencida')
    AND EXISTS (
      SELECT 1 FROM instancias_protocolo i
      WHERE i.id = t.instancia_id AND i.estado = 'en_curso'
        AND ((i.ejecutado_en + interval '3 days') AT TIME ZONE '${ZONA_HORARIA}')::date < $4::date)
    AND NOT EXISTS (
      SELECT 1 FROM tareas_protocolo o
      WHERE o.instancia_id = t.instancia_id AND o.tipo = 'seguimiento'
        AND (o.estado IN ('respondida', 'cumplida') OR o.escalada_en IS NOT NULL))
  RETURNING t.id, t.cuenta_id`;

/** Vencer: solo seguimientos abiertos, sin escalar y con el día de su ventana ya cerrado. */
const SQL_VENCER = `
  UPDATE tareas_protocolo
  SET estado = 'vencida'
  WHERE id = ANY($1::uuid[]) AND tipo = 'seguimiento'
    AND estado IN ('pendiente', 'enviada') AND escalada_en IS NULL
    AND (ventana_hasta AT TIME ZONE '${ZONA_HORARIA}')::date < $2::date
  RETURNING id, cuenta_id`;

export class TrabajosProtocolos {
  private enCurso: Promise<ResumenVuelta> | null = null;

  constructor(
    private readonly db: Pick<BaseDatos, 'query'>,
    private readonly auditor: Pick<Auditor, 'registrar'>,
    private readonly instanciarItem: InstanciarItem,
    private readonly entorno: NodeJS.ProcessEnv = process.env,
    private readonly log: Pick<Logger, 'log' | 'warn'> | null = null,
  ) {}

  /** Una vuelta; si ya hay una en curso en este proceso, no se monta otra encima. */
  vuelta(ahora: Date = new Date()): Promise<ResumenVuelta> {
    const vacio = (estado: ResumenVuelta['estado']): ResumenVuelta => ({ estado, recuperadas: 0, llamadas: 0, vencidas: 0, fallidas: 0 });
    if (!p4Automatico(this.entorno)) return Promise.resolve(vacio('apagado'));
    if (this.enCurso) return Promise.resolve(vacio('en_curso'));
    this.enCurso = this.hacer(ahora)
      .catch(error => {
        this.log?.warn(`La vuelta de seguimiento de protocolos falló: ${(error as Error).message}`);
        return { ...vacio('hecha'), fallidas: 1 };
      })
      .finally(() => {
        this.enCurso = null;
      });
    return this.enCurso;
  }

  private async hacer(ahora: Date): Promise<ResumenVuelta> {
    const resumen: ResumenVuelta = { estado: 'hecha', recuperadas: 0, llamadas: 0, vencidas: 0, fallidas: 0 };
    // Un identificador por vuelta: todo lo que escriba queda unido en la auditoría.
    const solicitudId = randomUUID();
    const hoy = fechaBogota(ahora);

    // 1 · Recuperar lo que no se abrió al marcar.
    const desde = new Date(ahora.getTime() - DIAS_RECUPERACION * DIA_MS);
    const sinInstancia = await this.db.query<{ id: string; cuenta_id: string }>(SQL_SIN_INSTANCIA, [desde, TOPE_POR_VUELTA]);
    for (const fila of sinInstancia.rows) {
      try {
        const resultado = await this.instanciarItem({
          cuentaId: fila.cuenta_id,
          itemId: fila.id,
          actorId: null,
          solicitudId,
          origen: 'recuperacion',
        });
        resumen.recuperadas += resultado.protocolos.filter(p => p.resultado === 'creada' || p.resultado === 'reabierta').length;
      } catch (error) {
        resumen.fallidas += 1;
        this.log?.warn(`No se pudo abrir el protocolo del ítem ${fila.id}: ${(error as Error).message}`);
      }
    }

    // 2 · Decidir con las fechas del negocio.
    const instancias = await this.cargar();
    const decision = decidirSeguimiento(instancias, ahora);

    // 3 · Llamadas primero: la tarea elegida no se vence.
    for (const llamada of decision.llamar) {
      try {
        const cambio = await this.db.query<{ id: string; cuenta_id: string }>(SQL_LLAMAR, [llamada.tareaId, ahora, MOTIVO_LLAMADA, hoy]);
        if ((cambio.rowCount ?? 0) === 0) continue;
        resumen.llamadas += 1;
        await this.auditor.registrar({
          cuentaId: llamada.cuentaId,
          actorId: null,
          accion: 'seguimiento_llamada_programada',
          recurso: 'tarea_protocolo',
          recursoId: llamada.tareaId,
          solicitudId,
          despues: { instanciaId: llamada.instanciaId, motivo: MOTIVO_LLAMADA },
        });
      } catch (error) {
        resumen.fallidas += 1;
        this.log?.warn(`No se pudo programar la llamada de la tarea ${llamada.tareaId}: ${(error as Error).message}`);
      }
    }

    // 4 · Vencer, con un registro por cuenta.
    if (decision.vencer.length > 0) {
      try {
        const vencidas = await this.db.query<{ id: string; cuenta_id: string }>(SQL_VENCER, [decision.vencer, hoy]);
        const porCuenta = new Map<string, string[]>();
        for (const fila of vencidas.rows) porCuenta.set(fila.cuenta_id, [...(porCuenta.get(fila.cuenta_id) ?? []), fila.id]);
        for (const [cuentaId, ids] of porCuenta) {
          resumen.vencidas += ids.length;
          await this.auditor.registrar({
            cuentaId,
            actorId: null,
            accion: 'seguimientos_vencidos',
            recurso: 'tarea_protocolo',
            recursoId: null,
            solicitudId,
            despues: { tareas: ids.length, ids, dia: hoy },
          });
        }
      } catch (error) {
        resumen.fallidas += 1;
        this.log?.warn(`No se pudieron vencer los seguimientos: ${(error as Error).message}`);
      }
    }

    if (resumen.recuperadas + resumen.llamadas + resumen.vencidas + resumen.fallidas > 0) {
      this.log?.log(
        `Seguimiento de protocolos: ${resumen.recuperadas} recuperadas, ${resumen.llamadas} llamadas, ${resumen.vencidas} vencidas, ${resumen.fallidas} fallidas.`,
      );
    }
    return resumen;
  }

  private async cargar(): Promise<InstanciaSeguimiento[]> {
    const filas = await this.db.query<{
      instancia_id: string;
      cuenta_id: string;
      ejecutado_en: Date;
      id: string;
      orden: number;
      objetivo_en: Date;
      ventana_hasta: Date;
      estado: string;
      escalada_en: Date | null;
    }>(SQL_SEGUIMIENTOS, [TOPE_POR_VUELTA]);
    const porInstancia = new Map<string, InstanciaSeguimiento>();
    for (const fila of filas.rows) {
      const instancia = porInstancia.get(fila.instancia_id) ?? {
        instanciaId: fila.instancia_id,
        cuentaId: fila.cuenta_id,
        ejecutadoEn: new Date(fila.ejecutado_en),
        tareas: [],
      };
      instancia.tareas.push({
        id: fila.id,
        orden: Number(fila.orden),
        objetivoEn: new Date(fila.objetivo_en),
        ventanaHasta: new Date(fila.ventana_hasta),
        estado: fila.estado,
        escalada: fila.escalada_en !== null,
      });
      porInstancia.set(fila.instancia_id, instancia);
    }
    return [...porInstancia.values()];
  }
}

/**
 * Registra la vuelta en las colas. Lo llama `CasosProtocolos.onModuleInit`
 * (un proveedor que ya está en `app.module.ts`). El manejador se registra
 * siempre; la programación, solo con el interruptor encendido (si quedó
 * programada de antes, el manejador no hace nada con él apagado).
 */
export function registrarTrabajosProtocolos(
  colas: Pick<Colas, 'registrar' | 'programar'>,
  trabajos: TrabajosProtocolos,
  log: Pick<Logger, 'log' | 'warn'>,
  entorno: NodeJS.ProcessEnv = process.env,
): void {
  colas.registrar(TRABAJO_SEGUIMIENTO_PROTOCOLOS, () => trabajos.vuelta());
  const estado = estadoP4Automatico(entorno);
  if (estado === 'desconocido') log.warn(`${INTERRUPTOR_P4_AUTOMATICO} solo admite «encendido», «apagado» o «panel»: queda apagado.`);
  // Sin freno del servidor se programa siempre: el negocio lo enciende en Seguimiento y cada vuelta lo mira.
  if (estadoDelInterruptor('protocolos_automaticos', entorno).origen === 'freno') return;
  colas
    .programar('scheduled', TRABAJO_SEGUIMIENTO_PROTOCOLOS, CRON_SEGUIMIENTO_PROTOCOLOS)
    .catch(error => log.warn(`No se pudo programar ${TRABAJO_SEGUIMIENTO_PROTOCOLOS}: ${(error as Error).message}`));
  log.log(`Seguimiento de protocolos programado (${CRON_SEGUIMIENTO_PROTOCOLOS}); actúa si «Abrir los seguimientos solos» está encendido.`);
}
