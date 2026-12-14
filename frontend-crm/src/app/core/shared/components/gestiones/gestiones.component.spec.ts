import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { of, throwError } from 'rxjs';
import type { CitaVista, CodigoPermiso, InteraccionVista } from '@bizzgrowth-crm/contratos';
import { InteraccionesService } from '../../services/interacciones.service';
import { NotificadorService } from '../../services/notificador.service';
import { SesionService } from '../../services/sesion.service';
import { hoyNegocio, sumarDias } from '../../utilidades/formato';
import { opcionesDelSelector } from '../selector/selector.testing';
import { GestionesComponent } from './gestiones.component';

/**
 * Gestiones manuales del contact center en la ficha: se
 * registran con tipo, resultado y nota corta, y se listan con quién y cuándo.
 */

const CLIENTE = '11111111-1111-4111-8111-111111111111';

const PREVIA: InteraccionVista = {
  id: 'g-1',
  leadId: null,
  clienteId: CLIENTE,
  citaId: null,
  tipo: 'llamada_entrante',
  resultado: 'contesto',
  nota: 'Pregunta por precios',
  creadaPor: 'u-1',
  creadaPorNombre: 'Dayana',
  creadoEn: '2026-10-10T15:00:00.000Z',
};

describe('GestionesComponent', () => {
  let fixture: ComponentFixture<GestionesComponent>;
  let component: GestionesComponent;
  // Espías sueltos y no `SpyObj`: así `expect(listar)` no toma un método
  // separado de su objeto (regla unbound-method del linter).
  let listar: jasmine.Spy;
  let registrar: jasmine.Spy;
  let exito: jasmine.Spy;
  let fallo: jasmine.Spy;

  async function montar(permisos: CodigoPermiso[], citas: CitaVista[] = []): Promise<void> {
    listar = jasmine.createSpy('listar').and.returnValue(of({ items: [PREVIA], siguienteCursor: null }));
    registrar = jasmine.createSpy('registrar');
    exito = jasmine.createSpy('exito');
    fallo = jasmine.createSpy('error');

    await TestBed.configureTestingModule({
      imports: [GestionesComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: InteraccionesService, useValue: { listar, registrar } },
        { provide: NotificadorService, useValue: { exito, error: fallo } },
        { provide: SesionService, useValue: { puede: (permiso: CodigoPermiso) => permisos.includes(permiso) } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(GestionesComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('sujeto', 'clientes');
    fixture.componentRef.setInput('personaId', CLIENTE);
    fixture.componentRef.setInput('citas', citas);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  function raiz(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function boton(selector: string): HTMLButtonElement {
    const elemento = raiz().querySelector<HTMLButtonElement>(selector);
    if (!elemento) throw new Error(`no está ${selector}`);
    return elemento;
  }

  function enviar(): HTMLButtonElement {
    return boton('button[type="submit"]');
  }

  it('lista las gestiones de la persona con quién las registró', async () => {
    await montar(['cliente:leer']);
    expect(listar).toHaveBeenCalledOnceWith('clientes', CLIENTE);
    const filas = raiz().querySelectorAll('.historial__fila');
    expect(filas.length).toBe(1);
    expect(filas[0]?.textContent).toContain('Pregunta por precios');
    expect(filas[0]?.textContent).toContain('GESTIONES.POR');
  });

  it('no deja registrar sin tipo y resultado; con ambos envía tipo, resultado y la nota recortada', async () => {
    await montar(['cliente:leer']);
    const creada: InteraccionVista = { ...PREVIA, id: 'g-2', tipo: 'llamada_saliente', resultado: 'no_contesto', nota: 'Buzón' };
    registrar.and.returnValue(of(creada));

    expect(enviar().disabled).toBeTrue();
    boton('[data-tipo="llamada_saliente"]').click();
    fixture.detectChanges();
    expect(enviar().disabled).toBeTrue();
    boton('[data-resultado="no_contesto"]').click();
    component.nota = '  Buzón  ';
    fixture.detectChanges();
    expect(enviar().disabled).toBeFalse();

    enviar().click();
    fixture.detectChanges();

    expect(registrar).toHaveBeenCalledOnceWith('clientes', CLIENTE, {
      tipo: 'llamada_saliente',
      resultado: 'no_contesto',
      nota: 'Buzón',
      citaId: null,
    });
    expect(component.items().map(i => i.id)).toEqual(['g-2', 'g-1']);
    expect(component.tipo()).toBeNull();
    expect(component.resultado()).toBeNull();
    expect(component.nota).toBe('');
    expect(exito).toHaveBeenCalled();
  });

  it('«Volver a llamar» pide el día (mañana por defecto), lo envía y avisa a la ficha; el conteo suma por resultado', async () => {
    await montar(['cliente:leer']);
    // Sin traducciones cargadas, el rótulo es la clave: se compara con el que da el componente.
    const rotulo = (r: 'contesto' | 'volver_a_llamar') => component.etiquetaResultado(r).toLowerCase();
    expect(raiz().querySelector('[data-conteo]')!.textContent).toBe(`1 llamada · 1 ${rotulo('contesto')}`);
    const avisos: InteraccionVista[] = [];
    component.registrada.subscribe(g => avisos.push(g));
    const creada: InteraccionVista = { ...PREVIA, id: 'g-5', tipo: 'llamada_saliente', resultado: 'volver_a_llamar', nota: null };
    registrar.and.returnValue(of(creada));

    boton('[data-tipo="llamada_saliente"]').click();
    boton('[data-resultado="volver_a_llamar"]').click();
    fixture.detectChanges();
    const dia = raiz().querySelector<HTMLInputElement>('[data-volver-el]');
    expect(dia).not.toBeNull();
    expect(component.volverEl).toBe(sumarDias(hoyNegocio(), 1));
    component.volverEl = '';
    expect(component.listo()).withContext('sin día no se registra').toBeFalse();
    component.volverEl = sumarDias(hoyNegocio(), 3);
    component.registrar();

    expect(registrar).toHaveBeenCalledOnceWith('clientes', CLIENTE, {
      tipo: 'llamada_saliente',
      resultado: 'volver_a_llamar',
      nota: null,
      citaId: null,
      volverEl: sumarDias(hoyNegocio(), 3),
    });
    expect(avisos.map(g => g.id)).toEqual(['g-5']);
    fixture.detectChanges();
    expect(raiz().querySelector('[data-conteo]')!.textContent).toBe(`2 llamadas · 1 ${rotulo('contesto')} · 1 ${rotulo('volver_a_llamar')}`);
  });

  it('una nota vacía viaja como null', async () => {
    await montar(['cliente:leer']);
    registrar.and.returnValue(of({ ...PREVIA, id: 'g-3' }));
    component.tipo.set('llamada_entrante');
    component.resultado.set('agendo');
    component.nota = '   ';
    component.registrar();
    expect(registrar).toHaveBeenCalledOnceWith('clientes', CLIENTE, {
      tipo: 'llamada_entrante',
      resultado: 'agendo',
      nota: null,
      citaId: null,
    });
  });

  it('con citas abiertas se puede ligar la llamada a una; sin citas no hay selector', async () => {
    const abierta: CitaVista = {
      id: 'c-1',
      clienteId: CLIENTE,
      profesionalId: 'e-1',
      tipo: 'asesoria',
      motivo: 'Asesoría',
      inicio: '2026-10-15T14:00:00.000Z',
      fin: '2026-10-15T14:30:00.000Z',
      estado: 'propuesta',
      intentosConfirmacion: 0,
      creadaPor: null,
      canalCreacion: null,
      llamadasSinRespuesta: 0,
      ultimaLlamadaContestadaEn: null,
    };
    await montar(['cliente:leer'], [abierta]);
    const selector = raiz().querySelector<HTMLElement>('app-selector[name="citaId"]');
    expect(selector).not.toBeNull();
    expect(opcionesDelSelector(selector!).length).toBe(2);

    registrar.and.returnValue(of({ ...PREVIA, id: 'g-4', citaId: 'c-1' }));
    component.tipo.set('llamada_saliente');
    component.resultado.set('no_contesto');
    component.citaId = 'c-1';
    component.registrar();
    expect(registrar).toHaveBeenCalledOnceWith('clientes', CLIENTE, {
      tipo: 'llamada_saliente',
      resultado: 'no_contesto',
      nota: null,
      citaId: 'c-1',
    });
    expect(component.citaId).toBe('');

    TestBed.resetTestingModule();
    await montar(['cliente:leer']);
    expect(raiz().querySelector('app-selector[name="citaId"]')).toBeNull();
  });

  it('si el servidor rechaza, avisa con su mensaje y conserva lo escrito', async () => {
    await montar(['cliente:leer']);
    const error = { codigo: 'validacion', mensaje: 'Revisa la gestión.', detalles: [], solicitudId: null, estado: 422 };
    registrar.and.returnValue(throwError(() => error));
    component.tipo.set('llamada_saliente');
    component.resultado.set('contesto');
    component.nota = 'Algo';
    component.registrar();
    expect(fallo).toHaveBeenCalledWith(error);
    expect(component.guardando()).toBeFalse();
    expect(component.nota).toBe('Algo');
    expect(component.items().length).toBe(1);
  });

  it('las llamadas son parte de la ficha: van con el permiso del módulo de la persona, no con otro', async () => {
    await montar(['lead:leer']);
    expect(raiz().querySelector('form')).toBeNull();
    expect(listar).not.toHaveBeenCalled();

    TestBed.resetTestingModule();
    await montar([]);
    expect(raiz().querySelector('form')).toBeNull();
    expect(listar).not.toHaveBeenCalled();
  });
});
