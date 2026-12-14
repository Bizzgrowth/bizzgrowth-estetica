import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { NOTA_CITA_DEJADA_EN_BLOQUEO, type AccionCitaEnBloqueo, type CitaAfectadaBloqueo, type DecisionCitaEnBloqueo } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';
import { AgendaService } from '../../../core/shared/services/agenda.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { fechaNegocio, horaNegocio, desfaseNegocio } from '../../../core/shared/utilidades/formato';

/** Lo que se va eligiendo para una cita, y si ya se aplicó. */
interface Eleccion {
  accion: AccionCitaEnBloqueo;
  profesionalId: string;
  fecha: string;
  hora: string;
  avisar: boolean;
  estado: 'pendiente' | 'aplicando' | 'hecha';
  resultado: string | null;
}

/** AAAA-MM-DD y HH:MM de un instante, en hora del negocio (UTC−5 todo el año). */
function partesNegocio(iso: string): { fecha: string; hora: string } {
  const local = new Date(Date.parse(iso) - 5 * 3_600_000).toISOString();
  return { fecha: local.slice(0, 10), hora: local.slice(11, 16) };
}

/**
 * La nueva hora de una cita movida, con su misma duración. Función pura para probarla sin el componente. `null` si la
 * fecha o la hora no están completas.
 */
export function tramoMovido(cita: Pick<CitaAfectadaBloqueo, 'inicio' | 'fin'>, fecha: string, hora: string): { inicio: string; fin: string } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(hora)) return null;
  const inicio = Date.parse(`${fecha}T${hora}:00${desfaseNegocio(fecha, hora)}`);
  if (Number.isNaN(inicio)) return null;
  const duracion = Date.parse(cita.fin) - Date.parse(cita.inicio);
  return { inicio: new Date(inicio).toISOString(), fin: new Date(inicio + duracion).toISOString() };
}

/**
 * Lo que se manda para una cita, o por qué todavía no se puede. Función pura para probarla sin el componente.
 */
export function decisionDe(cita: CitaAfectadaBloqueo, e: Pick<Eleccion, 'accion' | 'profesionalId' | 'fecha' | 'hora' | 'avisar'>): { decision: DecisionCitaEnBloqueo } | { error: string } {
  const avisarCliente = e.avisar && cita.avisoCliente.posible;
  if (e.accion === 'dejar') return { decision: { accion: 'dejar' } };
  if (e.accion === 'otro_profesional') {
    if (!e.profesionalId) return { error: 'Elige a quién pasarla.' };
    return { decision: { accion: 'otro_profesional', profesionalId: e.profesionalId, avisarCliente } };
  }
  const tramo = tramoMovido(cita, e.fecha, e.hora);
  if (!tramo) return { error: 'Elige el día y la hora nuevos.' };
  if (Date.parse(tramo.inicio) <= Date.now()) return { error: 'Esa hora ya pasó.' };
  return { decision: { accion: 'otro_horario', inicio: tramo.inicio, fin: tramo.fin, avisarCliente } };
}

/**
 * Las citas que caen en el bloqueo recién creado, una por una: pasarla a otro profesional que hace ese servicio y
 * está libre a esa hora, moverla a otra hora, o dejarla marcada para revisarla. Vive dentro del panel de «Bloquear
 * agenda»: no abre otra pantalla. Cada cita se aplica por separado y queda en la auditoría.
 */
@Component({
  selector: 'app-citas-en-bloqueo',
  standalone: true,
  imports: [MatButtonModule, IconoComponent, SELECTOR_CRM],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="citas" aria-labelledby="citas-bloqueo-titulo" data-citas-en-bloqueo>
      <h3 id="citas-bloqueo-titulo" class="citas__titulo">{{ titulo() }}</h3>
      <p class="citas__ayuda">Elige qué hacer con cada una y pulsa «Aplicar». Las que no toques se quedan como están.</p>
      <ol class="citas__lista">
        @for (c of citas(); track c.citaId; let i = $index) {
          @let e = elecciones()[i]!;
          <li class="cita" [class.cita--hecha]="e.estado === 'hecha'" [attr.data-cita]="c.citaId">
            <div class="cita__cabecera">
              <span class="cita__cuando">{{ cuando(c) }}</span>
              <span class="cita__quien">{{ c.clienteNombre ?? 'Cliente' }}</span>
              @if (c.motivo) {
                <span class="cita__motivo">{{ c.motivo }}</span>
              }
            </div>

            @if (e.estado === 'hecha') {
              <p class="cita__resultado" role="status" data-resultado>
                <app-icono nombre="exito" [tamanoIcono]="16" /> {{ e.resultado }}
              </p>
            } @else {
              <fieldset class="cita__opciones" [disabled]="e.estado === 'aplicando'">
                <legend class="visualmente-oculto">Qué hacer con esta cita</legend>
                <label class="opcion" [class.opcion--apagada]="!c.alternativas.length">
                  <input type="radio" [name]="'accion-' + c.citaId" value="otro_profesional" data-accion="otro_profesional"
                    [checked]="e.accion === 'otro_profesional'" [disabled]="!c.alternativas.length"
                    (change)="cambiar(i, { accion: 'otro_profesional' })" />
                  Pasarla a otro profesional
                </label>
                @if (e.accion === 'otro_profesional' && c.alternativas.length) {
                  <div class="opcion__detalle">
                    <app-selector class="control" [valor]="e.profesionalId" (cambio)="cambiar(i, { profesionalId: $event })" data-alternativa
                      [attr.aria-label]="'A quién pasar la cita de ' + cuando(c)">
                      @for (a of c.alternativas; track a.profesionalId) {
                        <app-opcion [value]="a.profesionalId">{{ a.nombre }}</app-opcion>
                      }
                    </app-selector>
                    <small class="nota">{{ razon(c) }}</small>
                  </div>
                } @else if (!c.alternativas.length) {
                  <small class="nota nota--sangria" data-sin-alternativas>{{ sinAlternativas(c) }}</small>
                }

                <label class="opcion">
                  <input type="radio" [name]="'accion-' + c.citaId" value="otro_horario" data-accion="otro_horario"
                    [checked]="e.accion === 'otro_horario'" (change)="cambiar(i, { accion: 'otro_horario' })" />
                  Moverla a otro horario
                </label>
                @if (e.accion === 'otro_horario') {
                  <div class="opcion__detalle pareja">
                    <input class="control" type="date" [value]="e.fecha" (change)="cambiar(i, { fecha: $any($event.target).value })"
                      [attr.aria-label]="'Nuevo día de la cita de ' + cuando(c)" data-nueva-fecha />
                    <input class="control" type="time" [value]="e.hora" (change)="cambiar(i, { hora: $any($event.target).value })"
                      [attr.aria-label]="'Nueva hora de la cita de ' + cuando(c)" data-nueva-hora />
                  </div>
                }

                <label class="opcion">
                  <input type="radio" [name]="'accion-' + c.citaId" value="dejar" data-accion="dejar"
                    [checked]="e.accion === 'dejar'" (change)="cambiar(i, { accion: 'dejar' })" />
                  Dejarla y revisarla después
                </label>

                @if (e.accion !== 'dejar') {
                  <label class="opcion opcion--casilla" [class.opcion--apagada]="!c.avisoCliente.posible">
                    <input type="checkbox" data-avisar [checked]="e.avisar && c.avisoCliente.posible" [disabled]="!c.avisoCliente.posible"
                      (change)="cambiar(i, { avisar: $any($event.target).checked })" />
                    Avisarle al cliente por WhatsApp
                  </label>
                  @if (!c.avisoCliente.posible) {
                    <small class="nota nota--sangria" data-aviso-no-posible>{{ c.avisoCliente.motivo }}</small>
                  }
                }
              </fieldset>

              <p class="cita__vista-previa" data-vista-previa>{{ vistaPrevia(c, e) }}</p>
              <div class="cita__acciones">
                <button matButton="filled" type="button" data-aplicar [disabled]="e.estado === 'aplicando'" (click)="aplicar(i)">
                  {{ e.estado === 'aplicando' ? 'Aplicando…' : 'Aplicar' }}
                </button>
              </div>
            }
          </li>
        }
      </ol>
    </section>
  `,
  styles: [
    `
      :host { display: block; min-width: 0; }
      .citas { display: grid; gap: var(--crm-e3); }
      .citas__titulo { margin: 0; font-size: 1rem; font-weight: 700; color: var(--crm-texto-titulo); }
      .citas__ayuda { margin: 0; font-size: 0.8125rem; line-height: 1.4; color: var(--crm-texto-suave); }
      .citas__lista { display: grid; gap: var(--crm-e3); margin: 0; padding: 0; list-style: none; }
      .cita {
        display: grid;
        gap: var(--crm-e2);
        padding: var(--crm-e3);
        border: 0.0625rem solid var(--crm-borde);
        border-radius: var(--crm-radio-m);
        background: var(--crm-superficie);
        min-width: 0;
      }
      .cita--hecha { background: var(--crm-superficie-tenue); }
      .cita__cabecera { display: flex; flex-wrap: wrap; gap: var(--crm-e1) var(--crm-e3); align-items: baseline; min-width: 0; }
      .cita__cuando { font-weight: 700; font-size: 0.875rem; color: var(--crm-texto); }
      .cita__quien { font-size: 0.875rem; color: var(--crm-texto); overflow-wrap: anywhere; }
      .cita__motivo { flex-basis: 100%; font-size: 0.8125rem; color: var(--crm-texto-suave); overflow-wrap: anywhere; }
      .cita__opciones { display: grid; gap: var(--crm-e2); margin: 0; padding: 0; border: 0; min-width: 0; }
      .opcion { display: inline-flex; align-items: center; gap: var(--crm-e2); font-size: 0.875rem; color: var(--crm-texto); cursor: pointer; }
      .opcion input { margin: 0; accent-color: var(--crm-acento); }
      .opcion--apagada { color: var(--crm-texto-tenue); cursor: default; }
      .opcion--casilla { margin-top: var(--crm-e1); }
      .opcion__detalle { display: grid; gap: var(--crm-e1); padding-inline-start: 1.5rem; min-width: 0; }
      .pareja { grid-template-columns: repeat(auto-fit, minmax(min(100%, 9rem), 1fr)); gap: var(--crm-e2); }
      .control {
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
      app-selector.control { padding: 0; border: 0; }
      .nota { font-size: 0.75rem; line-height: 1.4; color: var(--crm-texto-tenue); }
      .nota--sangria { padding-inline-start: 1.5rem; }
      .cita__vista-previa {
        margin: 0;
        padding: var(--crm-e2) var(--crm-e3);
        font-size: 0.8125rem;
        line-height: 1.4;
        color: var(--crm-texto);
        background: var(--crm-acento-suave);
        border-radius: var(--crm-radio-s);
      }
      .cita__resultado { display: inline-flex; align-items: center; gap: var(--crm-e2); margin: 0; font-size: 0.875rem; color: var(--crm-exito); }
      .cita__acciones { display: flex; justify-content: flex-end; }
      .visualmente-oculto { position: absolute; inline-size: 0.0625rem; block-size: 0.0625rem; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    `,
  ],
})
export class CitasEnBloqueoComponent {
  readonly citas = input.required<CitaAfectadaBloqueo[]>();
  readonly ausente = input.required<string>();
  private agenda = inject(AgendaService);
  private notificador = inject(NotificadorService);

  private readonly cambios = signal<Record<string, Partial<Eleccion>>>({});

  /** La elección de cada cita: por defecto, pasarla al primero de la lista si hay alguien libre; si no, dejarla. */
  readonly elecciones = computed<Eleccion[]>(() =>
    this.citas().map(c => {
      const base = partesNegocio(c.inicio);
      const inicial: Eleccion = {
        accion: c.alternativas.length ? 'otro_profesional' : 'dejar',
        profesionalId: c.alternativas[0]?.profesionalId ?? '',
        fecha: base.fecha,
        hora: base.hora,
        avisar: c.avisoCliente.posible,
        estado: c.dejada ? 'hecha' : 'pendiente',
        resultado: c.dejada ? 'Ya estaba marcada para revisar.' : null,
      };
      return { ...inicial, ...(this.cambios()[c.citaId] ?? {}) };
    }),
  );

  readonly titulo = computed(() => {
    const n = this.citas().length;
    return n === 1 ? 'Su cita en ese tiempo' : `Sus ${n} citas en ese tiempo`;
  });

  cambiar(indice: number, parcial: Partial<Eleccion>): void {
    const cita = this.citas()[indice];
    if (!cita) return;
    this.cambios.update(todo => ({ ...todo, [cita.citaId]: { ...(todo[cita.citaId] ?? {}), ...parcial } }));
  }

  cuando(c: CitaAfectadaBloqueo): string {
    return `${fechaNegocio(c.inicio)}, ${horaNegocio(c.inicio)}`;
  }

  razon(c: CitaAfectadaBloqueo): string {
    if (c.razonAlternativas === 'servicio' && c.servicio) return `Libres a esa hora y que hacen «${c.servicio}», en el orden de «Quién lo atiende».`;
    if (c.razonAlternativas === 'comparten') return `Libres a esa hora y que hacen lo mismo que ${this.ausente()}.`;
    return 'Libres a esa hora.';
  }

  sinAlternativas(c: CitaAfectadaBloqueo): string {
    return c.servicio ? `Nadie que haga «${c.servicio}» está libre a esa hora.` : 'Nadie más está libre a esa hora.';
  }

  /** «Cuando apliques…»: lo que va a pasar, en una frase. */
  vistaPrevia(c: CitaAfectadaBloqueo, e: Eleccion): string {
    const aviso = e.avisar && c.avisoCliente.posible ? ' y le escribimos al cliente la nueva fecha y hora' : '';
    if (e.accion === 'dejar') return `Cuando apliques, la cita se queda con ${this.ausente()} y en la agenda dice «${NOTA_CITA_DEJADA_EN_BLOQUEO}».`;
    if (e.accion === 'otro_profesional') {
      const quien = c.alternativas.find(a => a.profesionalId === e.profesionalId)?.nombre ?? 'el profesional elegido';
      return `Cuando apliques, la cita pasa a ${quien} el mismo día y a la misma hora${aviso}.`;
    }
    const tramo = tramoMovido(c, e.fecha, e.hora);
    const nueva = tramo ? `${fechaNegocio(tramo.inicio)}, ${horaNegocio(tramo.inicio)}` : 'la nueva hora';
    return `Cuando apliques, la cita pasa a ${nueva} con ${this.ausente()}${aviso}.`;
  }

  aplicar(indice: number): void {
    const cita = this.citas()[indice];
    const e = this.elecciones()[indice];
    if (!cita || !e || e.estado !== 'pendiente') return;
    const r = decisionDe(cita, e);
    if ('error' in r) {
      this.notificador.error(null, r.error);
      return;
    }
    this.cambiar(indice, { estado: 'aplicando' });
    this.agenda.decidirCitaEnBloqueo(cita.citaId, r.decision).subscribe({
      next: hecho => this.cambiar(indice, { estado: 'hecha', resultado: hecho.mensaje }),
      error: (error: unknown) => {
        this.cambiar(indice, { estado: 'pendiente' });
        this.notificador.error(error, 'No pudimos cambiar la cita.');
      },
    });
  }
}
