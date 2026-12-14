import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso, Publico } from '../../nucleo/decoradores';
import { GuardiaServicio } from '../../nucleo/guardia-servicio';
import { CasosMaterialAgente } from './casos-material';
import { GuardiaCargaCatalogo } from './guardia-carga';

type Peticion = { contexto: Contexto };

/**
 * lo que lee el agente (`/api/interno/agente/material`), con su token de servicio. Solo lo encendido. Solo lee.
 */
@Controller('interno/agente')
@Publico()
@UseGuards(GuardiaServicio)
export class ControladorMaterialAgenteInterno {
  constructor(@Inject(CasosMaterialAgente) private readonly casos: CasosMaterialAgente) {}

  @Get('material')
  material() {
    return this.casos.paraElAgente();
  }

  @Get('material/:id/archivo')
  archivo(@Param('id') id: string) {
    return this.casos.archivoAgente(id);
  }
}

/**
 * «Inteligencia artificial › Material para enviar» (`/api/catalogo-agente/material`), con el permiso del módulo
 * (`ia:gestionar`, 074), el mismo que el panel exige para ver la sección. Ver, abrir el archivo, encender o apagar,
 * agregar uno nuevo (un enlace del negocio, un PDF o una imagen) y quitarlo.
 */
@Controller('catalogo-agente/material')
export class ControladorMaterialAgentePanel {
  constructor(@Inject(CasosMaterialAgente) private readonly casos: CasosMaterialAgente) {}

  @Get()
  @Permiso('ia:gestionar')
  listar(@Req() p: Peticion) {
    return this.casos.listar(p.contexto);
  }

  @Get(':id/archivo')
  @Permiso('ia:gestionar')
  archivo(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.archivoPanel(p.contexto, id);
  }

  @Post()
  @Permiso('ia:gestionar')
  crear(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.crear(p.contexto, cuerpo);
  }

  @Delete(':id')
  @Permiso('ia:gestionar')
  @HttpCode(204)
  async borrar(@Req() p: Peticion, @Param('id') id: string): Promise<void> {
    await this.casos.borrar(p.contexto, id);
  }

  @Patch(':id')
  @Permiso('ia:gestionar')
  cambiar(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.cambiar(p.contexto, id, cuerpo);
  }
}

/**
 * la carga del material y de los borradores de promoción (`backend/scripts/material-asesoras/cargar.ts`), con la
 * credencial de la carga del catálogo. Todo entra por confirmar y apagado.
 */
@Controller('interno/catalogo-agente/carga')
@Publico()
@UseGuards(GuardiaCargaCatalogo)
export class ControladorCargaMaterial {
  constructor(@Inject(CasosMaterialAgente) private readonly casos: CasosMaterialAgente) {}

  @Post('material')
  material(@Body() cuerpo: unknown) {
    return this.casos.cargarMaterial(cuerpo);
  }

  @Post('promocion-borrador')
  promocion(@Body() cuerpo: unknown) {
    return this.casos.cargarPromocionBorrador(cuerpo);
  }
}
