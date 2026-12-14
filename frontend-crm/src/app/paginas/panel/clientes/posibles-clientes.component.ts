import { Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import {
  AYUDA_POSIBLES_CLIENTES,
  type EstadoPosibleCliente,
  type ListaPosiblesClientes,
  type PosibleClienteVista,
} from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../core/shared/components/ayuda/ayuda.component';
import { ConfirmarDialogComponent } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { InterruptoresComponent } from '../../../core/shared/components/interruptores/interruptores.component';
import { BuscadorComponent, PaginacionComponent, listaPaginada } from '../../../core/shared/components/paginacion';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { recurso } from '../../../core/shared/datos/recurso';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { PosiblesClientesService } from '../../../core/shared/services/posibles-clientes.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { urlChatwoot } from '../../../core/shared/utilidades/chatwoot';
import { PasarClienteComponent, type DatosPasarCliente, type ResultadoPasarCliente } from '../leads/pasar-cliente.component';

/** Lo que se ve y quién: una regla para el panel y la API. Cada propuesta es un lead: Clientes y Leads. */
export function puedeVerPosibles(sesion: { puede(p: 'cliente:leer' | 'lead:leer'): boolean }): boolean {
  return sesion.puede('cliente:leer') && sesion.puede('lead:leer');
}

const PESTANAS: readonly { estado: EstadoPosibleCliente; nombre: string }[] = [
  { estado: 'propuesto', nombre: 'Por revisar' },
  { estado: 'convertido', nombre: 'Pasados a cliente' },
  { estado: 'descartado', nombre: 'Descartados' },
];

/**
 * «Clientes › Posibles clientes» (lista única fila 63). Personas que por lo escrito en Chatwoot parecen
 * clientes, con el motivo y la fecha (nunca el mensaje). **Nada se convierte solo:** «Pasar a cliente» abre el mismo
 * diálogo de la ficha del lead (qué pasará, con qué datos y qué falta) y usa la lógica única del CRM; «Descartar» la
 * quita de la lista para siempre.
 *
 * Se ve con Clientes y Leads (la asesora, solo los leads que tiene asignados: lo filtra la API); los botones, además,
 * con un rol que no sea de solo lectura (`puedeEscribir`). La API exige lo mismo.
 */
@Component({
  selector: 'app-posibles-clientes',
  standalone: true,
  imports: [MatButtonModule, AyudaComponent, BuscadorComponent, InterruptoresComponent, PaginacionComponent],
  template: `
    @if (visible()) {
    <section class="posibles" data-prueba="posibles-clientes" aria-labelledby="posibles-titulo">
      <header class="posibles__cabecera">
        <h2 class="posibles__titulo" id="posibles-titulo">
          Posibles clientes
          @if (lista()?.porRevisar) {
            <span class="crm-badge crm-badge--info" data-prueba="por-revisar">{{ lista()!.porRevisar }} por revisar</span>
          }
        </h2>
        <app-ayuda tema="los posibles clientes" [texto]="ayuda" />
      </header>

      <app-interruptores pantalla="clientes-posibles" titulo="Búsqueda automática" [ayuda]="null" (cambio)="lectura.recargar()" />

      <div class="posibles__pestanas" role="group" aria-label="Qué ver">
        @for (p of pestanas; track p.estado) {
          <button
            matButton
            type="button"
            [attr.aria-pressed]="estado() === p.estado"
            [class.activa]="estado() === p.estado"
            (click)="estado.set(p.estado); paginada.pagina.set(1)"
          >
            {{ p.nombre }}
          </button>
        }
      </div>

      @if (lectura.primeraCarga()) {
        <p class="posibles__nota">Cargando…</p>
      } @else if (items().length === 0) {
        <p class="posibles__nota" data-prueba="posibles-vacio">
          @if (estado() === 'propuesto') {
            {{ lista()?.busquedaEncendida === false ? 'La búsqueda automática de posibles clientes está apagada: por eso no aparece nadie aquí.' : 'No hay nadie por revisar. Cuando una conversación parezca de alguien que ya es cliente, aparece aquí para que la pases a cliente o la descartes.' }}
          } @else {
            Nadie todavía.
          }
        </p>
      } @else {
        <!-- QA #25: con 132 por revisar la pantalla medía 12 000 px. Buscador y páginas de 10. -->
        @if (items().length > paginada.porPagina) {
          <app-buscador class="posibles__buscar" placeholder="Nombre" [(valor)]="paginada.busqueda" data-prueba="buscar-posibles" />
        }
        @if (paginada.total() === 0) {
          <p class="posibles__nota" data-prueba="posibles-sin-resultados">Nadie coincide con la búsqueda.</p>
        }
        <ul class="posibles__lista">
          @for (p of paginada.visibles(); track p.id) {
            <li class="posible" data-prueba="posible">
              <div class="posible__datos">
                <strong>{{ p.nombre }}</strong>
                <ul class="posible__motivos">
                  @for (m of p.motivos; track m.senal) {
                    <li>
                      {{ m.texto }}
                      @if (enlace(m.conversacion); as url) {
                        <a [href]="url" target="_blank" rel="noopener" data-prueba="ver-conversacion">Ver la conversación</a>
                      }
                    </li>
                  }
                </ul>
                @if (p.resueltoEn) {
                  <span class="posible__resuelto">{{ p.estado === 'convertido' ? 'Pasó a cliente' : 'Descartado' }} · {{ p.resueltoPor || 'una persona' }}</span>
                }
              </div>
              @if (puedeActuar && p.estado === 'propuesto') {
                <div class="posible__acciones">
                  <button matButton="filled" type="button" data-accion="pasar" [disabled]="trabajando() === p.id" (click)="pasar(p)">Pasar a cliente</button>
                  <button matButton type="button" data-accion="descartar" [disabled]="trabajando() === p.id" (click)="descartar(p)">Descartar</button>
                </div>
              }
            </li>
          }
        </ul>
        <app-paginacion
          class="posibles__paginas"
          nombre="personas"
          etiqueta="Páginas de posibles clientes"
          [total]="paginada.total()"
          [porPagina]="paginada.porPagina"
          [(pagina)]="paginada.pagina"
        />
      }
    </section>
    }
  `,
  styles: [
    `
      .posibles {
        background: var(--crm-superficie);
        border: 1px solid var(--crm-borde);
        border-radius: var(--crm-radio-l);
        padding: var(--crm-e4);
        margin-bottom: var(--crm-e4);
        display: flex;
        flex-direction: column;
        gap: var(--crm-e3);
      }
      .posibles__cabecera {
        display: flex;
        align-items: center;
        gap: var(--crm-e2);
      }
      .posibles__titulo {
        margin: 0;
        font-size: 1.05rem;
        display: flex;
        align-items: center;
        gap: var(--crm-e2);
      }
      .posibles__pestanas {
        display: flex;
        flex-wrap: wrap;
        gap: var(--crm-e2);
      }
      .posibles__pestanas .activa {
        background: var(--crm-acento-tenue);
      }
      .posibles__nota {
        margin: 0;
        color: var(--crm-texto-suave);
      }
      .posibles__lista {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: var(--crm-e3);
      }
      .posible {
        display: flex;
        flex-wrap: wrap;
        justify-content: space-between;
        gap: var(--crm-e3);
        padding: var(--crm-e3);
        border: 1px solid var(--crm-borde);
        border-radius: var(--crm-radio-m);
      }
      .posible__motivos {
        margin: var(--crm-e1) 0 0;
        padding-left: 1.1rem;
        font-size: 0.875rem;
      }
      .posible__motivos a {
        margin-left: var(--crm-e2);
      }
      .posible__resuelto {
        font-size: 0.8125rem;
        color: var(--crm-texto-suave);
      }
      .posible__acciones {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--crm-e2);
      }
      .posible__datos {
        flex: 1 1 18rem;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .posibles__buscar {
        max-width: 24rem;
      }
      .posibles__paginas {
        border-radius: var(--crm-radio-m);
        overflow: hidden;
      }
    `,
  ],
})
export class PosiblesClientesComponent {
  private servicio = inject(PosiblesClientesService);
  private dialogo = inject(MatDialog);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private almacen = inject(AlmacenDatos);

  readonly ayuda = AYUDA_POSIBLES_CLIENTES;
  readonly pestanas = PESTANAS;
  /** Pasar y descartar: Clientes y Leads, y un rol que no sea de solo lectura (la API exige lo mismo). */
  readonly puedeActuar = puedeEscribir(this.sesion, 'cliente:leer') && puedeEscribir(this.sesion, 'lead:leer');
  readonly estado = signal<EstadoPosibleCliente>('propuesto');
  readonly trabajando = signal<string | null>(null);

  readonly lectura = recurso(
    () => `clientes:posibles:${this.estado()}`,
    () => this.servicio.listar(this.estado()),
    { cuando: () => puedeVerPosibles(this.sesion) },
  );
  readonly lista = computed<ListaPosiblesClientes | null>(() => this.lectura.datos() ?? null);
  readonly items = computed<PosibleClienteVista[]>(() => this.lista()?.items ?? []);
  /**
   * Con la búsqueda automática apagada y nadie por revisar, la caja no se pinta: solo decía «está apagada» y ocupaba
   * lo alto de Clientes. Mientras carga tampoco (no aparece y desaparece).
   */
  readonly visible = computed(() => {
    const lista = this.lista();
    if (!lista) return false;
    return lista.busquedaEncendida || lista.porRevisar > 0;
  });
  /** QA #25: la lista compartida del panel, de 10 en 10 (va encima de la tabla de clientes). */
  readonly paginada = listaPaginada(() => this.items(), p => p.nombre, 10);

  /** Enlace a la conversación en Chatwoot, o `null` si no se puede armar. */
  enlace(conversacion: number): string | null {
    const base = urlChatwoot();
    const cuenta = this.lista()?.cuentaChatwoot;
    if (!base || !cuenta) return null;
    return `${base}/app/accounts/${cuenta}/conversations/${conversacion}`;
  }

  /** El diálogo de siempre (qué pasará, con qué datos y qué falta), confirmando por la propuesta. */
  pasar(p: PosibleClienteVista): void {
    this.dialogo
      .open<PasarClienteComponent, DatosPasarCliente, ResultadoPasarCliente>(PasarClienteComponent, {
        data: { lead: { id: p.leadId, nombre: p.nombre }, pasar: () => this.servicio.pasar(p.id), sinCompletar: true },
        width: '34rem',
        maxWidth: '96vw',
        autoFocus: 'dialog',
      })
      .afterClosed()
      .subscribe(resultado => {
        if (resultado && resultado !== 'convertir') this.almacen.invalidar('clientes');
      });
  }

  descartar(p: PosibleClienteVista): void {
    this.dialogo
      .open(ConfirmarDialogComponent, {
        data: {
          titulo: 'Descartar',
          mensaje: 'Sale de la lista y no vuelve a proponerse; no se puede deshacer. Sigue como lead, con sus conversaciones.',
          detalle: p.nombre,
          textoConfirmar: 'Descartar',
          destructivo: true,
        },
        width: '28rem',
        maxWidth: '96vw',
      })
      .afterClosed()
      .subscribe(confirmado => {
        if (!confirmado) return;
        this.trabajando.set(p.id);
        this.servicio.descartar(p.id).subscribe({
          next: () => {
            this.trabajando.set(null);
            this.notificador.exito('Listo: se descartó.');
            this.almacen.invalidar('clientes');
          },
          error: (error: unknown) => {
            this.trabajando.set(null);
            this.notificador.error(error);
          },
        });
      });
  }
}
