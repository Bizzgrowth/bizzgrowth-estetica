import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import type { CampanaVista } from '@bizzgrowth-crm/contratos';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { SupervisionService } from '../../../core/shared/services/supervision.service';
import { HORARIO_ENVIO } from './textos-campanas';
import { ZONA } from '../../../core/shared/utilidades/formato';

/** Lo que recibe la ventana: la campaña y, si ya está programada, para cuándo (ISO). */
export interface DatosProgramarEnvio {
  campanaId: string;
  nombre: string;
  personas: number;
  programadaPara: string | null;
}

/** Día `AAAA-MM-DD` y hora `HH:MM` de un momento, en hora local. */
export function diaYHoraDelNegocio(momento: Date): { fecha: string; hora: string } {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONA,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(momento);
  const valor = (tipo: string) => partes.find(p => p.type === tipo)?.value ?? '';
  return { fecha: `${valor('year')}-${valor('month')}-${valor('day')}`, hora: `${valor('hour')}:${valor('minute')}` };
}

/**
 * «Programar envío»: el día y la hora (del negocio) a los que la campaña aprobada sale sola. La revisión de que la
 * hora sirve (horario de envío, no en el pasado, no muy lejos) la hace el servidor; aquí se enseña lo que diga, junto
 * al campo.
 */
@Component({
  selector: 'app-programar-envio',
  standalone: true,
  imports: [ReactiveFormsModule, MatDialogModule, MatButtonModule, MatFormFieldModule, MatInputModule],
  template: `
    <h2 mat-dialog-title class="titulo">{{ datos.programadaPara ? 'Cambiar la fecha del envío' : 'Programar envío' }}</h2>
    <mat-dialog-content>
      <p class="texto">
        «{{ datos.nombre }}» saldrá sola a esa hora, poco a poco, como al pulsar «Enviar campaña»
        ({{ datos.personas }} {{ datos.personas === 1 ? 'persona' : 'personas' }} por ahora). Hasta esa hora puedes cambiar la
        fecha o cancelar.
      </p>
      <form class="campos" [formGroup]="formulario" (ngSubmit)="guardar()">
        <mat-form-field appearance="outline" class="campo">
          <mat-label>Día</mat-label>
          <input matInput type="date" formControlName="fecha" data-prueba="programar-fecha" [min]="hoy" />
          @if (errores()['fecha']; as error) {
            <mat-hint class="error" data-prueba="error-fecha">{{ error }}</mat-hint>
          }
        </mat-form-field>
        <mat-form-field appearance="outline" class="campo">
          <mat-label>Hora</mat-label>
          <input matInput type="time" formControlName="hora" data-prueba="programar-hora" />
          @if (errores()['hora']; as error) {
            <mat-hint class="error" data-prueba="error-hora">{{ error }}</mat-hint>
          }
        </mat-form-field>
      </form>
      <p class="nota">Horario de envío: {{ horario }}.</p>
      <p class="nota">
        Si a esa hora algo lo impide (la plantilla ya no está aprobada, el envío está apagado o la IA está en pausa), no
        sale y aquí verás por qué.
      </p>
      @if (errorGeneral(); as error) {
        <p class="error" role="alert" data-prueba="error-programar">{{ error }}</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button matButton type="button" (click)="cerrar()">Cancelar</button>
      <button matButton="filled" type="button" data-prueba="confirmar-programar" [disabled]="guardando()" (click)="guardar()">
        {{ guardando() ? 'Guardando…' : 'Programar' }}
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
      .texto,
      .nota {
        margin: 0 0 var(--crm-e2);
        color: var(--crm-texto-suave);
        line-height: 1.45;
      }
      .nota {
        font-size: 0.875rem;
      }
      .campos {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 11rem), 1fr));
        gap: var(--crm-e2);
        margin-top: var(--crm-e2);
      }
      .campo {
        width: 100%;
        min-width: 0;
      }
      .error {
        color: var(--crm-error);
      }
      p.error {
        margin: var(--crm-e2) 0 0;
      }
      mat-dialog-actions {
        gap: var(--crm-e2);
        flex-wrap: wrap;
      }
    `,
  ],
})
export class ProgramarEnvioComponent {
  private fb = inject(FormBuilder);
  private supervision = inject(SupervisionService);
  private referencia = inject(MatDialogRef<ProgramarEnvioComponent, CampanaVista>);
  readonly datos = inject<DatosProgramarEnvio>(MAT_DIALOG_DATA);
  readonly horario = HORARIO_ENVIO;
  readonly hoy = diaYHoraDelNegocio(new Date()).fecha;
  readonly guardando = signal(false);
  readonly errores = signal<Record<string, string>>({});
  readonly errorGeneral = signal<string | null>(null);

  private readonly inicial = this.datos.programadaPara ? diaYHoraDelNegocio(new Date(this.datos.programadaPara)) : { fecha: this.hoy, hora: '' };
  readonly formulario = this.fb.nonNullable.group({
    fecha: [this.inicial.fecha, Validators.required.bind(Validators)],
    hora: [this.inicial.hora, Validators.required.bind(Validators)],
  });

  guardar(): void {
    if (this.guardando()) return;
    const { fecha, hora } = this.formulario.getRawValue();
    const faltan: Record<string, string> = {};
    if (!fecha) faltan['fecha'] = 'Elige el día.';
    if (!hora) faltan['hora'] = 'Elige la hora.';
    this.errores.set(faltan);
    this.errorGeneral.set(null);
    if (Object.keys(faltan).length > 0) return;
    this.guardando.set(true);
    this.supervision.programarCampana(this.datos.campanaId, { fecha, hora }).subscribe({
      next: campana => {
        this.guardando.set(false);
        this.referencia.close(campana);
      },
      error: (error: unknown) => {
        this.guardando.set(false);
        if (!esErrorApi(error)) {
          this.errorGeneral.set('No pudimos programarla. Intenta de nuevo.');
          return;
        }
        const porCampo: Record<string, string> = {};
        for (const d of error.detalles ?? []) if (d.campo === 'fecha' || d.campo === 'hora') porCampo[d.campo] = d.mensaje;
        this.errores.set(porCampo);
        this.errorGeneral.set(Object.keys(porCampo).length > 0 ? null : error.mensaje);
      },
    });
  }

  cerrar(): void {
    this.referencia.close();
  }
}
