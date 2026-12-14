import { Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import type { ProfesionalVista, FilaMatrizRouting } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { AgendaService } from '../../../core/shared/services/agenda.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ServiciosService } from '../../../core/shared/services/servicios.service';
import { RoutingService } from '../../../core/shared/services/routing.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';

type Asignado = FilaMatrizRouting['profesionales'][number];

/**
 * «Quién lo atiende», en la ficha de un servicio: los profesionales que lo hacen, en orden. La agenda de la IA
 * busca cupo en la agenda de cada uno en ese orden; sin ninguno, usa la agenda de asesorías de la IA. Es el único
 * lugar donde se cambia (la misma lista que enseña «Agenda › Profesionales»). Con `routing:leer` se agrega, se quita y
 * se reordena; cada cambio se guarda al instante y se puede deshacer volviendo a agregar. Sin él, solo se ve.
 */
@Component({
  selector: 'app-profesionales-servicio',
  standalone: true,
  imports: [FormsModule, MatButtonModule, IconoComponent, SELECTOR_CRM],
  template: `
    <section class="profesionales" aria-labelledby="profesionales-titulo" data-profesionales-servicio>
      <h3 id="profesionales-titulo" class="profesionales__titulo">Quién lo atiende</h3>
      @if (cargando()) {
        <p class="nota" data-prueba="cargando">Cargando…</p>
      } @else if (fallo()) {
        <p class="error" data-prueba="fallo">No pudimos cargar quién lo atiende.</p>
        <button matButton type="button" (click)="cargar()">Reintentar</button>
      } @else {
        @if (lista().length === 0) {
          <p class="nota" data-prueba="vacio">Usa la agenda de asesorías de la IA.</p>
        } @else {
          <ol class="profesionales__lista" data-prueba="lista">
            @for (e of lista(); track e.profesionalId; let i = $index, ultimo = $last) {
              <li class="profesionales__fila" [attr.data-profesional]="e.profesionalId">
                <span class="profesionales__orden crm-cifra" aria-hidden="true">{{ i + 1 }}</span>
                <span class="profesionales__nombre">{{ e.nombre }}</span>
                @if (puedeCambiar) {
                  <span class="profesionales__acciones">
                    <button type="button" class="mini" [disabled]="guardando() || i === 0" (click)="mover(i, -1)" [attr.aria-label]="'Subir a ' + e.nombre" data-prueba="subir">↑</button>
                    <button type="button" class="mini" [disabled]="guardando() || ultimo" (click)="mover(i, 1)" [attr.aria-label]="'Bajar a ' + e.nombre" data-prueba="bajar">↓</button>
                    <button type="button" class="mini mini--quitar" [disabled]="guardando()" (click)="quitar(e.profesionalId)" [attr.aria-label]="'Quitar a ' + e.nombre" data-prueba="quitar">
                      <app-icono nombre="cerrar" [tamanoIcono]="14" />
                    </button>
                  </span>
                }
              </li>
            }
          </ol>
          <p class="nota">La IA busca cupo en este orden. Cada cambio se guarda al momento.</p>
        }
        @if (puedeCambiar && disponibles().length > 0) {
          <div class="campo">
            <label class="campo__etiqueta" for="profesionales-agregar">Agregar un profesional</label>
            <app-selector
              id="profesionales-agregar"
              name="agregar"
              placeholder="Elige a quién"
              [ngModel]="elegido()"
              (ngModelChange)="agregar($event)"
              [disabled]="guardando()"
              data-prueba="agregar"
            >
              @for (e of disponibles(); track e.id) {
                <app-opcion [value]="e.id">{{ e.nombreVisible }}</app-opcion>
              }
            </app-selector>
          </div>
        }
      }
    </section>
  `,
  styles: `
    .profesionales { display: grid; gap: var(--crm-e3); }
    .profesionales__titulo { margin: 0; font-size: 0.9375rem; font-weight: 700; color: var(--crm-texto); }
    .profesionales__lista { display: grid; gap: var(--crm-e2); margin: 0; padding: 0; list-style: none; }
    .profesionales__fila {
      display: flex; align-items: center; gap: var(--crm-e3); min-width: 0;
      padding: var(--crm-e2) var(--crm-e3); border: 0.0625rem solid var(--crm-borde-suave); border-radius: var(--crm-radio-m);
    }
    .profesionales__orden {
      flex: none; display: inline-grid; place-items: center; width: 1.5rem; height: 1.5rem; border-radius: 50%;
      background: var(--crm-acento-suave); color: var(--crm-acento-fuerte); font-size: 0.8125rem; font-weight: 700;
    }
    .profesionales__nombre { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; color: var(--crm-texto); }
    .profesionales__acciones { display: inline-flex; flex: none; gap: var(--crm-e1); }
    .mini {
      display: inline-grid; place-items: center; min-width: 2rem; height: 2rem; padding: 0;
      border: 0.0625rem solid var(--crm-borde-suave); border-radius: var(--crm-radio-s);
      background: var(--crm-superficie); color: var(--crm-texto); font: inherit; cursor: pointer;
    }
    .mini:disabled { opacity: 0.4; cursor: default; }
    .mini--quitar { color: var(--crm-error); }
    .campo { display: grid; gap: var(--crm-e1); max-width: 24rem; }
    .campo__etiqueta { font-size: 0.8125rem; font-weight: 600; }
    .nota { margin: 0; font-size: 0.8125rem; color: var(--crm-texto-suave); }
    .error { margin: 0; color: var(--crm-error); }
  `,
})
export class ProfesionalesServicioComponent implements OnInit {
  private servicios = inject(ServiciosService);
  private agenda = inject(AgendaService);
  private routing = inject(RoutingService);
  private notificador = inject(NotificadorService);
  private almacen = inject(AlmacenDatos);
  private sesion = inject(SesionService);

  readonly servicioId = input.required<string>();

  readonly lista = signal<Asignado[]>([]);
  readonly todos = signal<ProfesionalVista[]>([]);
  readonly cargando = signal(true);
  readonly fallo = signal(false);
  readonly guardando = signal(false);
  /** Lo elegido en «Agregar», que vuelve a vacío al guardar. */
  readonly elegido = signal('');
  /** Quien tiene el permiso que exige su API (`routing:leer`) agrega, quita y ordena. */
  readonly puedeCambiar = puedeEscribir(this.sesion, 'routing:leer');

  /** Los profesionales que aún no lo atienden, para «Agregar». */
  readonly disponibles = computed(() => {
    const ya = new Set(this.lista().map(e => e.profesionalId));
    return this.todos().filter(e => !ya.has(e.id));
  });

  ngOnInit(): void {
    this.cargar();
  }

  cargar(): void {
    this.cargando.set(true);
    this.fallo.set(false);
    this.servicios.profesionales(this.servicioId()).subscribe({
      next: fila => {
        this.lista.set(fila.profesionales);
        this.cargando.set(false);
      },
      error: () => {
        this.cargando.set(false);
        this.fallo.set(true);
      },
    });
    if (this.puedeCambiar) this.agenda.profesionales().subscribe({ next: r => this.todos.set(r.items), error: () => this.todos.set([]) });
  }

  agregar(id: string): void {
    if (!id) return;
    this.elegido.set(id);
    this.guardar([...this.lista().map(e => e.profesionalId), id]);
  }

  quitar(id: string): void {
    this.guardar(this.lista().map(e => e.profesionalId).filter(x => x !== id));
  }

  mover(indice: number, paso: -1 | 1): void {
    const ids = this.lista().map(e => e.profesionalId);
    const destino = indice + paso;
    if (destino < 0 || destino >= ids.length) return;
    [ids[indice], ids[destino]] = [ids[destino]!, ids[indice]!];
    this.guardar(ids);
  }

  /** Guarda el orden completo; el servidor devuelve la tabla y de ahí se toma la fila de este servicio. */
  private guardar(ids: string[]): void {
    this.guardando.set(true);
    this.routing.asignar(this.servicioId(), ids).subscribe({
      next: r => {
        const fila = r.items.find(f => f.servicioId === this.servicioId());
        if (fila) this.lista.set(fila.profesionales);
        this.guardando.set(false);
        this.elegido.set('');
        this.notificador.exito('Guardado.');
        // La agenda de la IA y la lista de profesionales leen lo mismo.
        this.almacen.invalidar('agenda', 'servicios');
      },
      error: (e: unknown) => {
        this.guardando.set(false);
        this.elegido.set('');
        this.notificador.error(e);
      },
    });
  }
}
