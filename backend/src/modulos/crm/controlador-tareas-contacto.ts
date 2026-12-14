import { Body, Controller, Get, Inject, Param, Patch, Post, Query, Req } from '@nestjs/common';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import { CasosTareasContacto } from './casos-tareas-contacto';

type Peticion = { contexto: Contexto };

/**
 * Tareas con fecha por contacto (`casos-tareas-contacto.ts`). Las de un lead van con el módulo Leads y las de un
 * cliente con el módulo Clientes, también al cambiarlas. «Para hoy» y los responsables son lecturas de los dos
 * módulos: van con Clientes (todo rol con Leads tiene Clientes) y aceptan Leads; el caso enseña solo las tareas de
 * los módulos que tiene quien mira.
 */
@Controller()
export class ControladorTareasContacto {
  constructor(@Inject(CasosTareasContacto) private readonly casos: CasosTareasContacto) {}

  @Get('leads/:id/tareas')
  @Permiso('lead:leer')
  deLead(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.deLaPersona(p.contexto, 'lead', id);
  }

  @Post('leads/:id/tareas')
  @Permiso('lead:leer')
  crearDeLead(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.crear(p.contexto, 'lead', id, cuerpo);
  }

  @Get('clientes/:id/tareas')
  @Permiso('cliente:leer')
  deCliente(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.deLaPersona(p.contexto, 'cliente', id);
  }

  @Post('clientes/:id/tareas')
  @Permiso('cliente:leer')
  crearDeCliente(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.crear(p.contexto, 'cliente', id, cuerpo);
  }

  /** Cuerpo: `{ estado?, fecha?, hora?, responsableId? }`. */
  @Patch('leads/:id/tareas/:tareaId')
  @Permiso('lead:leer')
  cambiarDeLead(@Req() p: Peticion, @Param('id') id: string, @Param('tareaId') tareaId: string, @Body() cuerpo: unknown) {
    return this.casos.cambiar(p.contexto, 'lead', id, tareaId, cuerpo);
  }

  @Patch('clientes/:id/tareas/:tareaId')
  @Permiso('cliente:leer')
  cambiarDeCliente(@Req() p: Peticion, @Param('id') id: string, @Param('tareaId') tareaId: string, @Body() cuerpo: unknown) {
    return this.casos.cambiar(p.contexto, 'cliente', id, tareaId, cuerpo);
  }

  /** `?alcance=todas` para ver las de todo el equipo (solo la coordinación). */
  @Get('tareas-contacto/para-hoy')
  @Permiso('cliente:leer', 'lead:leer')
  paraHoy(@Req() p: Peticion, @Query('alcance') alcance?: string) {
    return this.casos.paraHoy(p.contexto, alcance);
  }

  @Get('tareas-contacto/responsables')
  @Permiso('cliente:leer', 'lead:leer')
  responsables(@Req() p: Peticion) {
    return this.casos.responsables(p.contexto);
  }
}
