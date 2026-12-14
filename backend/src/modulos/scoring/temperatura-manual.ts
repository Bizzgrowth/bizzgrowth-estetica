import type { PoolClient } from 'pg';
import type { NivelTemperatura } from '../crm/etiquetas-temperatura';

/**
 * cuánto dura una temperatura puesta a mano.
 *
 * La pone una persona en cualquiera de tres sitios (la ficha del panel de Chatwoot, la etiqueta `frio`, `tibio` o
 * `caliente` de la conversación, o el tablero del CRM) y el recálculo automático no la cambia. Vuelve a ser automática
 * cuando:
 *  1. una persona la cambia otra vez (la última decisión manda, la tome donde la tome);
 *  2. una persona pulsa «Volver a automática» (ficha de Chatwoot o ficha del lead en el CRM) o quita esa etiqueta de la
 *     conversación sin poner otra;
 *  3. una persona mueve la tarjeta a otra etapa del pipeline (desde el CRM, el menú o la ficha de Chatwoot, o una regla
 *     de etiqueta que puso una persona): el caso cambió y la temperatura vuelve a calcularse.
 * El pipeline automático NO la suelta al mover la tarjeta: mueve cientos de tarjetas al día, entre ellas el seguimiento diario, y la decisión de la asesora no duraría ni un día.
 *
 * Al soltarla por un cambio de etapa queda la temperatura que da el puntaje guardado con los umbrales de la cuenta (la
 * misma regla que `CasosScoring.soltarNivel`); el recálculo siguiente la pone al día.
 */
export async function soltarTemperaturaPorCambioDeEtapa(
  cliente: Pick<PoolClient, 'query'>,
  cuentaId: string,
  leadId: string,
): Promise<{ antes: NivelTemperatura; despues: NivelTemperatura } | null> {
  const r = await cliente.query<{ antes: NivelTemperatura; despues: NivelTemperatura }>(
    `WITH previo AS (
       SELECT s.lead_id, s.nivel_fijado AS antes,
              CASE WHEN s.score >= coalesce(u.umbral_caliente, 70) THEN 'caliente'
                   WHEN s.score >= coalesce(u.umbral_tibio, 40) THEN 'tibio'
                   ELSE 'frio' END AS despues
         FROM lead_scores s LEFT JOIN umbrales_scoring u ON u.cuenta_id = s.cuenta_id
        WHERE s.lead_id = $1 AND s.cuenta_id = $2 AND s.nivel_fijado IS NOT NULL
        FOR UPDATE OF s
     )
     UPDATE lead_scores s
        SET nivel = previo.despues, nivel_fijado = NULL, fijado_por_chatwoot_id = NULL, fijado_por_nombre = NULL,
            fijado_en = NULL, fijado_vista = NULL, fijado_por_usuario_id = NULL
       FROM previo
      WHERE s.lead_id = previo.lead_id
      RETURNING previo.antes, previo.despues`,
    [leadId, cuentaId],
  );
  return r.rows[0] ?? null;
}
