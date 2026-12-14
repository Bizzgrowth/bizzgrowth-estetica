import { Body, Controller, Get, Inject, Param, Post, Req } from '@nestjs/common';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso, SoloLee } from '../../nucleo/decoradores';
import { CasosCargaBase } from './casos-carga-base';

type Peticion = { contexto: Contexto };

/**
 * `/api/carga-base`: «Supervisión › Campañas › Cargar base a Chatwoot».
 *
 * Ver las opciones y cómo va una carga es del módulo Campañas (`campana:leer`). Revisar una lista, ponerla en marcha,
 * pausarla, reanudarla y cancelarla es `campana:administrar` (que decide el punto 5 de; Gestión y
 * Supervisión): escribe en miles de chats de Chatwoot y, en «abiertas», reparte trabajo a las asesoras, pero no le
 * escribe a nadie por WhatsApp, así que no es `campana:enviar`.
 *
 * La ruta acepta cuerpos de hasta 3 MB (`main.ts`): 10.000 filas con nombre, etiqueta y nota no caben en los 300 KB del
 * resto de la API.
 */
@Controller('carga-base')
export class ControladorCargaBase {
  constructor(@Inject(CasosCargaBase) private readonly casos: CasosCargaBase) {}

  @Get('opciones')
  @Permiso('campana:leer')
  opciones() {
    return this.casos.opcionesDeCarga();
  }

  /** `{ contenido, bandeja? }`: el resumen sin teléfonos ni nombres. No escribe nada. */
  @Post('revisar')
  @Permiso('campana:administrar')
  @SoloLee()
  revisar(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.revisar(p.contexto, cuerpo);
  }

  @Get()
  @Permiso('campana:leer')
  listar(@Req() p: Peticion) {
    return this.casos.listar(p.contexto);
  }

  /** `{ nombre, contenido, bandeja?, modo?, campana? }`: la pone en marcha. */
  @Post()
  @Permiso('campana:administrar')
  iniciar(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.iniciar(p.contexto, cuerpo);
  }

  @Get(':id')
  @Permiso('campana:leer')
  detalle(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.detalle(p.contexto, id);
  }

  @Post(':id/pausar')
  @Permiso('campana:administrar')
  pausar(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.pausar(p.contexto, id);
  }

  @Post(':id/reanudar')
  @Permiso('campana:administrar')
  reanudar(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.reanudar(p.contexto, id);
  }

  @Post(':id/cancelar')
  @Permiso('campana:administrar')
  cancelar(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.cancelar(p.contexto, id);
  }
}
