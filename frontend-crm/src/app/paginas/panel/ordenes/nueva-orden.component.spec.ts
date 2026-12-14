import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { of } from 'rxjs';
import type { ClienteVista, ServicioVista } from '@bizzgrowth-crm/contratos';
import { AgendaService } from '../../../core/shared/services/agenda.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { OrdenesService } from '../../../core/shared/services/ordenes.service';
import { ClientesService } from '../../../core/shared/services/clientes.service';
import { ServiciosService } from '../../../core/shared/services/servicios.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { pesos } from '../../../core/shared/utilidades/formato';
import { NuevaOrdenComponent, totalOrden } from './nueva-orden.component';

/**
 * «Nueva orden»: los servicios salen del catálogo con su precio (solo se muestra), la orden se crea en borrador con
 * los renglones elegidos y el diálogo devuelve la orden. Datos [EJEMPLO]; nada sale a la red.
 */

function servicio(id: string, nombre: string, precio: number | undefined, activo = true): ServicioVista {
  return { id, codigo: id, nombre, categoria: 'Premium', descripcionPublica: '', requiereAsesoria: true, activo, precioReferenciaCop: precio };
}

const CATALOGO = [
  servicio('p-consultoria', 'Consultoría [EJEMPLO]', 900_000),
  servicio('p-hilos', 'Hilos [EJEMPLO]', undefined),
  servicio('p-viejo', 'Retirado [EJEMPLO]', 100_000, false),
];

describe('NuevaOrdenComponent', () => {
  let fixture: ComponentFixture<NuevaOrdenComponent>;
  let componente: NuevaOrdenComponent;
  let crear: jasmine.Spy;
  let cerrar: jasmine.Spy;

  beforeEach(async () => {
    crear = jasmine.createSpy('crear').and.callFake((datos: unknown) => of({ id: 'o-1', ...(datos as object) }));
    cerrar = jasmine.createSpy('close');
    await TestBed.configureTestingModule({
      imports: [NuevaOrdenComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: OrdenesService, useValue: { crear } },
        { provide: ClientesService, useValue: { listar: () => of({ items: [], siguienteCursor: null }) } },
        { provide: ServiciosService, useValue: { catalogo: () => of({ items: CATALOGO, siguienteCursor: null }), listar: () => of({ items: [], siguienteCursor: null }) } },
        { provide: AgendaService, useValue: { profesionalesAgenda: () => of({ items: [], puedeGestionar: false, usuariosLibres: [] }) } },
        { provide: SesionService, useValue: { puede: () => true } },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'error', 'aviso']) },
        { provide: MatDialogRef, useValue: { close: cerrar } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(NuevaOrdenComponent);
    componente = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('ofrece solo los servicios activos del catálogo y muestra su precio, sin campo para cambiarlo', () => {
    expect(componente.catalogo().map(p => p.id)).toEqual(['p-consultoria', 'p-hilos']);
    componente.cambiarServicio(0, 'p-consultoria');
    componente.cambiarCantidad(0, '2');
    fixture.detectChanges();
    const renglon = (fixture.nativeElement as HTMLElement).querySelector('[data-renglon="0"]')!;
    expect(renglon.textContent).toContain(pesos(900_000));
    expect(renglon.querySelectorAll('input').length).toBe(1);
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-total-orden]')?.textContent).toContain(pesos(1_800_000));
    expect(componente.precioTexto('p-hilos')).toBe('ORDENES.FORM.SIN_PRECIO');
  });

  it('sin cliente o sin servicios no crea; con ambos crea la orden en borrador y cierra con ella', () => {
    componente.guardar();
    expect(crear).not.toHaveBeenCalled();
    componente.elegir({ id: 'pac-1', nombres: 'Ana [EJEMPLO]', primerApellido: 'Prueba' } as ClienteVista);
    componente.guardar();
    expect(crear).not.toHaveBeenCalled();
    expect(componente.errorGeneral()).toBe('ORDENES.FORM.SIN_ITEMS');

    componente.cambiarServicio(0, 'p-consultoria');
    componente.agregar();
    componente.cambiarServicio(1, 'p-hilos');
    componente.cambiarCantidad(1, '999');
    componente.guardar();
    expect(crear).toHaveBeenCalledOnceWith({
      clienteId: 'pac-1',
      profesionalId: null,
      notas: null,
      items: [
        { servicioId: 'p-consultoria', cantidad: 1 },
        { servicioId: 'p-hilos', cantidad: 20 },
      ],
    });
    expect(cerrar).toHaveBeenCalled();
  });

  it('elegir un cliente de la lista la deja elegida aunque el campo se llene con su nombre; escribir otra cosa la suelta', () => {
    const ana = { id: 'pac-1', nombres: 'Ana [EJEMPLO]', primerApellido: 'Prueba' } as ClienteVista;
    componente.elegir(ana);
    componente.alEscribir(componente.nombre(ana));
    expect(componente.seleccionado()).toBe(ana);
    componente.alEscribir('Ana [EJ');
    expect(componente.seleccionado()).toBeNull();
  });

  it('totalOrden: precio por cantidad; sin precio cuenta $0, como al emitir', () => {
    const precios = new Map<string, number | undefined>([['a', 1000], ['b', undefined]]);
    expect(totalOrden([{ servicioId: 'a', cantidad: 3 }, { servicioId: 'b', cantidad: 2 }], precios)).toBe(3000);
  });
});
