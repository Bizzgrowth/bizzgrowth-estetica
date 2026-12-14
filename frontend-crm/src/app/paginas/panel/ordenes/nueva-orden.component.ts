import { Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { MatAutocompleteModule } from '@angular/material/autocomplete';
import { MatButtonModule } from '@angular/material/button';
import { MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { Subject, catchError, debounceTime, distinctUntilChanged, of, switchMap } from 'rxjs';
import { CANTIDAD_MAXIMA_ITEM_ORDEN, ITEMS_MAXIMOS_ORDEN, NOTAS_ORDEN_MAX, type ClienteVista, type ServicioVista } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';
import { AgendaService } from '../../../core/shared/services/agenda.service';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { OrdenesService, type OrdenVista } from '../../../core/shared/services/ordenes.service';
import { ClientesService } from '../../../core/shared/services/clientes.service';
import { ServiciosService } from '../../../core/shared/services/servicios.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { nombreCompleto, pesos, telefonoLegible } from '../../../core/shared/utilidades/formato';

/** Un renglón de la orden mientras se arma. */
export interface RenglonOrden {
  servicioId: string;
  cantidad: number;
}

/** Cantidad máxima de un renglón: la del contrato, la misma que acepta la API. */
export const CANTIDAD_MAXIMA = CANTIDAD_MAXIMA_ITEM_ORDEN;

/**
 * Total de la orden con los precios de hoy del catálogo. Un servicio sin precio cuenta $0, como al emitir.
 * Función pura para probarla sin el diálogo.
 */
export function totalOrden(renglones: readonly RenglonOrden[], precios: ReadonlyMap<string, number | undefined>): number {
  return renglones.reduce((suma, r) => suma + (precios.get(r.servicioId) ?? 0) * r.cantidad, 0);
}

/**
 * «Nueva orden»: Aplicaciones (o Gestión del negocio) arma la orden de un cliente con los servicios del plan de
 * tratamiento de la asesoría. Los servicios salen del catálogo de «Servicios» con su precio, que aquí solo se
 * muestra: no se escribe ni se negocia (el precio queda fijo al emitir). La orden nace en borrador; se emite
 * desde la lista.
 */
@Component({
  selector: 'app-nueva-orden',
  standalone: true,
  imports: [
    FormsModule,
    SELECTOR_CRM,
    MatDialogModule,
    MatButtonModule,
    MatAutocompleteModule,
    MatProgressSpinnerModule,
    TranslateModule,
    IconoComponent,
  ],
  template: `
    <h2 mat-dialog-title class="titulo">{{ 'ORDENES.FORM.TITULO' | translate }}</h2>

    <mat-dialog-content>
      <form class="formulario" id="formulario-orden" novalidate (submit)="$event.preventDefault(); guardar()">
        @if (errorGeneral()) {
          <p class="formulario__error" role="alert" data-error-orden>
            <app-icono nombre="alerta" [tamanoIcono]="18" />
            <span>{{ errorGeneral() }}</span>
          </p>
        }

        <!-- El mismo campo de cliente que «Agendar cita»: etiqueta arriba, caja con la lupa y la lista debajo. -->
        <div class="campo">
          <label class="campo__etiqueta" for="orden-cliente">{{ 'AGENDA.CREAR.CLIENTE' | translate }}</label>
          <div class="campo__caja">
            <app-icono class="campo__icono" nombre="buscar" [tamanoIcono]="18" />
            <input
              id="orden-cliente"
              class="campo__control"
              name="busqueda"
              data-campo-cliente
              [ngModel]="busqueda()"
              (ngModelChange)="alEscribir($event)"
              [matAutocomplete]="listado"
              [placeholder]="'CLIENTES.BUSCAR_PLACEHOLDER' | translate"
              autocomplete="off"
            />
          </div>
          <mat-autocomplete #listado="matAutocomplete">
            @for (cliente of resultados(); track cliente.id) {
              <mat-option [value]="nombre(cliente)" (onSelectionChange)="elegir(cliente)">
                <span class="opcion">
                  <span class="opcion__nombre">{{ nombre(cliente) }}</span>
                  <span class="opcion__dato crm-cifra">{{ telefono(cliente.telefono) }}</span>
                </span>
              </mat-option>
            }
          </mat-autocomplete>
          <p class="campo__pista">{{ 'AGENDA.CREAR.BUSCAR_AYUDA' | translate }}</p>
        </div>

        <fieldset class="renglones" data-renglones>
          <legend class="renglones__titulo">{{ 'ORDENES.FORM.SERVICIOS' | translate }}</legend>
          @if (cargandoCatalogo()) {
            <p class="renglones__nota">…</p>
          } @else if (catalogo().length === 0) {
            <p class="renglones__nota" data-sin-catalogo>{{ 'ORDENES.FORM.SIN_CATALOGO' | translate }}</p>
          } @else {
            @for (r of renglones(); track $index; let i = $index) {
              <div class="renglon" [attr.data-renglon]="i">
                <app-selector
                  class="renglon__servicio campo-control"
                  [valor]="r.servicioId"
                  [attr.aria-label]="'ORDENES.ITEM' | translate"
                  (cambio)="cambiarServicio(i, $event)"
                >
                  <app-opcion value="">{{ 'ORDENES.FORM.ELEGIR' | translate }}</app-opcion>
                  @for (p of catalogo(); track p.id) {
                    <app-opcion [value]="p.id">{{ p.nombre }}</app-opcion>
                  }
                </app-selector>
                <input
                  class="renglon__cantidad campo-control crm-cifra"
                  type="number"
                  min="1"
                  [max]="cantidadMaxima"
                  [attr.aria-label]="'ORDENES.CANTIDAD' | translate"
                  [value]="r.cantidad"
                  (change)="cambiarCantidad(i, $any($event.target).value)"
                />
                @if (r.servicioId && conPrecios) {
                  <span class="renglon__precio crm-cifra" [attr.title]="'ORDENES.FORM.PRECIO' | translate">{{ precioTexto(r.servicioId) }}</span>
                }
                <button matIconButton type="button" (click)="quitar(i)" [attr.aria-label]="'ORDENES.FORM.QUITAR' | translate" [disabled]="renglones().length === 1">
                  <app-icono nombre="cerrar" [tamanoIcono]="18" />
                </button>
              </div>
            }
            <button matButton type="button" class="renglones__agregar" data-agregar-renglon (click)="agregar()" [disabled]="renglones().length >= itemsMaximos">
              <span class="accion"><app-icono nombre="mas" [tamanoIcono]="18" /> {{ 'ORDENES.FORM.AGREGAR' | translate }}</span>
            </button>
            @if (conPrecios) {
              <p class="renglones__total crm-cifra" data-total-orden>{{ 'ORDENES.FORM.TOTAL' | translate }}: <strong>{{ total() }}</strong></p>
            }
            <p class="renglones__nota">{{ 'ORDENES.FORM.AYUDA_PRECIOS' | translate }}</p>
          }
        </fieldset>

        @if (profesionales().length > 0) {
          <div class="campo">
            <label class="campo__etiqueta" for="orden-profesional">{{ 'ORDENES.FORM.PROFESIONAL' | translate }}</label>
            <app-selector id="orden-profesional" class="campo-control" [valor]="profesionalId()" (cambio)="profesionalId.set($event)">
              <app-opcion value="">{{ 'ORDENES.FORM.NINGUNO' | translate }}</app-opcion>
              @for (e of profesionales(); track e.id) {
                <app-opcion [value]="e.id">{{ e.nombre }}</app-opcion>
              }
            </app-selector>
          </div>
        }

        <div class="campo">
          <label class="campo__etiqueta" for="orden-notas">{{ 'ORDENES.FORM.NOTAS' | translate }}</label>
          <div class="campo__caja campo__caja--area">
            <textarea
              id="orden-notas"
              class="campo__control campo__control--area"
              name="notas"
              rows="2"
              [attr.maxlength]="notasMax"
              [ngModel]="notas()"
              (ngModelChange)="notas.set($event)"
            ></textarea>
          </div>
        </div>
      </form>
    </mat-dialog-content>

    <mat-dialog-actions align="end">
      <button matButton type="button" (click)="cancelar()">{{ 'APP.CANCELAR' | translate }}</button>
      <button matButton="filled" type="submit" form="formulario-orden" data-crear-orden [disabled]="guardando() || !seleccionado()">
        @if (guardando()) {
          <mat-spinner diameter="18" />
        }
        <span>{{ 'APP.GUARDAR' | translate }}</span>
      </button>
    </mat-dialog-actions>
  `,
  styleUrls: ['../clientes/formulario-cliente.component.scss', './nueva-orden.component.scss'],
})
export class NuevaOrdenComponent {
  private ordenes = inject(OrdenesService);
  private clientes = inject(ClientesService);
  private servicios = inject(ServiciosService);
  private agenda = inject(AgendaService);
  private sesion = inject(SesionService);
  private notificador = inject(NotificadorService);
  private traductor = inject(TranslateService);
  private referencia = inject(MatDialogRef<NuevaOrdenComponent, OrdenVista | undefined>);

  /** Los precios vienen del catálogo, que solo lee quien administra «Servicios» (los mismos roles que Órdenes). */
  readonly conPrecios = this.sesion.puede('servicio:administrar');
  readonly cantidadMaxima = CANTIDAD_MAXIMA;
  readonly itemsMaximos = ITEMS_MAXIMOS_ORDEN;
  readonly notasMax = NOTAS_ORDEN_MAX;

  readonly busqueda = signal('');
  readonly resultados = signal<ClienteVista[]>([]);
  readonly seleccionado = signal<ClienteVista | null>(null);
  readonly catalogo = signal<ServicioVista[]>([]);
  readonly cargandoCatalogo = signal(true);
  readonly profesionales = signal<{ id: string; nombre: string }[]>([]);
  readonly renglones = signal<RenglonOrden[]>([{ servicioId: '', cantidad: 1 }]);
  readonly profesionalId = signal('');
  readonly notas = signal('');
  readonly guardando = signal(false);
  readonly errorGeneral = signal('');

  private readonly precios = computed(() => new Map(this.catalogo().map(p => [p.id, p.precioReferenciaCop])));
  readonly total = computed(() => pesos(totalOrden(this.renglones().filter(r => r.servicioId), this.precios())));

  private readonly teclas = new Subject<string>();

  constructor() {
    this.teclas
      .pipe(
        debounceTime(280),
        distinctUntilChanged(),
        switchMap(texto =>
          texto.trim().length < 2
            ? of({ items: [] as ClienteVista[], siguienteCursor: null })
            : this.clientes.listar(texto, 10).pipe(catchError(() => of({ items: [] as ClienteVista[], siguienteCursor: null }))),
        ),
        takeUntilDestroyed(),
      )
      .subscribe(lista => this.resultados.set(lista.items));

    (this.conPrecios ? this.servicios.catalogo() : this.servicios.listar()).subscribe({
      next: lista => {
        this.catalogo.set(lista.items.filter(p => p.activo).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')));
        this.cargandoCatalogo.set(false);
      },
      error: (fallo: unknown) => {
        this.cargandoCatalogo.set(false);
        this.errorGeneral.set(esErrorApi(fallo) ? fallo.mensaje : this.txt('ORDENES.FORM.ERROR'));
      },
    });
    // El profesional es opcional: si no se puede leer la agenda, el campo no sale.
    if (this.sesion.puede('cita:leer')) {
      this.agenda.profesionalesAgenda().subscribe({
        next: r => this.profesionales.set(r.items.filter(e => e.activo).map(e => ({ id: e.id, nombre: e.nombre }))),
        error: () => this.profesionales.set([]),
      });
    }
  }

  alEscribir(valor: string): void {
    this.busqueda.set(valor);
    // Al elegir una opción, el autocompletado escribe su nombre en el campo: eso no es una búsqueda nueva.
    const elegido = this.seleccionado();
    if (elegido && valor === nombreCompleto(elegido)) return;
    this.seleccionado.set(null);
    this.teclas.next(valor);
  }

  elegir(cliente: ClienteVista): void {
    this.seleccionado.set(cliente);
    this.busqueda.set(nombreCompleto(cliente));
    this.resultados.set([]);
  }

  nombre(cliente: ClienteVista): string {
    return nombreCompleto(cliente);
  }

  telefono(valor: string): string {
    return telefonoLegible(valor);
  }

  precioTexto(servicioId: string): string {
    if (!this.conPrecios) return '';
    const precio = this.precios().get(servicioId);
    return precio === undefined || precio === null ? this.txt('ORDENES.FORM.SIN_PRECIO') : pesos(precio);
  }

  agregar(): void {
    this.renglones.update(lista => (lista.length >= ITEMS_MAXIMOS_ORDEN ? lista : [...lista, { servicioId: '', cantidad: 1 }]));
  }

  quitar(indice: number): void {
    this.renglones.update(lista => (lista.length === 1 ? lista : lista.filter((_, i) => i !== indice)));
  }

  cambiarServicio(indice: number, servicioId: string): void {
    this.renglones.update(lista => lista.map((r, i) => (i === indice ? { ...r, servicioId } : r)));
  }

  cambiarCantidad(indice: number, valor: string): void {
    const n = Math.trunc(Number(valor));
    const cantidad = Number.isFinite(n) ? Math.min(Math.max(n, 1), CANTIDAD_MAXIMA) : 1;
    this.renglones.update(lista => lista.map((r, i) => (i === indice ? { ...r, cantidad } : r)));
  }

  guardar(): void {
    const cliente = this.seleccionado();
    if (!cliente) {
      this.errorGeneral.set(this.txt('AGENDA.CREAR.ELEGIR_CLIENTE'));
      return;
    }
    const items = this.renglones().filter(r => r.servicioId);
    if (items.length === 0) {
      this.errorGeneral.set(this.txt('ORDENES.FORM.SIN_ITEMS'));
      return;
    }
    if (this.guardando()) return;
    this.errorGeneral.set('');
    this.guardando.set(true);
    this.ordenes
      .crear({
        clienteId: cliente.id,
        profesionalId: this.profesionalId() || null,
        notas: this.notas().trim() || null,
        items,
      })
      .subscribe({
        next: orden => {
          this.guardando.set(false);
          this.notificador.exito(this.txt('ORDENES.FORM.CREADA'));
          this.referencia.close(orden);
        },
        error: (fallo: unknown) => {
          this.guardando.set(false);
          this.errorGeneral.set(esErrorApi(fallo) ? fallo.mensaje : this.txt('ORDENES.FORM.ERROR'));
        },
      });
  }

  cancelar(): void {
    this.referencia.close(undefined);
  }

  private txt(clave: string, params?: Record<string, unknown>): string {
    return String(this.traductor.instant(clave, params));
  }
}
