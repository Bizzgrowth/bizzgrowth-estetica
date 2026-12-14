import { Body, Controller, Get, Inject, Param, Put, Query, Req } from '@nestjs/common';
import { PERMISO_RESPUESTAS_IA_CHATWOOT } from '../../comun/contratos';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import { CasosRespuestasIaChatwoot } from './casos-respuestas-ia-chatwoot';

type Peticion = { contexto: Contexto };

/**
 * `/api/respuestas-ia/chatwoot`: la API de la Dashboard App
 * «Respuestas de la IA» (`/chatwoot-respuestas-ia` del panel). Ver las
 * respuestas de la conversación y marcar una para corregir es atención, no
 * configuración del agente: va con el permiso con el que se atienden
 * conversaciones, `conversacion:leer` (`PERMISO_RESPUESTAS_IA_CHATWOOT`; orden
 * del equipo), no con el del módulo IA. Con la sesión del
 * CRM, como cualquier ruta del panel: no hay token propio ni ruta pública.
 *
 * Del navegador solo llega el número de la conversación; el caso la comprueba
 * contra la cuenta, Chatwoot y lo que lee el CRM antes de enseñar o marcar.
 */
@Controller('respuestas-ia/chatwoot')
export class ControladorRespuestasIaChatwoot {
  constructor(@Inject(CasosRespuestasIaChatwoot) private readonly casos: CasosRespuestasIaChatwoot) {}

  /** `?conversacion=<n>`: el número de la conversación de Chatwoot (el de su URL). */
  @Get()
  @Permiso(PERMISO_RESPUESTAS_IA_CHATWOOT)
  vista(@Req() p: Peticion, @Query('conversacion') conversacion?: string) {
    return this.casos.vista(p.contexto, conversacion);
  }

  /** Cuerpo `{ conversacion, categoria, comentario }`: la misma marca que `PUT /respuestas-ia/:mensaje/marca`. */
  @Put(':mensaje/marca')
  @Permiso(PERMISO_RESPUESTAS_IA_CHATWOOT)
  marcar(@Req() p: Peticion, @Param('mensaje') mensaje: string, @Body() cuerpo: unknown) {
    return this.casos.marcar(p.contexto, mensaje, cuerpo);
  }
}
