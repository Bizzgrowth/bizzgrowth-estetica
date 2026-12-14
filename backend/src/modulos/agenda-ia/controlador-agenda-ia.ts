import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso, Publico } from '../../nucleo/decoradores';
import { GuardiaServicio } from '../../nucleo/guardia-servicio';
import { CasosAgendaIa } from './casos-agenda-ia';

type Peticion = { contexto: Contexto };

/**
 * API del agente para la agenda propia de la IA, bajo el
 * prefijo que ya usa el agente: `/api/interno/agente/agenda-ia/*`
 * (`RUTAS_AGENTE_AGENDA_IA` en `contratos/src/agenda-ia.ts`).
 *
 * Como `ControladorInternoAgente`: `@Publico()` solo la saca de la guardia de
 * sesiones de personas; la protege `GuardiaServicio` con el token de servicio
 * (`AGENTE_TOKEN_SERVICIO`), el nginx del panel responde 404 a `/api/interno/`
 * y el agente llega por la red Docker `interna`. Ninguna respuesta lleva datos
 * de una persona.
 */
@Controller('interno/agente/agenda-ia')
@Publico()
@UseGuards(GuardiaServicio)
export class ControladorAgendaIaAgente {
  constructor(@Inject(CasosAgendaIa) private readonly casos: CasosAgendaIa) {}

  @Get('franjas')
  franjas(@Query() consulta: Record<string, unknown>) {
    return this.casos.franjas(consulta ?? {});
  }

  @Post('validar')
  @HttpCode(200)
  validar(@Body() cuerpo: unknown) {
    return this.casos.validar(cuerpo);
  }

  @Post('apartar')
  @HttpCode(200)
  apartar(@Body() cuerpo: unknown) {
    return this.casos.apartar(cuerpo);
  }

  @Post('liberar')
  @HttpCode(200)
  liberar(@Body() cuerpo: unknown) {
    return this.casos.liberarDesdeAgente(cuerpo);
  }

  /**
   * la IA confirma la reserva con los datos completos (las partes). 200 en todo resultado de negocio.
   */
  @Post('confirmar')
  @HttpCode(200)
  confirmar(@Body() cuerpo: unknown) {
    return this.casos.confirmar(cuerpo);
  }

  /** las citas vigentes de quien escribe (reservas confirmadas). */
  @Post('citas')
  @HttpCode(200)
  citas(@Body() cuerpo: unknown) {
    return this.casos.citas(cuerpo);
  }

  /** el cliente cancela por el chat una cita confirmada. */
  @Post('cancelar')
  @HttpCode(200)
  cancelar(@Body() cuerpo: unknown) {
    return this.casos.cancelar(cuerpo);
  }

  /** el cliente mueve una cita confirmada a la hora que la IA le apartó (la anterior se suelta solo si la nueva quedó). */
  @Post('reagendar')
  @HttpCode(200)
  reagendar(@Body() cuerpo: unknown) {
    return this.casos.reagendar(cuerpo);
  }
}

/**
 * `/api/agenda-ia` en el panel: la pestaña «Lo que agenda la IA» del módulo «Agenda». Dos
 * acciones dentro del módulo (`ACCIONES_RESERVADAS`): `agenda-ia:ver` (ver reglas, calendario e historial y decidir las
 * reservas, «la asesora confirma») y `agenda-ia:administrar` (interruptor, cupo, horario y bloqueos). Quien administra
 * también tiene `agenda-ia:ver` (Gestión), así que las lecturas piden solo esa. Cada cambio queda en la auditoría.
 */
@Controller('agenda-ia')
export class ControladorAgendaIaPanel {
  constructor(@Inject(CasosAgendaIa) private readonly casos: CasosAgendaIa) {}

  @Get('ajustes')
  @Permiso('agenda-ia:ver')
  ajustes(@Req() p: Peticion) {
    return this.casos.leerAjustes(p.contexto);
  }

  /**
   * profesionales sin horario cargado en «Agenda» y servicios que se quedarían sin cupos si «contarlos como
   * disponibles» está en No. Lo ve quien ve la agenda de la IA (`agenda-ia:ver`, un permiso por módulo; ADMIN, el único
   * con `agenda-ia:administrar`, también lo tiene); la opción se cambia en «Reglas de la agenda de la IA».
   */
  @Get('profesionales-sin-horario')
  @Permiso('agenda-ia:ver')
  profesionalesSinHorario(@Req() p: Peticion) {
    return this.casos.avisoSinHorario(p.contexto);
  }

  /** Interruptor general, cupo, margen, franja, horizonte y el profesional sin horario. */
  @Patch('ajustes')
  @Permiso('agenda-ia:administrar')
  cambiarAjustes(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.cambiarAjustes(p.contexto, cuerpo);
  }

  @Put('horario/:diaSemana')
  @Permiso('agenda-ia:administrar')
  horario(@Req() p: Peticion, @Param('diaSemana') dia: string, @Body() cuerpo: unknown) {
    return this.casos.cambiarHorario(p.contexto, dia, cuerpo);
  }

  @Get('bloqueos')
  @Permiso('agenda-ia:ver')
  bloqueos(@Req() p: Peticion, @Query('desde') desde?: string, @Query('hasta') hasta?: string) {
    return this.casos.listarBloqueos(p.contexto, desde, hasta);
  }

  @Post('bloqueos')
  @Permiso('agenda-ia:administrar')
  bloquear(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.crearBloqueo(p.contexto, cuerpo);
  }

  @Delete('bloqueos/:id')
  @Permiso('agenda-ia:administrar')
  desbloquear(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.eliminarBloqueo(p.contexto, id);
  }

  @Get('calendario')
  @Permiso('agenda-ia:ver')
  calendario(@Req() p: Peticion, @Query('desde') desde?: string, @Query('dias') dias?: string) {
    return this.casos.calendario(p.contexto, desde, dias);
  }

  @Get('reservas')
  @Permiso('agenda-ia:ver')
  reservas(@Req() p: Peticion, @Query('estado') estado?: string) {
    return this.casos.listarReservas(p.contexto, estado);
  }

  @Post('reservas/:id/confirmar')
  @HttpCode(200)
  @Permiso('agenda-ia:ver')
  confirmar(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.decidir(p.contexto, id, 'confirmar', cuerpo);
  }

  @Post('reservas/:id/rechazar')
  @HttpCode(200)
  @Permiso('agenda-ia:ver')
  rechazar(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.decidir(p.contexto, id, 'rechazar', cuerpo);
  }

  @Post('reservas/:id/liberar')
  @HttpCode(200)
  @Permiso('agenda-ia:ver')
  liberar(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.decidir(p.contexto, id, 'liberar', cuerpo);
  }

  @Get('historial')
  @Permiso('agenda-ia:ver')
  historial(@Req() p: Peticion, @Query('alcance') alcance?: string) {
    return this.casos.historial(p.contexto, alcance);
  }
}
