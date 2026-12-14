import { ChangeDetectionStrategy, Component, computed, inject, input, signal, viewChild } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import {
  ESTADOS_ACCION_PENDIENTE,
  type AccionPendienteVista,
  type EstadoAccionPendiente,
  type PipelineVista,
} from '@bizzgrowth-crm/contratos';
import { BadgeEstadoComponent, type TonoBadge } from '../../../core/shared/components/badge-estado/badge-estado.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { recurso } from '../../../core/shared/datos/recurso';
import { fechaHoraNegocio } from '../../../core/shared/utilidades/formato';
import { AccionesEtiquetaComponent } from './acciones-etiqueta.component';
import { DisparadoresComponent } from './disparadores.component';
import { InterruptoresAutomatizacionComponent } from './interruptores.component';
import { InterruptoresComponent } from '../../../core/shared/components/interruptores/interruptores.component';
import { RecetasAutomatizacionComponent } from './recetas.component';
import { EquiposPipelineService } from './equipos.service';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

const ETIQUETA_ESTADO: Record<EstadoAccionPendiente, string> = {
  pendiente: 'Pendiente',
  hecha: 'Hecha',
  fallida: 'Fallida',
  omitida: 'Omitida',
};
const TONO_ESTADO: Record<EstadoAccionPendiente, TonoBadge> = {
  pendiente: 'aviso',
  hecha: 'exito',
  fallida: 'error',
  omitida: 'info',
};

/**
 * Vista «Automatizaciones» del Pipeline (`?vista=automatizaciones`). Solo para quien tiene `pipeline:administrar`. En
 * el orden en que se usan:
 *
 * - **Encendido**: las reglas, las acciones al llegar a una etapa y la colocación automática
 *   (`InterruptoresAutomatizacionComponent`); debajo, lo que el pipeline hace en Chatwoot (el tablero dentro de Chatwoot y
 *   las acciones por etiqueta, `InterruptoresComponent` con `pantalla="pipeline"`).
 * - **Recetas listas** (`RecetasAutomatizacionComponent`): abren el editor de reglas ya lleno.
 * - **Reglas** «Cuando… entonces…» (`DisparadoresComponent`) y las reglas por etiqueta de Chatwoot
 *   (`AccionesEtiquetaComponent`).
 * - **Lo que se hizo al llegar a una etapa**: el registro de las acciones de etapa, plegado; se refresca cada 60 s
 *   (`core/shared/datos/recurso.ts`).
 *
 * Lo de cada etapa también se ve y se cambia desde su nombre en el tablero (`DetalleEtapaComponent`).
 */
@Component({
  selector: 'app-automatizaciones-pipeline',
  standalone: true,
  imports: [
    SELECTOR_CRM,
    MatButtonModule,
    BadgeEstadoComponent,
    EstadoVacioComponent,
    IconoComponent,
    AccionesEtiquetaComponent,
    DisparadoresComponent,
    InterruptoresAutomatizacionComponent,
    InterruptoresComponent,
    RecetasAutomatizacionComponent,
  ],
  templateUrl: './automatizaciones.component.html',
  styleUrl: './configuracion.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AutomatizacionesComponent {
  private servicio = inject(EquiposPipelineService);

  /** Los pipelines que ya leyó la página (las reglas por etiqueta llevan a una de sus etapas). */
  readonly pipelines = input<PipelineVista[]>([]);

  readonly estadosRegistro = ESTADOS_ACCION_PENDIENTE;
  readonly filtroRegistro = signal<EstadoAccionPendiente | null>(null);
  /** Una entrada de la caché por filtro de estado. */
  private readonly recursoRegistro = recurso(
    () => `equipos:registro:${this.filtroRegistro() ?? 'todos'}`,
    () => this.servicio.registro(this.filtroRegistro()),
  );
  readonly registro = computed<AccionPendienteVista[]>(() => this.recursoRegistro.datos() ?? []);
  /** Si el registro no se pudo leer, se dice en la sección. */
  readonly falloRegistro = computed(() => this.recursoRegistro.error());

  /** «Reglas» (encender, recetas y reglas) o «Lo que pasó» (lo que hicieron). Antes era una sola página muy larga. */
  readonly pestana = signal<'reglas' | 'registro'>('reglas');

  private readonly reglas = viewChild(DisparadoresComponent);
  private readonly porEtiqueta = viewChild(AccionesEtiquetaComponent);

  /** Una receta guardó una regla: se recargan las listas. */
  alGuardar(): void {
    this.reglas()?.cargar();
    this.porEtiqueta()?.cargar();
  }

  /** Se encendió o apagó algo de Chatwoot: las reglas por etiqueta vuelven a decir si actúan. */
  alCambiarChatwoot(): void {
    this.porEtiqueta()?.cargar();
  }

  /** Cambiar el filtro cambia la clave del recurso, que pide lo que no tenga fresco. */
  filtrarRegistro(valor: string): void {
    this.filtroRegistro.set(valor ? (valor as EstadoAccionPendiente) : null);
  }

  reintentarRegistro(): void {
    this.recursoRegistro.recargar();
  }

  etiquetaEstado(estado: EstadoAccionPendiente): string {
    return ETIQUETA_ESTADO[estado];
  }

  tonoEstado(estado: EstadoAccionPendiente): TonoBadge {
    return TONO_ESTADO[estado];
  }

  fecha(iso: string | null): string {
    return iso ? fechaHoraNegocio(iso) : '—';
  }
}
