import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, Query, Req } from '@nestjs/common';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import { CasosPlantillasWhatsapp } from './casos-plantillas-whatsapp';

type Peticion = { contexto: Contexto };

/**
 * `/api/plantillas-whatsapp`. Del módulo Campañas: verlas, `campana:leer`; crearlas, mandarlas a
 * revisión de Meta, sincronizar, importar y retirar, `campana:administrar`. Además, todo lo que va a Meta está detrás de
 * `MEJORAS_PLANTILLAS_META` (apagado por defecto).
 */
@Controller('plantillas-whatsapp')
export class ControladorPlantillasWhatsapp {
  constructor(@Inject(CasosPlantillasWhatsapp) private readonly casos: CasosPlantillasWhatsapp) {}

  @Get()
  @Permiso('campana:leer')
  // `?para=campana` deja solo las que pueden salir por la bandeja de campañas.
  listar(@Req() p: Peticion, @Query('para') para?: string) {
    return this.casos.listar(p.contexto, typeof para === 'string' ? para : undefined);
  }

  @Post()
  @Permiso('campana:administrar')
  crear(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.crear(p.contexto, cuerpo);
  }

  /** QA: corregir un borrador. Lo que ya está en Meta, 422. */
  @Patch(':id')
  @Permiso('campana:administrar')
  editar(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.editar(p.contexto, id, cuerpo);
  }

  /** QA: quitarla de la lista del CRM; si una campaña la usa, 409. En Meta no se borra. */
  @Delete(':id')
  @Permiso('campana:administrar')
  eliminar(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.eliminar(p.contexto, id);
  }

  /** «Enviar a Meta para revisión». Apagado, responde 422 con el motivo y no llama a Meta. */
  // (responsable: «sí, solo el administrador»): enviar a Meta para revisión es de quien envía campañas.
  @Post(':id/enviar-a-meta')
  @Permiso('campana:administrar')
  // `{ avisoRevisado: true }` si la plantilla tiene avisos de contenido.
  enviarAMeta(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.enviarAMeta(p.contexto, id, cuerpo);
  }

  /** Lee de Meta el estado de las plantillas enviadas. Detrás del mismo interruptor. */
  @Post('sincronizar')
  @Permiso('campana:administrar')
  sincronizar(@Req() p: Peticion) {
    return this.casos.sincronizar(p.contexto);
  }

  /**
   * trae las plantillas que la WABA ya tiene, leídas de la bandeja de
   * WhatsApp de Chatwoot (`CRM_ENVIO_CAMPANAS_BANDEJA`). Solo un GET hacia
   * Chatwoot; nada a Meta y nada se envía. Mismo permiso que sincronizar.
   * `{ bandeja }` lee otra de las configuradas (`CRM_PLANTILLAS_BANDEJAS`).
   */
  @Post('importar-de-bandeja')
  @Permiso('campana:administrar')
  importarDeBandeja(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.importarDeBandeja(p.contexto, cuerpo);
  }

  /** Vuelta atrás de: borra las leídas de la bandeja que ninguna campaña usa. */
  @Post('retirar-importadas')
  @Permiso('campana:administrar')
  retirarImportadas(@Req() p: Peticion) {
    return this.casos.retirarImportadas(p.contexto);
  }
}
