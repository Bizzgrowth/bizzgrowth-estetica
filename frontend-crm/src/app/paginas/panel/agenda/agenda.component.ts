import { A11yModule } from '@angular/cdk/a11y';
import { OverlayModule } from '@angular/cdk/overlay';
import { Component, DestroyRef, NgZone, OnInit, computed, effect, inject, signal, untracked } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatNativeDateModule } from '@angular/material/core';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ActivatedRoute } from '@angular/router';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import {
  estadoVisualCita,
  type CalendarioAgenda,
  type CitaCalendario,
  type ProfesionalCalendario,
  type ClienteVista,
  type ResumenAgenda,
} from '@bizzgrowth-crm/contratos';
import { AparecerDirective } from '../../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { recurso } from '../../../core/shared/datos/recurso';
import { AgendaService } from '../../../core/shared/services/agenda.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ClientesService } from '../../../core/shared/services/clientes.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { diaLargoNegocio, hoyNegocio, sumarDias } from '../../../core/shared/utilidades/formato';
import {
  ETIQUETA_TIPO_CITA as ETIQUETA_TIPO,
  columnasDia,
  columnasSemana,
  fechaNegocioDe,
  lunesDe,
  rangoSemana,
  textoPeriodoSemana,
} from './calendario/geometria';
import { AnoAgendaComponent } from './calendario/ano-agenda.component';
import { ListaAgendaComponent } from './calendario/lista-agenda.component';
import { MesAgendaComponent, rangoAno, rangoMes, sumarMeses, textoPeriodoMes } from './calendario/mes-agenda.component';
import { PanelCitaComponent, type DatosPanelCita, type ResultadoPanelCita } from './calendario/panel-cita.component';
import { RejillaAgendaComponent, type AgendarEnHueco } from './calendario/rejilla-agenda.component';
import { PestanasAgendaComponent } from './pestanas-agenda.component';
import { CrearCitaComponent, type DatosCrearCita } from './crear-cita.component';
import { ZONA } from '../../../core/shared/utilidades/formato';

/**
 * Dónde se recuerdan los profesionales ocultos (Día y Lista). Solo son ids de
 * profesionales, nada de clientes; y se guardan los ocultos, no los
 * visibles, para que un profesional nuevo aparezca activo sin tocar nada.
 */
export const CLAVE_OCULTOS = 'crm.agenda.dia.ocultos';
/** Dónde se recuerda la vista elegida (Día, Semana, Mes, Año o Lista). */
export const CLAVE_VISTA = 'crm.agenda.vista';

/** Cada cuánto avanza «ahora»: la línea de la hora actual y el «sin llegar». */
export const INTERVALO_AHORA_MS = 60_000;

/**
 * Con más profesionales que esto, el desplegable trae un buscador: con 200
 * nombres, recorrer la lista a ojo no es practicable.
 */
export const UMBRAL_BUSCADOR = 8;

/** En el orden de los botones. `ano` va sin ñ: es un identificador. */
export const VISTAS = ['dia', 'semana', 'mes', 'ano', 'lista'] as const;
export type VistaAgenda = (typeof VISTAS)[number];

/** Lo que devuelve «Agendar cita» al guardar: lo justo para ir a ella. */
interface CitaRecienAgendada {
  id: string;
  inicio: string;
  profesionalId: string;
}

/** Minúsculas y sin tildes, para que «maria» encuentre a «María». */
function normalizar(texto: string): string {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/**
 * Agenda en calendario (AGENDA-CALENDARIO; pedido del usuario).
 *
 * - **Día**: una columna por cada profesional elegido en el selector (de
 *   selección múltiple, con «Todos»); las flechas mueven un día.
 * - **Semana**: un solo profesional, una columna por día que trabaja el negocio;
 *   el selector pasa a selección única (sin «Todos») y las flechas mueven una
 *   semana. Al entrar se toma el primer profesional visible.
 * - **Lista**: las citas de la semana de los profesionales elegidos,
 *   agrupadas por día (`<app-lista-agenda>`).
 * **Mes** y **Año**: solo para ver qué días tienen algo
 *   agendado y cuánto (`<app-mes-agenda>`, `<app-ano-agenda>`). Piden
 *   `agenda/resumen` (fechas y números, sin clientes) una vez por vista: las
 *   6 semanas visibles o el año entero. No se agenda desde ellas. El selector
 *   es de selección única con «Todos»; un clic en un día abre Día y un clic
 *   en un mes abre Mes.
 *
 * Los profesionales se eligen en un desplegable con casillas y buscador, no
 * en chips: con 200 profesionales los chips no se pueden manejar (pedido del
 * usuario). Las pastillas del resumen quedan a la derecha; «sin llegar» solo
 * en Día.
 *
 * Los datos van por el mecanismo común (`recurso`), una entrada por día en
 * Día y una por semana en Semana y Lista: la misma ruta, otro rango. Un clic
 * en una cita abre su detalle en el panel lateral; un clic en un hueco libre,
 * «Agendar cita» con todo puesto.
 */
@Component({
  selector: 'app-agenda',
  standalone: true,
  imports: [
    A11yModule,
    OverlayModule,
    MatButtonModule,
    MatDatepickerModule,
    MatNativeDateModule,
    MatDialogModule,
    MatTooltipModule,
    TranslateModule,
    AparecerDirective,
    CargandoMarcaComponent,
    EstadoVacioComponent,
    IconoComponent,
    AnoAgendaComponent,
    ListaAgendaComponent,
    MesAgendaComponent,
    RejillaAgendaComponent,
    PestanasAgendaComponent,
  ],
  templateUrl: './agenda.component.html',
  styleUrl: './agenda.component.scss',
})
export class AgendaComponent implements OnInit {
  private agenda = inject(AgendaService);
  private clientes = inject(ClientesService);
  private dialogo = inject(MatDialog);
  private sesion = inject(SesionService);
  private ruta = inject(ActivatedRoute);
  private almacen = inject(AlmacenDatos);
  private notificador = inject(NotificadorService);
  private traductor = inject(TranslateService);

  readonly puedeCrear = puedeEscribir(this.sesion, 'cita:leer');
  readonly umbralBuscador = UMBRAL_BUSCADOR;

  // ── Vista y periodo ──────────────────────────────────────────────────────

  readonly vista = signal<VistaAgenda>(leerVista());
  /** Semana y Lista piden la semana entera a `calendario`. */
  readonly porSemana = computed(() => this.vista() === 'semana' || this.vista() === 'lista');
  /** Mes y Año: solo conteos por día (`agenda/resumen`), sin `calendario`. */
  readonly esResumen = computed(() => this.vista() === 'mes' || this.vista() === 'ano');

  /**
   * Día elegido, AAAA-MM-DD en hora del negocio. En Semana y Lista, cualquier día de la
   * semana a la vista; en Mes, del mes, y en Año, del año.
   */
  readonly fecha = signal(hoyNegocio());

  /** Reloj de la pantalla: mueve la línea de la hora y decide «sin llegar». */
  readonly ahora = signal(new Date());
  /**
   * Hoy en hora del negocio, sacado del reloj de la pantalla y no de `hoyNegocio()`: así
   * cambia solo al pasar la medianoche, y «Hoy» y la columna resaltada no se
   * quedan en el día anterior con la pantalla abierta.
   */
  readonly hoy = computed(() => this.ahora().toLocaleDateString('en-CA', { timeZone: ZONA }));

  /** Rango que se pide: el día, o la semana del día elegido. */
  readonly rango = computed(() => (this.porSemana() ? rangoSemana(this.fecha()) : { desde: this.fecha(), hasta: this.fecha() }));
  readonly esHoy = computed(() => {
    const vista = this.vista();
    if (vista === 'mes') return this.fecha().slice(0, 7) === this.hoy().slice(0, 7);
    if (vista === 'ano') return this.fecha().slice(0, 4) === this.hoy().slice(0, 4);
    return this.porSemana() ? lunesDe(this.fecha()) === lunesDe(this.hoy()) : this.fecha() === this.hoy();
  });
  /** «Lunes, 16 de noviembre», «16 – 21 de noviembre», «Noviembre de 2026» o «2026». */
  readonly periodo = computed(() => {
    const vista = this.vista();
    if (vista === 'mes') return textoPeriodoMes(this.fecha());
    if (vista === 'ano') return this.fecha().slice(0, 4);
    const { desde, hasta } = this.rango();
    return this.porSemana() ? textoPeriodoSemana(desde, hasta) : diaLargoNegocio(this.fecha());
  });
  /** Rótulos de las flechas; Semana y Lista los toman de las traducciones (null). */
  readonly flechas = computed(() => {
    switch (this.vista()) {
      case 'dia':
        return { grupo: 'Cambiar de día', anterior: 'Día anterior', siguiente: 'Día siguiente' };
      case 'mes':
        return { grupo: 'Cambiar de mes', anterior: 'Mes anterior', siguiente: 'Mes siguiente' };
      case 'ano':
        return { grupo: 'Cambiar de año', anterior: 'Año anterior', siguiente: 'Año siguiente' };
      default:
        return null;
    }
  });
  /** El mes (AAAA-MM) y el año a la vista, para Mes y Año. */
  readonly mesVista = computed(() => this.fecha().slice(0, 7));
  readonly anioVista = computed(() => Number(this.fecha().slice(0, 4)));
  /** El día elegido como `Date` local, que es lo que espera el calendario de Material. */
  readonly fechaDate = computed(() => {
    const [anio, mes, dia] = this.fecha().split('-').map(Number);
    return new Date(anio ?? 1970, (mes ?? 1) - 1, dia ?? 1);
  });

  // ── Datos ────────────────────────────────────────────────────────────────

  /**
   * Una entrada de la caché por día (Día) o por semana (Semana y Lista):
   * volver a un periodo ya visto es inmediato. En Mes y Año no se pide.
   */
  private readonly recursoCalendario = recurso(
    () => {
      const { desde, hasta } = this.rango();
      return this.porSemana() ? `agenda:calendario:${desde}:${hasta}` : `agenda:calendario:${desde}`;
    },
    () => {
      const { desde, hasta } = this.rango();
      return this.agenda.calendario(desde, hasta);
    },
    { cuando: () => !this.esResumen() },
  );
  readonly calendario = computed<CalendarioAgenda | null>(() => this.recursoCalendario.datos());

  /**
   * Los profesionales del último calendario que llegó. Mes y Año no piden
   * `calendario`, así que su selector usa esta lista: la misma que la persona
   * ve en Día y Lista (con ámbito «propios», solo ella). Así nunca se pide el
   * resumen de alguien que no puede ver (la API respondería 403).
   */
  private readonly profesionalesConocidos = signal<ProfesionalCalendario[]>([]);

  /**
   * Solo si se entra directo a Mes o Año (vista recordada) sin haber pasado
   * por Día, Semana o Lista: el calendario de hoy, una vez, para llenar el
   * selector. Usa la misma entrada de la caché que la vista Día de hoy y no
   * se refresca sola.
   */
  private readonly recursoProfesionales = recurso(
    () => `agenda:calendario:${this.hoy()}`,
    () => this.agenda.calendario(this.hoy(), this.hoy()),
    { cuando: () => this.esResumen() && this.profesionalesConocidos().length === 0, intervaloMs: 0 },
  );

  /** Mes: las 6 semanas visibles; Año: del 1-ene al. Una sola llamada por vista. */
  readonly rangoResumen = computed(() => (this.vista() === 'ano' ? rangoAno(this.anioVista()) : rangoMes(this.fecha())));
  private readonly recursoResumen = recurso<ResumenAgenda>(
    () => {
      const { desde, hasta } = this.rangoResumen();
      return `agenda:resumen:${desde}:${hasta}:${this.profesionalResumen()?.id ?? 'todos'}`;
    },
    () => {
      const { desde, hasta } = this.rangoResumen();
      return this.agenda.resumen(desde, hasta, this.profesionalResumen()?.id ?? null);
    },
    { cuando: () => this.esResumen() },
  );
  readonly diasResumen = computed(() => this.recursoResumen.datos()?.dias ?? []);
  /** Citas del periodo a la vista; en Mes, solo las del mes (no las de las semanas vecinas). */
  readonly totalResumen = computed(() => {
    const prefijo = this.vista() === 'mes' ? `${this.mesVista()}-` : `${this.anioVista()}-`;
    return this.diasResumen().reduce((suma, dia) => (dia.fecha.startsWith(prefijo) ? suma + dia.citas : suma), 0);
  });

  readonly cargando = computed(() =>
    this.esResumen() ? this.recursoResumen.primeraCarga() : this.recursoCalendario.primeraCarga(),
  );
  readonly fallo = computed(() => {
    const actual = this.esResumen() ? this.recursoResumen : this.recursoCalendario;
    return actual.error() !== null && !actual.tieneDatos();
  });
  readonly profesionales = computed<ProfesionalCalendario[]>(() =>
    this.esResumen() ? this.profesionalesConocidos() : (this.calendario()?.profesionales ?? []),
  );
  readonly sinProfesionales = computed(() => this.recursoCalendario.tieneDatos() && this.profesionales().length === 0);

  // ── Profesionales a la vista ─────────────────────────────────────────────

  /** Ocultos en Día y Lista (selección múltiple). Por defecto, ninguno: «Todos». */
  readonly ocultos = signal<ReadonlySet<string>>(leerOcultos());
  readonly visibles = computed<ReadonlySet<string>>(
    () => new Set(this.profesionales().map(e => e.id).filter(id => !this.ocultos().has(id))),
  );
  readonly todosVisibles = computed(() => this.profesionales().length > 0 && this.visibles().size === this.profesionales().length);

  /** El profesional elegido en Semana (selección única). */
  private readonly elegidoSemana = signal<string | null>(null);
  /** El de Semana; si no hay uno válido, el primero visible, y si no, el primero. */
  readonly profesionalSemana = computed<ProfesionalCalendario | null>(() => {
    const lista = this.profesionales();
    const elegido = this.elegidoSemana();
    return (
      lista.find(e => e.id === elegido) ??
      lista.find(e => this.visibles().has(e.id)) ??
      lista[0] ??
      null
    );
  });

  /**
   * Mes y Año: selección única con «Todos» (null). Si el elegido no está en
   * la lista de quien consulta, cuenta como «Todos».
   */
  private readonly elegidoResumen = signal<string | null>(null);
  readonly profesionalResumen = computed<ProfesionalCalendario | null>(
    () => this.profesionalesConocidos().find(e => e.id === this.elegidoResumen()) ?? null,
  );

  /** Lo que dice el campo del selector. */
  /** El profesional solo ve su agenda: el selector no tiene nada que elegir y dice «Tu agenda». */
  readonly soloPropia = computed(() => this.calendario()?.soloPropia === true && this.profesionales().length <= 1);

  readonly textoSelector = computed(() => {
    if (this.soloPropia()) return 'Tu agenda';
    if (this.vista() === 'semana') return this.profesionalSemana()?.nombre ?? 'Elige un profesional';
    if (this.esResumen()) return this.profesionalResumen()?.nombre ?? 'Todos los profesionales';
    const visibles = this.profesionales().filter(e => this.visibles().has(e.id));
    if (this.todosVisibles()) return 'Todos los profesionales';
    if (visibles.length === 0) return 'Ningún profesional';
    if (visibles.length === 1) return visibles[0]?.nombre ?? '1 profesional';
    return `${visibles.length} profesionales`;
  });

  readonly panelAbierto = signal(false);
  readonly busqueda = signal('');
  readonly filtrados = computed(() => {
    const texto = normalizar(this.busqueda().trim());
    return texto ? this.profesionales().filter(e => normalizar(e.nombre).includes(texto)) : this.profesionales();
  });

  // ── Lo que se pinta ──────────────────────────────────────────────────────

  readonly columnas = computed(() => {
    const cal = this.calendario();
    if (!cal) return [];
    if (this.vista() === 'semana') {
      const profesional = this.profesionalSemana();
      return profesional ? columnasSemana(cal, profesional.id, lunesDe(this.fecha()), this.hoy()) : [];
    }
    return columnasDia(cal, this.fecha(), this.visibles(), this.hoy());
  });

  /** Hay algo que mostrar: en Semana, un profesional; en Día y Lista, al menos uno visible. */
  readonly hayVisibles = computed(() => (this.vista() === 'semana' ? !!this.profesionalSemana() : this.visibles().size > 0));

  /**
   * Resumen en pastillas, de lo que se ve: en Semana, las citas del
   * profesional elegido; en Día y Lista, las de los visibles. Las canceladas
   * y liberadas no cuentan (no ocupan la agenda ni se dibujan). «Por
   * confirmar» y «sin llegar» salen de `estadoVisualCita`; «sin llegar» solo
   * se muestra en Día.
   */
  readonly resumen = computed(() => {
    const ahora = this.ahora();
    const deSemana = this.vista() === 'semana' ? this.profesionalSemana()?.id : null;
    const visibles = this.visibles();
    let total = 0;
    let porConfirmar = 0;
    let sinLlegar = 0;
    for (const profesional of this.profesionales()) {
      const cuenta = deSemana ? profesional.id === deSemana : visibles.has(profesional.id);
      if (!cuenta) continue;
      for (const cita of profesional.citas) {
        if (cita.estado === 'cancelada' || cita.estado === 'liberada') continue;
        total += 1;
        const visual = estadoVisualCita(cita, ahora);
        if (visual === 'por_confirmar') porConfirmar += 1;
        if (visual === 'sin_llegar') sinLlegar += 1;
      }
    }
    return { total, porConfirmar, sinLlegar };
  });

  /** Colores por tipo para la leyenda; las etiquetas son las de la geometría. */
  readonly tiposLeyenda = [
    { tipo: 'asesoria', etiqueta: ETIQUETA_TIPO['asesoria'] ?? 'Asesoría' },
    { tipo: 'servicio', etiqueta: ETIQUETA_TIPO['servicio'] ?? 'Servicio' },
    { tipo: 'control', etiqueta: ETIQUETA_TIPO['control'] ?? 'Control' },
  ];

  /** Cliente preseleccionado al venir desde una ficha (`?cliente=`). */
  private clientePrevio: ClienteVista | null = null;
  /** La cita que pidió abrir un enlace (`?cita=`), hasta que el calendario la trae. */
  private readonly citaPedida = signal<string | null>(null);

  constructor() {
    // El reloj corre fuera de la zona de Angular y entra solo para cambiar el
    // signal: con un `setInterval` dentro de la zona la app nunca queda
    // «estable» (las pruebas se colgaban, como explica `recurso.ts`).
    const zona = inject(NgZone);
    const id = zona.runOutsideAngular(() =>
      setInterval(() => zona.run(() => this.ahora.set(new Date())), INTERVALO_AHORA_MS),
    );
    inject(DestroyRef).onDestroy(() => clearInterval(id));

    // Llegó desde un aviso con `?cita=`: abre esa cita en cuanto el calendario del día la trae. Si el calendario
    // llegó y no la trae (no está entre las que esta persona ve, o ya no existe), lo dice en vez de quedarse callado.
    effect(() => {
      const pedida = this.citaPedida();
      const calendario = this.calendario();
      if (!pedida || !calendario) return;
      const cita = calendario.profesionales.flatMap(e => e.citas).find(c => c.id === pedida);
      untracked(() => {
        this.citaPedida.set(null);
        if (cita) this.abrirCita(cita);
        else this.notificador.aviso(String(this.traductor.instant('APP.FICHA_NO_DISPONIBLE.CITA')));
      });
    });

    // Guarda los profesionales de cada calendario que llega (ver `profesionalesConocidos`).
    effect(() => {
      const lista = this.calendario()?.profesionales ?? this.recursoProfesionales.datos()?.profesionales;
      if (lista) untracked(() => this.profesionalesConocidos.set(lista));
    });
  }

  /**
   * Enlaces desde otras pantallas (los avisos de Confirmaciones, la ficha del cliente):
   * - `?fecha=AAAA-MM-DD` abre ese día;
   * - `?cita=<id>` abre el detalle de esa cita (para reagendarla o confirmarla);
   * - `?cliente=<id>` deja al cliente puesta en «Agendar cita», y con `&agendar=1` abre el formulario.
   */
  ngOnInit(): void {
    const consulta = this.ruta.snapshot.queryParamMap;
    const fecha = consulta.get('fecha');
    if (fecha && /^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
      this.fecha.set(fecha);
      if (this.esResumen()) this.cambiarVista('dia');
    }
    const citaId = consulta.get('cita');
    if (citaId) this.citaPedida.set(citaId);
    const clienteId = consulta.get('cliente');
    if (clienteId) {
      this.clientes.obtener(clienteId).subscribe({
        next: cliente => {
          this.clientePrevio = cliente;
          if (consulta.get('agendar') === '1') this.agendarNueva();
        },
        error: () => undefined,
      });
    }
  }

  // ── Vista y navegación ───────────────────────────────────────────────────

  cambiarVista(vista: VistaAgenda): void {
    const anterior = this.vista();
    if (vista === anterior) return;
    const veniaDeResumen = anterior === 'mes' || anterior === 'ano';
    // Al pasar a Semana con varios elegidos, se toma el primero visible (o el
    // elegido en Mes y Año, si había uno).
    if (vista === 'semana') {
      const deResumen = veniaDeResumen ? this.profesionalResumen()?.id : undefined;
      this.elegidoSemana.set(deResumen ?? this.profesionales().find(e => this.visibles().has(e.id))?.id ?? null);
    }
    // Al entrar a Mes o Año desde otra vista, el filtro sigue lo que se veía:
    // el profesional de Semana, o el único visible en Día y Lista; si no, «Todos».
    if ((vista === 'mes' || vista === 'ano') && !veniaDeResumen) {
      const visibles = this.profesionales().filter(e => this.visibles().has(e.id));
      const unico = !this.todosVisibles() && visibles.length === 1 ? visibles[0]?.id : undefined;
      this.elegidoResumen.set(anterior === 'semana' ? (this.profesionalSemana()?.id ?? null) : (unico ?? null));
    }
    this.vista.set(vista);
    this.panelAbierto.set(false);
    guardar(CLAVE_VISTA, vista);
  }

  /** Un día en Día; una semana en Semana y Lista; un mes en Mes; un año en Año. */
  anterior(): void {
    this.mover(-1);
  }

  siguiente(): void {
    this.mover(1);
  }

  private mover(sentido: 1 | -1): void {
    const vista = this.vista();
    if (vista === 'mes' || vista === 'ano') {
      // Conserva el día; si el mes de llegada es más corto, su último día (bisiestos incluidos).
      this.fecha.set(sumarMeses(this.fecha(), sentido * (vista === 'ano' ? 12 : 1)));
      return;
    }
    this.fecha.set(sumarDias(this.fecha(), sentido * (this.porSemana() ? 7 : 1)));
  }

  /** Mes: un clic en un día abre la vista Día de esa fecha. */
  abrirDia(fecha: string): void {
    this.fecha.set(fecha);
    this.cambiarVista('dia');
  }

  /** Año: un clic en un mes (AAAA-MM) abre la vista Mes; en el mes en curso queda hoy, si no el día 1. */
  abrirMes(mes: string): void {
    this.fecha.set(this.hoy().startsWith(`${mes}-`) ? this.hoy() : `${mes}-01`);
    this.cambiarVista('mes');
  }

  irAHoy(): void {
    this.fecha.set(this.hoy());
  }

  /** Día elegido en el calendario de Material (hora local del equipo: se compone a mano). */
  irAFecha(fecha: Date | null): void {
    if (!fecha) return;
    this.fecha.set(
      [fecha.getFullYear(), String(fecha.getMonth() + 1).padStart(2, '0'), String(fecha.getDate()).padStart(2, '0')].join('-'),
    );
  }

  /** «Reintentar» del estado de error. */
  recargar(): void {
    (this.esResumen() ? this.recursoResumen : this.recursoCalendario).recargar();
  }

  // ── Selector de profesionales ────────────────────────────────────────────

  activo(id: string): boolean {
    if (this.esResumen()) return this.profesionalResumen()?.id === id;
    return this.vista() === 'semana' ? this.profesionalSemana()?.id === id : !this.ocultos().has(id);
  }

  alternarPanel(): void {
    this.panelAbierto.set(!this.panelAbierto());
    this.busqueda.set('');
  }

  cerrarPanel(): void {
    this.panelAbierto.set(false);
  }

  /** Escape cierra el desplegable, como cualquier menú. */
  alTeclaPanel(evento: KeyboardEvent): void {
    if (evento.key === 'Escape') this.cerrarPanel();
  }

  /** Día y Lista: muestra u oculta la columna del profesional y lo recuerda. */
  alternar(id: string): void {
    const siguiente = new Set(this.ocultos());
    if (siguiente.has(id)) siguiente.delete(id);
    else siguiente.add(id);
    this.fijarOcultos(siguiente);
  }

  /** «Todos»: si ya están todos, los oculta; si no, los muestra todos. */
  alternarTodos(): void {
    this.fijarOcultos(this.todosVisibles() ? new Set(this.profesionales().map(e => e.id)) : new Set());
  }

  mostrarTodos(): void {
    this.fijarOcultos(new Set());
  }

  /** Semana: selección única. Elegir cierra el desplegable. */
  elegirSemana(id: string): void {
    this.elegidoSemana.set(id);
    this.cerrarPanel();
  }

  /** Mes y Año: un profesional o «Todos» (null). Elegir cierra el desplegable. */
  elegirResumen(id: string | null): void {
    this.elegidoResumen.set(id);
    this.cerrarPanel();
  }

  private fijarOcultos(ocultos: ReadonlySet<string>): void {
    this.ocultos.set(ocultos);
    guardar(CLAVE_OCULTOS, JSON.stringify([...ocultos]));
  }

  // ── Panel lateral y «Agendar cita» ───────────────────────────────────────

  /** Detalle de la cita en un panel a la derecha, sin salir de la agenda. */
  abrirCita(cita: CitaCalendario): void {
    const datos: DatosPanelCita = {
      cita,
      profesional: this.profesionales().find(e => e.id === cita.profesionalId) ?? null,
    };
    const referencia = this.dialogo.open<PanelCitaComponent, DatosPanelCita, ResultadoPanelCita>(PanelCitaComponent, {
      data: datos,
      panelClass: 'crm-panel-lateral',
      position: { right: '0', top: '0' },
      height: '100%',
      width: '30rem',
      maxWidth: '96vw',
      autoFocus: 'first-tabbable',
    });
    referencia.afterClosed().subscribe(resultado => {
      if (resultado === 'cambio') this.refrescarTrasCambio();
    });
  }

  /** Desde un hueco libre de la rejilla: profesional, fecha y hora ya puestos. */
  agendarEn(pedido: AgendarEnHueco): void {
    this.abrirCrear({ profesionalId: pedido.profesionalId, inicio: pedido.inicio });
  }

  /** Desde el botón «Agendar cita»: el formulario llega sin hora, con el día elegido. */
  agendarNueva(): void {
    this.abrirCrear({
      fecha: this.fecha(),
      // En Semana ya hay un profesional elegido: se propone ese.
      profesionalId: this.vista() === 'semana' ? (this.profesionalSemana()?.id ?? null) : null,
    });
  }

  private abrirCrear(previo: Pick<DatosCrearCita, 'profesionalId' | 'inicio' | 'fecha'>): void {
    if (!this.puedeCrear) return;
    const datos: DatosCrearCita = {
      profesionales: this.profesionales(),
      cliente: this.clientePrevio,
      ...previo,
    };
    const referencia = this.dialogo.open(CrearCitaComponent, {
      data: datos,
      width: '40rem',
      maxWidth: '96vw',
      autoFocus: 'first-tabbable',
    });
    referencia.afterClosed().subscribe(resultado => {
      if (!resultado) return;
      this.refrescarTrasCambio();
      if (typeof resultado === 'object' && 'inicio' in resultado) this.mostrarCita(resultado as CitaRecienAgendada);
    });
  }

  /** La cita recién agendada (unos segundos): la rejilla y la lista la resaltan. */
  readonly resaltada = signal<string | null>(null);
  private temporizadorResaltada: ReturnType<typeof setTimeout> | null = null;

  /**
   * Tras «Cita agendada.»: la agenda va al día de la cita, con su profesional a la vista, y la resalta. Así se ve dónde
   * quedó aunque sea otro día.
   */
  private mostrarCita(cita: CitaRecienAgendada): void {
    this.fecha.set(fechaNegocioDe(cita.inicio));
    if (this.esResumen()) this.cambiarVista('dia');
    if (this.vista() === 'semana') this.elegidoSemana.set(cita.profesionalId);
    else if (this.ocultos().has(cita.profesionalId)) {
      const siguiente = new Set(this.ocultos());
      siguiente.delete(cita.profesionalId);
      this.fijarOcultos(siguiente);
    }
    this.resaltada.set(cita.id);
    if (this.temporizadorResaltada) clearTimeout(this.temporizadorResaltada);
    this.temporizadorResaltada = setTimeout(() => this.resaltada.set(null), 6_000);
  }

  /** Tras agendar o cambiar una cita: esta agenda y lo que cuenta el Dashboard. */
  private refrescarTrasCambio(): void {
    this.almacen.invalidar('agenda', 'panel');
  }
}

/** Lee los ocultos guardados; vacío si no hay o el navegador no deja leer. */
function leerOcultos(): ReadonlySet<string> {
  try {
    const crudo = localStorage.getItem(CLAVE_OCULTOS);
    const lista: unknown = crudo ? JSON.parse(crudo) : [];
    return new Set(Array.isArray(lista) ? lista.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

/** La vista recordada; Día si no hay o no se puede leer. */
function leerVista(): VistaAgenda {
  try {
    const guardada = localStorage.getItem(CLAVE_VISTA);
    return (VISTAS as readonly string[]).includes(guardada ?? '') ? (guardada as VistaAgenda) : 'dia';
  } catch {
    return 'dia';
  }
}

function guardar(clave: string, valor: string): void {
  try {
    localStorage.setItem(clave, valor);
  } catch {
    // Sin almacenamiento (modo privado, bloqueado): se olvida al recargar, nada más.
  }
}
