import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Post, Put, Query, Req } from '@nestjs/common';
import { PERMISO_CONEXIONES } from '../../comun/contratos';

/**
 * el envío a Meta de una línea lo cambian y lo prueban quienes cambian el de la cuenta: Dirección y
 * Administración (`ajuste:cuenta`, permiso de plataforma). Ver «Conexiones» no basta.
 */
export const PERMISO_META_LINEA = 'ajuste:cuenta' as const;
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import { CasosConexiones } from './casos-conexiones';

type Peticion = { contexto: Contexto };

/**
 * `/api/conexiones`: el módulo «Conexiones». Todas las rutas con `conexiones:administrar`
 * (migración 140: Dirección y Administración por código, Gestión del negocio por la matriz); sin él, 403 de la guardia
 * y la petición no llega al caso de uso. AUDITORÍA no lo tiene (y la guardia le niega todo método que escribe).
 * Ninguna respuesta lleva una clave: la de WhatsApp va a Chatwoot y la de la página se guarda cifrada.
 *
 *   GET    /conexiones                              líneas de WhatsApp (de Chatwoot) y la página de Facebook; `?fresco=1` vuelve a medir
 *   PUT    /conexiones/whatsapp/:bandeja/ia         { encendido }: el interruptor por línea que ya existía
 * PUT /conexiones/whatsapp/:bandeja/crm { incluir }:, sus conversaciones entran al CRM o dejan de entrar
 * PUT /conexiones/whatsapp/:bandeja/meta { encendido }:, «Enviar citas a Meta» en la línea (`ajuste:cuenta`)
 * POST /conexiones/whatsapp/:bandeja/meta/probar { codigoPrueba? }:, un aviso de prueba (`ajuste:cuenta`)
 * GET /conexiones/whatsapp/:bandeja/quitar: lo que se borraría al quitar la línea (conteos)
 * POST /conexiones/whatsapp/:bandeja/quitar { confirmacion }:, quita la línea (el flujo)
 *   POST   /conexiones/whatsapp-oficial/probar      { nombre?, phoneNumberId, wabaId, clave }: comprueba sin crear
 *   POST   /conexiones/whatsapp-oficial             lo mismo, y crea la bandeja en Chatwoot
 * PUT /conexiones/whatsapp-oficial/:bandeja { nombre?, clave? }:, «Editar» y «Cambiar» de una oficial adicional
 *   POST   /conexiones/meta/probar                  { clave? }: sin clave, prueba la guardada
 *   PUT    /conexiones/meta                         { clave }: prueba y guarda
 *   DELETE /conexiones/meta                         quita las páginas
 * DELETE /conexiones/meta/:pagina: quita una página (se pueden tener varias)
 * PUT /conexiones/meta/app: { appId, appSecret }: la prueba en Meta y la guarda cifrada
 * POST /conexiones/meta/app/probar: { appId?, appSecret? }: sin datos, prueba la guardada
 * DELETE /conexiones/meta/app: «Desconectar» la aplicación
 * POST /conexiones/meta/cuentas: { canal, tokenPagina }: crea la bandeja en Chatwoot y la registra
 * DELETE /conexiones/meta/cuentas/:id: la quita en Chatwoot y en el CRM
 * (Las de `meta/app` y `meta/cuentas` van antes de `meta/:pagina`: Express prueba las rutas en orden.)
 */
@Controller('conexiones')
export class ControladorConexiones {
  constructor(@Inject(CasosConexiones) private readonly casos: CasosConexiones) {}

  @Get()
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  leer(@Req() p: Peticion, @Query('fresco') fresco?: string) {
    return this.casos.resumen(p.contexto, fresco === '1');
  }

  @Put('whatsapp/:bandeja/ia')
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  ia(@Req() p: Peticion, @Param('bandeja') bandeja: string, @Body() cuerpo: unknown) {
    return this.casos.iaDeLinea(p.contexto, bandeja, cuerpo);
  }

  @Put('whatsapp/:bandeja/crm')
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  crm(@Req() p: Peticion, @Param('bandeja') bandeja: string, @Body() cuerpo: unknown) {
    return this.casos.crmDeLinea(p.contexto, bandeja, cuerpo);
  }

  @Put('whatsapp/:bandeja/meta')
  @Permiso(PERMISO_META_LINEA)
  @Header('Cache-Control', 'no-store')
  metaLinea(@Req() p: Peticion, @Param('bandeja') bandeja: string, @Body() cuerpo: unknown) {
    return this.casos.metaDeLinea(p.contexto, bandeja, cuerpo);
  }

  @Post('whatsapp/:bandeja/meta/probar')
  @HttpCode(200)
  @Permiso(PERMISO_META_LINEA)
  @Header('Cache-Control', 'no-store')
  probarMetaLinea(@Req() p: Peticion, @Param('bandeja') bandeja: string, @Body() cuerpo: unknown) {
    return this.casos.probarMetaLinea(p.contexto, bandeja, cuerpo);
  }

  @Get('whatsapp/:bandeja/quitar')
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  resumenQuitar(@Req() p: Peticion, @Param('bandeja') bandeja: string) {
    return this.casos.resumenQuitar(p.contexto, bandeja);
  }

  @Post('whatsapp/:bandeja/quitar')
  @HttpCode(200)
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  quitar(@Req() p: Peticion, @Param('bandeja') bandeja: string, @Body() cuerpo: unknown) {
    return this.casos.quitarLinea(p.contexto, bandeja, cuerpo);
  }

  @Post('whatsapp-oficial/probar')
  @HttpCode(200)
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  probarOficial(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.probarOficial(p.contexto, cuerpo);
  }

  @Post('whatsapp-oficial')
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  conectarOficial(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.conectarOficial(p.contexto, cuerpo);
  }

  @Put('whatsapp-oficial/:bandeja')
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  editarOficial(@Req() p: Peticion, @Param('bandeja') bandeja: string, @Body() cuerpo: unknown) {
    return this.casos.editarOficial(p.contexto, bandeja, cuerpo);
  }

  @Post('meta/probar')
  @HttpCode(200)
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  probarMeta(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.probarMeta(p.contexto, cuerpo);
  }

  @Put('meta')
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  guardarMeta(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.guardarMeta(p.contexto, cuerpo);
  }

  @Delete('meta')
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  quitarMeta(@Req() p: Peticion) {
    return this.casos.quitarMeta(p.contexto);
  }

  @Put('meta/app')
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  guardarApp(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.guardarApp(p.contexto, cuerpo);
  }

  @Post('meta/app/probar')
  @HttpCode(200)
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  probarApp(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.probarApp(p.contexto, cuerpo);
  }

  @Delete('meta/app')
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  quitarApp(@Req() p: Peticion) {
    return this.casos.quitarApp(p.contexto);
  }

  @Post('meta/cuentas')
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  conectarCuenta(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.conectarCuenta(p.contexto, cuerpo);
  }

  @Delete('meta/cuentas/:id')
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  quitarCuenta(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.quitarCuenta(p.contexto, id);
  }

  @Delete('meta/:pagina')
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  quitarPagina(@Req() p: Peticion, @Param('pagina') pagina: string) {
    return this.casos.quitarMeta(p.contexto, pagina);
  }
}
