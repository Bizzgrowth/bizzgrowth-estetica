import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatAutocompleteModule } from '@angular/material/autocomplete';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { Subject, debounceTime, distinctUntilChanged, of, switchMap } from 'rxjs';
import { catchError } from 'rxjs/operators';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CONCEPTO_PAGO_MAX, CONCEPTO_PAGO_MIN, MONTO_PAGO_MAX_COP, type OrdenConSaldo, type ClienteVista, type ReservaEsperandoAbono } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ClientesService } from '../../../core/shared/services/clientes.service';
import { PagosService } from '../../../core/shared/services/pagos.service';
import { fechaHoraNegocio, nombreCompleto, pesos, telefonoLegible } from '../../../core/shared/utilidades/formato';
import { leerComprobante } from './leer-comprobante';

/** Para abrir el cobro desde una orden: el cliente y la orden ya elegidas. */
export interface DatosNuevoPago {
  clienteId: string;
  nombre: string;
  ordenId: string;
}

/**
 * Registra un cobro y, si ya hay comprobante, lo adjunta de una vez.
 *
 * Adjuntar el comprobante deja el pago esperando validación humana: no lo
 * aprueba. Se dice explícitamente en la pantalla para que
 * nadie suponga que con subir la foto el pago ya quedó validado.
 */
@Component({
  selector: 'app-nuevo-pago',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    MatDialogModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatAutocompleteModule,
    MatProgressSpinnerModule,
    TranslateModule,
    IconoComponent,
  ],
  templateUrl: './nuevo-pago.component.html',
  styleUrls: ['../clientes/formulario-cliente.component.scss', './nuevo-pago.component.scss'],
})
export class NuevoPagoComponent {
  private fb = inject(FormBuilder);
  private pagos = inject(PagosService);
  private clientes = inject(ClientesService);
  private notificador = inject(NotificadorService);
  private traductor = inject(TranslateService);
  private referencia = inject(MatDialogRef<NuevoPagoComponent>);
  private desdeOrden = inject<DatosNuevoPago | null>(MAT_DIALOG_DATA, { optional: true });

  readonly guardando = signal(false);
  readonly errorGeneral = signal('');
  readonly resultados = signal<ClienteVista[]>([]);
  readonly seleccionado = signal<ClienteVista | null>(null);
  /** Las órdenes emitidas del cliente elegida, con su saldo, y la elegida para abonar (vacío: sin orden). */
  readonly ordenes = signal<OrdenConSaldo[]>([]);
  readonly ordenId = signal('');
  /** Las reservas de la IA del cliente que esperan su abono, y la elegida (vacío: no es el abono de una reserva). */
  readonly reservas = signal<ReservaEsperandoAbono[]>([]);
  readonly reservaIaId = signal('');
  /** Comprobante elegido, ya leído en base64. */
  readonly comprobante = signal<{ nombre: string; tipo: string; contenido: string } | null>(null);
  /** Los topes de la API, para que el formulario no deje enviar lo que ella rechaza. */
  readonly conceptoMax = CONCEPTO_PAGO_MAX;
  readonly montoMax = MONTO_PAGO_MAX_COP;

  private readonly teclas = new Subject<string>();

  readonly formulario = this.fb.nonNullable.group({
    busqueda: [''],
    concepto: [
      'Abono de asesoría',
      [
        Validators.required.bind(Validators),
        Validators.minLength.bind(Validators)(CONCEPTO_PAGO_MIN),
        Validators.maxLength.bind(Validators)(CONCEPTO_PAGO_MAX),
      ],
    ],
    montoCop: [
      0,
      [Validators.required.bind(Validators), Validators.min.bind(Validators)(1), Validators.max.bind(Validators)(MONTO_PAGO_MAX_COP)],
    ],
  });

  constructor() {
    this.teclas
      .pipe(
        debounceTime(280),
        distinctUntilChanged(),
        switchMap(texto => {
          if (texto.trim().length < 2) return of({ items: [], siguienteCursor: null });
          return this.clientes
            .listar(texto, 10)
            .pipe(catchError(() => of({ items: [], siguienteCursor: null })));
        }),
        takeUntilDestroyed(),
      )
      .subscribe(lista => this.resultados.set(lista.items));
    // Abierto desde una orden: el cliente y la orden ya vienen elegidas.
    const datos = this.desdeOrden;
    if (datos) {
      this.elegir({ id: datos.clienteId } as ClienteVista, datos.nombre, datos.ordenId);
      this.formulario.controls.concepto.setValue('Abono a la orden');
    }
  }

  alEscribir(valor: string): void {
    this.seleccionado.set(null);
    this.ordenes.set([]);
    this.ordenId.set('');
    this.reservas.set([]);
    this.reservaIaId.set('');
    this.teclas.next(valor);
  }

  elegir(cliente: ClienteVista, nombre = nombreCompleto(cliente), ordenId?: string): void {
    this.seleccionado.set(cliente);
    this.formulario.controls.busqueda.setValue(nombre);
    this.resultados.set([]);
    // Sus órdenes con saldo: con una sola, se propone esa.
    this.pagos.ordenesDeCliente(cliente.id).subscribe({
      next: lista => {
        if (this.seleccionado()?.id !== cliente.id) return;
        this.ordenes.set(lista);
        const conSaldo = lista.filter(o => o.saldoCop > 0);
        this.ordenId.set(ordenId && lista.some(o => o.id === ordenId) ? ordenId : conSaldo.length === 1 ? conSaldo[0]!.id : '');
      },
      error: () => this.ordenes.set([]),
    });
    // Sus reservas de la IA que esperan abono: con una sola, se propone esa y su monto.
    this.pagos.reservasEsperandoAbono(cliente.id).subscribe({
      next: lista => {
        if (this.seleccionado()?.id !== cliente.id) return;
        this.reservas.set(lista);
        if (lista.length === 1 && !ordenId) this.elegirReserva(lista[0]!.id);
      },
      error: () => this.reservas.set([]),
    });
  }

  /** Al elegir la reserva, el concepto y el monto se proponen con los del abono (se pueden cambiar). */
  elegirReserva(id: string): void {
    this.reservaIaId.set(id);
    const r = this.reservas().find(x => x.id === id);
    if (!r) return;
    this.formulario.controls.concepto.setValue('Abono de asesoría');
    this.formulario.controls.montoCop.setValue(r.abonoCop);
  }

  /** «Asesoría ·, 09:00 a. m. · abono $150.000». */
  textoReserva(r: ReservaEsperandoAbono): string {
    return `${r.servicio ?? 'Asesoría'} · ${fechaHoraNegocio(r.inicio)} · abono ${pesos(r.abonoCop)}`;
  }

  /** «Orden N.º 12 · saldo $800.000». */
  textoOrden(orden: OrdenConSaldo): string {
    return `Orden N.º ${orden.numero} · saldo ${pesos(orden.saldoCop)}`;
  }

  /** Qué pasa con el saldo de la orden elegida cuando se valide este cobro. */
  efectoOrden(): string {
    const orden = this.ordenes().find(o => o.id === this.ordenId());
    if (!orden) return '';
    const queda = orden.saldoCop - (Number(this.formulario.controls.montoCop.value) || 0);
    return queda >= 0
      ? `Cuando se valide, el saldo de la orden pasa de ${pesos(orden.saldoCop)} a ${pesos(queda)}.`
      : `Supera el saldo de la orden: sobrarían ${pesos(-queda)} a favor del cliente.`;
  }

  nombre(cliente: ClienteVista): string {
    return nombreCompleto(cliente);
  }

  telefono(valor: string): string {
    return telefonoLegible(valor);
  }

  montoLegible(): string {
    return pesos(Number(this.formulario.controls.montoCop.value) || 0);
  }

  /** Revisa el archivo y lo lee a base64 (`leerComprobante`, el mismo de la lista de pagos). */
  elegirArchivo(evento: Event): void {
    const entrada = evento.target as HTMLInputElement;
    const archivo = entrada.files?.[0];
    if (!archivo) return;
    void leerComprobante(archivo).then(leido => {
      if ('error' in leido) {
        this.errorGeneral.set(this.txt(leido.error));
        entrada.value = '';
        return;
      }
      this.comprobante.set(leido);
      this.errorGeneral.set('');
    });
  }

  quitarComprobante(): void {
    this.comprobante.set(null);
  }

  guardar(): void {
    const cliente = this.seleccionado();
    if (!cliente) {
      this.errorGeneral.set(this.txt('AGENDA.CREAR.ELEGIR_CLIENTE'));
      return;
    }
    if (this.formulario.invalid || this.guardando()) {
      this.formulario.markAllAsTouched();
      return;
    }
    this.errorGeneral.set('');
    this.guardando.set(true);
    const crudo = this.formulario.getRawValue();

    this.pagos
      .crear({
        clienteId: cliente.id,
        ordenId: this.ordenId() || null,
        reservaIaId: this.reservaIaId() || null,
        concepto: crudo.concepto.trim(),
        montoCop: Number(crudo.montoCop),
      })
      .subscribe({
        next: pago => {
          const adjunto = this.comprobante();
          if (!adjunto) {
            this.guardando.set(false);
            this.notificador.exito(this.txt('PAGOS.CREADO'));
            this.referencia.close(pago);
            return;
          }
          // Con comprobante, el pago entra directo a la cola de validación.
          this.pagos
            .registrarComprobante(pago.id, {
              nombreArchivo: adjunto.nombre,
              tipoMime: adjunto.tipo,
              contenidoBase64: adjunto.contenido,
            })
            .subscribe({
              next: conComprobante => {
                this.guardando.set(false);
                // El mismo archivo ya está en otro pago: se avisa, no se bloquea.
                if (conComprobante.aviso) this.notificador.aviso(`${this.txt('PAGOS.CREADO_CON_COMPROBANTE')} ${conComprobante.aviso}`);
                else this.notificador.exito(this.txt('PAGOS.CREADO_CON_COMPROBANTE'));
                this.referencia.close(conComprobante);
              },
              error: (fallo: unknown) => {
                this.guardando.set(false);
                // El cobro sí se creó: se avisa para que no se registre dos veces.
                this.notificador.aviso(this.txt('PAGOS.FORM.COBRO_SIN_COMPROBANTE'));
                this.errorGeneral.set(
                  esErrorApi(fallo) ? fallo.mensaje : this.txt('PAGOS.FORM.ERROR_COMPROBANTE'),
                );
              },
            });
        },
        error: (fallo: unknown) => {
          this.guardando.set(false);
          if (!esErrorApi(fallo)) {
            this.errorGeneral.set(this.txt('PAGOS.FORM.ERROR_CREAR'));
            return;
          }
          for (const detalle of fallo.detalles) {
            const control = this.formulario.get(detalle.campo);
            if (control) control.setErrors({ servidor: detalle.mensaje });
          }
          this.errorGeneral.set(fallo.mensaje);
        },
      });
  }

  invalido(campo: 'concepto' | 'montoCop'): boolean {
    const control = this.formulario.controls[campo];
    return control.invalid && (control.dirty || control.touched);
  }

  cancelar(): void {
    this.referencia.close();
  }

  private txt(clave: string, params?: Record<string, unknown>): string {
    return String(this.traductor.instant(clave, params));
  }
}
