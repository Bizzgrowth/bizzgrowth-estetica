import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import {
  LARGO_DESCRIPCION_DOCUMENTO,
  LARGO_REFERENCIA_EXTERNA,
  LARGO_TITULO_DOCUMENTO,
  type CambioDocumento,
  type DetalleCampo,
  type DocumentoVista,
} from '@bizzgrowth-crm/contratos';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { DocumentalService } from '../../../core/shared/services/documental.service';

/**
 * «Editar datos» de un documento ya cargado: título, descripción, fechas y, en las categorías negocios, la referencia
 * en Documenti. La categoría y el archivo no cambian (otro archivo es otro documento: se carga aparte). Al
 * guardar, el cambio queda en Auditoría con quién lo hizo. Cierra con el documento ya guardado.
 */
@Component({
  selector: 'app-editar-documento',
  standalone: true,
  imports: [ReactiveFormsModule, MatDialogModule, MatButtonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title class="titulo">Editar datos del documento</h2>
    <form [formGroup]="formulario" (ngSubmit)="guardar()" novalidate>
      <mat-dialog-content class="contenido">
        <p class="ayuda">{{ documento.categoriaNombre }}. La categoría y el archivo no cambian: si el archivo es otro, cárgalo como un documento nuevo.</p>

        <label class="campo">
          <span class="campo__etiqueta">Título</span>
          <input class="campo__control" formControlName="titulo" [maxlength]="largoTitulo" data-editar-titulo />
          @if (error('titulo'); as e) {
            <span class="campo__error" role="alert">{{ e }}</span>
          }
        </label>

        <label class="campo">
          <span class="campo__etiqueta">Descripción (opcional)</span>
          <textarea class="campo__control" rows="3" formControlName="descripcion" [maxlength]="largoDescripcion"></textarea>
          @if (error('descripcion'); as e) {
            <span class="campo__error" role="alert">{{ e }}</span>
          }
        </label>

        <div class="fechas">
          <label class="campo">
            <span class="campo__etiqueta">Expedición</span>
            <input class="campo__control crm-cifra" type="date" formControlName="fechaExpedicion" />
            @if (error('fechaExpedicion'); as e) {
              <span class="campo__error" role="alert">{{ e }}</span>
            }
          </label>
          <label class="campo">
            <span class="campo__etiqueta">Vence</span>
            <input class="campo__control crm-cifra" type="date" formControlName="fechaVencimiento" data-editar-vence />
            @if (error('fechaVencimiento'); as e) {
              <span class="campo__error" role="alert">{{ e }}</span>
            }
          </label>
        </div>

        @if (documento.negocio) {
          <label class="campo">
            <span class="campo__etiqueta">Referencia en Documenti</span>
            <input class="campo__control" formControlName="referenciaExterna" [maxlength]="largoReferencia" />
            @if (error('referenciaExterna'); as e) {
              <span class="campo__error" role="alert">{{ e }}</span>
            }
          </label>
        }

        @if (fallo(); as f) {
          <p class="fallo" role="alert">{{ f }}</p>
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end" class="acciones">
        <button matButton type="button" mat-dialog-close>Cancelar</button>
        <button matButton="filled" type="submit" [disabled]="guardando()" data-editar-guardar>Guardar</button>
      </mat-dialog-actions>
    </form>
  `,
  styles: [
    `
      .titulo {
        margin: 0;
        font-size: 1.0625rem;
        font-weight: 700;
        color: var(--crm-texto);
      }
      .contenido {
        display: grid;
        gap: var(--crm-e3);
      }
      .ayuda {
        margin: 0;
        font-size: 0.875rem;
        line-height: 1.5;
        color: var(--crm-texto-suave);
      }
      .campo {
        display: grid;
        gap: var(--crm-e1);
        min-width: 0;
      }
      .campo__etiqueta {
        font-size: 0.8125rem;
        font-weight: 600;
        color: var(--crm-texto-suave);
      }
      .campo__control {
        width: 100%;
        min-height: 2.75rem;
        box-sizing: border-box;
        padding: var(--crm-e2) var(--crm-e3);
        font: inherit;
        color: var(--crm-texto);
        background-color: var(--crm-superficie);
        border: 0.0625rem solid var(--crm-borde);
        border-radius: var(--crm-radio-m);
      }
      .campo__control:focus-visible {
        outline: 0.125rem solid var(--crm-acento);
        outline-offset: 0.0625rem;
      }
      .campo__error,
      .fallo {
        margin: 0;
        font-size: 0.8125rem;
        color: var(--crm-error);
      }
      .fechas {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 10rem), 1fr));
        gap: var(--crm-e3);
      }
      .acciones {
        gap: var(--crm-e2);
      }
    `,
  ],
})
export class EditarDocumentoComponent {
  private readonly fb = inject(FormBuilder);
  private readonly servicio = inject(DocumentalService);
  private readonly referencia = inject(MatDialogRef<EditarDocumentoComponent, DocumentoVista>);
  readonly documento = inject<DocumentoVista>(MAT_DIALOG_DATA);

  readonly largoTitulo = LARGO_TITULO_DOCUMENTO;
  readonly largoDescripcion = LARGO_DESCRIPCION_DOCUMENTO;
  readonly largoReferencia = LARGO_REFERENCIA_EXTERNA;

  readonly formulario = this.fb.nonNullable.group({
    titulo: [this.documento.titulo, [Validators.required.bind(Validators), Validators.minLength.bind(Validators)(3)]],
    descripcion: [this.documento.descripcion ?? ''],
    fechaExpedicion: [this.documento.fechaExpedicion ?? ''],
    fechaVencimiento: [this.documento.fechaVencimiento ?? ''],
    referenciaExterna: [this.documento.referenciaExterna ?? ''],
  });

  readonly guardando = signal(false);
  readonly fallo = signal<string | null>(null);
  private readonly detalles = signal<DetalleCampo[]>([]);

  error(campo: keyof CambioDocumento): string | null {
    const delServidor = this.detalles().find(d => d.campo === campo)?.mensaje;
    if (delServidor) return delServidor;
    const control = this.formulario.controls[campo];
    if (campo === 'titulo' && control.touched && control.invalid) return 'Escribe un título de al menos 3 caracteres.';
    return null;
  }

  guardar(): void {
    if (this.formulario.invalid) {
      this.formulario.markAllAsTouched();
      return;
    }
    const v = this.formulario.getRawValue();
    const vacio = (texto: string): string | null => (texto.trim() ? texto.trim() : null);
    const cambio: CambioDocumento = {
      titulo: v.titulo.trim(),
      descripcion: vacio(v.descripcion),
      fechaExpedicion: vacio(v.fechaExpedicion),
      fechaVencimiento: vacio(v.fechaVencimiento),
      referenciaExterna: vacio(v.referenciaExterna),
    };
    this.guardando.set(true);
    this.fallo.set(null);
    this.detalles.set([]);
    this.servicio.editar(this.documento.id, cambio).subscribe({
      next: documento => {
        this.guardando.set(false);
        this.referencia.close(documento);
      },
      error: (error: unknown) => {
        this.guardando.set(false);
        if (esErrorApi(error) && error.detalles?.length) this.detalles.set(error.detalles);
        else this.fallo.set(esErrorApi(error) ? error.mensaje : 'No pudimos guardar los cambios. Inténtalo de nuevo.');
      },
    });
  }
}
