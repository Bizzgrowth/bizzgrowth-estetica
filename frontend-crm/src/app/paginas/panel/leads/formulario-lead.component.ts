import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { CANALES, LIMITES_LEAD, type Canal } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { LogoCanalComponent } from '../../../core/shared/components/logo-canal/logo-canal.component';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { LeadsService } from '../../../core/shared/services/leads.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ETIQUETA_CANAL } from '../../../core/shared/utilidades/formato';
import { largo } from '../../../core/shared/utilidades/largo';

type CampoTexto = 'nombre' | 'telefono';

/**
 * Alta de lead: lo mínimo para empezar a atender, sin pedir la ficha completa.
 *
 * Rediseño. Antes eran cuatro campos de Material apilados en
 * un diálogo estrecho, con alturas distintas a las del resto del panel. Ahora:
 * - campos con el estándar del CRM (`_campo.scss`, el mismo del login);
 * - dos grupos —«Contacto» y «Origen»— para que se lea qué se pide y por qué;
 * - el canal se elige tocando su logo (radios nativos: se recorren con las
 *   flechas del teclado) en lugar de abrir un desplegable para cinco opciones;
 * - un campo vacío no se marca en rojo hasta que intentas crear; un celular mal
 *   escrito sí, al salir del campo (REGLAS.md, «Error»).
 */
@Component({
  selector: 'app-formulario-lead',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    MatDialogModule,
    MatButtonModule,
    MatProgressSpinnerModule,
    TranslateModule,
    IconoComponent,
    LogoCanalComponent,
  ],
  template: `
    <header class="cabecera">
      <h2 class="cabecera__titulo" mat-dialog-title>{{ 'LEADS.FORM.TITULO' | translate }}</h2>
      <p class="cabecera__ayuda">
        Lo mínimo para empezar a atender a esta persona. La ficha completa se pide al convertirla en cliente.
      </p>
    </header>

    <mat-dialog-content class="crm-scroll">
      <form id="formulario-lead" [formGroup]="formulario" class="formulario" novalidate (ngSubmit)="guardar()">
        @if (errorGeneral()) {
          <p class="formulario__error" role="alert">
            <app-icono nombre="alerta" [tamanoIcono]="18" />
            <span>{{ errorGeneral() }}</span>
          </p>
        }

        <fieldset class="grupo">
          <legend class="grupo__titulo">Contacto</legend>
          <div class="grupo__rejilla crm-form-rejilla">
            <div class="campo" [class.campo--error]="invalido('nombre')">
              <label class="campo__etiqueta" for="lead-nombre">{{ 'COMUN.NOMBRE' | translate }}</label>
              <div class="campo__caja">
                <app-icono class="campo__icono" nombre="persona" [tamanoIcono]="18" />
                <input
                  id="lead-nombre"
                  class="campo__control"
                  formControlName="nombre"
                  [attr.maxlength]="limites.nombre.max"
                  autocomplete="off"
                  placeholder="Nombre y apellido"
                  [attr.aria-invalid]="invalido('nombre')"
                  [attr.aria-describedby]="invalido('nombre') ? 'lead-nombre-error' : null"
                />
              </div>
              @if (invalido('nombre')) {
                <p class="campo__error" id="lead-nombre-error">
                  {{ mensajeServidor('nombre') || ('CLIENTES.FORM.MIN_2' | translate) }}
                </p>
              }
            </div>

            <div class="campo" [class.campo--error]="invalido('telefono')">
              <label class="campo__etiqueta" for="lead-telefono">{{ 'COMUN.CELULAR' | translate }}</label>
              <div class="campo__caja">
                <app-icono class="campo__icono" nombre="telefono" [tamanoIcono]="18" />
                <span class="campo__prefijo" aria-hidden="true">+57</span>
                <input
                  id="lead-telefono"
                  class="campo__control crm-cifra"
                  formControlName="telefono"
                  inputmode="numeric"
                  maxlength="10"
                  autocomplete="off"
                  [placeholder]="'CLIENTES.FORM.CELULAR_PLACEHOLDER' | translate"
                  [attr.aria-invalid]="invalido('telefono')"
                  aria-describedby="lead-telefono-pista"
                />
              </div>
              @if (invalido('telefono')) {
                <p class="campo__error" id="lead-telefono-pista">
                  {{ mensajeServidor('telefono') || ('CLIENTES.FORM.CELULAR_INVALIDO' | translate) }}
                </p>
              } @else {
                <p class="campo__pista" id="lead-telefono-pista">10 dígitos, sin el +57.</p>
              }
            </div>
          </div>
        </fieldset>

        <fieldset class="grupo">
          <legend class="grupo__titulo">{{ 'LEADS.FORM.POR_DONDE' | translate }}</legend>
          <div class="canales">
            @for (canal of canales; track canal.valor) {
              <label
                class="canal"
                [class.canal--elegido]="formulario.controls.canal.value === canal.valor"
                [attr.data-canal]="canal.valor"
              >
                <input class="canal__radio" type="radio" formControlName="canal" [value]="canal.valor" />
                <app-logo-canal [canal]="canal.valor" [tamano]="28" aria-hidden="true" />
                <span class="canal__nombre">{{ canal.etiqueta }}</span>
              </label>
            }
          </div>
        </fieldset>

        <div class="campo">
          <label class="campo__etiqueta" for="lead-notas">{{ 'LEADS.FORM.NOTAS_OPCIONAL' | translate }}</label>
          <div class="campo__caja campo__caja--area">
            <textarea
              id="lead-notas"
              class="campo__control campo__control--area"
              formControlName="notas"
              [attr.maxlength]="limites.notas.max"
              rows="3"
              [placeholder]="'LEADS.FORM.NOTAS_PLACEHOLDER' | translate"
            ></textarea>
          </div>
        </div>
      </form>
    </mat-dialog-content>

    <mat-dialog-actions class="acciones">
      <button matButton type="button" (click)="cancelar()">{{ 'APP.CANCELAR' | translate }}</button>
      <!-- La envoltura «boton» centra el icono (o la ruedita) con el texto:
           Material mete el contenido en su propia etiqueta, donde el icono en
           línea quedaba apoyado en la línea base, más arriba que el texto. -->
      <button matButton="filled" type="submit" form="formulario-lead" [disabled]="guardando()">
        <span class="boton">
          @if (guardando()) {
            <mat-spinner diameter="18" />
          } @else {
            <app-icono nombre="mas" [tamanoIcono]="18" />
          }
          Crear lead
        </span>
      </button>
    </mat-dialog-actions>
  `,
  styleUrl: './formulario-lead.component.scss',
})
export class FormularioLeadComponent {
  private traductor = inject(TranslateService);
  private fb = inject(FormBuilder);
  private leads = inject(LeadsService);
  private notificador = inject(NotificadorService);
  private referencia = inject(MatDialogRef<FormularioLeadComponent>);

  readonly guardando = signal(false);
  readonly errorGeneral = signal('');
  /** Se pulsó «Crear lead» al menos una vez: desde ahí, lo vacío también se marca. */
  readonly intentoEnviar = signal(false);

  readonly canales = CANALES.map(valor => ({ valor, etiqueta: ETIQUETA_CANAL[valor] ?? valor }));

  /** Topes de cada texto, los mismos de la API: van como `maxlength` en el campo. */
  readonly limites = LIMITES_LEAD;
  readonly formulario = this.fb.nonNullable.group({
    nombre: ['', [Validators.required.bind(Validators), ...largo(LIMITES_LEAD.nombre)]],
    telefono: [
      '',
      [Validators.required.bind(Validators), Validators.pattern.bind(Validators)(/^3\d{9}$/)],
    ],
    // Tipado explícito: el control guarda un Canal del contrato, no un string
    // suelto, que es lo que espera LeadsService.crear.
    canal: this.fb.nonNullable.control<Canal>('whatsapp'),
    notas: ['', largo(LIMITES_LEAD.notas)],
  });

  /**
   * Cuándo se pinta el error de un campo (REGLAS.md, campo de formulario):
   * - lo que dijo el servidor, siempre;
   * - todo, después de intentar crear;
   * - antes, solo un valor mal escrito al salir del campo. Un campo vacío que
   *   apenas se recorrió con el tabulador no es un error todavía.
   */
  invalido(campo: CampoTexto): boolean {
    const control = this.formulario.controls[campo];
    if (!control.invalid) return false;
    if (control.hasError('servidor') || this.intentoEnviar()) return true;
    return control.touched && control.value.trim() !== '';
  }

  mensajeServidor(campo: CampoTexto): string {
    const errores = this.formulario.controls[campo].errors;
    return typeof errores?.servidor === 'string' ? errores.servidor : '';
  }

  guardar(): void {
    this.intentoEnviar.set(true);
    if (this.formulario.invalid || this.guardando()) {
      this.formulario.markAllAsTouched();
      return;
    }
    this.errorGeneral.set('');
    this.guardando.set(true);
    const crudo = this.formulario.getRawValue();

    this.leads
      .crear({
        nombre: crudo.nombre.trim(),
        telefono: crudo.telefono,
        canal: crudo.canal,
        notas: crudo.notas.trim() || null,
      })
      .subscribe({
        next: lead => {
          this.guardando.set(false);
          this.notificador.exito(this.txt('LEADS.CREADO'));
          this.referencia.close(lead);
        },
        error: (fallo: unknown) => {
          this.guardando.set(false);
          if (!esErrorApi(fallo)) {
            this.errorGeneral.set(this.txt('LEADS.FORM.ERROR_CREAR'));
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

  cancelar(): void {
    this.referencia.close();
  }

  /** Texto traducido, para los mensajes que no salen de una plantilla. */
  private txt(clave: string, params?: Record<string, unknown>): string {
    return String(this.traductor.instant(clave, params));
  }
}
