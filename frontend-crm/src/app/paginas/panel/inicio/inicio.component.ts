import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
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
import { CabeceraPaginaComponent } from '../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { recurso } from '../../../core/shared/datos/recurso';
import { AgendaService } from '../../../core/shared/services/agenda.service';
import { ScoringService } from '../../../core/shared/services/scoring.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { PerfilNegocioService } from '../../../core/shared/services/perfil-negocio.service';
import {
  ETIQUETA_CANAL,
  ETIQUETA_ESTADO_CITA,
  ETIQUETA_TIPO_CITA,
  diaLargoNegocio,
  horaNegocio,
  hoyNegocio,
} from '../../../core/shared/utilidades/formato';
import { textoPlazoRespuesta } from '../../../core/shared/utilidades/plazo-respuesta';
import { BloqueTableroComponent } from './bloque-tablero.component';
import { TareasDeHoyComponent } from './tareas-de-hoy.component';
import type { VistaBloque } from './estado-bloque';
import { GraficaAreaComponent } from './grafica-area.component';
import { GraficaDonaComponent } from './grafica-dona.component';
import { GraficaEmbudoComponent } from './grafica-embudo.component';
import { GraficaSlaComponent } from './grafica-sla.component';
import { MarcaTiempoComponent } from './marca-tiempo.component';
import { MetricasDashboardService } from './metricas-dashboard.service';
import {
  FLECHA_DIFERENCIA,
  cohorteVacia,
  diferenciaPeriodo,
  numero,
  textoConversion,
  totalCanales,
  totalSla,
  type SentidoDiferencia,
} from './metricas';
import {
  ROTULO_NIVEL,
  TONO_NIVEL,
  citasOrdenadas,
  citasPorEstado,
  filasCarga,
  leadsUrgentes,
  nombreDePila,
  totalUrgentes,
  tramosTemperatura,
  type Tono,
} from './tablero';

/**
 * Inicio: lo que hay que hacer hoy y cómo va el negocio.
 *
 * Arriba, «Tu día»: las tareas y llamadas vencidas y de hoy, las citas de hoy y lo más urgente de los leads, cada
 * bloque con el permiso de su módulo. Debajo, «Cómo va el negocio»: las cifras y gráficas de
 * `GET /api/panel/metricas?dias=7|14|30` (contrato `contratos/src/metricas-dashboard.ts`) con el filtro de periodo
 * (cambiarlo vuelve a pedir solo esa respuesta) y los bloques que esa respuesta no cubre (temperatura y carga por
 * asesora), con sus mismas APIs y permisos.
 *
 * Una sola fuente para las cifras: `GET /api/panel/metricas` exige el permiso
 * del Dashboard y manda en `null` cada sección para la que falte permiso. El
 * panel no decide qué sección es de quién: pinta lo que llega y oculta lo que
 * llega en `null`. Nada se inventa en el navegador: los números son los de la
 * API (ver `metricas.ts` y `tablero.ts`).
 *
 * Los datos salen de la caché común (`core/shared/datos/recurso.ts`): al
 * volver se ve al instante lo que había y se refresca solo cada 60 s con la
 * pestaña visible. Por eso no hay botón «Actualizar» (pedido del usuario,
 * ). Mientras algo carga por primera vez, su tarjeta enseña
 * bloques grises del tamaño de lo que va a llegar.
 */
@Component({
  selector: 'app-inicio',
  standalone: true,
  imports: [
    NgTemplateOutlet,
    MatButtonModule,
    CabeceraPaginaComponent,
    EstadoVacioComponent,
    IconoComponent,
    BadgeEstadoComponent,
    BloqueTableroComponent,
    MarcaTiempoComponent,
    GraficaAreaComponent,
    GraficaDonaComponent,
    GraficaEmbudoComponent,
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
  private readonly sesion = inject(SesionService);
  private readonly perfilNegocio = inject(PerfilNegocioService);

  //**** Permisos de los bloques que no salen de las métricas ****//

  /** Temperatura, lo más urgente y carga (`GET /api/scoring/panel-leads`), y el enlace a Leads. */
  readonly verLeads = computed(() => this.sesion.puede('lead:leer'));
  /** El bloque «Citas de hoy» de «Tu día» (`GET /api/agenda/citas`). */
  readonly verAgenda = computed(() => this.sesion.puede('cita:leer'));
  /** «Tareas y llamadas» de «Tu día» (`GET /api/tareas-contacto/para-hoy`): con Leads o con Clientes, como su API. */
  readonly verTareas = computed(() => this.sesion.puede('lead:leer') || this.sesion.puede('cliente:leer'));
  /** «Tu día» sale si al menos uno de sus bloques es del rol. */
  readonly hayTuDia = computed(() => this.verTareas() || this.verAgenda() || this.verLeads());

  //**** Periodo ****//

  readonly periodos = PERIODOS_DASHBOARD;
  readonly periodo = signal<PeriodoDashboard>(PERIODO_DASHBOARD_POR_DEFECTO);

  //**** Datos ****//
  // El periodo va en la clave: cada uno tiene su entrada en la caché, así que
  // volver a un periodo ya visto sale al instante, y cambiarlo pide solo la
  // respuesta nueva, sin el velo global de carga (lo evita `recurso()`).

  readonly metricas = recurso(
    () => `panel:metricas:${this.periodo()}`,
    () => this.servicioMetricas.metricas(this.periodo()),
  );
  /**
   * Una sola petición alimenta temperatura, lo más urgente y carga: es la misma API.: con `limite` 5 (el
   * bloque enseña los 5 más urgentes); los conteos son los de todos. Antes llegaban las 2.000 filas (942 kB con
   * 20.000 leads sembrados). Otra clave que la vista por tiempo de respuesta, que sí las quiere todas.
   */
  readonly leads = recurso('scoring:panel-leads:resumen', () => this.scoring.panelLeads({ limite: 5 }), { cuando: this.verLeads });
  readonly citas = recurso(
    // La fecha va en el cargador y no en la clave: a medianoche el refresco
    // ya pide el día nuevo sin cambiar de entrada.
    'agenda:citas-hoy',
    () => {
      // El día completo en hora del negocio, no en la del navegador.
      const hoy = hoyNegocio();
      // `hasta` es exclusivo en la API: el día completo va de hoy a mañana.
      const manana = new Date(`${hoy}T12:00:00Z`);
      manana.setUTCDate(manana.getUTCDate() + 1);
      return this.agenda.citas(hoy, manana.toISOString().slice(0, 10)).pipe(map(lista => citasOrdenadas(lista.items)));
    },
    { cuando: this.verAgenda },
  );

  /** Usuario y cuenta: lo de «Ahora» de una cuenta nunca se enseña en otra. */
  private readonly ambito = computed(
    () => `${this.sesion.usuario()?.id ?? ''}|${this.sesion.cuentaActiva()?.id ?? this.sesion.cuentaId() ?? ''}`,
  );

  /**
   * Las secciones de «Ahora» (clientes, citas de hoy, canales y SLA) no
   * dependen del periodo: al cambiarlo siguen a la vista con lo último que
   * llegó mientras se pide el periodo nuevo, en vez de vaciarse.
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
  // `undefined`: aún no hay datos (se enseña el esqueleto); `null`: la API
  // dijo que no es del rol (no se pinta).

  readonly mostrarLeads = computed(() => this.metricas.datos()?.leads !== null);
  readonly mostrarConversion = computed(() => this.metricas.datos()?.conversion !== null);
  readonly mostrarEmbudo = computed(() => this.metricas.datos()?.embudo !== null);
  readonly mostrarCanal = computed(() => this.ahora()?.porCanal !== null);
  readonly mostrarSla = computed(() => this.ahora()?.sla !== null);
  readonly mostrarClientes = computed(() => this.ahora()?.clientes !== null);

  /** El filtro solo se enseña si hay algo que dependa de él. */
  readonly mostrarPeriodo = computed(() => this.mostrarLeads() || this.mostrarConversion() || this.mostrarEmbudo());
  /** Las citas de hoy no van en las cifras: están en «Tu día» (las de la API `citasHoy` piden el mismo permiso). */
  readonly hayCifras = computed(() => this.mostrarLeads() || this.mostrarConversion() || this.mostrarClientes());
  /** «Cómo va el negocio» sale si hay alguna cifra o gráfica del rol. */
  readonly hayNegocio = computed(
    () => this.hayCifras() || this.mostrarEmbudo() || this.mostrarCanal() || this.mostrarSla() || this.verLeads(),
  );

  //**** Cabecera ****//

  /** El título es el mismo rótulo del menú: el perfil de negocio puede renombrarlo (`PANEL.INICIO`). */
  readonly titulo = computed(() => this.perfilNegocio.perfil().traducciones?.['PANEL.INICIO'] ?? 'Dashboard');

  readonly descripcion = computed(() => {
    const nombre = nombreDePila(this.sesion.usuario());
    // «sábado 14 de noviembre»: en minúscula y sin la coma, porque va dentro de la frase.
    const dia = diaLargoNegocio(hoyNegocio()).replace(',', '').toLocaleLowerCase('es-CO');
    return nombre ? `Hola, ${nombre}. Así va el negocio hoy, ${dia}.` : `Así va el negocio hoy, ${dia}.`;
  });

  //**** Derivados de las métricas ****//

  readonly diferenciaLeads = computed(() => {
    const leads = this.metricas.datos()?.leads;
    return leads ? diferenciaPeriodo(leads.total, leads.totalAnterior, this.periodo()) : null;
  });

  /** Hora de las cifras a la vista, para el aviso de refresco fallido. */
  readonly horaMetricas = computed(() => {
    const fecha = this.metricas.actualizadoEn();
    return fecha ? horaNegocio(fecha.toISOString()) : '';
  });

  /** Leads es un módulo con su permiso; sin él, el bloque no lleva enlace. */
  readonly rutaLeads = computed(() => (this.verLeads() ? '/panel/leads' : null));

  //**** Derivados de los bloques que se quedan ****//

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
  readonly estadosCitas = computed(() => citasPorEstado(this.citas.datos() ?? []));

  //**** Acciones ****//

  elegirPeriodo(periodo: PeriodoDashboard): void {
    this.periodo.set(periodo);
  }

  //**** Formato para la plantilla ****//

  readonly numero = numero;
  readonly textoConversion = textoConversion;
  readonly cohorteVacia = cohorteVacia;
  readonly totalCanales = totalCanales;
  readonly totalSla = totalSla;

  flecha(sentido: SentidoDiferencia): string {
    return FLECHA_DIFERENCIA[sentido];
  }

  hora(iso: string): string {
    return horaNegocio(iso);
  }

  etiquetaEstadoCita(estado: string): string {
    return ETIQUETA_ESTADO_CITA[estado] ?? estado;
  }

  etiquetaTipoCita(tipo: string): string {
    return ETIQUETA_TIPO_CITA[tipo] ?? tipo;
  }

  etiquetaCanal(canal: string): string {
    return ETIQUETA_CANAL[canal] ?? canal;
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
