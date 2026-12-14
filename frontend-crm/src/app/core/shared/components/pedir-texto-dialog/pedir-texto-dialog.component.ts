import { Component, inject } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { TranslateModule } from '@ngx-translate/core';

export interface DatosPedirTexto {
  titulo: string;
  /** Un párrafo opcional antes del campo: qué pasa al confirmar. */
  mensaje?: string;
  etiqueta: string;
  ayuda?: string;
  valorInicial?: string;
  minimo?: number;
  maximo?: number;
  textoConfirmar?: string;
  /** Lo que se confirma quita o apaga algo: el botón va en rojo, distinto de «Cancelar» (como `ConfirmarDialogComponent`). */
  destructivo?: boolean;
}

/**
 * Pide un texto corto (un motivo, una nota). Reemplaza a window.prompt, que no
 * se puede estilar, no es accesible y rompe el tono del panel.
 */
@Component({
  selector: 'app-pedir-texto-dialog',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    MatDialogModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    TranslateModule,
  ],
  template: `
    <h2 mat-dialog-title class="titulo">{{ datos.titulo }}</h2>
    <mat-dialog-content>
      @if (datos.mensaje) {
        <p class="mensaje" data-prueba="pedir-texto-mensaje">{{ datos.mensaje }}</p>
      }
      <mat-form-field appearance="outline" class="campo">
        <mat-label>{{ datos.etiqueta }}</mat-label>
        <input matInput [formControl]="control" autocomplete="off" (keydown.enter)="aceptar()" />
        @if (datos.ayuda) {
          <mat-hint>{{ datos.ayuda }}</mat-hint>
        }
        @if (control.invalid && control.touched) {
          <mat-error>
            Escribe entre {{ datos.minimo || 3 }} y {{ datos.maximo || 100 }} caracteres.
          </mat-error>
        }
      </mat-form-field>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button matButton type="button" (click)="cancelar()">{{ 'APP.CANCELAR' | translate }}</button>
      <button matButton="filled" type="button" [class.pedir__aceptar--peligro]="datos.destructivo" (click)="aceptar()">
        {{ datos.textoConfirmar || ('APP.GUARDAR' | translate) }}
      </button>
    </mat-dialog-actions>
  `,
  styles: [
    `
      .titulo {
        margin: 0;
        font-size: 1.0625rem;
        font-weight: 700;
        color: var(--crm-texto);
      }
      .mensaje {
        margin: 0 0 var(--crm-e2);
        font-size: 0.875rem;
        line-height: 1.5;
        color: var(--crm-texto-suave);
      }
      .campo {
        width: 100%;
        margin-top: var(--crm-e2);
      }
      mat-dialog-actions {
        gap: var(--crm-e2);
      }
      .pedir__aceptar--peligro {
        --mat-filled-button-container-color: var(--crm-error);
        --mdc-filled-button-container-color: var(--crm-error);
      }
    `,
  ],
})
export class PedirTextoDialogComponent {
  private fb = inject(FormBuilder);
  readonly datos = inject<DatosPedirTexto>(MAT_DIALOG_DATA);
  private referencia = inject(MatDialogRef<PedirTextoDialogComponent>);

  readonly control = this.fb.nonNullable.control(this.datos.valorInicial ?? '', [
    Validators.required.bind(Validators),
    Validators.minLength.bind(Validators)(this.datos.minimo ?? 3),
    Validators.maxLength.bind(Validators)(this.datos.maximo ?? 100),
  ]);

  aceptar(): void {
    if (this.control.invalid) {
      this.control.markAsTouched();
      return;
    }
    this.referencia.close(this.control.value.trim());
  }

  cancelar(): void {
    this.referencia.close();
  }
}
