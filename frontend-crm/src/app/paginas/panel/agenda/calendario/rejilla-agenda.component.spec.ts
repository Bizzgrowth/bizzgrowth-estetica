import { Component, input, output } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import type { CitaCalendario, ReservaIaCalendario } from '@bizzgrowth-crm/contratos';
import { BloqueCitaComponent } from './bloque-cita.component';
import type { CabeceraColumna, ColumnaAgenda, HorarioRejilla, ZonaNoDisponible } from './geometria';
import { RejillaAgendaComponent, type AgendarEnHueco } from './rejilla-agenda.component';

/**
 * El bloque de la cita es de otra pieza (y tiene su propia prueba): aquí basta
 * uno con el mismo selector y las mismas entradas, para probar solo dónde lo
 * coloca la rejilla.
 */
@Component({ selector: 'app-bloque-cita', standalone: true, template: '<button type="button">{{ cita().clienteNombre }}</button>' })
class BloqueCitaFalso {
  readonly cita = input.required<CitaCalendario>();
  readonly modo = input<unknown>();
  readonly ahora = input<Date>();
  readonly resaltada = input(false);
  readonly abrir = output<unknown>();
}

/**
 * Rejilla del calendario (fase 2, vista Día). Horario de 8:00 a 18:00 y un
 * miércoles inventado; a 58 px por hora, las 9:00 quedan a 58 px
 * y las 12:00 a 232 px. Datos inventados, marcados [EJEMPLO].
 */
describe('RejillaAgendaComponent', () => {
  const HORARIO = { inicio: '08:00', fin: '18:00' } as unknown as HorarioRejilla;
  const FECHA = '2026-11-18';
  const PX_POR_HORA = 58;
  const px = (hhmm: string) => ((Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)) - 8 * 60) / 60) * PX_POR_HORA;

  function cabecera(parcial: Partial<Record<keyof CabeceraColumna, unknown>> = {}): CabeceraColumna {
    return {
      tipo: 'profesional',
      titulo: 'Profesional Ejemplo [EJEMPLO]',
      subtitulo: 'Dermatología',
      iniciales: 'DE',
      color: '#2c4b86',
      foto: null,
      conteo: 1,
      esHoy: true,
      numeroDia: 18,
      ...parcial,
    } as unknown as CabeceraColumna;
  }

  function cita(parcial: Partial<CitaCalendario> = {}): CitaCalendario {
    return {
      id: 'cita-1',
      profesionalId: 'esp-1',
      clienteId: 'pac-1',
      clienteNombre: 'Cliente [EJEMPLO]',
      tipo: 'asesoria',
      motivo: null,
      inicio: `${FECHA}T09:00:00-05:00`,
      fin: `${FECHA}T09:30:00-05:00`,
      estado: 'confirmada_local',
      llegadaEn: null,
      atencionCerradaEn: null,
      confirmadaVia: null,
      confirmoClienteEn: null,
      ...parcial,
    };
  }

  const almuerzo = { top: px('12:00'), alto: PX_POR_HORA, motivo: 'Almuerzo', tipo: 'almuerzo' } as unknown as ZonaNoDisponible;

  function columna(parcial: Partial<Record<keyof ColumnaAgenda, unknown>> = {}): ColumnaAgenda {
    return {
      clave: 'esp-1',
      fecha: FECHA,
      profesionalId: 'esp-1',
      intervaloMinutos: 30,
      cabecera: cabecera(),
      citas: [cita()],
      zonas: [almuerzo],
      reservasIa: [] as ReservaIaCalendario[],
      agendable: true,
      ...parcial,
    } as unknown as ColumnaAgenda;
  }

  function montar(entradas: { columnas: ColumnaAgenda[]; modo?: 'dia' | 'semana'; ahora?: Date; puedeAgendar?: boolean }) {
    TestBed.configureTestingModule({ imports: [RejillaAgendaComponent] });
    TestBed.overrideComponent(RejillaAgendaComponent, {
      remove: { imports: [BloqueCitaComponent] },
      add: { imports: [BloqueCitaFalso] },
    });
    const fixture = TestBed.createComponent(RejillaAgendaComponent);
    fixture.componentRef.setInput('horario', HORARIO);
    fixture.componentRef.setInput('columnas', entradas.columnas);
    fixture.componentRef.setInput('modo', entradas.modo ?? 'dia');
    fixture.componentRef.setInput('ahora', entradas.ahora ?? new Date(`${FECHA}T15:00:00-05:00`));
    fixture.componentRef.setInput('puedeAgendar', entradas.puedeAgendar ?? true);
    fixture.detectChanges();
    return fixture;
  }

  const raiz = (fixture: ReturnType<typeof montar>) => fixture.nativeElement as HTMLElement;
  const columnaDe = (fixture: ReturnType<typeof montar>, clave: string) =>
    raiz(fixture).querySelector<HTMLElement>(`.rejilla__columna[data-columna="${clave}"]`)!;

  /** Pasa el ratón por la columna a la altura de esa hora. */
  function pasarRaton(fixture: ReturnType<typeof montar>, clave: string, hhmm: string): void {
    const elemento = columnaDe(fixture, clave);
    const caja = elemento.getBoundingClientRect();
    elemento.dispatchEvent(new MouseEvent('mousemove', { clientX: caja.left + 10, clientY: caja.top + px(hhmm), bubbles: true }));
    fixture.detectChanges();
  }

  it('dibuja una etiqueta por hora del rango, de 08:00 a 17:00', () => {
    const fixture = montar({ columnas: [columna()] });
    const horas = [...raiz(fixture).querySelectorAll('[data-hora]')].map(h => h.textContent?.trim());
    expect(horas.length).toBe(10);
    expect(horas[0]).toBe('08:00');
    expect(horas.at(-1)).toBe('17:00');
    expect(raiz(fixture).querySelector<HTMLElement>('[data-hora]')!.style.top).toBe('0px');
  });

  it('coloca la cita de las 9:00 a 58 px, con el alto de sus 30 minutos', () => {
    const fixture = montar({ columnas: [columna()] });
    const bloque = raiz(fixture).querySelector<HTMLElement>('[data-cita="cita-1"]')!;
    expect(bloque).not.toBeNull();
    expect(bloque.style.top).toBe(`${px('09:00')}px`);
    expect(bloque.style.height).toBe(`${PX_POR_HORA / 2}px`);
    expect(bloque.textContent).toContain('Cliente [EJEMPLO]');
  });

  it('resalta solo la cita elegida (la que viene de un enlace o de la búsqueda)', () => {
    const fixture = montar({ columnas: [columna({ citas: [cita(), cita({ id: 'cita-2', inicio: `${FECHA}T10:00:00-05:00`, fin: `${FECHA}T10:30:00-05:00` })] })] });
    fixture.componentRef.setInput('resaltada', 'cita-2');
    fixture.detectChanges();
    const bloques = fixture.debugElement.queryAll(By.directive(BloqueCitaFalso)).map(d => d.componentInstance as BloqueCitaFalso);
    expect(bloques.map(b => [b.cita().id, b.resaltada()])).toEqual([['cita-1', false], ['cita-2', true]]);
  });

  it('no dibuja citas canceladas ni liberadas', () => {
    const fixture = montar({ columnas: [columna({ citas: [cita({ id: 'cancelada', estado: 'cancelada' }), cita({ id: 'liberada', estado: 'liberada' })] })] });
    expect(raiz(fixture).querySelectorAll('[data-cita]').length).toBe(0);
  });

  it('pinta la zona no disponible rayada, en su sitio y con su motivo', () => {
    const fixture = montar({ columnas: [columna()] });
    const zona = raiz(fixture).querySelector<HTMLElement>('[data-zona]')!;
    expect(zona.style.top).toBe(`${px('12:00')}px`);
    expect(zona.style.height).toBe(`${PX_POR_HORA}px`);
    expect(zona.textContent?.trim()).toBe('Almuerzo');
    expect(getComputedStyle(zona).backgroundImage).toContain('repeating-linear-gradient');
  });

  it('la línea de ahora solo aparece en la columna de hoy, con la hora en la columna de horas', () => {
    const fixture = montar({
      modo: 'semana',
      ahora: new Date(`${FECHA}T15:00:00-05:00`),
      columnas: [
        columna({ clave: 'mie', fecha: FECHA, cabecera: cabecera({ tipo: 'dia', titulo: 'miércoles', esHoy: true, numeroDia: 18 }) }),
        columna({ clave: 'jue', fecha: '2026-11-19', citas: [], cabecera: cabecera({ tipo: 'dia', titulo: 'jueves', esHoy: false, numeroDia: 19 }) }),
      ],
    });
    expect(raiz(fixture).querySelectorAll('[data-ahora]').length).toBe(1);
    const linea = columnaDe(fixture, 'mie').querySelector<HTMLElement>('[data-ahora]');
    expect(linea).not.toBeNull();
    expect(linea!.style.top).toBe(`${px('15:00')}px`);
    expect(columnaDe(fixture, 'jue').querySelector('[data-ahora]')).toBeNull();
    expect(raiz(fixture).querySelector('[data-hora-ahora]')?.textContent?.trim()).toBe('15:00');
    // En Semana, hoy lleva «Hoy» y el fondo azulado en su columna.
    expect(columnaDe(fixture, 'mie').classList).toContain('rejilla__columna--hoy');
    expect(raiz(fixture).querySelector('.rejilla__hoy')?.textContent?.trim()).toBe('Hoy');
  });

  it('al pasar el ratón por un hueco libre muestra «+ Agendar HH:MM» ajustado al intervalo, y el clic emite agendar con el ISO', () => {
    const fixture = montar({ columnas: [columna()] });
    const emitidos: AgendarEnHueco[] = [];
    fixture.componentInstance.agendar.subscribe(valor => emitidos.push(valor));

    // A las 9:40 el intervalo de 30 min empieza a las 9:30.
    pasarRaton(fixture, 'esp-1', '09:40');
    const hueco = raiz(fixture).querySelector<HTMLButtonElement>('[data-hueco]')!;
    expect(hueco).not.toBeNull();
    expect(hueco.textContent?.trim()).toBe('+ Agendar 09:30');
    expect(hueco.style.top).toBe(`${px('09:30')}px`);
    expect(hueco.tabIndex).toBe(-1);

    hueco.click();
    expect(emitidos.length).toBe(1);
    expect(emitidos[0]!.profesionalId).toBe('esp-1');
    expect(emitidos[0]!.fecha).toBe(FECHA);
    expect(Date.parse(emitidos[0]!.inicio)).toBe(Date.parse(`${FECHA}T09:30:00-05:00`));
  });

  it('no hay hueco encima de una cita (el profesional ya está ocupado), y se va al salir el ratón', () => {
    const fixture = montar({ columnas: [columna()] });
    pasarRaton(fixture, 'esp-1', '09:10');
    expect(raiz(fixture).querySelector('[data-hueco]')).withContext('cita de las 9:00').toBeNull();

    pasarRaton(fixture, 'esp-1', '10:05');
    expect(raiz(fixture).querySelector('[data-hueco]')).not.toBeNull();
    columnaDe(fixture, 'esp-1').dispatchEvent(new MouseEvent('mouseleave'));
    fixture.detectChanges();
    expect(raiz(fixture).querySelector('[data-hueco]')).toBeNull();
  });

  // Antes la pausa del profesional (almuerzo) y lo fuera de su jornada impedían el hueco; desde la
  // solo impide agendar una cita que se cruza: las zonas rayadas
  // se siguen pintando, pero solo informan.
  it('las zonas rayadas (almuerzo, fuera de jornada, festivo) se pintan pero no impiden agendar', () => {
    const festivo = { top: px('08:00'), alto: 10 * PX_POR_HORA, motivo: 'Festivo nacional', tipo: 'festivo' } as unknown as ZonaNoDisponible;
    const fueraDeJornada = { top: px('16:00'), alto: 2 * PX_POR_HORA, motivo: 'Fuera de horario', tipo: 'fuera_de_horario' } as unknown as ZonaNoDisponible;
    const fixture = montar({ columnas: [columna({ zonas: [almuerzo, festivo, fueraDeJornada] })] });
    expect(raiz(fixture).querySelectorAll('[data-zona]').length).toBe(3);
    pasarRaton(fixture, 'esp-1', '10:05');
    expect(raiz(fixture).querySelector('[data-hueco]')).withContext('festivo').not.toBeNull();
    pasarRaton(fixture, 'esp-1', '12:20');
    expect(raiz(fixture).querySelector('[data-hueco]')?.textContent?.trim()).withContext('almuerzo').toBe('+ Agendar 12:00');
    pasarRaton(fixture, 'esp-1', '16:40');
    expect(raiz(fixture).querySelector('[data-hueco]')?.textContent?.trim()).withContext('fuera de jornada').toBe('+ Agendar 16:30');
    pasarRaton(fixture, 'esp-1', '09:10');
    expect(raiz(fixture).querySelector('[data-hueco]')).withContext('la cita de las 9:00 sí').toBeNull();
  });

  it('sin permiso para agendar no aparece ningún hueco', () => {
    const fixture = montar({ columnas: [columna()], puedeAgendar: false });
    pasarRaton(fixture, 'esp-1', '10:05');
    expect(raiz(fixture).querySelector('[data-hueco]')).toBeNull();
  });

  it('la columna «Agenda IA» es de solo lectura: reservas grises y ningún hueco', () => {
    const reserva: ReservaIaCalendario = { id: 'r-1', inicio: `${FECHA}T10:00:00-05:00`, fin: `${FECHA}T10:30:00-05:00`, estado: 'apartada' };
    const fixture = montar({
      columnas: [
        columna({
          clave: 'ia',
          profesionalId: null,
          agendable: false,
          citas: [],
          zonas: [],
          reservasIa: [reserva],
          cabecera: cabecera({ tipo: 'ia', titulo: 'Agenda de la IA', subtitulo: null, iniciales: 'IA', conteo: 1 }),
        }),
      ],
    });
    const bloque = raiz(fixture).querySelector<HTMLElement>('[data-reserva]')!;
    expect(bloque.textContent?.trim()).toBe('Reservada por la IA');
    expect(bloque.style.top).toBe(`${px('10:00')}px`);

    pasarRaton(fixture, 'ia', '14:05');
    expect(raiz(fixture).querySelector('[data-hueco]')).toBeNull();
    expect(columnaDe(fixture, 'ia').classList).not.toContain('rejilla__columna--agendable');
  });

  it('la cabecera de Día lleva iniciales en su color, nombre, especialidad y número de citas', () => {
    const fixture = montar({ columnas: [columna({ cabecera: cabecera({ conteo: 3 }) })] });
    const cab = raiz(fixture).querySelector<HTMLElement>('.rejilla__cabecera')!;
    expect(cab.querySelector('.rejilla__avatar')?.textContent?.trim()).toBe('DE');
    expect(cab.textContent).toContain('Profesional Ejemplo [EJEMPLO]');
    expect(cab.textContent).toContain('Dermatología');
    expect(cab.querySelector('[data-conteo]')?.textContent?.trim()).toBe('3 citas');
  });
});
