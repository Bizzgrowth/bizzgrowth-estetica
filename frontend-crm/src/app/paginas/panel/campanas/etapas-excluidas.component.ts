import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import type { EtapaExcluible } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SegmentacionCampanasService } from './segmentacion-campanas.service';

export interface DatosEtapasExcluidas {
  campanaId: string;
  nombre: string;
  /** En borrador o en revisión se pueden cambiar; después, solo se ven. */
  editable: boolean;
}

/**
 * Las etapas del pipeline de las asesoras que excluye una campaña. Por
 * defecto, las de compra y asesoría; aquí se ven y se cambian. Guardar en
 * una campaña en revisión la devuelve a borrador: hay que prepararla otra vez.
 */
@Component({
  selector: 'app-etapas-excluidas',
  standalone: true,
  imports: [MatButtonModule, MatDialogModule, IconoComponent],
  templateUrl: './etapas-excluidas.component.html',
  styleUrl: './segmento-campana.component.scss',
})
export class EtapasExcluidasComponent implements OnInit {
  private servicio = inject(SegmentacionCampanasService);
  private notificador = inject(NotificadorService);
  private referencia = inject(MatDialogRef<EtapasExcluidasComponent, boolean>);
  readonly datos = inject<DatosEtapasExcluidas>(MAT_DIALOG_DATA);

  readonly etapas = signal<EtapaExcluible[]>([]);
  readonly propia = signal(false);
  readonly elegidas = signal<string[]>([]);
  readonly cargando = signal(true);
  readonly guardando = signal(false);

  /** Por pipeline, en su orden. */
  readonly porPipeline = computed(() => {
    const grupos = new Map<string, { nombre: string; etapas: EtapaExcluible[] }>();
    for (const etapa of this.etapas()) {
      const grupo = grupos.get(etapa.pipelineId) ?? { nombre: etapa.pipelineNombre, etapas: [] };
      grupo.etapas.push(etapa);
      grupos.set(etapa.pipelineId, grupo);
    }
    return [...grupos.entries()].map(([id, grupo]) => ({ id, ...grupo }));
  });

  ngOnInit(): void {
    this.servicio.etapasExcluidas(this.datos.campanaId).subscribe({
      next: vista => {
        this.etapas.set(vista.etapas);
        this.propia.set(vista.propia);
        this.elegidas.set(vista.etapas.filter(e => e.excluida).map(e => e.id));
        this.cargando.set(false);
      },
      error: (error: unknown) => {
        this.cargando.set(false);
        this.notificador.error(error);
      },
    });
  }

  alternar(id: string): void {
    const actual = this.elegidas();
    this.elegidas.set(actual.includes(id) ? actual.filter(x => x !== id) : [...actual, id]);
  }

  guardar(): void {
    this.enviar({ etapaIds: this.elegidas() });
  }

  porDefecto(): void {
    this.enviar({ porDefecto: true });
  }

  cancelar(): void {
    this.referencia.close(false);
  }

  private enviar(cuerpo: { etapaIds: string[] } | { porDefecto: true }): void {
    this.guardando.set(true);
    this.servicio.cambiarEtapasExcluidas(this.datos.campanaId, cuerpo).subscribe({
      next: () => {
        this.guardando.set(false);
        this.referencia.close(true);
      },
      error: (error: unknown) => {
        this.guardando.set(false);
        this.notificador.error(error);
      },
    });
  }
}
