import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators, type ValidatorFn } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { TranslateModule } from '@ngx-translate/core';
import type { EscalarAProtocolo, ProtocoloEdicion, ProtocoloVista, TipoHitoProtocolo } from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../core/shared/components/ayuda/ayuda.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ProtocolosService } from '../../../core/shared/services/protocolos.service';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

/** Lo que recibe el diálogo: el protocolo vigente (o `null` para crear uno) y el catálogo para enlazarlo. */
export interface DatosEditarProtocolo {
  protocolo: ProtocoloVista | null;
  servicios: { id: string; nombre: string }[];
}

/** con lo que empieza un protocolo nuevo: un paso, la llamada del día 1. Lo crea el negocio: ya va confirmado. */
const PROTOCOLO_NUEVO: ProtocoloVista = {
  id: '',
  codigo: '',
  nombre: '',
  descripcion: '',
  version: 0,
  confirmadoPorNegocio: true,
  fuente: '',
  servicioId: null,
  servicioNombre: null,
  hitos: [
    { id: '', orden: 1, nombre: '¿Cómo sigues?', tipo: 'seguimiento', diasDesdeServicio: 1, ventanaDias: 0, pideFoto: false, guiaMensaje: '', escalarA: 'profesional' },
  ],
};

export const TIPOS_PASO: readonly { valor: TipoHitoProtocolo; etiqueta: string }[] = [
  { valor: 'seguimiento', etiqueta: 'Seguimiento' },
  { valor: 'control', etiqueta: 'Control con el mismo profesional' },
  { valor: 'reactivacion', etiqueta: 'Aviso de nueva aplicación' },
];

/** A quién se escala un paso, en palabras del negocio. */
export const ESCALAR_A_PASO: readonly { valor: EscalarAProtocolo; etiqueta: string }[] = [
  { valor: 'profesional', etiqueta: 'El profesional que hizo el servicio' },
  { valor: 'auxiliar', etiqueta: 'Auxiliar' },
  { valor: 'recepcion', etiqueta: 'Recepción' },
  { valor: 'asesor', etiqueta: 'Asesora comercial' },
];

/** Tope de un paso, el mismo del backend: cinco años desde el servicio. */
const DIAS_MAXIMOS = 1825;

// Los validadores se envuelven en flechas: pasarlos por referencia pierde su `this` (regla unbound-method).
const obligatorio: ValidatorFn = control => Validators.required(control);
const texto = (minimo: number, maximo: number): ValidatorFn[] => [
  control => Validators.minLength(minimo)(control),
  control => Validators.maxLength(maximo)(control),
];
const entre = (minimo: number, maximo: number): ValidatorFn[] => [
  obligatorio,
  control => Validators.min(minimo)(control),
  control => Validators.max(maximo)(control),
];

/** Un paso como se compara para saber si nace una versión nueva (mismo criterio que el backend). */
function claveDePasos(pasos: ProtocoloEdicion['hitos']): string {
  return JSON.stringify(
    [...pasos]
      .map(p => [
        p.nombre.replace(/\s+/g, ' ').trim(),
        p.tipo,
        Number(p.diasDesdeServicio),
        Number(p.ventanaDias),
        p.pideFoto,
        p.guiaMensaje.trim(),
        p.escalarA ?? 'profesional',
      ])
      .sort((a, b) => Number(a[2]) - Number(b[2])),
  );
}

/**
 * Crear o editar un protocolo: el negocio cambia los pasos, el
 * servicio que lo abre y si ya confirmó las cifras, sin tocar código.
 *
 * Si cambian los pasos, el servidor crea una versión nueva: los clientes que
 * ya empezaron siguen con su calendario. Se avisa aquí, antes de guardar, solo
 * cuando los pasos cambiaron.
 */
@Component({
  selector: 'app-editar-protocolo',
  standalone: true,
  imports: [SELECTOR_CRM, ReactiveFormsModule, MatButtonModule, MatDialogModule, TranslateModule, IconoComponent, AyudaComponent],
  templateUrl: './editar-protocolo.component.html',
  styleUrl: './editar-protocolo.component.scss',
})
export class EditarProtocoloComponent {
  private fb = inject(FormBuilder);
  private servicio = inject(ProtocolosService);
  private notificador = inject(NotificadorService);
  private referencia = inject(MatDialogRef<EditarProtocoloComponent>);
  readonly datos = inject<DatosEditarProtocolo>(MAT_DIALOG_DATA);
  /** sin protocolo, el diálogo crea uno. */
  readonly esNuevo = this.datos.protocolo === null;
  private readonly base: ProtocoloVista = this.datos.protocolo ?? PROTOCOLO_NUEVO;
  /** La versión que nace si cambian los pasos de uno que ya existe. */
  readonly versionSiguiente = this.base.version + 1;

  readonly tipos = TIPOS_PASO;
  readonly escalarA = ESCALAR_A_PASO;
  readonly diasMaximos = DIAS_MAXIMOS;
  readonly guardando = signal(false);
  readonly intentoGuardar = signal(false);

  private readonly pasosOriginales = claveDePasos(
    this.base.hitos.map(h => ({
      nombre: h.nombre,
      tipo: h.tipo as TipoHitoProtocolo,
      diasDesdeServicio: h.diasDesdeServicio,
      ventanaDias: h.ventanaDias,
      pideFoto: h.pideFoto,
      guiaMensaje: h.guiaMensaje ?? '',
      escalarA: h.escalarA ?? 'profesional',
    })),
  );

  readonly formulario = this.fb.nonNullable.group({
    nombre: [this.base.nombre, [obligatorio, ...texto(3, 120)]],
    descripcion: [this.base.descripcion, texto(0, 1000)],
    servicioId: [this.base.servicioId ?? ''],
    confirmadoPorNegocio: [this.base.confirmadoPorNegocio],
    pasos: this.fb.array(
      this.base.hitos.map(h =>
        this.paso({
          nombre: h.nombre,
          tipo: h.tipo as TipoHitoProtocolo,
          diasDesdeServicio: h.diasDesdeServicio,
          ventanaDias: h.ventanaDias,
          pideFoto: h.pideFoto,
          guiaMensaje: h.guiaMensaje ?? '',
          escalarA: h.escalarA ?? 'profesional',
        }),
      ),
    ),
  });

  private readonly valores = toSignal(this.formulario.valueChanges, { initialValue: this.formulario.getRawValue() });

  /** ¿Cambiaron los pasos? Entonces guardar crea una versión nueva (al crear no aplica). */
  readonly cambianPasos = computed(() => {
    this.valores();
    return !this.esNuevo && claveDePasos(this.formulario.getRawValue().pasos) !== this.pasosOriginales;
  });

  get pasos() {
    return this.formulario.controls.pasos;
  }

  private paso(valor: ProtocoloEdicion['hitos'][number]) {
    return this.fb.nonNullable.group({
      nombre: [valor.nombre, [obligatorio, ...texto(3, 120)]],
      tipo: [valor.tipo, [obligatorio]],
      diasDesdeServicio: [valor.diasDesdeServicio, entre(0, DIAS_MAXIMOS)],
      ventanaDias: [valor.ventanaDias, entre(0, 365)],
      pideFoto: [valor.pideFoto],
      guiaMensaje: [valor.guiaMensaje, texto(0, 1000)],
      escalarA: [valor.escalarA ?? ('profesional' as EscalarAProtocolo), [obligatorio]],
    });
  }

  agregarPaso(): void {
    this.pasos.push(
      this.paso({ nombre: '', tipo: 'control', diasDesdeServicio: 30, ventanaDias: 2, pideFoto: false, guiaMensaje: '', escalarA: 'profesional' }),
    );
  }

  quitarPaso(indice: number): void {
    if (this.pasos.length <= 1) return;
    this.pasos.removeAt(indice);
  }

  /** Error de un paso, en palabras, para mostrarlo debajo de la fila. */
  errorDePaso(indice: number): string {
    const grupo = this.pasos.at(indice);
    if (!grupo || (!grupo.touched && !this.intentoGuardar())) return '';
    const c = grupo.controls;
    if (c.nombre.invalid) return 'El nombre va de 3 a 120 caracteres.';
    if (c.diasDesdeServicio.invalid) return `Los días van de 0 a ${DIAS_MAXIMOS}.`;
    if (c.ventanaDias.invalid) return 'El margen va de 0 a 365 días.';
    return '';
  }

  guardar(): void {
    this.intentoGuardar.set(true);
    if (this.formulario.invalid || this.guardando()) {
      this.formulario.markAllAsTouched();
      return;
    }
    const valor = this.formulario.getRawValue();
    const edicion: ProtocoloEdicion = {
      nombre: valor.nombre.trim(),
      descripcion: valor.descripcion.trim(),
      servicioId: valor.servicioId || null,
      confirmadoPorNegocio: valor.confirmadoPorNegocio,
      hitos: valor.pasos.map(p => ({
        nombre: p.nombre.trim(),
        tipo: p.tipo,
        diasDesdeServicio: Number(p.diasDesdeServicio),
        ventanaDias: Number(p.ventanaDias),
        pideFoto: p.pideFoto,
        guiaMensaje: p.guiaMensaje.trim(),
        escalarA: p.escalarA,
      })),
    };
    this.guardando.set(true);
    const peticion = this.esNuevo ? this.servicio.crear(edicion) : this.servicio.guardar(this.base.id, edicion);
    peticion.subscribe({
      next: guardado => {
        this.guardando.set(false);
        this.notificador.exito(
          this.esNuevo
            ? `«${guardado.nombre}» creado.`
            : guardado.version > this.base.version
              ? `Guardado como versión ${guardado.version}. Los clientes que ya empezaron siguen con su calendario.`
              : 'Guardado.',
        );
        this.referencia.close(true);
      },
      error: (error: unknown) => {
        this.guardando.set(false);
        this.notificador.error(error);
      },
    });
  }

  cancelar(): void {
    this.referencia.close(false);
  }
}
