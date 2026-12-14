import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso, Publico } from '../../nucleo/decoradores';
import { GuardiaServicio } from '../../nucleo/guardia-servicio';
import { CasosFichaIa, leerPersona } from './casos-ficha-ia';
import { CasosIa, estadoDe } from './casos-ia';
import { CasosIaAgente, CuentaDelAgente } from './casos-ia-agente';
import { fijarServidorAgente, leerCabeceraServidorAgente } from '../interruptores/estado';
import { CasosIaDatos } from './casos-ia-datos';
import { CasosPreguntasSinRespuesta } from './casos-preguntas-sin-respuesta';
import { CasosSolicitudesDatos } from './casos-solicitudes-datos';
import { CasosTransparenciaIa } from './casos-transparencia-ia';

interface Peticion {
  contexto: Contexto;
  header(nombre: string): string | undefined;
}

interface RespuestaHttp {
  setHeader(nombre: string, valor: string): void;
  status(codigo: number): RespuestaHttp;
  json(cuerpo: unknown): void;
  end(): void;
}

/**
 * MODULO-IA: la categoría «Inteligencia artificial» del panel (`/api/ia`). Contrato:
 *  Todas las rutas exigen el único permiso del módulo, `ia:gestionar`
 * (migración 074), y la guardia lo exige en el backend aunque el panel ya oculte
 * el módulo (prueba `modulo-ia-permisos.test.ts`). La ficha de una persona y la persona de una traza piden además
 * `lead:leer` o `cliente:leer` (datos de personas, no configuración).
 */
@Controller('ia')
export class ControladorIa {
  constructor(
    @Inject(CasosIa) private readonly casos: CasosIa,
    @Inject(CasosIaDatos) private readonly datos: CasosIaDatos,
    @Inject(CasosSolicitudesDatos) private readonly solicitudes: CasosSolicitudesDatos,
    @Inject(CasosTransparenciaIa) private readonly transparencia: CasosTransparenciaIa,
    @Inject(CasosPreguntasSinRespuesta) private readonly preguntas: CasosPreguntasSinRespuesta,
  ) {}

  // 
  @Get()
  @Permiso('ia:gestionar')
  resumen(@Req() p: Peticion) {
    return this.casos.resumen(p.contexto);
  }

  // 
  @Get('secciones/:clave')
  @Permiso('ia:gestionar')
  verSeccion(@Req() p: Peticion, @Param('clave') clave: string, @Query('estado') estado?: string) {
    return this.casos.verSeccion(p.contexto, clave, estado);
  }

  @Patch('secciones/:clave')
  @Permiso('ia:gestionar')
  guardarSeccion(@Req() p: Peticion, @Param('clave') clave: string, @Body() cuerpo: unknown) {
    return this.casos.guardarSeccion(p.contexto, clave, cuerpo);
  }

  //  (la ruta de orden va antes que la de un elemento: «orden» no es una clave)
  @Get('listas/:tipo')
  @Permiso('ia:gestionar')
  verLista(@Req() p: Peticion, @Param('tipo') tipo: string, @Query('estado') estado?: string) {
    return this.casos.verLista(p.contexto, tipo, estado);
  }

  @Put('listas/:tipo/orden')
  @Permiso('ia:gestionar')
  reordenar(@Req() p: Peticion, @Param('tipo') tipo: string, @Body() cuerpo: unknown) {
    return this.casos.reordenar(p.contexto, tipo, cuerpo);
  }

  @Put('listas/:tipo/:clave')
  @Permiso('ia:gestionar')
  guardarElemento(@Req() p: Peticion, @Param('tipo') tipo: string, @Param('clave') clave: string, @Body() cuerpo: unknown) {
    return this.casos.guardarElemento(p.contexto, tipo, clave, cuerpo);
  }

  @Delete('listas/:tipo/:clave')
  @Permiso('ia:gestionar')
  borrarElemento(@Req() p: Peticion, @Param('tipo') tipo: string, @Param('clave') clave: string, @Query('revision') revision?: string) {
    return this.casos.borrarElemento(p.contexto, tipo, clave, revision);
  }

  // 
  @Get('diferencias')
  @Permiso('ia:gestionar')
  diferencias(@Req() p: Peticion) {
    return this.casos.diferencias(p.contexto);
  }

  @Post('publicar')
  @HttpCode(200)
  @Permiso('ia:gestionar')
  publicar(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.publicar(p.contexto, cuerpo);
  }

  @Post('descartar')
  @HttpCode(200)
  @Permiso('ia:gestionar')
  descartar(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.descartar(p.contexto, cuerpo);
  }

  @Get('versiones')
  @Permiso('ia:gestionar')
  versiones(@Req() p: Peticion, @Query('limite') limite?: string) {
    return this.casos.versiones(p.contexto, limite);
  }

  @Get('versiones/:version')
  @Permiso('ia:gestionar')
  verVersion(@Req() p: Peticion, @Param('version') version: string) {
    return this.casos.verVersion(p.contexto, version);
  }

  @Post('versiones/:version/restaurar')
  @HttpCode(200)
  @Permiso('ia:gestionar')
  restaurar(@Req() p: Peticion, @Param('version') version: string, @Body() cuerpo: unknown) {
    return this.casos.restaurar(p.contexto, version, cuerpo);
  }

  @Get('historial')
  @Permiso('ia:gestionar')
  historial(@Req() p: Peticion, @Query('limite') limite?: string) {
    return this.casos.historial(p.contexto, limite);
  }

  // 
  @Get('reglas')
  @Permiso('ia:gestionar')
  reglas(@Req() p: Peticion) {
    return this.datos.listarReglas(p.contexto);
  }

  @Post('reglas')
  @Permiso('ia:gestionar')
  crearRegla(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.datos.crearRegla(p.contexto, cuerpo);
  }

  @Patch('reglas/:id')
  @Permiso('ia:gestionar')
  editarRegla(@Req() p: Peticion, @Param('id', new ParseUUIDPipe()) id: string, @Body() cuerpo: unknown) {
    return this.datos.editarRegla(p.contexto, id, cuerpo);
  }

  @Delete('reglas/:id')
  @Permiso('ia:gestionar')
  eliminarRegla(@Req() p: Peticion, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.datos.eliminarRegla(p.contexto, id);
  }

  @Get('horarios')
  @Permiso('ia:gestionar')
  horarios(@Req() p: Peticion) {
    return this.datos.horarios(p.contexto);
  }

  @Get('conocimiento')
  @Permiso('ia:gestionar')
  conocimiento(@Req() p: Peticion, @Query() filtros: Record<string, unknown>) {
    return this.datos.listarConocimiento(p.contexto, filtros ?? {});
  }

  @Post('conocimiento')
  @Permiso('ia:gestionar')
  crearConocimiento(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.datos.crearConocimiento(p.contexto, cuerpo);
  }

  @Patch('conocimiento/:id')
  @Permiso('ia:gestionar')
  editarConocimiento(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.datos.editarConocimiento(p.contexto, id, cuerpo);
  }

  @Get('asesoria')
  @Permiso('ia:gestionar')
  asesoria(@Req() p: Peticion) {
    return this.datos.asesoria(p.contexto);
  }

  @Patch('asesoria')
  @Permiso('ia:gestionar')
  guardarAsesoria(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.datos.guardarAsesoria(p.contexto, cuerpo);
  }

  // «Profesionales y catálogo» se quitó del panel (repetía Servicios y Asignación). En su lugar, los
  // equipos y las personas de Chatwoot para elegir a quién avisa cada responsable.
  @Get('chatwoot-destinos')
  @Permiso('ia:gestionar')
  chatwootDestinos(@Req() p: Peticion) {
    return this.datos.chatwootDestinos(p.contexto);
  }

  @Get('beneficiarios')
  @Permiso('ia:gestionar')
  beneficiarios(@Req() p: Peticion, @Query('chatwootConversacionId') conversacion?: string) {
    return this.datos.beneficiarios(p.contexto, conversacion);
  }

  @Get('fichas/:tipo/:id')
  @Permiso('ia:gestionar')
  ficha(@Req() p: Peticion, @Param('tipo') tipo: string, @Param('id') id: string) {
    return this.datos.ficha(p.contexto, tipo, id);
  }

  // 
  @Get('solicitudes-datos')
  @Permiso('ia:gestionar')
  listarSolicitudes(@Req() p: Peticion, @Query() filtros: Record<string, unknown>) {
    return this.solicitudes.listar(p.contexto, filtros ?? {});
  }

  @Post('solicitudes-datos')
  @Permiso('ia:gestionar')
  registrarSolicitud(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.solicitudes.registrarDesdePanel(p.contexto, cuerpo);
  }

  @Patch('solicitudes-datos/:id')
  @Permiso('ia:gestionar')
  actualizarSolicitud(@Req() p: Peticion, @Param('id', new ParseUUIDPipe()) id: string, @Body() cuerpo: unknown) {
    return this.solicitudes.actualizar(p.contexto, id, cuerpo);
  }

  // 
  @Get('preguntas-sin-respuesta')
  @Permiso('ia:gestionar')
  listarPreguntas(@Req() p: Peticion, @Query() filtros: Record<string, unknown>) {
    return this.preguntas.listar(p.contexto, filtros ?? {});
  }

  @Patch('preguntas-sin-respuesta/:id')
  @Permiso('ia:gestionar')
  actualizarPregunta(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.preguntas.actualizar(p.contexto, id, cuerpo);
  }

  // 
  @Post('vista-previa')
  @HttpCode(200)
  @Permiso('ia:gestionar')
  vistaPrevia(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.transparencia.vistaPrevia(p.contexto, cuerpo);
  }

  @Get('trazas')
  @Permiso('ia:gestionar')
  trazas(@Req() p: Peticion, @Query() consulta: Record<string, unknown>) {
    return this.transparencia.trazas(p.contexto, consulta ?? {});
  }

  @Get('trazas/:turnoId')
  @Permiso('ia:gestionar')
  traza(@Req() p: Peticion, @Param('turnoId') turnoId: string) {
    return this.transparencia.traza(p.contexto, turnoId);
  }

  @Post('probar')
  @HttpCode(200)
  @Permiso('ia:gestionar')
  probar(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.transparencia.probar(p.contexto, cuerpo);
  }

  @Delete('probar/:sesionId')
  @Permiso('ia:gestionar')
  cerrarPrueba(@Req() p: Peticion, @Param('sesionId') sesionId: string) {
    return this.transparencia.cerrarPrueba(p.contexto, sesionId);
  }
}

/**
 * MODULO-IA : lo que el agente lee y escribe del módulo, con el token de servicio (ADR-018). `@Publico()` solo la
 * saca de la guardia de sesiones de personas; la protege `GuardiaServicio`, el nginx del panel responde 404 a
 * `/api/interno/` y el agente llega por la red Docker `interna`.
 */
@Controller('interno/agente')
@Publico()
@UseGuards(GuardiaServicio)
export class ControladorIaAgenteInterno {
  constructor(
    @Inject(CasosIaAgente) private readonly casos: CasosIaAgente,
    @Inject(CasosFichaIa) private readonly fichas: CasosFichaIa,
    @Inject(CasosSolicitudesDatos) private readonly solicitudes: CasosSolicitudesDatos,
    @Inject(CuentaDelAgente) private readonly cuenta: CuentaDelAgente,
    @Inject(CasosPreguntasSinRespuesta) private readonly preguntas: CasosPreguntasSinRespuesta,
  ) {}

  // : la configuración corta, con ETag (304 si no cambió)
  @Get('ia')
  async configuracion(@Req() p: Peticion, @Res() res: RespuestaHttp, @Query('estado') estado?: string) {
    // 195: el agente cuenta sus variables de freno; la pantalla de «Inteligencia artificial» las muestra.
    fijarServidorAgente(leerCabeceraServidorAgente(p.header('x-agente-servidor')));
    const { cuerpo, etag } = await this.casos.configuracion(await this.cuenta.id(), estadoDe(estado ?? 'publicada'));
    return responderConEtag(p, res, cuerpo, etag);
  }

  // 
  @Get('ia/servicios')
  async servicios(@Req() p: Peticion, @Res() res: RespuestaHttp, @Query('q') q?: string, @Query('tema') tema?: string, @Query('estado') estado?: string) {
    const { cuerpo, etag } = await this.casos.servicios(await this.cuenta.id(), q, tema, estadoDe(estado ?? 'publicada'));
    return responderConEtag(p, res, cuerpo, etag);
  }

  @Get('ia/servicios/:clave')
  async servicio(@Param('clave') clave: string, @Query('estado') estado?: string) {
    return this.casos.servicio(await this.cuenta.id(), clave, estadoDe(estado ?? 'publicada'));
  }

  @Get('ia/profesionales')
  async profesionales(@Query('servicio') servicio?: string) {
    return this.casos.profesionales(await this.cuenta.id(), servicio);
  }

  // 
  @Get('ficha')
  async ficha(@Query('personaTipo') tipo?: string, @Query('personaId') id?: string) {
    // R14: con las reservas vivas de quien escribe, de cualquier conversación.
    return this.fichas.leerParaAgente(await this.cuenta.id(), leerPersona({ tipo, id }, { beneficiario: true }));
  }

  // : la persona para quien es la cita (su ficha es la de personaTipo=beneficiario)
  @Post('beneficiarios')
  @HttpCode(200)
  async crearBeneficiario(@Body() cuerpo: unknown) {
    return this.fichas.crearBeneficiario(await this.cuenta.id(), cuerpo);
  }

  @Get('beneficiarios')
  async beneficiarios(@Query('chatwootConversacionId') conversacion?: string) {
    return this.fichas.beneficiariosDeConversacion(await this.cuenta.id(), conversacion);
  }

  @Patch('ficha')
  async actualizarFicha(@Body() cuerpo: unknown) {
    return this.fichas.actualizar(await this.cuenta.id(), cuerpo);
  }

  // 
  @Post('solicitudes-datos')
  @HttpCode(200)
  async solicitudDatos(@Body() cuerpo: unknown) {
    return this.solicitudes.registrarDesdeAgente(await this.cuenta.id(), cuerpo);
  }

  // 
  @Post('preguntas-sin-respuesta')
  @HttpCode(200)
  async preguntaSinRespuesta(@Body() cuerpo: unknown) {
    return this.preguntas.registrarDesdeAgente(await this.cuenta.id(), cuerpo);
  }
}

function responderConEtag(p: Peticion, res: RespuestaHttp, cuerpo: unknown, etag: string): void {
  res.setHeader('ETag', etag);
  res.setHeader('Cache-Control', 'no-cache');
  const pedido = p.header('if-none-match');
  if (pedido && pedido.split(',').map(s => s.trim()).includes(etag)) {
    res.status(304).end();
    return;
  }
  res.status(200).json(cuerpo);
}
