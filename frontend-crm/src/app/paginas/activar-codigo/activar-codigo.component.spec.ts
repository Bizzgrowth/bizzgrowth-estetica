import { TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { of, throwError } from 'rxjs';
import { EntradaService } from '../../core/shared/services/entrada.service';
import { MfaService, type EstadoMfa } from '../../core/shared/services/mfa.service';
import { NotificadorService } from '../../core/shared/services/notificador.service';
import { SesionService } from '../../core/shared/services/sesion.service';
import { SeguridadMfaComponent } from '../panel/ajustes/seguridad-mfa.component';
import { ActivarCodigoComponent, textoActivarCodigo } from './activar-codigo.component';

/**
 * c): la pantalla guiada para activar el código de seguridad. Usa la misma activación de «Mi
 * cuenta» (QR, clave y códigos de recuperación); aquí se fija lo propio: qué dice según la situación, que quien ya está
 * obligada no puede aplazarlo, y que tras «Ya los guardé» aparece «Ir al CRM».
 */
const base: EstadoMfa = { estado: 'inactivo', obligatorio: true, codigosDisponibles: 0, accesoRestringido: false, exigidaDesde: null };

function montar(estado: EstadoMfa, alPanel = () => of(undefined)) {
  const salir = jasmine.createSpy('salir').and.returnValue(null);
  const entrada = { alPanel: jasmine.createSpy('alPanel').and.callFake(alPanel) };
  TestBed.configureTestingModule({
    imports: [ActivarCodigoComponent, TranslateModule.forRoot()],
    providers: [
      provideNoopAnimations(),
      provideRouter([]),
      { provide: MfaService, useValue: { estado: () => of(estado) } },
      { provide: SesionService, useValue: { usuario: () => ({ email: 'persona@ejemplo.test' }), salir } },
      { provide: EntradaService, useValue: entrada },
      { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), aviso: jasmine.createSpy('aviso'), error: jasmine.createSpy('error') } },
    ],
  });
  const fixture = TestBed.createComponent(ActivarCodigoComponent);
  fixture.detectChanges();
  return { fixture, html: fixture.nativeElement as HTMLElement, salir, entrada };
}

describe('ActivarCodigoComponent · activar el código de seguridad', () => {
  it('ya obligada y sin código: lo pide para seguir, con la activación y sin «Hacerlo después»', () => {
    const { html } = montar({ ...base, accesoRestringido: true });
    expect(html.querySelector('[data-texto-activar]')?.textContent).toContain('Para seguir usando el CRM');
    expect(html.querySelector('app-seguridad-mfa')).not.toBeNull();
    expect(html.querySelector('[data-despues]')).toBeNull();
    expect(html.querySelector('[data-ir-al-crm]')).toBeNull();
    expect(html.querySelector('[data-salir]')).not.toBeNull();
  });

  it('en el aviso previo: dice cuántos días faltan y deja hacerlo después', () => {
    const { html } = montar({ ...base, exigidaDesde: '2026-12-01', diasParaExigir: 7 });
    expect(html.querySelector('[data-texto-activar]')?.textContent).toContain('Faltan 7 días. Desde el 1 de diciembre');
    expect(html.querySelector('[data-despues]')?.getAttribute('href')).toBe('/panel');
  });

  it('tras «Ya los guardé» aparece «Ir al CRM», que entra como el login (con su negocio)', () => {
    const { fixture, html, entrada } = montar({ ...base, accesoRestringido: true });
    const activacion = fixture.debugElement.query(el => el.componentInstance instanceof SeguridadMfaComponent);
    (activacion.componentInstance as SeguridadMfaComponent).ocultarCodigos();
    fixture.detectChanges();
    expect(html.querySelector('h1')?.textContent).toContain('Tu código de seguridad está activo');
    (html.querySelector('[data-ir-al-crm]') as HTMLButtonElement).click();
    expect(entrada.alPanel).toHaveBeenCalled();
  });

  it('si no puede entrar (sin negocio activa), lo dice sin cerrar la sesión', () => {
    const { fixture, html, salir } = montar({ ...base, estado: 'activo' }, () =>
      throwError(() => new Error('No hay ninguna negocio activa para administrar.')),
    );
    (html.querySelector('[data-ir-al-crm]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(html.querySelector('[data-error-entrar]')?.textContent).toContain('No hay ninguna negocio activa');
    expect(salir).not.toHaveBeenCalled();
  });

  it('«Salir» cierra la sesión', () => {
    const { html, salir } = montar({ ...base, accesoRestringido: true });
    (html.querySelector('[data-salir]') as HTMLButtonElement).click();
    expect(salir).toHaveBeenCalled();
  });

  it('textoActivarCodigo: activo, sin obligación y 1 día en singular', () => {
    expect(textoActivarCodigo({ ...base, estado: 'activo' }).titulo).toBe('Tu código de seguridad está activo');
    expect(textoActivarCodigo({ ...base, obligatorio: false }).puedeAplazar).toBeTrue();
    expect(textoActivarCodigo({ ...base, exigidaDesde: '2026-12-01', diasParaExigir: 1 }).texto).toContain('Falta 1 día.');
    expect(textoActivarCodigo(null).puedeAplazar).toBeTrue();
  });
});
