import { Body, Controller, Get, Inject, Put, Req } from '@nestjs/common';
import { PERMISO_ETIQUETAS } from '../../comun/contratos';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import { CasosBandeja } from './casos-bandeja';

type Peticion = { contexto: Contexto };

/**
 * `/api/bandeja-asesoras`: la bandeja de las asesoras de Chatwoot, desde el CRM. Las dos rutas
 * con `etiqueta:administrar` (el permiso de «Etiquetas de Chatwoot»: plataforma admin/owner y roles ADMIN y ETIQUETAS);
 * sin él, 403 de la guardia y la petición no llega al caso de uso. Ninguna es pública.
 *
 *   GET /bandeja-asesoras   las listas (todas, con lo propuesto), el orden, la ficha abierta y lo que depende del
 *                           equipo técnico (temperatura, carpetas, minutos del aviso), solo para leer
 *   PUT /bandeja-asesoras   { vistas, orden, fichaAbierta } → guarda y devuelve lo mismo que el GET
 */
@Controller('bandeja-asesoras')
export class ControladorBandeja {
  constructor(@Inject(CasosBandeja) private readonly casos: CasosBandeja) {}

  @Get()
  @Permiso(PERMISO_ETIQUETAS)
  leer(@Req() p: Peticion) {
    return this.casos.leer(p.contexto);
  }

  @Put()
  @Permiso(PERMISO_ETIQUETAS)
  guardar(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.guardar(p.contexto, cuerpo);
  }
}
