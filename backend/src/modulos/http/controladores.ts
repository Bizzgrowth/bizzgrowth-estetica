import { Body, Controller, Delete, Get, HttpCode, Inject, Optional, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso, Publico, SinCuenta, SoloLee } from '../../nucleo/decoradores';
import { ErrorConflicto, ErrorValidacion } from '../../nucleo/errores-http';
import { ESPERANDO_FOTO_CHATWOOT, fotoDeChatwootLista, SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { GuardiaServicio } from '../../nucleo/guardia-servicio';
import { CasosAgenteInterno } from '../interno/casos-agente-interno';
import { CasosAjustes } from '../ajustes/casos-ajustes';
import { CasosExportacion } from '../ajustes/casos-exportacion';
import { CasosAgenda } from '../agenda/casos-agenda';
import { CasosCalendario } from '../agenda/casos-calendario';
import { CasosProfesionalesAgenda } from '../agenda/casos-profesionales-agenda';
import { CasosConfirmaciones } from '../agenda/casos-confirmaciones';
import { CasosReasignacion } from '../agenda/casos-reasignacion';
import { CasosConversaciones, TOPE_LEADS_LISTA } from '../crm/casos-conversaciones';
import { CasosCrm } from '../crm/casos-crm';
import { CasosAnonimizarCliente } from '../crm/anonimizar-cliente';
import { CasosCuentas } from '../cuentas/casos-cuentas';
import { CasosIdentidad } from '../identidad/casos-identidad';
import { CasosMfa } from '../identidad/casos-mfa';
import { CasosPoliticaMfa } from '../identidad/casos-politica-mfa';
import { CasosPerfil } from '../identidad/casos-perfil';
import { CasosOrdenes } from '../ordenes/casos-ordenes';
import { CasosPagos } from '../pagos/casos-pagos';
import { disposicion } from '../documental/controlador-documental';
import { CasosRoles } from '../identidad/casos-roles';
import { CasosAgente } from '../agente/casos-agente';
import { CasosReglasAgente } from '../agente/casos-reglas';
import { CasosRestablecer } from '../identidad/casos-restablecer';
import { CasosProtocolos } from '../protocolos/casos-protocolos';
import { CasosCampanas } from '../supervision/casos-campanas';
import { CasosKillSwitch } from '../supervision/casos-kill-switch';
import { CasosPanelEjecutivo } from '../supervision/casos-panel-ejecutivo';
import { CasosSaludPublica, type SaludPublica } from '../supervision/salud-publica';
import { CasosRouting } from '../scoring/casos-routing';
import { CasosScoring } from '../scoring/casos-scoring';
import { TrabajosSla } from '../scoring/trabajos-sla';
import { Colas } from '../../nucleo/colas';
import { exigirCuenta } from '../exigir';
import { TrabajosAgenda } from '../agenda/trabajos-agenda';

interface Peticion {
  contexto: Contexto;
  solicitudId?: string;
}

@Controller('salud')
export class ControladorSalud {
  constructor(
    private readonly colas: Colas,
    private readonly trabajos: TrabajosAgenda,
    private readonly saludPublica: CasosSaludPublica,
  ) {}

  @Get()
  @Publico()
  estado(): { estado: 'ok'; servicio: 'crm' } {
    return { estado: 'ok', servicio: 'crm' };
  }

  /**
   * (: la salud de la plataforma para el monitor externo de disponibilidad. 200 si la
   * API, su base, Chatwoot y el agente responden; 503 si alguno falla. Sin sesión y sin datos: solo el estado de cada
   * servicio. La comprobación se comparte 30 s (`CasosSaludPublica`), además del límite global por IP.
   */
  @Get('publica')
  @Publico()
  async publica(@Res({ passthrough: true }) respuesta: { status(codigo: number): unknown; setHeader(nombre: string, valor: string): unknown }): Promise<SaludPublica> {
    const salud = await this.saludPublica.comprobar();
    respuesta.setHeader('Cache-Control', 'no-store');
    if (salud.estado !== 'ok') respuesta.status(503);
    return salud;
  }

  /**
   * Estado de las colas de trabajo diferido. Alimenta el semáforo de salud de
   * integraciones del panel y sirve para ver si algo se atascó.
   */
  @Get('colas')
  @SinCuenta()
  @Permiso('panel:ejecutivo')
  async colasEstado() {
    return { colas: await this.colas.estado() };
  }

  /**
   * Ejecuta ahora la liberación de huecos vencidos, sin esperar al reloj.
   *
   * Existe para operación: si el worker estuvo caído y se acumularon
   * propuestas sin confirmar, no hay que esperar a la hora en punto para
   * devolver esos cupos a la agenda. Es idempotente, así que llamarlo de más
   * no hace daño.
   */
  @Post('colas/liberar-vencidas')
  @SinCuenta()
  @Permiso('cita:leer')
  liberarVencidas(@Req() peticion: Peticion) {
    return this.trabajos.liberarVencidas(exigirCuenta(peticion.contexto));
  }
}

@Controller('sesion')
export class ControladorSesion {
  constructor(private readonly casos: CasosIdentidad) {}

  @Post()
  @Publico()
  entrar(@Body() cuerpo: unknown, @Req() peticion: Peticion) {
    return this.casos.entrar(cuerpo, peticion.solicitudId ?? 'sin-id');
  }

  /** Segundo paso del login: ticket + código TOTP → sesión. */
  @Post('mfa')
  @Publico()
  verificarMfa(@Body() cuerpo: unknown, @Req() peticion: Peticion) {
    return this.casos.verificarMfa(cuerpo, peticion.solicitudId ?? 'sin-id');
  }

  @Post('refresco')
  @Publico()
  refrescar(@Body() cuerpo: unknown) {
    return this.casos.refrescar(cuerpo);
  }

  @Post('cerrar')
  @Publico()
  cerrar(@Body() cuerpo: unknown, @Req() peticion: Peticion) {
    return this.casos.cerrar(cuerpo, peticion.solicitudId ?? 'sin-id');
  }

  @Get('yo')
  @SinCuenta()
  @Permiso('perfil:leer')
  yo(@Req() peticion: Peticion) {
    return this.casos.yo(peticion.contexto);
  }

  @Patch('perfil')
  @SinCuenta()
  @Permiso('perfil:editar')
  perfil(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.actualizarPerfil(peticion.contexto, cuerpo);
  }
}

/**
 * Perfil de quien está usando el CRM: sus datos y su contraseña.
 *
 * Todo cuelga del actor del contexto, nunca de un id en la URL. Editar los
 * datos de otra persona es administrar usuarios, que es otra pantalla y otro
 * permiso; aquí cada cual solo se toca a sí mismo.
 */
@Controller('perfil')
export class ControladorPerfil {
  constructor(private readonly casos: CasosPerfil) {}

  @Get()
  @SinCuenta()
  @Permiso('perfil:leer')
  obtener(@Req() peticion: Peticion) {
    return this.casos.obtener(peticion.contexto);
  }

  @Patch()
  @SinCuenta()
  @Permiso('perfil:editar')
  actualizar(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.actualizar(peticion.contexto, cuerpo);
  }

  @Post('contrasena')
  @SinCuenta()
  @Permiso('perfil:editar')
  contrasena(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.cambiarContrasena(peticion.contexto, cuerpo);
  }

  /**
   * Foto de perfil propia: `{ foto: 'data:image/webp;base64,…' }`, ya reducida
   * en el navegador (≤ 200 KB). Devuelve el perfil con la foto nueva.
   */
  @Post('foto')
  @SinCuenta()
  @Permiso('perfil:editar')
  cambiarFoto(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.cambiarFoto(peticion.contexto, cuerpo);
  }

  /** Quita la foto propia: el panel vuelve al avatar generado. */
  @Delete('foto')
  @SinCuenta()
  @Permiso('perfil:editar')
  quitarFoto(@Req() peticion: Peticion) {
    return this.casos.quitarFoto(peticion.contexto);
  }
}

/**
 * Segundo factor del propio usuario. Va bajo `perfil:editar` porque cada
 * persona administra el suyo: nadie configura el de otro. Lo único que se
 * hace sobre el de otra persona es restablecerlo, con `usuario:leer`
 * y las reglas del enlace de contraseña; la persona lo vuelve a activar sola.
 */
@Controller('mfa')
export class ControladorMfa {
  constructor(
    private readonly casos: CasosMfa,
    private readonly politica: CasosPoliticaMfa,
  ) {}

  /**
   * la política del código de seguridad por rol (qué roles, desde qué día, encendida o no) y cómo va
   * cada rol. Solo quien nombra administradores (`usuario:otorgar-admin`, Dirección). No está entre las rutas abiertas
   * sin código: si ya le rige y no lo tiene activo, primero lo activa.
   */
  @Get('politica')
  @SinCuenta()
  @Permiso('usuario:otorgar-admin')
  verPolitica(@Req() peticion: Peticion) {
    return this.politica.obtener(peticion.contexto);
  }

  @Put('politica')
  @SinCuenta()
  @Permiso('usuario:otorgar-admin')
  guardarPolitica(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.politica.guardar(peticion.contexto, cuerpo);
  }

  @Get()
  @SinCuenta()
  @Permiso('perfil:leer')
  estado(@Req() peticion: Peticion) {
    return this.casos.estado(peticion.contexto);
  }

  @Post('iniciar')
  @SinCuenta()
  @Permiso('perfil:editar')
  iniciar(@Req() peticion: Peticion) {
    return this.casos.iniciar(peticion.contexto);
  }

  @Post('confirmar')
  @SinCuenta()
  @Permiso('perfil:editar')
  confirmar(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.confirmar(peticion.contexto, cuerpo);
  }

  @Post('desactivar')
  @SinCuenta()
  @Permiso('perfil:editar')
  desactivar(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.desactivar(peticion.contexto, cuerpo);
  }

  /** códigos de recuperación nuevos, con un código de la aplicación. Los anteriores dejan de servir. */
  @Post('codigos')
  @SinCuenta()
  @Permiso('perfil:editar')
  regenerarCodigos(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.regenerarCodigos(peticion.contexto, cuerpo);
  }

  /** olvida los equipos recordados: en todos vuelve a pedirse el código al entrar. */
  @Post('olvidar-equipos')
  @SinCuenta()
  @Permiso('perfil:editar')
  olvidarEquipos(@Req() peticion: Peticion) {
    return this.casos.olvidarEquipos(peticion.contexto);
  }

  /**
   * restablecer la verificación de otra persona (perdió el celular y sus códigos). El permiso de la ruta es el
   * del enlace de contraseña (`usuario:leer`, sin ser de solo lectura); el caso aplica las reglas por persona.
   */
  @Post('usuarios/:id/restablecer')
  @SinCuenta()
  @Permiso('usuario:leer')
  restablecerDe(@Req() peticion: Peticion, @Param('id', ParseUUIDPipe) id: string, @Body() cuerpo: unknown) {
    return this.casos.restablecerDe(peticion.contexto, id, cuerpo);
  }
}

/**
 * Usuarios. Todas las rutas van con el permiso del módulo (`usuario:leer`; AUDITORÍA solo consulta) y el caso de uso
 * exige lo demás: crear, suspender y eliminar, el permiso de plataforma (`usuario:crear`,
 * `usuario:suspender`, `usuario:eliminar`, en todos los negocios) o el de Gestión del negocio
 * (`usuario:gestionar-cuenta`, solo su equipo, sin Dirección ni Administración y sin dejarla sin Gestión activa).
 */
@Controller('usuarios')
export class ControladorUsuarios {
  constructor(private readonly casos: CasosIdentidad) {}

  @Get()
  @SinCuenta()
  @Permiso('usuario:leer')
  listar(@Req() peticion: Peticion) {
    return this.casos.listar(peticion.contexto);
  }

  @Post()
  @SinCuenta()
  @Permiso('usuario:leer')
  crear(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.crear(peticion.contexto, cuerpo);
  }

  @Patch(':id')
  @SinCuenta()
  @Permiso('usuario:leer')
  actualizar(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.actualizar(peticion.contexto, id, cuerpo);
  }

  @Delete(':id')
  @SinCuenta()
  @Permiso('usuario:leer')
  eliminar(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.eliminar(peticion.contexto, id);
  }
}

/**
 * Catálogo de roles de negocio. Es de lectura para quien pueda
 * consultar usuarios; asignarlos exige poder editarlos.
 */
@Controller('roles')
export class ControladorRoles {
  constructor(private readonly casos: CasosRoles) {}

  @Get()
  @SinCuenta()
  @Permiso('usuario:leer')
  listar() {
    return this.casos.listar();
  }

  @Get('usuario/:id')
  @SinCuenta()
  @Permiso('usuario:leer')
  deUsuario(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.rolesVisibles(peticion.contexto, id);
  }

  @Post('usuario/:id')
  @SinCuenta()
  @Permiso('usuario:leer')
  asignar(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.asignar(peticion.contexto, id, cuerpo);
  }
}

@Controller('cuentas')
export class ControladorCuentas {
  constructor(private readonly casos: CasosCuentas) {}

  @Get()
  @SinCuenta()
  @Permiso('cuenta:leer')
  listar() {
    return this.casos.listar();
  }

  @Post()
  @SinCuenta()
  @Permiso('cuenta:crear')
  crear(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.crear(peticion.contexto, cuerpo);
  }

  @Patch(':id')
  @SinCuenta()
  @Permiso('cuenta:editar')
  renombrar(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.renombrar(peticion.contexto, id, cuerpo);
  }

  @Post(':id/archivar')
  @SinCuenta()
  @Permiso('cuenta:archivar')
  archivar(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.fijarEstado(peticion.contexto, id, 'archivada');
  }

  @Post(':id/reactivar')
  @SinCuenta()
  @Permiso('cuenta:archivar')
  reactivar(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.fijarEstado(peticion.contexto, id, 'activa');
  }

  @Delete(':id')
  @SinCuenta()
  @Permiso('cuenta:eliminar')
  eliminar(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.eliminar(peticion.contexto, id);
  }
}

@Controller('clientes')
export class ControladorClientes {
  constructor(
    private readonly casos: CasosCrm,
    private readonly agenda: CasosAgenda,
    private readonly anonimizacion: CasosAnonimizarCliente,
  ) {}

  @Get()
  @Permiso('cliente:leer', 'cita:leer', 'pago:leer', 'orden:leer')
  listar(
    @Req() peticion: Peticion,
    @Query('q') q?: string,
    @Query('limite') limite?: string,
    @Query('cursor') cursor?: string,
  ) {
    return this.casos.listarClientes(peticion.contexto, q, limite, cursor);
  }

  @Post()
  @Permiso('cliente:leer')
  crear(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.crearCliente(peticion.contexto, cuerpo);
  }

  @Get(':id')
  @Permiso('cliente:leer', 'cita:leer', 'pago:leer', 'orden:leer')
  uno(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.obtenerCliente(peticion.contexto, id);
  }

  @Patch(':id')
  @Permiso('cliente:leer')
  actualizar(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.actualizarCliente(peticion.contexto, id, cuerpo);
  }

  /** Las citas del cliente, para su ficha: sin pedir la agenda de toda la cuenta. */
  @Get(':id/citas')
  @Permiso('cliente:leer')
  async citas(@Req() peticion: Peticion, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.casos.obtenerCliente(peticion.contexto, id);
    return this.agenda.citasDeCliente(peticion.contexto, id);
  }

  @Delete(':id')
  @Permiso('cliente:eliminar')
  eliminar(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.eliminarCliente(peticion.contexto, id);
  }

  /** «Anonimizar cliente»: qué se conserva, qué se borra y qué lo impide, antes de confirmar. */
  @Get(':id/anonimizacion')
  @Permiso('cliente:anonimizar')
  anonimizacionPrevia(@Req() peticion: Peticion, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.anonimizacion.vistaPrevia(peticion.contexto, id);
  }

  /** Irreversible: `{ motivo, confirmacion: 'ANONIMIZAR' }`. */
  @Post(':id/anonimizar')
  @Permiso('cliente:anonimizar')
  anonimizar(@Req() peticion: Peticion, @Param('id', new ParseUUIDPipe()) id: string, @Body() cuerpo: unknown) {
    return this.anonimizacion.anonimizar(peticion.contexto, id, cuerpo);
  }

  /** Vuelve a intentar borrar en Chatwoot los contactos que quedaron pendientes. */
  @Post(':id/anonimizar/chatwoot')
  @Permiso('cliente:anonimizar')
  reintentarChatwoot(@Req() peticion: Peticion, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.anonimizacion.reintentarChatwoot(peticion.contexto, id);
  }

  /** Gestiones manuales del contact center en la ficha 360. */
  @Get(':id/interacciones')
  @Permiso('cliente:leer')
  interacciones(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.listarInteracciones(peticion.contexto, 'cliente', id);
  }

  @Post(':id/interacciones')
  @Permiso('cliente:leer')
  registrarInteraccion(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.registrarInteraccion(peticion.contexto, 'cliente', id, cuerpo);
  }
}

@Controller('leads')
export class ControladorLeads {
  constructor(private readonly casos: CasosCrm) {}

  @Get()
  @Permiso('lead:leer')
  listar(
    @Req() peticion: Peticion,
    @Query('limite') limite?: string,
    @Query('cursor') cursor?: string,
  ) {
    return this.casos.listarLeads(peticion.contexto, limite, cursor);
  }

  @Post()
  @Permiso('lead:leer')
  crear(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.crearLead(peticion.contexto, cuerpo);
  }

  /** lo que precarga la edición del lead y no viaja en la lista (el correo). */
  @Get(':id/edicion')
  @Permiso('lead:leer')
  datosEdicion(@Req() peticion: Peticion, @Param('id', ParseUUIDPipe) id: string) {
    return this.casos.datosEdicionLead(peticion.contexto, id);
  }

  /** editar el lead (nombre, teléfono, correo, servicio de interés y notas). Un permiso por módulo. */
  @Patch(':id')
  @Permiso('lead:leer')
  editar(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.editarLead(peticion.contexto, id, cuerpo);
  }

  @Post(':id/convertir')
  @Permiso('lead:leer')
  convertir(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.convertirLead(peticion.contexto, id, cuerpo);
  }

  /**
   * «Pasar a cliente» con los datos que ya tiene el lead, sin formulario. El GET dice qué haría (crear,
   * unir a un cliente que ya existe, ya es cliente o qué falta); el POST lo hace. Módulo Leads y, dentro del caso,
   * también `cliente:leer` (crea clientes).
   */
  @Get(':id/paso-a-cliente')
  @Permiso('lead:leer')
  verPasoACliente(@Req() peticion: Peticion, @Param('id', ParseUUIDPipe) id: string) {
    return this.casos.verPasoACliente(peticion.contexto, id);
  }

  @Post(':id/pasar-a-cliente')
  @Permiso('lead:leer')
  pasarACliente(@Req() peticion: Peticion, @Param('id', ParseUUIDPipe) id: string) {
    return this.casos.pasarACliente(peticion.contexto, id);
  }

  /** Auditoría F2-8 (ficha v2): lo que el diálogo de conversión precarga (los datos que la asesora guardó en el lead). */
  @Get(':id/datos-ficha')
  @Permiso('lead:leer')
  datosFicha(@Req() peticion: Peticion, @Param('id', ParseUUIDPipe) id: string) {
    return this.casos.datosFichaLead(peticion.contexto, id);
  }

  @Delete(':id')
  @Permiso('lead:eliminar')
  eliminar(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.eliminarLead(peticion.contexto, id);
  }

  /** Gestiones manuales del contact center sobre el lead. */
  @Get(':id/interacciones')
  @Permiso('lead:leer')
  interacciones(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.listarInteracciones(peticion.contexto, 'lead', id);
  }

  @Post(':id/interacciones')
  @Permiso('lead:leer')
  registrarInteraccion(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.registrarInteraccion(peticion.contexto, 'lead', id, cuerpo);
  }
}

/**
 * Conversaciones de WhatsApp leídas de Chatwoot (frente A, demo del
 * ): leads con su conversación, resumen por cliente, ficha y
 * tablero. Solo lectura; la ficha queda en la auditoría.
 */
@Controller('conversaciones')
export class ControladorConversaciones {
  constructor(private readonly casos: CasosConversaciones) {}

  @Get('estado')
  @Permiso('perfil:leer')
  estado() {
    return this.casos.estado();
  }

  /**
   * La lista de Leads. Con `?pagina=` (lo que pide el panel): una página filtrada en el servidor
   * (`q`, `estado`, `canal`, `campana`, `llegada`, `etapa`, `tratamiento`, `responde`, `id`, `porPagina`). Sin él, la
   * lista de antes (hasta `TOPE_LEADS_LISTA`), para un panel anterior a; con `?limite=` trae solo los N leads más
   * recientes (los totales siguen siendo los de toda la cuenta).
   */
  @Get('leads')
  @Permiso('lead:leer')
  leads(@Req() peticion: Peticion, @Query() consulta: Record<string, unknown>) {
    if (consulta['pagina'] !== undefined) return this.casos.paginaLeads(peticion.contexto, consulta);
    const limite = consulta['limite'];
    if (limite === undefined || limite === '') return this.casos.leads(peticion.contexto);
    const n = Number(limite);
    if (!Number.isInteger(n) || n < 1 || n > TOPE_LEADS_LISTA) {
      throw new ErrorValidacion('Límite inválido.', [{ campo: 'limite', mensaje: `Entre 1 y ${TOPE_LEADS_LISTA}.` }]);
    }
    return this.casos.leads(peticion.contexto, n);
  }

  @Get('clientes')
  @Permiso('cliente:leer')
  clientes(@Req() peticion: Peticion) {
    return this.casos.resumenesClientes(peticion.contexto);
  }

  @Get('leads/:id')
  @Permiso('lead:leer')
  deLead(@Req() peticion: Peticion, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.casos.dePersona(peticion.contexto, 'lead', id);
  }

  @Get('clientes/:id')
  @Permiso('cliente:leer')
  deCliente(@Req() peticion: Peticion, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.casos.dePersona(peticion.contexto, 'cliente', id);
  }

  @Get('tablero')
  @Permiso('panel:ejecutivo')
  tablero(@Req() peticion: Peticion, @Query('dias') dias?: string, @Query('bandeja') bandeja?: string) {
    return this.casos.tablero(peticion.contexto, dias, bandeja);
  }
}

/**
 * Un solo módulo, «Servicios»: verlo, con `servicio:leer`crear, editar, borrar y los
 * precios, con `servicio:administrar`, la acción reservada del módulo (antes el módulo aparte «Catálogo y
 * precios»). Ninguna ruta es pública ni interna: el agente de IA lee el catálogo por `/api/interno/agente/*` y no
 * escribe aquí.
 */
@Controller('servicios')
export class ControladorServicios {
  constructor(
    private readonly casos: CasosCrm,
    private readonly routing: CasosRouting,
  ) {}

  /** El catálogo, sin precios (recepción no ve precios). */
  @Get()
  @Permiso('servicio:leer')
  listar(@Req() peticion: Peticion) {
    return this.casos.listarServicios(peticion.contexto, false);
  }

  /**
   * Quién atiende el servicio, en su orden. Lo lee de la matriz de «Asignación y calificación», que es su dueña
   * y donde se cambia (`POST /routing/matriz`): aquí no se escribe ni se copia.
   */
  @Get(':id/profesionales')
  @Permiso('servicio:leer')
  profesionales(@Req() peticion: Peticion, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.routing.profesionalesDe(peticion.contexto, id);
  }

  /** El catálogo con su precio de referencia: solo quien administra (y la matriz de roles). */
  @Get('catalogo')
  @Permiso('servicio:administrar')
  catalogo(@Req() peticion: Peticion) {
    return this.casos.listarServicios(peticion.contexto, true);
  }

  @Post()
  @Permiso('servicio:administrar')
  crear(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.guardarServicio(peticion.contexto, cuerpo);
  }

  /** Renombrar una categoría o unirla con otra: `{ de, a }`. Pasa a todos sus servicios. */
  @Post('categorias/renombrar')
  @Permiso('servicio:administrar')
  renombrarCategoria(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.renombrarCategoria(peticion.contexto, cuerpo);
  }

  @Patch(':id')
  @Permiso('servicio:administrar')
  actualizar(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.guardarServicio(peticion.contexto, cuerpo, id);
  }

  @Delete(':id')
  @Permiso('servicio:administrar')
  eliminar(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.eliminarServicio(peticion.contexto, id);
  }

  /** «Servicio de alto valor»: el interruptor del criterio «ticket» del scoring. No es un precio. */
  @Patch(':id/alto-valor')
  @Permiso('servicio:administrar')
  altoValor(@Req() peticion: Peticion, @Param('id', new ParseUUIDPipe()) id: string, @Body() cuerpo: unknown) {
    return this.casos.marcarAltoValor(peticion.contexto, id, cuerpo);
  }
}

@Controller('profesionales')
export class ControladorProfesionales {
  constructor(private readonly casos: CasosAgenda) {}

  @Get()
  @Permiso('routing:leer')
  listar(@Req() peticion: Peticion) {
    return this.casos.listarProfesionales(peticion.contexto);
  }

  @Post()
  @Permiso('routing:leer')
  crear(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.crearProfesional(peticion.contexto, cuerpo);
  }

  /**
   * Jornada semanal del profesional.
   *
   * Basta con poder leer la agenda: es el horario de atención del negocio,
   * no un dato del empleado. Sin esto la agenda no puede distinguir «no
   * atiende los domingos» de «hoy ya no le queda hueco», y las dos cosas se
   * veían como una columna vacía.
   */
  @Get(':id/disponibilidad')
  @Permiso('cita:leer')
  verDisponibilidad(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.listarDisponibilidad(peticion.contexto, id);
  }

  @Post('disponibilidad')
  @Permiso('routing:leer')
  disponibilidad(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.agregarDisponibilidad(peticion.contexto, cuerpo);
  }

  /**
   * «Agenda › Horario de los profesionales»: reemplaza la jornada habitual de la semana. Es parte del módulo
   * «Agenda y confirmaciones» (`cita:leer`, un permiso por módulo); con ámbito «propios», solo la suya (403 si no).
   */
  @Put(':id/jornada')
  @Permiso('cita:leer')
  jornada(@Req() peticion: Peticion, @Param('id', new ParseUUIDPipe()) id: string, @Body() cuerpo: unknown) {
    return this.casos.reemplazarJornada(peticion.contexto, id, cuerpo);
  }
}

@Controller('agenda')
export class ControladorAgenda {
  constructor(
    private readonly casos: CasosAgenda,
    private readonly calendarioCasos: CasosCalendario,
    private readonly confirmaciones: CasosConfirmaciones,
    private readonly profesionales: CasosProfesionalesAgenda,
    private readonly reasignacion: CasosReasignacion,
  ) {}

  /**
   * los profesionales del negocio en «Agenda › Horario de los profesionales», con o sin usuario del CRM. Ver,
   * con el módulo; agregar, editar, desactivar y borrar, quien ve la agenda de todos y no es de solo lectura
   * (`puedeGestionar`; el caso de uso lo vuelve a mirar).
   */
  @Get('profesionales')
  @Permiso('cita:leer')
  listarProfesionales(@Req() peticion: Peticion) {
    return this.profesionales.listar(peticion.contexto);
  }

  @Post('profesionales')
  @Permiso('cita:leer')
  crearProfesional(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.profesionales.crear(peticion.contexto, cuerpo);
  }

  @Patch('profesionales/:id')
  @Permiso('cita:leer')
  editarProfesional(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.profesionales.editar(peticion.contexto, id, cuerpo);
  }

  /** Solo sin citas; con citas, desactivar (`PATCH` con `activo: false`). */
  @Delete('profesionales/:id')
  @Permiso('cita:leer')
  borrarProfesional(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.profesionales.borrar(peticion.contexto, id);
  }

  /**
   * Calendario Día/Semana: profesionales con jornada, bloqueos y citas, más
   * cierres, festivos y reservas de la IA, en una sola respuesta. `desde` y
   * `hasta` en AAAA-MM-DD (máximo 14 días) y `profesionalId` opcional. Con
   * ámbito «propios» el profesional recibe solo su columna; la lectura con
   * citas queda en auditoría (lleva nombres de clientes).
   */
  @Get('calendario')
  @Permiso('cita:leer')
  calendario(@Req() peticion: Peticion, @Query() query: Record<string, unknown>) {
    return this.calendarioCasos.calendario(peticion.contexto, query);
  }

  /**
   * Resumen para las vistas Mes y Año: cuántas citas tiene cada día del rango
   * y si es festivo, sin datos de clientes. `desde` y `hasta` en AAAA-MM-DD
   * (máximo 366 días) y `profesionalId` opcional; mismo ámbito y mismas citas
   * que `calendario`.
   */
  @Get('resumen')
  @Permiso('cita:leer')
  resumen(@Req() peticion: Peticion, @Query() query: Record<string, unknown>) {
    return this.calendarioCasos.resumen(peticion.contexto, query);
  }

  /**
   * ¿Cabe esta cita? Cruce con otra, fuera de la jornada, sobre un bloqueo o
   * fuera del intervalo. Solo comprueba: no crea ni mueve nada. Lo pide quien
   * agenda, así que exige el mismo permiso que agendar.
   */
  @Post('citas/validar')
  @Permiso('cita:leer')
  validarCita(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.validarCita(peticion.contexto, cuerpo);
  }

  /**
   * Reprogramar: mover la cita a otra hora y, si se quiere, a otro
   * profesional. No hay un permiso de «editar cita»: mover es volver a
   * agendar: va con el módulo Agenda, `cita:leer`, como crearla.
   */
  @Patch('citas/:id')
  @Permiso('cita:leer')
  reprogramarCita(@Req() peticion: Peticion, @Param('id', new ParseUUIDPipe()) id: string, @Body() cuerpo: unknown) {
    return this.casos.reprogramarCita(peticion.contexto, id, cuerpo);
  }

  /** La atención terminó: la cita pasa de «en atención» a «atendida» en el calendario. */
  @Post('citas/:id/cerrar-atencion')
  @Permiso('cita:leer')
  cerrarAtencion(@Req() peticion: Peticion, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.confirmaciones.cerrarAtencion(peticion.contexto, id);
  }

  /** Reglas de bloqueo (sin expandir), de un profesional o de todos. No llevan datos de clientes. */
  @Get('bloqueos')
  @Permiso('cita:leer')
  bloqueos(@Req() peticion: Peticion, @Query('profesionalId') profesionalId?: string) {
    return this.calendarioCasos.listarBloqueos(peticion.contexto, profesionalId);
  }

  /**
   * Bloquear la agenda de un profesional (almuerzo, congreso, vacaciones…),
   * desde «Agenda › Horario de los profesionales». Es parte del módulo Agenda
   * (`cita:leer`, un permiso por módulo), como su horario: con ámbito
   * «propios», el profesional solo bloquea y desbloquea su propia agenda
   * (403 si no; lo mira el caso de uso).
   */
  @Post('bloqueos')
  @Permiso('cita:leer')
  crearBloqueo(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.calendarioCasos.crearBloqueo(peticion.contexto, cuerpo);
  }

  /**
   * Antes de guardar un bloqueo: las citas del profesional que caen en él y, para cada una, quién la puede atender a
   * esa misma hora. Mismo cuerpo que `POST bloqueos`; no guarda nada. Lleva nombres de clientes con el alcance de quien
   * pregunta, como el calendario.
   */
  @Post('bloqueos/citas-afectadas')
  @Permiso('cita:leer')
  citasAfectadasBloqueo(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.reasignacion.citasAfectadas(peticion.contexto, cuerpo);
  }

  /** Qué hacer con una cita que cae en un bloqueo: pasarla a otro profesional, moverla de hora o dejarla marcada. */
  @Post('bloqueos/citas/:citaId')
  @Permiso('cita:leer')
  decidirCitaEnBloqueo(@Req() peticion: Peticion, @Param('citaId', new ParseUUIDPipe()) citaId: string, @Body() cuerpo: unknown) {
    return this.reasignacion.decidir(peticion.contexto, citaId, cuerpo);
  }

  @Delete('bloqueos/:id')
  @Permiso('cita:leer')
  eliminarBloqueo(@Req() peticion: Peticion, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.calendarioCasos.eliminarBloqueo(peticion.contexto, id);
  }

  @Get('citas')
  @Permiso('cita:leer')
  citas(@Req() peticion: Peticion, @Query('desde') desde?: string, @Query('hasta') hasta?: string) {
    return this.casos.listarCitas(peticion.contexto, desde, hasta);
  }

  /** Los recordatorios de una cita: los que salieron y cuándo saldrían los demás (o por qué no). Solo lee. */
  @Get('citas/:id/recordatorios')
  @Permiso('cita:leer')
  recordatoriosDeCita(@Req() peticion: Peticion, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.confirmaciones.recordatoriosProgramados(peticion.contexto, id);
  }

  @Post('citas')
  @Permiso('cita:leer')
  crear(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.crearCita(peticion.contexto, cuerpo);
  }

  @Post('citas/:id/transicion')
  @Permiso('cita:leer')
  transicion(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.transicionar(peticion.contexto, id, cuerpo);
  }

  @Delete('citas/:id')
  @Permiso('cita:eliminar')
  eliminar(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.eliminarCita(peticion.contexto, id);
  }
}

/**
 * Confirmaciones, recordatorios y check-in.
 */
@Controller('confirmaciones')
export class ControladorConfirmaciones {
  constructor(private readonly casos: CasosConfirmaciones) {}

  /** Cola de citas próximas sin confirmar: lo que mira recepción. */
  @Get('pendientes')
  @Permiso('cita:leer')
  pendientes(@Req() peticion: Peticion) {
    return this.casos.pendientesDeConfirmar(peticion.contexto);
  }

  @Get('cita/:id')
  @Permiso('cita:leer')
  historial(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.historial(peticion.contexto, id);
  }

  @Post('cita/:id/confirmar')
  @Permiso('cita:leer')
  confirmar(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: { via?: string }) {
    return this.casos.confirmar(peticion.contexto, id, cuerpo?.via ?? 'panel');
  }

  /** Check-in manual: lo marca una persona, no el sistema. */
  @Post('cita/:id/llego')
  @Permiso('cita:leer')
  llego(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.registrarLlegada(peticion.contexto, id, true);
  }

  @Post('cita/:id/no-llego')
  @Permiso('cita:leer')
  noLlego(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.registrarLlegada(peticion.contexto, id, false);
  }

  /**
   * Dispara ahora la ronda de recordatorios de la propia cuenta, sin esperar
   * al reloj. Se acota a la cuenta del solicitante: el barrido global lo hace
   * el trabajo programado, que no actúa en nombre de ninguna persona.
   */
  @Post('procesar')
  @Permiso('cita:leer')
  procesar(@Req() peticion: Peticion) {
    return this.casos.procesarPendientes(exigirCuenta(peticion.contexto));
  }
}

/**
 * Pagos y anticipos (P2). Validar tiene permiso propio porque es el acto
 * humano que reserva el cupo: no basta con poder editar.
 */
@Controller('pagos')
export class ControladorPagos {
  constructor(private readonly casos: CasosPagos) {}

  @Get()
  @Permiso('pago:leer')
  listar(
    @Req() peticion: Peticion,
    @Query('estado') estado?: string,
    @Query('limite') limite?: string,
    @Query('cursor') cursor?: string,
  ) {
    return this.casos.listar(peticion.contexto, estado, limite, cursor);
  }

  /** Las cifras de arriba de la pantalla: por validar, esperando pago, cobrado hoy y este mes. Va antes de `:id`. */
  @Get('resumen')
  @Permiso('pago:leer')
  resumen(@Req() peticion: Peticion) {
    return this.casos.resumen(peticion.contexto);
  }

  /** Las órdenes emitidas de un cliente con su saldo, para abonar un cobro a una de ellas. Va antes de `:id`. */
  @Get('ordenes-de-cliente/:clienteId')
  @Permiso('pago:leer')
  ordenesDeCliente(@Req() peticion: Peticion, @Param('clienteId') clienteId: string) {
    return this.casos.ordenesDeCliente(peticion.contexto, clienteId);
  }

  /** Las reservas de la IA de un cliente que esperan su abono, para unir el pago que lo cubre. Va antes de `:id`. */
  @Get('reservas-de-cliente/:clienteId')
  @Permiso('pago:leer')
  reservasEsperandoAbono(@Req() peticion: Peticion, @Param('clienteId') clienteId: string) {
    return this.casos.reservasEsperandoAbono(peticion.contexto, clienteId);
  }

  @Post()
  @Permiso('pago:leer')
  crear(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.crear(peticion.contexto, cuerpo);
  }

  @Get(':id')
  @Permiso('pago:leer')
  uno(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.obtener(peticion.contexto, id);
  }

  @Post(':id/comprobante')
  @Permiso('pago:leer')
  comprobante(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.registrarComprobante(peticion.contexto, id, cuerpo);
  }

  /** Los comprobantes del pago (sin el archivo), para quien lo valida. */
  @Get(':id/comprobantes')
  @Permiso('pago:leer')
  comprobantes(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.comprobantes(peticion.contexto, id);
  }

  /** El archivo del comprobante, para verlo en el navegador antes de validar. Cada apertura queda en la auditoría. */
  @Get(':id/comprobantes/:comprobanteId/archivo')
  @Permiso('pago:leer')
  async archivoComprobante(
    @Req() peticion: Peticion,
    @Param('id') id: string,
    @Param('comprobanteId') comprobanteId: string,
    @Res() res: { setHeader(nombre: string, valor: string): void; send(cuerpo: Buffer): void },
  ) {
    const archivo = await this.casos.archivoComprobante(peticion.contexto, id, comprobanteId);
    res.setHeader('Content-Type', archivo.tipoMime);
    res.setHeader('Content-Disposition', disposicion(archivo.nombre).replace(/^attachment/, 'inline'));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.send(archivo.contenido);
  }

  /** Único camino a validado_humano. Exige un actor, siempre. */
  @Post(':id/validar')
  @Permiso('pago:leer')
  validar(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo?: unknown) {
    return this.casos.validar(peticion.contexto, id, cuerpo);
  }

  /** Une el pago a una orden del mismo cliente (`{ ordenId }`) o lo desune (`{ ordenId: null }`). */
  @Put(':id/orden')
  @Permiso('pago:leer')
  unirOrden(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.unirOrden(peticion.contexto, id, cuerpo);
  }

  @Post(':id/rechazar')
  @Permiso('pago:leer')
  rechazar(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.rechazar(peticion.contexto, id, cuerpo);
  }
}

/**
 * Órdenes de servicio (P2). Un módulo entero, `orden:leer`, con sus valores
 * (080): el profesional y recepción no lo tienen.
 */
@Controller('ordenes')
export class ControladorOrdenes {
  constructor(private readonly casos: CasosOrdenes) {}

  @Get()
  @Permiso('orden:leer')
  listar(
    @Req() peticion: Peticion,
    @Query('estado') estado?: string,
    @Query('limite') limite?: string,
    @Query('cursor') cursor?: string,
  ) {
    return this.casos.listar(peticion.contexto, estado, limite, cursor);
  }

  /** Cartera por valor pendiente, para la gerencia. */
  @Get('cartera')
  @Permiso('orden:leer')
  cartera(@Req() peticion: Peticion) {
    return this.casos.cartera(peticion.contexto);
  }

  /**
   * Ítems ejecutados de un día con responsable y valor aplicado, para que
   * gerencia valide «lo realizado concuerda con lo pagado».
   * Va antes de `:id` para que «ejecutados» no se lea como un id.
   */
  @Get('ejecutados')
  @Permiso('orden:leer')
  ejecutados(@Req() peticion: Peticion, @Query('dia') dia?: string) {
    return this.casos.ejecutadosDelDia(peticion.contexto, dia);
  }

  /** El mismo listado en CSV (`separador` «,» o «;»); cada descarga queda en auditoría. */
  @Get('ejecutados/csv')
  @Permiso('orden:leer')
  exportarEjecutados(
    @Req() peticion: Peticion,
    @Query('dia') dia?: string,
    @Query('separador') separador?: string,
  ) {
    return this.casos.exportarEjecutados(peticion.contexto, dia, separador);
  }

  @Post()
  @Permiso('orden:leer')
  crear(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.crear(peticion.contexto, cuerpo);
  }

  @Get(':id')
  @Permiso('orden:leer')
  uno(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.obtener(peticion.contexto, id);
  }

  /** Borra una orden en borrador (una emitida no se borra). */
  @Delete(':id')
  @Permiso('orden:leer')
  borrar(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.borrarBorrador(peticion.contexto, id);
  }

  /** Congela los precios del catálogo en la orden. */
  @Post(':id/emitir')
  @Permiso('orden:leer')
  emitir(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.emitir(peticion.contexto, id);
  }

  @Post(':id/items/:itemId/ejecutar')
  @Permiso('orden:leer')
  ejecutar(@Req() peticion: Peticion, @Param('id') id: string, @Param('itemId') itemId: string) {
    return this.casos.marcarItem(peticion.contexto, id, itemId, true);
  }

  @Post(':id/items/:itemId/desmarcar')
  @Permiso('orden:leer')
  desmarcar(@Req() peticion: Peticion, @Param('id') id: string, @Param('itemId') itemId: string) {
    return this.casos.marcarItem(peticion.contexto, id, itemId, false);
  }
}

@Controller('ajustes')
export class ControladorAjustes {
  constructor(private readonly casos: CasosAjustes) {}

  @Get('cuenta')
  @Permiso('ajuste:cuenta')
  cuenta(@Req() peticion: Peticion) {
    return this.casos.leerCuenta(peticion.contexto);
  }

  @Patch('cuenta')
  @Permiso('ajuste:cuenta')
  guardarCuenta(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.guardarCuenta(peticion.contexto, cuerpo);
  }

  /** El interruptor del envío a Meta: lo ve quien ve «Dirección» (está en «Conexiones»). */
  @Get('meta-capi')
  @Permiso('panel:ejecutivo')
  metaCapi(@Req() peticion: Peticion) {
    return this.casos.leerMetaCapi(peticion.contexto);
  }

  /** Lo encienden y lo apagan solo Dirección y Administración (`ajuste:cuenta`, permiso de plataforma). */
  @Patch('meta-capi')
  @Permiso('ajuste:cuenta')
  guardarMetaCapi(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.guardarMetaCapi(peticion.contexto, cuerpo);
  }
}

/**
 * Exportar información: clientes, leads o citas en CSV, con
 * `desde`/`hasta` opcionales (AAAA-MM-DD, días del negocio). Cada descarga queda
 * en la auditoría. Un solo permiso para el módulo: `exportar:gestionar` (077).
 */
@Controller('exportar')
export class ControladorExportacion {
  constructor(private readonly casos: CasosExportacion) {}

  @Get(':entidad')
  @Permiso('exportar:gestionar')
  exportar(@Req() peticion: Peticion, @Param('entidad') entidad: string, @Query() consulta: Record<string, unknown>) {
    return this.casos.exportar(peticion.contexto, entidad, consulta);
  }
}

@Controller('auditoria')
export class ControladorAuditoria {
  constructor(private readonly casos: CasosAjustes) {}

  /**
   * Los 200 eventos más recientes. `?desde=` y `?hasta=` (AAAA-MM-DD, días de
   * zona del negocio, ambos incluidos y opcionales) acotan el rango; mal escritos o al
   * revés responden 400 con el campo en `detalles`.
   */
  @Get()
  @SinCuenta()
  @Permiso('auditoria:leer')
  listar(
    @Req() peticion: Peticion,
    @Query('cuentaId') cuentaId?: string,
    @Query('desde') desde?: unknown,
    @Query('hasta') hasta?: unknown,
    @Query('tipo') tipo?: unknown,
  ) {
    return this.casos.auditoria(peticion.contexto, cuentaId ?? peticion.contexto.cuentaId, { desde, hasta, tipo });
  }

  /**
   * «Descargar CSV»: registra la descarga en la auditoría antes de que el panel arme el archivo. Cuerpo:
   * `{ filas, desde?, hasta?, recurso?, conBusqueda? }`. Un rol de solo consulta también descarga (y queda anotado).
   */
  @Post('descargas')
  @SinCuenta()
  @SoloLee()
  @Permiso('auditoria:leer')
  registrarDescarga(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.registrarDescargaAuditoria(peticion.contexto, cuerpo);
  }
}

/**
 * Scoring y pipeline de leads (P3). Todo es del módulo Leads, `lead:leer`
 * (sus vistas, reclasificar y la primera respuesta). Editar los criterios de
 * calificación y recalcular es de Asignación y calificación, `routing:leer`
 * los dos módulos los leen.
 *
 * No hay ninguna ruta para descartar un lead, y no es un olvido: el score
 * ordena la atención y nunca excluye a nadie.
 */
@Controller('scoring')
export class ControladorScoring {
  constructor(
    private readonly casos: CasosScoring,
    // (adenda): opcional para los módulos de prueba que solo montan el controlador con sus casos.
    @Optional() @Inject(SincronizadorChatwoot) private readonly sincronizador?: Pick<SincronizadorChatwoot, 'estado'> | null,
  ) {}

  /**
   * lo que recalcula (o simula) espera a que el CRM termine de leer Chatwoot tras un
   * arranque. Con la foto a medias faltan las conversaciones de hoy (se leen al final) y todos los leads quedaban fríos.
   */
  private exigirFotoDeChatwoot(): void {
    if (this.sincronizador && !fotoDeChatwootLista(this.sincronizador.estado())) throw new ErrorConflicto(ESPERANDO_FOTO_CHATWOOT);
  }

  /**
   * Pipeline por temperatura: total y primeras tarjetas de cada
   * columna. Con `?nivel=` devuelve solo esa columna desde `?cursor=` («Ver
   * más»). `?incluirPerdidos=true` suma los perdidos; `?limite=` (1-100).
   */
  @Get('kanban')
  @Permiso('lead:leer')
  kanban(@Req() peticion: Peticion, @Query() consulta: Record<string, unknown>) {
    if (consulta['nivel'] !== undefined) return this.casos.columnaKanban(peticion.contexto, consulta);
    return this.casos.kanban(peticion.contexto, consulta);
  }

  @Get('criterios')
  @Permiso('lead:leer', 'routing:leer')
  criterios(@Req() peticion: Peticion) {
    return this.casos.criterios(peticion.contexto);
  }

  /** Cambiar pesos y umbrales sin desplegar. */
  @Patch('criterios')
  @Permiso('routing:leer')
  configurar(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    this.exigirFotoDeChatwoot();
    return this.casos.configurar(peticion.contexto, cuerpo);
  }

  /** Recalcula y guarda. `?simular=1` = lo mismo que `POST scoring/simular` (no escribe nada). */
  @Post('recalcular')
  @Permiso('routing:leer')
  recalcular(@Req() peticion: Peticion, @Query('simular') simular?: unknown, @Body() cuerpo?: unknown) {
    this.exigirFotoDeChatwoot();
    if (simular === '1' || simular === 'true') return this.casos.simular(peticion.contexto, cuerpo);
    return this.casos.recalcular(peticion.contexto);
  }

  /**
   * (adenda): cómo quedarían los leads con las reglas guardadas o con las del cuerpo (la forma de
   * `PATCH criterios`), sin escribir nada ni tocar las etiquetas de Chatwoot. Solo consulta.
   */
  @Post('simular')
  @Permiso('routing:leer')
  @SoloLee()
  simular(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    this.exigirFotoDeChatwoot();
    return this.casos.simular(peticion.contexto, cuerpo);
  }

  /** Señal propia del negocio: palabras que suben la prioridad, con su peso. */
  @Post('senales')
  @Permiso('routing:leer')
  crearSenal(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    this.exigirFotoDeChatwoot();
    return this.casos.crearSenal(peticion.contexto, cuerpo);
  }

  @Patch('senales/:codigo')
  @Permiso('routing:leer')
  editarSenal(@Req() peticion: Peticion, @Param('codigo') codigo: string, @Body() cuerpo: unknown) {
    this.exigirFotoDeChatwoot();
    return this.casos.editarSenal(peticion.contexto, codigo, cuerpo);
  }

  @Delete('senales/:codigo')
  @Permiso('routing:leer')
  eliminarSenal(@Req() peticion: Peticion, @Param('codigo') codigo: string) {
    this.exigirFotoDeChatwoot();
    return this.casos.eliminarSenal(peticion.contexto, codigo);
  }

  /** Mover una tarjeta a mano exige justificación y queda auditado. */
  @Post('leads/:id/reclasificar')
  @Permiso('lead:leer')
  reclasificar(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.reclasificar(peticion.contexto, id, cuerpo);
  }

  /** la temperatura puesta a mano vuelve a ser automática (el mismo «Volver a automático» de Chatwoot). */
  @Post('leads/:id/temperatura-automatica')
  @Permiso('lead:leer')
  volverAAutomatica(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.volverAAutomatica(peticion.contexto, id);
  }

  /** Detiene el reloj del SLA de primera respuesta. */
  @Post('leads/:id/respondido')
  @Permiso('lead:leer')
  respondido(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.marcarPrimeraRespuesta(peticion.contexto, id);
  }
}

/**
 * Routing por especialidad y escalamiento a una persona
 * .
 */
@Controller('routing')
export class ControladorRouting {
  constructor(
    private readonly casos: CasosRouting,
    private readonly sla: TrabajosSla,
  ) {}

  @Get('matriz')
  @Permiso('routing:leer')
  matriz(@Req() peticion: Peticion) {
    return this.casos.matriz(peticion.contexto);
  }

  /** Cambia quién atiende un servicio, sin tocar código. */
  @Post('matriz')
  @Permiso('routing:leer')
  asignar(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.asignarMatriz(peticion.contexto, cuerpo);
  }

  /** Leads que nadie tiene asignado. Visible a propósito. */
  @Get('sin-routing')
  @Permiso('routing:leer')
  sinRouting(@Req() peticion: Peticion) {
    return this.casos.colaSinRouting(peticion.contexto);
  }

  @Post('reenrutar')
  @Permiso('routing:leer')
  reenrutar(@Req() peticion: Peticion) {
    return this.casos.reenrutar(peticion.contexto);
  }

  /** «Quiero con el profesional Marcos no más»: manda sobre la matriz. */
  @Patch('leads/:id/preferencia')
  @Permiso('lead:leer')
  preferencia(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.fijarPreferencia(peticion.contexto, id, cuerpo);
  }

  @Post('leads/:id/escalar')
  @Permiso('lead:leer')
  escalar(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.escalar(peticion.contexto, id);
  }

  @Get('notificaciones')
  @Permiso('lead:leer')
  notificaciones(@Req() peticion: Peticion) {
    return this.casos.pendientes(peticion.contexto);
  }

  /**
   * Emite los avisos del SLA que toquen. Acotado a la cuenta activa: sin eso,
   * cualquiera con el permiso barrería todas las cuentas de la plataforma.
   */
  @Post('sla/revisar')
  @Permiso('routing:leer')
  revisarSla(@Req() peticion: Peticion) {
    return this.sla.revisar(exigirCuenta(peticion.contexto));
  }
}

/**
 * Ciclo del cliente: protocolos, seguimiento y CSAT (P4).
 *
 * El sistema no decide nada sensible: dispara desde la marca que pone un humano
 * y escala a una persona ante cualquier problema.
 */
@Controller('protocolos')
export class ControladorProtocolos {
  constructor(private readonly casos: CasosProtocolos) {}

  @Get()
  @Permiso('protocolo:leer')
  listar(@Req() peticion: Peticion) {
    return this.casos.listar(peticion.contexto);
  }

  /**
   * El negocio edita el protocolo sin código; si cambian los pasos, nace una versión nueva. Desde la 122
   * es la acción reservada `protocolo:configurar`: solo Gestión del negocio.
   */
  @Patch(':id')
  @Permiso('protocolo:configurar')
  guardar(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.guardar(peticion.contexto, id, cuerpo);
  }

  /** «Confirmar»: el negocio da por buenos los pasos propuestos. No cambia la versión. */
  @Post(':id/confirmar')
  @Permiso('protocolo:configurar')
  confirmar(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.confirmar(peticion.contexto, id);
  }

  /** crear un protocolo nuevo (la misma acción reservada que editar: solo Gestión del negocio). */
  @Post()
  @Permiso('protocolo:configurar')
  crear(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.crear(peticion.contexto, cuerpo);
  }

  /** borrar un protocolo (deja de abrirse; quien ya lo empezó sigue con su calendario). */
  @Delete(':id')
  @Permiso('protocolo:configurar')
  borrar(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.borrar(peticion.contexto, id);
  }

  /** Abre el calendario de seguimiento de un servicio ejecutado. */
  @Post('instanciar')
  @Permiso('protocolo:leer')
  instanciar(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.instanciar(peticion.contexto, cuerpo);
  }

  /** Lo que toca hacer: seguimientos, controles y reactivaciones. */
  @Get('agenda')
  @Permiso('protocolo:leer')
  agenda(@Req() peticion: Peticion, @Query('hasta') hasta?: string) {
    return this.casos.agenda(peticion.contexto, hasta);
  }

  @Post('tareas/:id/completar')
  @Permiso('protocolo:leer')
  completar(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.completar(peticion.contexto, id, cuerpo);
  }

  /** Pasa la tarea a una persona: el sistema no interpreta problemas ni fotos. */
  @Post('tareas/:id/escalar')
  @Permiso('protocolo:leer')
  escalar(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.escalar(peticion.contexto, id, cuerpo);
  }

  /** ¿Se le puede escribir por motivo comercial?. */
  @Get('clientes/:id/contacto-comercial')
  @Permiso('protocolo:leer')
  contactoComercial(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.puedeContactoComercial(peticion.contexto, id);
  }

  @Post('clientes/:id/excepcion-acoso')
  @Permiso('campana:administrar')
  excepcionar(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.excepcionar(peticion.contexto, id, cuerpo);
  }

  @Post('csat')
  @Permiso('protocolo:leer')
  csat(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.registrarCsat(peticion.contexto, cuerpo);
  }

  /** Los que esperan recuperación humana: nota 1-2, contacto antes de 24 h. La reseña no depende de la nota. */
  @Get('csat/pendientes')
  @Permiso('protocolo:leer')
  csatPendientes(@Req() peticion: Peticion) {
    return this.casos.csatPendientes(peticion.contexto);
  }

  /** «Ya la llamé»: sale de «Esperan una llamada». Hacer el trabajo del módulo es escribir en él (la guardia niega a solo lectura). */
  @Post('csat/:id/atendida')
  @Permiso('protocolo:leer')
  csatAtendida(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.marcarCsatAtendida(peticion.contexto, id, cuerpo);
  }
}

/**
 * Kill switch del agente.
 *
 * Es parte del módulo «Inteligencia artificial»: todas las rutas exigen
 * `ia:gestionar` (migración 074).
 * Cortar y reanudar exigen además el segundo factor **en el momento** (un
 * código, en `CasosKillSwitch`): apagar la operación no puede depender de una
 * sesión abierta hace horas. El corte de toda la plataforma pide también
 * `chatbot:pausar-plataforma`.
 */
@Controller('agente')
export class ControladorKillSwitch {
  constructor(private readonly casos: CasosKillSwitch) {}

  // Estado e historial son del módulo IA: saber cuándo se apagó la
  // operación, por qué y quién lo hizo no es información de quien atiende un
  // turno.
  @Get('estado')
  @Permiso('ia:gestionar')
  estado(@Req() peticion: Peticion) {
    return this.casos.estado(peticion.contexto);
  }

  /** Cortes y ensayos: la evidencia de que el corte se ensayó. */
  @Get('cortes')
  @Permiso('ia:gestionar')
  historial(@Req() peticion: Peticion) {
    return this.casos.historial(peticion.contexto);
  }

  @Post('cortar')
  @Permiso('ia:gestionar')
  cortar(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.cortar(peticion.contexto, cuerpo);
  }

  @Post('cortes/:id/reanudar')
  @Permiso('ia:gestionar')
  reanudar(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.reanudar(peticion.contexto, id, cuerpo);
  }
}

/** Campañas de remarketing con aprobación humana (P5). */
@Controller('campanas')
export class ControladorCampanas {
  constructor(private readonly casos: CasosCampanas) {}

  @Get()
  @Permiso('campana:leer')
  listar(@Req() peticion: Peticion, @Query('estado') estado?: string, @Query('archivadas') archivadas?: string) {
    return this.casos.listar(peticion.contexto, estado, archivadas === '1');
  }

  @Post()
  @Permiso('campana:administrar')
  crear(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.crear(peticion.contexto, cuerpo);
  }

  /** editar un borrador. */
  @Patch(':id')
  @Permiso('campana:administrar')
  editar(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.editar(peticion.contexto, id, cuerpo);
  }

  /** copia en borrador de cualquier campaña. */
  @Post(':id/duplicar')
  @Permiso('campana:administrar')
  duplicar(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.duplicar(peticion.contexto, id);
  }

  /** ocultar de la lista o volver a mostrar. */
  @Post(':id/archivar')
  @Permiso('campana:administrar')
  archivar(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    const archivar = !(cuerpo && typeof cuerpo === 'object' && (cuerpo as { archivar?: unknown }).archivar === false);
    return this.casos.archivar(peticion.contexto, id, archivar);
  }

  /** borrar; con envíos o aprobada exige `?confirmar=1`. */
  @Delete(':id')
  @Permiso('campana:administrar')
  eliminar(@Req() peticion: Peticion, @Param('id') id: string, @Query('confirmar') confirmar?: string) {
    return this.casos.eliminar(peticion.contexto, id, confirmar === '1');
  }

  /** Calcula el alcance antes de aprobar: aprobar a ciegas no es aprobar. */
  @Post(':id/preparar')
  @Permiso('campana:administrar')
  preparar(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.preparar(peticion.contexto, id);
  }

  /**
   * Aprobar o devolver: `campana:administrar` (Gestión y Supervisión). Quien la escribió no puede aprobarla:
   * lo comprueba el caso de uso (`campana_misma_persona`), no el permiso.
   */
  @Post(':id/aprobar')
  @Permiso('campana:administrar')
  aprobar(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.aprobar(peticion.contexto, id, cuerpo);
  }

  /** Poner en marcha el envío (`campana:enviar`): Gestión y Supervisión desde la 111 (antes solo Gestión). */
  @Post(':id/enviar')
  @Permiso('campana:enviar')
  enviar(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.enviar(peticion.contexto, id);
  }

  /**
   * «Enviar» la campaña entera. No manda nada en la petición: la deja en marcha y el trabajo
   * `TrabajoEnvioCampanas` manda lo pendiente al ritmo y con el tope diario de siempre. Mismo permiso que enviar.
   */
  @Post(':id/iniciar-envio')
  @Permiso('campana:enviar')
  iniciarEnvio(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.iniciarEnvio(peticion.contexto, id);
  }

  /**
   * Programar el envío (o cambiar la fecha): `{ fecha: 'AAAA-MM-DD', hora: 'HH:MM' }` en hora de Colombia. A esa hora
   * `TrabajoEnvioCampanas` la pone en marcha como «Enviar». Mismo permiso que enviar.
   */
  @Post(':id/programar')
  @Permiso('campana:enviar')
  programar(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.programar(peticion.contexto, id, cuerpo);
  }

  /** Cancelar la programación antes de su hora. No envía nada: `campana:administrar`, como «Pausar envío». */
  @Post(':id/cancelar-programacion')
  @Permiso('campana:administrar')
  cancelarProgramacion(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.cancelarProgramacion(peticion.contexto, id);
  }
}

/** Panel ejecutivo y semáforo de integraciones. */
@Controller('ejecutivo')
export class ControladorPanelEjecutivo {
  constructor(private readonly casos: CasosPanelEjecutivo) {}

  @Get('resumen')
  @Permiso('panel:ejecutivo')
  resumen(@Req() peticion: Peticion) {
    return this.casos.resumen(peticion.contexto);
  }

  @Get('integraciones')
  @Permiso('panel:ejecutivo')
  integraciones(@Req() peticion: Peticion) {
    return this.casos.integraciones(peticion.contexto);
  }
}

/**
 * Configuración del agente de IA.
 *
 * El negocio ajusta cómo habla su asistente y surte efecto al instante. Lo que
 * NO se puede cambiar desde aquí son las guardas de seguridad, que viven en
 * código y se evalúan antes que cualquier instrucción.
 *
 * Tampoco hay ruta para la clave del modelo de lenguaje: vive solo en
 * `llm-gateway` (ADR-005). Una prueba lo vigila
 * (`test/sin-clave-llm.test.ts`).
 */
@Controller('agente-ia')
export class ControladorAgente {
  constructor(private readonly casos: CasosAgente) {}

  @Get()
  @Permiso('ia:gestionar')
  obtener(@Req() peticion: Peticion) {
    return this.casos.obtener(peticion.contexto);
  }

  @Patch()
  @Permiso('ia:gestionar')
  guardar(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.guardar(peticion.contexto, cuerpo);
  }

  /** Quién tocó al agente y cuándo: se revisa cuando algo sale mal. */
  @Get('historial')
  @Permiso('ia:gestionar')
  historial(@Req() peticion: Peticion) {
    return this.casos.historial(peticion.contexto);
  }
}

/**
 * Reglas de negocio y anti-jailbreak del agente.
 *
 * Todo esto lo edita el negocio: el texto de cada regla, los términos que
 * disparan cada guarda, lo que el agente responde y si además avisa a una
 * persona. Antes vivía en código y cambiar una palabra exigía un despliegue.
 *
 * Lo único que ninguna edición puede hacer es dejar al negocio incumpliendo su
 * contrato: cuatro reglas y dos guardas están marcadas como bloqueadas y no se
 * apagan ni se borran, aunque su texto sí se cambie. Lo impone la base de
 * datos, no solo esta API.
 *
 * Como todo el módulo «Inteligencia artificial», con `ia:gestionar` (migración
 * 074; antes tenía un permiso propio).
 */
@Controller('agente-ia/reglas')
export class ControladorReglasAgente {
  constructor(private readonly casos: CasosReglasAgente) {}

  @Get()
  @Permiso('ia:gestionar')
  listar(@Req() peticion: Peticion) {
    return this.casos.listar(peticion.contexto);
  }

  @Post()
  @Permiso('ia:gestionar')
  crear(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.crearRegla(peticion.contexto, cuerpo);
  }

  @Patch(':id')
  @Permiso('ia:gestionar')
  editar(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.editarRegla(peticion.contexto, id, cuerpo);
  }

  @Delete(':id')
  @Permiso('ia:gestionar')
  eliminar(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.eliminarRegla(peticion.contexto, id);
  }

  @Patch('guardas/:id')
  @Permiso('ia:gestionar')
  editarGuarda(@Req() peticion: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.editarGuarda(peticion.contexto, id, cuerpo);
  }

  /**
   * Prueba un mensaje contra las guardas sin enviarlo a nadie.
   *
   * Permite comprobar que un cambio hace lo que se espera antes de dejarlo
   * puesto. No modifica nada.
   */
  @Post('probar')
  @Permiso('ia:gestionar')
  probar(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    return this.casos.probar(peticion.contexto, cuerpo);
  }
}

/**
 * Restablecimiento de contraseña de un solo uso.
 *
 * Las dos rutas públicas no llevan sesión a propósito: quien va a fijar su
 * contraseña justamente no puede entrar. Lo que las protege es el token, que
 * caduca, sirve una sola vez y solo existe como hash en la base.
 */
@Controller('restablecer')
export class ControladorRestablecer {
  constructor(private readonly casos: CasosRestablecer) {}

  /** Genera el enlace. Lo pide quien administra, para otra persona. */
  @Post('usuarios/:id')
  @SinCuenta()
  @Permiso('usuario:leer')
  generar(@Req() peticion: Peticion, @Param('id') id: string) {
    return this.casos.generar(peticion.contexto, id);
  }

  /** Comprueba el enlace sin gastarlo, al abrir la pantalla. */
  @Get('verificar')
  @Publico()
  verificar(@Query('token') token?: string) {
    return this.casos.verificar(token);
  }

  @Post()
  @Publico()
  consumir(@Body() cuerpo: unknown, @Req() peticion: Peticion) {
    return this.casos.consumir(cuerpo, peticion.solicitudId ?? 'sin-id');
  }
}

/**
 * API interna para el servicio agente-ia (ADR-018).
 *
 * `@Publico()` solo la saca de la guardia de sesiones de personas: la protege
 * `GuardiaServicio` con el token de servicio. Además, el nginx del panel
 * responde 404 a `/api/interno/` y el agente llega por la red Docker
 * `interna`, que Caddy no publica.
 *
 * El webhook de Chatwoot que vivía aquí se fue con el agente: Chatwoot ya no
 * le habla al CRM, le habla al agente, y el agente le pregunta al CRM.
 */
@Controller('interno/agente')
@Publico()
@UseGuards(GuardiaServicio)
export class ControladorInternoAgente {
  constructor(private readonly casos: CasosAgenteInterno) {}

  @Post('contexto')
  contexto(@Body() cuerpo: unknown) {
    return this.casos.contexto(cuerpo);
  }

  /** quien escribe por Instagram o Facebook dio su celular; se une a la misma persona (`unirCelular`). */
  @Post('celular')
  @HttpCode(200)
  celular(@Body() cuerpo: unknown) {
    return this.casos.unirCelular(cuerpo);
  }

  @Post('consentimientos')
  consentimiento(@Body() cuerpo: unknown) {
    return this.casos.registrarConsentimiento(cuerpo);
  }

  @Post('clientes/:id/referente')
  referente(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.casos.marcarReferente(id);
  }

  @Post('leads/:id/primera-respuesta')
  primeraRespuesta(@Param('id', new ParseUUIDPipe()) id: string, @Body() cuerpo: unknown) {
    return this.casos.registrarPrimeraRespuesta(id, cuerpo);
  }
}
