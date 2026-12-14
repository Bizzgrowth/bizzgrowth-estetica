import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { of, throwError, type Observable } from 'rxjs';
import type { DatosFichaLead, LeadVista } from '@bizzgrowth-crm/contratos';
import { LeadsService } from '../../../core/shared/services/leads.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ConvertirLeadComponent } from './convertir-lead.component';

/**
 * Auditoría F2 (ficha v):
 *  · F2-8: el diálogo precarga lo que la asesora escribió del lead en la ficha de Chatwoot (`GET leads/:id/datos-ficha`);
 *    sin datos (o si falla) queda el nombre del lead partido, como antes.
 *  · F2-3: el número de documento sigue la regla del CRM según el tipo (PA admite letras).
 * Datos inventados ([EJEMPLO], .invalid, +5700…).
 */
const LEAD = {
  id: 'l-1',
  nombre: 'Laura Ejemplo',
  telefono: '+570000000101',
  canal: 'whatsapp',
  estado: 'nuevo',
  clienteId: null,
  notas: null,
  utmOrigen: 'whatsapp',
  utmCampana: null,
} as unknown as LeadVista;

const VACIOS: DatosFichaLead = { nombres: null, primerApellido: null, segundoApellido: null, tipoDocumento: null, documento: null };

describe('ConvertirLeadComponent · precarga de la ficha y documento según el tipo (F2-8, F2-3)', () => {
  let fixture: ComponentFixture<ConvertirLeadComponent>;
  let leads: { datosFicha: jasmine.Spy; convertir: jasmine.Spy };

  async function montar(datosFicha: Observable<DatosFichaLead>): Promise<void> {
    leads = { datosFicha: jasmine.createSpy('datosFicha').and.returnValue(datosFicha), convertir: jasmine.createSpy('convertir').and.returnValue(of({})) };
    await TestBed.configureTestingModule({
      imports: [ConvertirLeadComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: LeadsService, useValue: leads },
        { provide: MAT_DIALOG_DATA, useValue: { lead: LEAD } },
        { provide: MatDialogRef, useValue: { close: jasmine.createSpy('close') } },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'aviso', 'error']) },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(ConvertirLeadComponent);
    fixture.detectChanges();
  }

  const valores = () => fixture.componentInstance.formulario.getRawValue();

  it('F2-8: precarga nombres, apellidos, tipo y documento que la asesora guardó en la ficha', async () => {
    await montar(of({ nombres: 'Laura Marcela', primerApellido: 'Gómez', segundoApellido: 'Restrepo', tipoDocumento: 'PA', documento: 'AB123456' }));
    expect(leads.datosFicha).toHaveBeenCalledWith('l-1');
    expect(valores()).toEqual({ nombres: 'Laura Marcela', primerApellido: 'Gómez', segundoApellido: 'Restrepo', tipoDocumento: 'PA', documento: 'AB123456' });
    expect(fixture.componentInstance.formulario.controls.documento.valid).withContext('un pasaporte con letras es válido').toBeTrue();
  });

  it('F2-8: sin datos en la ficha (o si no se pueden leer) queda el nombre del lead partido', async () => {
    await montar(of(VACIOS));
    expect(valores().nombres).toBe('Laura');
    expect(valores().primerApellido).toBe('Ejemplo');
    TestBed.resetTestingModule();
    await montar(throwError(() => new Error('403')));
    expect(valores().nombres).toBe('Laura');
    expect(valores().documento).toBe('');
  });

  it('F2-3: con CC un número con letras no pasa; con PA sí, y el campo deja de pedir teclado numérico', async () => {
    await montar(of(VACIOS));
    const c = fixture.componentInstance.formulario.controls;
    const entrada = () => (fixture.nativeElement as HTMLElement).querySelector('[data-prueba="documento"]') as HTMLInputElement;
    c.tipoDocumento.setValue('CC');
    c.documento.setValue('AB123456');
    fixture.detectChanges();
    expect(c.documento.valid).toBeFalse();
    expect(entrada().getAttribute('inputmode')).toBe('numeric');
    c.tipoDocumento.setValue('PA');
    fixture.detectChanges();
    expect(c.documento.valid).toBeTrue();
    expect(entrada().hasAttribute('inputmode')).toBeFalse();
    expect(entrada().getAttribute('maxlength')).toBe('20');
  });

  it('convertir manda lo precargado, con el segundo apellido y el pasaporte', async () => {
    await montar(of({ nombres: 'Laura Marcela', primerApellido: 'Gómez', segundoApellido: 'Restrepo', tipoDocumento: 'PA', documento: 'AB123456' }));
    fixture.componentInstance.convertir();
    expect(leads.convertir).toHaveBeenCalledTimes(1);
    const [id, cuerpo] = leads.convertir.calls.mostRecent().args as [string, Record<string, unknown>];
    expect(id).toBe('l-1');
    expect(cuerpo).toEqual(jasmine.objectContaining({ nombres: 'Laura Marcela', primerApellido: 'Gómez', segundoApellido: 'Restrepo', tipoDocumento: 'PA', documento: 'AB123456' }));
  });
});
