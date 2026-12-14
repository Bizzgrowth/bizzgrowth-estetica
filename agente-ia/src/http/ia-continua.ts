import { BadGatewayException, BadRequestException, Body, Controller, HttpCode, Inject, Logger, Post, UseGuards } from '@nestjs/common';
import { IaContinua, type QuienPulsa, type RespuestaIaContinua } from '../turnos/ia-continua';
import { GuardiaServicioAgente } from './prompt-interno';

/** La ruta, para el CRM y las pruebas. */
export const RUTA_IA_CONTINUA = 'interno/ia-continua';

/**
 * «La IA continúa»: `POST /interno/ia-continua`, cuerpo `{ conversacion, quien: { chatwootUsuarioId, nombre } }`.
 *
 * Solo la llama el CRM (`backend/src/modulos/chatwoot-botones/ia-continua.ts`), después de comprobar con Chatwoot la
 * sesión de quien pulsó y que puede ver esa conversación. Mismas tres capas que `GET /interno/prompt`:
 * `Authorization: Bearer <AGENTE_TOKEN_SERVICIO>` en tiempo constante, Caddy solo deja pasar `/webhooks/chatwoot` en
 * el sitio `agente.`, y el CRM llega por la red Docker `interna`. Lo que hace está en `turnos/ia-continua.ts`.
 *
 * 400 si el cuerpo no vale; 502 si Chatwoot falla o no deja la conversación en `pending` (no se encola nada).
 */
@Controller(RUTA_IA_CONTINUA)
@UseGuards(GuardiaServicioAgente)
export class ControladorIaContinua {
  private readonly log = new Logger('IaContinua');

  constructor(@Inject(IaContinua) private readonly iaContinua: IaContinua) {}

  @Post()
  @HttpCode(200)
  async continuar(@Body() cuerpo: unknown): Promise<RespuestaIaContinua> {
    const { conversacion, quien } = validarPeticionIaContinua(cuerpo);
    try {
      return await this.iaContinua.continuar(conversacion, quien);
    } catch (error) {
      const motivo = String((error as Error)?.message ?? error).slice(0, 200);
      this.log.warn(`«La IA continúa» en ${conversacion} (usuario ${quien.chatwootUsuarioId} de Chatwoot) falló: ${motivo}`);
      throw new BadGatewayException(`No se pudo: ${motivo}`);
    }
  }
}

/** El cuerpo, validado: la conversación solo dígitos (va a una URL de Chatwoot); el nombre, una línea corta. */
export function validarPeticionIaContinua(cuerpo: unknown): { conversacion: string; quien: QuienPulsa } {
  const c = cuerpo && typeof cuerpo === 'object' ? (cuerpo as Record<string, unknown>) : {};
  const conversacion = typeof c['conversacion'] === 'string' || typeof c['conversacion'] === 'number' ? String(c['conversacion']).trim() : '';
  if (!/^[1-9]\d{0,9}$/.test(conversacion)) throw new BadRequestException('conversacion debe ser el número de la conversación de Chatwoot.');
  const q = c['quien'] && typeof c['quien'] === 'object' ? (c['quien'] as Record<string, unknown>) : {};
  const id = Number(q['chatwootUsuarioId']);
  if (!Number.isSafeInteger(id) || id <= 0) throw new BadRequestException('quien.chatwootUsuarioId debe ser el id del usuario de Chatwoot.');
  const nombre = (typeof q['nombre'] === 'string' ? q['nombre'] : '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80) || `usuario ${id}`;
  return { conversacion, quien: { chatwootUsuarioId: id, nombre } };
}
