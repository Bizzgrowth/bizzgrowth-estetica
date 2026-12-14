import { Component, OnInit, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators, type ValidatorFn } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import type { PlantillaWhatsappVista, ResumenListaCampana, SegmentoCampanaVista, VistaPreviaSegmento } from '@bizzgrowth-crm/contratos';
import { MAXIMO_CARACTERES_LISTA, MAXIMO_FILAS_LISTA, NOMBRE_CATEGORIA_PLANTILLA } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SupervisionService } from '../../../core/shared/services/supervision.service';
import { ErrorArchivoLista, textoDeArchivoLista } from './leer-xlsx';
import { PlantillasWhatsappService } from './plantillas-whatsapp.service';
import { SegmentacionCampanasService } from './segmentacion-campanas.service';
import { SegmentoCampanaComponent } from './segmento-campana.component';
import { MOTIVO_CORTO, plantillaUsable } from './textos-campanas';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';
import { ArchivoComponent } from '../../../core/shared/components/archivo/archivo.component';
import { ZONA } from '../../../core/shared/utilidades/formato';

/** Segmentos disponibles. Salen del ciclo del cliente (P4). */
const SEGMENTOS = [
  'no_asistio',
  'valorado_sin_servicio',
  'parcial_con_saldo',
  'control_vencido',
  'reactivacion_vida_util',
] as const;

export type TipoPublico = 'lista' | 'ciclo' | 'guardado';

/** lo que hace falta de una campaña para editarla (viene de la lista). */
export interface DatosEditarCampana {
  campana: {
    id: string;
    nombre: string;
    mensaje: string;
    segmento: string;
    segmentoGuardado?: { id: string; nombre: string } | null;
    plantilla?: { id: string } | null;
    exclusionEtapasPropia?: boolean;
    etapasExcluidas?: string[];
  };
}

/**
 * Redacción de una campaña (P5).
 *
 * La nota sobre el texto está a la vista mientras se escribe.: los
 * precios y las ofertas valen; lo delicado (promesas de
 * resultado) no impide guardar, lo verá como aviso quien apruebe.
 *
 * El público es una lista del negocio, un segmento del ciclo del
 * cliente o un segmento guardado, con su conteo y lo que queda fuera
 * por motivo. La plantilla de WhatsApp: solo las aprobadas por Meta en la
 * línea de las campañas, con su categoría; con plantilla, el mensaje es
 * su cuerpo.
 *
 * la lista es un Excel o un CSV con teléfono y nombre. Se lee en el
 * navegador (`leer-xlsx.ts`) y se revisa en el servidor antes de guardar
 * (cuántas filas, cuáles no valen, repetidas, cuántas ya están y cuántas son
 * nuevas). Al guardar se crea su segmento, la campaña y se calcula a quién le
 * llegaría y quién queda fuera y por qué: queda lista para que otra persona la
 * apruebe.
 */
@Component({
  selector: 'app-formulario-campana',
  standalone: true,
  imports: [ArchivoComponent, SELECTOR_CRM,
    ReactiveFormsModule,
    MatButtonModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    TranslateModule,
    IconoComponent,
  ],
  templateUrl: './formulario-campana.component.html',
  styleUrl: './formulario-campana.component.scss',
})
export class FormularioCampanaComponent implements OnInit {
  private fb = inject(FormBuilder);
  private segmentacion = inject(SegmentacionCampanasService);
  private plantillasServicio = inject(PlantillasWhatsappService);
  private supervision = inject(SupervisionService);
  private dialogo = inject(MatDialog);
  private notificador = inject(NotificadorService);
  private traductor = inject(TranslateService);
  private referencia = inject(MatDialogRef<FormularioCampanaComponent>);
  /** con datos, el formulario edita un borrador en vez de crear. */
  private datos = inject<DatosEditarCampana | null>(MAT_DIALOG_DATA, { optional: true });
  readonly editando = this.datos?.campana ?? null;

  readonly segmentos = SEGMENTOS;
  readonly guardando = signal(false);

  /** por defecto, una lista del negocio; o un segmento del ciclo del cliente o uno guardado. */
  readonly tipoPublico = signal<TipoPublico>('lista');
  readonly guardados = signal<SegmentoCampanaVista[]>([]);
  readonly segmentoGuardadoId = signal('');
  readonly vista = signal<VistaPreviaSegmento | null>(null);
  /** solo las aprobadas por Meta. */
  readonly plantillas = signal<PlantillaWhatsappVista[]>([]);
  readonly plantillaId = signal('');
  readonly nombreCategoria = NOMBRE_CATEGORIA_PLANTILLA;
  readonly motivoCorto = MOTIVO_CORTO;

  /** el archivo elegido, su texto (como CSV), su revisión y, ya guardado, su segmento (para no crearlo dos veces). */
  readonly archivo = signal<string | null>(null);
  readonly contenidoLista = signal<string | null>(null);
  readonly resumenLista = signal<ResumenListaCampana | null>(null);
  readonly revisando = signal(false);
  readonly errorLista = signal<string | null>(null);
  readonly maximoFilas = MAXIMO_FILAS_LISTA;
  private listaGuardada: { contenido: string; segmentoId: string } | null = null;

  private entre = (minimo: number, maximo: number): ValidatorFn[] => [
    control => Validators.required(control),
    control => Validators.minLength(minimo)(control),
    control => Validators.maxLength(maximo)(control),
  ];

  private obligatorio: ValidatorFn[] = [control => Validators.required(control)];

  readonly formulario = this.fb.group({
    nombre: ['', this.entre(3, 160)],
    segmento: ['no_asistio', this.obligatorio],
    mensaje: ['', this.entre(10, 1000)],
  });

  ngOnInit(): void {
    const editada = this.editando;
    if (editada) {
      this.formulario.patchValue({ nombre: editada.nombre, mensaje: editada.mensaje, segmento: editada.segmentoGuardado ? 'no_asistio' : editada.segmento });
      if (editada.segmentoGuardado) {
        this.tipoPublico.set('guardado');
        this.segmentoGuardadoId.set(editada.segmentoGuardado.id);
      } else {
        this.tipoPublico.set('ciclo');
      }
      if (editada.plantilla) this.plantillaId.set(editada.plantilla.id);
    }
    this.segmentacion.segmentos().subscribe({
      next: lista => this.guardados.set(lista.items),
      error: () => this.guardados.set([]),
    });
    // solo las plantillas de la bandeja por la que salen las campañas (su WABA); el servidor filtra.
    this.plantillasServicio.listar('campana').subscribe({
      next: lista => {
        this.plantillas.set(lista.items.filter(p => plantillaUsable(p.estado) && !p.esEjemplo));
        // al editar una campaña con plantilla, el mensaje es su cuerpo y no se toca.
        if (this.plantillaId() && this.plantillaElegida()) this.formulario.controls.mensaje.disable();
      },
      error: () => this.plantillas.set([]),
    });
  }

  elegirTipo(tipo: TipoPublico): void {
    this.tipoPublico.set(tipo);
    this.vista.set(null);
  }

  elegirSegmento(elegido: string): void {
    this.segmentoGuardadoId.set(elegido);
    this.verAlcance();
  }

  /** Conteo del segmento guardado elegido, con las exclusiones por defecto. */
  verAlcance(): void {
    const segmentoId = this.segmentoGuardadoId();
    this.vista.set(null);
    if (!segmentoId) return;
    this.segmentacion.vistaPrevia({ segmentoId }).subscribe({
      next: vista => this.vista.set(vista),
      error: (error: unknown) => this.notificador.error(error),
    });
  }

  /** lee el archivo (Excel o CSV) en el navegador y lo revisa en el servidor, sin guardar nada. */
  async elegirArchivo(evento: Event): Promise<void> {
    const archivo = (evento.target as HTMLInputElement).files?.[0];
    await this.revisarArchivo(archivo ?? null);
  }

  async revisarArchivo(archivo: File | null): Promise<void> {
    this.resumenLista.set(null);
    this.contenidoLista.set(null);
    this.errorLista.set(null);
    this.archivo.set(archivo?.name ?? null);
    if (!archivo) return;
    this.revisando.set(true);
    let contenido: string;
    try {
      contenido = await textoDeArchivoLista(archivo);
    } catch (error) {
      this.revisando.set(false);
      this.errorLista.set(
        error instanceof ErrorArchivoLista ? error.message : 'No pudimos leer el archivo. Guárdalo como Excel (.xlsx) o como CSV e inténtalo otra vez.',
      );
      return;
    }
    if (contenido.length > MAXIMO_CARACTERES_LISTA) {
      this.revisando.set(false);
      this.errorLista.set(`El archivo es demasiado grande: hasta ${MAXIMO_FILAS_LISTA.toLocaleString('es-CO')} filas por lista. Pártelo en varias.`);
      return;
    }
    this.segmentacion.revisarLista(contenido).subscribe({
      next: resumen => {
        this.revisando.set(false);
        this.contenidoLista.set(contenido);
        this.resumenLista.set(resumen);
      },
      error: (error: unknown) => {
        this.revisando.set(false);
        this.errorLista.set(mensajeDe(error, 'No pudimos revisar la lista. Vuelve a intentarlo en un momento.'));
      },
    });
  }

  /** Las primeras líneas con problema, para buscarlas en el archivo. */
  lineas(lista: number[], total: number): string {
    const texto = lista.join(', ');
    return total > lista.length ? `${texto}…` : texto;
  }

  nuevoSegmento(): void {
    const referencia = this.dialogo.open(SegmentoCampanaComponent, { width: '48rem', maxWidth: '96vw', autoFocus: 'first-tabbable' });
    referencia.afterClosed().subscribe((segmento: SegmentoCampanaVista | undefined) => {
      if (!segmento) return;
      this.guardados.set([segmento, ...this.guardados()]);
      this.segmentoGuardadoId.set(segmento.id);
      this.verAlcance();
    });
  }

  /** Con plantilla, el mensaje es su cuerpo y no se edita: quien aprueba lee lo que de verdad sale. */
  elegirPlantilla(id: string): void {
    this.plantillaId.set(id);
    const plantilla = this.plantillas().find(p => p.id === id);
    const mensaje = this.formulario.controls.mensaje;
    if (plantilla) {
      mensaje.setValue(plantilla.cuerpo);
      mensaje.disable();
    } else {
      mensaje.enable();
    }
  }

  plantillaElegida(): PlantillaWhatsappVista | null {
    return this.plantillas().find(p => p.id === this.plantillaId()) ?? null;
  }

  etiquetaSegmento(segmento: string): string {
    return String(this.traductor.instant(`CAMPANAS.SEGMENTO_${segmento.toUpperCase()}`));
  }

  ayudaSegmento(segmento: string): string {
    return String(this.traductor.instant(`CAMPANAS.AYUDA_${segmento.toUpperCase()}`));
  }

  /** ¿Está todo lo del público para guardar? */
  publicoListo(): boolean {
    if (this.tipoPublico() === 'lista') return (this.resumenLista()?.validas ?? 0) > 0;
    if (this.tipoPublico() === 'guardado') return Boolean(this.segmentoGuardadoId());
    return true;
  }

  guardar(): void {
    if (this.formulario.invalid || !this.publicoListo() || this.guardando() || this.revisando()) {
      this.formulario.markAllAsTouched();
      return;
    }
    this.guardando.set(true);
    if (this.tipoPublico() !== 'lista') {
      this.crearCampana(
        this.tipoPublico() === 'guardado' ? { segmentoGuardadoId: this.segmentoGuardadoId() } : { segmento: this.formulario.getRawValue().segmento! },
        false,
      );
      return;
    }
    // primero la lista (su segmento y los leads nuevos), luego la campaña y su alcance.
    const contenido = this.contenidoLista()!;
    if (this.listaGuardada?.contenido === contenido) {
      this.crearCampana({ segmentoGuardadoId: this.listaGuardada.segmentoId }, true);
      return;
    }
    const nombre = (this.formulario.getRawValue().nombre ?? '').trim();
    const sello = new Date().toLocaleString('es-CO', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      timeZone: ZONA,
    });
    this.segmentacion.guardarLista({ nombre: `${nombre} · lista ${sello}`.slice(0, 120), contenido }).subscribe({
      next: guardada => {
        this.listaGuardada = { contenido, segmentoId: guardada.segmento.id };
        this.crearCampana({ segmentoGuardadoId: guardada.segmento.id }, true);
      },
      error: (error: unknown) => {
        this.guardando.set(false);
        this.notificador.error(error);
      },
    });
  }

  /** Crea la campaña; con una lista, calcula en seguida a quién le llega y quién queda fuera (queda para que otra persona la apruebe). */
  private crearCampana(publico: { segmento: string } | { segmentoGuardadoId: string }, preparar: boolean): void {
    const valores = this.formulario.getRawValue();
    const cuerpo = {
      nombre: valores.nombre!,
      mensaje: valores.mensaje!,
      ...publico,
      ...(this.plantillaId() ? { plantillaId: this.plantillaId() } : {}),
    };
    const editada = this.editando;
    const peticion = editada
      ? this.supervision.editarCampana(editada.id, {
          ...cuerpo,
          ...(editada.exclusionEtapasPropia ? { etapasExcluidas: editada.etapasExcluidas ?? [] } : {}),
        })
      : this.segmentacion.crearCampana(cuerpo);
    peticion.subscribe({
        next: campana => {
          if (!preparar) {
            this.guardando.set(false);
            this.referencia.close(true);
            return;
          }
          this.supervision.prepararCampana(campana.id).subscribe({
            next: alcance => {
              this.guardando.set(false);
              this.notificador.exito(
                `Campaña guardada: ${alcance.destinatarios} la recibirían y ${alcance.excluidos} quedan fuera (el motivo está en la tarjeta). Ahora otra persona tiene que revisarla y aprobarla.`,
              );
              this.referencia.close(true);
            },
            error: (error: unknown) => {
              // La campaña quedó en borrador: el alcance se calcula desde su tarjeta.
              this.guardando.set(false);
              this.notificador.error(error);
              this.referencia.close(true);
            },
          });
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

/** El mensaje del servidor (y sus detalles por campo), o uno por defecto. */
function mensajeDe(error: unknown, porDefecto: string): string {
  if (typeof error === 'object' && error !== null && 'mensaje' in error) {
    const detalles =
      'detalles' in error && Array.isArray(error.detalles)
        ? (error.detalles as { mensaje?: string }[]).map(d => d.mensaje).filter((m): m is string => Boolean(m))
        : [];
    return [String(error.mensaje), ...detalles].join(' ');
  }
  return porDefecto;
}
