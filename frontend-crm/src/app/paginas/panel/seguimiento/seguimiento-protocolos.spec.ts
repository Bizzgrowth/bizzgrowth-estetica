import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { NEVER, of } from 'rxjs';
import type { CuentaVista, ProtocolosVista, UsuarioVista } from '@bizzgrowth-crm/contratos';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { AtencionPagina } from '../../../core/shared/datos/atencion-pagina.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ProtocolosService } from '../../../core/shared/services/protocolos.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { EditarProtocoloComponent } from './editar-protocolo.component';
import { SeguimientoComponent } from './seguimiento.component';
import { InterruptoresService } from '../../../core/shared/components/interruptores/interruptores.component';

/**
 * Seguimiento · protocolos: cada protocolo con sus pasos, de qué
 * servicio cuelga y si el negocio ya lo confirmó; «Editar» abre el
 * diálogo con el catálogo que viene en la misma respuesta (relación, no otro
 * permiso). Datos inventados ([EJEMPLO]).
 */

const PROTOCOLOS: ProtocolosVista = {
  items: [
    {
      id: 'p-consultoria',
      codigo: 'consultoria',
      nombre: 'Consultoría estratégica',
      descripcion: '',
      version: 1,
      confirmadoPorNegocio: false,
      fuente: '',
      servicioId: 'proc-consultoria',
      servicioNombre: 'Consultoría estratégica',
      hitos: [
        { id: 'h1', orden: 1, nombre: 'Control de reinyección (21 días)', tipo: 'control', diasDesdeServicio: 21, ventanaDias: 2, pideFoto: false },
        { id: 'h2', orden: 2, nombre: 'Aviso de nueva aplicación (mes 4)', tipo: 'reactivacion', diasDesdeServicio: 120, ventanaDias: 15, pideFoto: false },
      ],
    },
    {
      id: 'p-laser',
      codigo: 'laser',
      nombre: 'Láser',
      descripcion: '',
      version: 2,
      confirmadoPorNegocio: true,
      fuente: 'Editado por el negocio en el CRM (versión 2)',
      servicioId: null,
      servicioNombre: null,
      hitos: [{ id: 'h3', orden: 1, nombre: 'Control al mes', tipo: 'control', diasDesdeServicio: 30, ventanaDias: 2, pideFoto: true }],
    },
  ],
  servicios: [{ id: 'proc-consultoria', nombre: 'Consultoría estratégica' }],
};

describe('Seguimiento · protocolos', () => {
  let fixture: ComponentFixture<SeguimientoComponent>;
  let abrir: jasmine.Spy;
  let invalidar: jasmine.Spy;

  beforeEach(async () => {
    abrir = jasmine.createSpy('open').and.returnValue({ afterClosed: () => of(true) });
    await TestBed.configureTestingModule({
      imports: [SeguimientoComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: InterruptoresService, useValue: { dePantalla: () => of([]), cambiar: () => of([]) } },
        {
          provide: ProtocolosService,
          useValue: {
            agenda: () => of({ items: [], siguienteCursor: null }),
            protocolos: () => of(PROTOCOLOS),
            csatPendientes: () => of({ items: [], siguienteCursor: null }),
          },
        },
        {
          provide: SesionService,
          useValue: { puede: () => true, usuario: signal({ id: 'u-1' } as UsuarioVista), cuentaActiva: signal({ id: 'cuenta-1' } as CuentaVista), cuentaId: () => 'cuenta-1' },
        },
        { provide: AtencionPagina, useValue: { visible: () => true, dialogoAbierto: () => false, alVolver: NEVER } },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'error']) },
      ],
    })
      .overrideProvider(MatDialog, { useValue: { open: abrir } })
      .compileComponents();
    invalidar = spyOn(TestBed.inject(AlmacenDatos), 'invalidar').and.callThrough();
    fixture = TestBed.createComponent(SeguimientoComponent);
    // Los protocolos van en su pestaña («Protocolos»); lo del día, en «Para hacer».
    fixture.componentInstance.vista.set('protocolos');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  });

  const raiz = () => fixture.nativeElement as HTMLElement;

  it('muestra cada protocolo con sus pasos en días o meses y de qué servicio cuelga', () => {
    const consultoría = raiz().querySelector('[data-protocolo="consultoria"]')!;
    expect(consultoría.textContent).toContain('Se abre al marcar «Consultoría estratégica» como hecho.');
    expect(consultoría.textContent).toContain('Día 21');
    expect(consultoría.textContent).toContain('Mes 4');
    expect(consultoría.querySelector('[data-prueba="por-confirmar"]')).not.toBeNull();

    const laser = raiz().querySelector('[data-protocolo="laser"]')!;
    expect(laser.textContent).toContain('No se abre solo: edítalo y elige el servicio que lo abre.');
    expect(laser.textContent).toContain('Confirmado');
    expect(laser.textContent).toContain('v2');
  });

  it('«Editar» abre el diálogo con el protocolo y el catálogo; al guardar, vuelve a pedir el seguimiento', () => {
    raiz().querySelector<HTMLButtonElement>('[data-protocolo="consultoria"] [data-prueba="editar-protocolo"]')!.click();
    expect(abrir).toHaveBeenCalledTimes(1);
    const [componente, opciones] = abrir.calls.mostRecent().args as [unknown, { data: { protocolo: { id: string }; servicios: unknown[] } }];
    expect(componente).toBe(EditarProtocoloComponent);
    expect(opciones.data.protocolo.id).toBe('p-consultoria');
    expect(opciones.data.servicios).toEqual(PROTOCOLOS.servicios!);
    expect(invalidar).toHaveBeenCalledWith('seguimiento');
  });
});
