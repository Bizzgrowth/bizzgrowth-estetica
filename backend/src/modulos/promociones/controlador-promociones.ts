import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Req, UseGuards } from '@nestjs/common';
import { ACCIONES_PROMOCIONES, RUTA_PROMOCIONES_AGENTE, RUTA_PROMOCION_NO_APLICA_AGENTE, RUTA_PROMOCIONES_PERSONA_AGENTE, RUTA_VALIDAR_CODIGO_PROMOCION_AGENTE } from '../../comun/contratos';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso, Publico } from '../../nucleo/decoradores';
import { GuardiaServicio } from '../../nucleo/guardia-servicio';
import { CuentaDelAgente } from '../modulo-ia/casos-ia-agente';
import { CasosPromociones } from './casos-promociones';

type Peticion = { contexto: Contexto };

/**
 * `/api/promociones` (módulo «Promociones»). Sin el permiso, 403 de la guardia.: cada ruta pide el permiso de su acción en
 * `ACCIONES_PROMOCIONES` del contrato, la misma tabla con la que el panel muestra o esconde cada botón.
 *
 *   GET  /promociones                     la lista con su estado de hoy (ver)
 *   GET  /promociones/configuracion       la lista, los servicios y categorías activos y cuántas personas hay de
 *                                         cada público (para el formulario: crear o editar)
 *   POST /promociones                     { alcance, servicioId | servicioIds | categorias, publico, mencion, inicio, fin,
 *                                           descripcion, habilitada, codigo? } (crear; sin alcance, público ni mención: un
 *                                           servicio, todas las personas, solo si pregunta)
 *   PATCH /promociones/:id                lo mismo, para editar (editar)
 *   PUT  /promociones/:id/habilitada      { habilitada } enciende o apaga (encender)
 *   DELETE /promociones/:id               la borra (borrar; queda en la auditoría con lo que tenía)
 */
@Controller('promociones')
export class ControladorPromociones {
  constructor(@Inject(CasosPromociones) private readonly casos: CasosPromociones) {}

  @Get()
  @Permiso(ACCIONES_PROMOCIONES.ver)
  listar(@Req() p: Peticion) {
    return this.casos.listar(p.contexto);
  }

  @Get('configuracion')
  @Permiso(ACCIONES_PROMOCIONES.editar)
  configuracion(@Req() p: Peticion) {
    return this.casos.configuracion(p.contexto);
  }

  @Post()
  @Permiso(ACCIONES_PROMOCIONES.crear)
  crear(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.crear(p.contexto, cuerpo);
  }

  @Patch(':id')
  @Permiso(ACCIONES_PROMOCIONES.editar)
  editar(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.editar(p.contexto, id, cuerpo);
  }

  @Put(':id/habilitada')
  @Permiso(ACCIONES_PROMOCIONES.encender)
  interruptor(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.cambiarInterruptor(p.contexto, id, cuerpo);
  }

  @Delete(':id')
  @Permiso(ACCIONES_PROMOCIONES.borrar)
  borrar(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.borrar(p.contexto, id);
  }
}

/**
 * `GET /api/interno/agente/promociones`: lo que lee el asistente, con el token de servicio (ADR-018, como el resto de
 * `/interno/agente/*`; nginx no publica `/api/interno/`). Solo lee: el asistente no crea, cambia ni guarda promociones.
 * Solo las encendidas y vigentes hoy en la zona del negocio; nada si el módulo está apagado.: con código, la descripción llega
 * con el código tapado y sin el código.: esta ruta es la de toda la cuenta y solo trae las promociones para todas las
 * personas y de un solo servicio (un agente anterior nunca recibe una con público ni una sin servicio).
 *
 * POST promociones/persona { persona: { tipo, id } } → las que le aplican hoy a esa persona, con
 *                                     el alcance resuelto. Solo lee.
 *   POST promociones/validar-codigo   { conversacion, codigo, servicio? } → valido (con la promoción, sin el código),
 *                                     invalido (con los intentos que quedan) o bloqueado (5 fallidos hoy en esa conversación)
 *   POST promociones/no-aplica        { pedida, persona? } → cuál de Promociones nombró y por qué no le aplica hoy
 *                                     (para la nota del equipo), «le_aplica» o «ninguna». No guarda lo que pidió. Solo lee.
 */
@Controller('interno/agente')
@Publico()
@UseGuards(GuardiaServicio)
export class ControladorPromocionesAgenteInterno {
  constructor(
    @Inject(CasosPromociones) private readonly casos: CasosPromociones,
    @Inject(CuentaDelAgente) private readonly cuenta: CuentaDelAgente,
  ) {}

  @Get(RUTA_PROMOCIONES_AGENTE)
  async vigentes() {
    return this.casos.paraAgente(await this.cuenta.id());
  }

  @Post(RUTA_PROMOCIONES_PERSONA_AGENTE)
  @HttpCode(200)
  async deLaPersona(@Body() cuerpo: unknown) {
    return this.casos.paraAgentePersona(await this.cuenta.id(), cuerpo);
  }

  @Post(RUTA_PROMOCION_NO_APLICA_AGENTE)
  @HttpCode(200)
  async noAplica(@Body() cuerpo: unknown) {
    return this.casos.porQueNoAplica(await this.cuenta.id(), cuerpo);
  }

  @Post(RUTA_VALIDAR_CODIGO_PROMOCION_AGENTE)
  @HttpCode(200)
  async validarCodigo(@Body() cuerpo: unknown) {
    return this.casos.validarCodigo(await this.cuenta.id(), cuerpo);
  }
}
