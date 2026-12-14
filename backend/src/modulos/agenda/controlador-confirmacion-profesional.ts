import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso, Publico } from '../../nucleo/decoradores';
import { GuardiaServicio } from '../../nucleo/guardia-servicio';
import { CasosConfirmacionProfesional } from './casos-confirmacion-profesional';

type Peticion = { contexto: Contexto };

/**
 * `/api/confirmaciones/profesional`. Ver la
 * lista y registrar lo que el profesional dijo por teléfono es del módulo
 * Agenda y confirmaciones, `cita:leer` (080).
 */
@Controller('confirmaciones/profesional')
export class ControladorConfirmacionProfesional {
  constructor(@Inject(CasosConfirmacionProfesional) private readonly casos: CasosConfirmacionProfesional) {}

  @Get()
  @Permiso('cita:leer')
  listar(@Req() p: Peticion, @Query() consulta: Record<string, unknown>) {
    return this.casos.listar(p.contexto, consulta ?? {});
  }

  @Post(':id/confirmar')
  @HttpCode(200)
  @Permiso('cita:leer')
  confirmar(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.registrarEnPanel(p.contexto, id, 'confirmar', cuerpo);
  }

  @Post(':id/rechazar')
  @HttpCode(200)
  @Permiso('cita:leer')
  rechazar(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.registrarEnPanel(p.contexto, id, 'rechazar', cuerpo);
  }

  @Post(':id/proponer')
  @HttpCode(200)
  @Permiso('cita:leer')
  proponer(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.registrarEnPanel(p.contexto, id, 'proponer_otra', cuerpo);
  }
}

/**
 * `/api/agenda/avisos`: lo que recepción ve de cada cita creada,
 * reagendada, cancelada o liberada, y de las respuestas del profesional. Ver
 * y marcarlo como visto piden `cita:leer`, el del módulo.
 */
@Controller('agenda/avisos')
export class ControladorAvisosAgenda {
  constructor(@Inject(CasosConfirmacionProfesional) private readonly casos: CasosConfirmacionProfesional) {}

  @Get()
  @Permiso('cita:leer')
  listar(@Req() p: Peticion, @Query() consulta: Record<string, unknown>) {
    return this.casos.avisos(p.contexto, consulta ?? {});
  }

  @Post(':id/visto')
  @HttpCode(200)
  @Permiso('cita:leer')
  visto(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.marcarVisto(p.contexto, id);
  }
}

/**
 * `/api/interno/profesional/respuesta`: el botón de WhatsApp del profesional
 * (ADR-018). Como el resto de `/api/interno/*`: `@Publico()` solo la saca de
 * la guardia de sesiones; la protege `GuardiaServicio` con el token de
 * servicio, el nginx del panel no la deja pasar desde fuera y, además, el
 * caso de uso exige que el teléfono del remitente sea el del profesional.
 */
@Controller('interno/profesional')
@Publico()
@UseGuards(GuardiaServicio)
export class ControladorInternoProfesional {
  constructor(@Inject(CasosConfirmacionProfesional) private readonly casos: CasosConfirmacionProfesional) {}

  @Post('respuesta')
  @HttpCode(200)
  responder(@Body() cuerpo: unknown) {
    return this.casos.responderPorWhatsapp(cuerpo);
  }
}
