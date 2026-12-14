import { TestBed } from '@angular/core/testing';
import type { DiaResumenAgenda } from '@bizzgrowth-crm/contratos';
import { sumarDias } from '../../../../core/shared/utilidades/formato';
import {
  DIAS_CUADRICULA_MES,
  MesAgendaComponent,
  diasDelMes,
  etiquetaDia,
  rangoAno,
  rangoMes,
  sumarMeses,
  textoPeriodoMes,
} from './mes-agenda.component';

/**
 * Vista Mes de la agenda: noviembre de 2026 (el 1 es domingo, así que la
 * cuadrícula va del lunes 26 de octubre al domingo 6 de diciembre), con hoy
 * el miércoles 18 y el lunes 16 festivo. Conteos inventados.
 */
describe('MesAgendaComponent', () => {
  const HOY = '2026-11-18';

  /** Todos los días del rango con 0 citas, salvo los que se indiquen. */
  function resumen(conteos: Record<string, number>, festivos: string[] = []): DiaResumenAgenda[] {
    const { desde } = rangoMes('2026-11-01');
    return Array.from({ length: DIAS_CUADRICULA_MES }, (_, i) => {
      const fecha = sumarDias(desde, i);
      return { fecha, citas: conteos[fecha] ?? 0, festivo: festivos.includes(fecha) };
    });
  }

  function montar(dias: DiaResumenAgenda[] = resumen({ '2026-11-03': 8, '2026-11-18': 2, '2026-10-28': 5 }, ['2026-11-16'])) {
    TestBed.configureTestingModule({ imports: [MesAgendaComponent] });
    const fixture = TestBed.createComponent(MesAgendaComponent);
    fixture.componentRef.setInput('mes', '2026-11');
    fixture.componentRef.setInput('dias', dias);
    fixture.componentRef.setInput('hoy', HOY);
    fixture.detectChanges();
    return fixture;
  }

  const raiz = (fixture: ReturnType<typeof montar>) => fixture.nativeElement as HTMLElement;
  const dias = (fixture: ReturnType<typeof montar>) => [...raiz(fixture).querySelectorAll<HTMLButtonElement>('button[data-fecha]')];
  const dia = (fixture: ReturnType<typeof montar>, fecha: string) =>
    raiz(fixture).querySelector<HTMLButtonElement>(`button[data-fecha="${fecha}"]`)!;

  it('pinta 6 semanas de lunes a domingo (42 días) y atenúa los de los meses vecinos', () => {
    const fixture = montar();
    const botones = dias(fixture);
    expect(botones.length).toBe(42);
    expect(botones[0]!.dataset['fecha']).toBe('2026-10-26');
    expect(botones[41]!.dataset['fecha']).toBe('2026-12-06');
    expect(raiz(fixture).querySelectorAll('[role="row"]').length).toBe(7); // cabecera + 6 semanas
    const vecinos = botones.filter(b => b.classList.contains('dia--vecino')).map(b => b.dataset['fecha']);
    expect(vecinos.length).toBe(12);
    expect(vecinos).toContain('2026-10-31');
    expect(vecinos).toContain('2026-12-01');
    expect(dia(fixture, '2026-11-01').classList).not.toContain('dia--vecino');
  });

  it('muestra el conteo del día («8 citas») y nada en los días sin citas', () => {
    const fixture = montar();
    expect(dia(fixture, '2026-11-03').querySelector('[data-conteo]')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('8 citas');
    expect(dia(fixture, '2026-11-04').querySelector('[data-conteo]')).toBeNull();
    // Un vecino muestra su número, pero sin barrita (se compara con su propio mes).
    expect(dia(fixture, '2026-10-28').querySelector('[data-conteo]')?.textContent).toContain('5');
    expect(dia(fixture, '2026-10-28').querySelector('[data-barra]')).toBeNull();
  });

  it('la barrita compara con el día más ocupado del mes', () => {
    const fixture = montar();
    expect(dia(fixture, '2026-11-03').querySelector<HTMLElement>('[data-barra]')!.style.width).toBe('100%');
    expect(dia(fixture, '2026-11-18').querySelector<HTMLElement>('[data-barra]')!.style.width).toBe('25%');
  });

  it('resalta hoy y marca distinto los festivos y los domingos', () => {
    const fixture = montar();
    const hoy = dia(fixture, HOY);
    expect(hoy.classList).toContain('dia--hoy');
    expect(hoy.getAttribute('aria-current')).toBe('date');
    expect(dia(fixture, '2026-11-17').getAttribute('aria-current')).toBeNull();

    const festivo = dia(fixture, '2026-11-16');
    expect(festivo.classList).toContain('dia--festivo');
    expect(festivo.querySelector('[data-festivo]')?.textContent?.trim()).toBe('Festivo');
    expect(dia(fixture, '2026-11-22').classList).toContain('dia--domingo');
    expect(dia(fixture, '2026-11-21').classList).not.toContain('dia--domingo');
  });

  it('cada día es un botón con aria-label completo', () => {
    const fixture = montar();
    expect(dia(fixture, '2026-11-03').getAttribute('aria-label')).toBe('Martes 3 de noviembre, 8 citas');
    expect(dia(fixture, '2026-11-16').getAttribute('aria-label')).toBe('Lunes 16 de noviembre, festivo, sin citas');
    expect(dia(fixture, HOY).getAttribute('aria-label')).toBe('Miércoles 18 de noviembre, hoy, 2 citas');
    expect(dia(fixture, '2026-11-03').type).toBe('button');
  });

  it('un clic en un día emite su fecha (también en un día vecino)', () => {
    const fixture = montar();
    const elegidas: string[] = [];
    fixture.componentInstance.elegirDia.subscribe(f => elegidas.push(f));
    dia(fixture, '2026-11-03').click();
    dia(fixture, '2026-12-02').click();
    expect(elegidas).toEqual(['2026-11-03', '2026-12-02']);
  });

  it('teclado: un solo día entra con Tab (hoy) y las flechas mueven el foco', () => {
    const fixture = montar();
    document.body.appendChild(raiz(fixture));
    const tabulables = dias(fixture).filter(b => b.tabIndex === 0);
    expect(tabulables.map(b => b.dataset['fecha'])).toEqual([HOY]);

    const hoy = dia(fixture, HOY);
    hoy.focus();
    hoy.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    fixture.detectChanges();
    expect(document.activeElement).toBe(dia(fixture, '2026-11-19'));

    dia(fixture, '2026-11-19').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    fixture.detectChanges();
    expect(document.activeElement).toBe(dia(fixture, '2026-11-26'));
    expect(dias(fixture).filter(b => b.tabIndex === 0).map(b => b.dataset['fecha'])).toEqual(['2026-11-26']);
    raiz(fixture).remove();
  });

  describe('fechas', () => {
    it('rangoMes: 42 días desde el lunes de la semana del día 1', () => {
      expect(rangoMes('2026-11-18')).toEqual({ desde: '2026-10-26', hasta: '2026-12-06' });
      // Febrero de 2027 empieza en lunes: la cuadrícula arranca ese mismo día.
      expect(rangoMes('2027-02-10')).toEqual({ desde: '2027-02-01', hasta: '2027-03-14' });
      // Cruza de año.
      expect(rangoMes('2027-01-05').desde).toBe('2026-12-28');
    });

    it('rangoAno: del 1 de enero al 31 de diciembre', () => {
      expect(rangoAno(2028)).toEqual({ desde: '2028-01-01', hasta: '2028-12-31' });
    });

    it('sumarMeses: cruza de año y respeta los meses cortos y los bisiestos', () => {
      expect(sumarMeses('2026-12-15', 1)).toBe('2027-01-15');
      expect(sumarMeses('2027-01-10', -1)).toBe('2026-12-10');
      expect(sumarMeses('2027-01-31', 1)).toBe('2027-02-28');
      expect(sumarMeses('2028-01-31', 1)).toBe('2028-02-29');
      expect(sumarMeses('2028-02-29', 12)).toBe('2029-02-28');
      expect(sumarMeses('2026-11-18', -12)).toBe('2025-11-18');
    });

    it('diasDelMes, título y etiqueta', () => {
      expect(diasDelMes(2028, 2)).toBe(29);
      expect(diasDelMes(2027, 2)).toBe(28);
      expect(diasDelMes(2026, 12)).toBe(31);
      expect(textoPeriodoMes('2026-11-18')).toBe('Noviembre de 2026');
      expect(etiquetaDia('2028-03-14', 6)).toBe('Martes 14 de marzo, 6 citas');
      expect(etiquetaDia('2028-03-15', 1)).toBe('Miércoles 15 de marzo, 1 cita');
    });
  });
});
