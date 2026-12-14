import { describirLimites, type PrecioDecibleAgente } from '../../comun/contratos';
import type { BaseDatos } from '../../nucleo/base-datos';
import { hoyBogota } from './reglas-precio';

type Consultable = Pick<BaseDatos, 'query'>;

/**
 * El ÚNICO camino por el que un precio de servicio puede salir hacia el agente de IA (CATALOGO-AGENTE,
 * ). Vive en el módulo de precios para que la regla «solo el módulo de precios lee esas tablas»
 * (`backend/test/precios.test.ts`) siga siendo cierta.
 *
 * Devuelve las reglas VIGENTES HOY (zona del negocio) solo de los servicios que el negocio marcó con
 * `servicio_ficha_agente.precio_decible = true`, que nace en false para todos (064). Mientras nadie lo
 * encienda, devuelve un mapa vacío: la configuración P1 («prohibición de revelar precios») quedan como
 * estaban. Encenderlo es una decisión del negocio que se toma en el panel, en «Servicios» › «Precios y condiciones» (`servicio:administrar`).
 * Los servicios [EJEMPLO] nunca salen.
 *
 * con la casilla marcada, si el servicio NO tiene ninguna regla por
 * cantidad o zona (ni vigente ni vencida ni futura: el negocio no usa reglas para él), el agente dice el precio del
 * servicio (`servicios.precio_referencia_cop`, mayor que 0). Una sola fuente: no se copia a otra tabla. Con la
 * casilla sin marcar, no sale ningún precio.
 */
export async function preciosDeciblesVigentes(
  db: Consultable,
  cuentaId: string,
  servicioIds: readonly string[],
  hoy: string = hoyBogota(),
): Promise<Map<string, PrecioDecibleAgente[]>> {
  const mapa = new Map<string, PrecioDecibleAgente[]>();
  if (!servicioIds.length) return mapa;
  const filas = await db.query<{
    servicio_id: string; tipo: 'por_cantidad' | 'por_rango' | 'por_zona'; cantidad_desde: number | null; cantidad_hasta: number | null;
    zona: string | null; unidad: string; valor_cop: number; forma_valor: 'total' | 'por_unidad'; vigente_hasta: string | null;
  }>(
    `SELECT pp.servicio_id, pp.tipo, pp.cantidad_desde, pp.cantidad_hasta, pp.zona, pp.unidad, pp.valor_cop, pp.forma_valor,
            to_char(pp.vigente_hasta, 'YYYY-MM-DD') AS vigente_hasta
       FROM precios_servicio pp
       JOIN servicios p ON p.id = pp.servicio_id
       JOIN servicio_ficha_agente f ON f.servicio_id = p.id AND f.precio_decible = true
      WHERE pp.cuenta_id = $1
        AND pp.servicio_id = ANY($2::uuid[])
        AND p.activo AND NOT p.es_demo
        AND p.nombre NOT LIKE '[EJEMPLO]%' AND p.codigo NOT LIKE 'EJEMPLO-%'
        AND pp.vigente_desde <= $3::date AND (pp.vigente_hasta IS NULL OR pp.vigente_hasta >= $3::date)
      ORDER BY pp.servicio_id, pp.tipo, pp.cantidad_desde NULLS LAST, lower(pp.zona) NULLS LAST`,
    [cuentaId, [...servicioIds], hoy],
  );
  for (const f of filas.rows) {
    const lista = mapa.get(f.servicio_id) ?? [];
    lista.push({
      descripcion: describirLimites({ tipo: f.tipo, cantidadDesde: f.cantidad_desde, cantidadHasta: f.cantidad_hasta, zona: f.zona, unidad: f.unidad }),
      valorCop: Number(f.valor_cop),
      formaValor: f.forma_valor,
      unidad: f.unidad,
      vigenteHasta: f.vigente_hasta,
    });
    mapa.set(f.servicio_id, lista);
  }
  const sinReglas = servicioIds.filter(id => !mapa.has(id));
  if (!sinReglas.length) return mapa;
  const delServicio = await db.query<{ id: string; precio: number }>(
    `SELECT p.id, p.precio_referencia_cop AS precio
       FROM servicios p
       JOIN servicio_ficha_agente f ON f.servicio_id = p.id AND f.precio_decible = true
      WHERE p.cuenta_id = $1
        AND p.id = ANY($2::uuid[])
        AND p.activo AND NOT p.es_demo
        AND p.nombre NOT LIKE '[EJEMPLO]%' AND p.codigo NOT LIKE 'EJEMPLO-%'
        AND p.precio_referencia_cop > 0
        AND NOT EXISTS (SELECT 1 FROM precios_servicio pp WHERE pp.servicio_id = p.id)`,
    [cuentaId, sinReglas],
  );
  for (const f of delServicio.rows) {
    mapa.set(f.id, [{ descripcion: 'Precio', valorCop: Number(f.precio), formaValor: 'total', unidad: 'unidad', vigenteHasta: null }]);
  }
  return mapa;
}
