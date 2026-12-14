import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { of, throwError } from 'rxjs';
import type { EjecutadosDiaVista } from '@bizzgrowth-crm/contratos';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { OrdenesService } from '../../../core/shared/services/ordenes.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { hoyNegocio, pesos } from '../../../core/shared/utilidades/formato';
import { EjecutadosDiaComponent } from './ejecutados-dia.component';

/**
 * Listado diario de ítems ejecutados para gerencia: por día, con total
 * y exportación CSV generada (y auditada) por el servidor. Cada día va en la
 * caché común: volver a uno ya visto no lo vuelve a pedir al instante.
 */

const LISTADO: EjecutadosDiaVista = {
  dia: '2026-10-08',
  items: [
    {
      itemId: 'i-1',
      ordenId: 'o-1',
      ordenNumero: 12,
      estadoOrden: 'emitida',
      clienteId: 'p-1',
      clienteNombre: 'Marta Gómez',
      descripcion: 'Consultoría',
      cantidad: 2,
      precioUnitarioCop: 350_000,
      valorAplicadoCop: 700_000,
      ejecutadoEn: '2026-10-08T14:15:00.000Z',
      responsableId: 'u-1',
      responsableNombre: 'Clara',
    },
    {
      itemId: 'i-2',
      ordenId: 'o-1',
      ordenNumero: 12,
      estadoOrden: 'emitida',
      clienteId: 'p-1',
      clienteNombre: 'Marta Gómez',
      descripcion: 'Hilos',
      cantidad: 1,
      precioUnitarioCop: 1_200_000,
      valorAplicadoCop: 1_200_000,
      ejecutadoEn: '2026-10-08T16:00:00.000Z',
      responsableId: null,
      responsableNombre: null,
    },
  ],
  totalCop: 1_900_000,
};

describe('EjecutadosDiaComponent', () => {
  let fixture: ComponentFixture<EjecutadosDiaComponent>;
  let component: EjecutadosDiaComponent;
  let ejecutados: jasmine.Spy;
  let exportarEjecutados: jasmine.Spy;

  beforeEach(async () => {
    ejecutados = jasmine.createSpy('ejecutados').and.returnValue(of(LISTADO));
    exportarEjecutados = jasmine.createSpy('exportarEjecutados');

    await TestBed.configureTestingModule({
      imports: [EjecutadosDiaComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: OrdenesService, useValue: { ejecutados, exportarEjecutados } },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'error']) },
        // La caché de lecturas (`AlmacenDatos`) separa por usuario y cuenta.
        { provide: SesionService, useValue: { usuario: signal({ id: 'u-prueba' }), cuentaActiva: signal(null), cuentaId: () => null } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(EjecutadosDiaComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  });

  function raiz(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  it('arranca en el día de hoy del negocio', () => {
    expect(ejecutados).toHaveBeenCalledOnceWith(hoyNegocio());
  });

  it('muestra una fila por ítem y el total del día que manda el servidor', () => {
    expect(raiz().querySelectorAll('tr[data-fila]').length).toBe(2);
    expect(raiz().querySelector('[data-total]')?.textContent?.trim()).toBe(pesos(1_900_000));
    expect(raiz().textContent).toContain('EJECUTADOS.SIN_RESPONSABLE');
  });

  it('cambiar de día pide ese día; un valor mal formado no pide nada', () => {
    component.cambiarDia('2026-10-07');
    fixture.detectChanges();
    expect(ejecutados).toHaveBeenCalledWith('2026-10-07');
    const llamadas = ejecutados.calls.count();
    component.cambiarDia('');
    fixture.detectChanges();
    expect(ejecutados.calls.count()).toBe(llamadas);
    component.moverDia(-1);
    fixture.detectChanges();
    expect(ejecutados).toHaveBeenCalledWith('2026-10-06');
  });

  it('volver a un día ya visto lo enseña de la caché sin pedirlo otra vez al instante', () => {
    component.cambiarDia('2026-10-07');
    fixture.detectChanges();
    const llamadas = ejecutados.calls.count();
    component.cambiarDia(hoyNegocio());
    fixture.detectChanges();
    expect(ejecutados.calls.count()).toBe(llamadas);
    expect(raiz().querySelectorAll('tr[data-fila]').length).toBe(2);
  });

  it('sin botón «Actualizar»: marcar un ítem en «Órdenes» (invalidar `ordenes`) lo vuelve a pedir', () => {
    expect(Array.from(raiz().querySelectorAll('button')).some(b => b.textContent?.includes('Actualizar'))).toBeFalse();
    const llamadas = ejecutados.calls.count();
    TestBed.inject(AlmacenDatos).invalidar('ordenes');
    expect(ejecutados.calls.count()).toBe(llamadas + 1);
  });

  it('si el refresco falla, deja el listado y dice de cuándo es', () => {
    ejecutados.and.returnValue(throwError(() => ({ codigo: 'caido', mensaje: 'Caído', detalles: [], solicitudId: null, estado: 503 })));
    TestBed.inject(AlmacenDatos).invalidar('ordenes');
    fixture.detectChanges();
    expect(raiz().querySelectorAll('tr[data-fila]').length).toBe(2);
    expect(raiz().querySelector('[data-sin-actualizar]')).not.toBeNull();
  });

  it('exportar descarga el CSV del servidor con su nombre, para el día elegido', () => {
    const descargar = spyOn<any>(component, 'descargar') as jasmine.Spy;
    exportarEjecutados.and.returnValue(of({ nombre: 'ejecutados-2026-10-07.csv', csv: 'a,b' }));
    component.cambiarDia('2026-10-07');
    fixture.detectChanges();
    fixture.detectChanges();

    const boton = Array.from(raiz().querySelectorAll('button')).find(b => b.textContent?.includes('EJECUTADOS.EXPORTAR'));
    expect(boton?.disabled).toBeFalse();
    boton?.click();

    expect(exportarEjecutados).toHaveBeenCalledOnceWith('2026-10-07', ',');
    expect(descargar).toHaveBeenCalledOnceWith('ejecutados-2026-10-07.csv', 'a,b');
  });

  it('se puede exportar con «;» para Excel en español', () => {
    spyOn<any>(component, 'descargar');
    exportarEjecutados.and.returnValue(of({ nombre: 'x.csv', csv: 'a;b' }));
    expect(raiz().querySelector('app-selector[data-separador]')).not.toBeNull();
    component.separador = ';';
    component.exportar();
    expect(exportarEjecutados).toHaveBeenCalledOnceWith(component.dia(), ';');
  });

  it('sin ítems no se puede exportar', () => {
    ejecutados.and.returnValue(of({ dia: '2026-10-05', items: [], totalCop: 0 }));
    component.cambiarDia('2026-10-05');
    fixture.detectChanges();
    fixture.detectChanges();
    const boton = Array.from(raiz().querySelectorAll('button')).find(b => b.textContent?.includes('EJECUTADOS.EXPORTAR'));
    expect(boton?.disabled).toBeTrue();
    expect(raiz().textContent).toContain('EJECUTADOS.VACIO_TITULO');
  });
});
