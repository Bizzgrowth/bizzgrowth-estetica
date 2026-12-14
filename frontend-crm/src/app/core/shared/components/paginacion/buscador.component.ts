import { ChangeDetectionStrategy, Component, input, model } from '@angular/core';
import { IconoComponent } from '../icono/icono.component';

let siguienteId = 0;

/**
 * Buscador de las listas del panel (QA 24-nov): campo del panel con la lupa, etiqueta arriba y ancho fluido.
 * Va con `listaPaginada` (`[(valor)]="lista.busqueda"`) o con una búsqueda del servidor (`(valorChange)`).
 */
@Component({
  selector: 'app-buscador',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconoComponent],
  template: `
    <div class="campo">
      <label class="campo__etiqueta" [for]="id">{{ etiqueta() }}</label>
      <div class="campo__caja">
        <app-icono class="campo__icono" nombre="buscar" [tamanoIcono]="18" />
        <input
          class="campo__control"
          type="search"
          autocomplete="off"
          data-buscador
          [id]="id"
          [attr.placeholder]="placeholder() || null"
          [value]="valor()"
          (input)="valor.set($any($event.target).value)"
        />
      </div>
    </div>
  `,
  styleUrl: './buscador.component.scss',
})
export class BuscadorComponent {
  readonly valor = model('');
  readonly etiqueta = input('Buscar');
  readonly placeholder = input('');
  protected readonly id = `buscador-${++siguienteId}`;
}
