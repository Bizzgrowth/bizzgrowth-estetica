import { FocusMonitor } from '@angular/cdk/a11y';
import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { AyudaComponent } from './ayuda.component';

/**
 * Ayuda contextual: el «i» abre el texto al enfocarlo con el teclado y al
 * tocarlo o hacer clic, Escape lo cierra y el botón se nombra «Más información
 * sobre …». El texto va asociado con `aria-describedby` (lo pone `matTooltip`).
 */

const TEXTO = 'Es el tiempo para dar la primera respuesta a un lead.';

@Component({
  standalone: true,
  imports: [AyudaComponent],
  // Como se usa en el panel: al lado de la etiqueta del campo, no dentro.
  template: `
    <div><label for="plazo">Plazo</label><app-ayuda tema="el plazo de respuesta" [texto]="texto" /></div>
    <input id="plazo" />
  `,
})
class AnfitrionComponent {
  texto = TEXTO;
}

/** `matTooltip.show(0)` abre en el siguiente turno del reloj. */
const esperar = () => new Promise(resolver => setTimeout(resolver, 20));

describe('AyudaComponent', () => {
  let fixture: ComponentFixture<AnfitrionComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AnfitrionComponent],
      providers: [provideNoopAnimations()],
    }).compileComponents();
    fixture = TestBed.createComponent(AnfitrionComponent);
    fixture.detectChanges();
    await fixture.whenStable();
  });

  const boton = () => (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[data-ayuda]')!;
  const ayuda = () => fixture.debugElement.query(By.directive(AyudaComponent)).componentInstance as AyudaComponent;
  const textoEnPantalla = () => document.querySelector('.mat-mdc-tooltip')?.textContent?.trim() ?? '';

  afterEach(async () => {
    // Cierra lo que haya quedado abierto para no ensuciar la prueba siguiente.
    if (ayuda().visible()) {
      boton().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await esperar();
    }
  });

  it('es un botón con «Más información sobre …» y sin texto visible propio', () => {
    expect(boton().getAttribute('type')).toBe('button');
    expect(boton().getAttribute('aria-label')).toBe('Más información sobre el plazo de respuesta');
    expect(boton().textContent?.trim()).toBe('');
    // La etiqueta del campo no cambia de texto.
    expect((fixture.nativeElement as HTMLElement).querySelector('label')?.textContent?.trim()).toBe('Plazo');
  });

  it('asocia el texto al botón con aria-describedby', async () => {
    await esperar();
    const id = boton().getAttribute('aria-describedby');
    expect(id).withContext('sin aria-describedby').toBeTruthy();
    const descripciones = (id ?? '').split(/\s+/).map(i => document.getElementById(i)?.textContent ?? '');
    expect(descripciones).toContain(TEXTO);
  });

  it('muestra el texto al enfocar con el teclado', async () => {
    TestBed.inject(FocusMonitor).focusVia(boton(), 'keyboard');
    await esperar();
    fixture.detectChanges();
    expect(ayuda().visible()).toBeTrue();
    expect(textoEnPantalla()).toBe(TEXTO);
  });

  it('muestra el texto al hacer clic o tocar, y un segundo toque lo cierra', async () => {
    boton().click();
    await esperar();
    fixture.detectChanges();
    expect(ayuda().visible()).toBeTrue();
    expect(textoEnPantalla()).toBe(TEXTO);

    // Segundo toque (no es mouse): cierra.
    boton().click();
    await esperar();
    expect(ayuda().visible()).toBeFalse();
  });

  it('Escape lo cierra', async () => {
    boton().click();
    await esperar();
    expect(ayuda().visible()).toBeTrue();

    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });
    boton().dispatchEvent(escape);
    await esperar();
    expect(ayuda().visible()).toBeFalse();
  });

  it('el estado propio sigue el hover del mouse (lo abre matTooltip por su cuenta)', () => {
    boton().dispatchEvent(new MouseEvent('mouseenter'));
    expect(ayuda().visible()).toBeTrue();
    boton().dispatchEvent(new MouseEvent('mouseleave'));
    expect(ayuda().visible()).toBeFalse();
  });

  it('tocar fuera lo cierra', async () => {
    boton().click();
    await esperar();
    expect(ayuda().visible()).toBeTrue();

    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await esperar();
    expect(ayuda().visible()).toBeFalse();
  });
});
