import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { TranslateModule } from '@ngx-translate/core';
import { AyudaComponent } from '../../../core/shared/components/ayuda/ayuda.component';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { MfaService } from '../../../core/shared/services/mfa.service';

export interface DatosRestablecerMfa {
  usuarioId: string;
  persona: string;
}

/**
 * restablecer la verificación en dos pasos de otra persona (perdió o cambió el celular y no tiene sus códigos),
 * para que el negocio no dependa de soporte. Pide el motivo (va a la auditoría) y, si quien restablece tiene su propia
 * verificación activa, su código en el momento, como el corte del agente. Cierra con `true` al terminar.
 */
@Component({
  selector: 'app-restablecer-mfa',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    MatDialogModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatProgressSpinnerModule,
    TranslateModule,
    AyudaComponent,
  ],
  template: `
    <h2 mat-dialog-title class="titulo">{{ 'USUARIOS.MFA.TITULO' | translate: { persona: datos.persona } }}</h2>
    <mat-dialog-content>
      <p class="ayuda">{{ 'USUARIOS.MFA.AYUDA' | translate }}</p>
      @if (error()) {
        <p class="error" role="alert" data-error>{{ error() }}</p>
      }
      <form [formGroup]="formulario" (ngSubmit)="restablecer()" novalidate>
        <div class="etiqueta">
          <label for="restablecer-mfa-motivo">{{ 'USUARIOS.MFA.MOTIVO' | translate }}</label>
          <app-ayuda [tema]="'USUARIOS.MFA.MOTIVO' | translate" [texto]="'USUARIOS.MFA.MOTIVO_AYUDA' | translate" />
        </div>
        <mat-form-field appearance="outline" class="campo">
          <input id="restablecer-mfa-motivo" matInput formControlName="motivo" autocomplete="off" placeholder="Cambió de celular" />
          @if (formulario.controls.motivo.invalid && formulario.controls.motivo.touched) {
            <mat-error>{{ 'USUARIOS.MFA.MOTIVO_INVALIDO' | translate }}</mat-error>
          }
        </mat-form-field>

        @if (pideCodigo()) {
          <div class="etiqueta" data-pide-codigo>
            <label for="restablecer-mfa-codigo">{{ 'USUARIOS.MFA.CODIGO' | translate }}</label>
            <app-ayuda [tema]="'USUARIOS.MFA.CODIGO' | translate" [texto]="'USUARIOS.MFA.CODIGO_AYUDA' | translate" />
          </div>
          <mat-form-field appearance="outline" class="campo">
            <input
              id="restablecer-mfa-codigo"
              matInput
              formControlName="codigo"
              inputmode="numeric"
              maxlength="6"
              autocomplete="one-time-code"
              placeholder="123456"
              (input)="limpiarCodigo()"
            />
            @if (formulario.controls.codigo.invalid && formulario.controls.codigo.touched) {
              <mat-error>{{ 'USUARIOS.MFA.SEIS_DIGITOS' | translate }}</mat-error>
            }
          </mat-form-field>
        }
      </form>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button matButton type="button" (click)="cancelar()">{{ 'APP.CANCELAR' | translate }}</button>
      <button matButton="filled" type="button" class="destructivo" data-confirmar [disabled]="ocupado()" (click)="restablecer()">
        @if (ocupado()) {
          <mat-spinner diameter="18" />
        }
        {{ 'USUARIOS.MFA.CONFIRMAR' | translate }}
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
      .ayuda {
        margin: 0 0 var(--crm-e3);
        font-size: 0.8125rem;
        line-height: 1.55;
        color: var(--crm-texto-suave);
      }
      .error {
        margin: 0 0 var(--crm-e3);
        font-size: 0.8125rem;
        color: var(--crm-error);
      }
      .etiqueta {
        display: flex;
        align-items: center;
        gap: var(--crm-e1);
        font-size: 0.8125rem;
        font-weight: 600;
        color: var(--crm-texto);
      }
      .campo {
        width: 100%;
        margin-top: var(--crm-e1);
      }
      .destructivo {
        --mat-button-filled-container-color: var(--crm-error);
      }
      mat-dialog-actions {
        gap: var(--crm-e2);
      }
    `,
  ],
})
export class RestablecerMfaComponent implements OnInit {
  private fb = inject(FormBuilder);
  private mfa = inject(MfaService);
  private referencia = inject(MatDialogRef<RestablecerMfaComponent>);
  readonly datos = inject<DatosRestablecerMfa>(MAT_DIALOG_DATA);

  /** Quien restablece tiene su verificación activa: da su código (lo exige también la API). */
  readonly pideCodigo = signal(false);
  readonly ocupado = signal(false);
  readonly error = signal('');

  readonly formulario = this.fb.nonNullable.group({
    motivo: ['', [Validators.required.bind(Validators), Validators.minLength.bind(Validators)(5), Validators.maxLength.bind(Validators)(300)]],
    codigo: [''],
  });

  ngOnInit(): void {
    this.mfa.estado().subscribe({
      next: estado => {
        if (estado.estado !== 'activo') return;
        this.pideCodigo.set(true);
        this.formulario.controls.codigo.setValidators([Validators.required.bind(Validators), Validators.pattern.bind(Validators)(/^\d{6}$/u)]);
        this.formulario.controls.codigo.updateValueAndValidity();
      },
      // Si no se pudo saber, la API dirá si falta el código.
      error: () => undefined,
    });
  }

  limpiarCodigo(): void {
    const control = this.formulario.controls.codigo;
    const limpio = control.value.replace(/\D/gu, '').slice(0, 6);
    if (limpio !== control.value) control.setValue(limpio);
  }

  restablecer(): void {
    if (this.formulario.invalid || this.ocupado()) {
      this.formulario.markAllAsTouched();
      return;
    }
    const { motivo, codigo } = this.formulario.getRawValue();
    this.error.set('');
    this.ocupado.set(true);
    this.mfa.restablecerDe(this.datos.usuarioId, motivo.trim(), this.pideCodigo() ? codigo : undefined).subscribe({
      next: () => {
        this.ocupado.set(false);
        this.referencia.close(true);
      },
      error: (fallo: unknown) => {
        this.ocupado.set(false);
        this.formulario.controls.codigo.reset('');
        this.error.set(esErrorApi(fallo) ? fallo.mensaje : 'No pudimos restablecerla. Inténtalo de nuevo.');
      },
    });
  }

  cancelar(): void {
    this.referencia.close();
  }
}
