import { ChangeDetectionStrategy, Component, effect, inject, input, signal, untracked } from '@angular/core';
import { type BeneficiarioIa, type FichaIa } from '@bizzgrowth-crm/contratos';
import { esErrorApi } from '../../../../core/shared/services/api.service';
import { IaApi } from '../ia-api';
import { fichaDesdeApi, type FilaFicha } from './que-hizo.component';

/** Una beneficiario con su ficha. */
export interface VistaParaQuien {
  beneficiario: BeneficiarioIa;
  ficha: FichaIa | null;
  filas: FilaFicha[];
  error: string | null;
}

/**
 * «Para quién es la cita» en «Qué hizo la IA»: la ficha de cada beneficiario de la conversación.
 * El backend solo devuelve las de quien escribe con el permiso que se tiene (lead:leer o cliente:leer).
 */
@Component({
  selector: 'app-para-quien-ia',
  standalone: true,
  imports: [],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './transparencia-ia.scss',
  template: `
    @for (v of vistas(); track v.beneficiario.id) {
      <section class="crm-tarjeta ia-tarjeta" [attr.aria-label]="'Para quién es la cita: ' + v.beneficiario.relacion" [attr.data-beneficiario]="v.beneficiario.id">
        <h2 class="ia-tarjeta__titulo">Para quién es la cita: {{ v.beneficiario.relacion }} de quien escribe</h2>
        @if (v.error) {
          <p class="campo__error" role="alert">{{ v.error }}</p>
        }
        <ul class="ia-lista">
          @for (f of v.filas; track f.campo) {
            <li class="ia-fila" [attr.data-campo-beneficiario]="f.campo" [attr.data-estado]="f.estado">
              <span class="ia-fila__cuerpo">
                <span class="ia-fila__titulo">
                  {{ f.nombre }}
                  <span class="ia-chip" [class.ia-chip--exito]="f.estado === 'tiene'" [class.ia-chip--aviso]="f.estado === 'falta'" [class.ia-chip--error]="f.estado === 'no_valido'">{{ estado(f.estado) }}</span>
                </span>
                @if (f.valor) {
                  <span class="ia-fila__resumen">{{ f.valor }}</span>
                }
                @if (f.mensaje) {
                  <span class="ia-fila__resumen ia-fila__resumen--libre">{{ f.mensaje }}</span>
                }
              </span>
            </li>
          }
        </ul>
      </section>
    }
  `,
})
export class ParaQuienIaComponent {
  private api = inject(IaApi);

  readonly conversacion = input.required<string>();
  /** Los nombres de los «Datos para agendar» publicados (los mismos de la ficha del cliente). */
  readonly campos = input<{ clave: string; nombre: string }[]>([]);
  readonly vistas = signal<VistaParaQuien[]>([]);

  constructor() {
    effect(() => {
      const conversacion = this.conversacion();
      untracked(() => this.cargar(conversacion));
    });
  }

  private cargar(conversacion: string): void {
    this.vistas.set([]);
    this.api.beneficiarios(conversacion).subscribe({
      next: ({ beneficiarios }) => {
        this.vistas.set(beneficiarios.map(beneficiario => ({ beneficiario, ficha: null, filas: [], error: null })));
        for (const b of beneficiarios) {
          this.api.ficha('beneficiario', b.id).subscribe({
            next: ficha => this.poner(b.id, ficha, null),
            error: (e: unknown) => this.poner(b.id, null, esErrorApi(e) ? e.mensaje : 'No pudimos cargar su ficha. Vuelve a intentarlo en un momento.'),
          });
        }
      },
      // Sin beneficiarios (o sin permiso) no se muestra nada: es lo de siempre, la cita es para quien escribe.
      error: () => this.vistas.set([]),
    });
  }

  private poner(id: string, ficha: FichaIa | null, error: string | null): void {
    this.vistas.update(lista =>
      lista.map(v =>
        v.beneficiario.id !== id
          ? v
          : {
              ...v,
              ficha,
              error,
              filas: ficha ? fichaDesdeApi({ ...ficha, faltan: { apartar: ficha.faltan.apartar, traspaso: [] } }, this.campos()) : [],
            },
      ),
    );
  }

  estado(e: FilaFicha['estado']): string {
    return e === 'tiene' ? 'Lo tiene' : e === 'falta' ? 'Falta' : 'No válido';
  }
}
