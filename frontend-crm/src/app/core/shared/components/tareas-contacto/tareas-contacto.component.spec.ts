import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of } from 'rxjs';
import type { CodigoPermiso, TareaContactoVista } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../services/notificador.service';
import { SesionService } from '../../services/sesion.service';
import { TareasContactoService } from '../../services/tareas-contacto.service';
import { hoyNegocio, sumarDias } from '../../utilidades/formato';
import { SIN_RESPONSABLE, TareasContactoComponent, cuandoTarea } from './tareas-contacto.component';

/**
 * Tareas con fecha en la ficha de una persona: lista las pendientes (con el aviso de reincidencia), crea una para
 * mañana de quien la crea, la marca hecha o la pasa a mañana, y sin el módulo de la persona no pide nada.
 */

const LEAD = '22222222-2222-4222-8222-222222222222';

function tarea(extra: Partial<TareaContactoVista> = {}): TareaContactoVista {
  return {
    id: 't-1',
    persona: { tipo: 'lead', id: LEAD, nombre: 'Lead [EJEMPLO]' },
    titulo: 'Llamar',
    fecha: hoyNegocio(),
    hora: null,
    responsable: { id: 'u-1', nombre: 'Dayana' },
    origen: 'manual',
    citaId: null,
    estado: 'pendiente',
    vencida: false,
    creadaPorNombre: 'Dayana',
    creadoEn: '2026-11-20T15:00:00.000Z',
    cerradaEn: null,
    cerradaPorNombre: null,
    noAsistio: 0,
    ...extra,
  };
}

describe('TareasContactoComponent', () => {
  let fixture: ComponentFixture<TareasContactoComponent>;
  let component: TareasContactoComponent;
  let dePersona: jasmine.Spy;
  let crear: jasmine.Spy;
  let cambiar: jasmine.Spy;
  let responsables: jasmine.Spy;
  /** La confirmación compartida: responde `respuesta`. */
  let respuesta: boolean;
  let confirmaciones: jasmine.Spy;

  async function montar(permisos: CodigoPermiso[], tareas: TareaContactoVista[] = [tarea()], noAsistio = 0): Promise<void> {
    dePersona = jasmine.createSpy('dePersona').and.returnValue(of({ tareas, noAsistio, reincide: noAsistio >= 2 }));
    crear = jasmine.createSpy('crear');
    cambiar = jasmine.createSpy('cambiar');
    responsables = jasmine.createSpy('responsables').and.returnValue(of([{ id: 'u-1', nombre: 'Dayana' }, { id: 'u-2', nombre: 'Laura' }]));
    respuesta = false;
    confirmaciones = jasmine.createSpy('open').and.callFake(() => ({ afterClosed: () => of(respuesta) }));
    await TestBed.configureTestingModule({
      imports: [TareasContactoComponent],
      providers: [
        provideNoopAnimations(),
        { provide: TareasContactoService, useValue: { dePersona, crear, cambiar, responsables } },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error') } },
        {
          provide: SesionService,
          useValue: { puede: (p: CodigoPermiso) => permisos.includes(p), soloLectura: () => false, usuario: () => ({ id: 'u-1' }) },
        },
      ],
    })
      .overrideProvider(MatDialog, { useValue: { open: confirmaciones } })
      .compileComponents();
    fixture = TestBed.createComponent(TareasContactoComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('sujeto', 'leads');
    fixture.componentRef.setInput('personaId', LEAD);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;

  it('lista las pendientes con cuándo y responsable, y avisa si no asiste seguido', async () => {
    await montar(['lead:leer'], [tarea({ vencida: true, fecha: sumarDias(hoyNegocio(), -2) })], 2);
    expect(dePersona).toHaveBeenCalledOnceWith('leads', LEAD);
    const fila = raiz().querySelector('[data-tarea="t-1"]')!;
    expect(fila.textContent).toContain('Vencida');
    expect(fila.textContent).toContain('Dayana');
    expect(raiz().querySelector('[data-reincide]')!.textContent).toContain('No asistió a 2 citas');
  });

  it('«Nueva tarea» propone «Volver a llamar» mañana a nombre de quien la crea y la agrega a la lista', async () => {
    await montar(['lead:leer'], []);
    expect(raiz().querySelector('[data-sin-tareas]')).not.toBeNull();
    component.abrir();
    expect(component.titulo).toBe('Volver a llamar');
    expect(component.fecha).toBe(sumarDias(hoyNegocio(), 1));
    expect(component.responsable).toBe('u-1');
    expect(responsables).toHaveBeenCalled();
    crear.and.returnValue(of(tarea({ id: 't-9', titulo: 'Volver a llamar', fecha: component.fecha })));
    component.hora = '10:30';
    component.guardar();
    expect(crear).toHaveBeenCalledOnceWith('leads', LEAD, { titulo: 'Volver a llamar', fecha: sumarDias(hoyNegocio(), 1), hora: '10:30', responsableId: 'u-1' });
    expect(component.pendientes().map(t => t.id)).toEqual(['t-9']);
    expect(component.abierto()).toBeFalse();
  });

  it('«Cualquiera del equipo» viaja sin responsable; un día pasado no se envía', async () => {
    await montar(['lead:leer'], []);
    component.abrir();
    component.responsable = SIN_RESPONSABLE;
    component.fecha = sumarDias(hoyNegocio(), -1);
    component.guardar();
    expect(crear).not.toHaveBeenCalled();
    expect(component.error()).toContain('hoy o un día que venga');
    crear.and.returnValue(of(tarea({ id: 't-3', responsable: null })));
    component.fecha = hoyNegocio();
    component.guardar();
    expect(crear.calls.mostRecent().args[2].responsableId).toBeNull();
  });

  it('«Hecha» la cierra y «Mañana» la pasa al día siguiente', async () => {
    await montar(['lead:leer']);
    cambiar.and.returnValue(of(tarea({ estado: 'hecha', cerradaEn: '2026-11-27T15:00:00.000Z', cerradaPorNombre: 'Dayana' })));
    raiz().querySelector<HTMLButtonElement>('[data-hecha]')!.click();
    expect(cambiar).toHaveBeenCalledOnceWith(jasmine.objectContaining({ id: 't-1', persona: jasmine.objectContaining({ tipo: 'lead', id: LEAD }) }), { estado: 'hecha' });
    expect(component.pendientes().length).toBe(0);
    expect(component.cerradas().length).toBe(1);

    TestBed.resetTestingModule();
    await montar(['lead:leer']);
    cambiar.and.returnValue(of(tarea({ fecha: sumarDias(hoyNegocio(), 1) })));
    raiz().querySelector<HTMLButtonElement>('[data-posponer]')!.click();
    expect(cambiar).toHaveBeenCalledOnceWith(jasmine.objectContaining({ id: 't-1' }), { fecha: sumarDias(hoyNegocio(), 1) });
  });

  it('«Quitar» pregunta antes (sin rojo): cancelado no la quita; confirmado, la pasa a cerradas', async () => {
    await montar(['lead:leer']);
    raiz().querySelector<HTMLButtonElement>('[data-quitar]')!.click();
    expect(confirmaciones).toHaveBeenCalledTimes(1);
    const datos = confirmaciones.calls.mostRecent().args[1].data;
    expect(datos.destructivo).toBeFalsy();
    expect(datos.mensaje).toContain('«Reabrir»');
    expect(cambiar).not.toHaveBeenCalled();
    expect(component.pendientes().length).toBe(1);

    respuesta = true;
    cambiar.and.returnValue(of(tarea({ estado: 'cancelada', cerradaEn: '2026-11-27T15:00:00.000Z', cerradaPorNombre: 'Dayana' })));
    raiz().querySelector<HTMLButtonElement>('[data-quitar]')!.click();
    expect(cambiar).toHaveBeenCalledOnceWith(jasmine.objectContaining({ id: 't-1' }), { estado: 'cancelada' });
    expect(component.pendientes().length).toBe(0);
  });

  it('sin el módulo de la persona no pide nada ni pinta nada', async () => {
    await montar(['cliente:leer']);
    expect(dePersona).not.toHaveBeenCalled();
    expect(raiz().textContent.trim()).toBe('');
  });

  it('«Hoy», «Mañana» o la fecha, con la hora si la tiene', () => {
    const hoy = '2026-11-27';
    expect(cuandoTarea(hoy, null, hoy)).toBe('Hoy');
    expect(cuandoTarea('2026-11-28', '09:30', hoy)).toBe('Mañana, 09:30');
    expect(cuandoTarea('2026-12-03', null, hoy)).toContain('2026');
  });
});
