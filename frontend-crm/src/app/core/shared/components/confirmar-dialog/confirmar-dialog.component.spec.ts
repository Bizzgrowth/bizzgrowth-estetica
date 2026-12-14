import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { ConfirmarDialogComponent, type DatosConfirmar } from './confirmar-dialog.component';

/**
 * («Permitir con aviso»): con `casilla`, confirmar no se puede hasta
 * marcarla; los avisos se enseñan como líneas, sin rojo. Sin `casilla`, la
 * confirmación de siempre.
 */
describe('ConfirmarDialogComponent · avisos y casilla', () => {
  let cerrar: jasmine.Spy;

  async function montar(datos: DatosConfirmar) {
    cerrar = jasmine.createSpy('close');
    await TestBed.configureTestingModule({
      imports: [ConfirmarDialogComponent, TranslateModule.forRoot()],
      providers: [provideNoopAnimations(), { provide: MAT_DIALOG_DATA, useValue: datos }, { provide: MatDialogRef, useValue: { close: cerrar } }],
    }).compileComponents();
    const fixture = TestBed.createComponent(ConfirmarDialogComponent);
    fixture.detectChanges();
    return { fixture, raiz: fixture.nativeElement as HTMLElement };
  }

  it('con casilla: «Aprobar» no responde hasta marcar «Lo revisé, apruebo el texto así»; marcada, confirma', async () => {
    const { fixture, raiz } = await montar({
      titulo: 'Aprobar esta campaña',
      mensaje: 'Se enviará a 3 personas.',
      avisos: ['Este texto menciona «dosis». Revísalo antes de aprobar: los mensajes de campaña no deberían dar indicaciones delicadas.'],
      casilla: 'Lo revisé, apruebo el texto así',
      textoConfirmar: 'Aprobar',
    });
    expect(raiz.querySelector('[data-prueba="avisos-confirmar"]')?.textContent).toContain('«dosis»');
    const aceptar = raiz.querySelector<HTMLButtonElement>('[data-prueba="aceptar-confirmar"]')!;
    expect(aceptar.disabled).toBeTrue();
    fixture.componentInstance.cerrar(true);
    expect(cerrar).not.toHaveBeenCalled();

    raiz.querySelector<HTMLInputElement>('[data-prueba="casilla-confirmar"] input[type="checkbox"]')!.click();
    fixture.detectChanges();
    expect(aceptar.disabled).toBeFalse();
    aceptar.click();
    expect(cerrar).toHaveBeenCalledOnceWith(true);
  });

  it('con palabra: no confirma hasta escribirla (sin importar mayúsculas)', async () => {
    const { fixture, raiz } = await montar({ titulo: 'Eliminar usuario', mensaje: 'Se borra su cuenta.', palabra: 'ELIMINAR', destructivo: true });
    const aceptar = raiz.querySelector<HTMLButtonElement>('[data-prueba="aceptar-confirmar"]')!;
    const campo = raiz.querySelector<HTMLInputElement>('[data-prueba="palabra-confirmar"]')!;
    expect(aceptar.disabled).toBeTrue();
    campo.value = 'elimin';
    campo.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    fixture.componentInstance.cerrar(true);
    expect(cerrar).not.toHaveBeenCalled();
    campo.value = ' eliminar ';
    campo.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(aceptar.disabled).toBeFalse();
    aceptar.click();
    expect(cerrar).toHaveBeenCalledOnceWith(true);
  });

  it('sin casilla: ni avisos ni casilla, y confirma como siempre', async () => {
    const { raiz } = await montar({ titulo: 'Aprobar esta campaña', mensaje: 'Se enviará a 3 personas.', textoConfirmar: 'Aprobar' });
    expect(raiz.querySelector('[data-prueba="avisos-confirmar"]')).toBeNull();
    expect(raiz.querySelector('[data-prueba="casilla-confirmar"]')).toBeNull();
    const aceptar = raiz.querySelector<HTMLButtonElement>('[data-prueba="aceptar-confirmar"]')!;
    expect(aceptar.disabled).toBeFalse();
    aceptar.click();
    expect(cerrar).toHaveBeenCalledOnceWith(true);
  });
});
