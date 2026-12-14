import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { PERMISO_PIPELINE } from '../../comun/contratos';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import { CasosPipelineAsesoras } from './casos-pipeline-asesoras';

type Peticion = { contexto: Contexto };

/**
 * `/api/pipeline-asesoras`.
 *
 * - `pipeline:leer`, el del módulo Pipeline: los pipelines, el tablero, la
 *   vista de Chatwoot y mover una persona de etapa (panel o Chatwoot);
 * - `pipeline:administrar`: crear y editar pipelines y etapas, reordenar y
 * borrar una etapa con destino, y eliminar un pipeline.
 *
 * Matriz por rol en `roles` y `rol_permisos`. Ninguna ruta es pública: la
 * Dashboard App de Chatwoot usa la sesión del CRM, como la Ficha CRM.
 */
@Controller('pipeline-asesoras')
export class ControladorPipelineAsesoras {
  constructor(@Inject(CasosPipelineAsesoras) private readonly casos: CasosPipelineAsesoras) {}

  /**
   * La lista del Pipeline; quien además lo configura (`pipeline:administrar`) ve también los ocultos.
   * configurar es una acción del módulo Pipeline y no otro módulo: basta su permiso (el caso ya lo exigía).
   */
  @Get('pipelines')
  @Permiso(PERMISO_PIPELINE.leer)
  listar(@Req() p: Peticion) {
    return this.casos.listar(p.contexto);
  }

  @Post('pipelines')
  @Permiso(PERMISO_PIPELINE.administrar)
  crearPipeline(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.crearPipeline(p.contexto, cuerpo);
  }

  @Patch('pipelines/:id')
  @Permiso(PERMISO_PIPELINE.administrar)
  editarPipeline(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.editarPipeline(p.contexto, id, cuerpo);
  }

  /** lo que pasaría al eliminarlo (etapas, personas, bloqueo y destinos), para la confirmación. */
  @Get('pipelines/:id/eliminacion')
  @Permiso(PERMISO_PIPELINE.administrar)
  eliminacionPipeline(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.eliminacionPipeline(p.contexto, id);
  }

  /** `?confirmacion=<nombre>` siempre; `&destino=<etapa de otro pipeline>` si tiene personas. */
  @Delete('pipelines/:id')
  @Permiso(PERMISO_PIPELINE.administrar)
  eliminarPipeline(@Req() p: Peticion, @Param('id') id: string, @Query('confirmacion') confirmacion?: string, @Query('destino') destino?: string) {
    return this.casos.eliminarPipeline(p.contexto, id, confirmacion, destino);
  }

  @Post('pipelines/:id/etapas')
  @Permiso(PERMISO_PIPELINE.administrar)
  crearEtapa(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.crearEtapa(p.contexto, id, cuerpo);
  }

  @Put('pipelines/:id/orden-etapas')
  @Permiso(PERMISO_PIPELINE.administrar)
  ordenarEtapas(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.ordenarEtapas(p.contexto, id, cuerpo);
  }

  @Patch('etapas/:id')
  @Permiso(PERMISO_PIPELINE.administrar)
  editarEtapa(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.editarEtapa(p.contexto, id, cuerpo);
  }

  /** `?destino=<etapa>`: obligatorio si la etapa tiene personas. */
  @Delete('etapas/:id')
  @Permiso(PERMISO_PIPELINE.administrar)
  borrarEtapa(@Req() p: Peticion, @Param('id') id: string, @Query('destino') destino?: string) {
    return this.casos.borrarEtapa(p.contexto, id, destino);
  }

  @Get('pipelines/:id/tablero')
  @Permiso(PERMISO_PIPELINE.leer)
  tablero(@Req() p: Peticion, @Param('id') id: string, @Query('limite') limite?: string, @Query('linea') linea?: string) {
    return this.casos.tablero(p.contexto, id, limite, linea);
  }

  /** «Ver más» de una columna del tablero (`?desde=` personas ya vistas, `?limite=`). */
  @Get('pipelines/:id/etapas/:etapaId/personas')
  @Permiso(PERMISO_PIPELINE.leer)
  columna(
    @Req() p: Peticion,
    @Param('id') id: string,
    @Param('etapaId') etapaId: string,
    @Query('desde') desde?: string,
    @Query('limite') limite?: string,
    @Query('linea') linea?: string,
  ) {
    return this.casos.columnaTablero(p.contexto, id, etapaId, desde, limite, linea);
  }

  @Post('pipelines/:id/mover')
  @Permiso(PERMISO_PIPELINE.leer)
  mover(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.mover(p.contexto, id, cuerpo);
  }

  /** desde la ficha del panel, dónde está la persona y a qué pipelines se la puede llevar. */
  @Get('persona')
  @Permiso(PERMISO_PIPELINE.leer)
  persona(@Req() p: Peticion, @Query('tipo') tipo?: string, @Query('id') id?: string) {
    return this.casos.persona(p.contexto, tipo, id);
  }

  /** Dashboard App «Pipeline asesoras»: dónde está la persona de la conversación. */
  @Get('chatwoot')
  @Permiso(PERMISO_PIPELINE.leer)
  chatwoot(@Req() p: Peticion, @Query('conversacion') conversacion?: string) {
    return this.casos.chatwoot(p.contexto, conversacion);
  }

  /** Mover desde Chatwoot: la persona la resuelve el servidor por la conversación. */
  @Post('chatwoot/mover')
  @Permiso(PERMISO_PIPELINE.leer)
  moverDesdeChatwoot(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.moverDesdeChatwoot(p.contexto, cuerpo);
  }
}
