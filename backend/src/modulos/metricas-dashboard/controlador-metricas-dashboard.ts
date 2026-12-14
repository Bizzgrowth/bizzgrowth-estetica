import { Controller, Get, Inject, Query, Req } from '@nestjs/common';
import type { Contexto } from '../../nucleo/contexto';
import { ExigeMfa, Permiso } from '../../nucleo/decoradores';
import { CasosMetricasDashboard } from './casos-metricas-dashboard';

type Peticion = { contexto: Contexto };

/**
 * `GET /api/panel/metricas?dias=7|14|30` (DASHBOARD-METRICAS):
 * cifras y gráficas del Dashboard en una sola respuesta. Solo lectura.
 *
 * La ruta pide el permiso del módulo Dashboard, `cliente:leer` (079: un
 * permiso por módulo; el mismo que abre el Dashboard en el panel). Cada
 * sección pide además el permiso de su dato dentro del caso de uso y llega en
 * `null` sin él (ver `CasosMetricasDashboard`).
 * La cuenta activa, como en el resto de la API (la guardia: `x-cuenta-id`
 * para la plataforma, la propia para `user`).
 */
@Controller('panel')
export class ControladorMetricasDashboard {
  constructor(@Inject(CasosMetricasDashboard) private readonly casos: CasosMetricasDashboard) {}

  /** El Inicio: la sesión lo abre y cada sección sale si la persona tiene su módulo. Con la MFA obligatoria, la pide. */
  @Get('metricas')
  @Permiso('perfil:leer')
  @ExigeMfa()
  metricas(@Req() p: Peticion, @Query('dias') dias?: unknown) {
    return this.casos.metricas(p.contexto, dias);
  }
}

/** Lo que `app.module.ts` registra de las métricas del Dashboard. Usa `BaseDatos` y `CasosScoring`, que ya registra el módulo. */
export const CONTROLADORES_METRICAS_DASHBOARD = [ControladorMetricasDashboard];
export const PROVEEDORES_METRICAS_DASHBOARD = [CasosMetricasDashboard];
