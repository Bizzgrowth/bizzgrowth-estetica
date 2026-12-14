import { randomUUID } from 'crypto';
import type { BaseDatos } from '../../nucleo/base-datos';
import { PROTOCOLO_SEGUIMIENTO_GENERAL, PROTOCOLOS_SEMILLA } from './protocolos-semilla';

/**
 * Deja la cuenta con los cinco protocolos de arranque y el
 * seguimiento general de los días 1-3 para el servicio sin protocolo
 * propio.
 *
 * Va aquí y no en el SQL de la migración por lo mismo que el scoring: el
 * migrador corre antes que la semilla, así que un `INSERT ... SELECT FROM
 * cuentas` no encontraría ninguna cuenta en una instalación nueva.
 *
 * Es idempotente: si la cuenta ya tiene el protocolo con esa versión, no se
 * toca. Así no se pisa lo que el negocio haya ajustado.
 *
 * Los protocolos entran con `confirmado_por_negocio = false` porque las cifras
 * definitivas las entrega el profesional responsable por escrito. Se
 * ejecutan igual —el negocio necesita el seguimiento desde el primer día— pero
 * el panel muestra que están pendientes de confirmar.
 */
export async function sembrarProtocolos(db: BaseDatos, cuentaId: string): Promise<void> {
  for (const semilla of [...PROTOCOLOS_SEMILLA, PROTOCOLO_SEGUIMIENTO_GENERAL]) {
    const existente = await db.query<{ id: string }>(
      `SELECT id FROM protocolos WHERE cuenta_id = $1 AND codigo = $2 AND version = 1`,
      [cuentaId, semilla.codigo],
    );
    if ((existente.rowCount ?? 0) > 0) continue;

    // Se engancha al servicio por nombre si existe en el catálogo; si no,
    // el protocolo queda general y se asocia a mano. No se crea el
    // servicio: el catálogo lo define el negocio.
    let servicioId: string | null = null;
    for (const nombre of semilla.servicios) {
      const servicio = await db.query<{ id: string }>(
        `SELECT id FROM servicios WHERE cuenta_id = $1 AND nombre = $2 AND activo`,
        [cuentaId, nombre],
      );
      servicioId = servicio.rows[0]?.id ?? null;
      if (servicioId) break;
    }

    const protocoloId = randomUUID();
    await db.query(
      `INSERT INTO protocolos
         (id, cuenta_id, codigo, nombre, descripcion, servicio_id, version, confirmado_por_negocio, fuente)
       VALUES ($1,$2,$3,$4,$5,$6,1,false,$7)`,
      [
        protocoloId,
        cuentaId,
        semilla.codigo,
        semilla.nombre,
        semilla.descripcion,
        servicioId,
        semilla.fuente,
      ],
    );

    for (const hito of semilla.hitos) {
      await db.query(
        `INSERT INTO hitos_protocolo
           (id, protocolo_id, orden, nombre, tipo, dias_desde_servicio, ventana_dias, pide_foto, guia_mensaje, escalar_a)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          randomUUID(),
          protocoloId,
          hito.orden,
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
  }
}
