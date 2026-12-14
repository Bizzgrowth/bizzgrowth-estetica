import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import {
  GRUPOS_SLA_PANEL,
  NIVELES_PANEL,
  SIN_ASIGNAR,
  type FilaPanelLeads,
  type GrupoSlaPanel,
  type NivelLead,
  type PanelLeadsVista,
} from '@bizzgrowth-crm/contratos';
import { AparecerDirective } from '../../../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { recurso } from '../../../../core/shared/datos/recurso';
import { ScoringService } from '../../../../core/shared/services/scoring.service';
import { ETIQUETA_TIEMPO_RESPUESTA, horaNegocio } from '../../../../core/shared/utilidades/formato';
import { textoPlazoRespuesta } from '../../../../core/shared/utilidades/plazo-respuesta';
import { SELECTOR_CRM } from '../../../../core/shared/components/selector';

/** Clave de i18n del nombre de cada temperatura: los mismos de la vista por temperatura. */
const CLAVE_NIVEL = (nivel: NivelLead): string => `PIPELINE.${nivel.toUpperCase()}`;

/** «hoy, hace 40 min», «ayer», «hace 3 días»: días de calendario del negocio que ya calcula la API. */
export function textoAntiguedad(dias: number, minutos: number): string {
  if (dias <= 0) {
    if (minutos < 60) return `hoy, hace ${Math.max(0, Math.round(minutos))} min`;
    return `hoy, hace ${Math.floor(minutos / 60)} h`;
  }
  if (dias === 1) return 'ayer';
  return `hace ${dias} días`;
}

export function textoUltimoContacto(dias: number | null): string {
  if (dias === null) return 'Sin contacto';
  if (dias <= 0) return 'hoy';
  if (dias === 1) return 'ayer';
  return `hace ${dias} días`;
}

/**
 * Leads · vista «Por tiempo de respuesta».
 *
 * Hasta era la página suelta «Leads por SLA»
 * (`/panel/leads-sla`, que ahora lleva aquí). Se movió tal cual dentro de
 * Leads; la API y lo que ve cada rol no cambian.
 *
 * La vista operativa de la coordinación: cuántos leads hay por temperatura y
 * en qué estado está su tiempo de primera respuesta (conteo por celda), cuánto
 * llevan desde que entraron y desde el último contacto, la carga de cada
 * asesora y la lista con lo que está fuera de plazo primero.
 *
 * Solo lectura: no hay ningún botón que cambie un lead. La temperatura y el
 * tiempo de respuesta no se calculan aquí: llegan de la API, que usa las
 * reglas del pipeline por temperatura y de la primera respuesta
 * Qué se ve depende del rol (lo decide la API): la coordinación
 * ve todo y filtra por asesora o equipo; el resto ve sus leads y los que
 * nadie tiene asignados.
 *
 * Los datos van por el mecanismo común (`core/shared/datos/recurso.ts`): se
 * refrescan solos cada 60 s con la pestaña visible, así que no lleva botón
 * «Actualizar». Sin filtros comparte la clave `scoring:panel-leads` con el
 * Dashboard, que pide la misma API sin parámetros.
 */
@Component({
  selector: 'app-vista-respuesta',
  standalone: true,
  imports: [SELECTOR_CRM,
    MatButtonModule,
    RouterLink,
    TranslateModule,
    EstadoVacioComponent,
    IconoComponent,
    CargandoMarcaComponent,
    AparecerDirective,
  ],
  templateUrl: './vista-respuesta.component.html',
  styleUrl: './vista-respuesta.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class VistaRespuestaComponent {
  private scoring = inject(ScoringService);

  readonly filtroAsesora = signal('');
  readonly filtroEquipo = signal('');

  /**
   * Cada combinación de filtros es su propia entrada de la caché. Sin filtros
   * la clave es la del Dashboard: es la misma petición con la misma forma.
   */
  readonly panel = recurso(
    () => {
      const asesora = this.filtroAsesora();
      const equipo = this.filtroEquipo();
      return asesora || equipo ? `scoring:panel-leads:asesora=${asesora}:equipo=${equipo}` : 'scoring:panel-leads';
    },
    () => this.scoring.panelLeads({ asesora: this.filtroAsesora() || null, equipo: this.filtroEquipo() || null }),
  );

  /**
   * Lo que se pinta. Al cambiar un filtro la entrada nueva empieza vacía:
   * mientras llega se sigue viendo lo anterior (con los filtros a mano), como
   * antes, en vez de volver al logo de carga.
   */
  readonly datos = linkedSignal<PanelLeadsVista | null, PanelLeadsVista | null>({
    source: this.panel.datos,
    computation: (nuevo, previo) => nuevo ?? previo?.value ?? null,
  });

  /** Hora de los datos a la vista, para el aviso de refresco fallido. */
  readonly horaDatos = computed(() => {
    const fecha = this.panel.actualizadoEn();
    return fecha ? horaNegocio(fecha.toISOString()) : '';
  });
  /** «A tiempo» suele ser lo más largo y lo menos urgente: va plegado. */
  readonly verATiempo = signal(false);

  readonly grupos = GRUPOS_SLA_PANEL;
  /** Título de cada grupo y texto de cada estado: el mapa único del tiempo de respuesta. */
  readonly etiqueta = ETIQUETA_TIEMPO_RESPUESTA;
  readonly sinAsignar = SIN_ASIGNAR;

  readonly secciones = computed(() => {
    const items = this.datos()?.items ?? [];
    return GRUPOS_SLA_PANEL.map(grupo => ({ grupo, filas: items.filter(fila => fila.grupo === grupo) }));
  });

  readonly totalesPorGrupo = computed(() => {
    const matriz = this.datos()?.matriz;
    const totales: Record<GrupoSlaPanel, number> = { vencido: 0, por_vencer: 0, a_tiempo: 0 };
    if (!matriz) return totales;
    for (const nivel of NIVELES_PANEL) for (const grupo of GRUPOS_SLA_PANEL) totales[grupo] += matriz[nivel][grupo];
    return totales;
  });

  /** Cambiar un filtro cambia la clave del recurso, que pide solo si no la tiene fresca. */
  filtrar(campo: 'asesora' | 'equipo', valor: string): void {
    if (campo === 'asesora') this.filtroAsesora.set(valor);
    else this.filtroEquipo.set(valor);
  }

  claveNivel(nivel: NivelLead): string {
    return CLAVE_NIVEL(nivel);
  }

  antiguedad(fila: FilaPanelLeads): string {
    return textoAntiguedad(fila.diasDesdeCreacion, fila.minutosDesdeCreacion);
  }

  ultimoContacto(fila: FilaPanelLeads): string {
    return textoUltimoContacto(fila.diasDesdeUltimoContacto);
  }

  /** Cuánto falta o cuánto lleva vencido: «Vence en 40 min», «Vencido hace 3 días» (nunca «30766 % del tiempo»). */
  plazo(fila: FilaPanelLeads): string {
    return textoPlazoRespuesta(fila);
  }

  dias(valor: number | null): string {
    if (valor === null) return '—';
    return `${String(valor).replace('.', ',')} ${valor === 1 ? 'día' : 'días'}`;
  }
}
