import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { MfaService, type EstadoMfa } from '../../shared/services/mfa.service';
import { AvisoMfaComponent, debeAvisar, diaLegible, estaRestringido, textoAvisoMfa } from './aviso-mfa.component';

/**
 * con `CRM_MFA_OBLIGATORIA_DESDE` en la API, quien tendrá la
 * verificación en dos pasos obligatoria y no la activó ve desde ya el aviso con
 * el día. El día lo da `GET /mfa` (exigidaDesde); el panel no lo deduce.
 */
describe('AvisoMfaComponent · aviso previo de la verificación en dos pasos', () => {
  const base: EstadoMfa = { estado: 'inactivo', obligatorio: true, codigosDisponibles: 0, accesoRestringido: false, exigidaDesde: '2026-11-24' };

  function montar(respuesta: ReturnType<MfaService['estado']>): HTMLElement {
    TestBed.configureTestingModule({
      imports: [AvisoMfaComponent],
      providers: [provideRouter([]), { provide: MfaService, useValue: { estado: () => respuesta } }],
    });
    const fixture = TestBed.createComponent(AvisoMfaComponent);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('muestra los días que faltan y el día, y lleva a la pantalla de activación', () => {
    const html = montar(of({ ...base, exigidaDesde: '2026-12-01', diasParaExigir: 7 }));
    const aviso = html.querySelector('[data-aviso-mfa]');
    expect(aviso?.textContent).toContain('Faltan 7 días: desde el 1 de diciembre el CRM te pedirá un código de tu celular al entrar.');
    expect(aviso?.textContent).toContain('Actívalo ahora, toma 5 minutos.');
    expect(aviso?.hasAttribute('data-restringido')).toBeFalse();
    expect(aviso?.querySelector('a')?.getAttribute('href')).toBe('/activar-codigo');
  });

  it('textoAvisoMfa: corto y sin alarmar; «mañana» con 1 día; sin cuenta atrás, solo el día', () => {
    expect(textoAvisoMfa({ ...base, exigidaDesde: '2026-12-01', diasParaExigir: 1 })).toBe(
      'Desde mañana, 1 de diciembre, el CRM te pedirá un código de tu celular al entrar.',
    );
    expect(textoAvisoMfa(base)).toBe('Desde el 24 de noviembre el CRM te pedirá un código de tu celular al entrar.');
    expect(textoAvisoMfa({ ...base, diasParaExigir: 0 })).toBe('Desde el 24 de noviembre el CRM te pedirá un código de tu celular al entrar.');
    expect(textoAvisoMfa({ ...base, exigidaDesde: null })).toBe('');
  });

  it('no avisa con la política apagada (sin fecha), con la MFA activa, a quien no le aplica, ya restringido o si la API falla', () => {
    expect(montar(of({ ...base, exigidaDesde: null })).querySelector('[data-aviso-mfa]')).toBeNull();
    TestBed.resetTestingModule();
    expect(montar(throwError(() => new Error('sin red'))).querySelector('[data-aviso-mfa]')).toBeNull();
    expect(debeAvisar({ ...base, estado: 'activo' })).toBeFalse();
    expect(debeAvisar({ ...base, obligatorio: false })).toBeFalse();
    expect(debeAvisar({ ...base, accesoRestringido: true })).toBeFalse();
    expect(debeAvisar({ ...base, exigidaDesde: undefined })).toBeFalse();
    expect(debeAvisar({ ...base, estado: 'pendiente' })).toBeTrue();
    expect(debeAvisar(null)).toBeFalse();
  });

  it('ya restringido, dice que lo active para seguir y lleva a la pantalla de activación sin esperar a la API', () => {
    TestBed.configureTestingModule({
      imports: [AvisoMfaComponent],
      providers: [
        provideRouter([]),
        { provide: MfaService, useValue: { estado: () => of({ ...base, accesoRestringido: true, exigidaDesde: null }) } },
      ],
    });
    const router = TestBed.inject(Router);
    const navegar = spyOn(router, 'navigateByUrl').and.resolveTo(true);
    const fixture = TestBed.createComponent(AvisoMfaComponent);
    fixture.detectChanges();
    const aviso = (fixture.nativeElement as HTMLElement).querySelector('[data-aviso-mfa][data-restringido]');
    expect(aviso?.textContent).toContain('Para seguir usando el CRM, activa tu código de seguridad.');
    expect(aviso?.querySelector('a')?.getAttribute('href')).toBe('/activar-codigo');
    expect(navegar).toHaveBeenCalledOnceWith('/activar-codigo');
  });

  it('estaRestringido: solo con accesoRestringido y sin el código activo', () => {
    expect(estaRestringido({ ...base, accesoRestringido: true })).toBeTrue();
    expect(estaRestringido({ ...base, accesoRestringido: true, estado: 'activo' })).toBeFalse();
    expect(estaRestringido(base)).toBeFalse();
    expect(estaRestringido(null)).toBeFalse();
  });

  it('diaLegible', () => {
    expect(diaLegible('2026-11-24')).toBe('24 de noviembre');
    expect(diaLegible('2027-01-05')).toBe('5 de enero');
    expect(diaLegible('otra cosa')).toBe('otra cosa');
  });
});
