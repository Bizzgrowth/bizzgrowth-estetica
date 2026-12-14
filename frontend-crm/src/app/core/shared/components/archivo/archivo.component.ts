import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';

/**
 * Botón propio para elegir un archivo. El `<input type="file">` de la pantalla va dentro, tal cual (con su
 * `accept`, su `(change)` y sus `data-*`), así la lógica y las pruebas no cambian; el componente lo oculta a la vista
 * (sigue accesible con el teclado) y pinta un botón con el estilo del panel y el nombre del archivo elegido.
 *
 * ```html
 * <app-archivo texto="Elegir el CSV">
 *   <input type="file" accept=".csv" (change)="elegirArchivo($event)" />
 * </app-archivo>
 * ```
 */
@Component({
  selector: 'app-archivo',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <label class="archivo">
      <ng-content />
      <span class="archivo__boton">
        <svg class="archivo__icono" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <path d="M8 10.5V2.5M4.75 5.75L8 2.5l3.25 3.25M2.5 10.5v2a1 1 0 001 1h9a1 1 0 001-1v-2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        {{ texto() }}
      </span>
      <span class="archivo__nombre" [class.archivo__nombre--vacio]="!nombre()" aria-live="polite">{{ nombre() || sinArchivo() }}</span>
    </label>
  `,
  styleUrl: './archivo.component.scss',
  host: {
    class: 'crm-archivo',
    '(change)': 'alCambiar($event)',
  },
})
export class ArchivoComponent {
  private readonly host: HTMLElement = inject(ElementRef<HTMLElement>).nativeElement;

  readonly texto = input('Elegir archivo');
  readonly sinArchivo = input('Ningún archivo elegido');

  private readonly nombres = signal<string[]>([]);
  protected readonly nombre = computed(() => {
    const lista = this.nombres();
    return lista.length > 1 ? `${lista.length} archivos` : (lista[0] ?? '');
  });

  constructor() {
    // El input nativo queda fuera de la vista pero en el orden del teclado: el botón es solo su cara visible.
    afterNextRender(() => this.host.querySelector('input[type="file"]')?.classList.add('visualmente-oculto'));
  }

  protected alCambiar(evento: Event): void {
    const campo = evento.target as HTMLInputElement | null;
    if (campo?.type === 'file') {
      this.nombres.set(Array.from(campo.files ?? []).map((archivo) => archivo.name));
    }
  }
}
