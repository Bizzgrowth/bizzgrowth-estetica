import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { CabeceraPaginaComponent } from '../../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { RespuestasIaComponent } from '../../respuestas-ia/respuestas-ia.component';
import { IaEstado, type PermisosIa } from '../ia-estado.service';
import { ESTILOS_PESTANAS, pestanasSeccion, type PestanaSeccion } from './pestanas-seccion';
import { QueHizoIaComponent } from './que-hizo.component';

export type VistaQueHizo = 'turnos' | 'respuestas';

/**
 * Sección «Qué hizo la IA»: junta las trazas y las antiguas
 * «Respuestas de la IA» (`/panel/respuestas-ia`), que contaban lo mismo
 * desde dos lados.
 *
 * - «Turno por turno»: las trazas de una conversación y la ficha
 *   (`QueHizoIaComponent`).
 * - «Respuestas y correcciones»: la misma pantalla de
 *   siempre, con sus pestañas «Respuestas», «Correcciones pendientes» e
 *   «Informe mensual», marcar para corregir y atender
 *   la cola (`RespuestasIaComponent`). Todo con `ia:gestionar`.
 *
 * Cada pestaña sale solo con su permiso de siempre; la API exige lo mismo.
 */
@Component({
  selector: 'app-que-hizo-seccion-ia',
  standalone: true,
  imports: [CabeceraPaginaComponent, QueHizoIaComponent, RespuestasIaComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: ESTILOS_PESTANAS,
  template: `
    <app-cabecera-pagina
      titulo="Qué hizo la IA"
      descripcion="Lo que la IA contestó y por qué, para revisar sus respuestas y marcar las que hay que corregir."
    />
    @if (pestanas.visibles().length > 1) {
      <div class="sec-pestanas" role="tablist" aria-label="Qué hizo la IA" data-pestanas>
        @for (p of pestanas.visibles(); track p.clave) {
          <button
            type="button"
            role="tab"
            class="sec-pestana"
            [class.sec-pestana--activa]="pestanas.actual() === p.clave"
            [attr.aria-selected]="pestanas.actual() === p.clave"
            [attr.data-pestana]="p.clave"
            (click)="pestanas.elegir(p.clave)"
          >
            {{ p.titulo }}
          </button>
        }
      </div>
    }
    @switch (pestanas.actual()) {
      @case ('turnos') {
        <app-que-hizo-ia />
      }
      @case ('respuestas') {
        <app-respuestas-ia [enCategoria]="true" />
      }
    }
  `,
})
export class QueHizoSeccionIaComponent {
  private permisos = inject(IaEstado).permisos;

  readonly pestanas = pestanasSeccion<VistaQueHizo>(computed(() => pestanasQueHizo(this.permisos())));
}

/** Las pestañas de la sección; todas con el permiso del módulo. */
export function pestanasQueHizo(p: PermisosIa): PestanaSeccion<VistaQueHizo>[] {
  const lista: PestanaSeccion<VistaQueHizo>[] = [];
  if (p.gestionar) lista.push({ clave: 'turnos', titulo: 'Turno por turno' });
  if (p.gestionar) lista.push({ clave: 'respuestas', titulo: 'Respuestas y correcciones' });
  return lista;
}
