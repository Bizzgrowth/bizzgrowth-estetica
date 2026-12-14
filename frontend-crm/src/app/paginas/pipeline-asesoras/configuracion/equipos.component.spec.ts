import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of, throwError } from 'rxjs';
import type { EquipoVista } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { elegirOpcion } from '../../../core/shared/components/selector/selector.testing';
import { EquiposComponent } from './equipos.component';
import { EquiposPipelineService } from './equipos.service';

/**
 * Vista «Equipos» del Pipeline. Datos de ejemplo, sin
 * personas reales. Lo que se fija: crear un equipo manda lo del formulario,
 * las personas se guardan como lista completa, el área no se cambia y la
 * vista incluye «Asesoras en Chatwoot» (lo prueba su spec). Qué equipos ven
 * cada pipeline se elige en el modal del pipeline (`modal-pipeline`), y los
 * disparadores y registros son de «Automatizaciones»: aquí ya no están.
 */

const EQUIPOS: EquipoVista[] = [
  { id: 'q-cc', nombre: 'Contact center [EJEMPLO]', area: 'contact_center', activo: true, miembros: [{ usuarioId: 'u-1', nombre: 'Persona Ejemplo Uno' }] },
  { id: 'q-rec', nombre: 'Recepción [EJEMPLO]', area: 'recepcion', activo: false, miembros: [] },
];

type Metodo = keyof EquiposPipelineService;

describe('EquiposComponent (vista «Equipos» del Pipeline)', () => {
  let fixture: ComponentFixture<EquiposComponent>;
  let servicio: Record<Metodo, jasmine.Spy>;
  let notificador: Record<'exito' | 'error' | 'aviso', jasmine.Spy>;

  async function montar(equipos = of(EQUIPOS)): Promise<void> {
    const metodos: Metodo[] = ['equipos', 'candidatos', 'crearEquipo', 'editarEquipo', 'fijarMiembros', 'asesorasChatwoot', 'vincularAsesora'];
    servicio = Object.fromEntries(metodos.map(m => [m, jasmine.createSpy(m)])) as Record<Metodo, jasmine.Spy>;
    servicio.equipos.and.returnValue(equipos);
    servicio.candidatos.and.returnValue(of([{ usuarioId: 'u-1', nombre: 'Persona Ejemplo Uno' }, { usuarioId: 'u-2', nombre: 'Persona Ejemplo Dos' }]));
    servicio.asesorasChatwoot.and.returnValue(of({ chatwoot: { conectado: true, error: null }, agentes: [], usuarios: [] }));
    notificador = { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error'), aviso: jasmine.createSpy('aviso') };

    await TestBed.configureTestingModule({
      imports: [EquiposComponent],
      providers: [
        provideNoopAnimations(),
        { provide: EquiposPipelineService, useValue: servicio },
        { provide: NotificadorService, useValue: notificador },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(EquiposComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = (): HTMLElement => fixture.nativeElement as HTMLElement;

  function enviar(formulario: HTMLFormElement): void {
    formulario.dispatchEvent(new SubmitEvent('submit', { cancelable: true }));
    fixture.detectChanges();
  }

  it('enseña los equipos con su área (que no se cambia) y las asesoras en Chatwoot; sin cabecera propia ni pipelines', async () => {
    await montar();
    expect(Array.from(raiz().querySelectorAll<HTMLElement>('[data-prueba="equipo"]')).map(e => e.dataset.equipo)).toEqual(['q-cc', 'q-rec']);
    expect(raiz().querySelector('[data-equipo="q-cc"] .eq-area')?.textContent).toContain('Contact center · leads');
    expect(raiz().querySelector('[data-equipo="q-rec"]')?.classList).toContain('eq-equipo--inactivo');
    expect(raiz().querySelector('app-asesoras-chatwoot [data-prueba="asesoras-chatwoot"]')).not.toBeNull();
    expect(raiz().querySelector('app-cabecera-pagina')).withContext('la cabecera es la del Pipeline').toBeNull();
    for (const viejo of ['acceso', 'acciones', 'registro', 'gestion-pipelines']) {
      expect(raiz().querySelector(`[data-prueba="${viejo}"]`)).withContext(viejo).toBeNull();
    }
    expect(raiz().textContent).toContain('se elige al editar el pipeline');
  });

  it('crear un equipo manda nombre y área; las personas se guardan como lista completa', async () => {
    await montar();
    servicio.crearEquipo.and.returnValue(of({ id: 'q-nuevo', nombre: 'Aplicaciones [EJEMPLO]', area: 'aplicaciones', activo: true, miembros: [] }));
    const nuevo = raiz().querySelector<HTMLFormElement>('[data-prueba="nuevo-equipo"]')!;
    nuevo.querySelector<HTMLInputElement>('input[name="nombre"]')!.value = 'Aplicaciones [EJEMPLO]';
    elegirOpcion(nuevo, 'app-selector[name="area"]', 'aplicaciones');
    fixture.detectChanges();
    enviar(nuevo);
    expect(servicio.crearEquipo).toHaveBeenCalledOnceWith({ nombre: 'Aplicaciones [EJEMPLO]', area: 'aplicaciones' });

    // QA #10: un solo «Guardar» por equipo; si solo cambiaron las personas, solo se mandan las personas.
    servicio.fijarMiembros.and.returnValue(of({ ...EQUIPOS[0], miembros: [] }));
    const formulario = raiz().querySelector<HTMLFormElement>('[data-equipo="q-cc"] [data-prueba="equipo-formulario"]')!;
    expect(raiz().querySelectorAll('[data-equipo="q-cc"] button[type="submit"]').length).withContext('un solo Guardar').toBe(1);
    const casillas = Array.from(formulario.querySelectorAll<HTMLInputElement>('[data-prueba="miembros"] input[name="usuario"]'));
    expect(casillas.map(c => [c.value, c.checked])).toEqual([['u-1', true], ['u-2', false]]);
    casillas[0].checked = false;
    casillas[1].checked = true;
    enviar(formulario);
    expect(servicio.fijarMiembros).toHaveBeenCalledOnceWith('q-cc', ['u-2']);
    expect(servicio.editarEquipo).not.toHaveBeenCalled();
    expect(notificador.exito).toHaveBeenCalledWith('Equipo guardado.');
  });

  it('renombrar y desactivar un equipo manda nombre y activo (y no las personas si no cambiaron)', async () => {
    await montar();
    servicio.editarEquipo.and.returnValue(of({ ...EQUIPOS[0], nombre: 'Contact center mañana [EJEMPLO]', activo: false }));
    const datos = raiz().querySelector<HTMLFormElement>('[data-equipo="q-cc"] [data-prueba="equipo-formulario"]')!;
    datos.querySelector<HTMLInputElement>('input[name="nombre"]')!.value = 'Contact center mañana [EJEMPLO]';
    datos.querySelector<HTMLInputElement>('input[name="activo"]')!.checked = false;
    enviar(datos);
    expect(servicio.editarEquipo).toHaveBeenCalledOnceWith('q-cc', { nombre: 'Contact center mañana [EJEMPLO]', activo: false });
    expect(servicio.fijarMiembros).not.toHaveBeenCalled();
    expect(notificador.exito).toHaveBeenCalledWith('Equipo guardado.');
  });

  it('sin cambios no manda nada y lo dice', async () => {
    await montar();
    enviar(raiz().querySelector<HTMLFormElement>('[data-equipo="q-cc"] [data-prueba="equipo-formulario"]')!);
    expect(servicio.editarEquipo).not.toHaveBeenCalled();
    expect(servicio.fijarMiembros).not.toHaveBeenCalled();
    expect(notificador.aviso).toHaveBeenCalledWith('No hay cambios que guardar.');
  });

  it('sin permiso (403) lo dice y deja reintentar', async () => {
    await montar(throwError(() => ({ codigo: 'permiso', mensaje: 'No.', detalles: [], solicitudId: null, estado: 403 })));
    expect(raiz().textContent).toContain('Tu usuario no tiene permiso para administrar los pipelines.');
  });
});
