import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { map, of, switchMap } from 'rxjs';
import {
  CAMPOS_FICHA_AGENTE,
  ETIQUETAS_CAMPO_AGENTE,
  MarcasPrecio,
  type CampoFichaAgente,
  type CampoPorConfirmar,
  type FichaAgenteEntrada,
  type FichaAgenteVista,
  type ServicioVista,
} from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../core/shared/components/ayuda/ayuda.component';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ServiciosService } from '../../../core/shared/services/servicios.service';
import { ProfesionalesServicioComponent } from './profesionales-servicio.component';
import { PreciosServicioComponent } from './precios/precios-servicio.component';

/** Las secciones de la ficha. */
export type PestanaServicio = 'datos' | 'agente' | 'precios' | 'profesionales';

export interface DatosServicio {
  servicio: ServicioVista | null;
  /** Quien administra «Servicios» (`servicio:administrar`): crea, edita y guarda. Sin él, la ficha es de consulta. */
  editable: boolean;
  /**
   * Ve «Precios y condiciones»: el precio de referencia, si el agente puede decirlo y los precios por cantidad,
   * rango o zona. Va con el mismo permiso; quien solo consulta no ve precios.
   */
  verPrecios: boolean;
  /** La sección con que se abre (por ejemplo, «Precios y condiciones» desde el botón de la fila). */
  pestana?: PestanaServicio;
  /** Categorías que ya existen en el catálogo; solo sugieren, no limitan. */
  categorias?: readonly string[];
}

/**
 * La ficha de un servicio en el único módulo «Servicios»: alta, edición y consulta,
 * por secciones (Datos, Lo que sabe el agente, Precios y condiciones, Profesionales). Lo que antes estaba repartido
 * entre «Servicios» (ver) y «Catálogo y precios» (editar y precios) vive aquí; «Guardar» guarda los datos, lo que
 * sabe el agente, el precio de referencia y si el agente puede decirlo. Los precios por cantidad, rango o zona se
 * guardan uno a uno en su formulario; quién lo atiende se ve y se cambia en la pestaña «Profesionales».
 *
 * La descripción pública es el texto con el que el agente responde por chat,
 * así que no puede contener el precio: se avisa mientras se escribe con el
 * mismo `MarcasPrecio` del contrato que usa el backend para rechazarlo, en vez
 * de dejar que el usuario descubra el error al guardar.
 *
 * Rediseño: campos con el estándar del CRM (`_campo.scss`,
 * etiqueta visible arriba y caja de 50px), en tres grupos —datos básicos,
 * descripción para clientes y lo que sabe el agente— a dos columnas cuando el
 * diálogo lo permite. Lo que se envía, los permisos y el trato del precio no
 * cambian: solo la presentación y cuándo se pinta un error (REGLAS.md).
 *
 * el código ya no se pide ni se envía (lo genera el backend).
 */
@Component({
  selector: 'app-formulario-servicio',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    MatDialogModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatCheckboxModule,
    MatProgressSpinnerModule,
    TranslateModule,
    CargandoMarcaComponent,
    IconoComponent,
    AyudaComponent,
    PreciosServicioComponent,
    ProfesionalesServicioComponent,
  ],
  templateUrl: './formulario-servicio.component.html',
  // Estilos propios: antes tomaba los del formulario de clientes y cualquier
  // cambio allí movía este diálogo sin que nadie lo viera.
  styleUrl: './formulario-servicio.component.scss',
})
export class FormularioServicioComponent {
  private traductor = inject(TranslateService);
  private fb = inject(FormBuilder);
  private servicios = inject(ServiciosService);
  private notificador = inject(NotificadorService);
  private referencia = inject(MatDialogRef<FormularioServicioComponent>);
  readonly datos = inject<DatosServicio>(MAT_DIALOG_DATA);

  private readonly marcas = new MarcasPrecio();

  readonly guardando = signal(false);
  readonly errorGeneral = signal('');
  /** Se pulsó «Guardar» al menos una vez: desde ahí, lo vacío también se marca. */
  readonly intentoEnviar = signal(false);

  /** Sugerencias del campo Categoría, para escribirla igual que las demás. */
  readonly categorias = this.datos.categorias ?? [];

  readonly esEdicion = !!this.datos.servicio;

  /** Las secciones que le tocan: precios solo con permiso; profesionales, cuando el servicio ya existe. */
  readonly pestanas: readonly { clave: PestanaServicio; rotulo: string }[] = [
    { clave: 'datos', rotulo: 'Datos' },
    { clave: 'agente', rotulo: 'Lo que sabe la IA' },
    ...(this.datos.verPrecios ? [{ clave: 'precios' as const, rotulo: 'Precios y condiciones' }] : []),
    ...(this.esEdicion ? [{ clave: 'profesionales' as const, rotulo: 'Profesionales' }] : []),
  ];
  readonly pestana = signal<PestanaServicio>(
    this.pestanas.some(p => p.clave === this.datos.pestana) ? this.datos.pestana! : 'datos',
  );

  // Sin código: no se pide ni se envía. El backend lo genera al
  // crear (`PROC-0001`…) y lo conserva al editar; otros módulos lo siguen usando.
  readonly formulario = this.fb.nonNullable.group({
    nombre: ['', [Validators.required.bind(Validators), Validators.minLength.bind(Validators)(2)]],
    categoria: [
      '',
      [Validators.required.bind(Validators), Validators.minLength.bind(Validators)(2)],
    ],
    descripcionPublica: [
      '',
      [Validators.required.bind(Validators), Validators.minLength.bind(Validators)(10)],
    ],
    precioReferenciaCop: [0, [Validators.required.bind(Validators), Validators.min.bind(Validators)(0)]],
    requiereAsesoria: [true],
    activo: [true],
    // «Servicio de alto valor», para el scoring. Va aparte (`PATCH …/alto-valor`) y no es un precio.
    altoValor: [false],
  });

  /**
   * CATALOGO-AGENTE: lo que el agente de IA sabe de este servicio. Va aparte del servicio
   * (`PUT /api/catalogo-agente/servicios/:id/ficha`) y se guarda justo después de él.
   * Lo marcado «por confirmar» se guarda, pero el agente no lo afirma.
   */
  readonly camposAgente = CAMPOS_FICHA_AGENTE;
  readonly etiquetasAgente = ETIQUETAS_CAMPO_AGENTE;
  readonly fichaCargando = signal(false);
  readonly porConfirmar = signal<ReadonlySet<CampoPorConfirmar>>(new Set());
  private fichaOriginal: FichaAgenteVista | null = null;

  readonly agente = this.fb.nonNullable.group({
    sinonimos: [''],
    paraQuien: [''],
    sesiones: [''],
    duracionServicio: [''],
    recuperacionCuidados: [''],
    resultados: [''],
    duracionEfecto: [''],
    contraindicaciones: [''],
    ademas: [''],
    pendientesNegocio: [''],
    codigosCatalogo: [''],
    precioDecible: [false],
  });

  constructor() {
    const servicio = this.datos.servicio;
    if (servicio) {
      this.formulario.patchValue({
        nombre: servicio.nombre,
        categoria: servicio.categoria,
        descripcionPublica: servicio.descripcionPublica,
        precioReferenciaCop: servicio.precioReferenciaCop ?? 0,
        requiereAsesoria: servicio.requiereAsesoria,
        activo: servicio.activo,
        altoValor: servicio.altoValor === true,
      });
    }
    // Sin administrar es de consulta: nada se edita y el precio no viaja (el servidor tampoco lo envía).
    if (!this.datos.editable) {
      this.formulario.disable();
      this.agente.disable();
    }
    if (servicio) this.cargarFicha(servicio.id);
  }

  private cargarFicha(id: string): void {
    this.fichaCargando.set(true);
    this.servicios.verFicha(id).subscribe({
      next: ficha => {
        this.fichaOriginal = ficha;
        const texto = (campo: CampoFichaAgente) => ficha[campo] ?? '';
        this.agente.patchValue({
          sinonimos: ficha.sinonimos.join(', '),
          paraQuien: texto('paraQuien'),
          sesiones: texto('sesiones'),
          duracionServicio: texto('duracionServicio'),
          recuperacionCuidados: texto('recuperacionCuidados'),
          resultados: texto('resultados'),
          duracionEfecto: texto('duracionEfecto'),
          contraindicaciones: texto('contraindicaciones'),
          ademas: texto('ademas'),
          pendientesNegocio: ficha.pendientesNegocio.join('\n'),
          codigosCatalogo: ficha.codigosCatalogo.join(', '),
          precioDecible: ficha.precioDecible,
        });
        this.porConfirmar.set(new Set(ficha.porConfirmar));
        this.fichaCargando.set(false);
      },
      error: () => {
        this.fichaCargando.set(false);
        this.errorGeneral.set(this.txt('SERVICIOS.AGENTE.ERROR_CARGAR'));
      },
    });
  }

  estaPorConfirmar(campo: CampoPorConfirmar): boolean {
    return this.porConfirmar().has(campo);
  }

  marcarPorConfirmar(campo: CampoPorConfirmar, marcado: boolean): void {
    const siguiente = new Set(this.porConfirmar());
    if (marcado) siguiente.add(campo);
    else siguiente.delete(campo);
    this.porConfirmar.set(siguiente);
  }

  /** La ficha tal como la espera el backend (`validarFichaAgente`). */
  private fichaParaGuardar(): FichaAgenteEntrada {
    const crudo = this.agente.getRawValue();
    const lista = (texto: string, separador: RegExp) =>
      texto
        .split(separador)
        .map(parte => parte.trim())
        .filter(Boolean);
    const texto = (valor: string) => valor.trim() || null;
    return {
      sinonimos: lista(crudo.sinonimos, /[,\n]/),
      paraQuien: texto(crudo.paraQuien),
      sesiones: texto(crudo.sesiones),
      duracionServicio: texto(crudo.duracionServicio),
      recuperacionCuidados: texto(crudo.recuperacionCuidados),
      resultados: texto(crudo.resultados),
      duracionEfecto: texto(crudo.duracionEfecto),
      contraindicaciones: texto(crudo.contraindicaciones),
      ademas: texto(crudo.ademas),
      precioDecible: this.datos.editable ? crudo.precioDecible : (this.fichaOriginal?.precioDecible ?? false),
      // Vacío = solo mayores de 18. El backend valida el rango (1 a 17) y responde el error en su campo.
      codigosCatalogo: lista(crudo.codigosCatalogo, /[,\s]+/),
      porConfirmar: [...this.porConfirmar()],
      pendientesNegocio: lista(crudo.pendientesNegocio, /\n/),
      // De dónde salió cada dato: se conserva tal como vino (lo puso la carga o una persona).
      fuentes: this.fichaOriginal?.fuentes ?? {},
    };
  }

  /** ¿La descripción pública delata el precio? Misma regla que el backend. */
  get descripcionLlevaPrecio(): boolean {
    const precio = Number(this.formulario.controls.precioReferenciaCop.value);
    const descripcion = this.formulario.controls.descripcionPublica.value;
    if (!precio || precio <= 0 || !descripcion) return false;
    return this.marcas.variantes(precio).some(marca => descripcion.includes(marca));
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

  mensajeServidor(campo: keyof typeof this.formulario.controls): string {
    const errores = this.formulario.controls[campo].errors;
    return typeof errores?.servidor === 'string' ? errores.servidor : '';
  }

  guardar(): void {
    this.intentoEnviar.set(true);
    // Mientras la ficha del agente carga (o si no cargó) no se guarda: se pisaría con campos vacíos.
    if (this.formulario.invalid || this.guardando() || this.descripcionLlevaPrecio || this.fichaCargando() || (this.esEdicion && !this.fichaOriginal)) {
      this.formulario.markAllAsTouched();
      // Lo que falta puede estar en otra sección: se abre la del primer error.
      const conError = (Object.keys(this.formulario.controls) as (keyof typeof this.formulario.controls)[]).find(c => this.formulario.controls[c].invalid);
      if (conError) this.pestana.set(this.pestanaDe(conError));
      else if (this.descripcionLlevaPrecio) this.pestana.set('datos');
      return;
    }
    this.errorGeneral.set('');
    this.guardando.set(true);
    const crudo = this.formulario.getRawValue();
    const cuerpo = {
      nombre: crudo.nombre.trim(),
      categoria: crudo.categoria.trim(),
      descripcionPublica: crudo.descripcionPublica.trim(),
      precioReferenciaCop: Number(crudo.precioReferenciaCop) || 0,
      requiereAsesoria: crudo.requiereAsesoria,
      activo: crudo.activo,
    };

    const peticion = this.esEdicion
      ? this.servicios.actualizar(this.datos.servicio?.id ?? '', cuerpo)
      : this.servicios.crear(cuerpo);
    const ficha = this.fichaParaGuardar();

    // la marca de alto valor viaja si cambió, si se crea marcada o si era la propuesta del CRM (guardar la
    // confirma, como dice la pista bajo la casilla). Al viajar deja de ser «Propuesto».
    const altoValorAntes = this.datos.servicio?.altoValor === true;
    const propuesta = altoValorAntes && this.datos.servicio?.altoValorPropuesto === true;
    const cambiaAltoValor = this.esEdicion ? crudo.altoValor !== altoValorAntes || propuesta : crudo.altoValor;

    // Primero el servicio; con su id, la ficha del agente y, si cambió, la marca de alto valor.
    peticion
      .pipe(
        switchMap(servicio => this.servicios.guardarFicha(servicio.id, ficha).pipe(map(() => servicio))),
        switchMap(servicio =>
          cambiaAltoValor ? this.servicios.marcarAltoValor(servicio.id, crudo.altoValor).pipe(map(() => servicio)) : of(servicio),
        ),
      )
      .subscribe({
      next: servicio => {
        this.guardando.set(false);
        this.notificador.exito(this.txt(this.esEdicion ? 'SERVICIOS.ACTUALIZADO' : 'SERVICIOS.CREADO'));
        this.referencia.close(servicio);
      },
      error: (fallo: unknown) => {
        this.guardando.set(false);
        if (!esErrorApi(fallo)) {
          this.errorGeneral.set(this.txt('SERVICIOS.FORM.ERROR_GUARDAR'));
          return;
        }
        let primera: PestanaServicio | null = null;
        for (const detalle of fallo.detalles) {
          // Los errores de la ficha del agente llegan con el nombre de su campo (sinonimos, sesiones…).
          const control = this.formulario.get(detalle.campo) ?? this.agente.get(detalle.campo);
          if (control) {
            control.setErrors({ servidor: detalle.mensaje });
            primera ??= this.pestanaDe(detalle.campo);
          }
        }
        if (primera) this.pestana.set(primera);
        this.errorGeneral.set(fallo.mensaje);
      },
    });
  }

  /** La sección donde vive un campo, para abrirla cuando trae un error. */
  private pestanaDe(campo: string): PestanaServicio {
    if ((campo === 'precioReferenciaCop' || campo === 'precioDecible') && this.datos.verPrecios) return 'precios';
    return campo in this.formulario.controls ? 'datos' : 'agente';
  }

  cancelar(): void {
    this.referencia.close();
  }

  /** Texto traducido, para los mensajes que no salen de una plantilla. */
  private txt(clave: string, params?: Record<string, unknown>): string {
    return String(this.traductor.instant(clave, params));
  }
}
