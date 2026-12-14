import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { PERMISO_PIPELINE } from '../../comun/contratos';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import { CasosAsesorasChatwoot } from './asesoras-chatwoot';
import { CasosAccionesEtiqueta } from './casos-acciones-etiqueta';
import { CasosAccionesPipeline } from './casos-acciones-pipeline';
import { CasosEquiposPipeline } from './casos-equipos-pipeline';

type Peticion = { contexto: Contexto };

/**
 * Equipos, acceso por equipo y acciones de las etapas del pipeline de las
 * asesoras (CIERRE, migración 032), y las reglas al
 * añadirse una etiqueta en Chatwoot (migración 035).
 *
 * Todo con `pipeline:administrar`: es quien crea y edita los pipelines. Lo que
 * ve y mueve cada asesora lo decide el servidor en
 * `controlador-pipeline-asesoras.ts` con la regla de `visibilidad-equipos.ts`.
 * Ninguna ruta es pública.
 */
@Controller('pipeline-asesoras')
export class ControladorEquiposAccionesPipeline {
  constructor(
    @Inject(CasosEquiposPipeline) private readonly equipos: CasosEquiposPipeline,
    @Inject(CasosAccionesPipeline) private readonly acciones: CasosAccionesPipeline,
    @Inject(CasosAccionesEtiqueta) private readonly etiquetas: CasosAccionesEtiqueta,
    @Inject(CasosAsesorasChatwoot) private readonly asesoras: CasosAsesorasChatwoot,
  ) {}

  //**** Asesoras en Chatwoot ****//

  /** Usuarios del CRM, usuarios de Chatwoot y quién es quién. */
  @Get('asesoras-chatwoot')
  @Permiso(PERMISO_PIPELINE.administrar)
  asesorasChatwoot(@Req() p: Peticion) {
    return this.asesoras.vista(p.contexto);
  }

  /** Cuerpo `{ chatwootUserId: n | null }`: `null` desvincula. */
  @Put('asesoras-chatwoot/:usuarioId')
  @Permiso(PERMISO_PIPELINE.administrar)
  vincularAsesora(@Req() p: Peticion, @Param('usuarioId') usuarioId: string, @Body() cuerpo: unknown) {
    return this.asesoras.vincular(p.contexto, usuarioId, cuerpo);
  }

  //**** Equipos ****//

  @Get('equipos')
  @Permiso(PERMISO_PIPELINE.administrar)
  listarEquipos(@Req() p: Peticion) {
    return this.equipos.listarEquipos(p.contexto);
  }

  @Get('equipos-candidatos')
  @Permiso(PERMISO_PIPELINE.administrar)
  candidatos(@Req() p: Peticion) {
    return this.equipos.candidatos(p.contexto);
  }

  @Post('equipos')
  @Permiso(PERMISO_PIPELINE.administrar)
  crearEquipo(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.equipos.crearEquipo(p.contexto, cuerpo);
  }

  @Patch('equipos/:id')
  @Permiso(PERMISO_PIPELINE.administrar)
  editarEquipo(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.equipos.editarEquipo(p.contexto, id, cuerpo);
  }

  /** Cuerpo `{ usuarios: [ids] }`: la lista completa de personas del equipo. */
  @Put('equipos/:id/miembros')
  @Permiso(PERMISO_PIPELINE.administrar)
  fijarMiembros(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.equipos.fijarMiembros(p.contexto, id, cuerpo);
  }

  @Get('acceso')
  @Permiso(PERMISO_PIPELINE.administrar)
  listarAcceso(@Req() p: Peticion) {
    return this.equipos.listarAcceso(p.contexto);
  }

  /** Cuerpo `{ equipos: [ids] }`: la lista completa; vacía, lo ve todo el que tiene `pipeline:leer`. */
  @Put('pipelines/:id/equipos')
  @Permiso(PERMISO_PIPELINE.administrar)
  fijarAcceso(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.equipos.fijarAcceso(p.contexto, id, cuerpo);
  }

  //**** Acciones al cambiar de etapa ****//

  /** ¿Están encendidas? (`CRM_PIPELINE_ACCIONES`). La pantalla lo dice. */
  @Get('acciones/estado')
  @Permiso(PERMISO_PIPELINE.administrar)
  estadoAcciones(@Req() p: Peticion) {
    return this.acciones.estado(p.contexto);
  }

  /** Las acciones encoladas, con su estado. `?estado=pendiente|hecha|fallida|omitida&limite=n`. */
  @Get('acciones/registro')
  @Permiso(PERMISO_PIPELINE.administrar)
  registroAcciones(@Req() p: Peticion, @Query('estado') estado?: string, @Query('limite') limite?: string) {
    return this.acciones.registro(p.contexto, estado, limite);
  }

  /** `?pipeline=<id>`: las acciones de las etapas de ese pipeline. */
  @Get('acciones')
  @Permiso(PERMISO_PIPELINE.administrar)
  listarAcciones(@Req() p: Peticion, @Query('pipeline') pipeline?: string) {
    return this.acciones.listar(p.contexto, pipeline);
  }

  @Post('etapas/:id/acciones')
  @Permiso(PERMISO_PIPELINE.administrar)
  crearAccion(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.acciones.crear(p.contexto, id, cuerpo);
  }

  @Patch('acciones/:id')
  @Permiso(PERMISO_PIPELINE.administrar)
  editarAccion(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.acciones.editar(p.contexto, id, cuerpo);
  }

  @Delete('acciones/:id')
  @Permiso(PERMISO_PIPELINE.administrar)
  borrarAccion(@Req() p: Peticion, @Param('id') id: string) {
    return this.acciones.borrar(p.contexto, id);
  }

  //**** Acciones al añadirse una etiqueta en Chatwoot ****//

  /** Interruptores (`CRM_ACCIONES_ETIQUETA`, `CRM_PIPELINE_ACCIONES`), lo que le falta al receptor y lo último que llegó. */
  @Get('etiquetas/estado')
  @Permiso(PERMISO_PIPELINE.administrar)
  estadoEtiquetas(@Req() p: Peticion) {
    return this.etiquetas.estado(p.contexto);
  }

  /** Lo encolado por etiquetas. `?estado=pendiente|hecha|fallida|omitida&limite=n`. */
  @Get('etiquetas/registro')
  @Permiso(PERMISO_PIPELINE.administrar)
  registroEtiquetas(@Req() p: Peticion, @Query('estado') estado?: string, @Query('limite') limite?: string) {
    return this.etiquetas.registro(p.contexto, estado, limite);
  }

  @Get('etiquetas/reglas')
  @Permiso(PERMISO_PIPELINE.administrar)
  listarReglas(@Req() p: Peticion) {
    return this.etiquetas.listar(p.contexto);
  }

  @Post('etiquetas/reglas')
  @Permiso(PERMISO_PIPELINE.administrar)
  crearRegla(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.etiquetas.crear(p.contexto, cuerpo);
  }

  @Patch('etiquetas/reglas/:id')
  @Permiso(PERMISO_PIPELINE.administrar)
  editarRegla(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.etiquetas.editar(p.contexto, id, cuerpo);
  }

  @Delete('etiquetas/reglas/:id')
  @Permiso(PERMISO_PIPELINE.administrar)
  borrarRegla(@Req() p: Peticion, @Param('id') id: string) {
    return this.etiquetas.borrar(p.contexto, id);
  }
}
