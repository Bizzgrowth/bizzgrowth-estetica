import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { RouterLink } from '@angular/router';
import {
  LIMITES_AGENDA_IA,
  abonoParaCitaAgendaIa,
  pesosAgendaIa,
  type CambioAjustesAgendaIa,
  type TipoAbonoAgendaIa,
  type VistaAjustesAgendaIa,
} from '@bizzgrowth-crm/contratos';
import { BadgeEstadoComponent } from '../../../core/shared/components/badge-estado/badge-estado.component';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { AgendaIaService } from './agenda-ia.service';

/** Lo que se edita de la regla del abono. */
export interface BorradorAbono {
  abonoActivo: boolean;
  abonoDias: number;
  abonoTipo: TipoAbonoAgendaIa;
  abonoValor: number;
}

/**
 * La frase «Cuando… entonces…» de la regla, con un ejemplo real: hoy y una cita a N + 1 días. Función pura para probarla
 * sin el componente. `precio`: el de la asesoría, para el porcentaje.
 */
export function ejemploAbono(b: BorradorAbono, precio: number | null): string {
  if (!b.abonoActivo) return 'Apagada: la IA no pide abono y las citas siguen como hoy.';
  const monto = abonoParaCitaAgendaIa(b, b.abonoDias + 1, precio);
  const dias = b.abonoDias === 1 ? 'más de 1 día' : `más de ${b.abonoDias} días`;
  if (!monto) {
    return b.abonoTipo === 'porcentaje' && !precio
      ? 'Falta el precio de la asesoría para calcular el porcentaje: mientras no esté, la IA no pide abono.'
      : 'Pon el valor del abono.';
  }
  return `Cuando un cliente aparta una asesoría para dentro de ${dias}, la IA le pide un abono de ${pesosAgendaIa(monto)} y la cita queda por confirmar hasta que alguien valide el pago en Pagos. Para una cita más cercana, no pide nada.`;
}

/** El valor de la regla, o por qué no se puede guardar así. Función pura. */
export function errorAbono(b: BorradorAbono): string | null {
  const L = LIMITES_AGENDA_IA;
  if (!Number.isInteger(b.abonoDias) || b.abonoDias < L.abonoDias.min || b.abonoDias > L.abonoDias.max) return `Los días van de ${L.abonoDias.min} a ${L.abonoDias.max}.`;
  if (!b.abonoActivo) return null;
  if (b.abonoTipo === 'porcentaje' && (!Number.isInteger(b.abonoValor) || b.abonoValor < 1 || b.abonoValor > 100)) return 'El porcentaje va de 1 a 100.';
  if (b.abonoTipo === 'monto' && (!Number.isInteger(b.abonoValor) || b.abonoValor < L.abonoMonto.min || b.abonoValor > L.abonoMonto.max)) {
    return `El monto va de ${pesosAgendaIa(L.abonoMonto.min)} a ${pesosAgendaIa(L.abonoMonto.max)}.`;
  }
  return null;
}

/**
 * «Pedir abono para la asesoría si la cita es a más de N días», en «Lo que agenda la IA › Reglas y cupos». Apagada por
 * defecto. El negocio elige los días y el abono (monto fijo en pesos o porcentaje del precio de la asesoría), ve el
 * valor que resulta hoy y un ejemplo, y guarda. El texto que dice la IA está en Inteligencia artificial › Mensajes fijos.
 */
@Component({
  selector: 'app-regla-abono',
  standalone: true,
  imports: [MatButtonModule, MatSlideToggleModule, RouterLink, BadgeEstadoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="abono" data-regla-abono>
      <div class="abono__cabecera">
        <div class="abono__texto">
          <h3 class="abono__titulo" id="ia-abono-titulo">Pedir abono para la asesoría</h3>
          <p class="abono__ayuda">Para citas lejanas, la IA pide un abono antes de confirmar. Así no se pierden cupos de clientes que no llegan.</p>
        </div>
        <div class="abono__control">
          <app-badge-estado [tonoBadge]="b().abonoActivo ? 'exito' : 'neutro'" [etiqueta]="b().abonoActivo ? 'Encendida' : 'Apagada'" />
          @if (puedeAdministrar()) {
            <mat-slide-toggle [checked]="b().abonoActivo" aria-labelledby="ia-abono-titulo" data-abono-activo (change)="cambiar({ abonoActivo: $event.checked })" />
          }
        </div>
      </div>

      <div class="abono__campos">
        <div class="campo">
          <label class="campo__etiqueta" for="ia-abono-dias">Si la cita es a más de (días)</label>
          <input id="ia-abono-dias" type="number" data-abono-dias [min]="limites.abonoDias.min" [max]="limites.abonoDias.max" [value]="b().abonoDias"
            [disabled]="!puedeAdministrar()" (input)="cambiar({ abonoDias: numero($event) })" />
        </div>
        <fieldset class="campo campo--grupo">
          <legend class="campo__etiqueta">Abono</legend>
          <div class="abono__tipos">
            <label class="opcion"><input type="radio" name="abono-tipo" data-abono-tipo="monto" [checked]="b().abonoTipo === 'monto'" [disabled]="!puedeAdministrar()" (change)="cambiar({ abonoTipo: 'monto' })" /> Monto en pesos</label>
            <label class="opcion"><input type="radio" name="abono-tipo" data-abono-tipo="porcentaje" [checked]="b().abonoTipo === 'porcentaje'" [disabled]="!puedeAdministrar()" (change)="cambiar({ abonoTipo: 'porcentaje' })" /> % de la asesoría</label>
          </div>
        </fieldset>
        <div class="campo">
          <label class="campo__etiqueta" for="ia-abono-valor">{{ b().abonoTipo === 'monto' ? 'Monto (pesos)' : 'Porcentaje (%)' }}</label>
          <input id="ia-abono-valor" type="number" data-abono-valor [min]="b().abonoTipo === 'monto' ? limites.abonoMonto.min : 1" [max]="b().abonoTipo === 'monto' ? limites.abonoMonto.max : 100"
            [step]="b().abonoTipo === 'monto' ? 1000 : 1" [value]="b().abonoValor || ''" [disabled]="!puedeAdministrar()" (input)="cambiar({ abonoValor: numero($event) })" />
          @if (b().abonoTipo === 'porcentaje') {
            <small class="campo__ayuda" data-abono-hoy>
              @if (precio(); as p) {
                Asesoría: {{ pesos(p) }}.@if (montoHoy(); as m) { Hoy serían {{ pesos(m) }}.}
              } @else {
                Sin precio de la asesoría. <a routerLink="/panel/ia/asesoria">Ponlo en «Asesoría»</a>.
              }
            </small>
          }
        </div>
      </div>

      <p class="abono__ejemplo" data-abono-ejemplo>{{ ejemplo() }}</p>
      <p class="abono__nota">Lo que dice la IA al pedirlo se cambia en <a routerLink="/panel/ia/mensajes-fijos">Inteligencia artificial › Mensajes fijos</a> («Pedir el abono»).</p>
      @if (error(); as e) {
        <p class="abono__error" role="alert" data-abono-error>{{ e }}</p>
      }
      @if (puedeAdministrar()) {
        <div class="abono__acciones">
          <button matButton type="button" data-abono-descartar [disabled]="guardando() || !hayCambios()" (click)="descartar()">Descartar</button>
          <button matButton="filled" type="button" data-abono-guardar [disabled]="guardando() || !hayCambios() || !!error()" (click)="guardar()">
            {{ guardando() ? 'Guardando…' : 'Guardar' }}
          </button>
        </div>
      }
    </div>
  `,
  styles: [
    `
      :host { display: block; }
      .abono {
        display: grid;
        gap: var(--crm-e3);
        margin-top: var(--crm-e4);
        padding-top: var(--crm-e4);
        border-top: 0.0625rem solid var(--crm-borde-suave);
      }
      .abono__cabecera { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: var(--crm-e3) var(--crm-e4); }
      .abono__texto { flex: 1 1 20rem; min-width: 0; }
      .abono__titulo { margin: 0; font-size: 1rem; font-weight: 600; }
      .abono__ayuda, .abono__nota { margin: var(--crm-e1) 0 0; font-size: 0.875rem; line-height: 1.5; color: var(--crm-texto-suave); }
      .abono__control { display: flex; align-items: center; gap: var(--crm-e3); }
      .abono__campos { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr)); gap: var(--crm-e3) var(--crm-e4); align-items: start; }
      .campo { display: grid; gap: var(--crm-e1); min-width: 0; margin: 0; padding: 0; border: 0; }
      .campo__etiqueta { padding: 0; font-size: 0.8125rem; font-weight: 600; color: var(--crm-texto); }
      .campo input[type='number'] {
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
      .campo__ayuda { font-size: 0.75rem; line-height: 1.4; color: var(--crm-texto-tenue); }
      .abono__tipos { display: flex; flex-wrap: wrap; gap: var(--crm-e2) var(--crm-e4); padding-top: var(--crm-e2); }
      .opcion { display: inline-flex; align-items: center; gap: var(--crm-e2); font-size: 0.875rem; cursor: pointer; }
      .opcion input { margin: 0; accent-color: var(--crm-acento); }
      .abono__ejemplo {
        margin: 0;
        padding: var(--crm-e3);
        font-size: 0.875rem;
        line-height: 1.5;
        color: var(--crm-texto);
        background: var(--crm-acento-suave);
        border-radius: var(--crm-radio-m);
      }
      .abono__error { margin: 0; font-size: 0.8125rem; color: var(--crm-error); }
      .abono__acciones { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--crm-e2); }
    `,
  ],
})
export class ReglaAbonoComponent {
  readonly vista = input.required<VistaAjustesAgendaIa>();
  readonly puedeAdministrar = input(false);
  /** La vista nueva, después de guardar. */
  readonly guardado = output<VistaAjustesAgendaIa>();

  private servicio = inject(AgendaIaService);
  private notificador = inject(NotificadorService);

  readonly limites = LIMITES_AGENDA_IA;
  private readonly cambios = signal<Partial<BorradorAbono>>({});
  readonly guardando = signal(false);

  private readonly guardada = computed<BorradorAbono>(() => {
    const a = this.vista().ajustes;
    return { abonoActivo: a.abonoActivo === true, abonoDias: a.abonoDias ?? 2, abonoTipo: a.abonoTipo ?? 'monto', abonoValor: a.abonoValor ?? 0 };
  });
  readonly b = computed<BorradorAbono>(() => ({ ...this.guardada(), ...this.cambios() }));
  readonly precio = computed(() => this.vista().precioAsesoriaCop ?? null);
  readonly montoHoy = computed(() => abonoParaCitaAgendaIa({ ...this.b(), abonoActivo: true }, this.b().abonoDias + 1, this.precio()));
  readonly ejemplo = computed(() => ejemploAbono(this.b(), this.precio()));
  readonly error = computed(() => errorAbono(this.b()));
  readonly hayCambios = computed(() => {
    const g = this.guardada();
    const b = this.b();
    return (Object.keys(b) as (keyof BorradorAbono)[]).some(k => b[k] !== g[k]);
  });

  constructor() {
    // Una vista nueva (guardada aquí o en otro lado) deja el borrador en lo guardado.
    effect(() => {
      this.vista();
      this.cambios.set({});
    });
  }

  pesos(valor: number): string {
    return pesosAgendaIa(valor);
  }

  numero(evento: Event): number {
    const valor = Number((evento.target as HTMLInputElement).value);
    return Number.isFinite(valor) ? Math.round(valor) : 0;
  }

  cambiar(parcial: Partial<BorradorAbono>): void {
    this.cambios.update(c => ({ ...c, ...parcial }));
  }

  descartar(): void {
    this.cambios.set({});
  }

  guardar(): void {
    if (!this.puedeAdministrar() || this.guardando() || !this.hayCambios() || this.error()) return;
    const b = this.b();
    const cambio: CambioAjustesAgendaIa = { abonoActivo: b.abonoActivo, abonoDias: b.abonoDias, abonoTipo: b.abonoTipo, abonoValor: b.abonoValor };
    this.guardando.set(true);
    this.servicio.cambiarAjustes(cambio).subscribe({
      next: vista => {
        this.guardando.set(false);
        this.notificador.exito(b.abonoActivo ? 'La IA pedirá el abono en las citas lejanas.' : 'La IA ya no pide abono.');
        this.guardado.emit(vista);
      },
      error: (error: unknown) => {
        this.guardando.set(false);
        this.notificador.error(error, 'No pudimos guardar la regla del abono.');
      },
    });
  }
}
