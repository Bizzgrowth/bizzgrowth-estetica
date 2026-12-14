import { BadGatewayException, Body, Controller, HttpCode, HttpException, Inject, Post, UseGuards } from '@nestjs/common';
import { RUTA_AGENTE_DOCUMENTAL, type RespuestaAgenteDocumental } from '../comun/contratos';
import { AsistenteDocumentalAgente, ErrorDocumental, validarPeticionDocumental } from '../llm/responder-documental';
import { GuardiaServicioAgente } from './prompt-interno';

/**
 * `POST /interno/documental/responder`: el asistente de documentos del negocio (P7). Cuerpo `{ pregunta, hoy,
 * documentos }` → `{ encontrado, respuesta, citas, llamadas, tokens }`.
 *
 * Solo la llama el CRM (`backend/src/modulos/documental/asistente-documental.ts`), después de comprobar que el
 * asistente está encendido en «Inteligencia artificial», recuperar los documentos con su búsqueda y filtrarlos por los
 * permisos de quien pregunta. Mismas capas que `POST /interno/extraer-datos`: `Authorization: Bearer
 * <AGENTE_TOKEN_SERVICIO>` (`GuardiaServicioAgente`), Caddy no la publica y el CRM llega por la red Docker `interna`.
 * No lee ni escribe nada más: solo responde con lo que recibe. 400 si la petición no vale; 429 con un tope de tokens;
 * 502 si el modelo falla. Ningún error lleva la pregunta ni los documentos.
 */
@Controller(RUTA_AGENTE_DOCUMENTAL)
@UseGuards(GuardiaServicioAgente)
export class ControladorResponderDocumental {
  constructor(@Inject(AsistenteDocumentalAgente) private readonly asistente: AsistenteDocumentalAgente) {}

  @Post()
  @HttpCode(200)
  async responder(@Body() cuerpo: unknown): Promise<RespuestaAgenteDocumental> {
    try {
      return await this.asistente.responder(validarPeticionDocumental(cuerpo));
    } catch (error) {
      if (error instanceof ErrorDocumental) throw new HttpException({ message: error.message, motivo: error.motivo }, error.estado);
      throw new BadGatewayException('El asistente de documentos no pudo responder.');
    }
  }
}
