import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { HORAS_CHECK_OBLIGATORIO, MINIMO_RESPONSABLES, type VencimientoVista } from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../core/shared/components/ayuda/ayuda.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';
import { recurso } from '../../../core/shared/datos/recurso';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { DocumentalService } from '../../../core/shared/services/documental.service';

/**
 * «Responsables» de un vencimiento, en un panel encima: quiénes reciben las alarmas y confirman (mínimo dos) y a quién
 * escala si nadie confirma. Así se arregla «Faltan responsables» cuando alguien sale del equipo. Cierra con el
 * vencimiento guardado.
 */
@Component({
  selector: 'app-responsables-vencimiento',
  standalone: true,
  imports: [MatButtonModule, MatDialogModule, AyudaComponent, IconoComponent, SELECTOR_CRM],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title class="dialogo__titulo">Responsables del vencimiento</h2>
    <mat-dialog-content class="dialogo__contenido">
      <p class="bloque__ayuda dialogo__ayuda">
        <strong>{{ vencimiento.titulo }}</strong>. Los responsables reciben las alarmas y marcan «en trámite» o «resuelto». Elige al menos
        {{ minimo }}.
      </p>
      <fieldset class="campo responsables" data-responsables-vencimiento>
        <legend class="campo__etiqueta">Responsables (mínimo {{ minimo }})</legend>
        <div class="responsables__lista">
          @for (p of posibles(); track p.id) {
            <label class="responsable" [class.responsable--elegido]="elegidos().has(p.id)">
              <input type="checkbox" [attr.data-responsable]="p.id" [checked]="elegidos().has(p.id)" (change)="alternar(p.id, $event)" />
              <span>{{ p.nombre }}</span>
            </label>
          } @empty {
            <p class="campo__pista">Nadie del equipo tiene acceso a Documentos todavía. Se da en Equipo, con el rol de cada persona.</p>
          }
        </div>
      </fieldset>
      <div class="campo">
        <div class="campo__cabecera">
          <label class="campo__etiqueta" for="venc-escalamiento">Siguiente nivel (opcional)</label>
          <app-ayuda tema="el siguiente nivel" [texto]="'A quién escala el aviso si nadie lo confirma en ' + horasCheck + ' h. Si no eliges, va a la dirección.'" />
        </div>
        <div class="campo__caja">
          <app-icono class="campo__icono" nombre="escalar" [tamanoIcono]="18" />
          <app-selector [valor]="escalamiento()" id="venc-escalamiento" class="campo__control campo__control--select" (cambio)="escalamiento.set($event)">
            <app-opcion value="">Dirección (administración)</app-opcion>
            @for (p of posibles(); track p.id) {
              <app-opcion [value]="p.id">{{ p.nombre }}</app-opcion>
            }
          </app-selector>
        </div>
      </div>
      @if (fallo(); as f) {
        <p class="campo__error" role="alert" data-fallo-responsables>{{ f }}</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions class="dialogo__acciones">
      @if (elegidos().size < minimo) {
        <p class="campo__pista formulario__falta" data-falta-responsables>Falta elegir {{ minimo - elegidos().size }} más.</p>
      }
      <button matButton type="button" mat-dialog-close>Cancelar</button>
      <button matButton="filled" type="button" data-guardar-responsables [disabled]="guardando() || elegidos().size < minimo" (click)="guardar()">Guardar</button>
    </mat-dialog-actions>
  `,
  styleUrls: ['./documentos.component.scss', './cargar-documento.component.scss'],
})
export class ResponsablesVencimientoComponent {
  private servicio = inject(DocumentalService);
  private referencia = inject(MatDialogRef<ResponsablesVencimientoComponent, VencimientoVista | undefined>);
  readonly vencimiento = inject<VencimientoVista>(MAT_DIALOG_DATA);

  readonly minimo = MINIMO_RESPONSABLES;
  readonly horasCheck = HORAS_CHECK_OBLIGATORIO;
  private readonly recursoCatalogo = recurso('documentos:catalogo', () => this.servicio.catalogo());
  readonly posibles = computed(() => this.recursoCatalogo.datos()?.responsables ?? []);
  /** Los que ya están (solo los que siguen activos: los demás son los que faltan). */
  readonly elegidos = signal<ReadonlySet<string>>(new Set(this.vencimiento.responsables.map(r => r.usuarioId)));
  readonly escalamiento = signal(this.vencimiento.escalamiento?.usuarioId ?? '');
  readonly guardando = signal(false);
  readonly fallo = signal<string | null>(null);

  alternar(id: string, evento: Event): void {
    const siguiente = new Set(this.elegidos());
    if ((evento.target as HTMLInputElement).checked) siguiente.add(id);
    else siguiente.delete(id);
    this.elegidos.set(siguiente);
  }

  guardar(): void {
    if (this.guardando() || this.elegidos().size < this.minimo) return;
    this.guardando.set(true);
    this.fallo.set(null);
    this.servicio.asignarResponsables(this.vencimiento.id, [...this.elegidos()], this.escalamiento() || null).subscribe({
      next: vista => {
        this.guardando.set(false);
        this.referencia.close(vista);
      },
      error: (error: unknown) => {
        this.guardando.set(false);
        this.fallo.set(esErrorApi(error) ? (error.detalles[0]?.mensaje ?? error.mensaje) : 'No pudimos guardar los responsables.');
      },
    });
  }
}
