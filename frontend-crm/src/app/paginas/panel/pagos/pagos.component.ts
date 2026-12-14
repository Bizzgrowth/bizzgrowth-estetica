import { Component, computed, effect, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { MOTIVO_RECHAZO_MAX, MOTIVO_RECHAZO_MIN } from '@bizzgrowth-crm/contratos';
import { BadgeEstadoComponent } from '../../../core/shared/components/badge-estado/badge-estado.component';
import { BarrasSimplesComponent, mayoresYOtros, type FilaBarra } from '../../../core/shared/components/barras-simples/barras-simples.component';
import { CabeceraPaginaComponent } from '../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { AparecerDirective } from '../../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { ConfirmarDialogComponent, type DatosConfirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { PedirTextoDialogComponent } from '../../../core/shared/components/pedir-texto-dialog/pedir-texto-dialog.component';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { recurso } from '../../../core/shared/datos/recurso';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { OrdenesService } from '../../../core/shared/services/ordenes.service';
import { ClientesService } from '../../../core/shared/services/clientes.service';
import { PagosService, type EstadoPago, type PagoVista } from '../../../core/shared/services/pagos.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { fechaHoraNegocio, horaNegocio, nombreCompleto, pesos } from '../../../core/shared/utilidades/formato';
import { leerComprobante } from './leer-comprobante';
import { NuevoPagoComponent } from './nuevo-pago.component';
import { UnirOrdenComponent, type DatosUnirOrden } from './unir-orden.component';

/** Estados en los que se puede adjuntar un comprobante: el pago vuelve (o entra) a «Por validar». */
const ADMITE_COMPROBANTE: ReadonlySet<EstadoPago> = new Set(['iniciado', 'pago_pendiente_validacion', 'rechazado']);

/** Etiqueta legible de cada estado. */
const ETIQUETA_ESTADO: Record<EstadoPago, string> = {
  iniciado: 'Esperando pago',
  pago_pendiente_validacion: 'Por validar',
  validado_humano: 'Validado',
  rechazado: 'Rechazado',
  reintegrado: 'Reintegrado',
};

/** Cómo se colorea cada estado en el badge. */
const TONO_ESTADO: Record<EstadoPago, 'neutro' | 'aviso' | 'exito' | 'error'> = {
  iniciado: 'neutro',
  pago_pendiente_validacion: 'aviso',
  validado_humano: 'exito',
  rechazado: 'error',
  reintegrado: 'neutro',
};

type Filtro = EstadoPago | 'todos';

/**
 * Pagos y anticipos.
 *
 * Arriba, las cifras del día en una franja: lo que espera validación (la tarea que bloquea: mientras nadie valide, el
 * pago no cuenta), lo cobrado hoy y este mes, y lo que falta por cobrar en las órdenes (solo para quien tiene Órdenes).
 * Debajo, «Por cobrar por cliente» en barras (las cinco con más saldo y el resto sumado) y la tabla con sus filtros.
 *
 * Un pago puede ir a cuenta de una orden de la misma cliente: al validarlo baja el saldo de esa orden. Validar más que
 * el saldo avisa lo que queda a favor. Validar no toca la cita: confirmarla es otro paso, de recepción.
 *
 * Las lecturas van por la caché común (`recurso()`) y se refrescan solas. Registrar, validar, rechazar o unir a una
 * orden invalida `pagos`, `ordenes` (saldo y cartera) y `ejecutivo` (el resumen de dirección).
 */
@Component({
  selector: 'app-pagos',
  standalone: true,
  imports: [
    RouterLink,
    MatButtonModule,
    MatDialogModule,
    MatTooltipModule,
    TranslateModule,
    BadgeEstadoComponent,
    BarrasSimplesComponent,
    CabeceraPaginaComponent,
    EstadoVacioComponent,
    IconoComponent,
    CargandoMarcaComponent,
    AparecerDirective,
  ],
  templateUrl: './pagos.component.html',
  styleUrl: './pagos.component.scss',
})
export class PagosComponent {
  private pagos = inject(PagosService);
  private ordenes = inject(OrdenesService);
  private clientes = inject(ClientesService);
  private dialogo = inject(MatDialog);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private traductor = inject(TranslateService);
  private almacen = inject(AlmacenDatos);

  readonly filtro = signal<Filtro>('pago_pendiente_validacion');

  /** El filtro va en la clave: cada estado tiene su lista en la caché. */
  readonly lista = recurso(
    () => `pagos:lista:${this.filtro()}`,
    () => {
      const filtro = this.filtro();
      return this.pagos.listar(filtro === 'todos' ? undefined : filtro, 50);
    },
  );
  /** Las cifras de arriba. Si fallan, la tabla sigue y las cifras dicen «—». */
  readonly lecturaResumen = recurso('pagos:resumen', () => this.pagos.resumen());
  /** Lo que falta por cobrar en órdenes: solo para quien tiene Órdenes (los valores de las órdenes son de ese módulo). */
  readonly verOrdenes = this.sesion.puede('orden:leer');
  readonly lecturaCartera = recurso('ordenes:cartera', () => this.ordenes.cartera(), { cuando: () => this.verOrdenes });
  /** Los nombres son complementarios: si fallan, la lista sigue sirviendo. */
  readonly listaClientes = recurso('clientes:primeros-50', () => this.clientes.listar(undefined, 50));

  readonly items = computed<PagoVista[]>(() => this.lista.datos()?.items ?? []);
  readonly resumen = computed(() => this.lecturaResumen.datos());
  readonly cartera = computed(() => this.lecturaCartera.datos());
  /** Nombres de cliente, para no mostrar identificadores crudos. */
  private readonly nombres = computed(
    () => new Map([...(this.listaClientes.datos()?.items ?? []).map(p => [p.id, nombreCompleto(p)] as const), ...this.nombresExtra()]),
  );
  /** Los clientes de la tabla o de las barras que no están entre las primeras 50: se piden una vez cada una. */
  private readonly nombresExtra = signal(new Map<string, string>());
  private readonly pedidos = new Set<string>();

  constructor() {
    effect(() => {
      if (!this.listaClientes.datos() || !this.sesion.puede('cliente:leer')) return;
      const conocidos = this.nombres();
      const ids = [...this.items().map(p => p.clienteId), ...(this.cartera()?.items ?? []).slice(0, 5).map(f => f.clienteId)];
      for (const id of new Set(ids)) {
        if (conocidos.has(id) || this.pedidos.has(id)) continue;
        this.pedidos.add(id);
        this.clientes.obtener(id, { sinVelo: true }).subscribe({
          next: p => this.nombresExtra.update(m => new Map(m).set(id, nombreCompleto(p))),
          error: () => undefined,
        });
      }
    });
  }

  readonly puedeCrear = puedeEscribir(this.sesion, 'pago:leer');
  readonly puedeValidar = puedeEscribir(this.sesion, 'pago:leer');
  readonly puedeAdjuntar = puedeEscribir(this.sesion, 'pago:leer');
  /** El pago al que se le está subiendo un comprobante (apaga su botón mientras tanto). */
  readonly adjuntando = signal<string | null>(null);
  /** Por qué no se pudo adjuntar el último comprobante, en la fila de ese pago. Se borra al volver a intentarlo. */
  readonly errorAdjunto = signal<{ pagoId: string; mensaje: string } | null>(null);
  /** El pago cuyo comprobante se está abriendo (apaga su «Ver» mientras tanto). */
  readonly abriendo = signal<string | null>(null);

  readonly filtros: { valor: Filtro; etiqueta: string }[] = [
    { valor: 'pago_pendiente_validacion', etiqueta: ETIQUETA_ESTADO.pago_pendiente_validacion },
    { valor: 'iniciado', etiqueta: ETIQUETA_ESTADO.iniciado },
    { valor: 'validado_humano', etiqueta: 'Validados' },
    { valor: 'rechazado', etiqueta: 'Rechazados' },
    { valor: 'todos', etiqueta: 'Todos' },
  ];

  /** Cuántos pagos hay en cada filtro, del resumen: las mismas cuentas que la lista (ninguna trae demostraciones). */
  conteo(valor: Filtro): number | null {
    const r = this.resumen();
    if (!r) return null;
    if (valor === 'pago_pendiente_validacion') return r.porValidar.cantidad;
    if (valor === 'iniciado') return r.esperandoPago.cantidad;
    if (valor === 'validado_humano') return r.validados?.cantidad ?? null;
    if (valor === 'rechazado') return r.rechazados.cantidad;
    return r.todos?.cantidad ?? null;
  }

  /** Por cobrar por cliente: las cinco con más saldo y el resto sumado. */
  readonly barras = computed<FilaBarra[]>(() => {
    const filas = (this.cartera()?.items ?? []).filter(f => f.saldoCop > 0);
    return mayoresYOtros(
      filas,
      f => f.saldoCop,
      f => ({ clave: f.clienteId, etiqueta: this.nombreCliente(f.clienteId) }),
      valor => pesos(valor),
      n => `Otras ${n} ${n === 1 ? 'cliente' : 'clientes'}`,
    );
  });
  readonly clientesConSaldo = computed(() => (this.cartera()?.items ?? []).filter(f => f.saldoCop > 0).length);

  cambiarFiltro(valor: Filtro): void {
    // Cambia la clave: la lista de ese estado sale de la caché o se pide.
    this.filtro.set(valor);
  }

  /** Hora de la lista a la vista, para el aviso de refresco fallido. */
  horaLista(): string {
    const fecha = this.lista.actualizadoEn();
    return fecha ? horaNegocio(fecha.toISOString()) : '';
  }

  /** Lo que cambia con un pago: las colas de pagos, el saldo de las órdenes y el resumen de dirección. */
  private invalidar(): void {
    this.almacen.invalidar('pagos', 'ordenes', 'ejecutivo');
  }

  nombreCliente(clienteId: string): string {
    return this.nombres().get(clienteId) ?? 'Cliente';
  }

  monto(valor: number | undefined | null): string {
    return valor === undefined || valor === null ? '—' : pesos(valor);
  }

  fecha(iso: string): string {
    return fechaHoraNegocio(iso);
  }

  etiqueta(estado: EstadoPago): string {
    return ETIQUETA_ESTADO[estado];
  }

  tono(estado: EstadoPago): 'neutro' | 'aviso' | 'exito' | 'error' {
    return TONO_ESTADO[estado];
  }

  plural(n: number, uno: string, varios: string): string {
    return `${n} ${n === 1 ? uno : varios}`;
  }

  crear(): void {
    const referencia = this.dialogo.open(NuevoPagoComponent, {
      width: '36rem',
      maxWidth: '96vw',
      autoFocus: 'first-tabbable',
    });
    referencia.afterClosed().subscribe(resultado => {
      if (resultado) this.invalidar();
    });
  }

  /** Unir el pago a una orden del cliente, cambiarla o quitarla (con confirmación dentro del diálogo). */
  orden(pago: PagoVista): void {
    const datos: DatosUnirOrden = { pago, cliente: this.nombreCliente(pago.clienteId) };
    this.dialogo
      .open(UnirOrdenComponent, { data: datos, width: '34rem', maxWidth: '96vw', autoFocus: 'first-tabbable' })
      .afterClosed()
      .subscribe(cambio => {
        if (cambio) this.invalidar();
      });
  }

  /**
   * Validar exige confirmación y muestra el monto: es el punto en que una persona asume que el dinero entró. Si el pago
   * va a una orden y supera su saldo, la confirmación dice cuánto queda a favor del cliente.
   */
  validar(pago: PagoVista): void {
    if (!pago.ordenId) {
      this.confirmarValidacion(pago, []);
      return;
    }
    this.pagos.ordenesDeCliente(pago.clienteId).subscribe({
      next: lista => {
        const orden = lista.find(o => o.id === pago.ordenId);
        const avisos: string[] = [];
        if (orden) {
          const queda = orden.saldoCop - pago.montoCop;
          avisos.push(
            queda >= 0
              ? `Saldo de la orden N.º ${orden.numero}: pasa de ${pesos(orden.saldoCop)} a ${pesos(queda)}.`
              : `Este pago supera el saldo de la orden N.º ${orden.numero} (${pesos(orden.saldoCop)}): quedan ${pesos(-queda)} a favor del cliente.`,
          );
        }
        this.confirmarValidacion(pago, avisos, !!orden && pago.montoCop > orden.saldoCop);
      },
      error: () => this.confirmarValidacion(pago, []),
    });
  }

  private confirmarValidacion(pago: PagoVista, avisos: string[], excede = false): void {
    const datos: DatosConfirmar = {
      titulo: this.txt('PAGOS.VALIDAR_TITULO'),
      mensaje: this.txt('PAGOS.VALIDAR_MENSAJE'),
      detalle: `${this.nombreCliente(pago.clienteId)} · ${this.monto(pago.montoCop)} · ${pago.concepto}`,
      textoConfirmar: this.txt('PAGOS.VALIDAR'),
      avisos,
    };
    this.dialogo
      .open(ConfirmarDialogComponent, { data: datos, width: '30rem', maxWidth: '94vw' })
      .afterClosed()
      .subscribe(confirmado => {
        if (!confirmado) return;
        this.pagos.validar(pago.id, excede).subscribe({
          next: () => {
            this.notificador.exito(this.txt('PAGOS.VALIDADO'));
            this.invalidar();
          },
          error: (error: unknown) => this.notificador.error(error),
        });
      });
  }

  /**
   * Abre en otra pestaña el comprobante más reciente que tenga archivo, para revisarlo antes de validar. La pestaña se
   * abre en el clic (si no, el navegador la bloquea) y luego recibe el archivo; si se bloqueó igual, se descarga.
   */
  verComprobante(pago: PagoVista): void {
    if (this.abriendo()) return;
    this.abriendo.set(pago.id);
    const ventana = window.open('', '_blank');
    const fallar = (mensaje: string, comoAviso = false) => {
      this.abriendo.set(null);
      ventana?.close();
      if (comoAviso) this.notificador.aviso(mensaje);
      else this.notificador.error(null, mensaje);
    };
    this.pagos.comprobantes(pago.id).subscribe({
      next: lista => {
        const comprobante = lista.find(c => c.disponible);
        if (!comprobante) return fallar(this.txt('PAGOS.SIN_ARCHIVO'), true);
        this.pagos.archivoComprobante(pago.id, comprobante.id).subscribe({
          next: archivo => {
            this.abriendo.set(null);
            const url = URL.createObjectURL(archivo);
            if (ventana) ventana.location.href = url;
            else {
              const enlace = document.createElement('a');
              enlace.href = url;
              enlace.download = comprobante.nombreArchivo;
              enlace.click();
            }
            setTimeout(() => URL.revokeObjectURL(url), 60_000);
          },
          error: () => fallar(this.txt('PAGOS.ERROR_ABRIR')),
        });
      },
      error: () => fallar(this.txt('PAGOS.ERROR_ABRIR')),
    });
  }

  admiteComprobante(pago: PagoVista): boolean {
    return ADMITE_COMPROBANTE.has(pago.estado);
  }

  /** Sube el comprobante elegido: el pago queda «Por validar». No lo valida. */
  adjuntar(pago: PagoVista, evento: Event): void {
    const entrada = evento.target as HTMLInputElement;
    const archivo = entrada.files?.[0];
    entrada.value = '';
    if (!archivo || this.adjuntando()) return;
    this.adjuntando.set(pago.id);
    this.errorAdjunto.set(null);
    void leerComprobante(archivo).then(leido => {
      if ('error' in leido) {
        this.adjuntando.set(null);
        this.errorAdjunto.set({ pagoId: pago.id, mensaje: this.txt(leido.error) });
        return;
      }
      this.pagos
        .registrarComprobante(pago.id, { nombreArchivo: leido.nombre, tipoMime: leido.tipo, contenidoBase64: leido.contenido })
        .subscribe({
          next: conComprobante => {
            this.adjuntando.set(null);
            // El mismo archivo ya está en otro pago: se avisa, no se bloquea.
            if (conComprobante.aviso) this.notificador.aviso(`${this.txt('PAGOS.ADJUNTADO')} ${conComprobante.aviso}`);
            else this.notificador.exito(this.txt('PAGOS.ADJUNTADO'));
            this.invalidar();
          },
          error: (error: unknown) => {
            this.adjuntando.set(null);
            this.errorAdjunto.set({
              pagoId: pago.id,
              mensaje: esErrorApi(error) ? error.mensaje : this.txt('PAGOS.FORM.ERROR_COMPROBANTE'),
            });
          },
        });
    });
  }

  rechazar(pago: PagoVista): void {
    const referencia = this.dialogo.open(PedirTextoDialogComponent, {
      data: {
        titulo: this.txt('PAGOS.RECHAZAR_TITULO'),
        etiqueta: this.txt('PAGOS.MOTIVO'),
        ayuda: this.txt('PAGOS.MOTIVO_AYUDA'),
        minimo: MOTIVO_RECHAZO_MIN,
        maximo: MOTIVO_RECHAZO_MAX,
        textoConfirmar: this.txt('PAGOS.RECHAZAR'),
        destructivo: true,
      },
      width: '30rem',
      maxWidth: '94vw',
    });
    referencia.afterClosed().subscribe((motivo?: string) => {
      if (!motivo) return;
      this.pagos.rechazar(pago.id, motivo).subscribe({
        next: () => {
          this.notificador.exito(this.txt('PAGOS.RECHAZADO'));
          this.invalidar();
        },
        error: (error: unknown) => this.notificador.error(error),
      });
    });
  }

  private txt(clave: string, params?: Record<string, unknown>): string {
    return String(this.traductor.instant(clave, params));
  }
}
