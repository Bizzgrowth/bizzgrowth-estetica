import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { map } from 'rxjs';
import {
  PERIODOS_DASHBOARD,
  PERIODO_DASHBOARD_POR_DEFECTO,
  type FilaPanelLeads,
  type MetricasDashboard,
  type NivelLead,
  type PeriodoDashboard,
} from '@bizzgrowth-crm/contratos';
import { BadgeEstadoComponent } from '../../../core/shared/components/badge-estado/badge-estado.component';
import { AparecerDirective } from '../../../core/shared/components/cargando-marca/aparecer.directive';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { LogoCanalComponent } from '../../../core/shared/components/logo-canal/logo-canal.component';
import { recurso } from '../../../core/shared/datos/recurso';
import { AgendaService } from '../../../core/shared/services/agenda.service';
import { ConfirmacionesService } from '../../../core/shared/services/confirmaciones.service';
import { PagosService } from '../../../core/shared/services/pagos.service';
import { ProtocolosService } from '../../../core/shared/services/protocolos.service';
import { ScoringService } from '../../../core/shared/services/scoring.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { PerfilNegocioService } from '../../../core/shared/services/perfil-negocio.service';
import { ETIQUETA_CANAL, horaNegocio, hoyNegocio, sumarDias } from '../../../core/shared/utilidades/formato';
import { textoPlazoRespuesta } from '../../../core/shared/utilidades/plazo-respuesta';
import { AnilloKpiComponent } from './anillo-kpi.component';
import { BloqueTableroComponent } from './bloque-tablero.component';
import { TareasDeHoyComponent } from './tareas-de-hoy.component';
import type { VistaBloque } from './estado-bloque';
import { GraficaAreaComponent } from './grafica-area.component';
import { GraficaEmbudoComponent } from './grafica-embudo.component';
import { GraficaIaEquipoComponent } from './grafica-ia-equipo.component';
import { GraficaSlaComponent } from './grafica-sla.component';
import { MedidorComponent } from './medidor.component';
import { MetricasDashboardService } from './metricas-dashboard.service';
import {
  ETIQUETA_ESTADO_HOY,
  TONO_ESTADO_HOY,
  citasDeHoy,
  iniciales,
  resumenIaEquipo,
  resumenSenas,
  resumenSeguimiento,
  serieIaEquipo,
  tasaConfirmacion,
  tratamientosMasPedidos,
  type EstadoCitaHoy,
} from './inicio-datos';
import {
  FLECHA_DIFERENCIA,
  cohorteVacia,
  diferenciaPeriodo,
  filasCanal,
  numero,
  totalCanales,
  totalSla,
  type SentidoDiferencia,
} from './metricas';
import {
  ROTULO_NIVEL,
  TONO_NIVEL,
  filasCarga,
  leadsUrgentes,
  totalUrgentes,
  tramosTemperatura,
  type Tono,
} from './tablero';

/**
 * Inicio (rediseño con la referencia de diseño): el saludo va en la cabecera del panel; aquí, de arriba abajo:
 *
 * 1. Cinco cifras con anillo: citas que agendó la IA, leads nuevos, citas de hoy, señas pendientes y seguimientos.
 * 2. Citas por día de la IA frente al equipo, el medidor de confirmación de hoy y lo más urgente de los leads.
 * 3. Leads por canal, tratamientos más pedidos, citas de hoy y tareas y llamadas.
 * 4. «Leads y equipo»: embudo, tiempos de respuesta, temperatura y carga por asesora.
 *
 * Todo sale de APIs que ya existían, cada bloque con el permiso de su módulo; nada se estima en el navegador:
 * - `GET /api/panel/metricas?dias=7|14|30` (leads, conversión, canales, SLA, embudo, clientes), con el filtro de
 *   periodo (cambiarlo vuelve a pedir solo esa respuesta; ver `metricas.ts`);
 * - `GET /api/agenda/citas` del periodo (quién agendó cada cita, `canalCreacion`, y su tratamiento, `motivo`) y
 *   `GET /api/agenda/calendario` de hoy (clienta, profesional y estado de cada cita);
 * - `GET /api/pagos/resumen`, `GET /api/protocolos/agenda`, `GET /api/confirmaciones/pendientes` y
 *   `GET /api/scoring/panel-leads`.
 * Las cuentas están en `inicio-datos.ts` y `tablero.ts`.
 *
 * Los datos salen de la caché común (`core/shared/datos/recurso.ts`): al volver se ve al instante lo que había y se
 * refresca solo cada 60 s con la pestaña visible. Mientras algo carga por primera vez, su tarjeta enseña bloques
 * grises del tamaño de lo que va a llegar.
 */
@Component({
  selector: 'app-inicio',
  standalone: true,
  imports: [
    MatButtonModule,
    RouterLink,
    EstadoVacioComponent,
    IconoComponent,
    LogoCanalComponent,
    BadgeEstadoComponent,
    BloqueTableroComponent,
    AnilloKpiComponent,
    MedidorComponent,
    GraficaAreaComponent,
    GraficaEmbudoComponent,
    GraficaIaEquipoComponent,
    GraficaSlaComponent,
    AparecerDirective,
    TareasDeHoyComponent,
  ],
  templateUrl: './inicio.component.html',
  styleUrl: './inicio.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class InicioComponent {
  private readonly servicioMetricas = inject(MetricasDashboardService);
  private readonly agenda = inject(AgendaService);
  private readonly scoring = inject(ScoringService);
  private readonly pagos = inject(PagosService);
  private readonly protocolos = inject(ProtocolosService);
  private readonly confirmaciones = inject(ConfirmacionesService);
  private readonly sesion = inject(SesionService);
  private readonly perfilNegocio = inject(PerfilNegocioService);

  //**** Permisos de los bloques que no salen de las métricas ****//

  /** Temperatura, lo más urgente y carga (`GET /api/scoring/panel-leads`), y el enlace a Leads. */
  readonly verLeads = computed(() => this.sesion.puede('lead:leer'));
  /** Citas de la IA, confirmación, tratamientos y citas de hoy (`GET /api/agenda/*`). */
  readonly verAgenda = computed(() => this.sesion.puede('cita:leer'));
  /** Señas (`GET /api/pagos/resumen`). */
  readonly verPagos = computed(() => this.sesion.puede('pago:leer'));
  /** Seguimientos (`GET /api/protocolos/agenda`). */
  readonly verSeguimiento = computed(() => this.sesion.puede('protocolo:leer'));
  /** «Tareas y llamadas» (`GET /api/tareas-contacto/para-hoy`): con Leads o con Clientes, como su API. */
  readonly verTareas = computed(() => this.sesion.puede('lead:leer') || this.sesion.puede('cliente:leer'));

  //**** Periodo ****//

  readonly periodos = PERIODOS_DASHBOARD;
  readonly periodo = signal<PeriodoDashboard>(PERIODO_DASHBOARD_POR_DEFECTO);

  /** Del primer día del periodo a hoy, en días del negocio (ambos incluidos). */
  readonly rango = computed(() => {
    const hoy = hoyNegocio();
    return { desde: sumarDias(hoy, -(this.periodo() - 1)), hasta: hoy };
  });

  //**** Datos ****//
  // El periodo va en la clave: cada uno tiene su entrada en la caché, así que volver a un periodo ya visto sale al
  // instante, y cambiarlo pide solo la respuesta nueva, sin el velo global de carga (lo evita `recurso()`).

  readonly metricas = recurso(
    () => `panel:metricas:${this.periodo()}`,
    () => this.servicioMetricas.metricas(this.periodo()),
  );
  /** Con `limite` 5: el bloque enseña los 5 más urgentes; los conteos son los de todos. */
  readonly leads = recurso('scoring:panel-leads:resumen', () => this.scoring.panelLeads({ limite: 5 }), { cuando: this.verLeads });
  /** Las citas del periodo: quién las agendó (IA o equipo) y qué tratamiento piden. `hasta` es exclusivo en la API. */
  readonly citasPeriodo = recurso(
    () => `inicio:citas-periodo:${this.periodo()}`,
    () => {
      const { desde, hasta } = this.rango();
      return this.agenda.citas(desde, sumarDias(hasta, 1));
    },
    { cuando: this.verAgenda },
  );
  /** El calendario de hoy (todas las profesionales que ve quien entra): trae el nombre de cada clienta. */
  readonly calendarioHoy = recurso(
    // La fecha va en el cargador y no en la clave: a medianoche el refresco ya pide el día nuevo.
    'inicio:calendario-hoy',
    () => {
      const hoy = hoyNegocio();
      return this.agenda.calendario(hoy, hoy).pipe(map(citasDeHoy));
    },
    { cuando: this.verAgenda },
  );
  readonly recordatorios = recurso(
    'inicio:confirmaciones',
    () => this.confirmaciones.pendientes().pipe(map(respuesta => respuesta.recordatoriosEncendidos ?? null)),
    { cuando: this.verAgenda },
  );
  readonly senas = recurso('inicio:pagos-resumen', () => this.pagos.resumen().pipe(map(resumenSenas)), { cuando: this.verPagos });
  /** Las tareas de seguimiento que tocan hasta el final de hoy (medianoche de Bogotá, UTC−5). */
  readonly seguimiento = recurso(
    'inicio:seguimiento-hoy',
    () => this.protocolos.agenda(`${sumarDias(hoyNegocio(), 1)}T05:00:00.000Z`).pipe(map(lista => resumenSeguimiento(lista.items))),
    { cuando: this.verSeguimiento },
  );

  /** Usuario y cuenta: lo de «Ahora» de una cuenta nunca se enseña en otra. */
  private readonly ambito = computed(
    () => `${this.sesion.usuario()?.id ?? ''}|${this.sesion.cuentaActiva()?.id ?? this.sesion.cuentaId() ?? ''}`,
  );

  /**
   * Las secciones de «Ahora» (clientes, canales y SLA) no dependen del periodo: al cambiarlo siguen a la vista con lo
   * último que llegó mientras se pide el periodo nuevo, en vez de vaciarse.
   */
  readonly ahora = linkedSignal<{ datos: MetricasDashboard | null; ambito: string }, MetricasDashboard | null>({
    source: () => ({ datos: this.metricas.datos(), ambito: this.ambito() }),
    computation: (actual, previo) =>
      actual.datos ?? (previo && previo.source.ambito === actual.ambito ? previo.value : null),
  });

  /** Estado de carga y error de las secciones de «Ahora», para el marco de su bloque. */
  readonly estadoAhora: VistaBloque = {
    primeraCarga: computed(() => this.ahora() === null && this.metricas.primeraCarga()),
    tieneDatos: computed(() => this.ahora() !== null),
    error: this.metricas.error,
    actualizadoEn: computed(() => {
      const generado = this.ahora()?.generadoEn;
      return generado ? new Date(generado) : null;
    }),
    recargar: () => this.metricas.recargar(),
  };

  //**** Qué secciones se ven ****//
  // `undefined`: aún no hay datos (se enseña el esqueleto); `null`: la API dijo que no es del rol (no se pinta).

  readonly mostrarLeads = computed(() => this.metricas.datos()?.leads !== null);
  readonly mostrarConversion = computed(() => this.metricas.datos()?.conversion !== null);
  readonly mostrarEmbudo = computed(() => this.metricas.datos()?.embudo !== null);
  readonly mostrarCanal = computed(() => this.ahora()?.porCanal !== null);
  readonly mostrarSla = computed(() => this.ahora()?.sla !== null);
  readonly mostrarClientes = computed(() => this.ahora()?.clientes !== null);

  /** «Leads y equipo» sale si alguno de sus bloques es del rol. */
  readonly hayDetalleLeads = computed(() => this.mostrarEmbudo() || this.mostrarSla() || this.verLeads());

  /** El título (oculto: el saludo de la cabecera hace de título) es el rótulo del menú (`PANEL.INICIO`). */
  readonly titulo = computed(() => this.perfilNegocio.perfil().traducciones?.['PANEL.INICIO'] ?? 'Inicio');

  //**** Cifras con anillo ****//

  readonly iaEquipo = computed(() => {
    const citas = this.citasPeriodo.datos();
    return citas ? resumenIaEquipo(citas.items) : null;
  });

  readonly serieCitas = computed(() => {
    const citas = this.citasPeriodo.datos();
    if (!citas) return [];
    const { desde, hasta } = this.rango();
    return serieIaEquipo(citas.items, desde, hasta);
  });

  readonly diferenciaLeads = computed(() => {
    const leads = this.metricas.datos()?.leads;
    return leads ? diferenciaPeriodo(leads.total, leads.totalAnterior, this.periodo()) : null;
  });

  readonly citasHoy = computed(() => this.calendarioHoy.datos() ?? null);
  readonly confirmacion = computed(() => {
    const citas = this.citasHoy();
    return citas ? tasaConfirmacion(citas) : null;
  });

  /** Hora de las cifras a la vista, para el aviso de refresco fallido. */
  readonly horaMetricas = computed(() => {
    const fecha = this.metricas.actualizadoEn();
    return fecha ? horaNegocio(fecha.toISOString()) : '';
  });

  /** Leads es un módulo con su permiso; sin él, el bloque no lleva enlace. */
  readonly rutaLeads = computed(() => (this.verLeads() ? '/panel/leads' : null));

  //**** Bloques ****//

  readonly tratamientos = computed(() => {
    const citas = this.citasPeriodo.datos();
    return citas ? tratamientosMasPedidos(citas.items) : [];
  });

  readonly canales = computed(() => {
    const porCanal = this.ahora()?.porCanal;
    return porCanal ? filasCanal(porCanal) : [];
  });
  /** Alto de cada barra frente al canal con más leads (100 %). */
  readonly maximoCanal = computed(() => Math.max(1, ...this.canales().map(fila => fila.cantidad)));

  readonly temperaturas = computed(() => {
    const datos = this.leads.datos();
    return datos ? tramosTemperatura(datos) : [];
  });
  readonly urgentes = computed(() => {
    const datos = this.leads.datos();
    return datos ? leadsUrgentes(datos) : [];
  });
  readonly cuantosUrgentes = computed(() => {
    const datos = this.leads.datos();
    return datos ? totalUrgentes(datos) : 0;
  });
  readonly carga = computed(() => filasCarga(this.leads.datos()?.carga ?? []));
  /** La jefatura ve a todo el equipo; el resto, lo suyo y lo que nadie tiene asignado (lo decide la API). */
  readonly alcanceLeads = computed(() => {
    const alcance = this.leads.datos()?.alcance;
    if (!alcance) return '';
    return alcance === 'todo' ? 'Todo el equipo.' : 'Tus leads y los que nadie tiene asignados.';
  });

  //**** Acciones ****//

  elegirPeriodo(periodo: PeriodoDashboard): void {
    this.periodo.set(periodo);
  }

  //**** Formato para la plantilla ****//

  readonly numero = numero;
  readonly cohorteVacia = cohorteVacia;
  readonly totalCanales = totalCanales;
  readonly totalSla = totalSla;
  readonly iniciales = iniciales;

  flecha(sentido: SentidoDiferencia): string {
    return FLECHA_DIFERENCIA[sentido];
  }

  etiquetaCanal(canal: string): string {
    return ETIQUETA_CANAL[canal] ?? canal;
  }

  etiquetaEstadoHoy(estado: EstadoCitaHoy): string {
    return ETIQUETA_ESTADO_HOY[estado];
  }

  tonoEstadoHoy(estado: EstadoCitaHoy): Tono {
    return TONO_ESTADO_HOY[estado];
  }

  rotuloNivel(nivel: NivelLead): string {
    return ROTULO_NIVEL[nivel];
  }

  tonoNivel(nivel: NivelLead): Tono {
    return TONO_NIVEL[nivel];
  }

  /** Qué tan lejos va el lead: si sigue sin respuesta, cuánto falta o cuánto lleva vencido; si no, su antigüedad. */
  esperaLead(fila: FilaPanelLeads): string {
    if (fila.porcentajeSla !== null) return textoPlazoRespuesta(fila);
    if (fila.diasDesdeCreacion <= 0) return 'Entró hoy';
    if (fila.diasDesdeCreacion === 1) return 'Entró ayer';
    return `Hace ${fila.diasDesdeCreacion} días`;
  }

  tonoSlaLead(fila: FilaPanelLeads): Tono {
    return fila.grupo === 'vencido' ? 'error' : 'aviso';
  }

  /** «1 vencido», «3 vencidos». */
  plural(cuantos: number, singular: string, plural: string): string {
    return `${numero(cuantos)} ${cuantos === 1 ? singular : plural}`;
  }
}
