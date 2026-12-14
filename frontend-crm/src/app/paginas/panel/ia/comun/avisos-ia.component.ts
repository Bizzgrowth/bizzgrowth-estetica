import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { IaEstado } from '../ia-estado.service';

/**
 * Cómo le llega al agente lo que se edita en una sección. Pedido del
 * responsable: que quede claro qué consulta el agente en vivo y desde
 * cuándo, y qué pasa por el borrador.
 *
 * - `borrador`: va en la configuración corta; aplica al publicar.
 * - `consulta-borrador`: lista que el agente consulta con herramientas; aplica al publicar.
 * - `consulta-inmediato`: lista que el agente consulta; aplica al instante.
 * - `inmediato`: aplica al instante (no pasa por el borrador).
 * - `lectura`: aquí solo se ve; se edita en otra página.
 */
export type ModoIa = 'borrador' | 'consulta-borrador' | 'consulta-inmediato' | 'inmediato' | 'lectura';

@Component({
  selector: 'app-modo-ia',
  standalone: true,
  imports: [IconoComponent, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './comun-ia.scss',
  template: `
    <div class="ia-modo" [attr.data-modo]="modo()">
      <app-icono [nombre]="icono()" [tamanoIcono]="16" />
      <div class="ia-banda__cuerpo">
        <p>{{ titulo() }}</p>
        @if (enlace(); as e) {
          <p>
            <a class="ia-enlace" [routerLink]="e.ruta" data-enlace-editar>
              {{ e.texto }}
              <app-icono nombre="adelante" [tamanoIcono]="12" />
            </a>
          </p>
        }
        @if (enlaceSecundario(); as e) {
          <p>
            <a class="ia-enlace" [routerLink]="e.ruta" data-enlace-editar-secundario>
              {{ e.texto }}
              <app-icono nombre="adelante" [tamanoIcono]="12" />
            </a>
          </p>
        }
      </div>
    </div>
  `,
})
export class ModoIaComponent {
  readonly modo = input.required<ModoIa>();
  /** Para `lectura`: dónde se edita. Sin permiso para editar allí, se omite. */
  readonly enlace = input<{ ruta: string; texto: string } | null>(null);
  /** Un segundo sitio donde también se edita (p. ej. donde se crea lo que aquí se consulta). */
  readonly enlaceSecundario = input<{ ruta: string; texto: string } | null>(null);

  readonly icono = computed(() => (this.modo() === 'lectura' ? 'ojo' : this.modo().startsWith('consulta') ? 'buscar' : this.modo() === 'inmediato' ? 'reloj' : 'documento'));

  /** una línea corta (antes, dos frases en una banda en cada sección). */
  readonly titulo = computed(() => {
    switch (this.modo()) {
      case 'borrador':
      case 'consulta-borrador':
        return 'Se aplica al publicar.';
      case 'consulta-inmediato':
      case 'inmediato':
        return 'Se aplica al instante.';
      case 'lectura':
        return 'Aquí solo se consulta.';
    }
  });

  readonly texto = computed(() => '');
}

/**
 * Pie de un formulario con borrador: guardar, deshacer, el aviso de conflicto
 * (409) y los errores del servidor (400 con todos los detalles a la vez).
 */
@Component({
  selector: 'app-pie-edicion-ia',
  // Lo pegajoso va en el propio componente: si fuera el div de dentro, su caja de contención sería este host (del
  // tamaño de la barra) y no podría moverse.
  host: { '[class.ia-pie--fijo]': 'sucio() && puedeEditar()' },
  standalone: true,
  imports: [IconoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './comun-ia.scss',
  template: `
    @if (conflicto(); as c) {
      <div class="ia-banda ia-banda--aviso" role="alert" data-conflicto>
        <app-icono nombre="alerta" [tamanoIcono]="16" />
        <p>{{ c }}</p>
      </div>
    }
    @if (errores().length) {
      <div class="ia-banda ia-banda--error" role="alert" data-errores>
        <app-icono nombre="error" [tamanoIcono]="16" />
        <div class="ia-banda__cuerpo">
          <p><strong>No se guardó: revisa estos campos.</strong></p>
          <ul class="ia-detalles">
            @for (e of errores(); track $index) {
              <li>{{ e }}</li>
            }
          </ul>
        </div>
      </div>
    }
    @if (puedeEditar()) {
      <!-- (responsable: «varios campos ni se guardan, no hay nada de guardar»): con cambios, la barra se queda
           pegada abajo de la pantalla; en «Comportamiento» hay 12 textos y el botón quedaba al final, fuera de la vista. -->
      <div class="ia-acciones" [class.ia-acciones--fija]="sucio()" data-pie-edicion>
        @if (sucio()) {
          <span class="ia-suave ia-acciones__nota" data-sin-guardar>Cambios sin guardar.</span>
        } @else if (porPublicar()) {
          <span class="ia-suave ia-acciones__nota" data-por-publicar>Guardado. Publica para que la IA lo use.</span>
        }
        @if (textoSecundario()) {
          <button type="button" class="ia-boton" data-secundario [disabled]="guardando()" (click)="secundario.emit()">
            {{ textoSecundario() }}
          </button>
        }
        <button type="button" class="ia-boton" data-deshacer [disabled]="!sucio() || guardando()" (click)="deshacer.emit()">Deshacer</button>
        <button type="button" class="ia-boton" [class.ia-boton--primario]="sucio()" data-guardar [disabled]="!sucio() || guardando()" (click)="guardar.emit()">
          {{ guardando() ? 'Guardando…' : textoGuardar() }}
        </button>
        @if (estado && !alInstante()) {
          <!-- «Guardar» y «Publicar…» juntos, al final de un formulario con borrador. Lo que aplica al instante solo guarda. -->
          <button type="button" class="ia-boton" [class.ia-boton--primario]="porPublicar()" data-publicar-pie [disabled]="!porPublicar()" (click)="estado.pedirPublicar.update(n => n + 1)">
            Publicar…
          </button>
        }
      </div>
    }
  `,
})
export class PieEdicionIaComponent {
  /** El estado del borrador de la categoría (fuera de ella, en una prueba suelta, no hay «Publicar…»). */
  readonly estado = inject(IaEstado, { optional: true });
  readonly sucio = input(false);
  readonly guardando = input(false);
  readonly puedeEditar = input(false);
  readonly conflicto = input<string | null>(null);
  readonly errores = input<string[]>([]);
  readonly textoGuardar = input('Guardar');
  readonly textoSecundario = input('');
  /** Lo que se guarda aplica al instante (no pasa por el borrador): sin «Publicar…» ni «Publica para que la IA lo use». */
  readonly alInstante = input(false);

  readonly guardar = output<void>();
  readonly deshacer = output<void>();
  readonly secundario = output<void>();

  /** Hay algo guardado en el borrador que la IA aún no usa, y nada escrito sin guardar aquí. */
  readonly porPublicar = computed(() => !this.alInstante() && !this.sucio() && !!this.estado?.hayCambios());
}

/** Aviso de solo lectura cuando el rol no puede editar (paridad de permisos, ). */
@Component({
  selector: 'app-solo-lectura-ia',
  standalone: true,
  imports: [IconoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './comun-ia.scss',
  template: `
    <p class="ia-banda ia-banda--info" data-solo-lectura>
      <app-icono nombre="candado" [tamanoIcono]="16" />
      <span>{{ texto() }}</span>
    </p>
  `,
})
export class SoloLecturaIaComponent {
  readonly texto = input('Solo lectura. Para hacer cambios, pide el permiso a la dirección.');
}
