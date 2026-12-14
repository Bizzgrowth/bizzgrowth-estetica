import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of, throwError } from 'rxjs';
import { SupervisionService } from '../../../core/shared/services/supervision.service';
import { type DatosProgramarEnvio, ProgramarEnvioComponent, diaYHoraDelNegocio } from './programar-envio.component';

describe('ProgramarEnvioComponent · día y hora local', () => {
  let fixture: ComponentFixture<ProgramarEnvioComponent>;
  let programarCampana: jasmine.Spy;
  let cerrar: jasmine.Spy;

  async function montar(datos: Partial<DatosProgramarEnvio> = {}) {
    programarCampana = jasmine.createSpy('programarCampana').and.returnValue(of({ id: 'c-1' }));
    cerrar = jasmine.createSpy('close');
    await TestBed.configureTestingModule({
      imports: [ProgramarEnvioComponent],
      providers: [
        provideNoopAnimations(),
        { provide: SupervisionService, useValue: { programarCampana } },
        { provide: MatDialogRef, useValue: { close: cerrar } },
        { provide: MAT_DIALOG_DATA, useValue: { campanaId: 'c-1', nombre: 'Promo', personas: 3, programadaPara: null, ...datos } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(ProgramarEnvioComponent);
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;

  it('día y hora del negocio, sin importar dónde corra el navegador', () => {
    expect(diaYHoraDelNegocio(new Date('2026-10-27T14:00:00.000Z'))).toEqual({ fecha: '2026-10-27', hora: '09:00' });
    expect(diaYHoraDelNegocio(new Date('2026-10-27T03:30:00.000Z'))).toEqual({ fecha: '2026-10-26', hora: '22:30' });
  });

  it('cambiar la fecha trae la que tenía; «Programar» manda día y hora y cierra con la campaña', async () => {
    await montar({ programadaPara: '2026-10-27T14:00:00.000Z' });
    expect(raiz().querySelector('h2')?.textContent).toContain('Cambiar la fecha');
    const hora = raiz().querySelector<HTMLInputElement>('[data-prueba="programar-hora"]')!;
    expect(hora.value).toBe('09:00');
    hora.value = '10:30';
    hora.dispatchEvent(new Event('input'));
    raiz().querySelector<HTMLButtonElement>('[data-prueba="confirmar-programar"]')!.click();
    expect(programarCampana).toHaveBeenCalledOnceWith('c-1', { fecha: '2026-10-27', hora: '10:30' });
    expect(cerrar).toHaveBeenCalledOnceWith({ id: 'c-1' });
  });

  it('lo que dice el servidor sale junto al campo y no cierra', async () => {
    await montar();
    programarCampana.and.returnValue(
      throwError(() => ({
        codigo: 'validacion',
        mensaje: 'Esa hora está fuera del horario de envío.',
        detalles: [{ campo: 'hora', mensaje: 'Fuera del horario de envío: los domingos no se envían mensajes comerciales.' }],
        solicitudId: null,
        estado: 422,
      })),
    );
    const hora = raiz().querySelector<HTMLInputElement>('[data-prueba="programar-hora"]')!;
    hora.value = '10:00';
    hora.dispatchEvent(new Event('input'));
    raiz().querySelector<HTMLButtonElement>('[data-prueba="confirmar-programar"]')!.click();
    fixture.detectChanges();
    expect(raiz().querySelector('[data-prueba="error-hora"]')?.textContent).toContain('domingos');
    expect(cerrar).not.toHaveBeenCalled();
  });
});
