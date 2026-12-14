import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import type { AvisoProfesionalesSinHorarioAgendaIa } from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../core/shared/components/ayuda/ayuda.component';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { AgendaIaService } from './agenda-ia.service';

/** la ayuda (?) en palabras del negocio. */
export const AYUDA_SIN_HORARIO =
  'La IA solo ofrece horas en que atiende alguno de los profesionales del servicio (o del negocio, si nadie lo tiene asignado). Sí: quien no tiene horario cargado en «Agenda» cuenta como disponible en todo el horario del negocio, así la IA no se queda sin ofrecer nada mientras faltan horarios. No: no cuenta, y si nadie tiene horario, la IA no lo ofrece y pasa la conversación a una asesora con una nota.';

/**
 * (y su ampliación): «Si un profesional no tiene horario cargado, contarlo
 * como disponible en todo el horario del negocio» (por defecto Sí, como hasta hoy). Con No (guardado o elegido antes de
 * guardar), el aviso con los profesionales sin horario y los servicios que se quedarían sin cupos, y el enlace a
 * «Agenda» para cargar el horario de cada uno. Solo en «Reglas de la agenda de la IA» (`agenda-ia:administrar`, lo mismo
 * que exige la API para guardar).
 */
@Component({
  selector: 'app-profesional-sin-horario-agenda-ia',
  standalone: true,
  imports: [MatButtonModule, RouterLink, AyudaComponent, CargandoMarcaComponent],
  styleUrl: './agenda-ia.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="crm-tarjeta bloque" data-bloque="sin-horario" aria-labelledby="ia-sin-horario-titulo">
      <div class="flex flex-center">
        <h2 class="bloque__titulo" id="ia-sin-horario-titulo">Profesionales sin horario cargado</h2>
        <app-ayuda tema="los profesionales sin horario" [texto]="ayuda" />
      </div>
      @if (cargando()) {
        <app-cargando-marca variante="linea" texto="Revisando los horarios de los profesionales…" />
      } @else if (fallo(); as mensaje) {
        <p class="aviso-apagada" role="alert">{{ mensaje }}</p>
      } @else if (aviso(); as a) {
        <fieldset class="sin-horario__opciones" [disabled]="!puedeAdministrar() || guardando()">
          <legend class="bloque__ayuda">Si un profesional no tiene horario cargado, ¿contarlo como disponible en todo el horario del negocio?</legend>
          <label class="filtro filtro--casilla"><input type="radio" name="ia-sin-horario" [checked]="elegido()" (change)="elegir(true)" data-sin-horario="si" /> Sí</label>
          <label class="filtro filtro--casilla"><input type="radio" name="ia-sin-horario" [checked]="!elegido()" (change)="elegir(false)" data-sin-horario="no" /> No</label>
        </fieldset>
        @if (!elegido()) {
          <div class="sin-horario__aviso" role="status" data-aviso-sin-horario>
            @if (a.servicios.length) {
              <p class="sin-horario__titulo">Estos servicios se quedarían sin cupos: {{ nombres(a.servicios) }}.</p>
            } @else {
              <p class="sin-horario__titulo">Hoy ningún servicio se quedaría sin cupos por esto.</p>
            }
            @if (a.profesionales.length) {
              <p class="bloque__ayuda">Profesionales sin horario cargado en «Agenda» (carga el de cada uno para que la IA los cuente):</p>
              <ul class="sin-horario__lista" role="list">
                @for (e of a.profesionales; track e.id) {
                  <li [attr.data-profesional-sin-horario]="e.id">
                    <span class="sin-horario__nombre">{{ e.nombre }}</span>
                    <a matButton [routerLink]="['/panel/agenda/horario-profesionales']" [queryParams]="{ profesional: e.id }" data-cargar-horario>Cargar su horario en «Agenda»</a>
                  </li>
                }
              </ul>
            } @else {
              <p class="bloque__ayuda">Todos los profesionales que hacen algún servicio tienen horario cargado.</p>
            }
          </div>
        }
        @if (puedeAdministrar() && cambiado()) {
          <div class="ajustes__acciones">
            <button matButton="filled" type="button" data-guardar-sin-horario [disabled]="guardando()" (click)="guardar()">Guardar</button>
          </div>
        }
      }
    </section>
  `,
})
export class ProfesionalSinHorarioAgendaIaComponent implements OnInit {
  private servicio = inject(AgendaIaService);
  private notificador = inject(NotificadorService);

  readonly puedeAdministrar = input(false);
  readonly ayuda = AYUDA_SIN_HORARIO;
  readonly cargando = signal(true);
  readonly fallo = signal<string | null>(null);
  readonly guardando = signal(false);
  readonly aviso = signal<AvisoProfesionalesSinHorarioAgendaIa | null>(null);
  /** Lo elegido en pantalla (antes de guardar). */
  readonly elegido = signal(true);
  readonly cambiado = computed(() => this.aviso() !== null && this.elegido() !== this.aviso()!.profesionalSinHorarioDisponible);

  ngOnInit(): void {
    this.cargar();
  }

  cargar(): void {
    this.cargando.set(true);
    this.fallo.set(null);
    this.servicio.profesionalesSinHorario().subscribe({
      next: a => {
        this.aviso.set(a);
        this.elegido.set(a.profesionalSinHorarioDisponible);
        this.cargando.set(false);
      },
      error: (error: unknown) => {
        this.cargando.set(false);
        this.fallo.set(esErrorApi(error) ? error.mensaje : 'No pudimos revisar los horarios de los profesionales.');
      },
    });
  }

  elegir(valor: boolean): void {
    this.elegido.set(valor);
  }

  nombres(lista: readonly { nombre: string }[]): string {
    return lista.map(x => x.nombre).join(', ');
  }

  guardar(): void {
    if (!this.puedeAdministrar() || this.guardando()) return;
    this.guardando.set(true);
    this.servicio.cambiarAjustes({ profesionalSinHorarioDisponible: this.elegido() }).subscribe({
      next: () => {
        this.guardando.set(false);
        this.notificador.exito('Guardado.');
        this.cargar();
      },
      error: (error: unknown) => {
        this.guardando.set(false);
        this.notificador.error(error, 'No pudimos guardar el cambio. Vuelve a intentarlo en un momento.');
      },
    });
  }
}
