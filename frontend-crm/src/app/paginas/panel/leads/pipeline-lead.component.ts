import { ChangeDetectionStrategy, Component, EventEmitter, Input, OnInit, Output, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import type { UbicacionPersonaPipelineVista } from '@bizzgrowth-crm/contratos';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { HistorialAutomatizacionesComponent } from '../../pipeline-asesoras/historial-automatizaciones/historial-automatizaciones.component';
import { PipelineAsesorasService } from '../../pipeline-asesoras/pipeline-asesoras.service';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

/**
 * «Pipeline» en la ficha del lead (punto 6): en qué pipeline y etapa está, y ponerlo en uno o cambiarlo de
 * etapa. La ubicación sale de `GET pipeline-asesoras/persona` y mover es `POST pipelines/:id/mover`, la misma regla
 * que el tablero y Chatwoot (llevarlo a otro pipeline lo saca del actual). Con el módulo Pipeline; quien abre la ficha
 * decide si se muestra.
 */
@Component({
  selector: 'app-pipeline-lead',
  standalone: true,
  imports: [SELECTOR_CRM, MatButtonModule, HistorialAutomatizacionesComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div data-prueba="pipeline-lead">
      @if (fallo(); as texto) {
        <p class="bloque__vacio" role="alert">{{ texto }}</p>
      } @else if (ubicacion(); as u) {
        <p class="bloque__texto" data-prueba="ubicacion">
          @if (u.actual; as a) {
            {{ a.pipeline.nombre }} › {{ nombreEtapa(a.pipeline.id, a.etapaId) }}
          } @else if (u.pipelineDeOtroEquipo) {
            Está en un pipeline de otro equipo.
          } @else {
            Sin pipeline.
          }
        </p>
        @if (puedeMover && !u.pipelineDeOtroEquipo && u.pipelines.length > 0) {
          <div class="mover">
            <div class="crm-form-rejilla mover__campos">
            <div class="campo">
              <label class="campo__etiqueta" for="ficha-pipeline-destino">Pipeline</label>
              <div class="campo__caja">
                <app-selector [valor]="pipelineId()" id="ficha-pipeline-destino" class="campo__control campo__control--select" data-prueba="pipeline-destino" (cambio)="elegirPipeline($event)">
                  @for (p of u.pipelines; track p.id) {
                    <app-opcion [value]="p.id">{{ p.nombre }}</app-opcion>
                  }
                </app-selector>
              </div>
            </div>
            <div class="campo">
              <label class="campo__etiqueta" for="ficha-etapa-destino">Etapa</label>
              <div class="campo__caja">
                <app-selector [valor]="etapaId()" id="ficha-etapa-destino" class="campo__control campo__control--select" data-prueba="etapa-destino" (cambio)="etapaId.set($event)">
                  @for (e of etapas(); track e.id) {
                    <app-opcion [value]="e.id">{{ e.nombre }}</app-opcion>
                  }
                </app-selector>
              </div>
            </div>
            </div>
            <!-- QA #15: el botón aparece al elegir otra etapa (antes, deshabilitado y con un hueco grande). -->
            @if (cambia()) {
              <div class="crm-form-acciones">
                <button matButton="filled" type="button" data-accion="mover-lead" [disabled]="moviendo()" (click)="mover()">
                  {{ u.actual ? 'Cambiar de etapa' : 'Poner en el pipeline' }}
                </button>
              </div>
            }
          </div>
        }
      } @else {
        <p class="bloque__vacio" role="status">Cargando…</p>
      }
      <!-- Por qué está en esa etapa: quién o qué regla la movió y lo que le hicieron las automatizaciones. -->
      <app-historial-automatizaciones tipo="lead" [personaId]="leadId" />
    </div>
  `,
  styleUrl: './pipeline-lead.component.scss',
})
export class PipelineLeadComponent implements OnInit {
  private servicio = inject(PipelineAsesorasService);
  private notificador = inject(NotificadorService);

  @Input({ required: true }) leadId = '';
  /** Puede mover (módulo Pipeline y no es de solo lectura). */
  @Input() puedeMover = false;
  /** Se movió: quien la contiene recarga lo que muestra. */
  @Output() readonly movido = new EventEmitter<void>();

  readonly ubicacion = signal<UbicacionPersonaPipelineVista | null>(null);
  readonly fallo = signal<string | null>(null);
  readonly pipelineId = signal('');
  readonly etapaId = signal('');
  readonly moviendo = signal(false);

  readonly etapas = computed(() => this.ubicacion()?.pipelines.find(p => p.id === this.pipelineId())?.etapas ?? []);
  readonly cambia = computed(() => {
    const actual = this.ubicacion()?.actual;
    return !!this.etapaId() && (!actual || actual.pipeline.id !== this.pipelineId() || actual.etapaId !== this.etapaId());
  });

  ngOnInit(): void {
    this.cargar();
  }

  cargar(): void {
    this.servicio.ubicacion('lead', this.leadId).subscribe({
      next: u => {
        this.ubicacion.set(u);
        const pipeline = u.actual?.pipeline.id ?? u.pipelines[0]?.id ?? '';
        this.pipelineId.set(pipeline);
        this.etapaId.set(u.actual?.etapaId ?? u.pipelines.find(p => p.id === pipeline)?.etapas[0]?.id ?? '');
      },
      error: (error: unknown) => this.fallo.set(esErrorApi(error) ? error.mensaje : 'No pudimos cargar el Pipeline. Vuelve a intentarlo.'),
    });
  }

  nombreEtapa(pipelineId: string, etapaId: string): string {
    const u = this.ubicacion();
    const pipeline = u?.actual?.pipeline.id === pipelineId ? u.actual.pipeline : u?.pipelines.find(p => p.id === pipelineId);
    return pipeline?.etapas.find(e => e.id === etapaId)?.nombre ?? 'Etapa';
  }

  elegirPipeline(id: string): void {
    this.pipelineId.set(id);
    const actual = this.ubicacion()?.actual;
    this.etapaId.set(actual?.pipeline.id === id ? actual.etapaId : (this.etapas()[0]?.id ?? ''));
  }

  mover(): void {
    const u = this.ubicacion();
    if (!u || !this.cambia() || this.moviendo()) return;
    this.moviendo.set(true);
    this.servicio
      .mover(this.pipelineId(), { persona: { tipo: 'lead', id: this.leadId }, etapaId: this.etapaId(), desdeEtapaId: u.actual?.etapaId ?? null })
      .subscribe({
        next: () => {
          this.moviendo.set(false);
          this.notificador.exito('Listo: el lead quedó en esa etapa.');
          this.movido.emit();
          this.cargar();
        },
        error: (error: unknown) => {
          this.moviendo.set(false);
          this.notificador.error(error, 'No pudimos moverlo. Vuelve a intentarlo.');
          this.cargar();
        },
      });
  }
}
