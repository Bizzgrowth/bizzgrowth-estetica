import { Component, OnInit, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { LIMITES_LEAD, type EditarLeadEntrada, type LeadVista, type ServicioVista } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { esCelular } from '../../../core/shared/utilidades/formato';
import { largo } from '../../../core/shared/utilidades/largo';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { LeadsService } from '../../../core/shared/services/leads.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ServiciosService } from '../../../core/shared/services/servicios.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

export interface DatosEditarLead {
  lead: LeadVista;
}

type Campo = 'nombre' | 'telefono' | 'correo';

/** «+573001234567» → «3001234567», como se escribe en el formulario. */
export function telefonoLocal(e164: string): string {
  // sin celular (`chatwoot:<id>`), el campo sale vacío y no con las cifras de la identidad interna.
  if (!esCelular(e164)) return '';
  const digitos = e164.replace(/\D/g, '');
  return digitos.length === 12 && digitos.startsWith('57') ? digitos.slice(2) : digitos;
}

/**
 * Editar un lead (punto 5): nombre, celular, correo, servicio de interés y notas. El canal y el origen no
 * se editan: dicen de dónde llegó. Mismo estilo que «Nuevo lead» (`formulario-lead.component.scss`). Solo se mandan los
 * campos que cambiaron; el correo se lee al abrir (no viaja en la lista).
 */
@Component({
  selector: 'app-editar-lead',
  standalone: true,
  imports: [SELECTOR_CRM, ReactiveFormsModule, MatDialogModule, MatButtonModule, MatProgressSpinnerModule, IconoComponent],
  template: `
    <header class="cabecera">
      <h2 class="cabecera__titulo" mat-dialog-title>Editar lead</h2>
      <p class="cabecera__ayuda">El canal y el origen no cambian: dicen por dónde llegó esta persona.</p>
    </header>

    <mat-dialog-content class="crm-scroll">
      <form id="editar-lead" [formGroup]="formulario" class="formulario" novalidate (ngSubmit)="guardar()">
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
              <label class="campo__etiqueta" for="editar-nombre">Nombre</label>
              <div class="campo__caja">
                <app-icono class="campo__icono" nombre="persona" [tamanoIcono]="18" />
                <input id="editar-nombre" class="campo__control" formControlName="nombre" autocomplete="off" [attr.maxlength]="limites.nombre.max" />
              </div>
              @if (invalido('nombre')) {
                <p class="campo__error">{{ mensajeServidor('nombre') || 'Escribe al menos 2 letras.' }}</p>
              }
            </div>
            <div class="campo" [class.campo--error]="invalido('telefono')">
              <label class="campo__etiqueta" for="editar-telefono">Celular</label>
              <div class="campo__caja">
                <app-icono class="campo__icono" nombre="telefono" [tamanoIcono]="18" />
                <span class="campo__prefijo" aria-hidden="true">+57</span>
                <input id="editar-telefono" class="campo__control crm-cifra" formControlName="telefono" inputmode="numeric" maxlength="10" autocomplete="off" />
              </div>
              @if (invalido('telefono')) {
                <p class="campo__error">{{ mensajeServidor('telefono') || 'Celular de 10 dígitos.' }}</p>
              } @else {
                <p class="campo__pista">10 dígitos, sin el +57. Si cambia, cambia con qué conversación de WhatsApp se cruza.</p>
              }
            </div>
            <div class="campo" [class.campo--error]="invalido('correo')">
              <label class="campo__etiqueta" for="editar-correo">Correo (opcional)</label>
              <div class="campo__caja">
                <app-icono class="campo__icono" nombre="correo" [tamanoIcono]="18" />
                <input id="editar-correo" class="campo__control" type="email" formControlName="correo" autocomplete="off" />
              </div>
              @if (invalido('correo')) {
                <p class="campo__error">{{ mensajeServidor('correo') || 'Revisa el correo.' }}</p>
              }
            </div>
            @if (servicios(); as lista) {
              <div class="campo">
                <label class="campo__etiqueta" for="editar-servicio">Servicio de interés</label>
                <div class="campo__caja">
                  <app-selector id="editar-servicio" class="campo__control campo__control--select" formControlName="servicioInteresId">
                    <app-opcion value="">Sin definir</app-opcion>
                    @for (p of lista; track p.id) {
                      <app-opcion [value]="p.id">{{ p.nombre }}</app-opcion>
                    }
                  </app-selector>
                </div>
              </div>
            }
          </div>
        </fieldset>
        <div class="campo">
          <label class="campo__etiqueta" for="editar-notas">Notas (opcional)</label>
          <div class="campo__caja campo__caja--area">
            <textarea id="editar-notas" class="campo__control campo__control--area" formControlName="notas" rows="3" [attr.maxlength]="limites.notas.max"></textarea>
          </div>
        </div>
      </form>
    </mat-dialog-content>

    <mat-dialog-actions class="acciones">
      <button matButton type="button" (click)="cancelar()">Cancelar</button>
      <button matButton="filled" type="submit" form="editar-lead" data-accion="guardar-lead" [disabled]="guardando()">
        <span class="boton">
          @if (guardando()) {
            <mat-spinner diameter="18" />
          }
          Guardar cambios
        </span>
      </button>
    </mat-dialog-actions>
  `,
  styleUrl: './formulario-lead.component.scss',
})
export class EditarLeadComponent implements OnInit {
  private fb = inject(FormBuilder);
  private leads = inject(LeadsService);
  private serviciosApi = inject(ServiciosService);
  private sesion = inject(SesionService);
  private notificador = inject(NotificadorService);
  private referencia = inject(MatDialogRef<EditarLeadComponent, LeadVista>);
  readonly datos = inject<DatosEditarLead>(MAT_DIALOG_DATA);

  readonly guardando = signal(false);
  readonly errorGeneral = signal('');
  readonly intentoEnviar = signal(false);
  /** El catálogo, si quien edita lo puede ver; si no, el campo no sale. */
  readonly servicios = signal<ServicioVista[] | null>(null);
  /** El correo con el que se abrió (para mandar solo lo que cambia). */
  private correoInicial = '';

  /** Topes de cada texto, los mismos de la API: van como `maxlength` en el campo. */
  readonly limites = LIMITES_LEAD;
  readonly formulario = this.fb.nonNullable.group({
    nombre: [this.datos.lead.nombre, [Validators.required.bind(Validators), ...largo(LIMITES_LEAD.nombre)]],
    telefono: [telefonoLocal(this.datos.lead.telefono), [Validators.required.bind(Validators), Validators.pattern.bind(Validators)(/^3\d{9}$/)]],
    correo: ['', [Validators.email.bind(Validators)]],
    servicioInteresId: [this.datos.lead.servicioInteresId ?? ''],
    notas: [this.datos.lead.notas ?? '', largo(LIMITES_LEAD.notas)],
  });

  ngOnInit(): void {
    this.leads.datosEdicion(this.datos.lead.id).subscribe({
      next: datos => {
        this.correoInicial = datos.correo ?? '';
        this.formulario.controls.correo.setValue(this.correoInicial);
      },
      error: () => undefined,
    });
    if (this.sesion.puede('servicio:leer')) {
      this.serviciosApi.listar().subscribe({
        next: lista => this.servicios.set(lista.items.filter(p => p.activo || p.id === this.datos.lead.servicioInteresId)),
        error: () => this.servicios.set(null),
      });
    }
  }

  invalido(campo: Campo): boolean {
    const control = this.formulario.controls[campo];
    if (!control.invalid) return false;
    return control.hasError('servidor') || this.intentoEnviar() || control.touched;
  }

  mensajeServidor(campo: Campo): string {
    const errores = this.formulario.controls[campo].errors;
    return typeof errores?.['servidor'] === 'string' ? errores['servidor'] : '';
  }

  /** Solo lo que cambió respecto del lead. */
  cambios(): EditarLeadEntrada {
    const crudo = this.formulario.getRawValue();
    const lead = this.datos.lead;
    const salida: EditarLeadEntrada = {};
    if (crudo.nombre.trim() !== lead.nombre) salida.nombre = crudo.nombre.trim();
    if (crudo.telefono !== telefonoLocal(lead.telefono)) salida.telefono = crudo.telefono;
    if (crudo.correo.trim() !== this.correoInicial) salida.correo = crudo.correo.trim() || null;
    if ((crudo.servicioInteresId || null) !== (lead.servicioInteresId ?? null)) salida.servicioInteresId = crudo.servicioInteresId || null;
    if ((crudo.notas.trim() || null) !== (lead.notas ?? null)) salida.notas = crudo.notas.trim() || null;
    return salida;
  }

  guardar(): void {
    this.intentoEnviar.set(true);
    if (this.formulario.invalid || this.guardando()) {
      this.formulario.markAllAsTouched();
      return;
    }
    const cambios = this.cambios();
    if (Object.keys(cambios).length === 0) {
      this.referencia.close();
      return;
    }
    this.errorGeneral.set('');
    this.guardando.set(true);
    this.leads.editar(this.datos.lead.id, cambios).subscribe({
      next: lead => {
        this.guardando.set(false);
        this.notificador.exito('Cambios guardados.');
        this.referencia.close(lead);
      },
      error: (fallo: unknown) => {
        this.guardando.set(false);
        if (!esErrorApi(fallo)) {
          this.errorGeneral.set('No pudimos guardar los cambios. Vuelve a intentarlo.');
          return;
        }
        for (const detalle of fallo.detalles) this.formulario.get(detalle.campo)?.setErrors({ servidor: detalle.mensaje });
        this.errorGeneral.set(fallo.mensaje);
      },
    });
  }

  cancelar(): void {
    this.referencia.close();
  }
}
