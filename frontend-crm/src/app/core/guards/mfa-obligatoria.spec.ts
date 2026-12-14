import { HttpClient, HttpErrorResponse, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { environment } from '../../../environments/environment';
import { tokenInterceptor } from '../interceptors/token.interceptor';
import { CODIGO_MFA_REQUERIDA, RUTA_ENROLAR_MFA, esMfaRequerida, llevarAEnrolarMfa } from './mfa-obligatoria';

/**
 * CONTRATO K-16: con la MFA obligatoria encendida en la API, un
 * rol administrativo sin MFA recibe 403 `mfa_requerida` fuera de su perfil y el
 * panel lo lleva a «Mi cuenta» (el aviso está en seguridad-mfa.component.spec.ts).
 * Las peticiones pasan por el interceptor real y `HttpTestingController`: nada
 * sale a la red.
 */
describe('MFA obligatoria en el panel', () => {
  function error403(codigo: string): HttpErrorResponse {
    return new HttpErrorResponse({ status: 403, error: { codigo, mensaje: 'x', detalles: [], solicitudId: 's' } });
  }

  describe('esMfaRequerida', () => {
    it('solo un 403 con el código mfa_requerida', () => {
      expect(esMfaRequerida(error403(CODIGO_MFA_REQUERIDA))).toBeTrue();
      expect(esMfaRequerida(error403('prohibido'))).toBeFalse();
      expect(esMfaRequerida(new HttpErrorResponse({ status: 401, error: { codigo: CODIGO_MFA_REQUERIDA } }))).toBeFalse();
      expect(esMfaRequerida(new HttpErrorResponse({ status: 403, error: null }))).toBeFalse();
      expect(esMfaRequerida({ status: 403, error: { codigo: CODIGO_MFA_REQUERIDA } })).toBeFalse();
    });
  });

  describe('llevarAEnrolarMfa', () => {
    it('la activación es una pantalla propia, fuera del panel', () => {
      expect(RUTA_ENROLAR_MFA).toBe('/activar-codigo');
    });

    it('navega a la activación desde cualquier otra pantalla', () => {
      const navegar = jasmine.createSpy('navigateByUrl').and.resolveTo(true);
      llevarAEnrolarMfa({ url: '/panel/clientes?q=ana', navigateByUrl: navegar });
      expect(navegar).toHaveBeenCalledOnceWith(RUTA_ENROLAR_MFA);
    });

    it('no vuelve a navegar si ya está en «Mi cuenta» (sin bucle)', () => {
      const navegar = jasmine.createSpy('navigateByUrl').and.resolveTo(true);
      llevarAEnrolarMfa({ url: `${RUTA_ENROLAR_MFA}#mfa`, navigateByUrl: navegar });
      llevarAEnrolarMfa({ url: RUTA_ENROLAR_MFA, navigateByUrl: navegar });
      expect(navegar).not.toHaveBeenCalled();
    });
  });

  describe('tokenInterceptor', () => {
    let http: HttpClient;
    let controlador: HttpTestingController;
    let navegar: jasmine.Spy;

    beforeEach(() => {
      TestBed.configureTestingModule({
        providers: [provideRouter([]), provideHttpClient(withInterceptors([tokenInterceptor])), provideHttpClientTesting()],
      });
      http = TestBed.inject(HttpClient);
      controlador = TestBed.inject(HttpTestingController);
      navegar = spyOn(TestBed.inject(Router), 'navigateByUrl').and.resolveTo(true);
    });

    afterEach(() => controlador.verify());

    it('un 403 mfa_requerida lleva a «Mi cuenta» y el error sigue a la pantalla (que muestra el mensaje)', () => {
      let recibido: unknown = null;
      http.get(`${environment.apiUrl}clientes`).subscribe({ error: (e: unknown) => (recibido = e) });
      controlador
        .expectOne(`${environment.apiUrl}clientes`)
        .flush({ codigo: CODIGO_MFA_REQUERIDA, mensaje: 'Actívala', detalles: [], solicitudId: 's' }, { status: 403, statusText: 'Forbidden' });
      expect(navegar).toHaveBeenCalledOnceWith(RUTA_ENROLAR_MFA);
      expect(esMfaRequerida(recibido)).toBeTrue();
    });

    it('un 403 prohibido no navega: falta de permiso no es falta de MFA', () => {
      http.get(`${environment.apiUrl}cuentas`).subscribe({ error: () => undefined });
      controlador
        .expectOne(`${environment.apiUrl}cuentas`)
        .flush({ codigo: 'prohibido', mensaje: 'No', detalles: [], solicitudId: 's' }, { status: 403, statusText: 'Forbidden' });
      expect(navegar).not.toHaveBeenCalled();
    });
  });
});
