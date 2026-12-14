import type { BaseDatos } from '../../nucleo/base-datos';

// Archivo aparte, sin clases: casos-crm lo importa y traer casos-ia-datos armaba un ciclo de importaciones que dejaba
// a CasosFichaIa sin resolver al arrancar Nest.
/**
 * El único escritor del precio de la asesoría (`ajustes_cuenta.costo_asesoria_cop`). Lo usan «Inteligencia
 * artificial › Asesoría» y «Servicios» al guardar el servicio de asesoría; la base copia el valor a la
 * fila de ese servicio (`ajustes_asesoria_a_servicio`).
 */
export async function fijarPrecioAsesoria(db: Pick<BaseDatos, 'query'>, cuentaId: string, precioCop: number | null): Promise<void> {
  await db.query(`UPDATE ajustes_cuenta SET costo_asesoria_cop = $2 WHERE cuenta_id = $1`, [cuentaId, precioCop]);
}
