import { Controller, Get, Inject, Param, Req } from '@nestjs/common';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import { CasosMetricasCampanas } from './casos-campanas-metricas';

type Peticion = { contexto: Contexto };

/**
 * `/api/metricas-campanas`. Solo lectura.
 *
 * Es la tarjeta de resultados de Campañas: va con el permiso del módulo,
 * `campana:leer` (080): Gestión, Supervisión, Auditoría y, desde la 111
 * el asesor comercial (`MATRIZ_ROLES`).
 */
@Controller('metricas-campanas')
export class ControladorMetricasCampanas {
  constructor(@Inject(CasosMetricasCampanas) private readonly casos: CasosMetricasCampanas) {}

  /** Reporte por campaña: enviados, entregados, respuestas, reactivación, reagendadas e ingreso (sin costo ni ROI). */
  @Get()
  @Permiso('campana:leer')
  reporte(@Req() p: Peticion) {
    return this.casos.reporte(p.contexto);
  }

  /** Una campaña, con los eventos que se le atribuyen (respuesta, cita, reagendamiento, pago). */
  @Get(':id')
  @Permiso('campana:leer')
  detalle(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.detalle(p.contexto, id);
  }
}
