import { Controller, Get, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import { CasosPosiblesClientes } from './casos-posibles-clientes';

type Peticion = { contexto: Contexto };

/**
 * `/api/posibles-clientes`: «Clientes › Posibles clientes».
 *
 * La ruta pide el módulo Clientes (`cliente:leer`) y el caso de uso, además, el de Leads (`lead:leer`), porque cada
 * propuesta es un lead: lo mismo que «Pasar a cliente» de la ficha del lead y que enseña el panel. Pasar y
 * descartar escriben: un rol de solo lectura (AUDITORÍA) recibe 403 de la guardia. Sin permisos nuevos.
 */
@Controller('posibles-clientes')
export class ControladorPosiblesClientes {
  constructor(@Inject(CasosPosiblesClientes) private readonly casos: CasosPosiblesClientes) {}

  @Get()
  @Permiso('cliente:leer')
  listar(@Req() p: Peticion, @Query() consulta: Record<string, unknown>) {
    return this.casos.listar(p.contexto, consulta ?? {});
  }

  /** «Pasar a cliente», con la lógica única de. 422 con lo que falta si al lead le faltan datos. */
  @Post(':id/pasar')
  @HttpCode(200)
  @Permiso('cliente:leer')
  pasar(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.pasar(p.contexto, id);
  }

  @Post(':id/descartar')
  @HttpCode(200)
  @Permiso('cliente:leer')
  descartar(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.descartar(p.contexto, id);
  }
}
