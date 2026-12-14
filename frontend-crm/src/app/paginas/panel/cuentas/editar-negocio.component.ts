import { Component, inject } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { Router } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import type { CuentaVista } from '@bizzgrowth-crm/contratos';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

export interface DatosEditarNegocio {
  /** El negocio a editar, o `null` para dar una de alta. */
  negocio: CuentaVista | null;
}

/**
 * Alta y edición de un negocio.
 *
 * Antes solo se pedía el nombre, con un diálogo genérico de texto: un negocio
 * en la lista no decía dónde queda, a quién llamar ni qué NIT lleva en sus
 * órdenes. Aquí se piden los datos que la identifican de verdad.
 *
 * Solo el nombre es obligatorio. El resto se completa cuando se tenga: pedirlo
 * todo en el alta hace que alguien invente un NIT para poder continuar, y un
 * dato inventado es peor que uno vacío.
 *
 * Rediseño: campos del estándar del CRM (`leads/_campo.scss`)
 * con la etiqueta encima, agrupados en identificación, ubicación, contacto y
 * notas, como «Nuevo servicio» y «Nuevo usuario». Lo que se valida y lo
 * que se envía no cambia.
 */
@Component({
  selector: 'app-editar-negocio',
  standalone: true,
  imports: [SELECTOR_CRM,
    ReactiveFormsModule,
    MatButtonModule,
    MatDialogModule,
    TranslateModule,
  ],
  templateUrl: './editar-negocio.component.html',
  styleUrl: './editar-negocio.component.scss',
})
export class EditarNegocioComponent {
  private fb = inject(FormBuilder);
  private referencia = inject(MatDialogRef<EditarNegocioComponent>);
  readonly datos = inject<DatosEditarNegocio>(MAT_DIALOG_DATA);

  /** la dirección y el teléfono son los de «Inteligencia artificial › Datos del negocio»; aquí solo se ven. */
  readonly rutaDatosNegocio = '/panel/ia/datos-del-negocio';
  readonly esNueva = this.datos.negocio === null;

  readonly formulario = this.fb.nonNullable.group({
    nombre: [
      this.datos.negocio?.nombre ?? '',
      [
        Validators.required.bind(Validators),
        Validators.minLength.bind(Validators)(3),
        Validators.maxLength.bind(Validators)(120),
      ],
    ],
    // El identificador tributario lleva dígito de verificación al final; el documento personal no.
    nit: [
      this.datos.negocio?.nit ?? '',
      [Validators.pattern.bind(Validators)(/^\d{6,12}(-\d)?$/)],
    ],
    ciudad: [this.datos.negocio?.ciudad ?? '', [Validators.maxLength.bind(Validators)(80)]],
    departamento: [this.datos.negocio?.departamento ?? ''],
    emailContacto: [
      this.datos.negocio?.emailContacto ?? '',
      [Validators.email.bind(Validators)],
    ],
    codigoRegistro: [
      this.datos.negocio?.codigoRegistro ?? '',
      [Validators.maxLength.bind(Validators)(40)],
    ],
    notas: [this.datos.negocio?.notas ?? '', [Validators.maxLength.bind(Validators)(2000)]],
  });

  invalido(campo: string): boolean {
    const control = this.formulario.get(campo);
    return !!control && control.invalid && control.touched;
  }

  guardar(): void {
    if (this.formulario.invalid) {
      this.formulario.markAllAsTouched();
      return;
    }
    const v = this.formulario.getRawValue();
    // Se envía todo, incluidas las cadenas vacías: en el backend, vacío
    // significa «bórralo», que es lo que espera quien limpia un campo.
    this.referencia.close({
      nombre: v.nombre.trim(),
      nit: v.nit.trim(),
      ciudad: v.ciudad.trim(),
      departamento: v.departamento.trim(),
      emailContacto: v.emailContacto.trim(),
      codigoRegistro: v.codigoRegistro.trim(),
      notas: v.notas.trim(),
    });
  }

  cancelar(): void {
    this.referencia.close();
  }

  private router = inject(Router);

  /** cierra el diálogo y abre «Datos del negocio», donde se editan la dirección y el teléfono. */
  irADatosNegocio(evento: Event): void {
    evento.preventDefault();
    this.referencia.close();
    void this.router.navigateByUrl(this.rutaDatosNegocio);
  }
}
