import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import type { AsesorasChatwootVista } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { elegirOpcion, opcionesDelSelector, valorDelSelector } from '../../../core/shared/components/selector/selector.testing';
import { AsesorasChatwootComponent } from './asesoras-chatwoot.component';
import { EquiposPipelineService } from './equipos.service';

/** «Asesoras en Chatwoot» en la vista «Equipos» del Pipeline. */
const VISTA: AsesorasChatwootVista = {
  chatwoot: { conectado: true, error: null },
  agentes: [
    { id: 11, nombre: 'Ana Chatwoot [EJEMPLO]' },
    { id: 12, nombre: 'Bea Chatwoot [EJEMPLO]' },
  ],
  usuarios: [
    { usuarioId: 'u-1', nombre: 'Persona Ejemplo Uno', chatwootUserId: 11 },
    { usuarioId: 'u-2', nombre: 'Persona Ejemplo Dos', chatwootUserId: null },
  ],
};

describe('AsesorasChatwootComponent', () => {
  let fixture: ComponentFixture<AsesorasChatwootComponent>;
  let servicio: { asesorasChatwoot: jasmine.Spy; vincularAsesora: jasmine.Spy };
  let notificador: Record<'exito' | 'error', jasmine.Spy>;

  async function montar(vista: AsesorasChatwootVista | 'falla' = VISTA): Promise<void> {
    servicio = {
      asesorasChatwoot: jasmine
        .createSpy('asesorasChatwoot')
        .and.returnValue(vista === 'falla' ? throwError(() => ({ codigo: 'prohibido', mensaje: 'No tienes permiso.' })) : of(vista)),
      vincularAsesora: jasmine.createSpy('vincularAsesora'),
    };
    notificador = { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error') };
    await TestBed.configureTestingModule({
      imports: [AsesorasChatwootComponent],
      providers: [
        { provide: EquiposPipelineService, useValue: servicio },
        { provide: NotificadorService, useValue: notificador },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AsesorasChatwootComponent);
    fixture.detectChanges();
  }

  const raiz = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const selector = (usuarioId: string): HTMLElement =>
    raiz().querySelector(`[data-usuario="${usuarioId}"] app-selector[data-prueba="usuario-chatwoot"]`) as HTMLElement;
  function elegir(usuarioId: string, valor: string): void {
    elegirOpcion(selector(usuarioId), undefined, valor);
    fixture.detectChanges();
  }

  it('una fila por persona del CRM con su usuario de Chatwoot elegido; el de otra persona no se puede elegir', async () => {
    await montar();
    expect(raiz().querySelectorAll('[data-prueba="fila-asesora"]').length).toBe(2);
    expect(valorDelSelector(selector('u-1'))).toBe('11');
    const segunda = selector('u-2');
    expect(valorDelSelector(segunda)).toBe('');
    const ana = opcionesDelSelector(segunda).find(o => o.valor === '11')!;
    expect(ana.deshabilitada).toBeTrue();
    expect(ana.texto).toContain('ya vinculado');
  });

  it('F5: la sugerida se vincula con un clic, varias con «Vincular las N sugeridas», y se ve quién está solo en Chatwoot', async () => {
    await montar({
      ...VISTA,
      agentes: [...VISTA.agentes, { id: 13, nombre: 'Cami Chatwoot [EJEMPLO]' }, { id: 14, nombre: 'Dani Chatwoot [EJEMPLO]' }],
      usuarios: [
        { usuarioId: 'u-1', nombre: 'Persona Ejemplo Uno', chatwootUserId: 11 },
        { usuarioId: 'u-2', nombre: 'Persona Ejemplo Dos', chatwootUserId: null, sugeridoId: 12 },
        { usuarioId: 'u-3', nombre: 'Persona Ejemplo Tres', chatwootUserId: null, sugeridoId: 13 },
      ],
    });
    const fila = (id: string) => raiz().querySelector(`[data-usuario="${id}"] [data-prueba="vincular-sugerido"]`) as HTMLButtonElement | null;
    expect(fila('u-1')).toBeNull();
    expect(fila('u-2')!.textContent).toContain('Vincular con Bea Chatwoot');
    expect(raiz().querySelector('[data-prueba="chatwoot-sin-persona"]')!.textContent).toContain('Dani Chatwoot');

    servicio.vincularAsesora.and.callFake((usuarioId: string, chatwootUserId: number) => of({ usuarioId, chatwootUserId }));
    fila('u-2')!.click();
    fixture.detectChanges();
    expect(servicio.vincularAsesora).toHaveBeenCalledWith('u-2', 12);
    expect(fila('u-2')).toBeNull();

    servicio.vincularAsesora.calls.reset();
    fixture.componentInstance.vincularSugeridas();
    fixture.detectChanges();
    expect(servicio.vincularAsesora.calls.allArgs()).toEqual([['u-3', 13]]);
  });

  it('elegir guarda al momento; «Sin vincular» manda null', async () => {
    await montar();
    servicio.vincularAsesora.and.returnValue(of({ usuarioId: 'u-2', chatwootUserId: 12 }));
    elegir('u-2', '12');
    expect(servicio.vincularAsesora).toHaveBeenCalledWith('u-2', 12);
    expect(notificador.exito).toHaveBeenCalled();

    servicio.vincularAsesora.and.returnValue(of({ usuarioId: 'u-1', chatwootUserId: null }));
    elegir('u-1', '');
    expect(servicio.vincularAsesora).toHaveBeenCalledWith('u-1', null);
  });

  it('si Chatwoot no responde lo dice, y un fallo al guardar vuelve a leer lo del servidor', async () => {
    await montar({ ...VISTA, chatwoot: { conectado: false, error: 'Chatwoot no respondió.' }, agentes: [] });
    expect(raiz().querySelector('[data-prueba="chatwoot-sin-conexion"]')?.textContent).toContain('Chatwoot no respondió.');
    // El vínculo que ya existe se sigue viendo aunque Chatwoot no responda.
    expect(valorDelSelector(selector('u-1'))).toBe('11');

    servicio.vincularAsesora.and.returnValue(throwError(() => ({ codigo: 'conflicto', mensaje: 'Ese usuario de Chatwoot ya está vinculado a otra persona.' })));
    elegir('u-1', '');
    expect(notificador.error).toHaveBeenCalled();
    expect(servicio.asesorasChatwoot).toHaveBeenCalledTimes(2);
  });

  it('sin permiso o sin conexión con el CRM, dice por qué', async () => {
    await montar('falla');
    expect(raiz().querySelector('[data-prueba="fallo-asesoras"]')?.textContent).toContain('No tienes permiso.');
  });
});
