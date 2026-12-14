import { Component, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ZONA } from '../../../core/shared/utilidades/formato';

export interface DatosEnlace {
  enlace: string;
  persona: string;
  expiraEn: string;
}

/**
 * Muestra el enlace de restablecimiento una sola vez.
 *
 * No se guarda en ninguna pantalla ni en el registro de auditoría: quien tenga
 * el enlace puede cambiar esa contraseña, así que equivale a una credencial.
 * Por eso el texto avisa de que hay que copiarlo ahora y entregarlo por un
 * canal seguro.
 */
@Component({
  selector: 'app-enlace-restablecer',
  standalone: true,
  imports: [MatDialogModule, MatButtonModule, TranslateModule, IconoComponent],
  template: `
    <h2 mat-dialog-title class="titulo">{{ 'RESTABLECER.GENERAR_TITULO' | translate }}</h2>

    <mat-dialog-content>
      <p class="ayuda">
        {{ 'RESTABLECER.GENERAR_AYUDA' | translate: { persona: datos.persona } }}
      </p>

      <div class="enlace">
        <code class="enlace__texto">{{ datos.enlace }}</code>
      </div>

      <p class="caduca">
        <app-icono nombre="reloj" [tamanoIcono]="14" />
        {{ 'RESTABLECER.CADUCA' | translate: { fecha: fechaLegible() } }}
      </p>
    </mat-dialog-content>

    <mat-dialog-actions align="end">
      <button matButton mat-dialog-close>{{ 'APP.CERRAR' | translate }}</button>
      <button matButton="filled" type="button" (click)="copiar()">
        {{ (copiado() ? 'RESTABLECER.COPIADO' : 'RESTABLECER.COPIAR') | translate }}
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
        margin: 0 0 var(--crm-e4);
        font-size: 0.8125rem;
        line-height: 1.55;
        color: var(--crm-texto-suave);
      }
      .enlace {
        padding: var(--crm-e3);
        border-radius: var(--crm-radio-m);
        background: var(--crm-superficie-tenue);
        border: 1px solid var(--crm-borde);
      }
      .enlace__texto {
        font-family: 'Cascadia Code', Consolas, monospace;
        font-size: 0.75rem;
        line-height: 1.6;
        color: var(--crm-texto);
        overflow-wrap: anywhere;
      }
      .caduca {
        display: flex;
        align-items: center;
        gap: var(--crm-e2);
        margin: var(--crm-e3) 0 0;
        font-size: 0.75rem;
        color: var(--crm-texto-tenue);
      }
    `,
  ],
})
export class EnlaceRestablecerComponent {
  readonly datos = inject<DatosEnlace>(MAT_DIALOG_DATA);
  private notificador = inject(NotificadorService);
  private traductor = inject(TranslateService);

  readonly copiado = signal(false);

  fechaLegible(): string {
    return new Date(this.datos.expiraEn).toLocaleString('es-CO', {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: ZONA,
    });
  }

  copiar(): void {
    navigator.clipboard.writeText(this.datos.enlace).then(
      () => {
        this.copiado.set(true);
        this.notificador.exito(String(this.traductor.instant('RESTABLECER.COPIADO')));
      },
      () => {
        // Sin permiso de portapapeles el enlace sigue a la vista para
        // seleccionarlo a mano: no se pierde nada.
        this.notificador.error(new Error('No se pudo copiar. Selecciónalo y cópialo a mano.'));
      },
    );
  }
}
