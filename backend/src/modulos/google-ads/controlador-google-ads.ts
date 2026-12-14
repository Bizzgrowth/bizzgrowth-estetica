import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Put, Req } from '@nestjs/common';
import { PERMISO_CONEXIONES } from '../../comun/contratos';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import { CasosConectorGoogleAds } from './conector-google-ads';

type Peticion = { contexto: Contexto };

/**
 * La fila «Google Ads» de «Conexiones»: `GET /api/conectores/google-ads`, `PUT` (guardar; un campo ausente no cambia),
 * `POST …/probar` (Google lo revisa sin registrar nada) y `PUT …/lineas/:bandeja` (el interruptor de una línea de
 * WhatsApp). Mismo permiso que las otras conexiones (`conexiones:administrar`), también al leer. Nada se guarda en la
 * caché del navegador.
 */
@Controller('conectores/google-ads')
export class ControladorConectorGoogleAds {
  constructor(@Inject(CasosConectorGoogleAds) private readonly casos: CasosConectorGoogleAds) {}

  @Get()
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  vista(@Req() p: Peticion) {
    return this.casos.vista(p.contexto);
  }

  @Put()
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  guardar(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.guardar(p.contexto, cuerpo);
  }

  @Post('probar')
  @Permiso(PERMISO_CONEXIONES)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  probar(@Req() p: Peticion) {
    return this.casos.probar(p.contexto);
  }

  @Put('lineas/:bandeja')
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  linea(@Req() p: Peticion, @Param('bandeja') bandeja: string, @Body() cuerpo: unknown) {
    return this.casos.linea(p.contexto, bandeja, cuerpo);
  }
}
