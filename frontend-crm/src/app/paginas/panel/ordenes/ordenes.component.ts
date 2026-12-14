import { Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { BadgeEstadoComponent } from '../../../core/shared/components/badge-estado/badge-estado.component';
import { CabeceraPaginaComponent } from '../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { AparecerDirective } from '../../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { ConfirmarDialogComponent } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { recurso } from '../../../core/shared/datos/recurso';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { EjecutadosDiaComponent } from './ejecutados-dia.component';
import { NuevaOrdenComponent } from './nueva-orden.component';
import {
  OrdenesService,
  type EstadoOrden,
  type OrdenVista,
} from '../../../core/shared/services/ordenes.service';
import { ClientesService } from '../../../core/shared/services/clientes.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { fechaNegocio, horaNegocio, nombreCompleto, pesos } from '../../../core/shared/utilidades/formato';
import { NuevoPagoComponent, type DatosNuevoPago } from '../pagos/nuevo-pago.component';

const ETIQUETA_ESTADO: Record<EstadoOrden, string> = {
  borrador: 'Borrador',
  emitida: 'Emitida',
  ejecutada: 'Ejecutada',
  anulada: 'Anulada',
};

const TONO_ESTADO: Record<EstadoOrden, 'neutro' | 'info' | 'exito' | 'error'> = {
  borrador: 'neutro',
  emitida: 'info',
  ejecutada: 'exito',
  anulada: 'error',
};

/**
 * Órdenes de servicio.
 *
 * Quien tiene Órdenes la usa entera, importes incluidos: arma la orden
 * («Nueva orden», con el plan de servicios de la asesoría), la emite y
 * marca lo hecho. El profesional no tiene el módulo porque no maneja precios;
 * su plan de servicios es el insumo.
 *
 * Cada orden lleva dos cuentas que no se mezclan: lo que falta por HACER
 * (total menos lo ejecutado) y lo que falta por PAGAR (total menos los pagos
 * validados unidos a la orden; lo que espera validación se muestra aparte).
 * Arriba, las dos sumas y los borradores por emitir.
 *
 * Las lecturas van por la caché común (`recurso()`): al volver se ve al
 * instante lo que había y se refresca sola cada 60 s. Emitir o marcar un ítem
 * invalida `ordenes` y `ejecutivo` (el resumen de dirección del Dashboard).
 */
@Component({
  selector: 'app-ordenes',
  standalone: true,
  imports: [
    MatButtonModule,
    MatDialogModule,
    MatTooltipModule,
    TranslateModule,
    BadgeEstadoComponent,
    CabeceraPaginaComponent,
    EjecutadosDiaComponent,
    EstadoVacioComponent,
    IconoComponent,
    CargandoMarcaComponent,
    AparecerDirective,
  ],
  templateUrl: './ordenes.component.html',
  styleUrl: './ordenes.component.scss',
})
export class OrdenesComponent {
  private ordenes = inject(OrdenesService);
  private clientes = inject(ClientesService);
  private dialogo = inject(MatDialog);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private traductor = inject(TranslateService);
  private almacen = inject(AlmacenDatos);

  readonly filtro = signal<EstadoOrden | 'todos'>('todos');
  readonly expandida = signal<string | null>(null);
  /**
   * Órdenes o el listado diario de ejecutados para gerencia. El
   * segundo solo existe para quien puede ver valores.
   */
  readonly vista = signal<'ordenes' | 'ejecutados'>('ordenes');

  readonly puedeEmitir = puedeEscribir(this.sesion, 'orden:leer');
  readonly puedeCrear = puedeEscribir(this.sesion, 'orden:leer');
  readonly verValores = this.sesion.puede('orden:leer');
  /** «Registrar abono» desde la orden: solo si además tiene Pagos. */
  readonly puedeCobrar = puedeEscribir(this.sesion, 'pago:leer');

  //**** Lecturas (caché común) ****//

  /** El filtro va en la clave: cada estado tiene su lista en la caché. */
  readonly lista = recurso(
    () => `ordenes:lista:${this.filtro()}`,
    () => {
      const filtro = this.filtro();
      return this.ordenes.listar(filtro === 'todos' ? undefined : filtro, 50);
    },
  );
  /**
   * Los nombres de los primeros clientes, para cada orden. Son complementarios:
   * si fallan, la orden dice «Cliente» y la lista sigue.
   */
  readonly listaClientes = recurso('clientes:primeros-50', () => this.clientes.listar(undefined, 50));
  /** Los borradores: cuántos esperan que alguien los emita. */
  readonly listaBorradores = recurso('ordenes:lista:borrador', () => this.ordenes.listar('borrador', 50));
  readonly borradores = computed(() => {
    const datos = this.listaBorradores.datos();
    return datos ? `${datos.items.length}${datos.siguienteCursor ? '+' : ''}` : '—';
  });
  /** La cartera es complementaria y exige permiso: sin él no se pide. */
  readonly lecturaCartera = recurso('ordenes:cartera', () => this.ordenes.cartera(), { cuando: () => this.verValores });

  readonly items = computed<OrdenVista[]>(() => this.lista.datos()?.items ?? []);
  readonly cartera = computed(() => this.lecturaCartera.datos());
  private readonly nombres = computed(
    () => new Map((this.listaClientes.datos()?.items ?? []).map(p => [p.id, nombreCompleto(p)])),
  );

  readonly filtros: { valor: EstadoOrden | 'todos'; etiqueta: string }[] = [
    { valor: 'todos', etiqueta: 'Todas' },
    { valor: 'borrador', etiqueta: ETIQUETA_ESTADO.borrador },
    { valor: 'emitida', etiqueta: ETIQUETA_ESTADO.emitida },
    { valor: 'ejecutada', etiqueta: ETIQUETA_ESTADO.ejecutada },
  ];

  /** Lo que falta por pagar y lo que falta por hacer en las órdenes emitidas. */
  readonly totalSaldo = computed(() => this.cartera()?.totalSaldoCop);
  readonly totalPendiente = computed(() => this.cartera()?.totalPendienteCop);

  cambiarFiltro(valor: EstadoOrden | 'todos'): void {
    // Cambia la clave: la lista de ese estado sale de la caché o se pide.
    this.filtro.set(valor);
  }

  /** Hora de la lista a la vista, para el aviso de refresco fallido. */
  horaLista(): string {
    const fecha = this.lista.actualizadoEn();
    return fecha ? horaNegocio(fecha.toISOString()) : '';
  }

  /** Lo que cambia al emitir, marcar o abonar: las órdenes, la cartera, los pagos y el resumen de dirección. */
  private invalidar(): void {
    this.almacen.invalidar('ordenes', 'pagos', 'ejecutivo');
  }

  /** «Registrar abono»: el cobro nace con el cliente y esta orden ya elegidas. */
  abonar(orden: OrdenVista): void {
    const data: DatosNuevoPago = { clienteId: orden.clienteId, nombre: this.nombreCliente(orden.clienteId), ordenId: orden.id };
    this.dialogo
      .open(NuevoPagoComponent, { data, width: '36rem', maxWidth: '96vw', autoFocus: 'first-tabbable' })
      .afterClosed()
      .subscribe(pago => {
        if (pago) this.invalidar();
      });
  }

  /** Cuántos servicios están hechos, para la barra de avance. */
  hechos(orden: OrdenVista): number {
    return orden.items.filter(item => item.ejecutado).length;
  }

  /** Avance de 0 a 100. */
  avance(orden: OrdenVista): number {
    return orden.items.length ? Math.round((this.hechos(orden) / orden.items.length) * 100) : 0;
  }

  /** «Nueva orden»: nace en borrador y se abre en la lista para revisarla y emitirla. */
  crear(): void {
    this.dialogo
      .open(NuevaOrdenComponent, { width: '40rem', maxWidth: '96vw', autoFocus: 'first-tabbable' })
      .afterClosed()
      .subscribe((orden?: OrdenVista) => {
        if (!orden) return;
        this.expandida.set(orden.id);
        this.invalidar();
      });
  }

  alternar(ordenId: string): void {
    this.expandida.set(this.expandida() === ordenId ? null : ordenId);
  }

  nombreCliente(clienteId: string): string {
    return this.nombres().get(clienteId) ?? 'Cliente';
  }

  monto(valor: number | undefined): string {
    return valor === undefined ? '—' : pesos(valor);
  }

  fecha(iso: string | null): string {
    return iso ? fechaNegocio(iso) : '—';
  }

  etiqueta(estado: EstadoOrden): string {
    return ETIQUETA_ESTADO[estado];
  }

  tono(estado: EstadoOrden): 'neutro' | 'info' | 'exito' | 'error' {
    return TONO_ESTADO[estado];
  }

  /** Cuántos ítems faltan por ejecutar. */
  pendientes(orden: OrdenVista): number {
    return orden.items.filter(item => !item.ejecutado).length;
  }

  /**
   * Emitir congela los precios del catálogo: se avisa antes, porque
   * después no se pueden cambiar.
   */
  emitir(orden: OrdenVista): void {
    const referencia = this.dialogo.open(ConfirmarDialogComponent, {
      data: {
        titulo: this.txt('ORDENES.EMITIR_TITULO'),
        mensaje: this.txt('ORDENES.EMITIR_MENSAJE'),
        detalle: `${this.txt('ORDENES.NUMERO', { n: orden.numero })} · ${this.nombreCliente(orden.clienteId)}`,
        textoConfirmar: this.txt('ORDENES.EMITIR'),
      },
      width: '30rem',
      maxWidth: '94vw',
    });
    referencia.afterClosed().subscribe(confirmado => {
      if (!confirmado) return;
      this.ordenes.emitir(orden.id).subscribe({
        next: () => {
          this.notificador.exito(this.txt('ORDENES.EMITIDA'));
          this.invalidar();
        },
        error: (error: unknown) => this.notificador.error(error),
      });
    });
  }

  /**
   * Borra una orden en borrador. Pregunta antes, en rojo, y dice qué se pierde: la orden y sus servicios. La
   * cliente, su asesoría y el catálogo no se tocan. Una orden emitida no se borra.
   */
  borrar(orden: OrdenVista): void {
    const servicios = orden.items.map(i => `${i.descripcion}${i.cantidad > 1 ? ` × ${i.cantidad}` : ''}`).join(', ');
    const referencia = this.dialogo.open(ConfirmarDialogComponent, {
      data: {
        titulo: 'Borrar el borrador',
        mensaje:
          'Se borra esta orden y los servicios que tiene. No se puede deshacer. El cliente, su asesoría y los precios del catálogo no cambian.',
        detalle: `${this.txt('ORDENES.NUMERO', { n: orden.numero })} · ${this.nombreCliente(orden.clienteId)}${servicios ? ` · ${servicios}` : ''}`,
        textoConfirmar: 'Borrar borrador',
        destructivo: true,
      },
      width: '30rem',
      maxWidth: '94vw',
    });
    referencia.afterClosed().subscribe(confirmado => {
      if (!confirmado) return;
      this.ordenes.borrar(orden.id).subscribe({
        next: () => {
          this.notificador.exito('Borrador borrado.');
          if (this.expandida() === orden.id) this.expandida.set(null);
          this.invalidar();
        },
        error: (error: unknown) => this.notificador.error(error),
      });
    });
  }

  alternarItem(orden: OrdenVista, itemId: string, ejecutado: boolean): void {
    const peticion = ejecutado
      ? this.ordenes.desmarcar(orden.id, itemId)
      : this.ordenes.marcarEjecutado(orden.id, itemId);
    peticion.subscribe({
      next: () => this.invalidar(),
      error: (error: unknown) => this.notificador.error(error),
    });
  }

  private txt(clave: string, params?: Record<string, unknown>): string {
    return String(this.traductor.instant(clave, params));
  }
}
