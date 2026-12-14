import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import type { ProfesionalAgenda, ProfesionalesAgenda, FilaMatrizRouting } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { cambiosDeMatriz, FormularioProfesionalComponent } from './formulario-profesional.component';
import { HorarioProfesionalesComponent } from './horario-profesionales.component';
import { BloqueoProfesionalComponent, peticionBloqueo } from './bloqueo-profesional.component';
import type { BloqueoProfesional } from '../../../core/shared/services/agenda.service';

/**
 * «Agenda › Horario de los profesionales». Abre el profesional del enlace (`?profesional=`), muestra
 * «Sin horario cargado» si no tiene, y guarda la semana con `PUT profesionales/:id/jornada`.: la lista sale de
 * `GET agenda/profesionales` (con o sin usuario del CRM); quien la administra (`puedeGestionar`, lo mismo que la API)
 * agrega, edita, desactiva y, sin citas, borra. Datos [EJEMPLO]; nada sale a la red.
 */

function profesional(id: string, extra: Partial<ProfesionalAgenda> = {}): ProfesionalAgenda {
  return {
    id,
    nombre: `Profesional ${id} [EJEMPLO]`,
    color: '#2c4b86',
    colorElegido: null,
    activo: true,
    usuarioId: null,
    usuarioNombre: null,
    servicios: [],
    citas: 0,
    tieneHorario: false,
    llenarDesde: null,
    ...extra,
  };
}

const LISTA: ProfesionalesAgenda = {
  items: [profesional('e-1', { citas: 3, tieneHorario: true }), profesional('e-2'), profesional('e-3', { activo: false })],
  puedeGestionar: true,
  usuariosLibres: [],
};

describe('HorarioProfesionalesComponent', () => {
  let fixture: ComponentFixture<HorarioProfesionalesComponent>;
  let http: HttpTestingController;
  let dialogo: { open: jasmine.Spy };
  let respuestaDialogo: unknown;

  async function montar(m: { escribe?: boolean; lista?: ProfesionalesAgenda; bloqueos?: BloqueoProfesional[]; jornada?: [number, string, string][] } = {}): Promise<void> {
    respuestaDialogo = false;
    dialogo = { open: jasmine.createSpy('open').and.callFake(() => ({ afterClosed: () => of(respuestaDialogo) })) };
    await TestBed.configureTestingModule({
      imports: [HorarioProfesionalesComponent],
      providers: [
        provideNoopAnimations(),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({ profesional: 'e-2' }) } } },
        { provide: SesionService, useValue: { puede: () => true, soloLectura: () => m.escribe === false } },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error'), aviso: jasmine.createSpy('aviso') } },
      ],
    })
      .overrideComponent(HorarioProfesionalesComponent, { add: { providers: [{ provide: MatDialog, useValue: dialogo }] } })
      .compileComponents();
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(HorarioProfesionalesComponent);
    fixture.detectChanges();
    http.expectOne(r => r.url.endsWith('/api/agenda/profesionales') && r.method === 'GET').flush(m.lista ?? LISTA);
    http.expectOne(r => r.url.endsWith('/api/agenda/bloqueos') && r.params.get('profesionalId') === 'e-2').flush({ items: m.bloqueos ?? [], siguienteCursor: null });
    http.expectOne(r => r.url.endsWith('/api/profesionales/e-2/disponibilidad')).flush({
      items: (m.jornada ?? []).map(([diaSemana, horaInicio, horaFin], i) => ({ id: `d${i}`, profesionalId: 'e-2', diaSemana, horaInicio, horaFin, tipo: 'habitual' })),
      siguienteCursor: null,
    });
    await fixture.whenStable();
    fixture.detectChanges();
  }

  function bloqueo(id: string, extra: Partial<BloqueoProfesional>): BloqueoProfesional {
    return {
      id, profesionalId: 'e-2', clase: 'puntual', inicio: null, fin: null, diaSemana: null, horaInicio: null, horaFin: null,
      tipo: 'vacaciones', motivo: null, creadoEn: '2026-11-01T00:00:00.000Z', ...extra,
    };
  }

  afterEach(() => http.verify());

  const el = () => fixture.nativeElement as HTMLElement;
  const boton = (selector: string) => el().querySelector<HTMLButtonElement>(selector);

  it('abre el profesional del enlace, dice que no tiene horario y guarda solo los días marcados', async () => {
    await montar();
    expect(el().querySelector('[data-profesional="e-2"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(el().querySelector('[data-sin-horario]')?.textContent).toContain('Sin horario cargado');
    const martes = el().querySelector('[data-dia="2"]') as HTMLElement;
    (martes.querySelector('input[type="checkbox"]') as HTMLInputElement).click();
    fixture.detectChanges();
    const [desde, hasta] = Array.from(martes.querySelectorAll('input[type="time"]')) as HTMLInputElement[];
    desde!.value = '09:00';
    desde!.dispatchEvent(new Event('change'));
    hasta!.value = '13:00';
    hasta!.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    boton('[data-guardar-horario]')!.click();
    const put = http.expectOne(r => r.url.endsWith('/api/profesionales/e-2/jornada') && r.method === 'PUT');
    expect(put.request.body).toEqual({ dias: [{ diaSemana: 2, horaInicio: '09:00', horaFin: '13:00' }], llenarDesde: null });
    put.flush({ items: [], siguienteCursor: null });
  });

  it('«Llenar el día desde»: muestra la hora guardada, cambiarla deja guardar y «Quitar» la manda vacía', async () => {
    await montar({ lista: { ...LISTA, items: [profesional('e-2', { llenarDesde: '09:00' })] } });
    const campo = el().querySelector<HTMLInputElement>('[data-llenar-desde]')!;
    expect(campo.value).toBe('09:00');
    expect(el().textContent).toContain('solo se ofrecen cuando ese día ya no queda ninguna libre desde esta hora');
    expect(boton('[data-guardar-horario]')!.disabled).toBeTrue();
    campo.value = '14:00';
    campo.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    boton('[data-guardar-horario]')!.click();
    let put = http.expectOne(r => r.url.endsWith('/api/profesionales/e-2/jornada') && r.method === 'PUT');
    expect(put.request.body).toEqual({ dias: [], llenarDesde: '14:00' });
    put.flush({ items: [], siguienteCursor: null });
    fixture.detectChanges();
    expect(boton('[data-guardar-horario]')!.disabled).toBeTrue();
    boton('[data-quitar-llenar]')!.click();
    fixture.detectChanges();
    boton('[data-guardar-horario]')!.click();
    put = http.expectOne(r => r.url.endsWith('/api/profesionales/e-2/jornada') && r.method === 'PUT');
    expect(put.request.body).toEqual({ dias: [], llenarDesde: null });
    put.flush({ items: [], siguienteCursor: null });
  });

  it('muestra TODAS las franjas de cada día (no solo la primera) y al guardar no se pierde ninguna', async () => {
    await montar({ jornada: [[1, '08:00', '09:00'], [1, '09:00', '13:00'], [1, '14:00', '18:00'], [6, '08:00', '12:00']] });
    const lunes = el().querySelector('[data-dia="1"]') as HTMLElement;
    const horas = Array.from(lunes.querySelectorAll<HTMLInputElement>('input[type="time"]')).map(i => i.value);
    expect(horas).toEqual(['08:00', '09:00', '09:00', '13:00', '14:00', '18:00']);
    expect(el().querySelector('[data-dia="0"]')?.textContent).toContain('No atiende');
    // Otra franja el sábado (la tarde) y quitar la primera del lunes.
    (el().querySelector('[data-dia="6"] [data-otra-franja]') as HTMLButtonElement).click();
    fixture.detectChanges();
    (lunes.querySelector('[data-quitar-franja]') as HTMLButtonElement).click();
    fixture.detectChanges();
    boton('[data-guardar-horario]')!.click();
    const put = http.expectOne(r => r.url.endsWith('/api/profesionales/e-2/jornada') && r.method === 'PUT');
    expect(put.request.body).toEqual({
      dias: [
        { diaSemana: 1, horaInicio: '09:00', horaFin: '13:00' },
        { diaSemana: 1, horaInicio: '14:00', horaFin: '18:00' },
        { diaSemana: 6, horaInicio: '08:00', horaFin: '12:00' },
        { diaSemana: 6, horaInicio: '13:00', horaFin: '16:00' },
      ],
      llenarDesde: null,
    });
    put.flush({ items: [], siguienteCursor: null });
  });

  it('dos franjas del mismo día que se pisan no dejan guardar y lo dice', async () => {
    await montar({ jornada: [[3, '08:00', '12:00'], [3, '14:00', '18:00']] });
    const miercoles = el().querySelector('[data-dia="3"]') as HTMLElement;
    const desdeTarde = miercoles.querySelectorAll<HTMLInputElement>('input[type="time"]')[2]!;
    desdeTarde.value = '11:00';
    desdeTarde.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(el().textContent).toContain('Miércoles: dos franjas se pisan.');
    expect(boton('[data-guardar-horario]')!.disabled).toBeTrue();
  });

  it('una hora de fin antes del inicio no deja guardar y lo dice', async () => {
    await montar();
    const lunes = el().querySelector('[data-dia="1"]') as HTMLElement;
    (lunes.querySelector('input[type="checkbox"]') as HTMLInputElement).click();
    fixture.detectChanges();
    const [, hasta] = Array.from(lunes.querySelectorAll('input[type="time"]')) as HTMLInputElement[];
    hasta!.value = '07:00';
    hasta!.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(el().textContent).toContain('Lunes: la hora de fin va después de la de inicio.');
    expect(boton('[data-guardar-horario]')!.disabled).toBeTrue();
  });

  it('quien solo lee la agenda no tiene botón de guardar ni de administrar', async () => {
    await montar({ escribe: false, lista: { ...LISTA, puedeGestionar: false } });
    expect(boton('[data-guardar-horario]')).toBeNull();
    expect(el().querySelector<HTMLInputElement>('[data-llenar-desde]')!.disabled).toBeTrue();
    expect(boton('[data-agregar-profesional]')).toBeNull();
    expect(boton('[data-editar-profesional]')).toBeNull();
    expect(boton('[data-bloquear]')).toBeNull();
  });

  it('bloqueos: lista los semanales y los que no han terminado, «Bloquear agenda» abre el panel y «Quitar» lo borra', async () => {
    await montar({
      bloqueos: [
        bloqueo('b-pasado', { inicio: '2020-01-01T13:00:00.000Z', fin: '2020-01-02T13:00:00.000Z' }),
        bloqueo('b-congreso', { tipo: 'congreso', motivo: 'Congreso [EJEMPLO]', inicio: '2099-03-10T13:00:00.000Z', fin: '2099-03-10T22:00:00.000Z' }),
        bloqueo('b-almuerzo', { clase: 'semanal', tipo: 'almuerzo', diaSemana: 1, horaInicio: '12:00', horaFin: '13:00' }),
      ],
    });
    const filas = Array.from(el().querySelectorAll('[data-bloqueo]')).map(f => f.getAttribute('data-bloqueo'));
    expect(filas).toEqual(['b-almuerzo', 'b-congreso']);
    expect(el().querySelector('[data-bloqueo="b-almuerzo"]')?.textContent).toContain('Cada lunes, 12:00 a 13:00');
    expect(el().querySelector('[data-bloqueo="b-congreso"]')?.textContent).toContain('Congreso [EJEMPLO]');

    boton('[data-bloquear]')!.click();
    const [componente, opciones] = dialogo.open.calls.mostRecent().args as [unknown, { data: { profesionalId: string } }];
    expect(componente).toBe(BloqueoProfesionalComponent);
    expect(opciones.data.profesionalId).toBe('e-2');

    respuestaDialogo = false;
    boton('[data-quitar-bloqueo="b-congreso"]')!.click();
    http.expectNone(r => r.method === 'DELETE');
    expect((dialogo.open.calls.mostRecent().args[1] as { data: { destructivo?: boolean } }).data.destructivo).toBeTrue();
    respuestaDialogo = true;
    boton('[data-quitar-bloqueo="b-congreso"]')!.click();
    http.expectOne(r => r.url.endsWith('/api/agenda/bloqueos/b-congreso') && r.method === 'DELETE').flush({ eliminado: true });
    fixture.detectChanges();
    expect(el().querySelector('[data-bloqueo="b-congreso"]')).toBeNull();
  });

  it('los desactivados van aparte; «Sin horario» en la lista; «Agregar profesional» abre el panel vacío', async () => {
    await montar();
    expect(el().querySelector('[data-profesional="e-2"] [data-lista-sin-horario]')).not.toBeNull();
    expect(el().querySelector('[data-profesional="e-1"] [data-lista-sin-horario]')).toBeNull();
    expect(el().querySelector('.horario__profesional--inactivo[data-profesional="e-3"]')).not.toBeNull();
    boton('[data-agregar-profesional]')!.click();
    const [componente, opciones] = dialogo.open.calls.mostRecent().args as [unknown, { data: { profesional: unknown } }];
    expect(componente).toBe(FormularioProfesionalComponent);
    expect(opciones.data.profesional).toBeNull();
  });

  it('sin citas se puede borrar (con confirmación); desactivar manda activo:false y recarga', async () => {
    await montar();
    respuestaDialogo = true;
    boton('[data-borrar-profesional]')!.click();
    http.expectOne(r => r.url.endsWith('/api/agenda/profesionales/e-2') && r.method === 'DELETE').flush({ borrado: true });
    http.expectOne(r => r.url.endsWith('/api/agenda/profesionales') && r.method === 'GET').flush({ ...LISTA, items: LISTA.items.filter(e => e.id !== 'e-2') });
    http.expectOne(r => r.url.endsWith('/api/agenda/bloqueos') && r.params.get('profesionalId') === 'e-1').flush({ items: [], siguienteCursor: null });
    http.expectOne(r => r.url.endsWith('/api/profesionales/e-1/disponibilidad')).flush({ items: [], siguienteCursor: null });
    await fixture.whenStable();
    fixture.detectChanges();
    // e-1 tiene citas: no se ofrece borrar, solo desactivar.
    expect(boton('[data-borrar-profesional]')).toBeNull();
    // Desactivar pregunta antes (sin rojo: se revierte con «Reactivar»); cancelado, no cambia nada.
    respuestaDialogo = false;
    boton('[data-activo-profesional]')!.click();
    http.expectNone(r => r.method === 'PATCH');
    const datos = (dialogo.open.calls.mostRecent().args[1] as { data: { titulo: string; destructivo?: boolean; mensaje: string } }).data;
    expect(datos.titulo).toContain('Desactivar');
    expect(datos.destructivo).toBeFalsy();
    expect(datos.mensaje).toContain('se conservan');
    respuestaDialogo = true;
    boton('[data-activo-profesional]')!.click();
    const patch = http.expectOne(r => r.url.endsWith('/api/agenda/profesionales/e-1') && r.method === 'PATCH');
    expect(patch.request.body).toEqual({ activo: false });
    patch.flush(profesional('e-1', { activo: false }));
    http.expectOne(r => r.url.endsWith('/api/agenda/profesionales') && r.method === 'GET').flush(LISTA);
  });
});

describe('peticionBloqueo', () => {
  const base = {
    profesionalId: 'e-1', tipo: 'vacaciones' as const, motivo: '  Viaje  ', modo: 'fechas' as const, desdeFecha: '2026-12-20',
    hastaFecha: '2026-12-27', todoElDia: true, desdeHora: '08:00', hastaHora: '12:00', diaSemana: 1,
  };

  it('unas fechas, todo el día: del inicio del primer día al final del último, en hora del negocio', () => {
    expect(peticionBloqueo(base)).toEqual({
      peticion: { profesionalId: 'e-1', tipo: 'vacaciones', motivo: 'Viaje', inicio: '2026-12-20T05:00:00.000Z', fin: '2026-12-28T05:00:00.000Z' },
    });
    expect(peticionBloqueo({ ...base, todoElDia: false })).toEqual({
      peticion: { profesionalId: 'e-1', tipo: 'vacaciones', motivo: 'Viaje', inicio: '2026-12-20T13:00:00.000Z', fin: '2026-12-27T17:00:00.000Z' },
    });
  });

  it('cada semana: día y horas; y dice por qué no sirve un rango al revés o un motivo largo', () => {
    expect(peticionBloqueo({ ...base, tipo: 'otro', modo: 'semanal', motivo: '', desdeHora: '12:00', hastaHora: '13:00' })).toEqual({
      peticion: { profesionalId: 'e-1', tipo: 'otro', motivo: null, diaSemana: 1, horaInicio: '12:00', horaFin: '13:00' },
    });
    expect(peticionBloqueo({ ...base, modo: 'semanal', desdeHora: '13:00', hastaHora: '12:00' })).toEqual({ error: 'La hora de fin va después de la de inicio.' });
    expect(peticionBloqueo({ ...base, hastaFecha: '2026-12-19' })).toEqual({ error: 'El último día no puede ser anterior al primero.' });
    expect('error' in peticionBloqueo({ ...base, motivo: 'x'.repeat(81) })).toBeTrue();
  });
});

describe('cambiosDeMatriz', () => {
  const matriz: FilaMatrizRouting[] = [
    { servicioId: 'p-1', servicio: 'Uno', profesionales: [{ profesionalId: 'otra', nombre: 'Otra', prioridad: 1 }] },
    { servicioId: 'p-2', servicio: 'Dos', profesionales: [{ profesionalId: 'yo', nombre: 'Yo', prioridad: 2 }, { profesionalId: 'otra', nombre: 'Otra', prioridad: 1 }] },
    { servicioId: 'p-3', servicio: 'Tres', profesionales: [] },
  ];

  it('solo cambia los servicios que ganan o pierden al profesional, sin mover el orden de los demás', () => {
    expect(cambiosDeMatriz(matriz, 'yo', new Set(['p-1', 'p-2']))).toEqual([{ servicioId: 'p-1', profesionales: ['otra', 'yo'] }]);
    expect(cambiosDeMatriz(matriz, 'yo', new Set(['p-3']))).toEqual([
      { servicioId: 'p-2', profesionales: ['otra'] },
      { servicioId: 'p-3', profesionales: ['yo'] },
    ]);
    expect(cambiosDeMatriz(matriz, 'yo', new Set(['p-2']))).toEqual([]);
  });
});
