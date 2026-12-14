import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { SELECTOR_CRM } from './index';
import {
  botonDelSelector,
  elegirOpcion,
  opcionesDelSelector,
  textoDelSelector,
  valorDelSelector,
} from './selector.testing';

@Component({
  imports: [FormsModule, ReactiveFormsModule, ...SELECTOR_CRM],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <label for="ciudad">Ciudad</label>
    <app-selector id="ciudad" data-ciudad [(ngModel)]="ciudad" (cambio)="cambios.push($event)">
      <app-opcion value="">Todas</app-opcion>
      @for (c of ciudades(); track c) {
        <app-opcion [value]="c">{{ c }}</app-opcion>
      }
      <app-opcion value="x" disabled>Cerrada</app-opcion>
    </app-selector>

    <div class="campo__caja" style="width: 20rem">
      <app-selector data-numero [formControl]="numero" placeholder="Elige uno">
        <app-opcion [valor]="1">Uno</app-opcion>
        <app-opcion [valor]="2">Dos</app-opcion>
      </app-selector>
    </div>

    <app-selector data-largo aria-label="Largo" [valor]="largo()" (cambio)="largo.set($any($event))">
      @for (n of muchos; track n) {
        <app-opcion [value]="n">Opción {{ n }}</app-opcion>
      }
    </app-selector>
  `,
})
class Anfitrion {
  ciudad: string | null = null;
  cambios: unknown[] = [];
  readonly ciudades = signal(['Medellín', 'el negocio', 'Cali']);
  readonly numero = new FormControl<number | null>(null, Validators.required);
  readonly largo = signal('3');
  readonly muchos = Array.from({ length: 12 }, (_, i) => String(i + 1));
}

describe('SelectorComponent', () => {
  let fixture: ComponentFixture<Anfitrion>;
  let raiz: HTMLElement;

  beforeEach(async () => {
    fixture = TestBed.createComponent(Anfitrion);
    raiz = fixture.nativeElement;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  });

  afterEach(() => fixture.destroy());

  it('el label apunta al botón, que es un combobox con el id', () => {
    const boton = raiz.querySelector<HTMLButtonElement>('#ciudad');
    expect(boton?.classList).toContain('selector__disparador');
    expect(boton?.getAttribute('role')).toBe('combobox');
    expect(raiz.querySelectorAll('#ciudad').length).toBe(1);
  });

  it('un valor vacío del formulario muestra la opción vacía', () => {
    expect(textoDelSelector(raiz, '[data-ciudad]')).toBe('Todas');
    expect(valorDelSelector(raiz, '[data-ciudad]')).toBe('');
  });

  it('elegir actualiza ngModel y emite cambio una vez', async () => {
    elegirOpcion(raiz, '[data-ciudad]', 'Cali');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.componentInstance.ciudad).toBe('Cali');
    expect(fixture.componentInstance.cambios).toEqual(['Cali']);
    expect(textoDelSelector(raiz, '[data-ciudad]')).toBe('Cali');
    // Elegir la misma no vuelve a emitir.
    elegirOpcion(raiz, '[data-ciudad]', 'Cali');
    expect(fixture.componentInstance.cambios.length).toBe(1);
  });

  it('una opción deshabilitada no se elige', () => {
    elegirOpcion(raiz, '[data-ciudad]', 'x');
    fixture.detectChanges();
    expect(fixture.componentInstance.ciudad).toBeNull();
    expect(opcionesDelSelector(raiz, '[data-ciudad]').at(-1)).toEqual({ valor: 'x', texto: 'Cerrada', deshabilitada: true });
  });

  it('con formularios reactivos conserva el tipo del valor y se deshabilita', () => {
    expect(textoDelSelector(raiz, '[data-numero]')).toBe('Elige uno');
    elegirOpcion(raiz, '[data-numero]', '2');
    fixture.detectChanges();
    expect(fixture.componentInstance.numero.value).toBe(2);

    fixture.componentInstance.numero.disable();
    fixture.detectChanges();
    expect(botonDelSelector(raiz, '[data-numero]').disabled).toBeTrue();
  });

  it('marca el error cuando el control es inválido y ya se tocó', () => {
    const host = raiz.querySelector<HTMLElement>('[data-numero]')!;
    expect(host.classList).not.toContain('selector--error');
    fixture.componentInstance.numero.markAsTouched();
    fixture.detectChanges();
    expect(host.classList).toContain('selector--error');
    expect(botonDelSelector(host).getAttribute('aria-invalid')).toBe('true');
  });

  it('dentro de una caja toma el ancho de la caja', async () => {
    const host = raiz.querySelector<HTMLElement>('[data-numero]')!;
    expect(host.classList).toContain('selector--en-caja');
    botonDelSelector(host).click();
    fixture.detectChanges();
    const capa = host.querySelector<HTMLElement>('.selector__capa')!;
    const caja = raiz.querySelector<HTMLElement>('.campo__caja')!;
    expect(capa.getBoundingClientRect().width).toBeGreaterThanOrEqual(caja.getBoundingClientRect().width - 1);
  });

  it('teclado: flechas, Intro y Escape', () => {
    const boton = botonDelSelector(raiz, '[data-ciudad]');
    const tecla = (key: string) => boton.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    tecla('ArrowDown');
    fixture.detectChanges();
    expect(boton.getAttribute('aria-expanded')).toBe('true');
    tecla('ArrowDown');
    fixture.detectChanges();
    const activa = boton.getAttribute('aria-activedescendant');
    expect(raiz.querySelector(`#${activa}`)?.textContent?.trim()).toBe('Medellín');
    tecla('Enter');
    fixture.detectChanges();
    expect(boton.getAttribute('aria-expanded')).toBe('false');
    expect(fixture.componentInstance.cambios).toEqual(['Medellín']);
    tecla('ArrowDown');
    tecla('Escape');
    fixture.detectChanges();
    expect(boton.getAttribute('aria-expanded')).toBe('false');
  });

  it('con más de 8 opciones aparece el buscador y filtra sin tildes', () => {
    const host = raiz.querySelector<HTMLElement>('[data-largo]')!;
    expect(textoDelSelector(host)).toBe('Opción 3');
    botonDelSelector(host).click();
    fixture.detectChanges();
    const buscador = host.querySelector<HTMLInputElement>('.selector__buscar-campo')!;
    expect(host.querySelector('.selector__buscar')?.hasAttribute('hidden')).toBeFalse();
    buscador.value = 'opcion 1';
    buscador.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    const visibles = Array.from(host.querySelectorAll<HTMLElement>('app-opcion')).filter((o) => !o.hidden);
    expect(visibles.map((o) => o.textContent?.trim())).toEqual(['Opción 1', 'Opción 10', 'Opción 11', 'Opción 12']);
    buscador.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    fixture.detectChanges();
    expect(fixture.componentInstance.largo()).toBe('1');
  });

  it('las opciones que llegan después se ven en el campo', async () => {
    fixture.componentInstance.ciudad = 'Pasto';
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.componentInstance.ciudades.set(['Pasto']);
    fixture.detectChanges();
    expect(textoDelSelector(raiz, '[data-ciudad]')).toBe('Pasto');
  });
});
