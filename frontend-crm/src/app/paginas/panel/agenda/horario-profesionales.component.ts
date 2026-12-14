import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { ActivatedRoute } from '@angular/router';
import { FRANJAS_POR_DIA, type ProfesionalAgenda } from '@bizzgrowth-crm/contratos';
import { confirmar, ConfirmarDialogComponent, type DatosConfirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { AyudaComponent } from '../../../core/shared/components/ayuda/ayuda.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { AgendaService } from '../../../core/shared/services/agenda.service';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { puedeEscribir, SesionService } from '../../../core/shared/services/sesion.service';
import { FormularioProfesionalComponent, type DatosFormularioProfesional } from './formulario-profesional.component';
import { PestanasAgendaComponent } from './pestanas-agenda.component';
import { BloqueoProfesionalComponent, DIAS_BLOQUEO, NOMBRE_TIPO_BLOQUEO, type DatosBloqueoProfesional } from './bloqueo-profesional.component';
import type { BloqueoProfesional } from '../../../core/shared/services/agenda.service';
import { fechaHoraNegocio } from '../../../core/shared/utilidades/formato';

/** Lunes primero, como lo lee el negocio. */
const DIAS = [
  { dia: 1, nombre: 'Lunes' },
  { dia: 2, nombre: 'Martes' },
  { dia: 3, nombre: 'Miércoles' },
  { dia: 4, nombre: 'Jueves' },
  { dia: 5, nombre: 'Viernes' },
  { dia: 6, nombre: 'Sábado' },
  { dia: 0, nombre: 'Domingo' },
] as const;

/** Una franja del día: de `desde` a `hasta` (HH:MM del negocio). */
interface FranjaDia {
  desde: string;
  hasta: string;
}

/** Un día del horario: si atiende y sus franjas (mañana, tarde, un turno partido…), en orden. */
interface FilaDia {
  dia: number;
  nombre: string;
  trabaja: boolean;
  franjas: FranjaDia[];
}

/** la ayuda (?) en palabras del negocio. */
export const AYUDA_HORARIO_PROFESIONAL =
  'Los días y horas en que este profesional atiende normalmente. Un día puede tener varias franjas (mañana y tarde). La agenda raya lo que queda fuera y avisa si alguien agenda ahí; la IA nunca ofrece horas fuera del horario. Las vacaciones, los congresos o el almuerzo se ponen abajo, en «Bloqueos de su agenda».';

/** La frase de la sección de bloqueos: qué hace un bloqueo y qué no. */
export const AYUDA_BLOQUEOS =
  'La agenda pinta el bloqueo y avisa si alguien agenda encima, pero deja agendar. La IA no ofrece esas horas.';

/** La nota bajo «Llenar el día desde», en palabras del negocio. */
export const NOTA_LLENAR_DESDE =
  'Las horas de antes solo se ofrecen cuando ese día ya no queda ninguna libre desde esta hora. Por ejemplo, con las 9:00, la de las 8:00 se abre cuando se llena de 9 en adelante. Vale para la agenda y para la IA. Vacío: el día se llena sin orden.';

/**
 * («siempre ajustable en el CRM»; ampliación del punto 7): el horario
 * habitual de cada profesional, que hasta hoy solo se cargaba por la API. Parte del módulo «Agenda y confirmaciones»
 * (`cita:leer`, un permiso por módulo; lo mismo que exige la API). Con `?profesional=<id>` abre ese profesional (el
 * enlace del aviso de «Reglas de la agenda de la IA»). Un profesional solo ve y cambia el suyo (la API responde 403 si no).
 *
 * (ampliación): muchos profesionales del negocio no usan el CRM. Aquí se agregan («Agregar
 * profesional»: nombre, color, usuario del CRM opcional y servicios), se editan, se desactivan y, sin citas, se
 * borran. Lo administra quien ve la agenda de todos y no es de solo lectura (`puedeGestionar`, lo mismo que la API).
 */
@Component({
  selector: 'app-horario-profesionales',
  standalone: true,
  imports: [MatButtonModule, MatDialogModule, AyudaComponent, CargandoMarcaComponent, EstadoVacioComponent, IconoComponent, PestanasAgendaComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './horario-profesionales.component.scss',
  template: `
    <!-- la pestaña «Horario de los profesionales» del módulo «Agenda». -->
    <app-pestanas-agenda />
    <div class="intro">
      <p class="intro__texto">Quiénes atienden en el negocio y en qué horario. No hace falta que usen el CRM.</p>
      @if (puedeGestionar()) {
        <button matButton="filled" type="button" data-agregar-profesional (click)="abrirFormulario(null)">Agregar profesional</button>
      }
    </div>
    @if (cargando()) {
      <app-cargando-marca texto="Cargando los profesionales…" />
    } @else if (fallo(); as e) {
      <app-estado-vacio icono="error" variante="error" titulo="No pudimos cargar los profesionales" [descripcion]="e" textoAccion="Reintentar" (accion)="cargar()" />
    } @else if (profesionales().length === 0) {
      <app-estado-vacio
        icono="agenda"
        titulo="Sin profesionales"
        [descripcion]="puedeGestionar() ? 'Agrega el primero con «Agregar profesional».' : 'Cuando el negocio agregue profesionales, aparecen aquí.'"
      />
    } @else {
      <div class="horario">
        <nav class="crm-tarjeta horario__lista" aria-label="Profesionales">
          <ul role="list">
            @for (e of activos(); track e.id) {
              <li>
                <button type="button" class="horario__profesional" [class.horario__profesional--activo]="e.id === elegido()" [attr.aria-pressed]="e.id === elegido()" (click)="elegir(e.id)" [attr.data-profesional]="e.id">
                  <span class="horario__color" aria-hidden="true" [style.background-color]="e.color"></span>
                  <span class="horario__nombre">{{ e.nombre }}</span>
                  @if (!e.tieneHorario && !guardadosAhora().has(e.id)) {
                    <span class="horario__sin" data-lista-sin-horario>Sin horario</span>
                  }
                </button>
              </li>
            }
          </ul>
          @if (desactivados().length > 0) {
            <p class="horario__grupo">Desactivados</p>
            <ul role="list">
              @for (e of desactivados(); track e.id) {
                <li>
                  <button type="button" class="horario__profesional horario__profesional--inactivo" [class.horario__profesional--activo]="e.id === elegido()" [attr.aria-pressed]="e.id === elegido()" (click)="elegir(e.id)" [attr.data-profesional]="e.id">
                    <span class="horario__color" aria-hidden="true" [style.background-color]="e.color"></span>
                    <span class="horario__nombre">{{ e.nombre }}</span>
                  </button>
                </li>
              }
            </ul>
          }
        </nav>
        <section class="crm-tarjeta horario__editor" aria-labelledby="horario-titulo" data-editor-horario>
          <div class="horario__cabecera">
            <div class="flex flex-center">
              <h2 class="horario__titulo" id="horario-titulo">{{ nombreElegido() }}</h2>
              <app-ayuda tema="el horario del profesional" [texto]="ayuda" />
            </div>
            @if (puedeGestionar() && actual(); as e) {
              <div class="horario__gestion">
                <button matButton type="button" data-editar-profesional (click)="abrirFormulario(e)">Editar</button>
                <button matButton type="button" [attr.data-activo-profesional]="e.activo" [disabled]="trabajando()" (click)="alternarActivo(e)">{{ e.activo ? 'Desactivar' : 'Reactivar' }}</button>
                @if (e.citas === 0) {
                  <button matButton type="button" data-borrar-profesional [disabled]="trabajando()" (click)="borrar(e)">Borrar</button>
                }
              </div>
            }
          </div>
          @if (actual(); as e) {
            <p class="horario__resumen" data-resumen-profesional>
              {{ e.usuarioNombre ? 'Usa el CRM como ' + e.usuarioNombre : 'No usa el CRM' }} ·
              {{ e.servicios.length ? e.servicios.length + (e.servicios.length === 1 ? ' servicio' : ' servicios') : 'Sin servicios asignados' }}
              @if (!e.activo) {
                · Desactivado: no sale en la agenda ni lo ofrece la IA.
              }
            </p>
          }
          @if (cargandoJornada()) {
            <app-cargando-marca variante="linea" texto="Cargando su horario…" />
          } @else {
            @if (sinHorario()) {
              <p class="horario__aviso" role="status" data-sin-horario>Sin horario cargado todavía.</p>
            }
            <fieldset class="horario__dias" [disabled]="!puedeEditar() || guardando()">
              <legend class="horario__leyenda">Días y horas en que atiende (hora del negocio)</legend>
              @for (f of filas(); track f.dia) {
                <div class="horario__dia" [class.horario__dia--libre]="!f.trabaja" [attr.data-dia]="f.dia">
                  <label class="horario__casilla"><input type="checkbox" [checked]="f.trabaja" (change)="alternarDia(f.dia, $any($event.target).checked)" /> {{ f.nombre }}</label>
                  @if (f.trabaja) {
                    <div class="horario__franjas">
                      @for (franja of f.franjas; track $index; let i = $index) {
                        <div class="horario__franja" [attr.data-franja]="i">
                          <input class="horario__hora" type="time" [value]="franja.desde" [attr.aria-label]="'Desde, ' + f.nombre + (f.franjas.length > 1 ? ', franja ' + (i + 1) : '')" (change)="cambiarFranja(f.dia, i, { desde: $any($event.target).value })" />
                          <span class="horario__a">a</span>
                          <input class="horario__hora" type="time" [value]="franja.hasta" [attr.aria-label]="'Hasta, ' + f.nombre + (f.franjas.length > 1 ? ', franja ' + (i + 1) : '')" (change)="cambiarFranja(f.dia, i, { hasta: $any($event.target).value })" />
                          @if (f.franjas.length > 1 && puedeEditar()) {
                            <button type="button" class="horario__quitar" data-quitar-franja [attr.aria-label]="'Quitar la franja ' + (i + 1) + ' del ' + f.nombre.toLowerCase()" (click)="quitarFranja(f.dia, i)">
                              <app-icono nombre="cerrar" [tamanoIcono]="16" />
                            </button>
                          }
                        </div>
                      }
                      @if (f.franjas.length < franjasPorDia && puedeEditar()) {
                        <button type="button" class="horario__otra" data-otra-franja (click)="agregarFranja(f.dia)">+ Otra franja</button>
                      }
                    </div>
                  } @else {
                    <span class="horario__no-atiende">No atiende</span>
                  }
                </div>
              }
            </fieldset>
            <div class="horario__llenar">
              <label class="horario__leyenda" for="horario-llenar-desde">Llenar el día desde (opcional)</label>
              <div class="horario__dia">
                <input
                  id="horario-llenar-desde"
                  class="horario__hora"
                  type="time"
                  data-llenar-desde
                  aria-describedby="horario-llenar-nota"
                  [value]="llenarDesde()"
                  [disabled]="!puedeEditar() || guardando()"
                  (change)="llenarDesde.set($any($event.target).value)"
                />
                @if (llenarDesde() && puedeEditar()) {
                  <button matButton type="button" data-quitar-llenar [disabled]="guardando()" (click)="llenarDesde.set('')">Quitar</button>
                }
              </div>
              <p class="horario__nota" id="horario-llenar-nota">{{ notaLlenar }}</p>
            </div>
            @if (problema(); as p) { <p class="horario__error" role="alert">{{ p }}</p> }
            @if (puedeEditar()) {
              <div class="horario__acciones">
                <button matButton="filled" type="button" data-guardar-horario [disabled]="guardando() || !cambiado() || problema() !== null" (click)="guardar()">Guardar horario</button>
              </div>
            }
          }

          <section class="bloqueos" aria-labelledby="bloqueos-titulo" data-bloqueos>
            <div class="bloqueos__cabecera">
              <div class="flex flex-center">
                <h3 class="bloqueos__titulo" id="bloqueos-titulo">Bloqueos de su agenda</h3>
                <app-ayuda tema="los bloqueos de la agenda" [texto]="ayudaBloqueos" />
              </div>
              @if (puedeEditar() && actual()?.activo) {
                <button matButton="outlined" type="button" data-bloquear [disabled]="trabajando()" (click)="abrirBloqueo()">Bloquear agenda</button>
              }
            </div>
            @if (cargandoBloqueos()) {
              <app-cargando-marca variante="linea" texto="Cargando sus bloqueos…" />
            } @else if (bloqueosVigentes().length === 0) {
              <p class="bloqueos__vacio" data-sin-bloqueos>Sin bloqueos. Vacaciones, congresos o el almuerzo se ponen con «Bloquear agenda».</p>
            } @else {
              <ul class="bloqueos__lista" role="list">
                @for (b of bloqueosVigentes(); track b.id) {
                  <li class="bloqueos__fila" [attr.data-bloqueo]="b.id">
                    <span class="bloqueos__tipo">{{ nombreTipo(b) }}</span>
                    <span class="bloqueos__cuando">{{ cuando(b) }}</span>
                    @if (b.motivo) {
                      <span class="bloqueos__motivo">{{ b.motivo }}</span>
                    }
                    @if (puedeEditar()) {
                      <button matButton type="button" class="bloqueos__quitar" [attr.data-quitar-bloqueo]="b.id" [disabled]="trabajando()" (click)="quitarBloqueo(b)">Quitar</button>
                    }
                  </li>
                }
              </ul>
            }
          </section>
        </section>
      </div>
    }
  `,
})
export class HorarioProfesionalesComponent implements OnInit {
  private agenda = inject(AgendaService);
  private notificador = inject(NotificadorService);
  private ruta = inject(ActivatedRoute, { optional: true });

  private sesion = inject(SesionService);
  /**
   * Cambiar el horario y los bloqueos del profesional elegido: quien administra la lista (ámbito «todos») o, con
   * ámbito «propios» (Profesional, Asesor comercial), solo en su propia ficha. Es la misma regla que la API.
   */
  readonly puedeEditar = computed(
    () =>
      puedeEscribir(this.sesion, 'cita:leer') &&
      (this.puedeGestionar() || (!!this.actual()?.usuarioId && this.actual()?.usuarioId === this.sesion.usuario?.()?.id)),
  );
  readonly ayuda = AYUDA_HORARIO_PROFESIONAL;
  readonly notaLlenar = NOTA_LLENAR_DESDE;
  readonly ayudaBloqueos = AYUDA_BLOQUEOS;
  /** Las reglas de bloqueo del profesional elegido, sin expandir. */
  readonly bloqueos = signal<BloqueoProfesional[]>([]);
  readonly cargandoBloqueos = signal(false);
  /** Los que siguen valiendo: los semanales y los de fechas que no han terminado. Primero los semanales. */
  readonly bloqueosVigentes = computed(() => {
    const ahora = Date.now();
    return this.bloqueos()
      .filter(b => b.clase === 'semanal' || (b.fin !== null && Date.parse(b.fin) > ahora))
      .sort((a, b) => (a.clase === b.clase ? (a.inicio ?? '').localeCompare(b.inicio ?? '') : a.clase === 'semanal' ? -1 : 1));
  });
  readonly cargando = signal(true);
  readonly fallo = signal<string | null>(null);
  private dialogo = inject(MatDialog);
  readonly profesionales = signal<ProfesionalAgenda[]>([]);
  readonly usuariosLibres = signal<{ id: string; nombre: string }[]>([]);
  /** Agregar, editar, desactivar y borrar: quien ve la agenda de todos y no es de solo lectura (lo dice la API). */
  readonly puedeGestionar = signal(false);
  readonly trabajando = signal(false);
  readonly activos = computed(() => this.profesionales().filter(e => e.activo));
  readonly desactivados = computed(() => this.profesionales().filter(e => !e.activo));
  readonly actual = computed(() => this.profesionales().find(e => e.id === this.elegido()) ?? null);
  readonly elegido = signal<string | null>(null);
  readonly cargandoJornada = signal(false);
  readonly guardando = signal(false);
  readonly filas = signal<FilaDia[]>(filasVacias());
  /** «Llenar el día desde» (`HH:MM`), o vacío: sin orden. Se guarda con el horario. */
  readonly llenarDesde = signal('');
  private readonly llenarGuardado = signal('');
  /** a quién se le guardó horario en esta visita (la marca «Sin horario» de la lista se quita sin recargar). */
  readonly guardadosAhora = signal<ReadonlySet<string>>(new Set());
  /** La huella de lo guardado, para saber si hay cambios. */
  private readonly guardado = signal('');

  readonly nombreElegido = computed(() => this.profesionales().find(e => e.id === this.elegido())?.nombre ?? '');
  readonly sinHorario = computed(() => this.guardado() === huella(filasVacias()));
  readonly cambiado = computed(() => huella(this.filas()) !== this.guardado() || this.llenarDesde() !== this.llenarGuardado());
  readonly franjasPorDia = FRANJAS_POR_DIA;
  readonly problema = computed(() => {
    for (const f of this.filas()) {
      if (!f.trabaja) continue;
      if (f.franjas.some(x => x.hasta <= x.desde)) return `${f.nombre}: la hora de fin va después de la de inicio.`;
      const orden = [...f.franjas].sort((a, b) => a.desde.localeCompare(b.desde));
      if (orden.some((x, i) => i > 0 && x.desde < orden[i - 1]!.hasta)) return `${f.nombre}: dos franjas se pisan. Ajusta las horas o quita una.`;
    }
    return null;
  });

  ngOnInit(): void {
    this.cargar();
  }

  /** La lista (con o sin usuario del CRM, activos primero). Elige el pedido por `?profesional=`, el de antes o el primero. */
  cargar(preferido: string | null = null): void {
    this.cargando.set(this.profesionales().length === 0);
    this.fallo.set(null);
    this.agenda.profesionalesAgenda().subscribe({
      next: r => {
        this.profesionales.set(r.items);
        this.usuariosLibres.set(r.usuariosLibres);
        this.puedeGestionar.set(r.puedeGestionar);
        this.cargando.set(false);
        const pedido = preferido ?? this.elegido() ?? this.ruta?.snapshot.queryParamMap.get('profesional') ?? null;
        const primero = r.items.find(e => e.id === pedido)?.id ?? r.items[0]?.id ?? null;
        if (primero && primero !== this.elegido()) this.elegir(primero);
        if (!primero) this.elegido.set(null);
      },
      error: (error: unknown) => {
        this.cargando.set(false);
        this.fallo.set(esErrorApi(error) ? error.mensaje : 'No pudimos cargar los profesionales.');
      },
    });
  }

  elegir(id: string): void {
    this.elegido.set(id);
    this.cargarBloqueos(id);
    this.cargandoJornada.set(true);
    this.agenda.jornada(id).subscribe({
      next: lista => {
        // Todas las franjas habituales de cada día, en orden: ninguna se esconde ni se pierde al guardar.
        const filas = filasVacias().map(f => {
          const franjas = lista.items
            .filter(x => x.tipo === 'habitual' && x.diaSemana === f.dia)
            .sort((a, b) => a.horaInicio.localeCompare(b.horaInicio))
            .map(x => ({ desde: x.horaInicio, hasta: x.horaFin }));
          return franjas.length > 0 ? { ...f, trabaja: true, franjas } : f;
        });
        const llenar = this.profesionales().find(e => e.id === id)?.llenarDesde ?? '';
        this.filas.set(filas);
        this.llenarDesde.set(llenar);
        this.llenarGuardado.set(llenar);
        this.guardado.set(huella(filas));
        this.cargandoJornada.set(false);
      },
      error: (error: unknown) => {
        this.cargandoJornada.set(false);
        this.notificador.error(error, 'No pudimos leer su horario.');
      },
    });
  }

  /** Marcar o desmarcar el día. Al marcarlo sin franjas, propone una de 8:00 a 17:00. */
  alternarDia(dia: number, trabaja: boolean): void {
    this.filas.update(fs => fs.map(f => (f.dia === dia ? { ...f, trabaja, franjas: f.franjas.length > 0 ? f.franjas : [franjaNueva()] } : f)));
  }

  cambiarFranja(dia: number, indice: number, cambio: Partial<FranjaDia>): void {
    this.filas.update(fs => fs.map(f => (f.dia === dia ? { ...f, franjas: f.franjas.map((x, i) => (i === indice ? { ...x, ...cambio } : x)) } : f)));
  }

  /** «+ Otra franja»: empieza una hora después de la última (la tarde tras la mañana). */
  agregarFranja(dia: number): void {
    this.filas.update(fs =>
      fs.map(f => {
        if (f.dia !== dia || f.franjas.length >= FRANJAS_POR_DIA) return f;
        const ultima = f.franjas[f.franjas.length - 1];
        return { ...f, franjas: [...f.franjas, ultima ? franjaDespuesDe(ultima.hasta) : franjaNueva()] };
      }),
    );
  }

  quitarFranja(dia: number, indice: number): void {
    this.filas.update(fs => fs.map(f => (f.dia === dia && f.franjas.length > 1 ? { ...f, franjas: f.franjas.filter((_, i) => i !== indice) } : f)));
  }

  guardar(): void {
    const id = this.elegido();
    if (!id || !this.puedeEditar() || this.guardando() || this.problema()) return;
    this.guardando.set(true);
    const dias = this.filas()
      .filter(f => f.trabaja)
      .flatMap(f => f.franjas.map(x => ({ diaSemana: f.dia, horaInicio: x.desde, horaFin: x.hasta })));
    const llenar = this.llenarDesde();
    this.agenda.guardarJornada(id, dias, llenar || null).subscribe({
      next: () => {
        this.guardando.set(false);
        this.guardado.set(huella(this.filas()));
        this.llenarGuardado.set(llenar);
        this.profesionales.update(lista => lista.map(e => (e.id === id ? { ...e, llenarDesde: llenar || null } : e)));
        if (dias.length > 0) this.guardadosAhora.update(s => new Set([...s, id]));
        this.notificador.exito('Horario guardado.');
      },
      error: (error: unknown) => {
        this.guardando.set(false);
        this.notificador.error(error, 'No pudimos guardar el horario. Vuelve a intentarlo en un momento.');
      },
    });
  }

  private cargarBloqueos(id: string): void {
    this.bloqueos.set([]);
    this.cargandoBloqueos.set(true);
    this.agenda.bloqueos(id).subscribe({
      next: lista => {
        if (this.elegido() !== id) return;
        this.bloqueos.set(lista.items);
        this.cargandoBloqueos.set(false);
      },
      error: (error: unknown) => {
        this.cargandoBloqueos.set(false);
        this.notificador.error(error, 'No pudimos leer sus bloqueos.');
      },
    });
  }

  nombreTipo(b: BloqueoProfesional): string {
    return NOMBRE_TIPO_BLOQUEO[b.tipo] ?? 'Bloqueo';
  }

  /** «Cada lunes, 12:00 a 13:00» o «10/12/2026 08:00 a 12/12/2026 18:00». */
  cuando(b: BloqueoProfesional): string {
    if (b.clase === 'semanal') {
      const dia = DIAS_BLOQUEO.find(d => d.dia === b.diaSemana)?.nombre.toLowerCase() ?? '';
      return `Cada ${dia}, ${b.horaInicio} a ${b.horaFin}`;
    }
    return `${fechaHoraNegocio(b.inicio ?? '')} a ${fechaHoraNegocio(b.fin ?? '')}`;
  }

  /** «Bloquear agenda»: un panel a la derecha, como «Agregar profesional». */
  abrirBloqueo(): void {
    const e = this.actual();
    if (!e) return;
    const datos: DatosBloqueoProfesional = { profesionalId: e.id, nombre: e.nombre };
    this.dialogo
      .open(BloqueoProfesionalComponent, {
        data: datos,
        panelClass: 'crm-panel-lateral',
        position: { right: '0', top: '0' },
        height: '100%',
        width: '30rem',
        maxWidth: '96vw',
        autoFocus: 'first-tabbable',
      })
      .afterClosed()
      .subscribe((creado: unknown) => {
        if (creado && this.elegido() === e.id) this.bloqueos.update(lista => [...lista, creado as BloqueoProfesional]);
      });
  }

  /** Quitar pide confirmación: la agenda vuelve a quedar libre en ese tiempo. */
  quitarBloqueo(b: BloqueoProfesional): void {
    if (this.trabajando()) return;
    const datos: DatosConfirmar = {
      titulo: 'Quitar el bloqueo',
      mensaje: 'La agenda vuelve a quedar libre en ese tiempo y la IA puede ofrecerlo. Las citas que ya están no cambian.',
      detalle: `${this.nombreTipo(b)} · ${this.cuando(b)}`,
      textoConfirmar: 'Quitar',
      destructivo: true,
    };
    this.dialogo
      .open(ConfirmarDialogComponent, { data: datos, width: '30rem', maxWidth: '94vw' })
      .afterClosed()
      .subscribe((confirmado: unknown) => {
        if (confirmado !== true) return;
        this.trabajando.set(true);
        this.agenda.eliminarBloqueo(b.id).subscribe({
          next: () => {
            this.trabajando.set(false);
            this.bloqueos.update(lista => lista.filter(x => x.id !== b.id));
            this.notificador.exito('Bloqueo quitado.');
          },
          error: (error: unknown) => {
            this.trabajando.set(false);
            this.notificador.error(error, 'No pudimos quitar el bloqueo.');
          },
        });
      });
  }

  /** «Agregar profesional» (sin profesional) o «Editar», en un panel a la derecha. */
  abrirFormulario(profesional: ProfesionalAgenda | null): void {
    const datos: DatosFormularioProfesional = { profesional, usuariosLibres: this.usuariosLibres() };
    this.dialogo
      .open(FormularioProfesionalComponent, {
        data: datos,
        panelClass: 'crm-panel-lateral',
        position: { right: '0', top: '0' },
        height: '100%',
        width: '30rem',
        maxWidth: '96vw',
        autoFocus: 'first-tabbable',
      })
      .afterClosed()
      .subscribe((guardado: unknown) => {
        if (guardado === true) this.cargar();
      });
  }

  /**
   * Desactivar pregunta antes (sin rojo: se revierte con «Reactivar» y no se pierde nada); reactivar no pregunta.
   */
  alternarActivo(e: ProfesionalAgenda): void {
    if (this.trabajando()) return;
    if (!e.activo) {
      this.cambiarActivo(e);
      return;
    }
    confirmar(this.dialogo, {
      titulo: `Desactivar a «${e.nombre}»`,
      mensaje:
        'Deja de salir en la agenda y la IA no lo ofrece. Sus citas, su horario y sus bloqueos se conservan, y vuelve con «Reactivar». Si solo se va unos días, usa «Bloquear agenda».',
      textoConfirmar: 'Desactivar',
    }).subscribe(si => {
      if (si) this.cambiarActivo(e);
    });
  }

  private cambiarActivo(e: ProfesionalAgenda): void {
    this.trabajando.set(true);
    this.agenda.editarProfesionalAgenda(e.id, { activo: !e.activo }).subscribe({
      next: () => {
        this.trabajando.set(false);
        this.notificador.exito(e.activo ? `«${e.nombre}» desactivado: ya no sale en la agenda ni lo ofrece la IA.` : `«${e.nombre}» activo otra vez.`);
        this.cargar(e.id);
      },
      error: (error: unknown) => {
        this.trabajando.set(false);
        this.notificador.error(error, 'No pudimos cambiar el profesional. Vuelve a intentarlo en un momento.');
      },
    });
  }

  /** Borrar pide confirmación. Solo se ofrece sin citas; con citas, desactivar. */
  borrar(e: ProfesionalAgenda): void {
    if (this.trabajando()) return;
    const datos: DatosConfirmar = {
      titulo: `Borrar a «${e.nombre}»`,
      mensaje: 'Sale de la agenda y de la lista. Si solo dejó de atender por un tiempo, mejor desactívalo.',
      textoConfirmar: 'Borrar',
      destructivo: true,
    };
    this.dialogo
      .open(ConfirmarDialogComponent, { data: datos, width: '30rem', maxWidth: '94vw' })
      .afterClosed()
      .subscribe((confirmado: unknown) => {
        if (confirmado !== true) return;
        this.trabajando.set(true);
        this.agenda.borrarProfesionalAgenda(e.id).subscribe({
          next: () => {
            this.trabajando.set(false);
            this.notificador.exito(`«${e.nombre}» borrado.`);
            this.elegido.set(null);
            this.cargar();
          },
          error: (error: unknown) => {
            this.trabajando.set(false);
            this.notificador.error(error, 'No pudimos borrar el profesional. Vuelve a intentarlo en un momento.');
          },
        });
      });
  }
}

function filasVacias(): FilaDia[] {
  return DIAS.map(d => ({ dia: d.dia, nombre: d.nombre, trabaja: false, franjas: [] }));
}

function franjaNueva(): FranjaDia {
  return { desde: '08:00', hasta: '17:00' };
}

/** Una franja de tres horas que empieza una hora después de `hora` (sin pasar de las 23:59). */
function franjaDespuesDe(hora: string): FranjaDia {
  const minutos = Math.min(Number(hora.slice(0, 2)) * 60 + Number(hora.slice(3, 5)) + 60, 22 * 60);
  const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  return { desde: hhmm(minutos), hasta: hhmm(Math.min(minutos + 180, 23 * 60 + 59)) };
}

function huella(filas: readonly FilaDia[]): string {
  return JSON.stringify(
    filas.filter(f => f.trabaja).map(f => [f.dia, ...[...f.franjas].sort((a, b) => a.desde.localeCompare(b.desde)).map(x => `${x.desde}-${x.hasta}`)]),
  );
}
