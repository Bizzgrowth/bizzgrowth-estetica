import { ChangeDetectionStrategy, Component, Input, inject } from '@angular/core';
import { Router } from '@angular/router';
import { puedeAbrirSegun } from '../../pipes/puede-abrir.pipe';
import { SesionService } from '../../services/sesion.service';

/** Un enlace al módulo parecido («Ir a «Campañas»»). */
export interface EnlaceCabecera {
  texto: string;
  ruta: string;
}

/**
 * Cabecera de sección: título, explicación de una línea y acciones a la
 * derecha. Todas las pantallas del panel abren igual, para que el usuario
 * siempre encuentre la acción principal en el mismo sitio.
 *
 * dos líneas opcionales debajo, para que se entienda en
 * diez segundos qué hace el módulo frente al parecido:
 * - `diferencia` + `enlaces`: en qué se diferencia del módulo con el que se
 *   confunde, con enlace a él;
 * - `usoIa`: «Cómo lo usa la IA», en una línea;
 * - `pasos`: «Cómo se usa», de 3 a 5 pasos.
 *
 * Las tres líneas de ayuda van juntas en un desplegable corto («¿Cómo se usa?»), cerrado por defecto: la
 * página abre con el título, la descripción y la acción principal, no con un bloque de texto.
 */
@Component({
  selector: 'app-cabecera-pagina',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="cabecera-pagina">
      <div class="cabecera-pagina__texto">
        <h1 class="cabecera-pagina__titulo">{{ titulo }}</h1>
        @if (descripcion) {
          <p class="cabecera-pagina__descripcion">{{ descripcion }}</p>
        }
        @if (diferencia || pasos.length || usoIa) {
          <!-- Ayuda corta y plegada: la página abre con el título y la lista, no con un bloque de texto. -->
          <details class="cabecera-pagina__ayuda" data-prueba="cabecera-ayuda">
            <summary class="cabecera-pagina__ayuda-resumen">¿Cómo se usa?</summary>
            @if (diferencia) {
              <p class="cabecera-pagina__nota" data-prueba="cabecera-diferencia">
                {{ diferencia }}
                @for (enlace of enlacesVisibles(); track enlace.ruta; let ultimo = $last) {
                  <a class="cabecera-pagina__enlace" [href]="enlace.ruta" (click)="ir($event, enlace.ruta)">{{ enlace.texto }}</a>{{ ultimo ? '' : ' · ' }}
                }
              </p>
            }
            @if (pasos.length) {
              <div class="cabecera-pagina__pasos" data-prueba="cabecera-pasos">
                <p class="cabecera-pagina__pasos-titulo">Cómo se usa</p>
                <ol class="cabecera-pagina__pasos-lista">
                  @for (paso of pasos; track paso) {
                    <li>{{ paso }}</li>
                  }
                </ol>
              </div>
            }
            @if (usoIa) {
              <p class="cabecera-pagina__nota cabecera-pagina__nota--ia" data-prueba="cabecera-uso-ia">
                <strong>Cómo lo usa la IA:</strong> {{ usoIa }}
              </p>
            }
          </details>
        }
      </div>
      <div class="cabecera-pagina__acciones">
        <ng-content />
      </div>
    </div>
  `,
  styles: [
    `
      .cabecera-pagina {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: var(--crm-e4);
        flex-wrap: wrap;
        margin-bottom: var(--crm-e5);
      }
      .cabecera-pagina__texto {
        min-width: 0;
      }
      .cabecera-pagina__titulo {
        margin: 0;
        font-size: 1.625rem;
        font-weight: 700;
        line-height: 1.2;
        letter-spacing: -0.02em;
        color: var(--crm-texto-titulo);
      }
      .cabecera-pagina__descripcion {
        margin: var(--crm-e1) 0 0;
        font-size: 0.875rem;
        line-height: 1.5;
        color: var(--crm-texto-tenue);
        max-width: 46rem;
      }
      .cabecera-pagina__nota {
        margin: var(--crm-e1) 0 0;
        font-size: 0.8125rem;
        line-height: 1.5;
        color: var(--crm-texto-suave);
        max-width: 46rem;
      }
      .cabecera-pagina__nota--ia {
        color: var(--crm-texto);
      }
      .cabecera-pagina__enlace {
        font-weight: 600;
        white-space: nowrap;
      }
      .cabecera-pagina__ayuda {
        margin-top: var(--crm-e2);
        max-width: 46rem;
      }
      .cabecera-pagina__ayuda-resumen {
        cursor: pointer;
        width: fit-content;
        font-size: 0.8125rem;
        font-weight: 600;
        color: var(--crm-acento);
      }
      .cabecera-pagina__pasos {
        margin: var(--crm-e3) 0 0;
        padding: var(--crm-e2) var(--crm-e3);
        border-radius: var(--crm-radio-m);
        background: var(--crm-superficie-tenue);
        border: 1px solid var(--crm-borde, transparent);
        max-width: 46rem;
      }
      .cabecera-pagina__pasos-titulo {
        margin: 0;
        font-size: 0.8125rem;
        font-weight: 700;
        color: var(--crm-texto);
      }
      .cabecera-pagina__pasos-lista {
        margin: var(--crm-e1) 0 0;
        padding-left: 1.25rem;
        font-size: 0.8125rem;
        line-height: 1.5;
        color: var(--crm-texto);
      }
      .cabecera-pagina__acciones {
        display: flex;
        align-items: center;
        gap: var(--crm-e2);
        flex-wrap: wrap;
      }
    `,
  ],
})
export class CabeceraPaginaComponent {
  @Input({ required: true }) titulo = '';
  @Input() descripcion = '';
  /** En qué se diferencia del módulo parecido (una línea). */
  @Input() diferencia = '';
  /** Enlaces a los módulos parecidos, al final de `diferencia`. */
  @Input() enlaces: readonly EnlaceCabecera[] = [];
  /** Qué hace la IA con lo de este módulo (una línea, sin «Cómo lo usa la IA:»). */
  @Input() usoIa = '';
  /** «Cómo se usa»: de 3 a 4 pasos cortos, a la vista. */
  @Input() pasos: readonly string[] = [];

  private readonly router = inject(Router, { optional: true });
  private readonly sesion = inject(SesionService, { optional: true });

  /** Solo los enlaces a módulos que la persona abre (`puedeAbrirRuta`); los demás no se enseñan. */
  enlacesVisibles(): readonly EnlaceCabecera[] {
    return this.enlaces.filter(enlace => puedeAbrirSegun(this.sesion, enlace.ruta));
  }

  /** Navega dentro del CRM; con Ctrl, Cmd o clic central, deja que el navegador abra otra pestaña. */
  ir(evento: MouseEvent, ruta: string): void {
    if (!this.router || evento.ctrlKey || evento.metaKey || evento.shiftKey || evento.button !== 0) return;
    evento.preventDefault();
    void this.router.navigateByUrl(ruta);
  }
}
