import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import type { CodigoPermiso, ParaHoyVista, TareaContactoVista } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { TareasContactoService } from '../../../core/shared/services/tareas-contacto.service';
import { TareasDeHoyComponent } from './tareas-de-hoy.component';

/**
 * «Tareas y llamadas» de «Tu día» (Inicio): vencidas y de hoy, cada una con el enlace a la ficha de su persona; «Hecha» y «Mañana» la sacan de la
 * lista; «Todo el equipo» solo para quien puede verlo; sin poder escribir, sin botones.
 */

const HOY = '2026-11-27';

function tarea(id: string, extra: Partial<TareaContactoVista> = {}): TareaContactoVista {
  return {
    id,
    persona: { tipo: 'cliente', id: `p-${id}`, nombre: `Cliente ${id} [EJEMPLO]` },
    titulo: 'Llamar: no asistió a su cita',
    fecha: HOY,
    hora: null,
    responsable: null,
    origen: 'no_asistio',
    citaId: 'c-1',
    estado: 'pendiente',
    vencida: false,
    creadaPorNombre: null,
    creadoEn: '2026-11-27T13:00:00.000Z',
    cerradaEn: null,
    cerradaPorNombre: null,
    noAsistio: 0,
    ...extra,
  };
}

describe('TareasDeHoyComponent', () => {
  let fixture: ComponentFixture<TareasDeHoyComponent>;
  let paraHoy: jasmine.Spy;
  let cambiar: jasmine.Spy;

  async function montar(vista: Partial<ParaHoyVista>, permisos: CodigoPermiso[] = ['lead:leer', 'cliente:leer'], soloLectura = false): Promise<void> {
    paraHoy = jasmine.createSpy('paraHoy').and.callFake((alcance: 'mias' | 'todas') =>
      of({ hoy: HOY, vencidas: [], deHoy: [], alcance, puedeVerTodas: false, ...vista }),
    );
    cambiar = jasmine.createSpy('cambiar').and.returnValue(of(tarea('x')));
    await TestBed.configureTestingModule({
      imports: [TareasDeHoyComponent],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: TareasContactoService, useValue: { paraHoy, cambiar } },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error') } },
        { provide: SesionService, useValue: { puede: (p: CodigoPermiso) => permisos.includes(p), soloLectura: () => soloLectura } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(TareasDeHoyComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;

  it('muestra vencidas y de hoy, enlaza la ficha de la persona y marca la reincidencia', async () => {
    await montar({ vencidas: [tarea('a', { vencida: true, fecha: '2026-11-25' })], deHoy: [tarea('b', { noAsistio: 3, hora: '10:00' })] });
    expect(paraHoy).toHaveBeenCalledOnceWith('mias');
    expect(raiz().querySelectorAll('[data-vencidas] [data-tarea]').length).toBe(1);
    expect(raiz().querySelectorAll('[data-hoy] [data-tarea]').length).toBe(1);
    const enlace = raiz().querySelector<HTMLAnchorElement>('[data-tarea="b"] [data-persona]')!;
    expect(enlace.getAttribute('href')).toBe('/panel/clientes?ficha=p-b');
    expect(raiz().querySelector('[data-tarea="b"]')!.textContent).toContain('Hoy, 10:00');
    expect(raiz().querySelector('[data-tarea="b"] [data-reincide]')!.textContent).toContain('No asistió a 3 citas');
    expect(raiz().querySelector('[data-resumen]')!.textContent).toContain('1 para hoy · 1 vencida');
    expect(raiz().querySelector('[data-bloque="tareas"]')).not.toBeNull();
  });

  it('«Hecha» y «Mañana» la sacan de la lista', async () => {
    await montar({ deHoy: [tarea('a'), tarea('b')] });
    raiz().querySelector<HTMLButtonElement>('[data-tarea="a"] [data-hecha]')!.click();
    fixture.detectChanges();
    expect(cambiar).toHaveBeenCalledWith(jasmine.objectContaining({ id: 'a', persona: jasmine.objectContaining({ tipo: 'cliente', id: 'p-a' }) }), { estado: 'hecha' });
    raiz().querySelector<HTMLButtonElement>('[data-tarea="b"] [data-manana]')!.click();
    fixture.detectChanges();
    expect(cambiar).toHaveBeenCalledWith(jasmine.objectContaining({ id: 'b' }), { fecha: '2026-11-28' });
    expect(raiz().querySelectorAll('[data-tarea]').length).toBe(0);
  });

  it('«Todo el equipo» solo aparece para quien puede verlo y vuelve a pedir la lista', async () => {
    await montar({ deHoy: [tarea('a')] });
    expect(raiz().querySelector('[data-alcance]')).toBeNull();
    TestBed.resetTestingModule();
    await montar({ deHoy: [tarea('a')], puedeVerTodas: true });
    raiz().querySelector<HTMLButtonElement>('[data-todas]')!.click();
    expect(paraHoy).toHaveBeenCalledWith('todas');
  });

  it('sin poder escribir en el módulo de la persona, sin botones; sin tareas, el aviso de que no hay nada', async () => {
    await montar({ deHoy: [tarea('a')] }, ['cliente:leer'], true);
    expect(raiz().querySelector('[data-hecha]')).toBeNull();
    TestBed.resetTestingModule();
    await montar({});
    expect(raiz().textContent).toContain('Nada pendiente para hoy');
  });
});
