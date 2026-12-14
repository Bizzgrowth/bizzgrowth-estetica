import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import type { EliminacionPipelineVista, PipelineEliminadoVista, PipelineVista } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../core/shared/services/api.service';
import { PipelineAsesorasService } from './pipeline-asesoras.service';
import { SELECTOR_CRM } from '../../core/shared/components/selector';

export interface DatosEliminarPipeline {
  pipeline: PipelineVista;
}

/** Como lo compara el backend: sin espacios de más ni mayúsculas. */
function normalizar(nombre: string): string {
  return nombre.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * «Eliminar pipeline» (`pipeline:administrar`). Pide al backend lo que pasaría
 * (`GET pipelines/:id/eliminacion`): si algo lo impide (el pipeline automático, una acción hacia Meta, o
 * personas sin otro pipeline al que pasarlas) lo explica y no deja seguir. Si tiene personas, pide a qué
 * pipeline y etapa pasan. Siempre pide escribir el nombre del pipeline. Se cierra con lo eliminado, o con
 * `undefined` si se canceló.
 */
@Component({
  selector: 'app-eliminar-pipeline-dialog',
  standalone: true,
  imports: [SELECTOR_CRM, MatDialogModule, MatButtonModule, IconoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="ep" data-prueba="eliminar-pipeline" (submit)="eliminar($event)">
      <h2 class="ep__titulo" mat-dialog-title>Eliminar el pipeline</h2>
      <mat-dialog-content class="ep__contenido">
        @switch (estado()) {
          @case ('cargando') {
            <p class="ep__texto" data-prueba="cargando">Revisando el pipeline…</p>
          }
          @case ('fallo') {
            <p class="ep__aviso" role="alert" data-prueba="aviso">
              <app-icono nombre="alerta" [tamanoIcono]="18" /><span>{{ error() }}</span>
            </p>
          }
          @case ('listo') {
            @if (vista(); as v) {
              @if (v.bloqueo; as bloqueo) {
                <p class="ep__aviso" role="alert" data-prueba="bloqueo">
                  <app-icono nombre="alerta" [tamanoIcono]="18" /><span>{{ bloqueo.mensaje }}</span>
                </p>
              } @else {
                @if (v.personas > 0) {
                  <div class="ep__destino crm-form-rejilla">
                    <div class="campo">
                      <div class="campo__cabecera">
                        <label class="campo__etiqueta" for="ep-pipeline">{{ v.personas === 1 ? 'Su persona pasa al pipeline' : 'Sus personas pasan al pipeline' }}</label>
                      </div>
                      <div class="campo__caja">
                        <app-selector [valor]="pipelineDestino()" id="ep-pipeline" class="campo__control campo__control--select" data-prueba="destino-pipeline" required (cambio)="elegirPipeline($event)">
                          <app-opcion value="">Elige un pipeline</app-opcion>
                          @for (p of v.destinos; track p.id) {
                            <app-opcion [value]="p.id">{{ p.nombre }}</app-opcion>
                          }
                        </app-selector>
                      </div>
                    </div>
                    <div class="campo">
                      <div class="campo__cabecera">
                        <label class="campo__etiqueta" for="ep-etapa">Etapa</label>
                      </div>
                      <div class="campo__caja">
                        <app-selector [valor]="etapaDestino()"
                          id="ep-etapa"
                          class="campo__control campo__control--select"
                          data-prueba="destino-etapa"
                          required
                          [disabled]="!pipelineDestino()"
                          (cambio)="elegirEtapa($event)"
                        >
                          <app-opcion value="">Elige una etapa</app-opcion>
                          @for (e of etapasDestino(); track e.id) {
                            <app-opcion [value]="e.id">{{ e.nombre }}</app-opcion>
                          }
                        </app-selector>
                      </div>
                    </div>
                  </div>
                }
                <p class="ep__resumen" data-prueba="resumen">{{ resumen() }}</p>
                <p class="ep__texto">Con él se borran la configuración de sus etapas (acciones al llegar, equipos con acceso) y su historial de movimientos. Las fichas de las personas, sus conversaciones y sus citas no se tocan.</p>
                <div class="campo">
                  <div class="campo__cabecera">
                    <label class="campo__etiqueta" for="ep-confirmacion">Escribe «{{ v.nombre }}» para confirmar</label>
                  </div>
                  <div class="campo__caja">
                    <input
                      id="ep-confirmacion"
                      class="campo__input"
                      type="text"
                      autocomplete="off"
                      spellcheck="false"
                      data-prueba="confirmacion"
                      [value]="confirmacion()"
                      (input)="confirmacion.set($any($event.target).value)"
                    />
                  </div>
                </div>
                @if (error(); as texto) {
                  <p class="ep__aviso" role="alert" data-prueba="aviso">
                    <app-icono nombre="alerta" [tamanoIcono]="18" /><span>{{ texto }}</span>
                  </p>
                }
              }
            }
          }
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button matButton type="button" data-prueba="cancelar" (click)="cerrar()">{{ puedeEliminar() || estado() === 'cargando' ? 'Cancelar' : 'Cerrar' }}</button>
        @if (puedeEliminar()) {
          <button matButton="filled" type="submit" class="ep__peligro" data-prueba="confirmar-eliminar" [disabled]="!listoParaEliminar()">
            Eliminar pipeline
          </button>
        }
      </mat-dialog-actions>
    </form>
  `,
  styles: `
    .ep { padding: var(--crm-e4, 1rem); }
    .ep__titulo { margin: 0 0 var(--crm-e2, 0.5rem); padding: 0; font-size: 1.0625rem; font-weight: 700; }
    .ep__contenido { display: grid; gap: var(--crm-e3, 0.75rem); }
    .ep__texto, .ep__resumen { margin: 0; font-size: 0.875rem; line-height: 1.55; }
    .ep__texto { color: var(--crm-texto-suave, inherit); }
    .ep__resumen { font-weight: 600; color: var(--crm-texto, inherit); }
    .ep__aviso { display: flex; gap: 0.5rem; align-items: flex-start; margin: 0; color: var(--crm-error, inherit); }
    .ep__destino { grid-template-columns: repeat(auto-fit, minmax(min(12rem, 100%), 1fr)); gap: var(--crm-e3, 0.75rem); }
    .ep__peligro {
      --mat-button-filled-container-color: var(--crm-error);
      --mat-button-filled-label-text-color: var(--crm-texto-inverso);
    }
  `,
})
export class EliminarPipelineDialogComponent implements OnInit {
  private servicio = inject(PipelineAsesorasService);
  private ref = inject<MatDialogRef<EliminarPipelineDialogComponent, PipelineEliminadoVista>>(MatDialogRef);
  readonly datos = inject<DatosEliminarPipeline>(MAT_DIALOG_DATA);

  readonly estado = signal<'cargando' | 'fallo' | 'listo'>('cargando');
  readonly vista = signal<EliminacionPipelineVista | null>(null);
  readonly pipelineDestino = signal<string>('');
  readonly etapaDestino = signal<string>('');
  readonly confirmacion = signal('');
  readonly error = signal<string | null>(null);
  readonly guardando = signal(false);

  readonly destino = computed(() => this.vista()?.destinos.find(p => p.id === this.pipelineDestino()) ?? null);
  readonly etapasDestino = computed(() => this.destino()?.etapas ?? []);
  readonly puedeEliminar = computed(() => this.estado() === 'listo' && !!this.vista() && !this.vista()!.bloqueo);
  readonly listoParaEliminar = computed(() => {
    const v = this.vista();
    if (!v || v.bloqueo || this.guardando()) return false;
    if (normalizar(this.confirmacion()) !== normalizar(v.nombre)) return false;
    return v.personas === 0 || this.etapasDestino().some(e => e.id === this.etapaDestino());
  });

  /** «Se eliminará el pipeline X y sus N etapas. Las N personas pasan a Y. No se puede deshacer.» */
  readonly resumen = computed(() => {
    const v = this.vista();
    if (!v) return '';
    const etapas = v.etapas === 0 ? ', que no tiene etapas' : v.etapas === 1 ? ' y su etapa' : ` y sus ${v.etapas} etapas`;
    let personas = 'No tiene personas.';
    if (v.personas > 0) {
      const quien = v.personas === 1 ? 'La persona que tiene pasa' : `Las ${v.personas} personas pasan`;
      const etapa = this.etapasDestino().find(e => e.id === this.etapaDestino());
      personas = etapa ? `${quien} a «${this.destino()!.nombre} › ${etapa.nombre}».` : `${quien} a la etapa que elijas.`;
    }
    return `Se eliminará el pipeline «${v.nombre}»${etapas}. ${personas} No se puede deshacer.`;
  });

  ngOnInit(): void {
    this.servicio.eliminacion(this.datos.pipeline.id).subscribe({
      next: vista => {
        this.vista.set(vista);
        // Con un solo destino posible, ya elegido.
        if (vista.destinos.length === 1) this.pipelineDestino.set(vista.destinos[0]!.id);
        this.estado.set('listo');
      },
      error: (error: unknown) => {
        this.error.set(esErrorApi(error) ? error.mensaje : 'No pudimos revisar el pipeline. Vuelve a intentarlo.');
        this.estado.set('fallo');
      },
    });
  }

  elegirPipeline(elegido: string): void {
    this.pipelineDestino.set(elegido);
    this.etapaDestino.set('');
  }

  elegirEtapa(elegido: string): void {
    this.etapaDestino.set(elegido);
  }

  eliminar(evento: Event): void {
    evento.preventDefault();
    const v = this.vista();
    if (!v || !this.listoParaEliminar()) return;
    this.guardando.set(true);
    this.error.set(null);
    this.servicio.eliminarPipeline(v.pipelineId, this.confirmacion(), v.personas > 0 ? this.etapaDestino() : null).subscribe({
      next: hecho => {
        this.guardando.set(false);
        this.ref.close(hecho);
      },
      error: (error: unknown) => {
        this.guardando.set(false);
        this.error.set(esErrorApi(error) ? error.mensaje : 'No pudimos eliminar el pipeline.');
      },
    });
  }

  cerrar(): void {
    this.ref.close(undefined);
  }
}
