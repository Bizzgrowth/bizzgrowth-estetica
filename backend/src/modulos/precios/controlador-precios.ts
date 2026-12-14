import { Body, Controller, Get, Inject, Param, Patch, Post, Query, Req } from '@nestjs/common';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import { CasosPrecios } from './casos-precios';

type Peticion = { contexto: Contexto };

/**
 * `/api/precios-servicio`. Todo es de quien administra «Servicios»,
 * `servicio:administrar`, la acción reservada del módulo (antes el
 * módulo «Catálogo y precios»;: solo quien maneja valores).
 *
 * Ninguna ruta es pública, interna (`/api/interno`, la del agente de IA) ni un
 * webhook: un precio de servicio no sale por un canal automático.
 */
@Controller('precios-servicio')
export class ControladorPreciosServicio {
  constructor(@Inject(CasosPrecios) private readonly casos: CasosPrecios) {}

  @Get()
  @Permiso('servicio:administrar')
  listar(@Req() p: Peticion, @Query('servicioId') servicioId?: string, @Query('estado') estado?: string) {
    return this.casos.listar(p.contexto, servicioId, estado);
  }

  @Get(':id/historial')
  @Permiso('servicio:administrar')
  historial(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.historial(p.contexto, id);
  }

  @Post()
  @Permiso('servicio:administrar')
  crear(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.crear(p.contexto, cuerpo);
  }

  /** Valida (`simular: true`) o importa el CSV. Con un error no se escribe nada. */
  @Post('importar')
  @Permiso('servicio:administrar')
  importar(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.importarCsv(p.contexto, cuerpo);
  }

  @Patch(':id')
  @Permiso('servicio:administrar')
  editar(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.editar(p.contexto, id, cuerpo);
  }

  /** Cierra la regla el día anterior a `desde` y abre otra igual con el valor nuevo. */
  @Post(':id/nuevo-valor')
  @Permiso('servicio:administrar')
  nuevoValor(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.nuevoValor(p.contexto, id, cuerpo);
  }
}
