import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { CalendarioAgendaIa, DiaCalendarioAgendaIa, FranjaCalendarioAgendaIa, MotivoAgendaIa } from '@bizzgrowth-crm/contratos';
import { CalendarioAgendaIaComponent, type FranjaABloquear } from './calendario-agenda-ia.component';

/**
 * Calendario de la agenda de la IA: pinta la ocupación x/4 de
 * cada franja y avisa de los clics para bloquear o desbloquear una franja o
 * un día (Andrés , prueba 7). Un festivo nacional no se desbloquea aquí.
 */

function franja(desde: string, motivo: MotivoAgendaIa | null, ocupacion = 0, bloqueo: FranjaCalendarioAgendaIa['bloqueo'] = null): FranjaCalendarioAgendaIa {
  const hasta = `${String(Number(desde.slice(0, 2)) + 1).padStart(2, '0')}:00`;
  return { inicio: `2026-11-04T${desde}:00-05:00`, fin: `2026-11-04T${hasta}:00-05:00`, desde, hasta, ocupacion, capacidad: 4, motivo, bloqueo };
}

function dia(fecha: string, diaSemana: number, extra: Partial<DiaCalendarioAgendaIa> = {}): DiaCalendarioAgendaIa {
  return { fecha, diaSemana, motivoDia: null, festivoNacional: false, bloqueoDia: null, franjas: [], ...extra };
}

const CALENDARIO: CalendarioAgendaIa = {
  zona: 'America/Bogota',
  activa: true,
  hoy: '2026-11-03',
  capacidad: 4,
  franjaMin: 60,
  festivosConocidosHasta: '2027-01-01',
  dias: [
    dia('2026-11-04', 3, {
      franjas: [franja('08:00', 'pasado'), franja('09:00', null, 2), franja('10:00', 'lleno', 4), franja('11:00', 'bloqueado', 1, { id: 'b-1', tipo: 'bloqueo', motivo: null })],
    }),
    dia('2026-11-05', 4, { motivoDia: 'bloqueado', bloqueoDia: { id: 'b-2', tipo: 'bloqueo', motivo: null }, franjas: [franja('09:00', 'bloqueado')] }),
    dia('2026-11-08', 0, { motivoDia: 'dia_off' }),
    dia('2026-11-16', 1, { motivoDia: 'festivo', festivoNacional: true, franjas: [franja('09:00', 'festivo')] }),
  ],
};

describe('CalendarioAgendaIaComponent ', () => {
  let fixture: ComponentFixture<CalendarioAgendaIaComponent>;
  let bloquearFranja: FranjaABloquear[];
  let bloquearDia: string[];
  let desbloquear: string[];

  async function montar(opciones: { puedeAdministrar?: boolean; vista?: 'semana' | 'mes'; ocupadas?: string[] } = {}): Promise<void> {
    await TestBed.configureTestingModule({ imports: [CalendarioAgendaIaComponent] }).compileComponents();
    fixture = TestBed.createComponent(CalendarioAgendaIaComponent);
    fixture.componentRef.setInput('calendario', CALENDARIO);
    fixture.componentRef.setInput('vista', opciones.vista ?? 'semana');
    fixture.componentRef.setInput('puedeAdministrar', opciones.puedeAdministrar ?? true);
    fixture.componentRef.setInput('ocupadas', new Set(opciones.ocupadas ?? []));
    bloquearFranja = [];
    bloquearDia = [];
    desbloquear = [];
    fixture.componentInstance.bloquearFranja.subscribe(f => bloquearFranja.push(f));
    fixture.componentInstance.bloquearDia.subscribe(f => bloquearDia.push(f));
    fixture.componentInstance.desbloquear.subscribe(id => desbloquear.push(id));
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;
  const boton = (clave: string) => raiz().querySelector<HTMLButtonElement>(`[data-franja="${clave}"]`)!;
  const diaDe = (fecha: string) => raiz().querySelector<HTMLElement>(`[data-dia="${fecha}"]`)!;

  it('cada franja muestra su ocupación x/4 y su estado', async () => {
    await montar();
    expect(boton('2026-11-04 09:00').querySelector('[data-ocupacion]')?.textContent?.trim()).toBe('2/4');
    expect(boton('2026-11-04 10:00').querySelector('[data-ocupacion]')?.textContent?.trim()).toBe('4/4');
    expect(boton('2026-11-04 09:00').dataset.estado).toBe('disponible');
    expect(boton('2026-11-04 10:00').dataset.estado).toBe('llena');
    expect(boton('2026-11-04 11:00').dataset.estado).toBe('bloqueada');
    expect(boton('2026-11-04 08:00').dataset.estado).toBe('pasada');
    expect(boton('2026-11-04 09:00').getAttribute('aria-label')).toContain('2 de 4 ocupados');
  });

  // con columnas de 9rem la semana pedía 1.056 px; en 1280 px (902 px de contenido con el menú
  // abierto) el sábado quedaba cortado contra el borde y el domingo fuera de la vista.
  it('la semana entera cabe en 902 px, sin desplazarse de lado', async () => {
    await montar();
    raiz().style.display = 'block';
    raiz().style.width = '902px';
    fixture.detectChanges();
    const rejilla = raiz().querySelector<HTMLElement>('.rejilla')!;
    // La rejilla tiene siempre siete columnas, aunque la semana de prueba traiga cuatro días.
    expect(rejilla.scrollWidth).toBeLessThanOrEqual(rejilla.clientWidth + 1);
  });

  it('un clic en una franja libre o llena la bloquea; en una bloqueada, la desbloquea (prueba 7)', async () => {
    await montar();
    boton('2026-11-04 09:00').click();
    boton('2026-11-04 10:00').click();
    boton('2026-11-04 11:00').click();
    expect(bloquearFranja).toEqual([
      { fecha: '2026-11-04', desde: '09:00', hasta: '10:00' },
      { fecha: '2026-11-04', desde: '10:00', hasta: '11:00' },
    ]);
    expect(desbloquear).toEqual(['b-1']);
  });

  it('lo pasado, un día cerrado y una franja con petición en curso no se tocan', async () => {
    await montar({ ocupadas: ['2026-11-04 09:00'] });
    expect(boton('2026-11-04 08:00').disabled).toBeTrue();
    expect(boton('2026-11-04 09:00').disabled).toBeTrue();
    expect(boton('2026-11-05 09:00').disabled).toBeTrue();
    expect(boton('2026-11-16 09:00').disabled).toBeTrue();
    fixture.componentInstance.clicFranja(CALENDARIO.dias[0], CALENDARIO.dias[0].franjas[0]);
    expect(bloquearFranja).toEqual([]);
  });

  it('el día entero: bloquear un día que se atiende, desbloquear el bloqueado; el festivo nacional y el día sin atención no tienen botón', async () => {
    await montar();
    diaDe('2026-11-04').querySelector<HTMLButtonElement>('[data-bloquear-dia]')!.click();
    diaDe('2026-11-05').querySelector<HTMLButtonElement>('[data-desbloquear-dia]')!.click();
    expect(bloquearDia).toEqual(['2026-11-04']);
    expect(desbloquear).toEqual(['b-2']);
    const festivo = diaDe('2026-11-16');
    expect(festivo.querySelector('[data-etiqueta-dia]')?.textContent?.trim()).toBe('Festivo nacional');
    expect(festivo.querySelector('[data-bloquear-dia], [data-desbloquear-dia]')).toBeNull();
    expect(diaDe('2026-11-08').querySelector('[data-bloquear-dia], [data-desbloquear-dia]')).toBeNull();
    expect(diaDe('2026-11-08').querySelector('[data-etiqueta-dia]')?.textContent?.trim()).toBe('Sin atención');
  });

  it('sin permiso para administrar: se ve todo y no se puede bloquear nada', async () => {
    await montar({ puedeAdministrar: false });
    expect(raiz().querySelectorAll('[data-bloquear-dia], [data-desbloquear-dia]').length).toBe(0);
    const botones = Array.from(raiz().querySelectorAll<HTMLButtonElement>('[data-franja]'));
    expect(botones.length).toBe(6);
    expect(botones.every(b => b.disabled)).toBeTrue();
    fixture.componentInstance.clicFranja(CALENDARIO.dias[0], CALENDARIO.dias[0].franjas[1]);
    fixture.componentInstance.clicDia(CALENDARIO.dias[0]);
    expect(bloquearFranja).toEqual([]);
    expect(bloquearDia).toEqual([]);
  });

  it('vista mensual: cabeceras de lunes a domingo y títulos cortos', async () => {
    await montar({ vista: 'mes' });
    expect(raiz().querySelector('[data-calendario]')?.getAttribute('data-vista')).toBe('mes');
    expect(Array.from(raiz().querySelectorAll('.cabeceras span')).map(s => s.textContent)).toEqual(['lun', 'mar', 'mié', 'jue', 'vie', 'sáb', 'dom']);
    expect(diaDe('2026-11-04').querySelector('.dia__titulo')?.textContent?.trim()).toBe('mié 4');
  });
});
