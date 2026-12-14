import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import type { OrdenConSaldo } from '@bizzgrowth-crm/contratos';
import { ConfirmarDialogComponent, type DatosConfirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { PagosService, type PagoVista } from '../../../core/shared/services/pagos.service';
import { pesos } from '../../../core/shared/utilidades/formato';

export interface DatosUnirOrden {
  pago: PagoVista;
  cliente: string;
}

/** Qué le pasa al saldo de la orden con este pago, en una frase. Pura. */
export function efectoEnSaldo(orden: OrdenConSaldo, pago: Pick<PagoVista, 'montoCop' | 'estado' | 'ordenId'>): string {
  // Si el pago ya está unido a esta orden y validado, su monto ya está descontado del saldo.
  const yaCuenta = pago.ordenId === orden.id && pago.estado === 'validado_humano';
  const antes = yaCuenta ? orden.saldoCop + pago.montoCop : orden.saldoCop;
  const despues = antes - pago.montoCop;
  const cuando = pago.estado === 'validado_humano' ? 'Al guardar' : 'Cuando se valide';
  if (despues >= 0) return `${cuando}, el saldo de la orden N.º ${orden.numero} pasa de ${pesos(antes)} a ${pesos(despues)}.`;
  return `${cuando}, la orden N.º ${orden.numero} queda pagada y sobran ${pesos(-despues)} a favor del cliente.`;
}

/**
 * «Abonar a una orden»: une un cobro a una orden emitida de la misma cliente, la cambia o la quita. Antes de guardar
 * dice qué le pasa al saldo de la orden. Quitarla pide una confirmación aparte, encima de este diálogo.
 */
@Component({
  selector: 'app-unir-orden',
  standalone: true,
  imports: [MatDialogModule, MatButtonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title>{{ datos.pago.ordenId ? 'Orden del pago' : 'Abonar a una orden' }}</h2>
    <mat-dialog-content>
      <p class="unir__pago">{{ datos.cliente }} · <strong>{{ monto(datos.pago.montoCop) }}</strong> · {{ datos.pago.concepto }}</p>
      @if (cargando()) {
        <p class="unir__suave">Buscando las órdenes del cliente…</p>
      } @else if (!ordenes().length) {
        <p class="unir__suave" data-sin-ordenes>Este cliente no tiene órdenes emitidas. Emite su orden en «Órdenes» y vuelve aquí.</p>
      } @else {
        <fieldset class="unir__opciones">
          <legend class="unir__leyenda">Elige la orden</legend>
          @for (o of ordenes(); track o.id) {
            <label class="unir__opcion" [class.unir__opcion--elegida]="elegida() === o.id" [attr.data-opcion-orden]="o.id">
              <input type="radio" name="unir-orden" [checked]="elegida() === o.id" (change)="elegida.set(o.id)" />
              <span class="unir__numero">Orden N.º {{ o.numero }}</span>
              <span class="unir__cifras">Total {{ monto(o.totalCop) }} · pagado {{ monto(o.pagadoCop) }} · saldo <strong>{{ monto(o.saldoCop) }}</strong></span>
            </label>
          }
        </fieldset>
        @if (ordenElegida(); as o) {
          <p class="unir__efecto" role="status" data-efecto>{{ efecto(o) }}</p>
        }
      }
    </mat-dialog-content>
    <mat-dialog-actions class="unir__acciones">
      @if (datos.pago.ordenId) {
        <button matButton type="button" class="unir__quitar" (click)="quitar()" [disabled]="guardando()" data-quitar-orden>Quitar de la orden</button>
      }
      <span class="unir__espacio"></span>
      <button matButton type="button" mat-dialog-close>Cancelar</button>
      <button
        matButton="filled"
        type="button"
        [disabled]="guardando() || !elegida() || elegida() === datos.pago.ordenId"
        (click)="unir()"
        data-unir-orden
      >
        {{ datos.pago.ordenId ? 'Cambiar a esta orden' : 'Abonar a esta orden' }}
      </button>
    </mat-dialog-actions>
  `,
  styles: [
    `
      .unir__pago {
        margin: 0 0 var(--crm-e3);
        color: var(--crm-texto);
        overflow-wrap: anywhere;
      }
      .unir__suave {
        color: var(--crm-texto-suave);
      }
      .unir__opciones {
        display: grid;
        gap: var(--crm-e2);
        margin: 0;
        padding: 0;
        border: 0;
      }
      .unir__leyenda {
        margin-bottom: var(--crm-e2);
        font-size: 0.8125rem;
        font-weight: 600;
        color: var(--crm-texto-suave);
      }
      .unir__opcion {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr);
        gap: 0 var(--crm-e2);
        align-items: center;
        padding: var(--crm-e3);
        border: 0.0625rem solid var(--crm-borde);
        border-radius: var(--crm-radio-m);
        cursor: pointer;
      }
      .unir__opcion--elegida {
        border-color: var(--crm-acento);
        background-color: var(--crm-acento-suave);
      }
      .unir__numero {
        font-weight: 600;
        color: var(--crm-texto);
      }
      .unir__cifras {
        grid-column: 2;
        font-size: 0.8125rem;
        color: var(--crm-texto-suave);
      }
      .unir__efecto {
        margin: var(--crm-e3) 0 0;
        padding: var(--crm-e3);
        border-radius: var(--crm-radio-m);
        background-color: var(--crm-info-fondo);
        color: var(--crm-texto);
      }
      .unir__acciones {
        display: flex;
        flex-wrap: wrap;
        gap: var(--crm-e2);
      }
      .unir__espacio {
        flex: 1;
      }
      .unir__quitar {
        color: var(--crm-error);
      }
    `,
  ],
})
export class UnirOrdenComponent {
  readonly datos = inject<DatosUnirOrden>(MAT_DIALOG_DATA);
  private pagos = inject(PagosService);
  private notificador = inject(NotificadorService);
  private dialogo = inject(MatDialog);
  private referencia = inject(MatDialogRef<UnirOrdenComponent>);

  readonly cargando = signal(true);
  readonly guardando = signal(false);
  readonly ordenes = signal<OrdenConSaldo[]>([]);
  readonly elegida = signal<string | null>(this.datos.pago.ordenId);
  readonly ordenElegida = computed(() => this.ordenes().find(o => o.id === this.elegida()) ?? null);

  constructor() {
    this.pagos.ordenesDeCliente(this.datos.pago.clienteId).subscribe({
      next: lista => {
        this.ordenes.set(lista);
        // Con una sola orden con saldo, se propone esa.
        if (!this.elegida()) {
          const conSaldo = lista.filter(o => o.saldoCop > 0);
          if (conSaldo.length === 1) this.elegida.set(conSaldo[0]!.id);
        }
        this.cargando.set(false);
      },
      error: (e: unknown) => {
        this.cargando.set(false);
        this.notificador.error(e, 'No pudimos traer las órdenes del cliente.');
      },
    });
  }

  monto(valor: number): string {
    return pesos(valor);
  }

  efecto(orden: OrdenConSaldo): string {
    return efectoEnSaldo(orden, this.datos.pago);
  }

  unir(): void {
    const ordenId = this.elegida();
    if (!ordenId) return;
    this.guardar(ordenId, 'Pago abonado a la orden.');
  }

  /** Quitar el pago de su orden: el saldo de la orden vuelve a subir. Se confirma encima de este diálogo. */
  quitar(): void {
    const orden = this.ordenes().find(o => o.id === this.datos.pago.ordenId);
    const datos: DatosConfirmar = {
      titulo: 'Quitar el pago de la orden',
      mensaje:
        this.datos.pago.estado === 'validado_humano'
          ? `El pago deja de contar como abono de la orden N.º ${this.datos.pago.ordenNumero} y su saldo sube ${pesos(this.datos.pago.montoCop)}. El pago sigue validado.`
          : `El pago deja de ir a cuenta de la orden N.º ${this.datos.pago.ordenNumero}. El pago no cambia.`,
      detalle: orden ? `Orden N.º ${orden.numero} · saldo hoy ${pesos(orden.saldoCop)}` : undefined,
      textoConfirmar: 'Quitar de la orden',
      destructivo: true,
    };
    this.dialogo
      .open(ConfirmarDialogComponent, { data: datos, width: '28rem', maxWidth: '94vw' })
      .afterClosed()
      .subscribe(confirmado => {
        if (confirmado) this.guardar(null, 'El pago ya no va a cuenta de la orden.');
      });
  }

  private guardar(ordenId: string | null, exito: string): void {
    this.guardando.set(true);
    this.pagos.unirOrden(this.datos.pago.id, ordenId).subscribe({
      next: pago => {
        this.guardando.set(false);
        this.notificador.exito(exito);
        this.referencia.close(pago);
      },
      error: (e: unknown) => {
        this.guardando.set(false);
        this.notificador.error(e, 'No pudimos guardar la orden del pago.');
      },
    });
  }
}
