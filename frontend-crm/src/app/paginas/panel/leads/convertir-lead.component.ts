import { Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSelectModule } from '@angular/material/select';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { LIMITES_CLIENTE, TIPOS_DOCUMENTO, type LeadVista } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { LeadsService } from '../../../core/shared/services/leads.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { faltaAsignarme } from './asignarme-lead';
import {
  ETIQUETA_TIPO_DOCUMENTO,
  telefonoLegible,
} from '../../../core/shared/utilidades/formato';
import { mensajeDocumento, validadorDocumento } from '../../../core/shared/utilidades/documento';
import { largo } from '../../../core/shared/utilidades/largo';

/**
 * Convertir lead → cliente.
 *
 * Se piden solo los datos que el backend exige para abrir la ficha; el teléfono
 * viene del lead y no se toca, porque es la llave con la que el backend
 * deduplica (HMAC) y decide si reutiliza un cliente existente.
 */
@Component({
  selector: 'app-convertir-lead',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    MatDialogModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatProgressSpinnerModule,
    TranslateModule,
    IconoComponent,
  ],
  template: `
    <h2 mat-dialog-title class="titulo">{{ 'LEADS.CONVERSION.TITULO' | translate }}</h2>

    <mat-dialog-content>
      <p class="contexto">
        <app-icono nombre="leads" [tamanoIcono]="18" />
        <span>
          <strong>{{ datos.lead.nombre }}</strong>
          · <span class="crm-cifra">{{ telefonoLegible(datos.lead.telefono) }}</span>
        </span>
      </p>

      <form [formGroup]="formulario" class="formulario" novalidate>
        @if (faltaAsignar()) {
          <!-- El lead no está a cargo de quien lo convierte: se lo asigna aquí mismo, sin salir del diálogo. -->
          <p class="formulario__error" role="alert" data-prueba="falta-asignar">
            <app-icono nombre="alerta" [tamanoIcono]="18" />
            <span>Este lead no está a tu cargo. Con «Asignármelo y convertir» quedas a cargo y se convierte de una vez.</span>
          </p>
        } @else if (errorGeneral()) {
          <p class="formulario__error" role="alert">
            <app-icono nombre="alerta" [tamanoIcono]="18" />
            <span>{{ errorGeneral() }}</span>
          </p>
        }

        <div class="rejilla">
          <mat-form-field appearance="outline">
            <mat-label>{{ 'CLIENTES.FORM.NOMBRES' | translate }}</mat-label>
            <input matInput formControlName="nombres" autocomplete="off" [attr.maxlength]="limites.nombres.max" />
            @if (invalido('nombres')) {
              <mat-error>{{ mensajeServidor('nombres') || ('CLIENTES.FORM.MIN_2' | translate) }}</mat-error>
            }
          </mat-form-field>

          <mat-form-field appearance="outline">
            <mat-label>{{ 'CLIENTES.FORM.PRIMER_APELLIDO' | translate }}</mat-label>
            <input matInput formControlName="primerApellido" autocomplete="off" [attr.maxlength]="limites.primerApellido.max" />
            @if (invalido('primerApellido')) {
              <mat-error>{{ mensajeServidor('primerApellido') || ('CLIENTES.FORM.MIN_2' | translate) }}</mat-error>
            }
          </mat-form-field>

          <mat-form-field appearance="outline">
            <mat-label>{{ 'CLIENTES.FORM.SEGUNDO_APELLIDO' | translate }}</mat-label>
            <input matInput formControlName="segundoApellido" autocomplete="off" data-prueba="segundo-apellido" [attr.maxlength]="limites.segundoApellido.max" />
          </mat-form-field>

          <mat-form-field appearance="outline">
            <mat-label>{{ 'CLIENTES.FORM.TIPO_DOCUMENTO' | translate }}</mat-label>
            <mat-select formControlName="tipoDocumento">
              @for (tipo of tiposDocumento; track tipo.valor) {
                <mat-option [value]="tipo.valor">{{ tipo.etiqueta }}</mat-option>
              }
            </mat-select>
          </mat-form-field>

          <mat-form-field appearance="outline">
            <mat-label>{{ 'CLIENTES.FORM.NUMERO_DOCUMENTO' | translate }}</mat-label>
            <input matInput formControlName="documento" data-prueba="documento"
              [attr.inputmode]="esPasaporte() ? null : 'numeric'" [attr.maxlength]="esPasaporte() ? 20 : 10"
              autocomplete="off" [placeholder]="esPasaporte() ? '' : ('CLIENTES.FORM.DOCUMENTO_PLACEHOLDER' | translate)" />
            <mat-hint>{{ 'LEADS.CONVERSION.DOCUMENTO_AYUDA' | translate }}</mat-hint>
            @if (invalido('documento')) {
              <mat-error data-prueba="error-documento">{{ mensajeServidor('documento') || errorDocumento() || ('CLIENTES.FORM.DOCUMENTO_INVALIDO' | translate) }}</mat-error>
            }
          </mat-form-field>
        </div>
      </form>
    </mat-dialog-content>

    <mat-dialog-actions align="end">
      <button matButton type="button" (click)="cancelar()">{{ 'APP.CANCELAR' | translate }}</button>
      @if (faltaAsignar()) {
        <button matButton="filled" type="button" data-accion="asignarme-convertir" [disabled]="convirtiendo()" (click)="asignarmeYConvertir()">
          @if (convirtiendo()) {
            <mat-spinner diameter="18" />
          }
          <span>Asignármelo y convertir</span>
        </button>
      } @else {
        <button matButton="filled" type="button" [disabled]="convirtiendo()" (click)="convertir()">
          @if (convirtiendo()) {
            <mat-spinner diameter="18" />
          }
          <span>{{ 'LEADS.CONVERTIR' | translate }}</span>
        </button>
      }
    </mat-dialog-actions>
  `,
  styleUrls: ['../clientes/formulario-cliente.component.scss'],
  styles: [
    `
      /* La ayuda del último campo («Necesario para poder agendarle una cita.») no queda cortada por el pie. */
      .formulario {
        padding-bottom: var(--crm-e4);
      }
      .contexto {
        display: flex;
        align-items: center;
        gap: var(--crm-e2);
        margin: 0 0 var(--crm-e4);
        padding: var(--crm-e3);
        font-size: 0.875rem;
        color: var(--crm-texto);
        background-color: var(--crm-acento-tenue);
        border: 1px solid var(--crm-acento-suave);
        border-radius: var(--crm-radio-m);

        app-icono {
          color: var(--crm-acento);
          flex: none;
        }
      }
    `,
  ],
})
export class ConvertirLeadComponent {
  private traductor = inject(TranslateService);
  private fb = inject(FormBuilder);
  private leads = inject(LeadsService);
  private notificador = inject(NotificadorService);
  private referencia = inject(MatDialogRef<ConvertirLeadComponent>);
  readonly datos = inject<{ lead: LeadVista }>(MAT_DIALOG_DATA);

  readonly convirtiendo = signal(false);
  readonly errorGeneral = signal('');
  /** La API dijo que el lead no está a cargo de quien lo convierte: se ofrece «Asignármelo y convertir». */
  readonly faltaAsignar = signal(false);
  private sesion = inject(SesionService);

  readonly tiposDocumento = TIPOS_DOCUMENTO.map(valor => ({
    valor,
    etiqueta: ETIQUETA_TIPO_DOCUMENTO[valor] ?? valor,
  }));

  /** Topes de cada texto, los mismos de la API: van como `maxlength` en el campo. */
  readonly limites = LIMITES_CLIENTE;
  readonly formulario = this.fb.nonNullable.group({
    nombres: ['', [Validators.required.bind(Validators), ...largo(LIMITES_CLIENTE.nombres)]],
    primerApellido: ['', [Validators.required.bind(Validators), ...largo(LIMITES_CLIENTE.primerApellido)]],
    segundoApellido: ['', largo(LIMITES_CLIENTE.segundoApellido)],
    tipoDocumento: ['CC'],
    // La regla del CRM según el tipo: CC/CE/TI, 6 a 10 dígitos; PA, letras y números de 5 a 20 (auditoría F2-3).
    documento: ['', [validadorDocumento()]],
  });

  constructor() {
    this.formulario.controls.tipoDocumento.valueChanges
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.formulario.controls.documento.updateValueAndValidity());
    // El nombre del lead suele traer nombre y apellido juntos: se parte para
    // ahorrarle el retecleo a la asesora, que puede corregirlo.
    const partes = this.datos.lead.nombre.trim().split(/\s+/).filter(Boolean);
    this.formulario.patchValue({
      nombres: partes[0] ?? '',
      primerApellido: partes.length > 1 ? partes.slice(1).join(' ') : '',
    });
    // F2-8: lo que la asesora ya escribió en la ficha de Chatwoot manda sobre el nombre partido. Si no se puede leer,
    // se queda lo de arriba (la conversión no depende de esto).
    this.leads
      .datosFicha(this.datos.lead.id)
      .pipe(takeUntilDestroyed())
      .subscribe({
        next: ficha => {
          const precarga: Partial<Record<'nombres' | 'primerApellido' | 'segundoApellido' | 'tipoDocumento' | 'documento', string>> = {};
          if (ficha.nombres) precarga.nombres = ficha.nombres;
          if (ficha.primerApellido) precarga.primerApellido = ficha.primerApellido;
          if (ficha.segundoApellido) precarga.segundoApellido = ficha.segundoApellido;
          if (ficha.tipoDocumento) precarga.tipoDocumento = ficha.tipoDocumento;
          if (ficha.documento) precarga.documento = ficha.documento;
          this.formulario.patchValue(precarga);
        },
        error: () => undefined,
      });
  }

  /** Con pasaporte, el número lleva letras: sin teclado numérico y hasta 20 caracteres. */
  esPasaporte(): boolean {
    return this.formulario.controls.tipoDocumento.value === 'PA';
  }

  /** El mensaje del CRM para un número que no cumple la regla de su tipo. */
  errorDocumento(): string {
    return mensajeDocumento(this.formulario.controls.documento);
  }

  telefonoLegible(valor: string): string {
    return telefonoLegible(valor);
  }

  invalido(campo: 'nombres' | 'primerApellido' | 'documento'): boolean {
    const control = this.formulario.controls[campo];
    return control.invalid && (control.dirty || control.touched);
  }

  mensajeServidor(campo: 'nombres' | 'primerApellido' | 'documento'): string {
    const errores = this.formulario.controls[campo].errors;
    return typeof errores?.servidor === 'string' ? errores.servidor : '';
  }

  convertir(): void {
    if (this.formulario.invalid || this.convirtiendo()) {
      this.formulario.markAllAsTouched();
      return;
    }
    this.errorGeneral.set('');
    this.convirtiendo.set(true);
    const crudo = this.formulario.getRawValue();

    this.leads
      .convertir(this.datos.lead.id, {
        nombres: crudo.nombres.trim(),
        primerApellido: crudo.primerApellido.trim(),
        segundoApellido: crudo.segundoApellido.trim() || null,
        tipoDocumento: crudo.documento ? crudo.tipoDocumento : null,
        documento: crudo.documento || null,
        canalOrigen: this.datos.lead.canal,
        estado: 'activo',
        modoComunicacion: 'formal',
      })
      .subscribe({
        next: cliente => {
          this.convirtiendo.set(false);
          this.notificador.exito(this.txt('LEADS.CONVERTIDO'));
          this.referencia.close(cliente);
        },
        error: (fallo: unknown) => {
          this.convirtiendo.set(false);
          if (!esErrorApi(fallo)) {
            this.errorGeneral.set(this.txt('LEADS.CONVERSION.ERROR'));
            return;
          }
          if (faltaAsignarme(fallo)) {
            this.faltaAsignar.set(true);
            return;
          }
          for (const detalle of fallo.detalles) {
            const control = this.formulario.get(detalle.campo);
            if (control) control.setErrors({ servidor: detalle.mensaje });
          }
          this.errorGeneral.set(fallo.mensaje);
        },
      });
  }

  /** Toma el lead (queda a su cargo, también en Chatwoot si tiene conversación) y lo convierte con los mismos datos. */
  asignarmeYConvertir(): void {
    const yo = this.sesion.usuario()?.id;
    if (!yo || this.convirtiendo()) return;
    this.convirtiendo.set(true);
    this.leads.asignar(this.datos.lead.id, yo).subscribe({
      next: () => {
        this.convirtiendo.set(false);
        this.faltaAsignar.set(false);
        this.convertir();
      },
      error: (fallo: unknown) => {
        this.convirtiendo.set(false);
        this.faltaAsignar.set(false);
        this.errorGeneral.set(esErrorApi(fallo) ? fallo.mensaje : this.txt('LEADS.CONVERSION.ERROR'));
      },
    });
  }

  cancelar(): void {
    this.referencia.close();
  }

  /** Texto traducido, para los mensajes que no salen de una plantilla. */
  private txt(clave: string, params?: Record<string, unknown>): string {
    return String(this.traductor.instant(clave, params));
  }
}
