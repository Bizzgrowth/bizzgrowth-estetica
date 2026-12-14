import { Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatAutocompleteModule } from '@angular/material/autocomplete';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { Subject, type Observable, debounceTime, distinctUntilChanged, map, merge, of, startWith, switchMap, tap } from 'rxjs';
import { catchError } from 'rxjs/operators';
import { TIPOS_CITA, type ProfesionalCalendario, type ClienteVista, type TipoCita } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { AgendaService, DURACION_MAXIMA } from '../../../core/shared/services/agenda.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ClientesService } from '../../../core/shared/services/clientes.service';
import {
  ETIQUETA_TIPO_CITA,
  horaNegocio,
  hoyNegocio,
  nombreCompleto,
  telefonoLegible, desfaseNegocio } from '../../../core/shared/utilidades/formato';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

/**
 * Con qué se abre «Agendar cita».
 *
 * - Desde un hueco de la rejilla: `profesionalId` e `inicio` (ISO): todo puesto.
 * - Desde el botón «Agendar cita»: `fecha` (el día a la vista) y nada más; se
 *   eligen profesional y horas.
 */
export interface DatosCrearCita {
  profesionales: ProfesionalCalendario[];
  profesionalId?: string | null;
  inicio?: string | null;
  fecha?: string | null;
  cliente?: ClienteVista | null;
}

/** Intervalo cuando el profesional no trae el suyo (respuesta 4.14). */
export const INTERVALO_POR_DEFECTO = 30;
/** Espera tras la última tecla antes de preguntar al backend. */
export const ESPERA_COMPROBACION_MS = 300;

/**
 * Lo que dice la validación de la hora.
 *
 * - `comprobando`: se está escribiendo o esperando al servidor;
 * - `incompleta` / `invalida`: falta algo o las horas no sirven (no se pregunta);
 * - `cabe` / `no-cabe`: lo que respondió `validarCita` (`cabe` puede traer el aviso de un bloqueo del profesional);
 * - `sin-comprobar`: no se pudo preguntar; el backend valida igual al crear.
 */
export type Comprobacion =
  | { estado: 'comprobando' }
  | { estado: 'incompleta'; mensaje: string }
  | { estado: 'invalida'; mensaje: string }
  | { estado: 'cabe'; inicio: number; fin: number; aviso?: string }
  | { estado: 'no-cabe'; mensaje: string }
  | { estado: 'sin-comprobar' };

/** `HH:MM` y AAAA-MM-DD del negocio (UTC−5 todo el año) de un instante ISO. */
function partesNegocio(iso: string): { fecha: string; hora: string } {
  const local = new Date(Date.parse(iso) - 5 * 3_600_000).toISOString();
  return { fecha: local.slice(0, 10), hora: local.slice(11, 16) };
}

/** `HH:MM` a minutos del día; null si no es una hora. */
function minutosDe(hora: string): number | null {
  const partes = /^(\d{2}):(\d{2})$/.exec(hora);
  if (!partes) return null;
  return Number(partes[1]) * 60 + Number(partes[2]);
}

/**
 * `HH:MM` más unos minutos, sin pasar de la medianoche: una cita no cruza de
 * un día a otro, y `23:59` deja que la validación diga por qué no sirve.
 */
export function sumarAHora(hora: string, minutos: number): string {
  const base = minutosDe(hora);
  if (base === null) return '';
  const total = Math.min(base + minutos, 23 * 60 + 59);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/** «45 min», «1 h», «1 h 30 min». */
function textoDuracion(minutos: number): string {
  if (minutos < 60) return `${minutos} min`;
  const horas = Math.floor(minutos / 60);
  const resto = minutos % 60;
  return resto === 0 ? `${horas} h` : `${horas} h ${resto} min`;
}

/**
 * Agendar una cita (AGENDA-CALENDARIO).
 *
 * Rediseño, a pedido del usuario: campos compactos, cada uno
 * con su etiqueta visible arriba (antes los primeros no decían qué eran), y la
 * duración se elige con **hora de inicio y hora de finalización** en vez de un
 * número y atajos de 30/60/90. Las dos horas proponen pasos del intervalo del
 * profesional (30 minutos), pero cualquier duración
 * vale: el intervalo no impide agendar a mano.
 *
 * - La finalización arranca en el inicio más un intervalo.
 * - Si cambia el inicio, la finalización se corre y conserva la duración
 *   elegida: mover una cita de 45 minutos sigue siendo de 45.
 * - La disponibilidad la decide el backend (`validarCita`): a mano solo se
 *   impide agendar a un profesional que ya está ocupado (otra cita que se
 *   cruza); la jornada, las pausas, el intervalo, los festivos y los bloqueos
 *   de la agenda de la IA no cuentan. Si el horario cae en un bloqueo del
 *   profesional (vacaciones, congreso, almuerzo), se avisa debajo y se deja
 *   agendar igual. Mientras no responda «disponible»,
 *   «Agendar» queda apagado; si no se pudo preguntar, se deja agendar y el
 *   backend decide.
 *
 * Sin documento en la ficha no se puede agendar: se avisa antes.
 */
@Component({
  selector: 'app-crear-cita',
  standalone: true,
  imports: [SELECTOR_CRM,
    ReactiveFormsModule,
    MatDialogModule,
    MatButtonModule,
    MatAutocompleteModule,
    MatProgressSpinnerModule,
    TranslateModule,
    IconoComponent,
  ],
  templateUrl: './crear-cita.component.html',
  styleUrl: './crear-cita.component.scss',
})
export class CrearCitaComponent {
  private traductor = inject(TranslateService);
  private fb = inject(FormBuilder);
  private agenda = inject(AgendaService);
  private clientes = inject(ClientesService);
  private notificador = inject(NotificadorService);
  private referencia = inject(MatDialogRef<CrearCitaComponent>);
  readonly datos = inject<DatosCrearCita>(MAT_DIALOG_DATA);

  readonly guardando = signal(false);
  readonly errorGeneral = signal('');
  readonly resultados = signal<ClienteVista[]>([]);
  readonly buscando = signal(false);
  readonly seleccionado = signal<ClienteVista | null>(null);
  readonly comprobacion = signal<Comprobacion>({ estado: 'comprobando' });

  private readonly teclas = new Subject<string>();

  readonly profesionales = this.datos.profesionales;
  readonly tipos = TIPOS_CITA.map(valor => ({ valor, etiqueta: ETIQUETA_TIPO_CITA[valor] ?? valor }));

  private readonly inicial = this.valoresIniciales();

  /** Intervalo del profesional elegido: el paso de las dos horas. */
  readonly intervalo = signal(this.intervaloDe(this.inicial.profesionalId));

  /**
   * Duración que eligió la persona (fin − inicio). Se conserva al mover el
   * inicio; arranca en un intervalo.
   */
  private duracionElegida = this.intervalo();

  readonly formulario = this.fb.group({
    busqueda: this.fb.nonNullable.control(''),
    profesionalId: this.fb.nonNullable.control(this.inicial.profesionalId, [Validators.required.bind(Validators)]),
    fecha: this.fb.nonNullable.control(this.inicial.fecha, [Validators.required.bind(Validators)]),
    horaInicio: this.fb.nonNullable.control(this.inicial.hora, [Validators.required.bind(Validators)]),
    horaFin: this.fb.nonNullable.control(
      this.inicial.hora ? sumarAHora(this.inicial.hora, this.intervalo()) : '',
      [Validators.required.bind(Validators)],
    ),
    tipo: this.fb.nonNullable.control<TipoCita>('asesoria'),
    motivo: this.fb.nonNullable.control('', [
      Validators.required.bind(Validators),
      Validators.minLength.bind(Validators)(3),
    ]),
  });

  /** Minutos entre las dos horas, o null si aún no hay dos horas en orden. */
  readonly minutos = signal<number | null>(this.minutosElegidos());
  /** «45 min», debajo de las horas. */
  readonly duracionTexto = computed(() => {
    const minutos = this.minutos();
    return minutos !== null && minutos > 0 ? textoDuracion(minutos) : '';
  });

  readonly puedeAgendar = computed(() => {
    const estado = this.comprobacion().estado;
    return estado === 'cabe' || estado === 'sin-comprobar';
  });

  constructor() {
    if (this.datos.cliente) {
      this.seleccionado.set(this.datos.cliente);
      this.formulario.controls.busqueda.setValue(nombreCompleto(this.datos.cliente));
    }

    this.teclas
      .pipe(
        debounceTime(280),
        distinctUntilChanged(),
        switchMap(texto => {
          if (texto.trim().length < 2) return of({ items: [], siguienteCursor: null });
          this.buscando.set(true);
          return this.clientes
            .listar(texto, 10)
            .pipe(catchError(() => of({ items: [], siguienteCursor: null })));
        }),
        takeUntilDestroyed(),
      )
      .subscribe(lista => {
        this.resultados.set(lista.items);
        this.buscando.set(false);
      });

    const c = this.formulario.controls;

    // Al cambiar de profesional cambia el paso de las horas. Si todavía no
    // había finalización, se propone una con su intervalo.
    c.profesionalId.valueChanges.pipe(takeUntilDestroyed()).subscribe(id => {
      this.intervalo.set(this.intervaloDe(id));
      if (c.horaInicio.value && !c.horaFin.value) {
        this.duracionElegida = this.intervalo();
        c.horaFin.setValue(sumarAHora(c.horaInicio.value, this.duracionElegida));
      }
    });

    // Mover el inicio corre la finalización y conserva la duración elegida.
    c.horaInicio.valueChanges.pipe(takeUntilDestroyed()).subscribe(inicio => {
      if (minutosDe(inicio) === null) return;
      c.horaFin.setValue(sumarAHora(inicio, this.duracionElegida));
    });

    // Cambiar la finalización a mano es elegir otra duración.
    c.horaFin.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => {
      const minutos = this.minutosElegidos();
      if (minutos !== null && minutos > 0) this.duracionElegida = minutos;
    });

    // Validación contra el backend. Solo la disparan los campos que la deciden
    // (no el cliente ni el motivo). Sin `distinctUntilChanged`: volver al
    // mismo valor dejaba el estado en «comprobando» para siempre.
    merge(c.profesionalId.valueChanges, c.fecha.valueChanges, c.horaInicio.valueChanges, c.horaFin.valueChanges)
      .pipe(
        startWith(null),
        tap(() => {
          this.minutos.set(this.minutosElegidos());
          this.comprobacion.set({ estado: 'comprobando' });
        }),
        debounceTime(ESPERA_COMPROBACION_MS),
        switchMap(() => this.comprobar()),
        takeUntilDestroyed(),
      )
      .subscribe(resultado => this.comprobacion.set(resultado));
  }

  private valoresIniciales(): { profesionalId: string; fecha: string; hora: string } {
    const lista = this.datos.profesionales;
    const elegido =
      this.datos.profesionalId && lista.some(e => e.id === this.datos.profesionalId)
        ? this.datos.profesionalId
        : lista.length === 1
          ? (lista[0]?.id ?? '')
          : '';
    if (this.datos.inicio) {
      const { fecha, hora } = partesNegocio(this.datos.inicio);
      return { profesionalId: elegido, fecha, hora };
    }
    return { profesionalId: elegido, fecha: this.datos.fecha ?? hoyNegocio(), hora: '' };
  }

  intervaloDe(profesionalId: string): number {
    return this.datos.profesionales.find(e => e.id === profesionalId)?.intervaloMinutos || INTERVALO_POR_DEFECTO;
  }

  /** Minutos entre la hora de inicio y la de finalización; null si falta alguna. */
  private minutosElegidos(): number | null {
    const controles = this.formulario?.controls;
    if (!controles) return null;
    const inicio = minutosDe(controles.horaInicio.value);
    const fin = minutosDe(controles.horaFin.value);
    return inicio === null || fin === null ? null : fin - inicio;
  }

  /** Inicio y fin de lo elegido, o por qué todavía no se puede preguntar. */
  private tramo(): { inicio: Date; fin: Date } | Extract<Comprobacion, { estado: 'incompleta' | 'invalida' }> {
    const { profesionalId, fecha, horaInicio, horaFin } = this.formulario.getRawValue();
    if (!profesionalId || !fecha || !horaInicio || !horaFin) {
      return { estado: 'incompleta', mensaje: 'Elige el profesional, la fecha y las horas de inicio y de finalización.' };
    }
    const minutos = this.minutosElegidos();
    if (minutos === null) return { estado: 'incompleta', mensaje: 'Revisa las horas.' };
    if (minutos <= 0) {
      return { estado: 'invalida', mensaje: 'La hora de finalización tiene que ser posterior a la de inicio.' };
    }
    if (minutos > DURACION_MAXIMA) {
      return { estado: 'invalida', mensaje: `Una cita dura como máximo ${textoDuracion(DURACION_MAXIMA)}.` };
    }
    const inicio = new Date(`${fecha}T${horaInicio}:00${desfaseNegocio(fecha, horaInicio)}`);
    if (Number.isNaN(inicio.getTime())) return { estado: 'incompleta', mensaje: 'Revisa la fecha y la hora.' };
    return { inicio, fin: new Date(inicio.getTime() + minutos * 60_000) };
  }

  private comprobar(): Observable<Comprobacion> {
    const tramo = this.tramo();
    if ('estado' in tramo) return of<Comprobacion>(tramo);
    const profesionalId = this.formulario.controls.profesionalId.value;
    return this.agenda
      .validarCita({ profesionalId, inicio: tramo.inicio.toISOString(), fin: tramo.fin.toISOString() })
      .pipe(
        map((r): Comprobacion =>
          r.valida
            ? { estado: 'cabe', inicio: tramo.inicio.getTime(), fin: tramo.fin.getTime(), ...(r.aviso ? { aviso: r.aviso } : {}) }
            : { estado: 'no-cabe', mensaje: r.mensaje ?? 'Ese horario ya está ocupado.' },
        ),
        catchError(() => of<Comprobacion>({ estado: 'sin-comprobar' })),
      );
  }

  /** Hora (de una marca en milisegundos) para los mensajes. */
  hora(ms: number): string {
    return horaNegocio(new Date(ms).toISOString());
  }

  /** Sin documento el backend rechaza la cita: se avisa antes de intentarlo. */
  get faltaDocumento(): boolean {
    const cliente = this.seleccionado();
    return !!cliente && !cliente.documento;
  }

  alEscribir(valor: string): void {
    this.seleccionado.set(null);
    this.teclas.next(valor);
  }

  elegir(cliente: ClienteVista): void {
    this.seleccionado.set(cliente);
    this.formulario.controls.busqueda.setValue(nombreCompleto(cliente));
    this.resultados.set([]);
  }

  nombre(cliente: ClienteVista): string {
    return nombreCompleto(cliente);
  }

  telefono(valor: string): string {
    return telefonoLegible(valor);
  }

  guardar(): void {
    const cliente = this.seleccionado();
    if (!cliente) {
      this.errorGeneral.set(this.txt('AGENDA.CREAR.ELEGIR_CLIENTE'));
      return;
    }
    const tramo = this.tramo();
    if (this.formulario.invalid || this.guardando() || !this.puedeAgendar() || 'estado' in tramo) {
      this.formulario.markAllAsTouched();
      return;
    }
    this.errorGeneral.set('');
    this.guardando.set(true);
    const crudo = this.formulario.getRawValue();

    this.agenda
      .crearCita({
        clienteId: cliente.id,
        profesionalId: crudo.profesionalId,
        tipo: crudo.tipo,
        motivo: crudo.motivo.trim(),
        inicio: tramo.inicio.toISOString(),
        fin: tramo.fin.toISOString(),
      })
      .subscribe({
        next: cita => {
          this.guardando.set(false);
          this.notificador.exito(this.txt('AGENDA.AGENDADA'));
          this.referencia.close(cita);
        },
        error: (fallo: unknown) => {
          this.guardando.set(false);
          // La agenda pudo cambiar mientras tanto: se vuelve a comprobar para
          // que el aviso de disponibilidad diga la verdad.
          this.formulario.controls.fecha.updateValueAndValidity();
          if (!esErrorApi(fallo)) {
            this.errorGeneral.set(this.txt('AGENDA.CREAR.ERROR'));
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

  cancelar(): void {
    this.referencia.close();
  }

  /** Texto traducido, para los mensajes que no salen de una plantilla. */
  private txt(clave: string, params?: Record<string, unknown>): string {
    return String(this.traductor.instant(clave, params));
  }
}
