import { Controller, Get, Inject, Query, Req } from '@nestjs/common';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import { CasosPanelLeads } from './casos-panel-leads';

type Peticion = { contexto: Contexto };

/**
 * `GET /api/scoring/panel-leads`: leads activos
 * por temperatura, antigüedad y estado de SLA, con conteos por celda, carga
 * por asesora y lo vencido primero. Solo lectura.
 *
 * El permiso del módulo Leads (`lead:leer`, 080), como el pipeline por
 * temperatura (`GET /api/scoring/kanban`). Lo que cambia según el rol es el alcance (ver `CasosPanelLeads`).
 * Filtros: `?asesora=<id|sin-asignar>` y `?equipo=<id>`. `?limite=`: solo las primeras filas, con los conteos
 * de todas (el Dashboard pide 5; antes traía las 2.000, 942 kB con 20.000 leads sembrados).
 */
@Controller('scoring')
export class ControladorPanelLeads {
  constructor(@Inject(CasosPanelLeads) private readonly casos: CasosPanelLeads) {}

  @Get('panel-leads')
  @Permiso('lead:leer')
  panel(@Req() p: Peticion, @Query('asesora') asesora?: unknown, @Query('equipo') equipo?: unknown, @Query('limite') limite?: unknown) {
    return this.casos.panel(p.contexto, asesora, equipo, Date.now(), limite);
  }
}

/** Lo que `app.module.ts` registra del panel de leads. Usa `BaseDatos`, `Cifrador` y `CasosScoring`, que ya registra el módulo. */
export const CONTROLADORES_PANEL_LEADS = [ControladorPanelLeads];
export const PROVEEDORES_PANEL_LEADS = [CasosPanelLeads];
