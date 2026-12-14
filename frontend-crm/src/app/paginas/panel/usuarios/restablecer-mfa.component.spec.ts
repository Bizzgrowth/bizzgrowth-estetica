import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { of, throwError } from 'rxjs';
import { MfaService, type EstadoMfa } from '../../../core/shared/services/mfa.service';
import { RestablecerMfaComponent } from './restablecer-mfa.component';

/**
 * el diálogo para restablecer la verificación en dos pasos de otra persona. Motivo obligatorio; el código propio
 * solo si quien restablece tiene su verificación activa (la API lo exige igual).
 */
describe('RestablecerMfaComponent', () => {
  const base: EstadoMfa = { estado: 'inactivo', obligatorio: false, codigosDisponibles: 0, accesoRestringido: false };

  function montar(propia: EstadoMfa, respuesta = of({ restablecida: true as const, persona: 'Asesora' })) {
    const restablecerDe = jasmine.createSpy('restablecerDe').and.returnValue(respuesta);
    const cerrar = jasmine.createSpy('close');
    TestBed.configureTestingModule({
      imports: [RestablecerMfaComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: MfaService, useValue: { estado: () => of(propia), restablecerDe } },
        { provide: MatDialogRef, useValue: { close: cerrar } },
        { provide: MAT_DIALOG_DATA, useValue: { usuarioId: 'u-2', persona: 'Asesora Prueba' } },
      ],
    });
    const fixture = TestBed.createComponent(RestablecerMfaComponent);
    fixture.detectChanges();
    return { c: fixture.componentInstance, html: fixture.nativeElement as HTMLElement, fixture, restablecerDe, cerrar };
  }

  it('sin la verificación propia activa no pide código; sin motivo no envía', () => {
    const { c, html, restablecerDe, cerrar } = montar(base);
    expect(html.querySelector('[data-pide-codigo]')).toBeNull();
    c.restablecer();
    expect(restablecerDe).not.toHaveBeenCalled();
    c.formulario.controls.motivo.setValue('Cambió de celular');
    c.restablecer();
    expect(restablecerDe).toHaveBeenCalledOnceWith('u-2', 'Cambió de celular', undefined);
    expect(cerrar).toHaveBeenCalledOnceWith(true);
  });

  it('con la verificación propia activa pide los 6 dígitos y los manda', () => {
    const { c, html, restablecerDe } = montar({ ...base, estado: 'activo' });
    expect(html.querySelector('[data-pide-codigo]')).not.toBeNull();
    c.formulario.controls.motivo.setValue('Cambió de celular');
    c.formulario.controls.codigo.setValue('12a');
    c.limpiarCodigo();
    c.restablecer();
    expect(restablecerDe).not.toHaveBeenCalled();
    c.formulario.controls.codigo.setValue('123456');
    c.restablecer();
    expect(restablecerDe).toHaveBeenCalledOnceWith('u-2', 'Cambió de celular', '123456');
  });

  it('si la API lo rechaza, lo dice en el diálogo y no lo cierra', () => {
    const { c, fixture, html, cerrar } = montar(base, throwError(() => new Error('red')));
    c.formulario.controls.motivo.setValue('Cambió de celular');
    c.restablecer();
    fixture.detectChanges();
    expect(html.querySelector('[data-error]')?.textContent).toContain('No pudimos restablecerla');
    expect(cerrar).not.toHaveBeenCalled();
  });
});
