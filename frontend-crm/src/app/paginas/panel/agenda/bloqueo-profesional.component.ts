import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { DIAS_MAXIMOS_BLOQUEO_PUNTUAL, type CitasAfectadasBloqueo, type TipoBloqueoProfesional } from '@bizzgrowth-crm/contratos';
import { catchError, debounceTime, distinctUntilChanged, of, switchMap } from 'rxjs';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';
import { AgendaService, type BloqueoProfesional, type NuevoBloqueo } from '../../../core/shared/services/agenda.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { CitasEnBloqueoComponent } from './citas-en-bloqueo.component';
import { desfaseNegocio } from '../../../core/shared/utilidades/formato';

/** Lo que recibe el panel: a quién se le bloquea la agenda. */
export interface DatosBloqueoProfesional {
  profesionalId: string;
  nombre: string;
}

/** Cómo se lee cada tipo en el panel. */
export const NOMBRE_TIPO_BLOQUEO: Record<TipoBloqueoProfesional, string> = {
  vacaciones: 'Vacaciones',
  congreso: 'Congreso',
  almuerzo: 'Almuerzo',
  otro: 'Otra ausencia',
};

/** Lunes primero, como lo lee el negocio (0 domingo … 6 sábado, como la base). */
export const DIAS_BLOQUEO = [
  { dia: 1, nombre: 'Lunes' },
  { dia: 2, nombre: 'Martes' },
  { dia: 3, nombre: 'Miércoles' },
  { dia: 4, nombre: 'Jueves' },
  { dia: 5, nombre: 'Viernes' },
  { dia: 6, nombre: 'Sábado' },
  { dia: 0, nombre: 'Domingo' },
] as const;

/** Un motivo corto: cabe en la rejilla de la agenda. La base acepta hasta 200. */
export const MAX_MOTIVO_BLOQUEO = 80;

/** Hoy en hora del negocio (UTC−5 todo el año), AAAA-MM-DD. */
function hoyNegocio(): string {
  return new Date(Date.now() - 5 * 3_600_000).toISOString().slice(0, 10);
}

/** El día siguiente de una fecha AAAA-MM-DD. */
function diaSiguiente(fecha: string): string {
  const d = new Date(`${fecha}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Lo que se manda al guardar, o por qué todavía no se puede. Función pura para probarla sin el diálogo.
 *
 * - «Unas fechas»: de un día a otro (ambos incluidos). Con «Todo el día», del inicio del primero al final del último;
 *   sin él, de la hora de inicio del primero a la hora de fin del último (hora del negocio).
 * - «Cada semana»: un día de la semana y dos horas (el almuerzo de los lunes, por ejemplo).
 */
export function peticionBloqueo(datos: {
  profesionalId: string;
  tipo: TipoBloqueoProfesional;
  motivo: string;
  modo: 'fechas' | 'semanal';
  desdeFecha: string;
  hastaFecha: string;
  todoElDia: boolean;
  desdeHora: string;
  hastaHora: string;
  diaSemana: number;
}): { peticion: NuevoBloqueo } | { error: string } {
  const motivo = datos.motivo.replace(/\s+/g, ' ').trim();
  if (motivo.length > MAX_MOTIVO_BLOQUEO) return { error: `El motivo es de máximo ${MAX_MOTIVO_BLOQUEO} caracteres.` };
  const base = { profesionalId: datos.profesionalId, tipo: datos.tipo, motivo: motivo || null };
  const hora = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (datos.modo === 'semanal') {
    if (!hora.test(datos.desdeHora) || !hora.test(datos.hastaHora)) return { error: 'Elige la hora de inicio y la de fin.' };
    if (datos.hastaHora <= datos.desdeHora) return { error: 'La hora de fin va después de la de inicio.' };
    return { peticion: { ...base, diaSemana: datos.diaSemana, horaInicio: datos.desdeHora, horaFin: datos.hastaHora } };
  }
  const fecha = /^\d{4}-\d{2}-\d{2}$/;
  if (!fecha.test(datos.desdeFecha) || !fecha.test(datos.hastaFecha)) return { error: 'Elige desde y hasta qué día.' };
  if (datos.hastaFecha < datos.desdeFecha) return { error: 'El último día no puede ser anterior al primero.' };
  if (!datos.todoElDia && (!hora.test(datos.desdeHora) || !hora.test(datos.hastaHora))) {
    return { error: 'Elige la hora de inicio y la de fin.' };
  }
  const inicio = datos.todoElDia ? `${datos.desdeFecha}T00:00:00${desfaseNegocio(datos.desdeFecha, '00:00')}` : `${datos.desdeFecha}T${datos.desdeHora}:00${desfaseNegocio(datos.desdeFecha, datos.desdeHora)}`;
  const fin = datos.todoElDia ? `${diaSiguiente(datos.hastaFecha)}T00:00:00${desfaseNegocio(diaSiguiente(datos.hastaFecha), '00:00')}` : `${datos.hastaFecha}T${datos.hastaHora}:00${desfaseNegocio(datos.hastaFecha, datos.hastaHora)}`;
  if (Date.parse(fin) <= Date.parse(inicio)) return { error: 'El fin va después del inicio.' };
  if (Date.parse(fin) - Date.parse(inicio) > DIAS_MAXIMOS_BLOQUEO_PUNTUAL * 86_400_000) {
    return { error: `Un bloqueo dura como máximo ${DIAS_MAXIMOS_BLOQUEO_PUNTUAL} días. Para más tiempo, desactiva al profesional.` };
  }
  return { peticion: { ...base, inicio: new Date(inicio).toISOString(), fin: new Date(fin).toISOString() } };
}

/**
 * Bloquear la agenda de UN profesional: vacaciones, congreso, almuerzo u otra ausencia, en unas fechas o cada semana,
 * con un motivo corto opcional. La agenda del CRM lo pinta y avisa al agendar encima; la IA no ofrece esas horas en los
 * servicios que se ofrecen «solo cuando atiende alguno de sus profesionales».
 *
 * Antes de guardar dice cuántas citas tiene en ese tiempo; al guardar, el mismo panel pasa a esas citas para decidir con
 * cada una (pasarla a otro profesional, moverla o dejarla marcada): `CitasEnBloqueoComponent`.
 */
@Component({
  selector: 'app-bloqueo-profesional',
  standalone: true,
  imports: [SELECTOR_CRM, MatButtonModule, MatDialogModule, IconoComponent, CitasEnBloqueoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="cabecera">
      <div class="cabecera__textos">
        <h2 class="cabecera__titulo" mat-dialog-title>Bloquear agenda</h2>
        <p class="cabecera__nombre" data-bloqueo-de>{{ datos.nombre }}</p>
      </div>
      <button type="button" class="cerrar" aria-label="Cerrar" (click)="cerrar()">
        <app-icono nombre="cerrar" [tamanoIcono]="20" />
      </button>
    </header>
    <mat-dialog-content class="crm-scroll">
      @if (creado() && citasDelBloqueo(); as lista) {
        <app-citas-en-bloqueo [citas]="lista.citas" [ausente]="datos.nombre" />
      } @else {
      <form class="formulario" id="formulario-bloqueo" novalidate (submit)="$event.preventDefault(); guardar()">
        <div class="campo">
          <label class="campo__etiqueta" for="bloqueo-tipo">Tipo</label>
          <app-selector id="bloqueo-tipo" class="campo__control" data-campo-tipo [valor]="tipo()" (cambio)="elegirTipo($event)">
            @for (t of tipos; track t.valor) {
              <app-opcion [value]="t.valor">{{ t.nombre }}</app-opcion>
            }
          </app-selector>
        </div>

        <fieldset class="campo campo--grupo">
          <legend class="campo__etiqueta">Cuándo</legend>
          <div class="modos">
            <label class="modo"><input type="radio" name="bloqueo-modo" data-modo="fechas" [checked]="modo() === 'fechas'" (change)="modo.set('fechas')" /> Unas fechas</label>
            <label class="modo"><input type="radio" name="bloqueo-modo" data-modo="semanal" [checked]="modo() === 'semanal'" (change)="modo.set('semanal')" /> Cada semana</label>
          </div>
        </fieldset>

        @if (modo() === 'fechas') {
          <div class="pareja">
            <div class="campo">
              <label class="campo__etiqueta" for="bloqueo-desde">Desde el día</label>
              <input id="bloqueo-desde" class="campo__control" type="date" data-campo-desde [value]="desdeFecha()" (change)="desdeFecha.set($any($event.target).value)" />
            </div>
            <div class="campo">
              <label class="campo__etiqueta" for="bloqueo-hasta">Hasta el día</label>
              <input id="bloqueo-hasta" class="campo__control" type="date" data-campo-hasta [value]="hastaFecha()" (change)="hastaFecha.set($any($event.target).value)" />
            </div>
          </div>
          <label class="modo"><input type="checkbox" data-todo-el-dia [checked]="todoElDia()" (change)="todoElDia.set($any($event.target).checked)" /> Todo el día</label>
        } @else {
          <div class="campo">
            <label class="campo__etiqueta" for="bloqueo-dia">Día de la semana</label>
            <app-selector id="bloqueo-dia" class="campo__control" data-campo-dia [valor]="'' + diaSemana()" (cambio)="diaSemana.set(+$event)">
              @for (d of dias; track d.dia) {
                <app-opcion [value]="'' + d.dia">{{ d.nombre }}</app-opcion>
              }
            </app-selector>
          </div>
        }

        @if (modo() === 'semanal' || !todoElDia()) {
          <div class="pareja">
            <div class="campo">
              <label class="campo__etiqueta" for="bloqueo-hora-desde">{{ modo() === 'fechas' ? 'Hora de inicio (primer día)' : 'Desde' }}</label>
              <input id="bloqueo-hora-desde" class="campo__control" type="time" data-campo-hora-desde [value]="desdeHora()" (change)="desdeHora.set($any($event.target).value)" />
            </div>
            <div class="campo">
              <label class="campo__etiqueta" for="bloqueo-hora-hasta">{{ modo() === 'fechas' ? 'Hora de fin (último día)' : 'Hasta' }}</label>
              <input id="bloqueo-hora-hasta" class="campo__control" type="time" data-campo-hora-hasta [value]="hastaHora()" (change)="hastaHora.set($any($event.target).value)" />
            </div>
          </div>
          <small class="campo__ayuda">Hora del negocio.</small>
        }

        <div class="campo">
          <label class="campo__etiqueta" for="bloqueo-motivo">Motivo (opcional)</label>
          <input id="bloqueo-motivo" class="campo__control" type="text" [attr.maxlength]="maxMotivo" data-campo-motivo [value]="motivo()" (input)="motivo.set($any($event.target).value)" />
          <small class="campo__ayuda">Corto, lo ve el equipo en la agenda. Por ejemplo, «Congreso de dermatología».</small>
        </div>

        @if (afectadas(); as a) {
          @if (a.total > 0) {
            <p class="aviso-citas" role="status" data-aviso-citas>
              <app-icono nombre="alerta" [tamanoIcono]="18" />
              <span>{{ a.total === 1 ? 'Tiene 1 cita en ese tiempo.' : 'Tiene ' + a.total + ' citas en ese tiempo.' }} Al bloquear te las mostramos para pasarlas a otro profesional, moverlas o dejarlas.</span>
            </p>
          } @else {
            <p class="nota" data-sin-citas>No tiene citas en ese tiempo.</p>
          }
        }

        @if (intento() && resultado(); as r) {
          @if ('error' in r) {
            <p class="campo__error" role="alert" data-error-bloqueo>{{ r.error }}</p>
          }
        }
      </form>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end" class="acciones">
      @if (creado()) {
        <button matButton="filled" type="button" data-listo (click)="cerrar()">Listo</button>
      } @else {
        <button matButton type="button" [disabled]="guardando()" (click)="cerrar()">Cancelar</button>
        <button matButton="filled" type="submit" form="formulario-bloqueo" data-guardar-bloqueo [disabled]="guardando()">
          {{ guardando() ? 'Guardando…' : (afectadas()?.total ?? 0) > 0 ? 'Bloquear y revisar citas' : 'Bloquear' }}
        </button>
      }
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
      .cabecera__textos {
        flex: 1 1 auto;
        min-width: 0;
      }
      .cabecera__titulo {
        margin: 0;
        padding: 0;
        font-size: 1.125rem;
        font-weight: 700;
        color: var(--crm-texto-titulo);
      }
      .cabecera__nombre {
        margin: var(--crm-e1) 0 0;
        font-size: 0.875rem;
        color: var(--crm-texto-suave);
        overflow-wrap: anywhere;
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
      .pareja {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 10rem), 1fr));
        gap: var(--crm-e3);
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
        border: 0.0625rem solid var(--crm-borde);
        border-radius: var(--crm-radio-s);
      }
      .campo__ayuda,
      .nota {
        margin: 0;
        font-size: 0.75rem;
        line-height: 1.4;
        color: var(--crm-texto-tenue);
      }
      .aviso-citas {
        display: flex;
        gap: var(--crm-e2);
        align-items: flex-start;
        margin: 0;
        padding: var(--crm-e3);
        font-size: 0.8125rem;
        line-height: 1.4;
        color: var(--crm-texto);
        background: var(--crm-aviso-fondo, var(--crm-superficie));
        border: 0.0625rem solid var(--crm-aviso);
        border-radius: var(--crm-radio-s);
      }
      .campo__error {
        margin: 0;
        font-size: 0.8125rem;
        color: var(--crm-error);
      }
      .modos {
        display: flex;
        flex-wrap: wrap;
        gap: var(--crm-e2) var(--crm-e4);
      }
      .modo {
        display: inline-flex;
        align-items: center;
        gap: var(--crm-e2);
        font-size: 0.875rem;
        color: var(--crm-texto);
        cursor: pointer;
      }
      .modo input {
        margin: 0;
        accent-color: var(--crm-acento);
      }
      /* El panel ocupa todo el alto: el contenido crece y los botones quedan abajo. */
      :host mat-dialog-content.crm-scroll {
        flex: 1 1 auto;
        max-height: none;
      }
      .acciones {
        gap: var(--crm-e2);
        padding: var(--crm-e3) var(--crm-e5) var(--crm-e4);
      }
    `,
  ],
})
export class BloqueoProfesionalComponent {
  readonly datos = inject<DatosBloqueoProfesional>(MAT_DIALOG_DATA);
  private referencia = inject(MatDialogRef<BloqueoProfesionalComponent, BloqueoProfesional | undefined>);
  private agenda = inject(AgendaService);
  private notificador = inject(NotificadorService);

  readonly tipos = (Object.keys(NOMBRE_TIPO_BLOQUEO) as TipoBloqueoProfesional[]).map(valor => ({ valor, nombre: NOMBRE_TIPO_BLOQUEO[valor] }));
  readonly dias = DIAS_BLOQUEO;
  readonly maxMotivo = MAX_MOTIVO_BLOQUEO;

  readonly tipo = signal<TipoBloqueoProfesional>('vacaciones');
  readonly modo = signal<'fechas' | 'semanal'>('fechas');
  readonly desdeFecha = signal(hoyNegocio());
  readonly hastaFecha = signal(hoyNegocio());
  readonly todoElDia = signal(true);
  readonly desdeHora = signal('12:00');
  readonly hastaHora = signal('13:00');
  readonly diaSemana = signal(1);
  readonly motivo = signal('');
  readonly guardando = signal(false);
  readonly intento = signal(false);
  /** Las citas que caerían en el bloqueo (antes de guardar); `null` mientras no se sabe. */
  readonly afectadas = signal<CitasAfectadasBloqueo | null>(null);
  /** El bloqueo ya guardado: el panel pasa a sus citas. */
  readonly creado = signal<BloqueoProfesional | null>(null);
  readonly citasDelBloqueo = signal<CitasAfectadasBloqueo | null>(null);

  readonly resultado = computed(() =>
    peticionBloqueo({
      profesionalId: this.datos.profesionalId,
      tipo: this.tipo(),
      motivo: this.motivo(),
      modo: this.modo(),
      desdeFecha: this.desdeFecha(),
      hastaFecha: this.hastaFecha(),
      todoElDia: this.todoElDia(),
      desdeHora: this.desdeHora(),
      hastaHora: this.hastaHora(),
      diaSemana: this.diaSemana(),
    }),
  );

  constructor() {
    // Mientras se eligen las fechas, cuántas citas caen en ellas. Sin red mientras el bloqueo no está completo.
    toObservable(this.resultado)
      .pipe(
        debounceTime(350),
        distinctUntilChanged((a, b) => JSON.stringify(a) === JSON.stringify(b)),
        switchMap(r => ('error' in r ? of(null) : this.agenda.citasAfectadas(r.peticion).pipe(catchError(() => of(null))))),
        takeUntilDestroyed(),
      )
      .subscribe(a => this.afectadas.set(a));
  }

  /** El almuerzo se repite cada semana; lo demás suele ser de unas fechas. Se puede cambiar después. */
  elegirTipo(valor: string): void {
    const tipo = valor as TipoBloqueoProfesional;
    this.tipo.set(tipo);
    this.modo.set(tipo === 'almuerzo' ? 'semanal' : 'fechas');
  }

  guardar(): void {
    this.intento.set(true);
    const r = this.resultado();
    if ('error' in r || this.guardando()) return;
    this.guardando.set(true);
    const peticion = r.peticion;
    this.agenda.crearBloqueo(peticion).subscribe({
      next: bloqueo => {
        this.notificador.exito('Agenda bloqueada.');
        // Con citas en ese tiempo, el panel sigue abierto con ellas; sin citas, se cierra.
        this.agenda
          .citasAfectadas(peticion)
          .pipe(catchError(() => of(null)))
          .subscribe(lista => {
            this.guardando.set(false);
            if (lista && lista.total > 0) {
              this.citasDelBloqueo.set(lista);
              this.creado.set(bloqueo);
            } else this.referencia.close(bloqueo);
          });
      },
      error: (error: unknown) => {
        this.guardando.set(false);
        this.notificador.error(error, 'No pudimos bloquear la agenda.');
      },
    });
  }

  cerrar(): void {
    this.referencia.close(this.creado() ?? undefined);
  }
}
