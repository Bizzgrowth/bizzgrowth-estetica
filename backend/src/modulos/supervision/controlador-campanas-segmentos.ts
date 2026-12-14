import { Body, Controller, Get, Inject, Param, Post, Put, Query, Req } from '@nestjs/common';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso, SoloLee } from '../../nucleo/decoradores';
import { CasosCampanasSegmentos } from './casos-campanas-segmentos';

type Peticion = { contexto: Contexto };

/**
 * `/api/segmentacion-campanas`. Del módulo Campañas:
 * ver, `campana:leer`; armar segmentos, revisar y guardar una lista, ver la
 * muestra y cambiar las etapas excluidas, `campana:administrar`.
 *
 * La campaña con segmento guardado, plantilla o etapas propias se crea con el
 * `POST /api/campanas` de siempre (`CrearCampanaEntrada`).
 */
@Controller('segmentacion-campanas')
export class ControladorCampanasSegmentos {
  constructor(@Inject(CasosCampanasSegmentos) private readonly casos: CasosCampanasSegmentos) {}

  @Get('opciones')
  @Permiso('campana:leer')
  opciones(@Req() p: Peticion) {
    return this.casos.opciones(p.contexto);
  }

  @Get('leads')
  @Permiso('campana:leer')
  leads(@Req() p: Peticion, @Query('buscar') buscar?: string) {
    return this.casos.leadsElegibles(p.contexto, buscar);
  }

  @Get('segmentos')
  @Permiso('campana:leer')
  segmentos(@Req() p: Peticion) {
    return this.casos.listarSegmentos(p.contexto);
  }

  @Post('segmentos')
  @Permiso('campana:administrar')
  guardar(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.guardarSegmento(p.contexto, cuerpo);
  }

  /** revisa una lista (CSV) sin guardar nada: `{ contenido }`. Solo cifras y líneas del archivo, sin teléfonos. */
  @Post('lista/revisar')
  @SoloLee()
  @Permiso('campana:administrar')
  revisarLista(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.revisarLista(p.contexto, cuerpo);
  }

  /** guarda la lista como segmento y crea como leads los números que no estaban: `{ nombre, descripcion?, contenido }`. */
  @Post('lista')
  @Permiso('campana:administrar')
  guardarLista(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.guardarLista(p.contexto, cuerpo);
  }

  /** Conteo y muestra antes de guardar: `{ definicion }` o `{ segmentoId }`, y `etapasExcluidas` opcional. */
  @Post('vista-previa')
  @SoloLee()
  @Permiso('campana:administrar')
  vistaPrevia(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.vistaPrevia(p.contexto, cuerpo);
  }

  @Get('campanas/:id/etapas-excluidas')
  @Permiso('campana:leer')
  etapas(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.etapasExcluidas(p.contexto, id);
  }

  /** `{ etapaIds: [...] }` o `{ porDefecto: true }`. Devuelve la campaña a borrador si estaba en revisión. */
  @Put('campanas/:id/etapas-excluidas')
  @Permiso('campana:administrar')
  cambiarEtapas(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.cambiarEtapasExcluidas(p.contexto, id, cuerpo);
  }
}
