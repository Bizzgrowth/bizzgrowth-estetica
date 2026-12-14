import { ChangeDetectionStrategy, Component, OnInit, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { RouterLink } from '@angular/router';
import {
  LIMITES_REGLA_SERVICIO_AGENDA_IA,
  resumenReglaServicioAgendaIa,
  validarReglaServicioAgendaIa,
  type PeticionReglaServicioAgendaIa,
  type ReglaServicioAgendaIa,
} from '@bizzgrowth-crm/contratos';
import { confirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { AyudaComponent } from '../../../core/shared/components/ayuda/ayuda.component';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { AgendaIaService } from './agenda-ia.service';

/** Lunes primero, como lo lee el negocio. */
const DIAS = [
  { dia: 1, corto: 'Lun', largo: 'lunes' },
  { dia: 2, corto: 'Mar', largo: 'martes' },
  { dia: 3, corto: 'Mié', largo: 'miércoles' },
  { dia: 4, corto: 'Jue', largo: 'jueves' },
  { dia: 5, corto: 'Vie', largo: 'viernes' },
  { dia: 6, corto: 'Sáb', largo: 'sábado' },
  { dia: 0, corto: 'Dom', largo: 'domingo' },
] as const;

/** Los textos de ayuda (?) en palabras del negocio. */
export const AYUDA_REGLAS_SERVICIO = {
  bloque:
    'Para cada servicio: qué días y a qué horas lo ofrece la IA, cuánto dura la cita y si solo se ofrece cuando atiende alguno de sus profesionales. Sin regla, se ofrece en cualquier horario de la agenda.',
  dias: 'Los días de la semana en que la IA ofrece este servicio. Si no marcas ninguno, se ofrece todos los días que atiende el negocio.',
  horas: 'La primera hora a la que puede empezar la cita y la hora a la que debe haber terminado. Vacío: todo el horario del negocio.',
  duracion:
    'Cuánto dura la cita de este servicio. Vacío: lo que dura una franja de la agenda. Si dura más que una franja, ocupa un cupo en cada franja que toca.',
  profesionales:
    'La IA solo lo ofrece a las horas en que alguno de los profesionales que lo hacen está trabajando y no tiene un bloqueo (vacaciones, almuerzo, congreso). Quiénes lo hacen se cambia en «Servicios»; su horario y sus bloqueos, en «Agenda». Si nadie está marcado, esta opción no limita.',
} as const;

interface Borrador {
  dias: number[];
  desde: string;
  hasta: string;
  duracion: string;
  segunProfesionales: boolean;
}

/**
 * «Reglas de la agenda de la IA › Por servicio». La lista de servicios activos con su regla (o «Como los
 * demás») y, al editar uno, los días, las horas, la duración de la cita y «solo cuando atiende alguno de sus
 * profesionales», cada uno con su ayuda (?). Quiénes lo hacen se ve aquí, pero se cambian en
 * «Servicios» (un dato, un solo lugar). Solo abre en «Reglas» (`agenda-ia:administrar`, lo mismo que exige la API).
 */
@Component({
  selector: 'app-reglas-servicio-agenda-ia',
  standalone: true,
  imports: [MatButtonModule, RouterLink, AyudaComponent, CargandoMarcaComponent, EstadoVacioComponent],
  styleUrl: './agenda-ia.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="crm-tarjeta bloque" data-bloque="reglas-servicio" aria-labelledby="ia-reglas-proc-titulo">
      <div class="flex flex-center">
        <h2 class="bloque__titulo" id="ia-reglas-proc-titulo">Reglas por servicio</h2>
        <app-ayuda tema="las reglas por servicio" [texto]="ayuda.bloque" />
      </div>
      <p class="bloque__ayuda">
        Qué días y a qué horas ofrece la IA cada servicio, cuánto dura la cita y si depende de sus profesionales. Sin regla, se ofrece como los demás.
      </p>
      @if (cargando()) {
        <app-cargando-marca variante="linea" texto="Cargando los servicios…" />
      } @else if (fallo(); as mensaje) {
        <app-estado-vacio icono="error" variante="error" titulo="No pudimos leer los servicios" [descripcion]="mensaje" textoAccion="Reintentar" (accion)="cargar()" />
      } @else if (lista().length === 0) {
        <app-estado-vacio icono="agenda" titulo="Sin servicios" descripcion="Cuando haya servicios activos en «Servicios», aparecen aquí." />
      } @else {
        <!-- Una tarjeta por servicio en una rejilla fluida (no una tabla): en el celular no hay desplazamiento lateral.
             Primero los que tienen regla; la regla se edita dentro de su tarjeta, que ocupa todo el ancho mientras tanto. -->
        <ul class="reglas-lista" role="list">
          @for (r of ordenada(); track r.servicioId) {
            <li
              class="reglas-lista__item"
              [class.reglas-lista__item--abierta]="abierto() === r.servicioId"
              [attr.data-regla-servicio]="r.servicioId"
              [attr.data-tiene-regla]="r.tieneRegla"
            >
              <div class="reglas-lista__cabeza">
                <h3 class="reglas-lista__nombre">{{ r.servicio }}</h3>
                @if (puedeAdministrar() && abierto() !== r.servicioId) {
                  <button matButton type="button" data-editar-regla (click)="abrir(r)">{{ r.tieneRegla ? 'Cambiar' : 'Poner regla' }}</button>
                }
              </div>
              <dl class="reglas-lista__datos">
                <div>
                  <dt>Cuándo lo ofrece la IA</dt>
                  <dd>
                    {{ resumen(r) }}
                    @if (r.tieneRegla && r.actualizadoEn) {
                      <span class="secundario">{{ r.actualizadoPor || 'Sin registro' }}</span>
                    }
                  </dd>
                </div>
                <div>
                  <dt>Quiénes lo hacen</dt>
                  <dd>{{ r.profesionales.length ? r.profesionales.join(', ') : 'Nadie marcado' }}</dd>
                </div>
              </dl>
              @if (abierto() === r.servicioId) {
                <form class="ajustes regla" data-formulario-regla [attr.aria-label]="'Regla de ' + r.servicio" (submit)="$event.preventDefault(); guardar(r)">
                  <h3 class="regla__titulo">Regla de {{ r.servicio }}</h3>
                  <div class="campo regla__completa" role="group" aria-labelledby="regla-dias">
                    <div class="flex flex-center">
                      <span id="regla-dias">Días en que se ofrece</span>
                      <app-ayuda tema="los días" [texto]="ayuda.dias" />
                    </div>
                    <div class="dias-regla">
                      @for (d of dias; track d.dia) {
                        <label class="filtro filtro--casilla">
                          <input type="checkbox" [attr.data-dia]="d.dia" [checked]="borrador().dias.includes(d.dia)" (change)="alternarDia(d.dia)" />
                          <span [attr.aria-label]="d.largo">{{ d.corto }}</span>
                        </label>
                      }
                    </div>
                  </div>
                  <div class="campo">
                    <div class="flex flex-center">
                      <label for="regla-desde">Desde</label>
                      <app-ayuda tema="las horas" [texto]="ayuda.horas" />
                    </div>
                    <input id="regla-desde" type="time" data-regla-desde [value]="borrador().desde" (change)="cambiar('desde', valorDe($event))" />
                  </div>
                  <div class="campo">
                    <label for="regla-hasta">Hasta (debe haber terminado)</label>
                    <input id="regla-hasta" type="time" data-regla-hasta [value]="borrador().hasta" (change)="cambiar('hasta', valorDe($event))" />
                  </div>
                  <div class="campo">
                    <div class="flex flex-center">
                      <label for="regla-duracion">Duración de la cita (minutos)</label>
                      <app-ayuda tema="la duración" [texto]="ayuda.duracion" />
                    </div>
                    <input
                      id="regla-duracion"
                      type="number"
                      data-regla-duracion
                      [min]="limites.min"
                      [max]="limites.max"
                      [step]="limites.paso"
                      placeholder="Una franja"
                      [value]="borrador().duracion"
                      (input)="cambiar('duracion', valorDe($event))"
                    />
                  </div>
                  <div class="campo regla__completa">
                    <div class="flex flex-center">
                      <label class="filtro filtro--casilla">
                        <input type="checkbox" data-regla-profesionales [checked]="borrador().segunProfesionales" (change)="cambiar('segunProfesionales', marcadoDe($event))" />
                        <span>Solo cuando atiende alguno de sus profesionales</span>
                      </label>
                      <app-ayuda tema="los profesionales" [texto]="ayuda.profesionales" />
                    </div>
                    @if (borrador().segunProfesionales && r.profesionales.length === 0) {
                      <small data-sin-profesionales>Nadie está marcado para este servicio en «Servicios»: esta opción no limita hasta que lo marques.</small>
                    }
                  </div>
                  <div class="campo regla__completa">
                    <small><a routerLink="/panel/servicios">Cambiar quiénes lo hacen en «Servicios»</a></small>
                  </div>
                  @if (vistaPrevia(); as texto) {
                    <p class="nota regla__completa" data-vista-previa>La IA lo verá así: {{ texto }}</p>
                  }
                  @for (e of errores(); track e) {
                    <p class="error-regla regla__completa" data-error-regla role="alert">{{ e }}</p>
                  }
                  <div class="ajustes__acciones regla__completa regla__acciones">
                    <button matButton type="button" data-cancelar-regla (click)="cerrar()">Cancelar</button>
                    @if (r.tieneRegla) {
                      <button matButton="outlined" type="button" data-quitar-regla [disabled]="guardando()" (click)="quitar(r)">Quitar la regla</button>
                    }
                    <button matButton="filled" type="submit" data-guardar-regla [disabled]="guardando()">Guardar</button>
                  </div>
                </form>

              }
            </li>
          }
        </ul>
      }
    </section>
  `,
})
export class ReglasServicioAgendaIaComponent implements OnInit {
  private servicioInterno = inject(AgendaIaService);
  private notificador = inject(NotificadorService);
  private dialogo = inject(MatDialog);

  /** Solo en «Reglas» (`agenda-ia:administrar`): sin él, la lista se ve sin botones. */
  readonly puedeAdministrar = input(false);
  readonly ayuda = AYUDA_REGLAS_SERVICIO;
  readonly dias = DIAS;
  readonly limites = LIMITES_REGLA_SERVICIO_AGENDA_IA.duracionMin;

  readonly lista = signal<ReglaServicioAgendaIa[]>([]);
  readonly cargando = signal(true);
  readonly fallo = signal<string | null>(null);
  readonly abierto = signal<string | null>(null);
  readonly borrador = signal<Borrador>({ dias: [], desde: '', hasta: '', duracion: '', segunProfesionales: false });
  readonly errores = signal<string[]>([]);
  readonly guardando = signal(false);

  ngOnInit(): void {
    this.cargar();
  }

  cargar(): void {
    this.cargando.set(true);
    this.servicioInterno.reglasServicio().subscribe({
      next: lista => {
        this.lista.set(lista);
        this.fallo.set(null);
        this.cargando.set(false);
      },
      error: (error: unknown) => {
        this.fallo.set(esErrorApi(error) ? error.mensaje : 'No pudimos cargar los servicios. Revisa tu conexión y vuelve a intentarlo.');
        this.cargando.set(false);
      },
    });
  }

  resumen(r: ReglaServicioAgendaIa): string {
    return (r.tieneRegla && resumenReglaServicioAgendaIa(r)) || 'Como los demás';
  }

  abrir(r: ReglaServicioAgendaIa): void {
    this.errores.set([]);
    this.abierto.set(r.servicioId);
    this.borrador.set({ dias: r.dias ? [...r.dias] : [], desde: r.desde ?? '', hasta: r.hasta ?? '', duracion: r.duracionMin ? String(r.duracionMin) : '', segunProfesionales: r.segunProfesionales });
  }

  cerrar(): void {
    this.abierto.set(null);
  }

  /** Los que tienen regla primero (lo que el negocio ya ajustó, a la vista); dentro de cada grupo, el orden de la API. */
  ordenada(): ReglaServicioAgendaIa[] {
    const lista = this.lista();
    return [...lista.filter(r => r.tieneRegla), ...lista.filter(r => !r.tieneRegla)];
  }

  alternarDia(dia: number): void {
    const b = this.borrador();
    this.borrador.set({ ...b, dias: b.dias.includes(dia) ? b.dias.filter(d => d !== dia) : [...b.dias, dia] });
  }

  cambiar<K extends keyof Borrador>(campo: K, valor: Borrador[K]): void {
    this.borrador.set({ ...this.borrador(), [campo]: valor });
  }

  valorDe(evento: Event): string {
    return (evento.target as HTMLInputElement).value;
  }

  marcadoDe(evento: Event): boolean {
    return (evento.target as HTMLInputElement).checked;
  }

  /** Lo que se manda: sin días marcados = todos los días. */
  peticion(): PeticionReglaServicioAgendaIa {
    const b = this.borrador();
    return {
      dias: b.dias.length ? [...b.dias].sort((x, y) => x - y) : null,
      desde: b.desde || null,
      hasta: b.hasta || null,
      duracionMin: b.duracion.trim() ? Number(b.duracion) : null,
      segunProfesionales: b.segunProfesionales,
    };
  }

  /** Cómo quedará, en la misma frase que recibe la IA. */
  vistaPrevia(): string {
    return resumenReglaServicioAgendaIa(this.peticion()) ?? 'Como los demás servicios (sin regla).';
  }

  guardar(r: ReglaServicioAgendaIa): void {
    if (!this.puedeAdministrar() || this.guardando()) return;
    const peticion = this.peticion();
    const { detalles } = validarReglaServicioAgendaIa(peticion);
    if (detalles.length) {
      this.errores.set(detalles.map(d => d.mensaje));
      return;
    }
    this.guardando.set(true);
    this.servicioInterno.guardarReglaServicio(r.servicioId, peticion).subscribe({
      next: actualizada => this.listo(actualizada, actualizada.tieneRegla ? 'Regla guardada: la IA ya la aplica.' : 'Sin límites: se ofrece como los demás.'),
      error: (error: unknown) => {
        this.guardando.set(false);
        this.notificador.error(error, 'No pudimos guardar la regla. Vuelve a intentarlo en un momento.');
      },
    });
  }

  /** Quitar pregunta antes: se pierden los días, las horas y la duración de este servicio. */
  quitar(r: ReglaServicioAgendaIa): void {
    if (!this.puedeAdministrar() || this.guardando()) return;
    confirmar(this.dialogo, {
      titulo: 'Quitar la regla',
      mensaje:
        'Se borran los días, las horas y la duración que pusiste para este servicio, y la IA lo ofrece como los demás. El servicio, sus profesionales y las citas que ya hay no cambian.',
      detalle: `${r.servicio} · ${this.resumen(r)}`,
      textoConfirmar: 'Quitar la regla',
      destructivo: true,
    }).subscribe(si => {
      if (si) this.enviarQuitar(r);
    });
  }

  private enviarQuitar(r: ReglaServicioAgendaIa): void {
    this.guardando.set(true);
    this.servicioInterno.quitarReglaServicio(r.servicioId).subscribe({
      next: actualizada => this.listo(actualizada, 'Regla quitada: se ofrece como los demás.'),
      error: (error: unknown) => {
        this.guardando.set(false);
        this.notificador.error(error, 'No pudimos quitar la regla. Vuelve a intentarlo en un momento.');
      },
    });
  }

  private listo(actualizada: ReglaServicioAgendaIa, mensaje: string): void {
    this.guardando.set(false);
    this.abierto.set(null);
    this.lista.set(this.lista().map(x => (x.servicioId === actualizada.servicioId ? actualizada : x)));
    this.notificador.exito(mensaje);
  }
}
