import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of, throwError, type Observable } from 'rxjs';
import type { LeadVista, PasoAClienteVista } from '@bizzgrowth-crm/contratos';
import { LeadsService } from '../../../core/shared/services/leads.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { PasarClienteComponent } from './pasar-cliente.component';

/**
 * «Pasar a cliente» con los datos que ya tiene el lead. El diálogo muestra el plan del servidor (crear,
 * unir, ya es cliente, qué falta) con el documento enmascarado y el pipeline del que sale, y confirma. Datos inventados.
 */
const LEAD = { id: 'l-1', nombre: 'Laura Ejemplo', telefono: '+570000000101', estado: 'nuevo' } as unknown as LeadVista;

function plan(extra: Partial<PasoAClienteVista>): PasoAClienteVista {
  return {
    leadId: 'l-1',
    accion: 'crear',
    clienteId: null,
    enlazaPor: null,
    faltan: [],
    mensaje: 'Se crea el cliente con los datos que ya tiene.',
    datos: { nombres: 'Laura', primerApellido: 'Ejemplo', segundoApellido: null, tipoDocumento: 'CC', documento: '••••4321' },
    saleDe: { pipeline: 'Contact center', etapa: 'Asesoría realizada' },
    ...extra,
  };
}

describe('PasarClienteComponent ·  pasar a cliente sin formulario', () => {
  let fixture: ComponentFixture<PasarClienteComponent>;
  let leads: { pasoACliente: jasmine.Spy; pasarACliente: jasmine.Spy };
  let cerrar: jasmine.Spy;

  async function montar(respuesta: Observable<PasoAClienteVista>): Promise<void> {
    leads = {
      pasoACliente: jasmine.createSpy('pasoACliente').and.returnValue(respuesta),
      pasarACliente: jasmine.createSpy('pasarACliente').and.returnValue(of({ leadId: 'l-1', clienteId: 'p-1', resultado: 'creado', enlazaPor: null, salioDelPipeline: true })),
    };
    cerrar = jasmine.createSpy('close');
    await TestBed.configureTestingModule({
      imports: [PasarClienteComponent],
      providers: [
        provideNoopAnimations(),
        { provide: LeadsService, useValue: leads },
        { provide: MAT_DIALOG_DATA, useValue: { lead: LEAD } },
        { provide: MatDialogRef, useValue: { close: cerrar } },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'aviso', 'error']) },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(PasarClienteComponent);
    fixture.detectChanges();
  }

  const dom = () => fixture.nativeElement as HTMLElement;
  const boton = (accion: string) => dom().querySelector(`[data-accion="${accion}"]`) as HTMLButtonElement | null;

  it('crear: muestra los datos con el documento enmascarado y de qué pipeline sale; confirmar lo pasa y cierra con el resultado', async () => {
    await montar(of(plan({})));
    expect(leads.pasoACliente).toHaveBeenCalledWith('l-1');
    const texto = dom().textContent ?? '';
    expect(texto).toContain('Se crea el cliente');
    expect(texto).toContain('••••4321');
    expect(texto).not.toContain('1234');
    expect(dom().querySelector('[data-prueba="sale-de"]')?.textContent).toContain('Asesoría realizada');
    boton('confirmar')!.click();
    expect(leads.pasarACliente).toHaveBeenCalledWith('l-1');
    expect(cerrar).toHaveBeenCalledWith(jasmine.objectContaining({ resultado: 'creado', clienteId: 'p-1' }));
  });

  it('enlazar: dice que se une al cliente que ya existe y que sus datos no cambian', async () => {
    await montar(of(plan({ accion: 'enlazar', clienteId: 'p-9', enlazaPor: 'documento', mensaje: 'Ya hay un cliente con ese documento: se une a él, sin duplicarlo.' })));
    expect(dom().textContent).toContain('se une a él');
    expect(dom().textContent).toContain('no cambian');
    expect(boton('confirmar')).not.toBeNull();
  });

  it('faltan datos: el mensaje, sin «Pasar a cliente»; «Completar y convertir» lleva al diálogo de siempre', async () => {
    await montar(of(plan({ accion: 'faltan_datos', faltan: ['primerApellido'], mensaje: 'Falta primer apellido. La IA los pide en el chat.' })));
    expect(dom().querySelector('[data-prueba="mensaje-plan"]')?.textContent).toContain('Falta primer apellido');
    expect(boton('confirmar')).toBeNull();
    expect(dom().querySelector('[data-prueba="datos-plan"]')).toBeNull();
    boton('completar')!.click();
    expect(cerrar).toHaveBeenCalledWith('convertir');
    expect(leads.pasarACliente).not.toHaveBeenCalled();
  });

  it('ya es cliente: solo lo dice, sin acción', async () => {
    await montar(of(plan({ accion: 'ya_es_cliente', clienteId: 'p-1', mensaje: 'Ya es cliente.', saleDe: null })));
    expect(dom().textContent).toContain('Ya es cliente.');
    expect(boton('confirmar')).toBeNull();
    expect(boton('completar')).toBeNull();
  });

  it('sin acceso a Clientes (403): lo explica sin jerga', async () => {
    await montar(throwError(() => ({ estado: 403, codigo: 'prohibido', mensaje: 'Pasar a cliente es del módulo Clientes: pide ese acceso a quien administra el CRM.' })));
    expect(dom().querySelector('[data-prueba="error-plan"]')?.textContent).toContain('módulo Clientes');
    expect(boton('confirmar')).toBeNull();
  });
});
