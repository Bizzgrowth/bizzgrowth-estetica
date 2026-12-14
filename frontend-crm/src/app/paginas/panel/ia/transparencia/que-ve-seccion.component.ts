import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { CabeceraPaginaComponent } from '../../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { ChatwootPromptIaComponent } from '../../../chatwoot-prompt-ia/chatwoot-prompt-ia.component';
import { IaEstado, type PermisosIa } from '../ia-estado.service';
import { ESTILOS_PESTANAS, pestanasSeccion, type PestanaSeccion } from './pestanas-seccion';
import { QueVeIaComponent } from './que-ve.component';

export type VistaQueVe = 'configuracion' | 'prompt';

/**
 * Sección «Qué ve la IA»: junta lo que antes eran dos
 * pantallas que mostraban lo mismo, lo que recibe el agente.
 *
 * - «Con lo configurado aquí»: la vista previa que arma el agente
 *   con la configuración de esta categoría, cada parte con la sección de la
 *   que sale (`QueVeIaComponent`).
 * - «Prompt en uso»: el antiguo «Prompt de la IA»
 *   (`/panel/prompt-ia`), la misma pantalla de solo lectura con el prompt del
 *   código, el SHA, el cerebro y los interruptores (`ChatwootPromptIaComponent`).
 *
 * Cada pestaña sale solo con su permiso de siempre; la API exige lo mismo.
 */
@Component({
  selector: 'app-que-ve-seccion-ia',
  standalone: true,
  imports: [CabeceraPaginaComponent, QueVeIaComponent, ChatwootPromptIaComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: ESTILOS_PESTANAS,
  template: `
    <app-cabecera-pagina
      titulo="Qué ve la IA"
      descripcion="Lo que la IA lee antes de contestar, para comprobar que tiene la información correcta. Aquí no se cambia nada."
    />
    @if (pestanas.visibles().length > 1) {
      <div class="sec-pestanas" role="tablist" aria-label="Qué ve la IA" data-pestanas>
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
      @case ('configuracion') {
        <app-que-ve-ia />
      }
      @case ('prompt') {
        <p class="sec-nota" data-nota-prompt>
          Las instrucciones que usa la IA, armadas con lo publicado. Cada bloque dice de dónde sale y en qué sección se cambia.
          Las protecciones y la estructura son fijas.
          @if (pestanas.visibles().length > 1) {
            Para ver cómo quedaría con el borrador, usa «Con lo configurado aquí».
          }
        </p>
        <app-chatwoot-prompt-ia [enPanel]="true" />
      }
    }
  `,
})
export class QueVeSeccionIaComponent {
  private permisos = inject(IaEstado).permisos;

  readonly pestanas = pestanasSeccion<VistaQueVe>(computed(() => pestanasQueVe(this.permisos())));
}

/** Las pestañas de la sección; todas con el permiso del módulo. */
export function pestanasQueVe(p: PermisosIa): PestanaSeccion<VistaQueVe>[] {
  const lista: PestanaSeccion<VistaQueVe>[] = [];
  if (p.gestionar) lista.push({ clave: 'configuracion', titulo: 'Con lo configurado aquí' });
  if (p.gestionar) lista.push({ clave: 'prompt', titulo: 'Instrucciones en uso' });
  return lista;
}
