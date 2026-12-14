import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { AvisoInactividadComponent } from './aviso-inactividad.component';

/** «¿Sigues ahí?»: la cuenta regresiva y lo que devuelve cada botón. */
describe('AvisoInactividadComponent', () => {
  let cerrar: jasmine.Spy;

  function montar(cierraEn: number) {
    cerrar = jasmine.createSpy('close');
    TestBed.configureTestingModule({
      imports: [AvisoInactividadComponent],
      providers: [
        provideNoopAnimations(),
        { provide: MAT_DIALOG_DATA, useValue: { cierraEn } },
        { provide: MatDialogRef, useValue: { close: cerrar } },
      ],
    });
    const fixture = TestBed.createComponent(AvisoInactividadComponent);
    fixture.detectChanges();
    return fixture;
  }

  const texto = (fixture: ReturnType<typeof montar>) =>
    ((fixture.nativeElement as HTMLElement).querySelector('[data-texto]')?.textContent ?? '').replace(/\s+/g, ' ').trim();

  it('cuenta hacia atrás cada segundo y se queda en 0 s, sin números negativos', fakeAsync(() => {
    const fixture = montar(Date.now() + 60_000);
    expect(texto(fixture)).toBe('Por seguridad, tu sesión se cerrará en 60 s por inactividad.');

    tick(1_000);
    fixture.detectChanges();
    expect(texto(fixture)).toContain('en 59 s');

    tick(59_000);
    fixture.detectChanges();
    expect(texto(fixture)).toContain('en 0 s');

    tick(5_000);
    fixture.detectChanges();
    expect(texto(fixture)).toContain('en 0 s');

    // Destruirlo para el intervalo; si no, `fakeAsync` lo vería pendiente.
    fixture.destroy();
  }));

  it('«Seguir trabajando» devuelve «seguir» y tiene el foco inicial; «Cerrar sesión» devuelve «salir»', fakeAsync(() => {
    const fixture = montar(Date.now() + 60_000);
    const html = fixture.nativeElement as HTMLElement;
    const seguir = html.querySelector<HTMLButtonElement>('[data-seguir]');
    const salir = html.querySelector<HTMLButtonElement>('[data-cerrar-sesion]');

    expect(seguir?.textContent?.trim()).toBe('Seguir trabajando');
    expect(seguir?.hasAttribute('cdkFocusInitial')).toBeTrue();
    expect(salir?.textContent?.trim()).toBe('Cerrar sesión');

    seguir?.click();
    expect(cerrar).toHaveBeenCalledWith('seguir');
    salir?.click();
    expect(cerrar).toHaveBeenCalledWith('salir');

    fixture.destroy();
  }));
});
