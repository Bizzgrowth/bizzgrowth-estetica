import { TestBed } from '@angular/core/testing';
import type { DiaResumenAgenda } from '@bizzgrowth-crm/contratos';
import { sumarDias } from '../../../../core/shared/utilidades/formato';
import { AnoAgendaComponent, nivelCalor } from './ano-agenda.component';

/**
 * Vista Año de la agenda: 2028, bisiesto (366 días), con hoy el martes 14 de
 * marzo. El día más ocupado tiene 8 citas. Conteos inventados.
 */
describe('AnoAgendaComponent', () => {
  const HOY = '2028-03-14';

  function resumen(conteos: Record<string, number>, festivos: string[] = []): DiaResumenAgenda[] {
    return Array.from({ length: 366 }, (_, i) => {
      const fecha = sumarDias('2028-01-01', i);
      return { fecha, citas: conteos[fecha] ?? 0, festivo: festivos.includes(fecha) };
    });
  }

  function montar(dias = resumen({ '2028-03-14': 6, '2028-03-15': 1, '2028-03-16': 3, '2028-07-04': 8 }, ['2028-01-10'])) {
    TestBed.configureTestingModule({ imports: [AnoAgendaComponent] });
    const fixture = TestBed.createComponent(AnoAgendaComponent);
    fixture.componentRef.setInput('anio', 2028);
    fixture.componentRef.setInput('dias', dias);
    fixture.componentRef.setInput('hoy', HOY);
    fixture.detectChanges();
    return fixture;
  }

  const raiz = (fixture: ReturnType<typeof montar>) => fixture.nativeElement as HTMLElement;
  const dia = (fixture: ReturnType<typeof montar>, fecha: string) =>
    raiz(fixture).querySelector<HTMLButtonElement>(`button[data-fecha="${fecha}"]`)!;

  it('pinta los 12 meses con todos sus días (366 en un bisiesto)', () => {
    const fixture = montar();
    const meses = [...raiz(fixture).querySelectorAll<HTMLElement>('[data-mes]')];
    expect(meses.map(m => m.dataset['mes'])).toEqual([
      '2028-01', '2028-02', '2028-03', '2028-04', '2028-05', '2028-06',
      '2028-07', '2028-08', '2028-09', '2028-10', '2028-11', '2028-12',
    ]);
    expect(meses[0]!.querySelector('.ano__nombre')?.textContent?.trim()).toBe('Enero');
    expect(meses[1]!.querySelectorAll('button[data-fecha]').length).toBe(29);
    expect(raiz(fixture).querySelectorAll('button[data-fecha]').length).toBe(366);
    expect(meses[2]!.querySelector('[data-total-mes]')?.textContent?.trim()).toBe('10 citas');
  });

  it('el día 1 cae en su columna (lunes a domingo)', () => {
    const fixture = montar();
    // 1-ene-2028 es sábado (columna 6); 1-mar-2028, miércoles (columna 3).
    expect(dia(fixture, '2028-01-01').style.gridColumnStart).toBe('6');
    expect(dia(fixture, '2028-03-01').style.gridColumnStart).toBe('3');
    expect(dia(fixture, '2028-03-02').style.gridColumnStart).toBe('');
  });

  it('nivelCalor: 0 sin citas y 1 a 4 según el cuarto del máximo', () => {
    expect(nivelCalor(0, 8)).toBe(0);
    expect(nivelCalor(5, 0)).toBe(0);
    expect(nivelCalor(1, 8)).toBe(1);
    expect(nivelCalor(2, 8)).toBe(1);
    expect(nivelCalor(3, 8)).toBe(2);
    expect(nivelCalor(6, 8)).toBe(3);
    expect(nivelCalor(7, 8)).toBe(4);
    expect(nivelCalor(8, 8)).toBe(4);
  });

  it('colorea cada día con su nivel; los días sin citas, sin color (nivel 0)', () => {
    const fixture = montar();
    const nivel = (fecha: string) => dia(fixture, fecha).dataset['nivel'];
    expect(nivel('2028-07-04')).toBe('4');
    expect(nivel('2028-03-14')).toBe('3');
    expect(nivel('2028-03-16')).toBe('2');
    expect(nivel('2028-03-15')).toBe('1');
    expect(nivel('2028-03-17')).toBe('0');
  });

  it('leyenda «Menos … Más» con 5 tonos', () => {
    const fixture = montar();
    const leyenda = raiz(fixture).querySelector<HTMLElement>('[data-leyenda-calor]')!;
    expect(leyenda.textContent).toContain('Menos');
    expect(leyenda.textContent).toContain('Más');
    expect([...leyenda.querySelectorAll<HTMLElement>('[data-nivel]')].map(m => m.dataset['nivel'])).toEqual(['0', '1', '2', '3', '4']);
  });

  it('cada día dice «14 de marzo: 6 citas» al pasar o enfocar, y lleva aria-label completo', () => {
    const fixture = montar();
    const catorce = dia(fixture, '2028-03-14');
    expect(catorce.dataset['detalle']).toBe('14 de marzo: 6 citas');
    expect(catorce.getAttribute('aria-label')).toBe('Martes 14 de marzo, hoy, 6 citas');
    expect(dia(fixture, '2028-03-15').getAttribute('aria-label')).toBe('Miércoles 15 de marzo, 1 cita');
    expect(dia(fixture, '2028-03-17').dataset['detalle']).toBe('17 de marzo: sin citas');
    expect(dia(fixture, '2028-01-10').getAttribute('aria-label')).toBe('Lunes 10 de enero, festivo, sin citas');
  });

  it('resalta hoy', () => {
    const fixture = montar();
    expect(dia(fixture, HOY).classList).toContain('ano__dia--hoy');
    expect(dia(fixture, HOY).getAttribute('aria-current')).toBe('date');
    expect(dia(fixture, '2028-03-13').classList).not.toContain('ano__dia--hoy');
  });

  it('un clic en el nombre del mes o en uno de sus días emite el mes', () => {
    const fixture = montar();
    const elegidos: string[] = [];
    fixture.componentInstance.elegirMes.subscribe(m => elegidos.push(m));
    raiz(fixture).querySelector<HTMLButtonElement>('[data-mes="2028-03"] [data-abrir-mes]')!.click();
    dia(fixture, '2028-07-04').click();
    expect(elegidos).toEqual(['2028-03', '2028-07']);
  });

  it('teclado: un solo día con Tab (hoy); las flechas y Av Pág mueven el foco', () => {
    const fixture = montar();
    document.body.appendChild(raiz(fixture));
    const tabulables = [...raiz(fixture).querySelectorAll<HTMLButtonElement>('button[data-fecha]')].filter(b => b.tabIndex === 0);
    expect(tabulables.map(b => b.dataset['fecha'])).toEqual([HOY]);

    dia(fixture, HOY).focus();
    dia(fixture, HOY).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    fixture.detectChanges();
    expect(document.activeElement).toBe(dia(fixture, '2028-03-21'));

    dia(fixture, '2028-03-21').dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true }));
    fixture.detectChanges();
    expect(document.activeElement).toBe(dia(fixture, '2028-04-21'));
    raiz(fixture).remove();
  });
});
