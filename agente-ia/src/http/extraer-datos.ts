import { BadGatewayException, BadRequestException, Body, Controller, HttpCode, HttpException, Inject, Post, UseGuards } from '@nestjs/common';
import { ErrorExtraccion, ExtractorDatos, type RespuestaExtraccion } from '../llm/extraer-datos';
import { GuardiaServicioAgente } from './prompt-interno';

/** La ruta, para el CRM y las pruebas. */
export const RUTA_EXTRAER_DATOS = 'interno/extraer-datos';

/**
 * `POST /interno/extraer-datos`, cuerpo `{ conversacion }` → `{ propuestos, llamadas, tokens }`.
 *
 * Solo la llama el CRM («Llenar con IA» de la ficha, `backend/src/modulos/chatwoot-botones/llenar-con-ia.ts`), después
 * de comprobar con Chatwoot la sesión de la asesora, que puede ver esa conversación, el teléfono verificado y la bandeja.
 * Mismas tres capas que `POST /interno/ia-continua` y `GET /interno/prompt`: `Authorization: Bearer
 * <AGENTE_TOKEN_SERVICIO>` en tiempo constante (`GuardiaServicioAgente`), Caddy solo deja pasar `/webhooks/chatwoot` en
 * el sitio `agente.` (ops/compose/prod/borde/Caddyfile) y el CRM llega por la red Docker `interna`. Lo que hace está en
 * `llm/extraer-datos.ts`. No escribe nada en Chatwoot ni en el CRM: solo devuelve lo propuesto.
 *
 * 400 si el cuerpo no vale; 422 con `motivo` `revocacion` (la IA no lee esa conversación: auditoría
 * B1); 429 con el tope diario de tokens, el tope propio de la extracción (`tope_extraccion`) o el límite
 * de uso de la conversación (`reciente`); 503 sin el token de lectura; 502 si Chatwoot o el modelo fallan. Ningún error
 * lleva datos del cliente.
 */
@Controller(RUTA_EXTRAER_DATOS)
@UseGuards(GuardiaServicioAgente)
export class ControladorExtraerDatos {
  constructor(@Inject(ExtractorDatos) private readonly extractor: ExtractorDatos) {}

  @Post()
  @HttpCode(200)
  async extraer(@Body() cuerpo: unknown): Promise<RespuestaExtraccion> {
    const conversacion = validarPeticionExtraccion(cuerpo);
    try {
      return await this.extractor.extraer(conversacion);
    } catch (error) {
      if (error instanceof ErrorExtraccion) throw new HttpException({ message: error.message, motivo: error.motivo }, error.estado);
      throw new BadGatewayException('No se pudieron extraer los datos de la conversación.');
    }
  }
}

/** El cuerpo, validado: la conversación, solo dígitos (va a una URL de Chatwoot). */
export function validarPeticionExtraccion(cuerpo: unknown): string {
  const c = cuerpo && typeof cuerpo === 'object' ? (cuerpo as Record<string, unknown>) : {};
  const conversacion = typeof c['conversacion'] === 'string' || typeof c['conversacion'] === 'number' ? String(c['conversacion']).trim() : '';
  if (!/^[1-9]\d{0,9}$/.test(conversacion)) throw new BadRequestException('conversacion debe ser el número de la conversación de Chatwoot.');
  return conversacion;
}
