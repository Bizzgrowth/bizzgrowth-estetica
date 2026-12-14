import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/** Una barra: su nombre, su cifra y, si hace falta, un tono que la distinga. */
export interface Barra {
  clave: string;
  etiqueta: string;
  valor: number;
  /** El texto de la cifra («12», «45 %»); sin él, el número. */
  texto?: string;
  tono?: 'acento' | 'exito' | 'aviso' | 'error' | 'neutro';
}

/**
 * Barras horizontales de Supervisión: el nombre a la izquierda, la barra proporcional a la mayor y la cifra a la
 * derecha. Solo CSS (sin librería): se lee igual con lector de pantalla, porque cada fila dice su nombre y su cifra.
 */
@Component({
  selector: 'app-barras',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ul class="barras" [attr.aria-label]="titulo() || null">
      @for (b of filas(); track b.clave) {
        <li class="barras__fila" [attr.data-barra]="b.clave">
          <span class="barras__nombre">{{ b.etiqueta }}</span>
          <span class="barras__pista" aria-hidden="true">
            <span [class]="'barras__relleno barras__relleno--' + (b.tono ?? 'acento')" [style.width.%]="b.ancho"></span>
          </span>
          <strong class="barras__cifra crm-cifra">{{ b.texto ?? b.valor }}</strong>
        </li>
      }
    </ul>
  `,
  styles: `
    :host { display: block; min-width: 0; }
    .barras { display: grid; gap: var(--crm-e2); margin: 0; padding: 0; list-style: none; }
    .barras__fila {
      display: grid;
      grid-template-columns: minmax(6rem, 38%) minmax(0, 1fr) auto;
      align-items: center;
      gap: var(--crm-e3);
      font-size: 0.875rem;
      color: var(--crm-texto);
    }
    .barras__nombre { min-width: 0; overflow-wrap: anywhere; line-height: 1.3; }
    .barras__pista { height: 0.625rem; border-radius: var(--crm-radio-pildora); background: var(--crm-neutro-fondo); overflow: hidden; }
    .barras__relleno { display: block; height: 100%; min-width: 0.25rem; border-radius: inherit; background: var(--crm-acento); }
    .barras__relleno--exito { background: var(--crm-exito); }
    .barras__relleno--aviso { background: var(--crm-aviso); }
    .barras__relleno--error { background: var(--crm-error); }
    .barras__relleno--neutro { background: var(--crm-neutro); }
    .barras__cifra { min-width: 2.5rem; text-align: right; font-size: 0.9375rem; }
    @media (max-width: 30rem) {
      .barras__fila { grid-template-columns: minmax(0, 1fr) auto; }
      .barras__pista { grid-column: 1 / -1; grid-row: 2; }
    }
  `,
})
export class BarrasComponent {
  readonly barras = input.required<readonly Barra[]>();
  /** Nombre de la lista para el lector de pantalla. */
  readonly titulo = input('');

  readonly filas = computed(() => {
    const lista = this.barras();
    const mayor = Math.max(0, ...lista.map(b => b.valor));
    return lista.map(b => ({ ...b, ancho: mayor > 0 ? Math.round((b.valor / mayor) * 100) : 0 }));
  });
}
