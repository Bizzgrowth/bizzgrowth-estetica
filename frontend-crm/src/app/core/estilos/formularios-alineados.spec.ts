import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';

/**
 * F7 («componentes desalineados, arriba, abajo… escalera… botones volando»).
 * La rejilla de formularios (`styles/settings/_formularios.scss`) se mide con las hojas globales del panel cargadas:
 * - en una fila, las cajas empiezan a la misma altura aunque una etiqueta salte a dos líneas o un campo traiga ayuda;
 * - la barra de acciones deja los botones juntos al final y el último (el principal) pegado a la derecha;
 * - en un ancho de celular los campos van en una sola columna.
 */
@Component({
  standalone: true,
  template: `
    <form class="crm-form-rejilla" style="width: 48rem" data-rejilla>
      <div class="campo">
        <label class="campo__etiqueta" style="display: block; width: 6rem">Una etiqueta larga que salta de línea</label>
        <input data-caja="1" style="box-sizing: border-box; height: 2.5rem" />
      </div>
      <div class="campo">
        <label class="campo__etiqueta">Corta</label>
        <input data-caja="2" style="box-sizing: border-box; height: 2.5rem" />
        <p class="campo__pista">Con ayuda debajo</p>
      </div>
      <div class="campo">
        <label class="campo__etiqueta">Otra</label>
        <input data-caja="3" style="box-sizing: border-box; height: 2.5rem" />
      </div>
      <div class="crm-form-acciones" data-acciones>
        <button type="button" data-b="secundario">Cancelar</button>
        <button type="submit" data-b="principal">Guardar</button>
      </div>
    </form>
    <div class="crm-form-rejilla" style="width: 20rem" data-angosta>
      <div class="campo"><label>A</label><input /></div>
      <div class="campo"><label>B</label><input /></div>
    </div>
  `,
})
class FormularioDePruebaComponent {}

describe('Formularios del panel: rejilla sin escalera (F7)', () => {
  let fixture: ComponentFixture<FormularioDePruebaComponent>;
  let raiz: HTMLElement;

  beforeEach(() => {
    fixture = TestBed.createComponent(FormularioDePruebaComponent);
    raiz = fixture.nativeElement as HTMLElement;
    document.body.appendChild(raiz);
    fixture.detectChanges();
  });

  afterEach(() => {
    raiz.remove();
    fixture.destroy();
  });

  const caja = (n: number) => raiz.querySelector<HTMLElement>(`[data-caja="${n}"]`)!.getBoundingClientRect();

  it('las cajas de una fila empiezan a la misma altura', () => {
    expect(Math.abs(caja(1).top - caja(2).top)).toBeLessThan(1);
    expect(Math.abs(caja(2).top - caja(3).top)).toBeLessThan(1);
    // Y van en la misma fila (no apiladas).
    expect(caja(2).left).toBeGreaterThan(caja(1).right);
  });

  it('las acciones van juntas al final, con el principal a la derecha', () => {
    const acciones = raiz.querySelector<HTMLElement>('[data-acciones]')!.getBoundingClientRect();
    const principal = raiz.querySelector<HTMLElement>('[data-b="principal"]')!.getBoundingClientRect();
    const secundario = raiz.querySelector<HTMLElement>('[data-b="secundario"]')!.getBoundingClientRect();
    expect(Math.abs(principal.right - acciones.right)).toBeLessThan(1);
    expect(secundario.right).toBeLessThanOrEqual(principal.left);
    expect(Math.abs(secundario.top - principal.top)).toBeLessThan(1);
    // Debajo de los campos, no entre ellos.
    expect(acciones.top).toBeGreaterThanOrEqual(caja(1).bottom);
  });

  it('en un ancho angosto los campos van uno debajo de otro', () => {
    const [a, b] = Array.from(raiz.querySelectorAll<HTMLElement>('[data-angosta] input')).map(e => e.getBoundingClientRect());
    expect(b.top).toBeGreaterThan(a.bottom - 1);
  });
});
