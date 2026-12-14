import { Body, Controller, Get, Inject, Param, Put, Req } from '@nestjs/common';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import { CasosAsesoraLead } from './asesora-del-lead';

type Peticion = { contexto: Contexto };

/**
 * asignar o reasignar la asesora de un lead desde el panel (ficha y lista). La regla de una sola fuente
 * (Chatwoot para los leads con conversación, el CRM para los demás) está en `asesora-del-lead.ts`.
 */
@Controller('leads')
export class ControladorAsesoraLead {
  constructor(@Inject(CasosAsesoraLead) private readonly casos: CasosAsesoraLead) {}

  @Get('asesoras')
  @Permiso('lead:leer')
  asesoras(@Req() p: Peticion) {
    return this.casos.asesoras(p.contexto);
  }

  /** Cuerpo `{ usuarioId: <uuid> | null }`. */
  @Put(':id/asesora')
  @Permiso('lead:leer')
  asignar(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.asignar(p.contexto, id, cuerpo);
  }
}
