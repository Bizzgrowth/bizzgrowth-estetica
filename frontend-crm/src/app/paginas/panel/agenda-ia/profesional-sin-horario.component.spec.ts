import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import type { AvisoProfesionalesSinHorarioAgendaIa } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { AYUDA_SIN_HORARIO, ProfesionalSinHorarioAgendaIaComponent } from './profesional-sin-horario.component';

/**
 * «Reglas de la agenda de la IA › Profesionales sin horario cargado». Sí por defecto (como hasta hoy); al elegir
 * No, antes de guardar, el aviso con los servicios que se quedarían sin cupos y un enlace a «Agenda» por cada
 * profesional sin horario; guardar manda solo la opción. Sin permiso para administrar, sin botón (la API responde 403).
 * Datos [EJEMPLO]; nada sale a la red.
 */

const AVISO: AvisoProfesionalesSinHorarioAgendaIa = {
  profesionalSinHorarioDisponible: true,
  profesionales: [{ id: 'e-1', nombre: 'Profesional Sin Horario [EJEMPLO]' }],
  servicios: [{ id: 'p-1', nombre: 'Peeling [EJEMPLO]' }, { id: 'p-2', nombre: 'Láser [EJEMPLO]' }],
};

describe('ProfesionalSinHorarioAgendaIaComponent', () => {
  let fixture: ComponentFixture<ProfesionalSinHorarioAgendaIaComponent>;
  let http: HttpTestingController;
  let exito: jasmine.Spy;

  async function montar(administrar = true, aviso: AvisoProfesionalesSinHorarioAgendaIa = AVISO): Promise<void> {
    exito = jasmine.createSpy('exito');
    await TestBed.configureTestingModule({
      imports: [ProfesionalSinHorarioAgendaIaComponent],
      providers: [
        provideNoopAnimations(),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: NotificadorService, useValue: { exito, error: jasmine.createSpy('error'), aviso: jasmine.createSpy('aviso') } },
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(ProfesionalSinHorarioAgendaIaComponent);
    fixture.componentRef.setInput('puedeAdministrar', administrar);
    fixture.detectChanges();
    http.expectOne(r => r.url.endsWith('/api/agenda-ia/profesionales-sin-horario') && r.method === 'GET').flush(aviso);
    await fixture.whenStable();
    fixture.detectChanges();
  }

  afterEach(() => http.verify());

  const el = () => fixture.nativeElement as HTMLElement;

  it('en Sí (lo de hoy) no muestra el aviso ni el botón de guardar, y la ayuda explica las dos opciones', async () => {
    await montar();
    expect((el().querySelector('[data-sin-horario="si"]') as HTMLInputElement).checked).toBeTrue();
    expect(el().querySelector('[data-aviso-sin-horario]')).toBeNull();
    expect(el().querySelector('[data-guardar-sin-horario]')).toBeNull();
    expect(AYUDA_SIN_HORARIO).toContain('cuenta como disponible en todo el horario del negocio');
    expect(AYUDA_SIN_HORARIO).toContain('pasa la conversación a una asesora con una nota');
  });

  it('al elegir No, ANTES de guardar, avisa qué servicios se quedan sin cupos y enlaza a «Agenda» por profesional', async () => {
    await montar();
    (el().querySelector('[data-sin-horario="no"]') as HTMLInputElement).click();
    fixture.detectChanges();
    const aviso = el().querySelector('[data-aviso-sin-horario]') as HTMLElement;
    expect(aviso.textContent).toContain('Estos servicios se quedarían sin cupos: Peeling [EJEMPLO], Láser [EJEMPLO].');
    const enlace = aviso.querySelector('[data-profesional-sin-horario="e-1"] a[data-cargar-horario]') as HTMLAnchorElement;
    expect(enlace.getAttribute('href')).toBe('/panel/agenda/horario-profesionales?profesional=e-1');
    (el().querySelector('[data-guardar-sin-horario]') as HTMLButtonElement).click();
    const patch = http.expectOne(r => r.url.endsWith('/api/agenda-ia/ajustes') && r.method === 'PATCH');
    expect(patch.request.body).toEqual({ profesionalSinHorarioDisponible: false });
    patch.flush({});
    http.expectOne(r => r.url.endsWith('/api/agenda-ia/profesionales-sin-horario')).flush({ ...AVISO, profesionalSinHorarioDisponible: false });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(exito).toHaveBeenCalled();
    // Guardado en No, el aviso sigue mientras siga así.
    expect(el().querySelector('[data-aviso-sin-horario]')).not.toBeNull();
    expect(el().querySelector('[data-guardar-sin-horario]')).toBeNull();
  });

  it('sin permiso para administrar: las opciones están deshabilitadas y no hay botón', async () => {
    await montar(false, { ...AVISO, profesionalSinHorarioDisponible: false });
    expect((el().querySelector('fieldset') as HTMLFieldSetElement).disabled).toBeTrue();
    expect(el().querySelector('[data-aviso-sin-horario]')).not.toBeNull();
    expect(el().querySelector('[data-guardar-sin-horario]')).toBeNull();
  });
});
