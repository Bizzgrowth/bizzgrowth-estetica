import { Component, Input } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { CommonModule } from '@angular/common';
import { TranslateModule } from '@ngx-translate/core';
import { IconoComponent, NombreIcono } from '../icono/icono.component';

/** Tipos de aviso que sabe pintar el componente. */
export type TipoAlerta = '' | 'success' | 'warning' | 'error' | 'info';

/**
 * Aviso en bloque. Sin `alert` muestra el mensaje de falta de permisos, que es
 * su uso principal en el panel; con un tipo, el aviso correspondiente.
 * Todo el texto sale de i18n: no hay cadenas fijas en la interfaz.
 */
@Component({
  selector: 'app-general-alert',
  standalone: true,
  imports: [CommonModule, MatButtonModule, TranslateModule, IconoComponent],
  templateUrl: './general-alert.component.html',
  styleUrl: './general-alert.component.scss',
})
export class GeneralAlertComponent {
  @Input() alert: TipoAlerta = '';
  /** Mensaje propio; si no llega, se usa el genérico del tipo. */
  @Input() mensaje = '';

  getIcon(): NombreIcono {
    const iconos: Record<string, NombreIcono> = {
      success: 'exito',
      warning: 'alerta',
      error: 'error',
      info: 'informacion',
    };
    return iconos[this.alert] ?? 'informacion';
  }

  /** Clave de traducción del mensaje genérico según el tipo. */
  get claveMensaje(): string {
    const claves: Record<string, string> = {
      success: 'APP.ALERTA.EXITO',
      warning: 'APP.ALERTA.AVISO',
      error: 'APP.ALERTA.ERROR',
      info: 'APP.ALERTA.INFORMACION',
    };
    return claves[this.alert] ?? 'APP.ALERTA.INFORMACION';
  }

  get claveAccion(): string {
    return this.alert === 'warning' ? 'APP.ALERTA.CONTINUAR' : 'APP.REINTENTAR';
  }
}
