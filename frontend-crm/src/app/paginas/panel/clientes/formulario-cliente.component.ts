import { Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import {
  CANALES,
  ESTADOS_CLIENTE,
  LIMITES_CLIENTE,
  MODOS_COMUNICACION,
  SEXOS,
  TIPOS_DOCUMENTO,
  type ClienteVista,
} from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ClientesService } from '../../../core/shared/services/clientes.service';
import {
  ETIQUETA_CANAL,
  ETIQUETA_ESTADO_CLIENTE,
  ETIQUETA_MODO_COMUNICACION,
  ETIQUETA_SEXO,
  ETIQUETA_TIPO_DOCUMENTO,
} from '../../../core/shared/utilidades/formato';
import { mensajeDocumento, validadorDocumento } from '../../../core/shared/utilidades/documento';
import { largo } from '../../../core/shared/utilidades/largo';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

interface DatosFormulario {
  cliente?: ClienteVista;
  /** Teléfono fijado de antemano (al convertir un lead, por ejemplo). */
  telefonoFijo?: string;
}

/**
 * Alta y edición de la ficha del cliente.
 *
 * Reglas que se aplican aquí porque el backend también las exige: la cédula va
 * sin puntos ni dígito de verificación (la colombiana no lo tiene) y el celular
 * son 10 dígitos. Sin cédula no habrá cita, así que el campo se pide
 * desde el principio aunque el backend acepte la ficha sin él: se avisa en vez
 * de bloquear, porque recepción a veces completa después.
 *
 * Rediseño (mismo estándar que «Nuevo lead»): campos del CRM
 * (`leads/_campo.scss`, 50px con la etiqueta visible arriba) en lugar de los
 * `mat-form-field` de 56px más su línea de ayuda, que hacían el diálogo muy
 * alto; tres grupos en dos columnas que pasan a una en el celular. La API del
 * componente no cambia: recibe `{ cliente?, telefonoFijo? }` y cierra con el
 * cliente guardado. Lo abren la lista de clientes y la ficha 360.
 */
@Component({
  selector: 'app-formulario-cliente',
  standalone: true,
  imports: [SELECTOR_CRM,
    ReactiveFormsModule,
    MatDialogModule,
    MatButtonModule,
    MatProgressSpinnerModule,
    TranslateModule,
    IconoComponent,
  ],
  templateUrl: './formulario-cliente.component.html',
  // Hoja propia: `formulario-cliente.component.scss` la siguen usando otros
  // diálogos con `mat-form-field` (convertir lead y nuevo pago).
  styleUrl: './formulario-cliente-campos.scss',
})
export class FormularioClienteComponent {
  private traductor = inject(TranslateService);
  private fb = inject(FormBuilder);
  private clientes = inject(ClientesService);
  private notificador = inject(NotificadorService);
  private referencia = inject(MatDialogRef<FormularioClienteComponent>);
  readonly datos = inject<DatosFormulario | null>(MAT_DIALOG_DATA, { optional: true });

  readonly guardando = signal(false);
  readonly errorGeneral = signal('');
  /** Se pulsó «Guardar» al menos una vez: desde ahí, lo vacío también se marca. */
  readonly intentoEnviar = signal(false);

  readonly tiposDocumento = TIPOS_DOCUMENTO.map(valor => ({
    valor,
    etiqueta: ETIQUETA_TIPO_DOCUMENTO[valor] ?? valor,
  }));
  readonly sexos = SEXOS.map(valor => ({ valor, etiqueta: ETIQUETA_SEXO[valor] ?? valor }));
  readonly canales = CANALES.map(valor => ({ valor, etiqueta: ETIQUETA_CANAL[valor] ?? valor }));
  readonly modos = MODOS_COMUNICACION.map(valor => ({
    valor,
    etiqueta: ETIQUETA_MODO_COMUNICACION[valor] ?? valor,
  }));
  readonly estados = ESTADOS_CLIENTE.map(valor => ({
    valor,
    etiqueta: ETIQUETA_ESTADO_CLIENTE[valor] ?? valor,
  }));

  readonly esEdicion = !!this.datos?.cliente;
  /** Topes de cada texto, los mismos de la API: van como `maxlength` en el campo. */
  readonly limites = LIMITES_CLIENTE;

  readonly formulario = this.fb.nonNullable.group({
    nombres: ['', [Validators.required.bind(Validators), ...largo(LIMITES_CLIENTE.nombres)]],
    primerApellido: ['', [Validators.required.bind(Validators), ...largo(LIMITES_CLIENTE.primerApellido)]],
    segundoApellido: ['', largo(LIMITES_CLIENTE.segundoApellido)],
    tipoDocumento: ['CC'],
    // La regla del CRM según el tipo: CC/CE/TI, 6 a 10 dígitos; PA, letras y números de 5 a 20 (auditoría F2-3).
    documento: ['', [validadorDocumento()]],
    telefono: [
      '',
      [Validators.required.bind(Validators), Validators.pattern.bind(Validators)(/^3\d{9}$/)],
    ],
    email: ['', [Validators.email.bind(Validators)]],
    fechaNacimiento: [''],
    sexoGenero: [''],
    // Los mismos largos que exige la API (`LIMITES_CLIENTE`), cuando viene con contenido.
    direccion: ['', largo(LIMITES_CLIENTE.direccion)],
    canalOrigen: ['whatsapp'],
    notasComerciales: ['', largo(LIMITES_CLIENTE.notasComerciales)],
    modoComunicacion: ['formal'],
    estado: ['activo'],
  });

  constructor() {
    // El número se revalida al cambiar el tipo (un pasaporte admite letras; una cédula, no).
    this.formulario.controls.tipoDocumento.valueChanges
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.formulario.controls.documento.updateValueAndValidity());
    const cliente = this.datos?.cliente;
    if (cliente) {
      this.formulario.patchValue({
        nombres: cliente.nombres,
        primerApellido: cliente.primerApellido,
        segundoApellido: cliente.segundoApellido ?? '',
        tipoDocumento: cliente.tipoDocumento ?? 'CC',
        documento: cliente.documento ?? '',
        telefono: cliente.telefono.replace(/\D/g, '').slice(-10),
        email: cliente.email ?? '',
        fechaNacimiento: cliente.fechaNacimiento ?? '',
        sexoGenero: cliente.sexoGenero ?? '',
        direccion: cliente.direccion ?? '',
        canalOrigen: cliente.canalOrigen,
        notasComerciales: cliente.notasComerciales ?? '',
        modoComunicacion: cliente.modoComunicacion,
        estado: cliente.estado,
      });
    }
    if (this.datos?.telefonoFijo) {
      this.formulario.controls.telefono.setValue(
        this.datos.telefonoFijo.replace(/\D/g, '').slice(-10),
      );
      this.formulario.controls.telefono.disable();
    }
  }

  /** Con pasaporte, el número lleva letras: sin teclado numérico y hasta 20 caracteres. */
  esPasaporte(): boolean {
    return this.formulario.controls.tipoDocumento.value === 'PA';
  }

  /** El mensaje del CRM para un número que no cumple la regla de su tipo. */
  errorDocumento(): string {
    return mensajeDocumento(this.formulario.controls.documento);
  }

  /** Sin cédula el cliente no podrá agendar: se avisa, no se bloquea. */
  get faltaDocumento(): boolean {
    return !this.formulario.controls.documento.value;
  }

  /**
   * Cuándo se pinta el error de un campo (REGLAS.md, campo de formulario):
   * - lo que dijo el servidor, siempre;
   * - todo, después de intentar guardar;
   * - antes, solo un valor mal escrito al salir del campo. Un campo vacío que
   *   apenas se recorrió con el tabulador no es un error todavía.
   */
  invalido(campo: keyof typeof this.formulario.controls): boolean {
    const control = this.formulario.controls[campo];
    if (!control.invalid) return false;
    if (control.hasError('servidor') || this.intentoEnviar()) return true;
    return control.touched && String(control.value ?? '').trim() !== '';
  }

  guardar(): void {
    this.intentoEnviar.set(true);
    if (this.formulario.invalid || this.guardando()) {
      this.formulario.markAllAsTouched();
      return;
    }
    this.errorGeneral.set('');
    this.guardando.set(true);

    const crudo = this.formulario.getRawValue();
    const cuerpo = {
      nombres: crudo.nombres.trim(),
      primerApellido: crudo.primerApellido.trim(),
      segundoApellido: crudo.segundoApellido.trim() || null,
      tipoDocumento: crudo.documento ? crudo.tipoDocumento : null,
      documento: crudo.documento || null,
      telefono: crudo.telefono,
      email: crudo.email.trim() || null,
      fechaNacimiento: crudo.fechaNacimiento || null,
      sexoGenero: crudo.sexoGenero || null,
      direccion: crudo.direccion.trim() || null,
      canalOrigen: crudo.canalOrigen,
      notasComerciales: crudo.notasComerciales.trim() || null,
      modoComunicacion: crudo.modoComunicacion,
      estado: crudo.estado,
    };

    const peticion = this.esEdicion
      ? this.clientes.actualizar(this.datos?.cliente?.id ?? '', cuerpo)
      : this.clientes.crear(cuerpo);

    peticion.subscribe({
      next: cliente => {
        this.guardando.set(false);
        this.notificador.exito(this.txt(this.esEdicion ? 'CLIENTES.ACTUALIZADO' : 'CLIENTES.CREADO'));
        this.referencia.close(cliente);
      },
      error: (fallo: unknown) => {
        this.guardando.set(false);
        if (!esErrorApi(fallo)) {
          this.errorGeneral.set(this.txt('CLIENTES.FORM.ERROR_GUARDAR'));
          return;
        }
        // Los errores por campo se pintan en el campo; el resto arriba.
        for (const detalle of fallo.detalles) {
          const control = this.formulario.get(detalle.campo);
          if (control) control.setErrors({ servidor: detalle.mensaje });
        }
        this.errorGeneral.set(fallo.mensaje);
      },
    });
  }

  /** Mensaje del backend para un campo, si lo hubo. */
  mensajeServidor(campo: keyof typeof this.formulario.controls): string {
    const errores = this.formulario.controls[campo].errors;
    return typeof errores?.servidor === 'string' ? errores.servidor : '';
  }

  cancelar(): void {
    this.referencia.close();
  }

  /** Texto traducido, para los mensajes que no salen de una plantilla. */
  private txt(clave: string, params?: Record<string, unknown>): string {
    return String(this.traductor.instant(clave, params));
  }
}
