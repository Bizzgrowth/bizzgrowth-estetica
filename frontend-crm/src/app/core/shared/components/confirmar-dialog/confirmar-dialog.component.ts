import { Component, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { TranslateModule } from '@ngx-translate/core';
import { map, type Observable } from 'rxjs';
import { IconoComponent } from '../icono/icono.component';

export interface DatosConfirmar {
  titulo: string;
  mensaje: string;
  /** Qué se va a afectar exactamente (nombre del cliente, del usuario…). */
  detalle?: string;
  textoConfirmar?: string;
  /** El botón de salir; por defecto «Cancelar». «Volver» cuando la acción misma es cancelar algo. */
  textoCancelar?: string;
  destructivo?: boolean;
  /**
   * líneas para revisar antes de confirmar (los avisos de contenido de
   * una campaña o una plantilla). Se enseñan en calma: sin rojo ni «bloqueado».
   */
  avisos?: readonly string[];
  /** con ella, el botón de confirmar no se activa hasta marcar esta casilla («Lo revisé, apruebo el texto así»). */
  casilla?: string;
  /**
   * Para lo más grave (eliminar una persona del equipo, borrar en masa): hay que escribir esta palabra para que se
   * active el botón. Sin mayúsculas ni tildes de por medio: «eliminar» también vale para «ELIMINAR».
   */
  palabra?: string;
}

/**
 * Confirmación para acciones que no se pueden deshacer. Siempre dice qué se
 * va a perder y sobre qué registro, para que nadie borre a ciegas.
 *
 * con `avisos`, los enseña debajo del detalle; con `casilla`, hay que
 * marcarla para confirmar (quien aprueba dice que lo leyó).
 */
@Component({
  selector: 'app-confirmar-dialog',
  standalone: true,
  imports: [MatDialogModule, MatButtonModule, MatCheckboxModule, TranslateModule, IconoComponent],
  template: `
    <div class="confirmar">
      <div class="confirmar__icono" [class.confirmar__icono--peligro]="datos.destructivo">
        <app-icono [nombre]="datos.destructivo ? 'alerta' : 'informacion'" [tamanoIcono]="22" />
      </div>
      <h2 class="confirmar__titulo" mat-dialog-title>{{ datos.titulo }}</h2>
      <mat-dialog-content>
        <p class="confirmar__mensaje">{{ datos.mensaje }}</p>
        @if (datos.detalle) {
          <p class="confirmar__detalle">{{ datos.detalle }}</p>
        }
        @if (datos.avisos?.length) {
          <ul class="confirmar__avisos" data-prueba="avisos-confirmar">
            @for (aviso of datos.avisos; track aviso) {
              <li class="confirmar__aviso">
                <app-icono nombre="informacion" [tamanoIcono]="16" />
                <span>{{ aviso }}</span>
              </li>
            }
          </ul>
        }
        @if (datos.palabra) {
          <label class="confirmar__palabra">
            <span>Para confirmar, escribe <strong>{{ datos.palabra }}</strong></span>
            <input
              class="confirmar__palabra-campo"
              type="text"
              autocomplete="off"
              spellcheck="false"
              data-prueba="palabra-confirmar"
              [value]="escrita()"
              (input)="escrita.set($any($event.target).value)"
            />
          </label>
        }
        @if (datos.casilla) {
          <mat-checkbox class="confirmar__casilla" data-prueba="casilla-confirmar" [checked]="marcada()" (change)="marcada.set($event.checked)">
            {{ datos.casilla }}
          </mat-checkbox>
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button matButton data-prueba="cancelar-confirmar" (click)="cerrar(false)">{{ datos.textoCancelar || ('APP.CANCELAR' | translate) }}</button>
        <button
          matButton="filled"
          class="confirmar__aceptar"
          [class.confirmar__aceptar--peligro]="datos.destructivo"
          data-prueba="aceptar-confirmar"
          [disabled]="(!!datos.casilla && !marcada()) || !palabraBien()"
          (click)="cerrar(true)"
        >
          {{ datos.textoConfirmar || ('APP.ELIMINAR' | translate) }}
        </button>
      </mat-dialog-actions>
    </div>
  `,
  styles: [
    `
      .confirmar {
        padding: var(--crm-e4);
      }
      .confirmar__icono {
        display: grid;
        place-items: center;
        width: 2.75rem;
        height: 2.75rem;
        border-radius: 50%;
        background-color: var(--crm-info-fondo);
        color: var(--crm-info);
        margin-bottom: var(--crm-e3);
      }
      .confirmar__icono--peligro {
        background-color: var(--crm-error-fondo);
        color: var(--crm-error);
      }
      .confirmar__titulo {
        margin: 0 0 var(--crm-e2);
        font-size: 1.0625rem;
        font-weight: 700;
        color: var(--crm-texto);
        padding: 0;
      }
      .confirmar__mensaje {
        margin: 0;
        font-size: 0.875rem;
        line-height: 1.55;
        color: var(--crm-texto-suave);
      }
      .confirmar__detalle {
        margin: var(--crm-e3) 0 0;
        padding: var(--crm-e2) var(--crm-e3);
        font-size: 0.875rem;
        font-weight: 600;
        color: var(--crm-texto);
        background-color: var(--crm-superficie-tenue);
        border: 1px solid var(--crm-borde-suave);
        border-radius: var(--crm-radio-m);
      }
      .confirmar__avisos {
        list-style: none;
        margin: var(--crm-e3) 0 0;
        padding: 0;
        display: grid;
        gap: var(--crm-e2);
      }
      .confirmar__aviso {
        display: flex;
        gap: var(--crm-e2);
        align-items: flex-start;
        padding: var(--crm-e2) var(--crm-e3);
        font-size: 0.875rem;
        line-height: 1.5;
        color: var(--crm-texto);
        background-color: var(--crm-info-fondo);
        border-radius: var(--crm-radio-m);
      }
      .confirmar__aviso app-icono {
        flex: none;
        margin-top: 0.125rem;
        color: var(--crm-info);
      }
      .confirmar__palabra {
        display: grid;
        gap: var(--crm-e1);
        margin-top: var(--crm-e3);
        font-size: 0.875rem;
        color: var(--crm-texto);
      }
      .confirmar__palabra-campo {
        min-height: var(--crm-control-alto);
        padding: 0 var(--crm-e3);
        font: inherit;
        border: 1px solid var(--crm-campo-borde);
        border-radius: var(--crm-radio-m);
        background: var(--crm-superficie);
        color: var(--crm-texto);
      }
      .confirmar__palabra-campo:focus-visible {
        outline: 2px solid var(--crm-acento);
        outline-offset: 1px;
      }
      .confirmar__casilla {
        display: block;
        margin-top: var(--crm-e3);
        font-size: 0.875rem;
      }
      /* Rojo y distinto de «Cancelar»: el token de Material es --mat-button-filled-container-color. */
      .confirmar__aceptar--peligro {
        --mat-button-filled-container-color: var(--crm-error);
        --mat-button-filled-label-text-color: var(--crm-texto-inverso);
      }
      mat-dialog-content {
        padding: 0 !important;
      }
      mat-dialog-actions {
        padding: var(--crm-e4) 0 0 !important;
        gap: var(--crm-e2);
      }
    `,
  ],
})
export class ConfirmarDialogComponent {
  readonly datos = inject<DatosConfirmar>(MAT_DIALOG_DATA);
  private referencia = inject(MatDialogRef<ConfirmarDialogComponent>);
  /** la casilla de «Lo revisé, apruebo el texto así». */
  readonly marcada = signal(false);
  /** Lo que lleva escrito en «Para confirmar, escribe …». */
  readonly escrita = signal('');

  /** Sin palabra pedida, siempre; con ella, solo si coincide (sin importar mayúsculas ni espacios de más). */
  palabraBien(): boolean {
    const pedida = this.datos.palabra;
    return !pedida || this.escrita().trim().toLocaleUpperCase('es') === pedida.trim().toLocaleUpperCase('es');
  }

  cerrar(confirmado: boolean): void {
    if (confirmado && this.datos.casilla && !this.marcada()) return;
    if (confirmado && !this.palabraBien()) return;
    this.referencia.close(confirmado);
  }
}

/**
 * Abre la confirmación compartida y emite `true` solo si la persona confirmó
 * (Cancelar, Escape o un clic fuera cuentan como no). Para lo que borra, quita,
 * cancela o desconecta: `destructivo: true` y un `detalle` que diga qué se
 * pierde y qué se conserva.
 */
export function confirmar(dialogo: MatDialog, datos: DatosConfirmar): Observable<boolean> {
  return dialogo
    .open<ConfirmarDialogComponent, DatosConfirmar, boolean>(ConfirmarDialogComponent, { data: datos, width: '30rem', maxWidth: '94vw' })
    .afterClosed()
    .pipe(map(respuesta => respuesta === true));
}
