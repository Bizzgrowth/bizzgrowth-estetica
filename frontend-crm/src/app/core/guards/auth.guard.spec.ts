import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { EnvironmentInjector, runInInjectionContext } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { type ActivatedRouteSnapshot, Router, type RouterStateSnapshot, UrlTree, provideRouter } from '@angular/router';
import { Observable, defer, of, throwError } from 'rxjs';
import { SesionService } from '../shared/services/sesion.service';
import { ToastService } from '../shared/services/toast.service';
import { CuentasService } from '../shared/services/cuentas.service';
import { authGuard, esperaReintento } from './auth.guard';

/**
 * QA: con ráfagas de navegación `GET /api/sesion/yo` recibía 429 y el panel pasaba al login sin
 * aviso. Solo un 401/403 cierra la sesión; un 429, un 5xx o la red caída se reintentan con espera y aviso.
 */
describe('authGuard: la sesión sobrevive a un 429', () => {
  let respuestas: Array<'ok' | number>;
  let limpiada: boolean;
  let cuentaGuardada: string | null = null;
  let avisos: string[];

  const error = (status: number, retryAfter?: string) =>
    new HttpErrorResponse({ status, headers: retryAfter ? new HttpHeaders({ 'Retry-After': retryAfter }) : undefined });

  afterEach(() => jasmine.clock().uninstall());

  beforeEach(() => {
    jasmine.clock().install();
    limpiada = false;
    respuestas = ['ok'];
    avisos = [];
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        {
          provide: SesionService,
          useValue: {
            token: () => 'token',
            autenticado: () => false,
            limpiar: () => (limpiada = true),
            cuentaId: () => cuentaGuardada,
            puede: () => true,
            ultimaCuentaId: () => null,
            fijarCuenta: (c: { id: string }) => (cuentaGuardada = c.id),
            recuperarSesion: () =>
              defer(() => {
                const siguiente = respuestas.shift() ?? 'ok';
                return siguiente === 'ok' ? of({ usuario: {}, cuentaActiva: null }) : throwError(() => error(siguiente, '1'));
              }),
          },
        },
        { provide: ToastService, useValue: { show: (m: string) => avisos.push(m) } },
        { provide: CuentasService, useValue: { listar: () => of({ items: [{ id: 'c1', estado: 'activa' }] }) } },
      ],
    });
  });

  function correr(): unknown {
    let valor: unknown;
    const resultado = runInInjectionContext(TestBed.inject(EnvironmentInjector), () =>
      authGuard({} as ActivatedRouteSnapshot, {} as RouterStateSnapshot),
    );
    (resultado as Observable<unknown>).subscribe(v => (valor = v));
    jasmine.clock().tick(120_000);
    return valor instanceof UrlTree ? TestBed.inject(Router).serializeUrl(valor) : valor;
  }

  it('un 429 seguido de éxito entra, avisa una vez y no borra la sesión', () => {
    respuestas = [429, 429, 'ok'];
    expect(correr()).toBe(true);
    expect(limpiada).toBeFalse();
    expect(avisos.length).toBe(1);
  });

  it('un 401 lleva al login y limpia la sesión, sin reintentar', () => {
    respuestas = [401, 'ok'];
    expect(correr()).toBe('/entrar');
    expect(limpiada).toBeTrue();
    expect(respuestas).toEqual(['ok']);
  });

  it('si el servidor sigue ocupado, no saca al login ni borra la sesión', () => {
    respuestas = [503, 503, 503, 503, 503, 503];
    expect(correr()).toBe(false);
    expect(limpiada).toBeFalse();
    expect(avisos.some(a => a.includes('Recarga la página'))).toBeTrue();
  });

  it('espera lo que pide Retry-After, con tope; si no lo dice, 1 s, 2 s, 4 s…', () => {
    expect(esperaReintento(error(429, '3'), 1)).toBe(3000);
    expect(esperaReintento(error(429, '600'), 1)).toBe(15_000);
    expect(esperaReintento(error(503), 1)).toBe(1000);
    expect(esperaReintento(error(503), 3)).toBe(4000);
  });

  it('owner sin negocio guardada: al recuperar la sesión fija la primera activa (no «Elige un negocio»)', () => {
    cuentaGuardada = null;
    const resultado = correr();
    expect(cuentaGuardada as string | null).toBe('c1');
    expect(resultado).toBeTrue();
  });
});
