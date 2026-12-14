import { Body, Controller, Get, Inject, Param, Post, Put, Query, Req } from '@nestjs/common';
import { PERMISO_PIPELINE } from '../../comun/contratos';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso, SoloLee } from '../../nucleo/decoradores';
import { CasosAutomatizaciones } from './casos-automatizaciones';

type Peticion = { contexto: Contexto };

/**
 * Automatizaciones del pipeline para quien no es técnica (migración 180). Encender y apagar, la colocación automática
 * de cada etapa y «Probar con una persona» van con `pipeline:administrar`; el historial de una persona, con
 * `pipeline:leer` (como su etapa en la ficha). «Probar» es un POST que solo consulta (`@SoloLee`).
 */
@Controller('pipeline-asesoras/automatizaciones')
export class ControladorAutomatizaciones {
  constructor(@Inject(CasosAutomatizaciones) private readonly casos: CasosAutomatizaciones) {}

  @Get('interruptores')
  @Permiso(PERMISO_PIPELINE.administrar)
  interruptores(@Req() p: Peticion) {
    return this.casos.interruptores(p.contexto);
  }

  /** `{ encendido }`. */
  @Put('interruptores/:clave')
  @Permiso(PERMISO_PIPELINE.administrar)
  cambiar(@Req() p: Peticion, @Param('clave') clave: string, @Body() cuerpo: unknown) {
    return this.casos.cambiarInterruptor(p.contexto, clave, cuerpo);
  }

  @Get('colocacion/:pipelineId')
  @Permiso(PERMISO_PIPELINE.administrar)
  colocacion(@Req() p: Peticion, @Param('pipelineId') pipelineId: string) {
    return this.casos.colocacion(p.contexto, pipelineId);
  }

  /** Dónde entran los leads nuevos (el pipeline y la etapa), por qué no entran si es el caso, y las opciones. */
  @Get('entrada-leads')
  @Permiso(PERMISO_PIPELINE.administrar)
  entradaLeads(@Req() p: Peticion) {
    return this.casos.entradaLeads(p.contexto);
  }

  /** `{ pipelineId, etapaId }`: los leads nuevos entran ahí. Auditado. */
  @Put('entrada-leads')
  @Permiso(PERMISO_PIPELINE.administrar)
  fijarEntradaLeads(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.fijarEntradaLeads(p.contexto, cuerpo);
  }

  /** Las campañas aprobadas con las que una regla puede mandar un WhatsApp, y si el envío está encendido. */
  @Get('campanas')
  @Permiso(PERMISO_PIPELINE.administrar)
  campanas(@Req() p: Peticion) {
    return this.casos.campanas(p.contexto);
  }

  /** `{ regla, persona: { tipo, id } }`: qué haría la regla con esa persona. No guarda ni ejecuta nada. */
  @Post('simular')
  @SoloLee()
  @Permiso(PERMISO_PIPELINE.administrar)
  simular(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.simular(p.contexto, cuerpo);
  }

  /** `{ regla }`: a cuántas personas tocaría hoy una regla de fecha u hora y cuándo es la próxima vez. No guarda nada. */
  @Post('alcance')
  @SoloLee()
  @Permiso(PERMISO_PIPELINE.administrar)
  alcance(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.alcance(p.contexto, cuerpo);
  }

  /** `?tipo=lead|cliente&id=…`: por qué está donde está y lo que le hicieron las automatizaciones. */
  @Get('historial')
  @Permiso(PERMISO_PIPELINE.leer)
  historial(@Req() p: Peticion, @Query('tipo') tipo: string, @Query('id') id: string) {
    return this.casos.historial(p.contexto, tipo, id);
  }
}
