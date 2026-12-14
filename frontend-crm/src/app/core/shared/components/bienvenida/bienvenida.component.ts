import {
  ChangeDetectionStrategy,
  Component,
  EventEmitter,
  Input,
  OnDestroy,
  OnInit,
  Output,
} from '@angular/core';

/**
 * Cuánto dura el intermedio completo, en milisegundos.
 *
 * La secuencia: se dibuja la marca (0–560 ms), el bloque cae y aterriza
 * (hasta 950 ms) y late dos veces (1,0 s + 2 × 1,4 s ≈ 3,8 s). Se corta en
 * 3,2 s a propósito: el segundo latido se solapa con la salida y así la
 * escena no se queda quieta esperando a que termine.
 */
const DURACION = 3200;
/** La despedida es más corta: nadie quiere esperar para irse. */
const DURACION_SALIDA = 1600;
/** Cuándo empieza a desvanecerse para que aparezca lo de debajo. */
const SALIDA = 450;

/** Entrada (se dibuja la marca) o salida (se apaga). */
export type ModoBienvenida = 'entrada' | 'despedida';

/**
 * Intermedio de sesión: bienvenida al entrar y despedida al salir.
 *
 * Se dibuja la marca del negocio —el arco de la «B» del logotipo y la línea de
 * pulso que ya lleva el logotipo— mientras el panel carga detrás. No es un
 * adorno: el arranque tarda lo suyo entre la sesión, los permisos y la primera
 * pantalla, y ese hueco se veía como un salto en blanco.
 *
 * En modo `despedida` el gesto se invierte: el pulso se aplana en una línea
 * recta y el arco se apaga. Cerrar sesión con la misma animación de entrada
 * daría a entender lo contrario de lo que pasa.
 *
 * Con `prefers-reduced-motion` no se muestra nada y se sale de inmediato: para
 * quien tiene sensibilidad al movimiento, una animación a pantalla completa no
 * es un detalle simpático.
 */
@Component({
  selector: 'app-bienvenida',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './bienvenida.component.html',
  styleUrl: './bienvenida.component.scss',
})
export class BienvenidaComponent implements OnInit, OnDestroy {
  /** Nombre de quien entra. Se muestra tal cual, sin apellidos. */
  @Input() nombre = '';

  /** Qué momento de la sesión se está representando. */
  @Input() modo: ModoBienvenida = 'entrada';

  /** Se emite cuando termina y hay que continuar. */
  @Output() terminada = new EventEmitter<void>();

  saliendo = false;

  private temporizadores: ReturnType<typeof setTimeout>[] = [];

  get esDespedida(): boolean {
    return this.modo === 'despedida';
  }

  ngOnInit(): void {
    if (this.sinMovimiento()) {
      this.terminada.emit();
      return;
    }
    const total = this.esDespedida ? DURACION_SALIDA : DURACION;
    this.temporizadores.push(
      setTimeout(() => (this.saliendo = true), total - SALIDA),
      setTimeout(() => this.terminada.emit(), total),
    );
  }

  ngOnDestroy(): void {
    // Si alguien navega antes de tiempo, los temporizadores no pueden quedar
    // vivos emitiendo sobre un componente que ya no existe.
    this.temporizadores.forEach(clearTimeout);
  }

  private sinMovimiento(): boolean {
    return (
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  }
}
