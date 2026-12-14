import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import {
  RUTA_CAMBIAR_CONTRASENA,
  destinoSegunContrasena,
  esContrasenaPorCambiar,
  llevarACambiarContrasena,
} from '../../core/guards/contrasena-por-cambiar';
import { PerfilService } from '../../core/shared/services/perfil.service';
import { SesionService } from '../../core/shared/services/sesion.service';
import { CambiarContrasenaComponent } from './cambiar-contrasena.component';

/**
 * La contraseña que puso otra persona sirve solo para entrar y cambiarla (): la guarda de sesión y el
 * interceptor traen aquí a quien tiene la marca; la pantalla la cambia y vuelve a entrar con la nueva. Datos inventados.
 */
describe('Contraseña por cambiar · guarda e interceptor', () => {
  const router = { parseUrl: (u: string) => ({ url: u }) as never };

  it('con la marca, cualquier pantalla lleva a cambiarla; sin ella, esa pantalla lleva al panel', () => {
    expect(destinoSegunContrasena(true, '/panel/clientes', router)).toEqual({ url: RUTA_CAMBIAR_CONTRASENA } as never);
    expect(destinoSegunContrasena(true, '/activar-codigo', router)).toEqual({ url: RUTA_CAMBIAR_CONTRASENA } as never);
    expect(destinoSegunContrasena(true, `${RUTA_CAMBIAR_CONTRASENA}?x=1`, router)).toBeTrue();
    expect(destinoSegunContrasena(false, '/panel', router)).toBeTrue();
    expect(destinoSegunContrasena(false, RUTA_CAMBIAR_CONTRASENA, router)).toEqual({ url: '/panel' } as never);
  });

  it('reconoce el 403 contrasena_por_cambiar de la API y lleva a la pantalla una sola vez', () => {
    const conCodigo = (codigo: string, status = 403) => new HttpErrorResponse({ status, error: { codigo } });
    expect(esContrasenaPorCambiar(conCodigo('contrasena_por_cambiar'))).toBeTrue();
    expect(esContrasenaPorCambiar(conCodigo('prohibido'))).toBeFalse();
    expect(esContrasenaPorCambiar(conCodigo('contrasena_por_cambiar', 401))).toBeFalse();
    const navegar = jasmine.createSpy('navigateByUrl');
    llevarACambiarContrasena({ url: '/panel/leads', navigateByUrl: navegar });
    llevarACambiarContrasena({ url: RUTA_CAMBIAR_CONTRASENA, navigateByUrl: navegar });
    expect(navegar).toHaveBeenCalledOnceWith(RUTA_CAMBIAR_CONTRASENA);
  });
});

describe('CambiarContrasenaComponent', () => {
  let fixture: ComponentFixture<CambiarContrasenaComponent>;
  let perfil: { cambiarContrasena: jasmine.Spy };
  let sesion: { usuario: ReturnType<typeof signal>; entrar: jasmine.Spy; limpiar: jasmine.Spy; salir: jasmine.Spy };
  let navegar: jasmine.Spy;

  beforeEach(async () => {
    perfil = { cambiarContrasena: jasmine.createSpy('cambiarContrasena').and.returnValue(of({ cambiada: true })) };
    sesion = {
      usuario: signal({ id: 'u-1', email: 'persona@ejemplo.invalid', debeCambiarContrasena: true }),
      entrar: jasmine.createSpy('entrar').and.returnValue(of({ accessToken: 'a', refreshToken: 'r', usuario: {} })),
      limpiar: jasmine.createSpy('limpiar'),
      salir: jasmine.createSpy('salir').and.returnValue(null),
    };
    await TestBed.configureTestingModule({
      imports: [CambiarContrasenaComponent],
      providers: [provideRouter([]), { provide: PerfilService, useValue: perfil }, { provide: SesionService, useValue: sesion }],
    }).compileComponents();
    navegar = spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);
    fixture = TestBed.createComponent(CambiarContrasenaComponent);
    fixture.detectChanges();
  });

  const raiz = () => fixture.nativeElement as HTMLElement;
  function escribir(actual: string, nueva: string, repetir = nueva): void {
    fixture.componentInstance.formulario.setValue({ actual, nueva, repetir });
    raiz().querySelector<HTMLButtonElement>('[data-guardar]')!.click();
    fixture.detectChanges();
  }

  it('pide la que le dieron, una nueva de 12 o más, distinta y repetida igual, antes de llamar al CRM', () => {
    escribir('', 'Nueva-Propia-123');
    expect(raiz().querySelector('[data-error]')?.textContent).toContain('la contraseña que te dieron');
    escribir('Inicial-Dada-1', 'corta');
    expect(raiz().querySelector('[data-error]')?.textContent).toContain('al menos 12');
    escribir('Inicial-Dada-12', 'Inicial-Dada-12');
    expect(raiz().querySelector('[data-error]')?.textContent).toContain('distinta');
    escribir('Inicial-Dada-12', 'Nueva-Propia-123', 'Nueva-Propia-124');
    expect(raiz().querySelector('[data-error]')?.textContent).toContain('no coinciden');
    expect(perfil.cambiarContrasena).not.toHaveBeenCalled();
  });

  it('la cambia, vuelve a entrar con la nueva y lleva al panel', () => {
    escribir('Inicial-Dada-12', 'Nueva-Propia-123');
    expect(perfil.cambiarContrasena).toHaveBeenCalledOnceWith('Inicial-Dada-12', 'Nueva-Propia-123');
    expect(sesion.entrar).toHaveBeenCalledOnceWith('persona@ejemplo.invalid', 'Nueva-Propia-123');
    expect(navegar).toHaveBeenCalledWith(['/panel']);
  });

  it('si la cuenta pide además el código de seguridad, lleva al login de siempre', () => {
    sesion.entrar.and.returnValue(of({ mfaRequerido: true, ticket: 't', expiraEn: 1 }));
    escribir('Inicial-Dada-12', 'Nueva-Propia-123');
    expect(sesion.limpiar).toHaveBeenCalled();
    expect(navegar).toHaveBeenCalledWith(['/entrar']);
  });

  it('si la que le dieron no es correcta, lo dice y no sale de la pantalla', () => {
    perfil.cambiarContrasena.and.returnValue(
      throwError(() => ({ codigo: 'regla_negocio', mensaje: 'La contraseña actual no es correcta.', detalles: [], estado: 422 })),
    );
    escribir('Otra-Distinta-12', 'Nueva-Propia-123');
    expect(raiz().querySelector('[data-error]')?.textContent).toContain('no es correcta');
    expect(navegar).not.toHaveBeenCalled();
  });
});
