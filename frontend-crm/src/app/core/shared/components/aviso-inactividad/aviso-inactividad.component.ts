import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { IconoComponent } from '../icono/icono.component';

export interface DatosAvisoInactividad {
  /** Cuándo se cierra la sesión (ms desde la época), para la cuenta regresiva. */
  cierraEn: number;
}

/** Qué eligió la persona. Sin respuesta (cerrado desde fuera) no hay nada que hacer. */
export type RespuestaAvisoInactividad = 'seguir' | 'salir';

/**
 * «¿Sigues ahí?»: el aviso de un minuto antes del cierre por inactividad.
 *
 * Lo abre `InactivityService` con `role="alertdialog"` y sin poder cerrarlo
 * con Escape ni con un clic fuera: seguir trabajando tiene que ser una
 * decisión. El foco va a «Seguir trabajando» (`cdkFocusInitial`), que es lo
 * que quiere quien está delante; Enter basta.
 *
 * La cuenta se calcula contra la hora del cierre y no restando de uno en uno:
 * si el navegador frena el intervalo, el número sigue siendo el real.
 */
@Component({
  selector: 'app-aviso-inactividad',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogModule, MatButtonModule, IconoComponent],
  templateUrl: './aviso-inactividad.component.html',
  styleUrl: './aviso-inactividad.component.scss',
})
export class AvisoInactividadComponent {
  private readonly datos = inject<DatosAvisoInactividad>(MAT_DIALOG_DATA);
  private readonly referencia = inject<MatDialogRef<AvisoInactividadComponent, RespuestaAvisoInactividad>>(MatDialogRef);

  /** Segundos que faltan para el cierre; nunca negativo. */
  readonly segundos = signal(this.calcular());

  constructor() {
    const intervalo = setInterval(() => this.segundos.set(this.calcular()), 1000);
    inject(DestroyRef).onDestroy(() => clearInterval(intervalo));
  }

  seguir(): void {
    this.referencia.close('seguir');
  }

  salir(): void {
    this.referencia.close('salir');
  }

  private calcular(): number {
    return Math.max(0, Math.ceil((this.datos.cierraEn - Date.now()) / 1000));
  }
}
