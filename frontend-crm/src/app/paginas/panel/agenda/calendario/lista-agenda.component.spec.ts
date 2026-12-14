import { TestBed } from '@angular/core/testing';
import type { CalendarioAgenda, CitaCalendario, ProfesionalCalendario } from '@bizzgrowth-crm/contratos';
import { ListaAgendaComponent } from './lista-agenda.component';

/**
 * Vista Lista de la agenda: la semana del lunes 16 al domingo 22 de noviembre
 * de 2026, con «ahora» el miércoles 18 a las 15:00 del negocio. Datos
 * inventados, marcados [EJEMPLO].
 */
describe('ListaAgendaComponent', () => {
  const AHORA = new Date('2026-11-18T15:00:00-05:00');

  function cita(id: string, inicio: string, parcial: Partial<CitaCalendario> = {}): CitaCalendario {
    return {
      id,
      profesionalId: 'esp-1',
      clienteId: `pac-${id}`,
      clienteNombre: `Cliente ${id} [EJEMPLO]`,
      tipo: 'asesoria',
      motivo: null,
      inicio,
      fin: new Date(Date.parse(inicio) + 30 * 60_000).toISOString(),
      estado: 'confirmada_local',
      llegadaEn: null,
      atencionCerradaEn: null,
      confirmadaVia: null,
      confirmoClienteEn: null,
      ...parcial,
    };
  }

  function profesional(id: string, nombre: string, citas: CitaCalendario[]): ProfesionalCalendario {
    return {
      id,
      nombre,
      especialidades: ['dermatologia'],
      foto: null,
      color: '#2c4b86',
      iniciales: nombre.slice(0, 2).toUpperCase(),
      intervaloMinutos: 30,
      franjas: [],
      bloqueos: [],
      citas: citas.map(c => ({ ...c, profesionalId: id })),
    };
  }

  function calendario(parcial: Partial<CalendarioAgenda> = {}): CalendarioAgenda {
    return {
      desde: '2026-11-16',
      hasta: '2026-11-22',
      horario: { inicio: '08:00', fin: '18:00' },
      profesionales: [
        profesional('esp-1', 'Profesional Uno [EJEMPLO]', [
          // Desordenadas a propósito: la lista las ordena.
          cita('jueves', '2026-11-19T10:00:00-05:00'),
          cita('lunes', '2026-11-16T09:00:00-05:00', { tipo: 'control' }),
          cita('miercoles-tarde', '2026-11-18T14:00:00-05:00', { clienteNombre: 'María Ejemplo [EJEMPLO]' }),
          cita('miercoles-manana', '2026-11-18T08:00:00-05:00', { estado: 'propuesta' }),
          cita('cancelada', '2026-11-18T11:00:00-05:00', { estado: 'cancelada' }),
          cita('liberada', '2026-11-18T12:00:00-05:00', { estado: 'liberada' }),
        ]),
        profesional('esp-2', 'Profesional Dos [EJEMPLO]', [cita('de-otra', '2026-11-17T09:00:00-05:00')]),
      ],
      bloqueosNegocio: [],
      reservasIa: [],
      ...parcial,
    };
  }

  function montar(datos: CalendarioAgenda, visibles: string[] = ['esp-1', 'esp-2']) {
    TestBed.configureTestingModule({ imports: [ListaAgendaComponent] });
    const fixture = TestBed.createComponent(ListaAgendaComponent);
    fixture.componentRef.setInput('calendario', datos);
    fixture.componentRef.setInput('visibles', new Set(visibles));
    fixture.componentRef.setInput('ahora', AHORA);
    fixture.detectChanges();
    return fixture;
  }

  const raiz = (fixture: ReturnType<typeof montar>) => fixture.nativeElement as HTMLElement;
  const citasEnPantalla = (fixture: ReturnType<typeof montar>) =>
    [...raiz(fixture).querySelectorAll<HTMLElement>('[data-cita]')].map(b => b.dataset['cita']);

  it('agrupa por día y en orden, con encabezado, conteo y «Hoy» en el día de hoy', () => {
    const fixture = montar(calendario());
    const dias = [...raiz(fixture).querySelectorAll<HTMLElement>('[data-dia]')];
    expect(dias.map(d => d.dataset['dia'])).toEqual(['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19']);
    expect(citasEnPantalla(fixture)).toEqual(['lunes', 'de-otra', 'miercoles-manana', 'miercoles-tarde', 'jueves']);

    const lunes = dias[0]!.querySelector('h3')!.textContent!.replace(/\s+/g, ' ').trim();
    expect(lunes).toBe('Lunes, 16 de noviembre · 1 cita');
    const miercoles = dias[2]!;
    expect(miercoles.classList).toContain('lista__dia--hoy');
    expect(miercoles.querySelector('.lista__hoy')?.textContent?.trim()).toBe('Hoy');
    expect(miercoles.querySelector('.lista__dia-conteo')?.textContent).toContain('2 citas');
  });

  it('cada fila lleva horas, cliente, profesional, tipo y el estado visual (sin llegar, por confirmar)', () => {
    const fixture = montar(calendario());
    const fila = raiz(fixture).querySelector<HTMLElement>('[data-cita="miercoles-manana"]')!;
    expect(fila.querySelector('.lista__horas')?.textContent?.trim()).toBe('8:00 – 8:30');
    expect(fila.querySelector('.lista__cliente')?.textContent?.trim()).toBe('Cliente miercoles-manana [EJEMPLO]');
    expect(fila.querySelector('.lista__profesional-nombre')?.textContent?.trim()).toBe('Profesional Uno [EJEMPLO]');
    expect(fila.querySelector('.lista__tipo')?.textContent?.trim()).toBe('Asesoría');
    // Propuesta de las 8:00 sin llegada a las 15:00: «Sin llegar».
    const estado = fila.querySelector<HTMLElement>('.lista__estado')!;
    expect(estado.dataset['estado']).toBe('sin_llegar');
    expect(estado.textContent?.trim()).toBe('Sin llegar');
    expect(raiz(fixture).querySelector('[data-cita="jueves"] .lista__estado')?.textContent?.trim()).toBe('Confirmada');
  });

  it('respeta los profesionales elegidos en la página', () => {
    const fixture = montar(calendario(), ['esp-2']);
    expect(citasEnPantalla(fixture)).toEqual(['de-otra']);
  });

  it('no muestra canceladas ni liberadas', () => {
    const fixture = montar(calendario());
    expect(citasEnPantalla(fixture)).not.toContain('cancelada');
    expect(citasEnPantalla(fixture)).not.toContain('liberada');
  });

  it('la búsqueda filtra por nombre de cliente, sin importar tildes ni mayúsculas', () => {
    const fixture = montar(calendario());
    const buscador = raiz(fixture).querySelector<HTMLInputElement>('[data-buscar]')!;
    buscador.value = 'maria';
    buscador.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(citasEnPantalla(fixture)).toEqual(['miercoles-tarde']);

    buscador.value = 'nadie se llama así';
    buscador.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(raiz(fixture).querySelector('[data-vacio]')?.textContent).toContain('Ninguna cliente coincide');
  });

  it('un clic en la fila emite abrirCita con esa cita', () => {
    const fixture = montar(calendario());
    const abiertas: CitaCalendario[] = [];
    fixture.componentInstance.abrirCita.subscribe(c => abiertas.push(c));
    raiz(fixture).querySelector<HTMLButtonElement>('[data-cita="jueves"]')!.click();
    expect(abiertas.map(c => c.id)).toEqual(['jueves']);
    // Es un botón: se alcanza con el teclado.
    expect(raiz(fixture).querySelector('[data-cita="jueves"]')?.tagName).toBe('BUTTON');
  });

  it('muestra la reserva de la IA como fila gris de solo lectura, en su día y su hora', () => {
    const fixture = montar(
      calendario({ reservasIa: [{ id: 'r-1', inicio: '2026-11-18T10:00:00-05:00', fin: '2026-11-18T10:30:00-05:00', estado: 'apartada' }] }),
    );
    const reserva = raiz(fixture).querySelector<HTMLElement>('[data-dia="2026-11-18"] [data-reserva]')!;
    expect(reserva).not.toBeNull();
    expect(reserva.tagName).not.toBe('BUTTON');
    expect(reserva.querySelector('.lista__cliente')?.textContent?.trim()).toBe('Reservada por la IA');
    // La reserva no suma al «N citas» del día.
    expect(raiz(fixture).querySelector('[data-dia="2026-11-18"] .lista__dia-conteo')?.textContent).toContain('2 citas');
  });

  it('sin citas en la semana dice «No hay citas esta semana»', () => {
    const fixture = montar(calendario({ profesionales: [], reservasIa: [] }));
    expect(raiz(fixture).querySelector('[data-dia]')).toBeNull();
    expect(raiz(fixture).querySelector('[data-vacio]')?.textContent?.trim()).toBe('No hay citas esta semana.');
  });
});
