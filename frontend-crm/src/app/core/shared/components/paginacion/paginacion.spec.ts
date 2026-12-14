import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BuscadorComponent } from './buscador.component';
import { listaPaginada } from './lista-paginada';
import { PaginacionComponent } from './paginacion.component';

/** QA: una sola búsqueda y paginación para las listas largas del panel. */
describe('listaPaginada', () => {
  const filas = signal(Array.from({ length: 60 }, (_, i) => ({ id: i + 1, nombre: i % 2 ? `Lucía ${i + 1}` : `Mario ${i + 1}` })));

  it('pagina de 25 en 25 y busca sin mayúsculas ni tildes', () => {
    TestBed.runInInjectionContext(() => {
      const lista = listaPaginada(() => filas(), f => f.nombre);
      expect(lista.visibles().length).toBe(25);
      expect(lista.total()).toBe(60);
      lista.pagina.set(3);
      expect(lista.visibles().map(f => f.id)).toEqual(Array.from({ length: 10 }, (_, i) => 51 + i));
      lista.busqueda.set('LUCIA');
      expect(lista.total()).toBe(30);
      expect(lista.pagina()).toBe(1);
    });
  });

  it('si la lista encoge, se queda en la última página que existe', () => {
    TestBed.runInInjectionContext(() => {
      const fuente = signal(Array.from({ length: 60 }, (_, i) => i));
      const lista = listaPaginada(() => fuente(), n => String(n));
      lista.pagina.set(3);
      fuente.set(Array.from({ length: 30 }, (_, i) => i));
      expect(lista.pagina()).toBe(2);
      expect(lista.visibles().length).toBe(5);
    });
  });
});

@Component({
  imports: [PaginacionComponent, BuscadorComponent],
  template: `
    <app-buscador [(valor)]="texto" />
    <app-paginacion [total]="total()" [hayMas]="hayMas()" [(pagina)]="pagina" nombre="clientes" />
  `,
})
class Anfitrion {
  readonly texto = signal('');
  readonly total = signal<number | null>(60);
  readonly hayMas = signal(false);
  readonly pagina = signal(1);
}

describe('app-paginacion y app-buscador', () => {
  function montar() {
    const f = TestBed.createComponent(Anfitrion);
    f.detectChanges();
    return f;
  }
  const el = (f: ReturnType<typeof montar>, sel: string) => f.nativeElement.querySelector(sel) as HTMLElement | null;

  it('con total: «1–25 de 60» y Siguiente/Anterior', () => {
    const f = montar();
    expect(el(f, '[data-paginacion]')?.textContent).toContain('1–25 de 60 clientes');
    expect((el(f, '[data-pagina-anterior]') as HTMLButtonElement).disabled).toBeTrue();
    el(f, '[data-pagina-siguiente]')!.click();
    f.detectChanges();
    expect(f.componentInstance.pagina()).toBe(2);
    expect(el(f, '[data-paginacion]')?.textContent).toContain('26–50 de 60');
  });

  it('por cursor: «Página n» y Siguiente según hayMas; oculta si todo cabe', () => {
    const f = montar();
    f.componentInstance.total.set(null);
    f.detectChanges();
    expect(el(f, '[data-paginacion]')).toBeNull();
    f.componentInstance.hayMas.set(true);
    f.detectChanges();
    expect(el(f, '[data-paginacion]')?.textContent).toContain('Página 1');
  });

  it('el buscador escribe en el modelo', () => {
    const f = montar();
    const input = el(f, '[data-buscador]') as HTMLInputElement;
    input.value = 'ana';
    input.dispatchEvent(new Event('input'));
    expect(f.componentInstance.texto()).toBe('ana');
  });
});
