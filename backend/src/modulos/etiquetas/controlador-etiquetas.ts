import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { PERMISO_ETIQUETAS } from '../../comun/contratos';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import { CasosEtiquetas } from './casos-etiquetas';

type Peticion = { contexto: Contexto };

/**
 * `/api/etiquetas`: el catálogo de etiquetas de Chatwoot.
 *
 * Todas las rutas con `etiqueta:administrar` (plataforma admin/owner y roles de negocio ADMIN y ETIQUETAS, migración
 * 060); sin él, 403 de la guardia. Ninguna es pública. Aplicar o quitar etiquetas a una conversación no está aquí.
 *
 *   GET    /etiquetas                        lista, con la marca de las del sistema y su motivo
 *   POST   /etiquetas                        { titulo, color, descripcion } → crea en Chatwoot
 *   GET    /etiquetas/:id/usos               dónde se usa (CRM y Chatwoot) y cuántas conversaciones la llevan
 * PATCH /etiquetas/:id { color, descripcion } → qué significa y su color (el nombre no)
 *   DELETE /etiquetas/:id?confirmar=<nombre> elimina; sin la confirmación, 409 con los usos; del sistema, 422
 */
@Controller('etiquetas')
export class ControladorEtiquetas {
  constructor(@Inject(CasosEtiquetas) private readonly casos: CasosEtiquetas) {}

  @Get()
  @Permiso(PERMISO_ETIQUETAS)
  listar(@Req() p: Peticion) {
    return this.casos.listar(p.contexto);
  }

  @Post()
  @Permiso(PERMISO_ETIQUETAS)
  crear(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.crear(p.contexto, cuerpo);
  }

  @Patch(':id')
  @Permiso(PERMISO_ETIQUETAS)
  actualizar(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.actualizar(p.contexto, id, cuerpo);
  }

  @Get(':id/usos')
  @Permiso(PERMISO_ETIQUETAS)
  usos(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.usos(p.contexto, id);
  }

  @Delete(':id')
  @Permiso(PERMISO_ETIQUETAS)
  eliminar(@Req() p: Peticion, @Param('id') id: string, @Query('confirmar') confirmar?: string) {
    return this.casos.eliminar(p.contexto, id, confirmar);
  }
}
