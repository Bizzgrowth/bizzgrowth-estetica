import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { PestanasModuloComponent, type PestanaModulo } from './pestanas-modulo.component';

const PESTANAS: PestanaModulo[] = [
  { ruta: '/uno', texto: 'Citas', clave: 'uno' },
  { ruta: '/dos', texto: 'Por confirmar', clave: 'dos' },
  { ruta: '/tres', texto: 'Segunda', clave: 'tres' },
  { ruta: '/cuatro', texto: 'Lo que agenda la IA', clave: 'cuatro' },
  { ruta: '/cinco', texto: 'Horario de los profesionales', clave: 'cinco' },
];

@Component({
  standalone: true,
  imports: [PestanasModuloComponent],
  template: `<div [style.width]="ancho"><app-pestanas-modulo titulo="Agenda" [pestanas]="pestanas" /></div>`,
})
class AnfitrionComponent {
  ancho = '20rem';
  pestanas = PESTANAS;
}

/** Secciones de una misma pantalla (Inventario): pestañas sin ruta, la pantalla dice cuál está abierta. */
@Component({
  standalone: true,
  imports: [PestanasModuloComponent],
  template: `<div style="width: 20rem">
    <app-pestanas-modulo titulo="Inventario" [soloPestanas]="true" [pestanas]="pestanas" [activa]="activa" (elegir)="activa = $event" />
  </div>`,
})
class AnfitrionSeccionesComponent {
  activa = 'estado';
  pestanas: PestanaModulo[] = [
    { texto: 'Estado', clave: 'estado', aviso: 3 },
    { texto: 'Arqueo', clave: 'arqueo' },
    { texto: 'Historial', clave: 'historial' },
    { texto: 'Configuración', clave: 'configuracion' },
  ];
}

/** La fila de pestañas de un módulo: cuando no cabe, se nota que se desliza y se recorre con el teclado. */
describe('PestanasModuloComponent', () => {
  let fixture: ComponentFixture<AnfitrionComponent>;

  async function montar(ancho: string): Promise<void> {
    await TestBed.configureTestingModule({ imports: [AnfitrionComponent], providers: [provideRouter([])] }).compileComponents();
    fixture = TestBed.createComponent(AnfitrionComponent);
    fixture.componentInstance.ancho = ancho;
    fixture.detectChanges();
    await esperar();
  }

  async function esperar(ms = 80): Promise<void> {
    await new Promise(r => setTimeout(r, ms));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const q = <T extends HTMLElement>(sel: string): T | null => (fixture.nativeElement as HTMLElement).querySelector<T>(sel);

  it('angosta: el borde con más pestañas se desvanece y lleva una flecha que desliza la fila', async () => {
    await montar('20rem');
    const lista = q('[data-pestanas-modulo]')!;
    expect(lista.scrollWidth).toBeGreaterThan(lista.clientWidth);
    expect(lista.classList).toContain('deslizable--despues');
    expect(lista.style.maskImage || lista.style.getPropertyValue('-webkit-mask-image')).toContain('linear-gradient');
    expect(q('[data-pestanas-antes]')).toBeNull();
    const flecha = q<HTMLButtonElement>('[data-pestanas-despues]')!;
    expect(flecha).not.toBeNull();
    // Ayuda para el dedo y el ratón: no se cuela en el orden del teclado.
    expect(flecha.tabIndex).toBe(-1);

    lista.scrollLeft = lista.scrollWidth;
    lista.dispatchEvent(new Event('scroll'));
    await esperar();
    expect(q('[data-pestanas-antes]')).not.toBeNull();
    expect(q('[data-pestanas-despues]')).toBeNull();
  });

  it('ancha: sin degradado ni flechas', async () => {
    await montar('80rem');
    const lista = q('[data-pestanas-modulo]')!;
    expect(lista.classList).not.toContain('deslizable--despues');
    expect(lista.style.maskImage).toBe('');
    expect(q('[data-pestanas-antes]')).toBeNull();
    expect(q('[data-pestanas-despues]')).toBeNull();
  });

  it('con el teclado: ← → pasan de una pestaña a otra, «Inicio» y «Fin» a la primera y la última', async () => {
    await montar('20rem');
    const opciones = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('[data-pestana]'));
    const tecla = (key: string): void => {
      (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    };
    opciones[0].focus();
    tecla('ArrowRight');
    expect(document.activeElement).toBe(opciones[1]);
    tecla('End');
    expect(document.activeElement).toBe(opciones[4]);
    // La enfocada queda entera a la vista dentro de la franja.
    const franja = q('[data-pestanas-modulo]')!.getBoundingClientRect();
    const ultima = opciones[4].getBoundingClientRect();
    expect(ultima.left).toBeGreaterThanOrEqual(franja.left);
    expect(ultima.right).toBeLessThanOrEqual(franja.right + 1);
    tecla('ArrowRight');
    expect(document.activeElement).toBe(opciones[4]);
    tecla('ArrowLeft');
    expect(document.activeElement).toBe(opciones[3]);
    tecla('Home');
    expect(document.activeElement).toBe(opciones[0]);
  });

  it('con una sola pestaña no pinta la fila', async () => {
    await TestBed.configureTestingModule({ imports: [AnfitrionComponent], providers: [provideRouter([])] }).compileComponents();
    fixture = TestBed.createComponent(AnfitrionComponent);
    fixture.componentInstance.pestanas = PESTANAS.slice(0, 1);
    fixture.detectChanges();
    expect(q('[data-pestanas-modulo]')).toBeNull();
  });

  it('sin ruta: botones en una sola fila, la abierta encendida, el aviso a la vista y sin título propio', async () => {
    await TestBed.configureTestingModule({ imports: [AnfitrionSeccionesComponent], providers: [provideRouter([])] }).compileComponents();
    const f = TestBed.createComponent(AnfitrionSeccionesComponent);
    f.detectChanges();
    await new Promise(r => setTimeout(r, 80));
    f.detectChanges();
    const raiz = f.nativeElement as HTMLElement;
    expect(raiz.querySelector('h1')).toBeNull();
    const botones = Array.from(raiz.querySelectorAll<HTMLButtonElement>('button.pestanas-modulo__opcion'));
    expect(botones.map(b => b.dataset['pestana'])).toEqual(['estado', 'arqueo', 'historial', 'configuracion']);
    // Una sola fila: todas a la misma altura.
    expect(new Set(botones.map(b => Math.round(b.getBoundingClientRect().top))).size).toBe(1);
    expect(botones[0]!.getAttribute('aria-pressed')).toBe('true');
    expect(botones[0]!.querySelector('[data-aviso]')!.textContent!.trim()).toBe('3');

    botones[3]!.click();
    f.detectChanges();
    expect(f.componentInstance.activa).toBe('configuracion');
    expect(botones[3]!.classList).toContain('pestanas-modulo__opcion--activa');
    expect(botones[0]!.getAttribute('aria-pressed')).toBe('false');
  });
});
