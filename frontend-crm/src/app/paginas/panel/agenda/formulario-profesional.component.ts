import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { Observable, concat, last, of } from 'rxjs';
import { colorVisibleProfesional } from './color-profesional';
import { PALETA_PROFESIONALES, type ProfesionalAgenda, type FilaMatrizRouting, type PeticionProfesionalAgenda } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { AgendaService } from '../../../core/shared/services/agenda.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { RoutingService } from '../../../core/shared/services/routing.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

/** Lo que recibe el panel: el profesional (o `null` para agregar) y las personas del equipo que se pueden vincular. */
export interface DatosFormularioProfesional {
  profesional: ProfesionalAgenda | null;
  usuariosLibres: { id: string; nombre: string }[];
}

/**
 * Lo que cambia en la lista de quién hace cada servicio (la misma de la ficha del servicio) para que `profesionalId` haga exactamente
 * `elegidos`: por cada servicio que gana o pierde a este profesional, la lista nueva en el mismo orden (y él al
 * final si entra). Los servicios que no cambian no se tocan.
 */
export function cambiosDeMatriz(
  matriz: readonly FilaMatrizRouting[],
  profesionalId: string,
  elegidos: ReadonlySet<string>,
): { servicioId: string; profesionales: string[] }[] {
  const cambios: { servicioId: string; profesionales: string[] }[] = [];
  for (const fila of matriz) {
    const actuales = [...fila.profesionales].sort((a, b) => a.prioridad - b.prioridad).map(e => e.profesionalId);
    const lo = actuales.includes(profesionalId);
    const quiere = elegidos.has(fila.servicioId);
    if (lo === quiere) continue;
    cambios.push({ servicioId: fila.servicioId, profesionales: quiere ? [...actuales, profesionalId] : actuales.filter(id => id !== profesionalId) });
  }
  return cambios;
}

/**
 * (ampliación): agregar o editar un profesional, en un panel a la derecha. Lo mínimo: nombre, color
 * opcional, vínculo OPCIONAL con una persona del CRM (muchos profesionales no lo usan) y los servicios que hace.
 *
 * Un dato, un dueño: los servicios se guardan en la lista de quién hace cada servicio, con su propia API y su
 * permiso (`routing:leer`); sin él, aquí solo se ven.
 */
@Component({
  selector: 'app-formulario-profesional',
  standalone: true,
  imports: [SELECTOR_CRM, MatButtonModule, MatDialogModule, IconoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="cabecera">
      <h2 class="cabecera__titulo" mat-dialog-title>{{ esNuevo ? 'Agregar profesional' : 'Editar profesional' }}</h2>
      <button type="button" class="cerrar" aria-label="Cerrar" (click)="cerrar()">
        <app-icono nombre="cerrar" [tamanoIcono]="20" />
      </button>
    </header>
    <mat-dialog-content class="crm-scroll">
      <form class="formulario" id="formulario-profesional" novalidate (submit)="$event.preventDefault(); guardar()">
        <div class="campo">
          <label class="campo__etiqueta" for="esp-nombre">Nombre</label>
          <input id="esp-nombre" class="campo__control" type="text" maxlength="200" data-campo-nombre [value]="nombre()" (input)="nombre.set($any($event.target).value)" />
          <small class="campo__ayuda">Como lo verá el equipo en la agenda, por ejemplo «Profesional Ana Gómez».</small>
          @if (intento() && !nombreValido()) {
            <small class="campo__error" role="alert">Escribe de 3 a 200 caracteres.</small>
          }
        </div>

        <fieldset class="campo campo--grupo">
          <legend class="campo__etiqueta">Color en la agenda (opcional)</legend>
          <div class="colores">
            <label class="color color--ninguno" [class.color--elegido]="color() === null">
              <input type="radio" name="esp-color" class="visualmente-oculto" [checked]="color() === null" (change)="color.set(null)" />
              <span>Automático</span>
            </label>
            @for (c of paleta; track c) {
              <label class="color" [class.color--elegido]="color() === c" [style.background-color]="visible(c)" [attr.data-color]="c">
                <input type="radio" name="esp-color" class="visualmente-oculto" [checked]="color() === c" (change)="color.set(c)" />
                <span class="visualmente-oculto">Color {{ c }}</span>
              </label>
            }
          </div>
        </fieldset>

        <div class="campo">
          <label class="campo__etiqueta" for="esp-usuario">Usuario del CRM (opcional)</label>
          <app-selector [valor]="usuarioId()" id="esp-usuario" class="campo__control" data-campo-usuario (cambio)="usuarioId.set($event || null)">
            <app-opcion value="">Ninguno: no usa el CRM</app-opcion>
            @for (u of usuarios; track u.id) {
              <app-opcion [value]="u.id">{{ u.nombre }}</app-opcion>
            }
          </app-selector>
          <small class="campo__ayuda">Solo si entra al CRM: así ve su propia agenda y recibe la confirmación de sus citas.</small>
        </div>

        <fieldset class="campo campo--grupo" data-servicios>
          <legend class="campo__etiqueta">Servicios que hace</legend>
          @if (puedeServicios) {
            @if (cargandoMatriz()) {
              <small class="campo__ayuda">Cargando los servicios…</small>
            } @else if (matriz().length === 0) {
              <small class="campo__ayuda">No hay servicios activos en «Servicios».</small>
            } @else {
              <div class="servicios crm-scroll">
                @for (p of matriz(); track p.servicioId) {
                  <label class="servicio">
                    <input type="checkbox" [attr.data-servicio]="p.servicioId" [checked]="elegidos().has(p.servicioId)" (change)="alternar(p.servicioId)" />
                    <span>{{ p.servicio }}</span>
                  </label>
                }
              </div>
            }
            <small class="campo__ayuda">La IA y la agenda lo usan para saber quién hace qué. También se cambia en la ficha de cada servicio.</small>
          } @else {
            <p class="solo-lectura">{{ nombresServicios() || 'Ninguno todavía.' }}</p>
            <small class="campo__ayuda">Los asigna la gerencia o la supervisión.</small>
          }
        </fieldset>
      </form>
    </mat-dialog-content>
    <mat-dialog-actions align="end" class="acciones">
      <button matButton type="button" [disabled]="guardando()" (click)="cerrar()">Cancelar</button>
      <button matButton="filled" type="submit" form="formulario-profesional" data-guardar-profesional [disabled]="guardando()">
        {{ guardando() ? 'Guardando…' : esNuevo ? 'Agregar' : 'Guardar' }}
      </button>
    </mat-dialog-actions>
  `,
  styles: [
    `
      :host {
        display: flex;
        flex-direction: column;
        height: 100%;
        min-width: 0;
      }
      .cabecera {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--crm-e3);
        padding: var(--crm-e4) var(--crm-e5) 0;
      }
      .cabecera__titulo {
        margin: 0;
        padding: 0;
        font-size: 1.125rem;
        font-weight: 700;
        color: var(--crm-texto-titulo);
      }
      .cerrar {
        display: grid;
        place-items: center;
        padding: var(--crm-e1);
        border: 0;
        border-radius: var(--crm-radio-s);
        background: none;
        color: var(--crm-texto-suave);
        cursor: pointer;
      }
      .formulario {
        display: grid;
        gap: var(--crm-e4);
        padding: var(--crm-e2) 0;
        min-width: 0;
      }
      .campo {
        display: grid;
        gap: var(--crm-e1);
        min-width: 0;
        margin: 0;
        padding: 0;
        border: 0;
      }
      .campo__etiqueta {
        padding: 0;
        font-size: 0.8125rem;
        font-weight: 600;
        color: var(--crm-texto);
      }
      .campo__control {
        box-sizing: border-box;
        width: 100%;
        min-width: 0;
        padding: 0.5rem var(--crm-e3);
        font: inherit;
        font-size: 0.875rem;
        color: var(--crm-texto);
        background-color: var(--crm-superficie);
        border: 1px solid var(--crm-borde);
        border-radius: var(--crm-radio-s);
      }
      .campo__ayuda {
        font-size: 0.75rem;
        line-height: 1.4;
        color: var(--crm-texto-tenue);
      }
      .campo__error {
        font-size: 0.75rem;
        color: var(--crm-error);
      }
      .colores {
        display: flex;
        flex-wrap: wrap;
        gap: var(--crm-e2);
      }
      .color {
        width: 2rem;
        height: 2rem;
        border-radius: 50%;
        border: 0.125rem solid transparent;
        outline: 1px solid var(--crm-borde);
        cursor: pointer;
      }
      .color--ninguno {
        display: inline-flex;
        align-items: center;
        width: auto;
        padding: 0 var(--crm-e3);
        border-radius: var(--crm-radio-pildora);
        font-size: 0.8125rem;
        color: var(--crm-texto-suave);
        background: var(--crm-superficie);
      }
      .color--elegido {
        border-color: var(--crm-superficie);
        outline: 0.125rem solid var(--crm-acento);
      }
      .color:focus-within {
        outline: 0.125rem solid var(--crm-acento);
        outline-offset: 0.125rem;
      }
      .servicios {
        display: grid;
        gap: var(--crm-e1);
        max-height: 16rem;
        overflow: auto;
        padding: var(--crm-e2);
        border: 1px solid var(--crm-borde);
        border-radius: var(--crm-radio-s);
      }
      .servicio {
        display: flex;
        align-items: center;
        gap: var(--crm-e2);
        min-width: 0;
        font-size: 0.875rem;
        color: var(--crm-texto);
        cursor: pointer;
      }
      .solo-lectura {
        margin: 0;
        font-size: 0.875rem;
        color: var(--crm-texto);
        overflow-wrap: anywhere;
      }
      .acciones {
        gap: var(--crm-e2);
        padding: var(--crm-e3) var(--crm-e5) var(--crm-e4);
      }
    `,
  ],
})
export class FormularioProfesionalComponent implements OnInit {
  readonly datos = inject<DatosFormularioProfesional>(MAT_DIALOG_DATA);
  private referencia = inject(MatDialogRef<FormularioProfesionalComponent>);
  private agenda = inject(AgendaService);
  private routing = inject(RoutingService);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);

  readonly esNuevo = this.datos.profesional === null;
  readonly paleta = PALETA_PROFESIONALES;
  readonly visible = colorVisibleProfesional;
  /** Los servicios se cambian aquí solo con el permiso que exige su API (`routing:leer`). */
  readonly puedeServicios = this.sesion.puede('routing:leer');
  /** Las personas que se pueden vincular: las libres y, al editar, la que ya tiene. */
  readonly usuarios: { id: string; nombre: string }[] = [
    ...(this.datos.profesional?.usuarioId ? [{ id: this.datos.profesional.usuarioId, nombre: this.datos.profesional.usuarioNombre ?? 'Usuario vinculado' }] : []),
    ...this.datos.usuariosLibres,
  ];

  readonly nombre = signal(this.datos.profesional?.nombre ?? '');
  readonly color = signal<string | null>(this.datos.profesional?.colorElegido ?? null);
  readonly usuarioId = signal<string | null>(this.datos.profesional?.usuarioId ?? null);
  readonly elegidos = signal<ReadonlySet<string>>(new Set((this.datos.profesional?.servicios ?? []).map(p => p.id)));
  readonly matriz = signal<FilaMatrizRouting[]>([]);
  readonly cargandoMatriz = signal(false);
  readonly guardando = signal(false);
  readonly intento = signal(false);

  readonly nombreValido = computed(() => {
    const largo = this.nombre().replace(/\s+/g, ' ').trim().length;
    return largo >= 3 && largo <= 200;
  });
  readonly nombresServicios = computed(() => (this.datos.profesional?.servicios ?? []).map(p => p.nombre).join(', '));

  ngOnInit(): void {
    if (!this.puedeServicios) return;
    this.cargandoMatriz.set(true);
    this.routing.matriz().subscribe({
      next: lista => {
        this.matriz.set(lista.items);
        this.cargandoMatriz.set(false);
      },
      error: () => this.cargandoMatriz.set(false),
    });
  }

  alternar(servicioId: string): void {
    const siguiente = new Set(this.elegidos());
    if (siguiente.has(servicioId)) siguiente.delete(servicioId);
    else siguiente.add(servicioId);
    this.elegidos.set(siguiente);
  }

  guardar(): void {
    this.intento.set(true);
    if (!this.nombreValido() || this.guardando()) return;
    const peticion: PeticionProfesionalAgenda = { nombre: this.nombre(), color: this.color(), usuarioId: this.usuarioId() };
    this.guardando.set(true);
    const guardado = this.esNuevo ? this.agenda.crearProfesionalAgenda(peticion) : this.agenda.editarProfesionalAgenda(this.datos.profesional!.id, peticion);
    guardado.subscribe({
      next: profesional => this.guardarServicios(profesional),
      error: (error: unknown) => {
        this.guardando.set(false);
        this.notificador.error(error, 'No pudimos guardar el profesional. Vuelve a intentarlo en un momento.');
      },
    });
  }

  cerrar(): void {
    this.referencia.close(false);
  }

  /** Los servicios, uno por uno en la matriz (solo los que cambian). Si falla, el profesional ya quedó guardado. */
  private guardarServicios(profesional: ProfesionalAgenda): void {
    const cambios = this.puedeServicios ? cambiosDeMatriz(this.matriz(), profesional.id, this.elegidos()) : [];
    const pasos: Observable<unknown>[] = cambios.map(c => this.routing.asignar(c.servicioId, c.profesionales));
    (pasos.length > 0 ? concat(...pasos).pipe(last()) : of(null)).subscribe({
      next: () => {
        this.guardando.set(false);
        this.notificador.exito(this.esNuevo ? `«${profesional.nombre}» agregado. Carga su horario para que se vea en la agenda.` : 'Profesional guardado.');
        this.referencia.close(true);
      },
      error: (error: unknown) => {
        this.guardando.set(false);
        this.notificador.error(error, 'El profesional quedó guardado, pero no pudimos guardar sus servicios.');
        this.referencia.close(true);
      },
    });
  }
}
