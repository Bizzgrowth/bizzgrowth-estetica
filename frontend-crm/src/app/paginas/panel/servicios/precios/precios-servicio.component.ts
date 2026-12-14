import { Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import type { PrecioServicioVista, ServicioVista } from '@bizzgrowth-crm/contratos';
import { NOMBRE_ESTADO_VIGENCIA, NOMBRE_FORMA_VALOR, describirLimites, esServicioDeEjemplo } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { PreciosService } from '../../../../core/shared/services/precios.service';
import { pesos } from '../../../../core/shared/utilidades/formato';
import { FormularioPrecioComponent, type DatosFormularioPrecio } from './formulario-precio.component';
import { HistorialPrecioComponent } from './historial-precio.component';

/**
 * Los precios por cantidad, por rango o por zona de UN servicio, con su
 * vigencia: la sección «Precios y condiciones» de su ficha en «Servicios»
 * (antes un diálogo aparte del módulo «Catálogo y precios»,
 * y antes aún la página `/panel/precios`, que redirige a Servicios).
 *
 * Solo la ve quien administra el módulo (`servicio:administrar`): ver,
 * agregar, editar y cambiar el valor, con su historial. Cada cambio se guarda
 * en su propio formulario; tras guardar se vuelve a pedir la lista.
 */
@Component({
  selector: 'app-precios-servicio',
  standalone: true,
  imports: [MatButtonModule, IconoComponent],
  template: `
    <section class="precios" aria-labelledby="precios-titulo" data-precios-servicio>
      <div class="precios__cabecera">
        <h3 id="precios-titulo" class="precios__titulo">Por cantidad, rango o zona</h3>
        @if (puedeAgregar()) {
          <button matButton type="button" data-prueba="agregar-precio" (click)="agregar()">
            <span class="accion"><app-icono nombre="mas" [tamanoIcono]="18" /> Agregar precio</span>
          </button>
        }
      </div>
      @if (cargando()) {
        <p class="nota" data-prueba="cargando">Cargando…</p>
      } @else if (fallo()) {
        <p class="error" data-prueba="fallo">No pudimos cargar los precios.</p>
        <button matButton type="button" (click)="cargar()">Reintentar</button>
      } @else if (items().length === 0) {
        <p class="vacio" data-prueba="vacio">Este servicio todavía no tiene precios por cantidad o zona.</p>
      } @else {
        <div class="tabla-desplazable">
          <table class="tabla">
            <thead>
              <tr>
                <th scope="col">Cantidad o zona</th>
                <th scope="col">Valor</th>
                <th scope="col">Vigencia</th>
                <th scope="col" class="tabla__acciones-columna"><span class="visualmente-oculto">Acciones</span></th>
              </tr>
            </thead>
            <tbody>
              @for (p of items(); track p.id) {
                <tr [attr.data-prueba]="'precio-' + p.id">
                  <th scope="row" class="tabla__nombre">{{ limites(p) }}</th>
                  <td class="crm-cifra" data-prueba="valor">
                    {{ valor(p) }}
                    <span class="forma">{{ nombreForma[p.formaValor] }}</span>
                  </td>
                  <td class="crm-cifra">
                    {{ vigencia(p) }}
                    <span class="crm-badge" [class.crm-badge--exito]="p.estado === 'vigente'" [class.crm-badge--info]="p.estado === 'programada'">
                      {{ nombreEstado[p.estado] }}
                    </span>
                  </td>
                  <td class="tabla__acciones">
                    <button matButton type="button" data-prueba="historial" (click)="historial(p)">Historial</button>
                    @if (editable(p)) {
                      <button matButton type="button" data-prueba="nuevo-valor" (click)="abrir({ modo: 'nuevo-valor', precio: p, servicios: [] })">
                        Cambiar valor
                      </button>
                      <button matButton type="button" data-prueba="editar" (click)="abrir({ modo: 'editar', precio: p, servicios: [] })">Editar</button>
                    }
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
    </section>
  `,
  styles: `
    .precios__cabecera { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--crm-e2); margin-bottom: var(--crm-e2); }
    .precios__titulo { margin: 0; font-size: 0.9375rem; font-weight: 700; color: var(--crm-texto); }
    .nota { margin: 0 0 var(--crm-e3); font-size: 0.8125rem; color: var(--crm-texto-suave); }
    .tabla-desplazable { overflow-x: auto; }
    .vacio { margin: var(--crm-e3) 0; color: var(--crm-texto-suave); }
    .error { color: var(--crm-error); }
    .forma { display: block; font-size: 0.75rem; color: var(--crm-texto-tenue); }
    .crm-badge { margin-left: var(--crm-e2); }
    .accion { display: inline-flex; align-items: center; gap: var(--crm-e2); }
  `,
})
export class PreciosServicioComponent implements OnInit {
  private servicioInterno = inject(PreciosService);
  private dialogo = inject(MatDialog);
  /** El servicio ya guardado (con id). */
  readonly servicio = input.required<ServicioVista>();
  readonly puedeAdministrar = input(false);

  readonly items = signal<PrecioServicioVista[]>([]);
  readonly cargando = signal(true);
  readonly fallo = signal(false);
  readonly nombreForma = NOMBRE_FORMA_VALOR;
  readonly nombreEstado = NOMBRE_ESTADO_VIGENCIA;
  /** Un servicio de ejemplo no lleva precios reales: no se le agregan ni se editan. */
  private readonly esEjemplo = computed(() => esServicioDeEjemplo(this.servicio()));
  readonly puedeAgregar = computed(() => this.puedeAdministrar() && !this.esEjemplo());

  ngOnInit(): void {
    this.cargar();
  }

  cargar(): void {
    this.cargando.set(true);
    this.fallo.set(false);
    this.servicioInterno.listar({ servicioId: this.servicio().id }).subscribe({
      next: lista => {
        this.items.set(lista.items);
        this.cargando.set(false);
      },
      error: () => {
        this.cargando.set(false);
        this.fallo.set(true);
      },
    });
  }

  editable(p: PrecioServicioVista): boolean {
    return this.puedeAdministrar() && !p.esEjemplo;
  }

  limites(p: PrecioServicioVista): string {
    return describirLimites(p);
  }

  valor(p: PrecioServicioVista): string {
    return pesos(p.valorCop);
  }

  vigencia(p: PrecioServicioVista): string {
    return p.vigenteHasta ? `${p.vigenteDesde} → ${p.vigenteHasta}` : `Desde ${p.vigenteDesde}`;
  }

  agregar(): void {
    const { id, codigo, nombre, activo } = this.servicio();
    this.abrir({ modo: 'crear', servicios: [{ id, codigo, nombre, activo }] });
  }

  historial(precio: PrecioServicioVista): void {
    this.dialogo.open(HistorialPrecioComponent, { data: precio, width: '44rem', maxWidth: '96vw' });
  }

  abrir(datos: DatosFormularioPrecio): void {
    const referencia = this.dialogo.open(FormularioPrecioComponent, { data: datos, width: '42rem', maxWidth: '96vw', autoFocus: 'first-tabbable' });
    referencia.afterClosed().subscribe(guardado => {
      if (!guardado) return;
      this.cargar();
    });
  }
}
