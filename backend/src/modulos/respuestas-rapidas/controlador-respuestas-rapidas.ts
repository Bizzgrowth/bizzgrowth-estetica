import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Req } from '@nestjs/common';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import { CasosRespuestasRapidas } from './casos-respuestas-rapidas';

type Peticion = { contexto: Contexto };

/**
 * «Inteligencia artificial › Respuestas rápidas de Chatwoot» (`/api/ia/respuestas-rapidas`), con el único permiso del
 * módulo, `ia:gestionar`.
 */
@Controller('ia/respuestas-rapidas')
export class ControladorRespuestasRapidas {
  constructor(@Inject(CasosRespuestasRapidas) private readonly casos: CasosRespuestasRapidas) {}

  @Get()
  @Permiso('ia:gestionar')
  listar(@Req() p: Peticion) {
    return this.casos.listar(p.contexto);
  }

  /** Lo que haría la sincronización ahora, sin escribir en Chatwoot (la confirmación de encender lo enseña). */
  @Get('plan')
  @Permiso('ia:gestionar')
  plan(@Req() p: Peticion) {
    return this.casos.plan(p.contexto);
  }

  @Put('sincronizacion')
  @Permiso('ia:gestionar')
  interruptor(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.interruptor(p.contexto, cuerpo);
  }

  @Post('sincronizacion/ahora')
  @HttpCode(200)
  @Permiso('ia:gestionar')
  ahora(@Req() p: Peticion) {
    return this.casos.actualizarAhora(p.contexto);
  }

  @Post()
  @Permiso('ia:gestionar')
  crear(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.crear(p.contexto, cuerpo);
  }

  @Patch(':id')
  @Permiso('ia:gestionar')
  editar(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.editar(p.contexto, id, cuerpo);
  }

  @Post(':id/reemplazar-chatwoot')
  @HttpCode(200)
  @Permiso('ia:gestionar')
  reemplazar(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.reemplazarAjena(p.contexto, id);
  }

  @Delete(':id')
  @Permiso('ia:gestionar')
  eliminar(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.eliminar(p.contexto, id);
  }
}
