import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Put, Req } from '@nestjs/common';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso, SinCuenta } from '../../nucleo/decoradores';
import { CasosClavesApi } from './casos-claves-api';
import { PERMISO_CLAVES_API } from './claves-api';

type Peticion = { contexto: Contexto };

/**
 * `/api/claves-api`: la página «Servicios y claves» del
 * panel (`/panel/claves`) y su Dashboard App de Chatwoot (`/chatwoot-claves`), con el saldo de cada
 * proveedor y su umbral de aviso.
 *
 * Todas exigen `ia:gestionar` (módulo IA, migración 074). Ver y el aviso de saldo no piden más; «Probar» y pedir un
 * cambio exigen, dentro del caso, el código de seguridad activo, y pedir un cambio, además el código de ese momento. Sin cuenta (`@SinCuenta`): las claves son del
 * servidor, no de un negocio. Ninguna respuesta lleva la clave ni su cifrado,
 * y ninguna se guarda en caché.
 */
@Controller('claves-api')
export class ControladorClavesApi {
  constructor(@Inject(CasosClavesApi) private readonly casos: CasosClavesApi) {}

  @Get()
  @SinCuenta()
  @Permiso(PERMISO_CLAVES_API)
  @Header('Cache-Control', 'no-store')
  vista(@Req() p: Peticion) {
    return this.casos.vista(p.contexto);
  }

  /** Cuerpo `{ proveedor, clave, codigo }`. La clave entra aquí una sola vez y no vuelve. */
  @Post('solicitudes')
  @SinCuenta()
  @Permiso(PERMISO_CLAVES_API)
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  solicitar(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.solicitar(p.contexto, cuerpo);
  }

  /**
   * «Avisarme cuando baje de X» de un modelo de IA. Cuerpo `{ valor: number | null }`; responde la vista del proveedor.
   */
  @Put('proveedores/:proveedor/umbral')
  @SinCuenta()
  @Permiso(PERMISO_CLAVES_API)
  @Header('Cache-Control', 'no-store')
  guardarUmbral(@Req() p: Peticion, @Param('proveedor') proveedor: string, @Body() cuerpo: unknown) {
    return this.casos.guardarUmbral(p.contexto, proveedor, cuerpo);
  }

  /**
   * «Probar». Cuerpo `{ proveedor, clave? }`: con la clave pegada, la prueba contra el proveedor sin guardarla; sin
   * ella, prueba la que ya está puesta. La clave no vuelve en la respuesta.
   */
  @Post('probar')
  @SinCuenta()
  @Permiso(PERMISO_CLAVES_API)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  probar(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.probar(p.contexto, cuerpo);
  }
}
