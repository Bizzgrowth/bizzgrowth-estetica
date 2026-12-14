import { Body, Controller, Get, Inject, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso, Publico } from '../../nucleo/decoradores';
import { GuardiaServicio } from '../../nucleo/guardia-servicio';
import { CasosCatalogoAgente } from './casos-catalogo-agente';
import { GuardiaCargaCatalogo } from './guardia-carga';

type Peticion = { contexto: Contexto };

/**
 * Lectura del agente de IA (ADR-018): `GET /api/interno/agente/catalogo/buscar?q=`, `…/catalogo/indice`,
 * `GET /api/interno/agente/negocio?tema=&categoria=` y `GET /api/interno/agente/reglas?tema=`, con la forma que lee
 * `agente-ia/src/cerebro/contrato-catalogo.ts` (más el detalle, que ignora). Mismo token de servicio y misma protección que
 * `ControladorInternoAgente` (nginx no publica `/api/interno/`), en un controlador propio. Solo lee.
 */
@Controller('interno/agente')
@Publico()
@UseGuards(GuardiaServicio)
export class ControladorCatalogoAgenteInterno {
  constructor(@Inject(CasosCatalogoAgente) private readonly casos: CasosCatalogoAgente) {}

  @Get('catalogo/buscar')
  buscar(@Query('q') q?: string) {
    return this.casos.buscar(q);
  }

  @Get('catalogo/indice')
  indice() {
    return this.casos.indice();
  }

  @Get('negocio')
  negocio(@Query('tema') tema?: string, @Query('categoria') categoria?: string, @Query('q') q?: string, @Query('limite') limite?: string) {
    // MODULO-IA : `q` (texto libre) es otra forma de pedir `tema`; `limite`, cuántos temas como mucho (1 a 20).
    return this.casos.negocio(tema ?? q, categoria, limite);
  }

  @Get('reglas')
  reglas(@Query('tema') tema?: string) {
    return this.casos.reglas(tema);
  }
}

/**
 * Edición desde el panel (`/api/catalogo-agente/*`), con sesión de una persona. La ficha del servicio se ve en
 * «Servicios» (`servicio:leer`) y la edita quien administra el módulo (`servicio:administrar`, la acción
 * reservada, también `precioDecible`);
 * los temas del negocio y «si preguntan por», con el del módulo «Inteligencia artificial» (`ia:gestionar`, 074). No se borra: se desactiva (`activo: false`) y queda en la auditoría.
 */
@Controller('catalogo-agente')
export class ControladorCatalogoAgentePanel {
  constructor(@Inject(CasosCatalogoAgente) private readonly casos: CasosCatalogoAgente) {}

  @Get('servicios/:id/ficha')
  @Permiso('servicio:leer')
  verFicha(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.verFicha(p.contexto, id);
  }

  @Put('servicios/:id/ficha')
  @Permiso('servicio:administrar')
  guardarFicha(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.guardarFicha(p.contexto, id, cuerpo);
  }

  @Get('temas')
  @Permiso('ia:gestionar')
  temas(@Req() p: Peticion) {
    return this.casos.listarTemas(p.contexto);
  }

  @Post('temas')
  @Permiso('ia:gestionar')
  crearTema(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.guardarTema(p.contexto, cuerpo);
  }

  @Patch('temas/:id')
  @Permiso('ia:gestionar')
  editarTema(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.guardarTema(p.contexto, cuerpo, id);
  }

  @Get('si-preguntan')
  @Permiso('ia:gestionar')
  siPreguntan(@Req() p: Peticion) {
    return this.casos.listarSiPreguntan(p.contexto);
  }

  @Post('si-preguntan')
  @Permiso('ia:gestionar')
  crearSiPreguntan(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.guardarSiPreguntan(p.contexto, cuerpo);
  }

  @Patch('si-preguntan/:id')
  @Permiso('ia:gestionar')
  editarSiPreguntan(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.guardarSiPreguntan(p.contexto, cuerpo, id);
  }
}

/**
 * Carga del catálogo por script (`backend/scripts/catalogo-agente/cargar.ts`) con `CRM_TOKEN_CARGA_CATALOGO`, una
 * credencial distinta de la del agente: el agente lee, no escribe. Sin la variable, 401 para todos. Idempotente y con
 * `simular: true` para ver qué cambiaría sin escribir.
 */
@Controller('interno/catalogo-agente/carga')
@Publico()
@UseGuards(GuardiaCargaCatalogo)
export class ControladorCargaCatalogoAgente {
  constructor(@Inject(CasosCatalogoAgente) private readonly casos: CasosCatalogoAgente) {}

  @Post('servicio')
  servicio(@Body() cuerpo: unknown) {
    return this.casos.cargarServicio(cuerpo);
  }

  @Post('tema')
  tema(@Body() cuerpo: unknown) {
    return this.casos.cargarTema(cuerpo);
  }

  @Post('si-preguntan')
  siPreguntan(@Body() cuerpo: unknown) {
    return this.casos.cargarSiPreguntan(cuerpo);
  }

  @Get('resumen')
  resumen() {
    return this.casos.resumenCarga();
  }
}
