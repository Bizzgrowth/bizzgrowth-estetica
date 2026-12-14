import { Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators, type AbstractControl, type ValidationErrors } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { TranslateService } from '@ngx-translate/core';
import { type Observable, debounceTime, map, of, switchMap, tap } from 'rxjs';
import { catchError } from 'rxjs/operators';
import {
  estadoVisualCita,
  type CitaCalendario,
  type ProfesionalCalendario,
  type EstadoCita,
} from '@bizzgrowth-crm/contratos';
import { ConfirmarDialogComponent } from '../../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../../core/shared/services/api.service';
import { AgendaService, DURACION_MAXIMA } from '../../../../core/shared/services/agenda.service';
import { ConfirmacionesService, type RecordatoriosDeCita } from '../../../../core/shared/services/confirmaciones.service';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../../core/shared/services/sesion.service';
import { diaLargoNegocio, horaNegocio, desfaseNegocio, ZONA } from '../../../../core/shared/utilidades/formato';
import { INTERVALO_POR_DEFECTO } from '../crear-cita.component';
import { ETIQUETA_ESTADO_VISUAL, ETIQUETA_TIPO_CITA, fechaNegocioDe, fueraDeHorario, nombreClienteVisible } from './geometria';

/** Estado de un recordatorio, en palabras del negocio. */
const ESTADO_RECORDATORIO: Readonly<Record<string, string>> = {
  programado: 'Programado',
  enviado: 'Enviado',
  respondido: 'Respondido',
  fallido: 'No se pudo enviar',
  omitido: 'No se enviará',
};

/** Por qué no se enviará un recordatorio. */
const MOTIVO_RECORDATORIO: Readonly<Record<string, string>> = {
  apagado: 'Los recordatorios están apagados',
  tipo_sin_recordatorio: 'Este tipo de cita no recibe recordatorios',
  demostracion: 'Cita de demostración',
  cita_no_vigente: 'La cita ya no espera confirmación',
  cliente_confirmo: 'El cliente ya confirmó',
  cliente_pidio_cambio: 'El cliente pidió cambiarla',
  madrugada: 'Caería de madrugada',
  franja_nocturna: 'Caería de madrugada',
};

export interface FilaRecordatorio {
  clave: string;
  antes: string;
  cuando: string;
  estado: string;
  detalle: string | null;
  omitido: boolean;
}

/** «vie 19 dic, 10:00 a. m.» en hora del negocio. */
function cuandoRecordatorio(iso: string): string {
  const partes = new Intl.DateTimeFormat('es-CO', { timeZone: ZONA, weekday: 'short', day: 'numeric', month: 'short' }).formatToParts(new Date(iso));
  const de = (tipo: string) => (partes.find(p => p.type === tipo)?.value ?? '').replace('.', '');
  return `${de('weekday')} ${de('day')} ${de('month')}, ${horaNegocio(iso)}`;
}

export function filasRecordatorios(datos: RecordatoriosDeCita): FilaRecordatorio[] {
  return datos.items.map(r => ({
    clave: r.tipo,
    antes: `${r.horasAntes} h antes`,
    cuando: cuandoRecordatorio(r.programadoPara),
    estado: ESTADO_RECORDATORIO[r.estado] ?? 'Programado',
    // «Apagado» se dice una vez arriba de la lista, no en cada fila.
    detalle: r.estado === 'omitido' && r.motivo && r.motivo !== 'apagado' ? (MOTIVO_RECORDATORIO[r.motivo] ?? null) : null,
    omitido: r.estado === 'omitido',
  }));
}

export interface DatosPanelCita {
  cita: CitaCalendario;
  profesional: ProfesionalCalendario | null;
}

/** `cambio`: algo se escribió y la agenda tiene que refrescarse. */
export type ResultadoPanelCita = 'cambio' | undefined;

/** Un cambio de estado a mano, de los que ya permite la máquina de citas del backend. */
interface Correccion {
  estado: EstadoCita;
  clave: string;
  /** Deshace una marca anterior (se audita como corrección). */
  correccion: boolean;
}

export const ESPERA_VALIDACION_MS = 300;

/** Por dónde se confirmó (`citas.confirmada_via`, 006). */
const VIA_CONFIRMACION: Record<string, string> = {
  panel: 'Desde el panel',
  whatsapp: 'Por WhatsApp',
  voz: 'Por llamada',
  recepcion: 'En recepción',
};

/**
 * Cambios de estado a mano, sacados de los bloques de la rejilla (decisión del
 * usuario). Es el mismo mapa de transiciones que tenía la agenda,
 * que refleja `MaquinaCitas` del backend, menos lo que ya tiene su propio
 * botón: confirmar y la llegada («Llegó» / «No llegó» registran además quién
 * y cuándo, que una transición a secas no guarda, y sin la llegada no se
 * puede cerrar la atención).
 */
const CORRECCIONES: Record<EstadoCita, Correccion[]> = {
  propuesta: [
    { estado: 'cancelada', clave: 'AGENDA.CANCELAR_CITA', correccion: false },
    { estado: 'liberada', clave: 'AGENDA.LIBERAR', correccion: false },
  ],
  confirmada_local: [
    { estado: 'cancelada', clave: 'AGENDA.CANCELAR_CITA', correccion: false },
    { estado: 'propuesta', clave: 'AGENDA.DESHACER_CONFIRMACION', correccion: true },
  ],
  asistio: [
    { estado: 'no_asistio', clave: 'AGENDA.CORREGIR_A_NO_ASISTIO', correccion: true },
    { estado: 'confirmada_local', clave: 'AGENDA.DESHACER_ASISTENCIA', correccion: true },
  ],
  no_asistio: [
    { estado: 'asistio', clave: 'AGENDA.CORREGIR_A_ASISTIO', correccion: true },
    { estado: 'propuesta', clave: 'AGENDA.REAGENDAR', correccion: false },
  ],
  cancelada: [{ estado: 'propuesta', clave: 'AGENDA.DESHACER_CANCELACION', correccion: true }],
  liberada: [{ estado: 'propuesta', clave: 'AGENDA.DESHACER_LIBERACION', correccion: true }],
};

/** Lo que dice la comprobación de la nueva hora al reprogramar. */
type ComprobacionReprogramar =
  | { estado: 'comprobando' }
  | { estado: 'invalida'; mensaje: string }
  | { estado: 'valida'; aviso?: string }
  | { estado: 'no-cabe'; mensaje: string }
  /** El backend se negó (p. ej. 403 sin permiso): guardar tampoco funcionaría. */
  | { estado: 'error'; mensaje: string }
  | { estado: 'sin-comprobar' };

/**
 * `HH:MM` del negocio de un instante ISO, siempre con dos cifras: es el valor
 * que acepta un `<input type="time">`. `horaCortaNegocio` de la geometría da
 * «9:05», sin cero delante, que el campo rechazaría.
 */
function horaCorta(iso: string): string {
  const local = new Date(Date.parse(iso) - 5 * 3_600_000);
  return local.toISOString().slice(11, 16);
}

/**
 * Detalle de una cita en el panel lateral derecho de la agenda.
 *
 * Reúne lo que recepción necesita sin salir del calendario: quién, qué, a qué
 * hora, con quién y en qué estado está, y las acciones que tocan según ese
 * estado y los permisos:
 * - por confirmar: confirmar;
 * - por confirmar, confirmada o sin llegar: «Llegó» (queda en atención) o «No
 *   llegó»;
 * - en atención: «Cerrar atención» (queda atendida);
 * - por confirmar o confirmada: reprogramar, validando en vivo contra el
 *   backend (solo impide mover la cita encima de otra: el profesional ya
 *   está ocupado; la jornada, las pausas y el intervalo no cuentan);
 * - «Corregir»: los cambios de estado a mano que antes estaban en cada bloque.
 *
 * Cada acción que escribe cierra el panel con `cambio`: la agenda se refresca
 * y el bloque muestra el estado nuevo.
 */
@Component({
  selector: 'app-panel-cita',
  standalone: true,
  imports: [ReactiveFormsModule, MatButtonModule, MatDialogModule, MatProgressSpinnerModule, IconoComponent],
  templateUrl: './panel-cita.component.html',
  styleUrl: './panel-cita.component.scss',
})
export class PanelCitaComponent {
  private agenda = inject(AgendaService);
  private confirmaciones = inject(ConfirmacionesService);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private dialogo = inject(MatDialog);
  private traductor = inject(TranslateService);
  private fb = inject(FormBuilder);
  private referencia = inject(MatDialogRef<PanelCitaComponent, ResultadoPanelCita>);
  readonly datos = inject<DatosPanelCita>(MAT_DIALOG_DATA);

  readonly cita = this.datos.cita;
  /** El nombre, o «Cliente» si la API no lo manda (sin `cliente:leer` sobre ella). */
  readonly nombreCliente = nombreClienteVisible(this.cita);
  readonly profesional = this.datos.profesional;
  readonly intervalo = this.profesional?.intervaloMinutos || INTERVALO_POR_DEFECTO;

  readonly puedeTransicionar = puedeEscribir(this.sesion, 'cita:leer');
  /** Validar y mover una cita es parte de la Agenda: va con su permiso (`POST agenda/citas/validar`, `PATCH agenda/citas/:id`). */
  readonly puedeAgendar = puedeEscribir(this.sesion, 'cita:leer');

  /** Una acción en vuelo: los botones quedan quietos para no mandarla dos veces. */
  readonly ocupado = signal(false);
  readonly error = signal('');

  readonly visual = estadoVisualCita(this.cita, new Date());
  readonly etiquetaVisual = ETIQUETA_ESTADO_VISUAL[this.visual] ?? this.visual;
  readonly etiquetaTipo = ETIQUETA_TIPO_CITA[this.cita.tipo] ?? this.cita.tipo;
  readonly dia = diaLargoNegocio(fechaNegocioDe(this.cita.inicio));
  readonly rango = `${horaNegocio(this.cita.inicio)} – ${horaNegocio(this.cita.fin)}`;
  readonly via = this.cita.confirmadaVia ? (VIA_CONFIRMACION[this.cita.confirmadaVia] ?? this.cita.confirmadaVia) : null;
  /** La cita cae fuera del horario del profesional (se pudo agendar igual): se dice arriba, en amarillo. */
  readonly fueraDeHorario = fueraDeHorario(this.cita, this.profesional);
  /** Qué hace cada acción de cierre, en una frase, para no confundir cancelar con liberar. */
  readonly explicaciones: Readonly<Record<string, string>> = {
    cancelada: 'El cliente avisó que no viene.',
    liberada: 'Nadie la cerró a tiempo: el espacio vuelve a quedar libre para otro cliente.',
  };

  private readonly viva = this.cita.estado === 'propuesta' || this.cita.estado === 'confirmada_local';
  readonly puedeConfirmar = this.puedeTransicionar && this.cita.estado === 'propuesta';
  readonly puedeLlegada = this.puedeTransicionar && this.viva;
  // El backend solo cierra una atención con llegada registrada (check-in).
  readonly puedeCerrar =
    this.puedeTransicionar && this.cita.estado === 'asistio' && !!this.cita.llegadaEn && !this.cita.atencionCerradaEn;
  readonly puedeReprogramar = this.puedeTransicionar && this.puedeAgendar && this.viva;
  readonly correcciones: Correccion[] = this.puedeTransicionar ? (CORRECCIONES[this.cita.estado] ?? []) : [];

  // ── Reprogramar ──────────────────────────────────────────────────────────

  readonly reprogramando = signal(false);
  readonly comprobacion = signal<ComprobacionReprogramar>({ estado: 'comprobando' });

  readonly formulario = this.fb.nonNullable.group({
    fecha: [fechaNegocioDe(this.cita.inicio), [Validators.required.bind(Validators)]],
    hora: [horaCorta(this.cita.inicio), [Validators.required.bind(Validators)]],
    duracion: [
      Math.round((Date.parse(this.cita.fin) - Date.parse(this.cita.inicio)) / 60_000),
      [
        Validators.required.bind(Validators),
        Validators.min.bind(Validators)(1),
        Validators.max.bind(Validators)(DURACION_MAXIMA),
        // Minutos enteros. No se exige un múltiplo del intervalo: a mano solo se
        // impide mover la cita encima de otra.
        (control: AbstractControl<number>): ValidationErrors | null => (Number.isInteger(control.value) ? null : { entero: true }),
      ],
    ],
  });

  /** Se puede guardar con la hora comprobada, o si no se pudo comprobar (el backend decide igual). */
  readonly puedeGuardar = computed(() => {
    const estado = this.comprobacion().estado;
    return !this.ocupado() && (estado === 'valida' || estado === 'sin-comprobar');
  });

  // ── Recordatorios ────────────────────────────────────────────────────────

  /** `null` mientras carga o si no se pudo leer (la sección no se muestra). */
  readonly recordatorios = signal<{ apagado: boolean; filas: FilaRecordatorio[] } | null>(null);

  constructor() {
    this.confirmaciones
      .recordatorios(this.cita.id)
      .pipe(
        map(datos => ({ apagado: datos.apagado, filas: filasRecordatorios(datos) })),
        catchError(() => of(null)),
        takeUntilDestroyed(),
      )
      .subscribe(datos => this.recordatorios.set(datos));

    // Validación en vivo de la nueva hora, con una pausa para no preguntar por
    // cada tecla. Mientras se escribe, «Guardar» queda apagado.
    this.formulario.valueChanges
      .pipe(
        tap(() => this.comprobacion.set({ estado: 'comprobando' })),
        debounceTime(ESPERA_VALIDACION_MS),
        switchMap(() => this.comprobar()),
        takeUntilDestroyed(),
      )
      .subscribe(resultado => this.comprobacion.set(resultado));
  }

  /** Inicio y fin ISO de lo escrito, o el motivo por el que no se puede armar. */
  private tramo(): { inicio: string; fin: string } | { mensaje: string } {
    const { fecha, hora, duracion } = this.formulario.getRawValue();
    if (this.formulario.controls.duracion.invalid) {
      return { mensaje: `La duración va en minutos enteros, de 1 a ${DURACION_MAXIMA}.` };
    }
    if (this.formulario.invalid) return { mensaje: 'Completa la fecha y la hora.' };
    const inicio = new Date(`${fecha}T${hora}:00${desfaseNegocio(fecha, hora)}`);
    if (Number.isNaN(inicio.getTime())) return { mensaje: 'Completa la fecha y la hora.' };
    if (inicio.getTime() <= Date.now()) return { mensaje: 'Elige una hora que aún no haya pasado.' };
    return { inicio: inicio.toISOString(), fin: new Date(inicio.getTime() + duracion * 60_000).toISOString() };
  }

  private comprobar(): Observable<ComprobacionReprogramar> {
    const tramo = this.tramo();
    if ('mensaje' in tramo) return of<ComprobacionReprogramar>({ estado: 'invalida', mensaje: tramo.mensaje });
    return this.agenda
      .validarCita({ profesionalId: this.cita.profesionalId, inicio: tramo.inicio, fin: tramo.fin, citaId: this.cita.id })
      .pipe(
        map((r): ComprobacionReprogramar =>
          r.valida
            ? { estado: 'valida', ...(r.aviso ? { aviso: r.aviso } : {}) }
            : { estado: 'no-cabe', mensaje: r.mensaje ?? 'Ese horario ya está ocupado.' },
        ),
        // Sin conexión o un fallo del servidor: se deja guardar y el backend
        // valida igual. Pero si el backend se negó (403, sin permiso), guardar
        // también se negaría: se muestra el motivo y «Guardar» queda apagado.
        catchError((fallo: unknown) =>
          of<ComprobacionReprogramar>(
            esErrorApi(fallo) && fallo.estado === 403
              ? { estado: 'error', mensaje: fallo.mensaje || 'No tienes permiso para mover citas.' }
              : { estado: 'sin-comprobar' },
          ),
        ),
      );
  }

  abrirReprogramar(): void {
    this.reprogramando.set(true);
    this.error.set('');
    // Comprueba lo que viene precargado (la hora actual de la cita).
    this.formulario.updateValueAndValidity();
  }

  guardarReprogramacion(): void {
    const tramo = this.tramo();
    if ('mensaje' in tramo || !this.puedeGuardar()) return;
    this.ejecutar(
      this.agenda.reprogramarCita(this.cita.id, { inicio: tramo.inicio, fin: tramo.fin }),
      'Cita movida.',
    );
  }

  // ── Acciones de estado ───────────────────────────────────────────────────

  confirmar(): void {
    this.ejecutar(this.confirmaciones.confirmar(this.cita.id, 'panel'), this.txt('AGENDA.ACTUALIZADA'));
  }

  llego(): void {
    this.ejecutar(this.confirmaciones.registrarLlegada(this.cita.id), 'Llegada registrada: la cita queda en atención.');
  }

  noLlego(): void {
    this.preguntar(
      'Marcar que no llegó',
      'La cita queda como «No asistió». Si te equivocas, se corrige desde «Corregir».',
      true,
      () => this.ejecutar(this.confirmaciones.registrarNoAsistio(this.cita.id), this.txt('AGENDA.ACTUALIZADA')),
    );
  }

  cerrarAtencion(): void {
    this.ejecutar(this.agenda.cerrarAtencion(this.cita.id), 'Atención cerrada: la cita queda atendida.');
  }

  /** Cambio a mano. Corregir, cancelar y liberar se preguntan antes (mismos textos que tenía la agenda). */
  corregir(opcion: Correccion): void {
    const aplicar = () =>
      this.ejecutar(this.agenda.transicionar(this.cita.id, opcion.estado), this.txt('AGENDA.ACTUALIZADA'));
    const mensaje = opcion.correccion
      ? this.txt('AGENDA.CONFIRMAR_CORRECCION')
      : opcion.estado === 'cancelada'
        ? this.txt('AGENDA.CONFIRMAR_CANCELAR')
        : opcion.estado === 'liberada'
          ? this.txt('AGENDA.CONFIRMAR_LIBERAR')
          : null;
    if (!mensaje) {
      aplicar();
      return;
    }
    // «Cancelar la cita» junto a un «Cancelar» confundía: la salida es «Volver» y el botón rojo dice «Sí, …».
    const titulo = this.txt(opcion.clave);
    const confirmacion =
      opcion.estado === 'cancelada' && !opcion.correccion
        ? { textoConfirmar: 'Sí, cancelar la cita', textoCancelar: 'Volver' }
        : opcion.estado === 'liberada' && !opcion.correccion
          ? { textoConfirmar: 'Sí, liberar el cupo', textoCancelar: 'Volver' }
          : {};
    this.preguntar(titulo, mensaje, !opcion.correccion, aplicar, confirmacion);
  }

  etiqueta(clave: string): string {
    return this.txt(clave);
  }

  cerrar(): void {
    this.referencia.close();
  }

  /** Corre una acción: bloquea los botones, avisa y cierra con `cambio`; si falla, muestra el motivo. */
  private ejecutar(peticion: Observable<unknown>, exito: string): void {
    if (this.ocupado()) return;
    this.ocupado.set(true);
    this.error.set('');
    peticion.subscribe({
      next: () => {
        this.ocupado.set(false);
        this.notificador.exito(exito);
        this.referencia.close('cambio');
      },
      error: (fallo: unknown) => {
        this.ocupado.set(false);
        // El backend explica el porqué (p. ej. «El profesional ya está ocupado…»).
        this.error.set(esErrorApi(fallo) ? fallo.mensaje : 'No pudimos guardar el cambio. Inténtalo de nuevo.');
      },
    });
  }

  private preguntar(
    titulo: string,
    mensaje: string,
    destructivo: boolean,
    alAceptar: () => void,
    textos: { textoConfirmar?: string; textoCancelar?: string } = {},
  ): void {
    const referencia = this.dialogo.open(ConfirmarDialogComponent, {
      data: {
        titulo,
        mensaje,
        // El detalle nombra la cita: con varias citas parecidas, «¿cancelar?» no dice cuál.
        detalle: `${this.etiquetaTipo} · ${this.rango} · ${this.etiquetaVisual}`,
        textoConfirmar: textos.textoConfirmar ?? titulo,
        ...(textos.textoCancelar ? { textoCancelar: textos.textoCancelar } : {}),
        destructivo,
      },
      width: '30rem',
      maxWidth: '94vw',
    });
    referencia.afterClosed().subscribe(confirmado => {
      if (confirmado) alAceptar();
    });
  }

  private txt(clave: string, params?: Record<string, unknown>): string {
    return String(this.traductor.instant(clave, params));
  }
}
