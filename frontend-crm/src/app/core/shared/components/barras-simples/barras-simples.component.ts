import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/** Una barra: su nombre, el valor con el que se mide y el texto que se lee al lado (por ejemplo «$1.200.000»). */
export interface FilaBarra {
  clave: string;
  etiqueta: string;
  valor: number;
  texto: string;
  /** La fila «Otras…»: se pinta en un tono más suave. */
  resto?: boolean;
}

/**
 * Barras horizontales para comparar pocos valores (los cinco mayores y «otros»). Sin librería: el largo de cada barra
 * es un porcentaje del mayor, y el valor va escrito al lado, así no depende del color. La fila «Otras…» solo dice su
 * suma: no lleva barra ni entra en la escala. En una caja angosta el nombre y
 * el valor van arriba y la barra debajo, a todo el ancho.
 */
@Component({
  selector: 'app-barras-simples',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ol class="barras" [attr.aria-label]="descripcion()">
      @for (fila of medidas(); track fila.clave) {
        <li class="barras__fila" [class.barras__fila--resto]="fila.resto" [attr.data-barra]="fila.clave">
          <span class="barras__nombre">{{ fila.etiqueta }}</span>
          @if (fila.resto) {
            <!-- La suma del resto no se dibuja: con la escala de las demás, taparía el gráfico. -->
            <span class="barras__pista barras__pista--vacia" aria-hidden="true"></span>
          } @else {
            <span class="barras__pista" aria-hidden="true"><span class="barras__lleno" [style.inline-size.%]="fila.porcentaje"></span></span>
          }
          <span class="barras__valor crm-cifra">{{ fila.texto }}</span>
        </li>
      }
    </ol>
  `,
  styles: [
    `
      :host {
        display: block;
        min-width: 0;
        container-type: inline-size;
      }
      .barras {
        display: grid;
        gap: var(--crm-e3);
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .barras__fila {
        display: grid;
        grid-template-columns: minmax(0, 14rem) minmax(0, 1fr) minmax(max-content, 8rem);
        align-items: center;
        gap: var(--crm-e3);
        font-size: 0.875rem;
      }
      .barras__nombre {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--crm-texto);
      }
      .barras__pista {
        display: block;
        block-size: 0.75rem;
        border-radius: var(--crm-radio-pildora);
        background-color: var(--crm-superficie-tenue, var(--crm-borde-suave));
        overflow: hidden;
      }
      .barras__lleno {
        display: block;
        block-size: 100%;
        min-inline-size: 0.25rem;
        border-radius: inherit;
        background-color: var(--crm-acento);
      }
      .barras__pista--vacia {
        background-color: transparent;
      }
      .barras__fila--resto .barras__nombre {
        color: var(--crm-texto-suave);
      }
      .barras__valor {
        font-weight: 700;
        text-align: end;
        color: var(--crm-texto-titulo, var(--crm-texto));
      }
      @container (max-width: 30rem) {
        .barras__fila {
          grid-template-columns: minmax(0, 1fr) auto;
          row-gap: var(--crm-e1);
        }
        .barras__pista {
          grid-column: 1 / -1;
          grid-row: 2;
        }
      }
    `,
  ],
})
export class BarrasSimplesComponent {
  readonly filas = input.required<FilaBarra[]>();
  /** Lo que dice la lista al lector de pantalla, por ejemplo «Por cobrar por cliente». */
  readonly descripcion = input('');

  readonly medidas = computed(() => {
    const filas = this.filas();
    const mayor = Math.max(...filas.filter(f => !f.resto).map(f => f.valor), 0);
    return filas.map(f => ({ ...f, porcentaje: mayor > 0 ? Math.round((f.valor / mayor) * 1000) / 10 : 0 }));
  });
}

/** Los `cuantos` mayores y una fila «Otras N» con la suma del resto. Pura. */
export function mayoresYOtros<T>(
  items: readonly T[],
  valor: (item: T) => number,
  fila: (item: T) => Omit<FilaBarra, 'valor' | 'texto'>,
  texto: (valor: number) => string,
  otros: (cantidad: number) => string,
  cuantos = 5,
): FilaBarra[] {
  const ordenados = [...items].sort((a, b) => valor(b) - valor(a));
  const primeros = ordenados.slice(0, cuantos).map(item => ({ ...fila(item), valor: valor(item), texto: texto(valor(item)) }));
  const resto = ordenados.slice(cuantos);
  if (!resto.length) return primeros;
  const suma = resto.reduce((total, item) => total + valor(item), 0);
  return [...primeros, { clave: 'otros', etiqueta: otros(resto.length), valor: suma, texto: texto(suma), resto: true }];
}
