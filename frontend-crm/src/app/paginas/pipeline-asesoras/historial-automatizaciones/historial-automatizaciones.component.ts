import { ChangeDetectionStrategy, Component, OnInit, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import type { EventoHistorialVista, TipoPersonaPipeline } from '@bizzgrowth-crm/contratos';
import { IconoComponent, type NombreIcono } from '../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { fechaHoraNegocio } from '../../../core/shared/utilidades/formato';
import { AutomatizacionesService } from '../automatizaciones.service';

const ICONO: Readonly<Record<EventoHistorialVista['tipo'], NombreIcono>> = { movimiento: 'pipeline', regla: 'ajustes', accion_etapa: 'adelante', whatsapp: 'conversaciones' };
const ESTADO: Readonly<Record<EventoHistorialVista['estado'], string>> = { hecha: '', pendiente: 'Pendiente', omitida: 'No se hizo', fallida: 'Falló' };

/**
 * «Por qué está aquí», en la ficha de un lead o cliente: sus cambios de etapa (quién o qué regla la movió) y lo que
 * le hicieron las reglas y las acciones al llegar a una etapa, en palabras y de lo más reciente a lo más antiguo. Lee
 * `GET pipeline-asesoras/automatizaciones/historial` (`pipeline:leer`). Se pliega para no alargar la ficha.
 */
@Component({
  selector: 'app-historial-automatizaciones',
  standalone: true,
  imports: [MatButtonModule, IconoComponent],
  template: `
    <details class="ha" data-prueba="historial-automatizaciones" (toggle)="abrir($event)">
      <summary class="ha__resumen">Por qué está aquí</summary>
      @if (fallo(); as mensaje) {
        <p class="ha__nota" role="alert">{{ mensaje }} <button matButton type="button" (click)="cargar()">Reintentar</button></p>
      } @else if (eventos() === null) {
        <p class="ha__nota" role="status">Cargando…</p>
      } @else if (eventos()!.length === 0) {
        <p class="ha__nota" data-prueba="historial-vacio">Sin movimientos ni automatizaciones con esta persona.</p>
      } @else {
        <ol class="ha__lista">
          @for (e of eventos(); track $index) {
            <li class="ha__evento" data-prueba="evento" [attr.data-tipo]="e.tipo" [attr.data-estado]="e.estado">
              <app-icono class="ha__icono" [nombre]="icono[e.tipo]" [tamanoIcono]="16" />
              <div class="ha__texto">
                <span class="ha__titulo">{{ e.titulo }}</span>
                <span class="ha__detalle">
                  @if (estado[e.estado]) {
                    <strong>{{ estado[e.estado] }}:</strong>
                  }
                  {{ e.detalle }}
                </span>
                <time class="ha__fecha crm-cifra" [attr.datetime]="e.en">{{ fecha(e.en) }}</time>
              </div>
            </li>
          }
        </ol>
      }
    </details>
  `,
  styles: `
    .ha {
      margin-top: var(--crm-e3);
    }
    .ha__resumen {
      display: flex;
      align-items: center;
      min-height: var(--crm-control-alto);
      cursor: pointer;
      font-size: 0.875rem;
      font-weight: 600;
      color: var(--crm-acento-fuerte);
    }
    .ha__nota {
      margin: var(--crm-e2) 0 0;
      font-size: 0.875rem;
      color: var(--crm-texto-suave);
    }
    .ha__lista {
      display: flex;
      flex-direction: column;
      gap: var(--crm-e3);
      margin: var(--crm-e2) 0 0;
      padding: 0;
      list-style: none;
    }
    .ha__evento {
      display: flex;
      align-items: flex-start;
      gap: var(--crm-e2);
    }
    .ha__icono {
      flex: none;
      margin-top: 0.125rem;
      color: var(--crm-acento);
    }
    .ha__evento[data-estado='omitida'] .ha__icono,
    .ha__evento[data-estado='fallida'] .ha__icono {
      color: var(--crm-aviso);
    }
    .ha__texto {
      display: flex;
      flex-direction: column;
      gap: 0.125rem;
      min-width: 0;
    }
    .ha__titulo {
      font-size: 0.875rem;
      font-weight: 600;
      color: var(--crm-texto-titulo);
      overflow-wrap: anywhere;
    }
    .ha__detalle {
      font-size: 0.875rem;
      color: var(--crm-texto);
      overflow-wrap: anywhere;
    }
    .ha__fecha {
      font-size: 0.75rem;
      color: var(--crm-texto-suave);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HistorialAutomatizacionesComponent implements OnInit {
  private servicio = inject(AutomatizacionesService);

  readonly tipo = input.required<TipoPersonaPipeline>();
  readonly personaId = input.required<string>();
  /** Abierto desde el principio (si no, se carga al abrirlo). */
  readonly abierto = input(false);

  readonly icono = ICONO;
  readonly estado = ESTADO;
  readonly eventos = signal<EventoHistorialVista[] | null>(null);
  readonly fallo = signal<string | null>(null);
  private pedido = false;

  ngOnInit(): void {
    if (this.abierto()) this.cargar();
  }

  abrir(evento: Event): void {
    if ((evento.target as HTMLDetailsElement).open && !this.pedido) this.cargar();
  }

  cargar(): void {
    this.pedido = true;
    this.fallo.set(null);
    this.servicio.historial(this.tipo(), this.personaId()).subscribe({
      next: h => this.eventos.set(h.eventos),
      error: (error: unknown) => {
        this.pedido = false;
        this.fallo.set(esErrorApi(error) ? error.mensaje : 'No pudimos cargar el historial.');
      },
    });
  }

  fecha(iso: string): string {
    return fechaHoraNegocio(iso);
  }
}
