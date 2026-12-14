import { Component, computed, input, output } from '@angular/core';
import { MODULOS, contenidoDelRol, type RolDeCuenta } from '@bizzgrowth-crm/contratos';

let siguienteId = 0;

/** Una opción ya preparada para pintarse: el rol y lo que trae, en texto. */
interface Opcion {
  rol: RolDeCuenta;
  modulos: string;
  acciones: string;
  soloLectura: boolean;
}

/**
 * El rol de la cuenta: uno solo, elegido de la lista (pedido del
 * responsable). Cada opción dice en solo lectura qué módulos y
 * acciones trae, sacado de `contratos` (`contenidoDelRol`, sobre `MATRIZ_ROLES`
 * y las clases de plataforma). No hay casillas para sumar o quitar permisos.
 *
 * Lo usan «Nuevo usuario» y «Cambiar rol». Quien lo usa decide qué roles se
 * ofrecen (solo los que esta sesión puede dar) y guarda el elegido.
 */
@Component({
  selector: 'app-selector-rol-cuenta',
  standalone: true,
  template: `
    <div class="roles" role="radiogroup" [attr.aria-label]="etiqueta()" [attr.aria-invalid]="invalido() || null">
      @for (opcion of opciones(); track opcion.rol.codigo) {
        <label
          class="rol"
          [class.rol--elegido]="elegido() === opcion.rol.codigo"
          [class.rol--bloqueado]="bloqueado()"
          [attr.data-rol-cuenta]="opcion.rol.codigo"
        >
          <input
            type="radio"
            class="rol__marca"
            [name]="nombre"
            [value]="opcion.rol.codigo"
            [checked]="elegido() === opcion.rol.codigo"
            [disabled]="bloqueado()"
            (change)="elegir.emit(opcion.rol.codigo)"
          />
          <span class="rol__texto">
            <span class="rol__nombre">{{ opcion.rol.nombre }}</span>
            <span class="rol__descripcion">{{ opcion.rol.descripcion }}</span>
            <!-- QA #17: lo que trae el rol se despliega solo en el elegido; las demás tarjetas quedan compactas
                 (nombre y una línea) y de la misma altura. El texto sigue en la página para el lector de pantalla. -->
            <span class="rol__detalle" [attr.aria-hidden]="elegido() === opcion.rol.codigo ? null : 'true'">
              <span class="rol__trae" data-modulos><strong>Módulos:</strong> {{ opcion.modulos }}</span>
              @if (opcion.acciones) {
                <span class="rol__trae" data-acciones><strong>Además:</strong> {{ opcion.acciones }}</span>
              }
              @if (opcion.soloLectura) {
                <span class="rol__trae" data-solo-lectura><strong>Solo consulta:</strong> ve esos módulos, pero no crea, edita ni borra nada.</span>
              }
            </span>
          </span>
        </label>
      }
    </div>
    @if (!elegido()) {
      <p class="roles__pista" data-pista-rol>Elige un rol para ver qué módulos y acciones trae.</p>
    }
  `,
  styleUrl: './selector-rol-cuenta.component.scss',
})
export class SelectorRolCuentaComponent {
  /** Los roles que se ofrecen, en el orden de `ROLES_DE_CUENTA`. */
  readonly roles = input.required<readonly RolDeCuenta[]>();
  /** El código elegido (`owner`, `admin` o el del rol de negocio), o `null`. */
  readonly elegido = input<string | null>(null);
  /** Se ve, pero no se puede cambiar (esta sesión no puede quitar el rol que tiene). */
  readonly bloqueado = input(false);
  readonly invalido = input(false);
  readonly etiqueta = input('Rol');
  readonly elegir = output<string>();

  /** Un `name` propio: dos selectores en la misma página no se pisan. */
  readonly nombre = `rol-cuenta-${++siguienteId}`;

  readonly opciones = computed<Opcion[]>(() =>
    this.roles().map(rol => {
      const contenido = contenidoDelRol(rol);
      return {
        rol,
        modulos: resumenModulos(contenido.modulos),
        acciones: contenido.acciones.join(', '),
        soloLectura: contenido.soloLectura,
      };
    }),
  );
}

/**
 * Los módulos en una línea. Si faltan pocos, se dice cuáles faltan: la lista
 * entera de Dirección son 29 nombres que no ayudan a elegir.
 */
export function resumenModulos(modulos: readonly string[]): string {
  if (modulos.length === 0) return 'ninguno';
  const faltan = MODULOS.map(modulo => modulo.nombre).filter(nombre => !modulos.includes(nombre));
  if (faltan.length === 0) return 'todos';
  if (faltan.length <= 3) return `todos menos ${faltan.join(', ')}`;
  return modulos.join(', ');
}
