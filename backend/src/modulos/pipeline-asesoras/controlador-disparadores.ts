import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { PERMISO_PIPELINE } from '../../comun/contratos';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso, SoloLee } from '../../nucleo/decoradores';
import { CasosDisparadores } from './casos-disparadores';

type Peticion = { contexto: Contexto };

/**
 * Disparadores por mensaje o por condición (migración 129), en Pipeline › Automatizaciones. Todo con
 * `pipeline:administrar` (Configuración del pipeline), como las acciones de etapa y las reglas por etiqueta: el panel
 * enseña la vista con `puedeEscribir(sesion, PERMISO_PIPELINE.administrar)` y aquí la guardia exige lo mismo (403).
 * «Probar con un texto» es un POST que solo consulta (`@SoloLee`). Ninguna ruta es pública.
 */
@Controller('pipeline-asesoras/disparadores')
export class ControladorDisparadores {
  constructor(@Inject(CasosDisparadores) private readonly casos: CasosDisparadores) {}

  /** ¿Encendidos? (`CRM_DISPARADORES`) y si el CRM está leyendo Chatwoot. */
  @Get('estado')
  @Permiso(PERMISO_PIPELINE.administrar)
  estado(@Req() p: Peticion) {
    return this.casos.estado(p.contexto);
  }

  /** Las líneas y los equipos de Chatwoot para el formulario. */
  @Get('opciones')
  @Permiso(PERMISO_PIPELINE.administrar)
  opciones(@Req() p: Peticion) {
    return this.casos.opciones(p.contexto);
  }

  /** Lo que disparó. `?estado=pendiente|hecha|fallida|omitida&limite=n`. */
  @Get('registro')
  @Permiso(PERMISO_PIPELINE.administrar)
  registro(@Req() p: Peticion, @Query('estado') estado?: string, @Query('limite') limite?: string) {
    return this.casos.registro(p.contexto, estado, limite);
  }

  @Get()
  @Permiso(PERMISO_PIPELINE.administrar)
  listar(@Req() p: Peticion) {
    return this.casos.listar(p.contexto);
  }

  @Post()
  @Permiso(PERMISO_PIPELINE.administrar)
  crear(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.crear(p.contexto, cuerpo);
  }

  /** `{ texto, lineaId? }`: qué disparadores por mensaje se cumplirían. No guarda nada. */
  @Post('probar')
  @SoloLee()
  @Permiso(PERMISO_PIPELINE.administrar)
  probar(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.probar(p.contexto, cuerpo);
  }

  /** `{ nombre?, activo? }`: lo demás no se edita. */
  @Patch(':id')
  @Permiso(PERMISO_PIPELINE.administrar)
  editar(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.editar(p.contexto, id, cuerpo);
  }

  /** La regla completa (el editor de reglas): mismas validaciones que al crearla; lo pendiente de antes se cancela. */
  @Put(':id')
  @Permiso(PERMISO_PIPELINE.administrar)
  reemplazar(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.reemplazar(p.contexto, id, cuerpo);
  }

  @Delete(':id')
  @Permiso(PERMISO_PIPELINE.administrar)
  borrar(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.borrar(p.contexto, id);
  }
}
