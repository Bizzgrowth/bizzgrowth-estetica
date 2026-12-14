import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, linkedSignal, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatSlideToggleModule, type MatSlideToggleChange } from '@angular/material/slide-toggle';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import {
  ESTADOS_RESERVA_AGENDA_IA,
  LIMITES_AGENDA_IA,
  NOMBRE_ESTADO_RESERVA_AGENDA_IA,
  pesosAgendaIa,
  NOMBRE_MOTIVO_LIBERACION_AGENDA_IA,
  NOMBRE_TIPO_BLOQUEO_AGENDA_IA,
  TIPOS_BLOQUEO_AGENDA_IA,
  type BloqueoAgendaIa,
  type CalendarioAgendaIa,
  type CambioAjustesAgendaIa,
  type CambioHistorialAgendaIa,
  type EstadoReservaAgendaIa,
  type HorarioDiaAgendaIa,
  type ReservaAgendaIa,
  type TipoBloqueoAgendaIa,
  type VistaAjustesAgendaIa,
} from '@bizzgrowth-crm/contratos';
import { BadgeEstadoComponent, type TonoBadge } from '../../../core/shared/components/badge-estado/badge-estado.component';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { confirmar, ConfirmarDialogComponent, type DatosConfirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { recurso } from '../../../core/shared/datos/recurso';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { ActivatedRoute, Router } from '@angular/router';
import { PestanasAgendaComponent } from '../agenda/pestanas-agenda.component';
import {
  ETIQUETA_DIA_SEMANA as NOMBRE_DIA_SEMANA,
  diaLargoNegocio,
  fechaHoraNegocio,
  fechaHoraSegundosNegocio,
  hoyNegocio,
  sumarDias,
} from '../../../core/shared/utilidades/formato';
import { AgendaIaService, type DecisionReservaIa } from './agenda-ia.service';
import { ReglaAbonoComponent } from './regla-abono.component';
import { ListaEsperaComponent } from './lista-espera.component';
import { ReglasServicioAgendaIaComponent } from './reglas-servicio.component';
import { ProfesionalSinHorarioAgendaIaComponent } from './profesional-sin-horario.component';
import { AyudaComponent } from '../../../core/shared/components/ayuda/ayuda.component';
import { InterruptoresComponent } from '../../../core/shared/components/interruptores/interruptores.component';

/** Cuántos festivos próximos se ven sin desplegar (el resto, en «Ver los N siguientes»). */
const FESTIVOS_VISIBLES = 4;
import { CalendarioAgendaIaComponent, type FranjaABloquear, type VistaCalendarioIa } from './calendario-agenda-ia.component';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

/** las tres partes de «Lo que agenda la IA», por `?ver=`. */
export type VistaAgendaIa = 'reservas' | 'reglas' | 'historial';
/** `corto`: el rótulo en pantallas angostas, para que las tres partes quepan en una sola línea. */
export const VISTAS_AGENDA_IA: readonly { valor: VistaAgendaIa; texto: string; corto: string }[] = [
  { valor: 'reservas', texto: 'Reservas', corto: 'Reservas' },
  { valor: 'reglas', texto: 'Reglas y cupos', corto: 'Reglas' },
  { valor: 'historial', texto: 'Historial', corto: 'Historial' },
];

/** `?ver=` de la URL, o «Reservas» si no dice nada válido. */
export function vistaDe(valor: string | null | undefined): VistaAgendaIa {
  return VISTAS_AGENDA_IA.some(v => v.valor === valor) ? (valor as VistaAgendaIa) : 'reservas';
}

/** El horario se muestra de lunes a domingo. */
const ORDEN_DIAS = [1, 2, 3, 4, 5, 6, 0];

/** Qué puede hacer una persona con una reserva en cada estado (lo mismo que exige la API). */
export const DECISIONES_POR_ESTADO: Readonly<Record<EstadoReservaAgendaIa, readonly DecisionReservaIa[]>> = {
  apartada: ['confirmar', 'rechazar', 'liberar'],
  escalada: ['confirmar', 'rechazar'],
  confirmada: ['liberar'],
  rechazada: [],
  liberada: [],
};

const NOMBRE_DECISION: Readonly<Record<DecisionReservaIa, string>> = { confirmar: 'Confirmar', rechazar: 'Rechazar', liberar: 'Liberar' };

const TONO_ESTADO: Readonly<Record<EstadoReservaAgendaIa, TonoBadge>> = {
  apartada: 'aviso',
  escalada: 'error',
  confirmada: 'exito',
  rechazada: 'neutro',
  liberada: 'neutro',
};

const DESCRIPCION_ACCION: Readonly<Record<string, string>> = {
  agenda_ia_ajustes_cambiados: 'Cambió los ajustes',
  agenda_ia_horario_cambiado: 'Cambió el horario del negocio',
  agenda_ia_bloqueo_creado: 'Bloqueó',
  agenda_ia_bloqueo_eliminado: 'Quitó un bloqueo',
  agenda_ia_reserva_apartada: 'Apartó una franja',
  agenda_ia_reserva_escalada: 'Pasó a una asesora',
  agenda_ia_reserva_confirmada: 'Confirmó una reserva',
  agenda_ia_reserva_rechazada: 'Rechazó una reserva',
  agenda_ia_reserva_liberada: 'Liberó una reserva',
  agenda_ia_regla_servicio_cambiada: 'Cambió la regla de un servicio',
  agenda_ia_regla_servicio_quitada: 'Quitó la regla de un servicio',
};

/** la ayuda (?) de la caducidad de las apartadas («preagendada con vencimiento»). */
export const AYUDA_CADUCIDAD =
  'Cuando la IA aparta un cupo, queda guardado para ese cliente hasta que una asesora lo confirma. Si nadie lo confirma en estas horas, se libera solo y la IA puede ofrecerlo de nuevo. Las citas confirmadas no se liberan.';

const NOMBRE_CAMPO: Readonly<Record<string, string>> = {
  activo: 'agenda',
  capacidadFranja: 'cupo por franja',
  franjaMin: 'duración de la franja (min)',
  margenMin: 'margen mínimo (min)',
  horizonteDias: 'días hacia adelante',
  caducidadHoras: 'horas que se aparta un cupo',
  horasLiberarCitas: 'horas para liberar una cita sin confirmar',
  iaConfirma: 'la IA confirma las citas',
  abonoActivo: 'pedir abono',
  abonoDias: 'días para pedir abono',
  abonoTipo: 'tipo de abono',
  abonoValor: 'valor del abono',
};

/** Los campos numéricos del formulario de ajustes, en el orden en que se comparan. */
const CAMPOS_AJUSTES = ['capacidadFranja', 'franjaMin', 'margenMin', 'horizonteDias', 'caducidadHoras', 'horasLiberarCitas'] as const;

/** La ayuda (?) de las horas para liberar una cita del CRM sin confirmar. */
export const AYUDA_LIBERAR_CITAS =
  'Una cita creada en el CRM queda «por confirmar» hasta que recepción la confirma. Si nadie la confirma en estas horas, el CRM la libera y el cupo vuelve a estar disponible. Si el cliente respondió «Confirmo» al recordatorio, no se libera. El CRM revisa cada hora.';

/** Lo que pasa al encender «La IA confirma las citas», en palabras del negocio. */
export const AVISO_IA_CONFIRMA =
  'Cuando la IA tenga el cupo apartado y todos los datos del cliente, dejará la cita confirmada sin que una asesora la revise antes. Si el cliente pide algo fuera de lo normal, la IA sigue pasando la conversación a una persona.';

interface BorradorAjustes {
  capacidadFranja: number;
  franjaMin: number;
  margenMin: number;
  horizonteDias: number;
  /** CONTRATO-3 horas que una apartada espera a que la confirmen (24 propuestas, pendiente del negocio). */
  caducidadHoras: number;
  /** Horas que una cita del CRM espera a que la confirmen antes de liberarse (48 por defecto). */
  horasLiberarCitas: number;
}

interface BorradorHorario {
  activo: boolean;
  inicio: string;
  fin: string;
}

interface BorradorBloqueo {
  fecha: string;
  tipo: TipoBloqueoAgendaIa;
  desde: string;
  hasta: string;
  motivo: string;
}

/** Un valor de la auditoría como texto: solo cadenas, números y booleanos; lo demás, «—». */
function texto(valor: unknown): string {
  return typeof valor === 'string' || typeof valor === 'number' || typeof valor === 'boolean' ? String(valor) : '—';
}

/**
 * «Caduca en 5 h» (CONTRATO-3): cuánto le queda a una reserva apartada
 * antes de que el CRM la libere sola. Pasada la hora, la libera la siguiente
 * vuelta del trabajo (cada 15 min).
 */
export function textoCaducidad(caducaEn: string, ahoraMs: number): string {
  const ms = Date.parse(caducaEn) - ahoraMs;
  if (Number.isNaN(ms)) return '';
  if (ms <= 0) return 'Caducada: se libera en la próxima revisión';
  const minutos = Math.ceil(ms / 60_000);
  if (minutos < 60) return `Caduca en ${minutos} min`;
  const horas = Math.round(ms / 3_600_000);
  if (horas < 48) return `Caduca en ${horas} h`;
  return `Caduca en ${Math.round(ms / 86_400_000)} días`;
}

/** Lunes de la semana de `fecha` (el negocio cuenta la semana de lunes a domingo). */
export function lunesDe(fecha: string): string {
  const dia = new Date(`${fecha}T12:00:00Z`).getUTCDay();
  return sumarDias(fecha, -((dia + 6) % 7));
}

/** Lo que pide el calendario: una semana desde el lunes, o seis semanas desde el lunes de la semana del día 1. */
export function rangoCalendario(vista: VistaCalendarioIa, ancla: string): { desde: string; dias: number } {
  if (vista === 'semana') return { desde: lunesDe(ancla), dias: 7 };
  return { desde: lunesDe(`${ancla.slice(0, 8)}01`), dias: LIMITES_AGENDA_IA.diasCalendario.max };
}

/**
 * `/panel/agenda/ia`: la pestaña «Lo que agenda la IA» del módulo «Agenda». Tres partes por
 * `?ver=`: «Reservas» (lista de espera y lo que la IA apartó, que la asesora confirma), «Reglas y cupos»
 * (interruptor en la cabecera, cupo, margen, duración, horizonte y caducidad; horario base; reglas por servicio;
 * profesionales sin horario; calendario con bloqueo de franja o día; días off, festivos y cierres) e «Historial».
 *
 * Hasta eran dos módulos con la misma pantalla y el menú resaltaba los dos. Ahora es una sola: ver pide
 * `agenda-ia:ver` (sin él, vuelve a «Citas»); cambiar las reglas, `agenda-ia:administrar`; decidir una reserva,
 * `agenda-ia:ver` sin ser de solo lectura. Lo mismo que exige la API. Cada parte pide sus datos la primera vez que se
 * abre (los ajustes, siempre: los usan el interruptor y el aviso de caducidad de las reservas).
 *
 * Sin botón «Actualizar». Las reservas, que son lo que llega
 * solo (las aparta el agente), van por el mecanismo común
 * (`core/shared/datos/recurso.ts`) y se refrescan cada 60 s. Ajustes, horario,
 * calendario, bloqueos e historial siguen con su carga propia: se leen al
 * entrar y tras cada cambio hecho aquí, y los ajustes y el horario son
 * borradores que un refresco de fondo pisaría.
 */
@Component({
  selector: 'app-agenda-ia',
  standalone: true,
  imports: [SELECTOR_CRM,
    MatButtonModule,
    MatDialogModule,
    MatSlideToggleModule,
    BadgeEstadoComponent,
    ReglaAbonoComponent,
    PestanasAgendaComponent,
    EstadoVacioComponent,
    CalendarioAgendaIaComponent,
    ListaEsperaComponent,
    ReglasServicioAgendaIaComponent,
    ProfesionalSinHorarioAgendaIaComponent,
    AyudaComponent,
    CargandoMarcaComponent,
    InterruptoresComponent,
  ],
  templateUrl: './agenda-ia.component.html',
  styleUrl: './agenda-ia.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AgendaIaComponent implements OnInit {
  private servicio = inject(AgendaIaService);
  private dialogo = inject(MatDialog);
  private notificador = inject(NotificadorService);
  private almacen = inject(AlmacenDatos);

  private ruta = inject(ActivatedRoute, { optional: true });
  private router = inject(Router, { optional: true });
  private sesion = inject(SesionService);

  /** ver la pestaña (sin esto, vuelve a «Citas»). */
  readonly puedeVer = this.sesion.puede('agenda-ia:ver');
  /** Cambiar interruptor, cupo, horario, bloqueos y reglas por servicio. */
  readonly puedeAdministrar = puedeEscribir(this.sesion, 'agenda-ia:administrar');
  /** Lo que hace el CRM al confirmar la IA una cita: lo ve quien tiene el permiso de configurar la agenda de la IA. */
  readonly verInterruptores = this.sesion.puede('agenda-ia:administrar');
  // un rol de solo lectura (AUDITORÍA) ve las reservas, pero no decide.
  readonly puedeDecidir = puedeEscribir(this.sesion, 'agenda-ia:ver');
  readonly vistas = VISTAS_AGENDA_IA;
  readonly ver = signal<VistaAgendaIa>(vistaDe(this.ruta?.snapshot.queryParamMap.get('ver')));
  /** Qué partes ya se abrieron: se pintan una vez y pidieron sus datos (después solo se ocultan). */
  readonly abiertas = signal<ReadonlySet<VistaAgendaIa>>(new Set());
  readonly limites = LIMITES_AGENDA_IA;
  readonly ayudaCaducidad = AYUDA_CADUCIDAD;
  readonly ordenDias = ORDEN_DIAS;
  readonly nombreDia = NOMBRE_DIA_SEMANA;
  readonly tiposBloqueo = TIPOS_BLOQUEO_AGENDA_IA;
  readonly nombreTipo = NOMBRE_TIPO_BLOQUEO_AGENDA_IA;
  readonly estadosReserva = ESTADOS_RESERVA_AGENDA_IA;
  readonly nombreEstado = NOMBRE_ESTADO_RESERVA_AGENDA_IA;
  readonly tonoEstado = TONO_ESTADO;
  readonly nombreDecision = NOMBRE_DECISION;
  readonly nombreMotivoLiberacion = NOMBRE_MOTIVO_LIBERACION_AGENDA_IA;

  // Ajustes y horario.
  readonly vistaAjustes = signal<VistaAjustesAgendaIa | null>(null);
  readonly cargandoAjustes = signal(true);
  readonly falloAjustes = signal<string | null>(null);
  readonly borrador = signal<BorradorAjustes | null>(null);
  readonly guardandoAjustes = signal(false);
  readonly cambiandoInterruptor = signal(false);
  readonly cambiandoIaConfirma = signal(false);
  readonly ayudaLiberarCitas = AYUDA_LIBERAR_CITAS;
  readonly avisoIaConfirma = AVISO_IA_CONFIRMA;
  readonly borradoresHorario = signal<ReadonlyMap<number, BorradorHorario>>(new Map());
  readonly guardandoHorario = signal<ReadonlySet<number>>(new Set());
  readonly activa = computed(() => this.vistaAjustes()?.ajustes.activo === true);
  readonly iaConfirma = computed(() => this.vistaAjustes()?.ajustes.iaConfirma === true);

  // Calendario.
  readonly vista = signal<VistaCalendarioIa>('semana');
  readonly ancla = signal(hoyNegocio());
  readonly rango = computed(() => rangoCalendario(this.vista(), this.ancla()));
  readonly calendario = signal<CalendarioAgendaIa | null>(null);
  readonly cargandoCalendario = signal(true);
  readonly falloCalendario = signal<string | null>(null);
  readonly ocupadas = signal<ReadonlySet<string>>(new Set());

  // Bloqueos.
  readonly bloqueos = signal<BloqueoAgendaIa[]>([]);
  readonly cargandoBloqueos = signal(true);
  readonly falloBloqueos = signal<string | null>(null);
  readonly nuevoBloqueo = signal<BorradorBloqueo>({ fecha: '', tipo: 'off', desde: '', hasta: '', motivo: '' });
  readonly creandoBloqueo = signal(false);
  readonly quitando = signal<string | null>(null);

  // Reservas.
  readonly filtroReservas = signal<EstadoReservaAgendaIa | ''>('');
  /** Una entrada de la caché por filtro de estado. */
  readonly recursoReservas = recurso(
    () => `agenda-ia:reservas:${this.filtroReservas() || 'todas'}`,
    () => this.servicio.reservas(this.filtroReservas() || undefined),
    { cuando: () => this.puedeVer && this.ver() === 'reservas' },
  );
  /**
   * Reservas decididas aquí, a la espera del siguiente refresco: la fila
   * cambia al instante con lo que devolvió el servidor, como antes. Se vacía
   * sola cuando llega la lista nueva, que ya trae el cambio.
   */
  private readonly decididas = linkedSignal<ReservaAgendaIa[] | null, ReadonlyMap<string, ReservaAgendaIa>>({
    source: this.recursoReservas.datos,
    computation: () => new Map(),
  });
  readonly reservas = computed<ReservaAgendaIa[]>(() => {
    const decididas = this.decididas();
    return (this.recursoReservas.datos() ?? []).map(r => decididas.get(r.id) ?? r);
  });
  readonly cargandoReservas = computed(() => this.recursoReservas.primeraCarga());
  /** Solo sin nada a la vista: si un refresco falla, se quedan las últimas reservas leídas. */
  readonly falloReservas = computed(() => (this.recursoReservas.tieneDatos() ? null : this.recursoReservas.error()));
  readonly decidiendo = signal<string | null>(null);
  /** El momento con el que se calcula «caduca en …»: el de la última lectura de las reservas. */
  readonly ahoraReservas = computed(() => this.recursoReservas.actualizadoEn()?.getTime() ?? Date.now());

  // Historial.
  readonly historial = signal<CambioHistorialAgendaIa[]>([]);
  readonly cargandoHistorial = signal(true);
  readonly falloHistorial = signal<string | null>(null);
  readonly alcanceHistorial = signal<'reglas' | 'todo'>('reglas');

  /** El título del periodo que se ve: «Semana del 2 de noviembre» o «noviembre de 2026». */
  readonly tituloPeriodo = computed(() => {
    if (this.vista() === 'semana') return `Semana del ${diaLargoNegocio(this.rango().desde).toLocaleLowerCase('es-CO')}`;
    const mes = new Date(`${this.ancla().slice(0, 8)}15T12:00:00Z`).toLocaleDateString('es-CO', { timeZone: 'UTC', month: 'long', year: 'numeric' });
    return mes.charAt(0).toLocaleUpperCase('es-CO') + mes.slice(1);
  });

  constructor() {
    // Cambiar `?ver=` desde fuera (el enlace de la pestaña de arriba, el botón atrás) cambia la parte que se ve.
    this.ruta?.queryParamMap.pipe(takeUntilDestroyed(inject(DestroyRef))).subscribe(params => this.abrir(vistaDe(params.get('ver'))));
  }

  /** Los ajustes se leen al entrar; cada parte, la primera vez que se abre. Las reservas las carga su recurso. */
  ngOnInit(): void {
    if (!this.puedeVer) {
      void this.router?.navigateByUrl('/panel/agenda');
      return;
    }
    this.cargarAjustes();
    this.abrir(this.ver());
  }

  /** Abre una parte y, si es la primera vez, pide sus datos. */
  abrir(vista: VistaAgendaIa): void {
    this.ver.set(vista);
    if (!this.puedeVer || this.abiertas().has(vista)) return;
    this.abiertas.set(new Set([...this.abiertas(), vista]));
    if (vista === 'reglas') {
      this.cargarCalendario();
      this.cargarBloqueos();
    } else if (vista === 'historial') {
      this.cargarHistorial();
    }
  }

  /** Clic en una parte. `?ver=` solo la elige al entrar (los enlaces de antes a «Reglas» llegan con `?ver=reglas`). */
  elegirVista(vista: VistaAgendaIa): void {
    this.abrir(vista);
  }

  //****  Ajustes, interruptor y horario  ****//

  cargarAjustes(): void {
    this.cargandoAjustes.set(true);
    this.falloAjustes.set(null);
    this.servicio.ajustes().subscribe({
      next: vista => this.aplicarAjustes(vista),
      error: (error: unknown) => {
        this.cargandoAjustes.set(false);
        this.falloAjustes.set(this.mensaje(error, 'No pudimos leer la agenda de la IA.'));
      },
    });
  }

  /**
   * Encender pide confirmación: desde ese momento la IA ofrece estas franjas a clientes reales. Apagar también pregunta,
   * sin rojo (se vuelve a encender aquí mismo): los clientes dejan de ver horarios.
   */
  interruptor(): void {
    const vista = this.vistaAjustes();
    if (!this.puedeAdministrar || !vista || this.cambiandoInterruptor()) return;
    const activo = !vista.ajustes.activo;
    if (!activo) {
      confirmar(this.dialogo, {
        titulo: 'Apagar la agenda de la IA',
        mensaje:
          'La IA deja de ofrecer horarios y pasa a una asesora a quien quiera agendar. Las reservas que ya apartó siguen en «Reservas», y las reglas y los bloqueos se conservan. Se vuelve a encender aquí mismo.',
        textoConfirmar: 'Apagar',
      }).subscribe(si => {
        if (si) this.enviarInterruptor(false);
      });
      return;
    }
    const datos: DatosConfirmar = {
      titulo: 'Encender la agenda de la IA',
      mensaje:
        'La IA ofrecerá a los clientes solo los horarios con cupo. Si piden con menos anticipación que el margen, pasa la conversación a una asesora.',
      detalle: 'Revisa antes el horario del negocio, los festivos y los cierres.',
      textoConfirmar: 'Encender',
    };
    this.dialogo
      .open(ConfirmarDialogComponent, { data: datos, width: '30rem', maxWidth: '94vw' })
      .afterClosed()
      .subscribe((confirmado: unknown) => {
        if (confirmado === true) this.enviarInterruptor(true);
      });
  }

  /**
   * El interruptor de la cabecera. Se deja como está hasta que el servidor responda (o hasta confirmar al encender):
   * si se cancela, no queda pintado al revés.
   */
  alternar(evento: MatSlideToggleChange): void {
    evento.source.checked = this.activa();
    this.interruptor();
  }

  campoAjuste(campo: keyof BorradorAjustes, evento: Event): void {
    const actual = this.borrador();
    if (!actual) return;
    this.borrador.set({ ...actual, [campo]: Number((evento.target as HTMLInputElement).value) });
  }

  /** Lo que cambió respecto a lo guardado. */
  readonly cambiosAjustes = computed<CambioAjustesAgendaIa>(() => {
    const vista = this.vistaAjustes();
    const borrador = this.borrador();
    if (!vista || !borrador) return {};
    const cambio: CambioAjustesAgendaIa = {};
    for (const campo of CAMPOS_AJUSTES) {
      if (borrador[campo] !== vista.ajustes[campo]) cambio[campo] = borrador[campo];
    }
    return cambio;
  });

  readonly hayCambiosAjustes = computed(() => Object.keys(this.cambiosAjustes()).length > 0);

  /** «Descartar»: vuelve a lo guardado. */
  descartarAjustes(): void {
    const vista = this.vistaAjustes();
    if (vista) this.aplicarAjustes(vista);
  }

  guardarAjustes(): void {
    const cambio = this.cambiosAjustes();
    if (!this.puedeAdministrar || Object.keys(cambio).length === 0 || this.guardandoAjustes()) return;
    // Bajar las horas para liberar citas suelta antes cupos que hoy esperan: se confirma, porque no se deshace.
    const antes = this.vistaAjustes()?.ajustes.horasLiberarCitas;
    if (cambio.horasLiberarCitas !== undefined && antes !== undefined && cambio.horasLiberarCitas < antes) {
      const datos: DatosConfirmar = {
        titulo: 'Liberar antes las citas sin confirmar',
        mensaje: `Las citas del CRM que lleven más de ${cambio.horasLiberarCitas} h sin confirmar se liberarán en la próxima revisión (cada hora), y su cupo quedará libre para otro cliente. Una cita liberada no vuelve sola: habría que agendarla de nuevo.`,
        detalle: `Antes se esperaban ${antes} h.`,
        textoConfirmar: 'Guardar y liberar antes',
        destructivo: true,
      };
      this.dialogo
        .open(ConfirmarDialogComponent, { data: datos, width: '30rem', maxWidth: '94vw' })
        .afterClosed()
        .subscribe((confirmado: unknown) => {
          if (confirmado === true) this.enviarAjustes(cambio);
        });
      return;
    }
    this.enviarAjustes(cambio);
  }

  /**
   * «La IA confirma las citas». Encender pide confirmación con lo que cambia (la cita queda confirmada sin revisión de una
   * asesora); apagar no: vuelve a confirmar una asesora. Se deja como está hasta que el servidor responda.
   */
  alternarIaConfirma(evento: MatSlideToggleChange): void {
    evento.source.checked = this.iaConfirma();
    if (!this.puedeAdministrar || this.cambiandoIaConfirma()) return;
    if (this.iaConfirma()) {
      this.enviarIaConfirma(false);
      return;
    }
    const datos: DatosConfirmar = {
      titulo: 'Que la IA confirme las citas',
      mensaje: AVISO_IA_CONFIRMA,
      detalle: 'Aplica desde el siguiente mensaje de cada conversación. Se apaga aquí mismo cuando quieras; el apagado general de la IA sigue deteniéndola por completo.',
      textoConfirmar: 'Encender',
      destructivo: true,
    };
    this.dialogo
      .open(ConfirmarDialogComponent, { data: datos, width: '30rem', maxWidth: '94vw' })
      .afterClosed()
      .subscribe((confirmado: unknown) => {
        if (confirmado === true) this.enviarIaConfirma(true);
      });
  }

  private enviarIaConfirma(iaConfirma: boolean): void {
    this.cambiandoIaConfirma.set(true);
    this.servicio.cambiarAjustes({ iaConfirma }).subscribe({
      next: vista => {
        this.cambiandoIaConfirma.set(false);
        this.aplicarAjustes(vista);
        this.notificador.exito(iaConfirma ? 'La IA confirma las citas que agenda.' : 'Las citas que agenda la IA las confirma una asesora.');
        this.refrescarHistorial();
      },
      error: (error: unknown) => {
        this.cambiandoIaConfirma.set(false);
        this.notificador.error(error, 'No pudimos guardar el cambio. Vuelve a intentarlo en un momento.');
      },
    });
  }

  private enviarAjustes(cambio: CambioAjustesAgendaIa): void {
    this.guardandoAjustes.set(true);
    this.servicio.cambiarAjustes(cambio).subscribe({
      next: vista => {
        this.guardandoAjustes.set(false);
        this.aplicarAjustes(vista);
        this.notificador.exito('Ajustes de la agenda guardados.');
        this.refrescarCalendario();
        this.refrescarHistorial();
      },
      error: (error: unknown) => {
        this.guardandoAjustes.set(false);
        this.notificador.error(error, 'No pudimos guardar los ajustes. Vuelve a intentarlo en un momento.');
      },
    });
  }

  horarioDe(dia: number): BorradorHorario {
    const borrador = this.borradoresHorario().get(dia);
    if (borrador) return borrador;
    const guardado = this.vistaAjustes()?.horario.find(h => h.diaSemana === dia);
    return guardado ? { activo: guardado.activo, inicio: guardado.inicio, fin: guardado.fin } : { activo: false, inicio: '08:00', fin: '17:00' };
  }

  guardadoDe(dia: number): HorarioDiaAgendaIa | undefined {
    return this.vistaAjustes()?.horario.find(h => h.diaSemana === dia);
  }

  campoHorario(dia: number, campo: 'inicio' | 'fin', evento: Event): void {
    const valor = (evento.target as HTMLInputElement).value;
    const siguiente = new Map(this.borradoresHorario());
    siguiente.set(dia, { ...this.horarioDe(dia), [campo]: valor });
    this.borradoresHorario.set(siguiente);
  }

  /** El interruptor «Abre» de un día (interruptor del panel, no una casilla). */
  abrirDia(dia: number, abre: boolean): void {
    const siguiente = new Map(this.borradoresHorario());
    siguiente.set(dia, { ...this.horarioDe(dia), activo: abre });
    this.borradoresHorario.set(siguiente);
  }

  horarioCambiado(dia: number): boolean {
    const borrador = this.borradoresHorario().get(dia);
    const guardado = this.guardadoDe(dia);
    if (!borrador) return false;
    if (!guardado) return true;
    return borrador.activo !== guardado.activo || borrador.inicio !== guardado.inicio || borrador.fin !== guardado.fin;
  }

  guardarHorario(dia: number): void {
    if (!this.puedeAdministrar || !this.horarioCambiado(dia) || this.guardandoHorario().has(dia)) return;
    const borrador = this.horarioDe(dia);
    this.guardandoHorario.set(new Set([...this.guardandoHorario(), dia]));
    this.servicio.cambiarHorario(dia, borrador).subscribe({
      next: () => {
        this.soltarHorario(dia);
        const siguiente = new Map(this.borradoresHorario());
        siguiente.delete(dia);
        this.borradoresHorario.set(siguiente);
        this.notificador.exito(`Horario del ${NOMBRE_DIA_SEMANA[dia]?.toLocaleLowerCase('es-CO')} guardado.`);
        this.cargarAjustes();
        this.refrescarCalendario();
        this.refrescarHistorial();
      },
      error: (error: unknown) => {
        this.soltarHorario(dia);
        this.notificador.error(error, 'No pudimos guardar el horario.');
      },
    });
  }

  //****  Calendario  ****//

  cargarCalendario(): void {
    const { desde, dias } = this.rango();
    this.cargandoCalendario.set(true);
    this.falloCalendario.set(null);
    this.servicio.calendario(desde, dias).subscribe({
      next: calendario => {
        this.calendario.set(calendario);
        this.cargandoCalendario.set(false);
      },
      error: (error: unknown) => {
        this.cargandoCalendario.set(false);
        this.falloCalendario.set(this.mensaje(error, 'No pudimos leer el calendario.'));
      },
    });
  }

  cambiarVista(vista: VistaCalendarioIa): void {
    if (vista === this.vista()) return;
    this.vista.set(vista);
    this.cargarCalendario();
  }

  /** Una semana o un mes hacia atrás (-1) o hacia adelante (1). */
  mover(pasos: number): void {
    const ancla = this.ancla();
    if (this.vista() === 'semana') {
      this.ancla.set(sumarDias(ancla, 7 * pasos));
    } else {
      const [anio, mes] = ancla.split('-').map(Number);
      const fecha = new Date(Date.UTC(anio ?? 1970, (mes ?? 1) - 1 + pasos, 1));
      this.ancla.set(fecha.toISOString().slice(0, 10));
    }
    this.cargarCalendario();
  }

  irAHoy(): void {
    this.ancla.set(hoyNegocio());
    this.cargarCalendario();
  }

  bloquearFranja(franja: FranjaABloquear): void {
    if (!this.puedeAdministrar) return;
    const clave = `${franja.fecha} ${franja.desde}`;
    this.marcar(clave, true);
    this.servicio.bloquear({ fecha: franja.fecha, desde: franja.desde, hasta: franja.hasta, tipo: 'bloqueo' }).subscribe({
      next: () => {
        this.marcar(clave, false);
        this.notificador.exito(`Franja de las ${franja.desde} bloqueada: la IA ya no la ofrece.`);
        this.trasCambiarBloqueos();
      },
      error: (error: unknown) => {
        this.marcar(clave, false);
        this.notificador.error(error, 'No pudimos bloquear la franja.');
        this.cargarCalendario();
      },
    });
  }

  bloquearDia(fecha: string): void {
    if (!this.puedeAdministrar) return;
    this.marcar(fecha, true);
    this.servicio.bloquear({ fecha, tipo: 'bloqueo' }).subscribe({
      next: () => {
        this.marcar(fecha, false);
        this.notificador.exito('Día bloqueado: la IA no ofrece ninguna franja de ese día.');
        this.trasCambiarBloqueos();
      },
      error: (error: unknown) => {
        this.marcar(fecha, false);
        this.notificador.error(error, 'No pudimos bloquear el día.');
        this.cargarCalendario();
      },
    });
  }

  /** «Quitar» en la lista de bloqueos: pregunta antes, porque el día o las horas vuelven a ofrecerse. */
  quitarBloqueo(b: BloqueoAgendaIa): void {
    if (!this.puedeAdministrar || this.quitando()) return;
    confirmar(this.dialogo, {
      titulo: 'Quitar el bloqueo',
      mensaje: 'La IA vuelve a ofrecer ese tiempo a los clientes, si tiene cupo. Las citas y reservas que ya hay no cambian.',
      detalle: `${this.diaLargo(b.fecha)} · ${this.horasBloqueo(b)} · ${NOMBRE_TIPO_BLOQUEO_AGENDA_IA[b.tipo]}${b.motivo ? ` · ${b.motivo}` : ''}`,
      textoConfirmar: 'Quitar',
      destructivo: true,
    }).subscribe(si => {
      if (si) this.desbloquear(b.id);
    });
  }

  /** Desbloquear desde el calendario: es el mismo clic que bloqueó, así que no pregunta. */
  desbloquear(id: string): void {
    if (!this.puedeAdministrar || this.quitando()) return;
    this.quitando.set(id);
    this.servicio.desbloquear(id).subscribe({
      next: () => {
        this.quitando.set(null);
        this.notificador.exito('Bloqueo quitado: la IA vuelve a ofrecer lo que tenga cupo.');
        this.trasCambiarBloqueos();
      },
      error: (error: unknown) => {
        this.quitando.set(null);
        this.notificador.error(error, 'No pudimos quitar el bloqueo.');
        this.cargarCalendario();
      },
    });
  }

  //****  Días off, festivos y cierres  ****//

  cargarBloqueos(): void {
    this.cargandoBloqueos.set(true);
    this.falloBloqueos.set(null);
    this.servicio.bloqueos().subscribe({
      next: lista => {
        this.bloqueos.set(lista);
        this.cargandoBloqueos.set(false);
      },
      error: (error: unknown) => {
        this.cargandoBloqueos.set(false);
        this.falloBloqueos.set(this.mensaje(error, 'No pudimos leer los bloqueos.'));
      },
    });
  }

  campoBloqueo(campo: keyof BorradorBloqueo, evento: Event | string): void {
    const valor = (typeof evento === 'string' ? evento : (evento.target as HTMLInputElement).value);
    this.nuevoBloqueo.set({ ...this.nuevoBloqueo(), [campo]: valor });
  }

  readonly bloqueoValido = computed(() => {
    const b = this.nuevoBloqueo();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.fecha)) return false;
    if (!b.desde && !b.hasta) return true;
    return /^\d{2}:\d{2}$/.test(b.desde) && /^\d{2}:\d{2}$/.test(b.hasta) && b.hasta > b.desde;
  });

  crearBloqueo(): void {
    if (!this.puedeAdministrar || !this.bloqueoValido() || this.creandoBloqueo()) return;
    const b = this.nuevoBloqueo();
    this.creandoBloqueo.set(true);
    this.servicio
      .bloquear({
        fecha: b.fecha,
        tipo: b.tipo,
        desde: b.desde || null,
        hasta: b.hasta || null,
        motivo: b.motivo.trim() || null,
      })
      .subscribe({
        next: () => {
          this.creandoBloqueo.set(false);
          this.nuevoBloqueo.set({ fecha: '', tipo: b.tipo, desde: '', hasta: '', motivo: '' });
          this.notificador.exito(`${NOMBRE_TIPO_BLOQUEO_AGENDA_IA[b.tipo]} añadido.`);
          this.trasCambiarBloqueos();
        },
        error: (error: unknown) => {
          this.creandoBloqueo.set(false);
          this.notificador.error(error, 'No pudimos añadir el bloqueo.');
        },
      });
  }

  //****  Reservas  ****//

  /** «Reintentar» del error de las reservas. */
  cargarReservas(): void {
    this.recursoReservas.recargar();
  }

  /** Cambiar el filtro cambia la clave del recurso, que pide lo que no tenga fresco. */
  filtrarReservas(elegido: string): void {
    this.filtroReservas.set(elegido as EstadoReservaAgendaIa | '');
  }

  /** «Caduca en …» de una reserva apartada; vacío en las demás. */
  caducidad(r: ReservaAgendaIa): string {
    return r.estado === 'apartada' && r.caducaEn ? textoCaducidad(r.caducaEn, this.ahoraReservas()) : '';
  }

  /**
   * En qué orden llegó esta reserva a su franja, contando todas las de la lista con la misma hora de inicio
   * (sea cual sea su estado): «1.º de 2». Vacío si es la única. Sirve para resolver «¿quién pidió primero?».
   */
  ordenEnFranja(r: ReservaAgendaIa): string {
    const mismas = this.reservas()
      .filter(x => x.inicio === r.inicio)
      .sort((a, b) => a.creadaEn.localeCompare(b.creadaEn) || a.id.localeCompare(b.id));
    return mismas.length > 1 ? `${mismas.findIndex(x => x.id === r.id) + 1}.º de ${mismas.length} en esta franja` : '';
  }

  decisiones(r: ReservaAgendaIa): readonly DecisionReservaIa[] {
    if (!this.puedeDecidir) return [];
    return DECISIONES_POR_ESTADO[r.estado];
  }

  /** Confirmar va directo; rechazar y liberar sueltan el cupo, así que preguntan antes. */
  decidir(r: ReservaAgendaIa, decision: DecisionReservaIa): void {
    if (!this.decisiones(r).includes(decision) || this.decidiendo()) return;
    if (decision === 'confirmar' && r.abonoEstado === 'pendiente') {
      // La cita pedía un abono que nadie ha validado en Pagos: confirmarla así se decide a sabiendas.
      confirmar(this.dialogo, {
        titulo: 'Confirmar sin el abono',
        mensaje: `Esta reserva espera un abono de ${pesosAgendaIa(r.abonoCop ?? 0)} que nadie ha validado en Pagos. Si la confirmas ahora, la cita queda confirmada sin ese pago. Lo normal es registrar el pago en Pagos unido a esta reserva: al validarlo, se confirma sola.`,
        detalle: `${this.fechaHora(r.inicio)} · ${r.servicio ?? 'Sin servicio'}`,
        textoConfirmar: 'Confirmar sin abono',
        destructivo: true,
      }).subscribe(si => {
        if (si) this.enviarDecision(r, decision);
      });
      return;
    }
    if (decision === 'confirmar') {
      this.enviarDecision(r, decision);
      return;
    }
    confirmar(this.dialogo, {
      titulo: decision === 'rechazar' ? 'Rechazar la reserva' : 'Liberar la reserva',
      mensaje:
        decision === 'rechazar'
          ? 'El cupo queda libre para otro cliente y la reserva pasa a «Rechazada». Avísale al cliente por Chatwoot. La conversación no cambia.'
          : 'El cupo queda libre para otro cliente y la reserva pasa a «Liberada». Si quiere volver, hay que agendarla de nuevo. La conversación no cambia.',
      detalle: `${this.fechaHora(r.inicio)} · ${r.servicio ?? 'Sin servicio'}`,
      textoConfirmar: NOMBRE_DECISION[decision],
      destructivo: true,
    }).subscribe(si => {
      if (si) this.enviarDecision(r, decision);
    });
  }

  private enviarDecision(r: ReservaAgendaIa, decision: DecisionReservaIa): void {
    this.decidiendo.set(r.id);
    this.servicio.decidir(r.id, decision).subscribe({
      next: actualizada => {
        this.decidiendo.set(null);
        this.decididas.set(new Map([...this.decididas(), [actualizada.id, actualizada]]));
        this.notificador.exito(`Reserva ${NOMBRE_ESTADO_RESERVA_AGENDA_IA[actualizada.estado].toLocaleLowerCase('es-CO')}.`);
        this.refrescarCalendario();
        if (this.alcanceHistorial() === 'todo') this.refrescarHistorial();
        // Confirmar o liberar cambia las citas: las del Dashboard y la agenda, si están abiertas.
        this.almacen.invalidar('agenda', 'panel');
      },
      error: (error: unknown) => {
        this.decidiendo.set(null);
        this.notificador.error(error, 'No pudimos cambiar la reserva. Revisa su estado y vuelve a intentarlo.');
        this.cargarReservas();
      },
    });
  }

  //****  Historial  ****//

  cargarHistorial(): void {
    this.cargandoHistorial.set(true);
    this.falloHistorial.set(null);
    this.servicio.historial(this.alcanceHistorial()).subscribe({
      next: lista => {
        this.historial.set(lista);
        this.cargandoHistorial.set(false);
      },
      error: (error: unknown) => {
        this.cargandoHistorial.set(false);
        this.falloHistorial.set(this.mensaje(error, 'No pudimos leer el historial.'));
      },
    });
  }

  cambiarAlcance(evento: Event): void {
    this.alcanceHistorial.set((evento.target as HTMLInputElement).checked ? 'todo' : 'reglas');
    this.cargarHistorial();
  }

  /** «Cambió los ajustes: cupo por franja 4 → 2». Sin datos de clientes: la auditoría no los guarda. */
  describir(h: CambioHistorialAgendaIa): string {
    const base = DESCRIPCION_ACCION[h.accion] ?? h.accion;
    const d = h.despues ?? {};
    const a = h.antes ?? {};
    if (h.accion === 'agenda_ia_ajustes_cambiados') {
      const partes = Object.keys(NOMBRE_CAMPO)
        .filter(k => k in d)
        .map(k => (k === 'activo' ? (d[k] ? 'encendió la agenda' : 'apagó la agenda') : `${NOMBRE_CAMPO[k]} ${texto(a[k])} → ${texto(d[k])}`));
      return `${base}: ${partes.join(', ')}`;
    }
    if (h.accion === 'agenda_ia_horario_cambiado') {
      const dia = NOMBRE_DIA_SEMANA[Number(d.diaSemana)] ?? '';
      return `${base}: ${dia} ${d.activo ? `${texto(d.inicio)}–${texto(d.fin)}` : 'sin atención'}`;
    }
    if (h.accion === 'agenda_ia_reserva_liberada' && d.motivo === 'caducada') {
      return `Liberó una reserva apartada que nadie confirmó en ${texto(d.caducidadHoras)} h`;
    }
    if (h.accion === 'agenda_ia_bloqueo_creado' || h.accion === 'agenda_ia_bloqueo_eliminado') {
      const fuente = h.accion === 'agenda_ia_bloqueo_creado' ? d : a;
      const tipo = NOMBRE_TIPO_BLOQUEO_AGENDA_IA[fuente.tipo as TipoBloqueoAgendaIa] ?? texto(fuente.tipo);
      const horas = fuente.desde ? ` ${texto(fuente.desde)}–${texto(fuente.hasta)}` : ' (día completo)';
      return `${base}: ${tipo.toLocaleLowerCase('es-CO')} el ${texto(fuente.fecha)}${horas}`;
    }
    return base;
  }

  //****  Formato  ****//

  fechaHora(iso: string | null): string {
    return iso ? fechaHoraNegocio(iso) : '—';
  }

  fechaHoraSegundos(iso: string | null): string {
    return iso ? fechaHoraSegundosNegocio(iso) : '—';
  }

  horasBloqueo(b: BloqueoAgendaIa): string {
    return b.desde ? `${b.desde}–${b.hasta}` : 'Día completo';
  }

  diaLargo(fecha: string): string {
    return diaLargoNegocio(fecha);
  }

  /**
   * Los festivos nacionales de hoy a 12 meses: los primeros {@link FESTIVOS_VISIBLES} a la vista y el resto plegado. El
   * CRM manda todos los que conoce (hasta 2100); mostrarlos todos llenaba la pantalla sin decir nada útil.
   */
  festivosProximos(lista: readonly string[]): { visibles: string[]; resto: string[] } {
    const hoy = hoyNegocio();
    const tope = sumarDias(hoy, 365);
    const proximos = [...lista].filter(f => f >= hoy && f <= tope).sort();
    return { visibles: proximos.slice(0, FESTIVOS_VISIBLES), resto: proximos.slice(FESTIVOS_VISIBLES) };
  }

  /** «Martes 8 de diciembre», con el año solo si no es el de hoy. */
  festivoCorto(fecha: string): string {
    const largo = diaLargoNegocio(fecha).replace(',', '');
    return fecha.slice(0, 4) === hoyNegocio().slice(0, 4) ? largo : `${largo} de ${fecha.slice(0, 4)}`;
  }

  //****  Apoyo  ****//

  private enviarInterruptor(activo: boolean): void {
    this.cambiandoInterruptor.set(true);
    this.servicio.cambiarAjustes({ activo }).subscribe({
      next: vista => {
        this.cambiandoInterruptor.set(false);
        this.aplicarAjustes(vista);
        this.notificador.exito(activo ? 'Agenda de la IA encendida.' : 'Agenda de la IA apagada: agendan las asesoras.');
        this.refrescarCalendario();
        this.refrescarHistorial();
      },
      error: (error: unknown) => {
        this.cambiandoInterruptor.set(false);
        this.notificador.error(error, 'No pudimos encender ni apagar la agenda de la IA. Vuelve a intentarlo en un momento.');
      },
    });
  }

  /** La regla del abono se guardó: la vista nueva y el historial. */
  trasGuardarAbono(vista: VistaAjustesAgendaIa): void {
    this.aplicarAjustes(vista);
    this.refrescarHistorial();
  }

  /** «Espera abono de $150.000» o «Abono recibido», o nada si la reserva no pide abono. */
  abono(r: ReservaAgendaIa): string | null {
    if (r.abonoEstado === 'pendiente' && r.abonoCop) return `Espera abono de ${pesosAgendaIa(r.abonoCop)}`;
    if (r.abonoEstado === 'recibido' && r.abonoCop) return `Abono de ${pesosAgendaIa(r.abonoCop)} recibido`;
    return null;
  }

  private aplicarAjustes(vista: VistaAjustesAgendaIa): void {
    this.vistaAjustes.set(vista);
    this.cargandoAjustes.set(false);
    const { capacidadFranja, franjaMin, margenMin, horizonteDias, caducidadHoras, horasLiberarCitas } = vista.ajustes;
    this.borrador.set({ capacidadFranja, franjaMin, margenMin, horizonteDias, caducidadHoras, horasLiberarCitas });
  }

  private trasCambiarBloqueos(): void {
    this.cargarCalendario();
    this.cargarBloqueos();
    this.refrescarHistorial();
  }

  /** Tras un cambio: el historial solo se vuelve a pedir si ya se abrió (si no, se pide al abrirlo). */
  private refrescarHistorial(): void {
    if (this.abiertas().has('historial')) this.cargarHistorial();
  }

  /** Tras un cambio de ajustes u horario: el calendario solo si ya se abrió «Reglas y cupos». */
  private refrescarCalendario(): void {
    if (this.abiertas().has('reglas')) this.cargarCalendario();
  }

  private marcar(clave: string, ocupada: boolean): void {
    const siguiente = new Set(this.ocupadas());
    if (ocupada) siguiente.add(clave);
    else siguiente.delete(clave);
    this.ocupadas.set(siguiente);
  }

  private soltarHorario(dia: number): void {
    const quedan = new Set(this.guardandoHorario());
    quedan.delete(dia);
    this.guardandoHorario.set(quedan);
  }

  private mensaje(error: unknown, respaldo: string): string {
    return esErrorApi(error) ? error.mensaje : respaldo;
  }
}
