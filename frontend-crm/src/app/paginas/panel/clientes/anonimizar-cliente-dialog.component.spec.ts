import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of } from 'rxjs';
import type { ResultadoAnonimizar, VistaPreviaAnonimizar } from '@bizzgrowth-crm/contratos';
import { ClientesService } from '../../../core/shared/services/clientes.service';
import { AnonimizarClienteDialogComponent } from './anonimizar-cliente-dialog.component';

/**
 * «Anonimizar» (183): lo que dice el backend manda (bloqueo, qué se borra, qué se conserva, si Chatwoot está conectado);
 * el botón rojo solo se activa con el motivo y la palabra; lo que se envía es lo que se escribió. Datos de ejemplo.
 */

function vista(cambios: Partial<VistaPreviaAnonimizar> = {}): VistaPreviaAnonimizar {
  return {
    clienteId: 'p-1',
    anonimizacion: null,
    bloqueo: null,
    conserva: { pagos: 2, comprobantes: 1, ordenes: 1, citas: 3, documentosReservados: 0 },
    borra: { leads: 1, documentos: 0, cotizaciones: 1, seguimientos: 2 },
    chatwootConectado: true,
    ...cambios,
  };
}

describe('AnonimizarClienteDialogComponent («Anonimizar», 183)', () => {
  let fixture: ComponentFixture<AnonimizarClienteDialogComponent>;
  let anonimizar: jasmine.Spy;
  let cerrar: jasmine.Spy;

  async function montar(previa: VistaPreviaAnonimizar): Promise<void> {
    anonimizar = jasmine.createSpy('anonimizar').and.returnValue(of({ clienteId: 'p-1' } as ResultadoAnonimizar));
    cerrar = jasmine.createSpy('close');
    await TestBed.configureTestingModule({
      imports: [AnonimizarClienteDialogComponent],
      providers: [
        provideNoopAnimations(),
        { provide: ClientesService, useValue: { anonimizacion: () => of(previa), anonimizar } },
        { provide: MatDialogRef, useValue: { close: cerrar } },
        { provide: MAT_DIALOG_DATA, useValue: { clienteId: 'p-1', nombre: 'Cliente de ejemplo' } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AnonimizarClienteDialogComponent);
    fixture.detectChanges();
  }

  const raiz = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement>(prueba: string) => raiz().querySelector<T>(`[data-prueba="${prueba}"]`);
  const texto = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  function escribir(prueba: string, valor: string): void {
    const campo = q<HTMLInputElement | HTMLTextAreaElement>(prueba)!;
    campo.value = valor;
    campo.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  it('dice qué se borra y qué se conserva, con la ficha del cliente y el aviso de Chatwoot, y que no se puede deshacer', async () => {
    await montar(vista());
    expect(texto(q('se-borra'))).toContain('Cliente anonimizada');
    expect(texto(q('se-borra'))).toContain('1 lead con sus datos.');
    expect(texto(q('se-borra'))).toContain('Sus conversaciones y fotos de Chatwoot.');
    expect(texto(q('se-conserva'))).toContain('2 pagos con su monto, su fecha y su comprobante.');
    expect(texto(q('historia-negocio'))).toContain('no guarda');
    expect(texto(q('aviso-chatwoot'))).toContain('si alguno solo está en el chat, descárgalo antes');
    expect(texto(q('resumen'))).toContain('No se puede deshacer.');
  });

  it('el botón rojo se activa solo con el motivo y la palabra, y envía lo escrito', async () => {
    await montar(vista());
    const boton = () => q<HTMLButtonElement>('confirmar-anonimizar')!;
    expect(boton().disabled).toBeTrue();
    escribir('motivo', 'Lo pidió por WhatsApp');
    expect(boton().disabled).toBeTrue();
    escribir('confirmacion', 'anonimizar');
    expect(boton().disabled).toBeFalse();
    boton().click();
    fixture.detectChanges();
    expect(anonimizar).toHaveBeenCalledOnceWith('p-1', 'Lo pidió por WhatsApp', 'anonimizar');
    expect(cerrar).toHaveBeenCalledWith(jasmine.objectContaining({ clienteId: 'p-1' }));
  });

  it('con citas por venir lo explica y no ofrece anonimizar; sin Chatwoot, dice qué hacer a mano', async () => {
    await montar(vista({ bloqueo: 'Tiene 1 cita por venir. Cancélala en la Agenda antes de anonimizarla.' }));
    expect(texto(q('bloqueo'))).toContain('Cancélala en la Agenda');
    expect(q('confirmar-anonimizar')).toBeNull();
    expect(texto(q('cancelar'))).toBe('Cerrar');
    TestBed.resetTestingModule();
    await montar(vista({ chatwootConectado: false }));
    expect(texto(q('se-borra'))).toContain('búscala en Chatwoot por su nombre o celular y borra el contacto');
    expect(q('aviso-chatwoot')).toBeNull();
  });
});
