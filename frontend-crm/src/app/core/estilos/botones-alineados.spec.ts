import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatButtonModule } from '@angular/material/button';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { IconoComponent } from '../shared/components/icono/icono.component';

/**
 * («botones muy grandes, textos en botones que se bajan o suben y que no
 * encajan en la misma línea»). La alineación de los botones se arregla una sola vez, en el tema
 * (`styles/settings/_material.scss`) y en el icono (`app-icono`); esta prueba la mide con las hojas de estilo
 * globales del panel cargadas (las mismas de angular.json), en una fila como las de las cabeceras y filtros:
 * - el texto de cada botón está en su centro vertical y el icono a la altura del texto (± 1 px; antes, «Nuevo lead»
 *   tenía el texto 2,3 px por encima del centro);
 * - todos los botones de la fila, con o sin icono y de cualquier variante, miden lo mismo, y eso es
 *   `--crm-control-alto` (2,5rem en escritorio);
 * - la variante compacta mide `--crm-control-alto-compacto`;
 * - el relleno lateral es el de la escala del CRM (1rem), no los 24 px de Material.
 */
@Component({
  standalone: true,
  imports: [MatButtonModule, IconoComponent],
  template: `
    <div class="fila" style="display: flex; align-items: center; gap: 0.5rem; width: 60rem">
      <button matButton="filled" type="button" data-b="relleno-icono"><app-icono nombre="mas" [tamanoIcono]="18" /> Nuevo lead</button>
      <button matButton="filled" type="button" data-b="relleno">Convertir</button>
      <button matButton="outlined" type="button" data-b="contorno-icono"><app-icono nombre="refrescar" [tamanoIcono]="16" />Comprobar ahora</button>
      <button matButton type="button" data-b="texto"><span class="boton"><app-icono nombre="mas" [tamanoIcono]="14" />Nueva campaña</span></button>
      <input data-b="campo" style="box-sizing: border-box; height: var(--crm-control-alto)" />
    </div>
    <div style="display: flex; gap: 0.5rem">
      <button matButton="outlined" type="button" class="crm-boton-compacto" data-b="compacto"><app-icono nombre="mas" [tamanoIcono]="14" />Mover</button>
    </div>
  `,
})
class FilaDeBotonesComponent {}

describe('Botones del panel: tamaño y alineación', () => {
  let fixture: ComponentFixture<FilaDeBotonesComponent>;
  let raiz: HTMLElement;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [FilaDeBotonesComponent],
      providers: [provideNoopAnimations()],
    }).compileComponents();
    fixture = TestBed.createComponent(FilaDeBotonesComponent);
    fixture.detectChanges();
    raiz = fixture.nativeElement as HTMLElement;
    document.body.appendChild(raiz);
    await fixture.whenStable();
  });

  afterEach(() => raiz.remove());

  const boton = (b: string) => raiz.querySelector<HTMLElement>(`[data-b="${b}"]`)!;
  const px = (variable: string) => {
    const prueba = document.createElement('div');
    prueba.style.height = `var(${variable})`;
    document.body.appendChild(prueba);
    const alto = prueba.getBoundingClientRect().height;
    prueba.remove();
    return alto;
  };
  /** Centro vertical de los textos del botón (sin el icono). */
  const centroTexto = (el: HTMLElement) => {
    const recorrido = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let arriba = Infinity;
    let abajo = -Infinity;
    for (let n = recorrido.nextNode(); n; n = recorrido.nextNode()) {
      if (!n.nodeValue?.trim()) continue;
      const rango = document.createRange();
      rango.selectNodeContents(n);
      const r = rango.getBoundingClientRect();
      arriba = Math.min(arriba, r.top);
      abajo = Math.max(abajo, r.bottom);
    }
    return (arriba + abajo) / 2;
  };
  const centro = (el: Element) => {
    const r = el.getBoundingClientRect();
    return r.top + r.height / 2;
  };

  it('el texto de cada botón está en su centro y el icono a la altura del texto', () => {
    for (const b of ['relleno-icono', 'relleno', 'contorno-icono', 'texto', 'compacto']) {
      const el = boton(b);
      expect(Math.abs(centroTexto(el) - centro(el)))
        .withContext(`${b}: texto ${centroTexto(el).toFixed(1)} frente al centro ${centro(el).toFixed(1)}`)
        .toBeLessThanOrEqual(1);
      const icono = el.querySelector('app-icono');
      if (icono)
        expect(Math.abs(centro(icono) - centroTexto(el)))
          .withContext(`${b}: icono ${centro(icono).toFixed(1)} frente al texto ${centroTexto(el).toFixed(1)}`)
          .toBeLessThanOrEqual(1);
    }
  });

  it('en una fila, botones y campo miden lo mismo: el alto de los controles del CRM (2,5rem en escritorio)', () => {
    const alto = px('--crm-control-alto');
    expect(alto).toBeGreaterThanOrEqual(40);
    expect(alto).toBeLessThanOrEqual(44);
    for (const b of ['relleno-icono', 'relleno', 'contorno-icono', 'texto', 'campo'])
      expect(boton(b).getBoundingClientRect().height).withContext(b).toBeCloseTo(alto, 0);
  });

  it('la variante compacta mide el alto compacto y el relleno lateral es el del CRM, no los 24 px de Material', () => {
    expect(boton('compacto').getBoundingClientRect().height).toBeCloseTo(px('--crm-control-alto-compacto'), 0);
    const relleno = parseFloat(getComputedStyle(boton('relleno')).paddingLeft);
    expect(relleno).toBeLessThan(24);
    expect(relleno).toBeCloseTo(px('--crm-boton-relleno'), 0);
  });
});
