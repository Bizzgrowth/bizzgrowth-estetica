import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatSliderModule } from '@angular/material/slider';
import {
  ENCUADRE_INICIAL,
  ErrorFoto,
  ZOOM_MAXIMO,
  ZOOM_MINIMO,
  cambiarZoom,
  moverEncuadre,
  recortarFoto,
  tamanoMostrado,
  type Encuadre,
  type FotoAbierta,
} from './foto-perfil';

export interface DatosRecortarFoto {
  foto: FotoAbierta;
}

/** Cuánto se mueve la foto con cada flecha, en diámetros del círculo (con Mayús, cinco veces más). */
const PASO_TECLADO = 0.02;
/** Cuánto cambia el zoom con + y −, y con cada botón de la lupa. */
const PASO_ZOOM = 0.1;
/** Sensibilidad de la rueda del mouse (un «clic» de rueda ≈ 100 de `deltaY` ≈ 20 % de zoom). */
const SENSIBILIDAD_RUEDA = 0.002;

/**
 * Encuadre de la foto de perfil (pedido).
 *
 * Antes la foto se recortaba sola al centro y, si la cara no estaba en el
 * medio, quedaba cortada. Ahora la persona la encuadra en el círculo antes de
 * guardarla: la arrastra con el mouse o el dedo, la acerca con el control, con
 * la rueda o con + y −, y la mueve con las flechas del teclado. Nunca quedan
 * huecos dentro del círculo: el zoom mínimo cubre el círculo justo y el
 * arrastre se detiene en el borde de la foto (`limitarEncuadre`).
 *
 * Al guardar, el diálogo se cierra con el data URL ya recortado y reducido;
 * quien lo abrió lo sube por el camino de siempre.
 */
@Component({
  selector: 'app-recortar-foto',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogModule, MatButtonModule, MatSliderModule],
  templateUrl: './recortar-foto.component.html',
  styleUrl: './recortar-foto.component.scss',
})
export class RecortarFotoComponent {
  readonly datos = inject<DatosRecortarFoto>(MAT_DIALOG_DATA);
  private referencia = inject<MatDialogRef<RecortarFotoComponent, string>>(MatDialogRef);

  private ventana = viewChild.required<ElementRef<HTMLElement>>('ventana');

  readonly zoomMinimo = ZOOM_MINIMO;
  readonly zoomMaximo = ZOOM_MAXIMO;

  readonly encuadre = signal<Encuadre>(ENCUADRE_INICIAL);
  readonly arrastrando = signal(false);
  readonly error = signal<string | null>(null);

  /** Posición y tamaño de la foto respecto al círculo, en % de su diámetro. */
  readonly posicion = computed(() => {
    const { zoom, x, y } = this.encuadre();
    const tamano = tamanoMostrado(this.datos.foto.ancho, this.datos.foto.alto, zoom);
    return {
      izquierda: (0.5 + x - tamano.ancho / 2) * 100,
      arriba: (0.5 + y - tamano.alto / 2) * 100,
      ancho: tamano.ancho * 100,
      alto: tamano.alto * 100,
    };
  });

  /** Zoom para leer en voz alta y junto al control: 100 % = cubre el círculo justo. */
  readonly formatoZoom = (zoom: number): string => `${Math.round(zoom * 100)} %`;
  readonly zoomTexto = computed(() => this.formatoZoom(this.encuadre().zoom));

  /** Dónde empezó el arrastre en curso: el puntero y el encuadre de ese momento. */
  private inicio: { puntero: number; px: number; py: number; encuadre: Encuadre } | null = null;

  empezarArrastre(evento: PointerEvent): void {
    // Con el mouse, solo el botón principal arrastra.
    if (evento.pointerType === 'mouse' && evento.button !== 0) return;
    // Un arrastre nuevo reemplaza al anterior: si el navegador se tragó un
    // `pointerup`, la foto no se queda pegada al puntero viejo.
    const escenario = evento.currentTarget as HTMLElement | null;
    // La captura hace que el arrastre siga aunque el puntero salga del recuadro.
    try {
      escenario?.setPointerCapture(evento.pointerId);
    } catch {
      // Sin captura (puntero ya suelto): se arrastra mientras siga en el recuadro.
    }
    escenario?.focus({ preventScroll: true });
    this.inicio = { puntero: evento.pointerId, px: evento.clientX, py: evento.clientY, encuadre: this.encuadre() };
    this.arrastrando.set(true);
    evento.preventDefault();
  }

  arrastrar(evento: PointerEvent): void {
    if (!this.inicio || evento.pointerId !== this.inicio.puntero) return;
    const diametro = this.ventana().nativeElement.getBoundingClientRect().width;
    if (!diametro) return;
    const { encuadre, px, py } = this.inicio;
    this.encuadre.set(
      moverEncuadre(this.datos.foto.ancho, this.datos.foto.alto, encuadre, (evento.clientX - px) / diametro, (evento.clientY - py) / diametro),
    );
  }

  terminarArrastre(evento: PointerEvent): void {
    if (!this.inicio || evento.pointerId !== this.inicio.puntero) return;
    const escenario = evento.currentTarget as HTMLElement | null;
    if (escenario?.hasPointerCapture(evento.pointerId)) escenario.releasePointerCapture(evento.pointerId);
    this.inicio = null;
    this.arrastrando.set(false);
  }

  rueda(evento: WheelEvent): void {
    // Sin esto, la rueda también desplazaría el diálogo o la página.
    evento.preventDefault();
    this.fijarZoom(this.encuadre().zoom * Math.exp(-evento.deltaY * SENSIBILIDAD_RUEDA));
  }

  tecla(evento: KeyboardEvent): void {
    const paso = evento.shiftKey ? PASO_TECLADO * 5 : PASO_TECLADO;
    switch (evento.key) {
      case 'ArrowLeft':
        this.mover(-paso, 0);
        break;
      case 'ArrowRight':
        this.mover(paso, 0);
        break;
      case 'ArrowUp':
        this.mover(0, -paso);
        break;
      case 'ArrowDown':
        this.mover(0, paso);
        break;
      case '+':
      case '=':
        this.acercar();
        break;
      case '-':
      case '_':
        this.alejar();
        break;
      default:
        return;
    }
    evento.preventDefault();
  }

  acercar(): void {
    this.fijarZoom(this.encuadre().zoom + PASO_ZOOM);
  }

  alejar(): void {
    this.fijarZoom(this.encuadre().zoom - PASO_ZOOM);
  }

  /** Valor del control deslizante mientras se mueve. */
  zoomDesdeControl(evento: Event): void {
    this.fijarZoom(Number((evento.target as HTMLInputElement).value));
  }

  fijarZoom(zoom: number): void {
    this.encuadre.update(actual => cambiarZoom(this.datos.foto.ancho, this.datos.foto.alto, actual, zoom));
  }

  guardar(): void {
    this.error.set(null);
    try {
      this.referencia.close(recortarFoto(this.datos.foto, this.encuadre()));
    } catch (error) {
      this.error.set(error instanceof ErrorFoto ? error.message : 'No pudimos preparar esa foto. Prueba con otra.');
    }
  }

  cancelar(): void {
    this.referencia.close();
  }

  private mover(dx: number, dy: number): void {
    this.encuadre.update(actual => moverEncuadre(this.datos.foto.ancho, this.datos.foto.alto, actual, dx, dy));
  }
}
