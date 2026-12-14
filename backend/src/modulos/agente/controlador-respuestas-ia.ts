import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query, Req } from '@nestjs/common';
import { PERMISO_IA_GESTIONAR } from '../../comun/contratos';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import { CasosRespuestasIa } from './casos-respuestas-ia';

type Peticion = { contexto: Contexto };

/**
 * `/api/respuestas-ia`.
 *
 * «Qué hizo el agente» en el panel es parte del módulo «Inteligencia
 * artificial»: todas las rutas exigen su único permiso, `ia:gestionar` (orden
 * del equipo, migración 074). Son las respuestas del
 * agente (leídas de Chatwoot al pedirlas), la búsqueda por cliente, las de una
 * conversación, marcar una respuesta para corregir, la cola de correcciones,
 * darlas por atendidas ([PENDIENTE CLIENTE] quién revisa las correcciones, VAL
 *) y el informe mensual con su CSV.
 *
 * La Dashboard App de Chatwoot va aparte (`controlador-respuestas-ia-chatwoot.ts`),
 * con el permiso de atender conversaciones. Ninguna ruta es pública.
 */
@Controller('respuestas-ia')
export class ControladorRespuestasIa {
  constructor(@Inject(CasosRespuestasIa) private readonly casos: CasosRespuestasIa) {}

  /** `?desde&hasta` (días del negocio), `bandeja`, `conversacion`, `persona`, `marca`, `cursor`. */
  @Get()
  @Permiso(PERMISO_IA_GESTIONAR)
  listar(@Req() p: Peticion, @Query() consulta: Record<string, unknown>) {
    return this.casos.listar(p.contexto, consulta ?? {});
  }

  /**
   * 31B: la misma lista solo con las conversaciones de un
   * cliente. Cuerpo `{ cliente, desde, hasta, bandeja, conversacion, persona,
   * marca, cursor }`; es `POST` para que el nombre o el teléfono no vayan en la URL.
   */
  @Post('busqueda')
  @HttpCode(200)
  @Permiso(PERMISO_IA_GESTIONAR)
  buscar(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.buscar(p.contexto, cuerpo);
  }

  /** 31B: `?desde=AAAA-MM&hasta=AAAA-MM&bandeja=<id>`, meses del negocio. */
  @Get('informe')
  @Permiso(PERMISO_IA_GESTIONAR)
  informe(@Req() p: Peticion, @Query() consulta: Record<string, unknown>) {
    return this.casos.informe(p.contexto, consulta ?? {});
  }

  /** El mismo informe en CSV (`&separador=,|;`), sin textos ni datos personales; cada descarga queda en auditoría. */
  @Get('informe/csv')
  @Permiso(PERMISO_IA_GESTIONAR)
  informeCsv(@Req() p: Peticion, @Query() consulta: Record<string, unknown>) {
    return this.casos.informeCsv(p.contexto, consulta ?? {});
  }

  @Get('conversaciones/:conversacion')
  @Permiso(PERMISO_IA_GESTIONAR)
  conversacion(@Req() p: Peticion, @Param('conversacion') conversacion: string) {
    return this.casos.conversacion(p.contexto, conversacion);
  }

  /** Una marca por respuesta: volver a marcar la sustituye. */
  @Put(':mensaje/marca')
  @Permiso(PERMISO_IA_GESTIONAR)
  marcar(@Req() p: Peticion, @Param('mensaje') mensaje: string, @Body() cuerpo: unknown) {
    return this.casos.marcar(p.contexto, mensaje, cuerpo);
  }

  /** `?estado=pendientes|atendidas|todas` (por defecto, pendientes). */
  @Get('correcciones')
  @Permiso(PERMISO_IA_GESTIONAR)
  correcciones(@Req() p: Peticion, @Query('estado') estado?: string) {
    return this.casos.correcciones(p.contexto, estado);
  }

  /** No cambia el agente: incorporar la corrección al cerebro es un paso humano aparte. */
  @Post('correcciones/:id/atender')
  @Permiso(PERMISO_IA_GESTIONAR)
  atender(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.atender(p.contexto, id);
  }
}
