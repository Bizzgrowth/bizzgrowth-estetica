import { ErrorConfiguracionMensajeria } from '../../integraciones/chatwoot';
import type { BaseDatos } from '../../nucleo/base-datos';

/**
 * **una plantilla sale siempre por la bandeja de su WABA.** Dos líneas de WhatsApp
 * son WABAs distintas y Meta aprueba las plantillas por WABA: `recordatorio_cita_v1` existe en una línea y no en
 * la otra, y `rmk_dia1…` existe en las dos con ids distintos. La bandeja de cada una es la que guardó la lectura de la bandeja
 * (`plantillas_whatsapp.bandeja_origen`, /050 y 103).
 *
 * Para los avisos que salen con una plantilla fija (confirmación y recordatorios de cita, aviso al profesional), que hasta
 * hoy salían por `CHATWOOT_INBOX_ID` sin mirar de qué WABA era la plantilla:
 *  · aprobada y activa en UNA bandeja → esa;
 *  · en ninguna (el CRM nunca la leyó de una bandeja) → `undefined`: como hasta hoy, la del conector (`CHATWOOT_INBOX_ID`),
 *    que de todos modos comprueba en esa bandeja que esté aprobada antes de escribir;
 *  · aprobada en VARIAS bandejas → no se adivina la línea: no se escribe nada (`ErrorConfiguracionMensajeria`, reintentable),
 *    y el mensaje dice cuáles. Hay que retirar la copia que sobra o renombrar la plantilla en una de las WABAs.
 *
 * Solo lee la base del CRM. Nunca lanza otra cosa que ese error de configuración.
 */
export async function bandejaDePlantilla(db: BaseDatos, cuentaId: string, nombre: string, idioma?: string | null): Promise<string | undefined> {
  const filas = await db.query<{ bandeja_origen: string }>(
    `SELECT DISTINCT bandeja_origen FROM plantillas_whatsapp
     WHERE cuenta_id = $1 AND nombre = $2 AND ($3::text IS NULL OR idioma = $3)
       AND bandeja_origen IS NOT NULL AND activa AND estado = 'aprobada'
     ORDER BY bandeja_origen`,
    [cuentaId, nombre, idioma ?? null],
  );
  const bandejas = filas.rows.map(f => f.bandeja_origen);
  if (bandejas.length === 0) return undefined;
  if (bandejas.length === 1) return bandejas[0];
  throw new ErrorConfiguracionMensajeria(
    `La plantilla «${nombre}» está aprobada en varias líneas (${bandejas.join(', ')}): no sabemos por cuál debe salir, así que no se escribió nada.`,
  );
}
