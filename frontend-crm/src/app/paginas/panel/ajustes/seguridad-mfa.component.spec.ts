import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { of } from 'rxjs';
import { MfaService, type EstadoMfa } from '../../../core/shared/services/mfa.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { SeguridadMfaComponent, claveEnGrupos, textoCodigos } from './seguridad-mfa.component';

const base: EstadoMfa = { estado: 'inactivo', obligatorio: true, codigosDisponibles: 0, accesoRestringido: false };

/** La confirmación compartida: responde lo que diga `respuesta` (por defecto, confirmar). */
let respuesta = true;
const dialogo = { open: jasmine.createSpy('open').and.callFake(() => ({ afterClosed: () => of(respuesta) })) };

function montar(estado: EstadoMfa, servicio: Partial<Record<keyof MfaService, unknown>> = {}) {
  respuesta = true;
  dialogo.open.calls.reset();
  TestBed.configureTestingModule({
    imports: [SeguridadMfaComponent, TranslateModule.forRoot()],
    providers: [
      provideNoopAnimations(),
      { provide: MfaService, useValue: { estado: () => of(estado), ...servicio } },
      { provide: SesionService, useValue: { usuario: () => ({ email: 'persona@ejemplo.test' }) } },
      { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), aviso: jasmine.createSpy('aviso'), error: jasmine.createSpy('error') } },
    ],
  });
  TestBed.overrideProvider(MatDialog, { useValue: dialogo });
  const fixture = TestBed.createComponent(SeguridadMfaComponent);
  fixture.detectChanges();
  return { fixture, c: fixture.componentInstance, html: fixture.nativeElement as HTMLElement };
}

/**
 * CONTRATO K-16: con la MFA obligatoria encendida en la API y
 * sin activar, «Mi cuenta» avisa de que el resto del CRM está bloqueado. El
 * estado viene de `GET /mfa` (`accesoRestringido`), no de una deducción del panel.
 */
describe('SeguridadMfaComponent · MFA obligatoria', () => {
  it('con acceso restringido muestra el aviso de bloqueo', () => {
    const { html } = montar({ ...base, accesoRestringido: true });
    const aviso = html.querySelector('.aviso--restringido');
    expect(aviso).not.toBeNull();
    expect(aviso?.textContent).toContain('AJUSTES.MFA.RESTRINGIDO');
  });

  it('sin restricción (interruptor apagado o MFA activa) no lo muestra', () => {
    const { html } = montar(base);
    expect(html.querySelector('.aviso--restringido')).toBeNull();
  });
});

/** la experiencia del proyecto Inmobiliaria en «Mi cuenta». */
describe('SeguridadMfaComponent · activar en menos de 5 minutos', () => {
  it('la clave manual va en grupos de 4 y el archivo de códigos dice para qué es', () => {
    expect(claveEnGrupos('JBSWY3DPEHPK3PXPABCD')).toBe('JBSW Y3DP EHPK 3PXP ABCD');
    const texto = textoCodigos(['ABCDE-FGHJK', 'KLMNP-QRSTU'], 'persona@ejemplo.test');
    expect(texto).toContain('códigos de recuperación');
    expect(texto).toContain('Cuenta: persona@ejemplo.test');
    expect(texto).toContain('Cada código sirve una sola vez');
    expect(texto).toContain('ABCDE-FGHJK\nKLMNP-QRSTU');
  });

  it('sin activar: dice cuánto toma y ofrece «Activar»; al pulsarlo, tres pasos, QR, clave para copiar y (?)', () => {
    const iniciar = jasmine.createSpy('iniciar').and.returnValue(
      of({ secreto: 'JBSWY3DPEHPK3PXP', uri: 'otpauth://totp/Negocio%20Ejemplo%3Ap%40e.test?secret=JBSWY3DPEHPK3PXP&issuer=Negocio+Ejemplo' }),
    );
    const { fixture, html } = montar(base, { iniciar });
    expect(html.textContent).toContain('AJUSTES.MFA.ANTES_DE_EMPEZAR');
    html.querySelector<HTMLButtonElement>('[data-activar]')!.click();
    fixture.detectChanges();
    const activacion = html.querySelector('[data-activacion]')!;
    expect(activacion.querySelectorAll('.activacion__pasos li').length).toBe(3);
    expect(activacion.querySelector('.activacion__qr svg')).not.toBeNull();
    expect(activacion.querySelector('[data-clave-manual]')?.textContent?.trim()).toBe('JBSW Y3DP EHPK 3PXP');
    expect(activacion.querySelector('[data-ayuda]')).not.toBeNull();
  });

  it('el código solo acepta dígitos y confirma con los 6; los códigos se pueden copiar o descargar una vez', () => {
    const confirmar = jasmine.createSpy('confirmar').and.returnValue(of({ codigosRecuperacion: ['ABCDE-FGHJK', 'KLMNP-QRSTU'] }));
    const { fixture, c, html } = montar(base, { confirmar });
    c.formulario.controls.codigo.setValue('12 34-5a6');
    c.limpiarCodigo();
    expect(c.formulario.controls.codigo.value).toBe('123456');
    c.confirmar();
    expect(confirmar).toHaveBeenCalledOnceWith('123456');
    fixture.detectChanges();
    expect(html.querySelectorAll('[data-codigos] li').length).toBe(2);
    expect(html.querySelector('[data-copiar-codigos]')).not.toBeNull();
    expect(html.querySelector('[data-descargar-codigos]')).not.toBeNull();
    c.ocultarCodigos();
    fixture.detectChanges();
    expect(html.querySelector('[data-codigos]')).toBeNull();
  });

  it('activa y obligatoria: códigos nuevos con el código de la app, sin «Desactivar»; avisa si quedan pocos', () => {
    const regenerarCodigos = jasmine.createSpy('regenerarCodigos').and.returnValue(of({ codigosRecuperacion: ['ABCDE-FGHJK'] }));
    const { fixture, c, html } = montar({ ...base, estado: 'activo', codigosDisponibles: 2 }, { regenerarCodigos });
    expect(html.querySelector('[data-codigos-nuevos]')).not.toBeNull();
    expect(html.querySelector('[data-desactivar]')).toBeNull();
    expect(html.querySelector('[data-codigos-disponibles]')?.classList).toContain('dato--aviso');
    c.regenerarCodigos();
    expect(regenerarCodigos).not.toHaveBeenCalled();
    c.formulario.controls.codigo.setValue('654321');
    c.regenerarCodigos();
    expect(regenerarCodigos).toHaveBeenCalledOnceWith('654321');
    fixture.detectChanges();
    expect(html.querySelectorAll('[data-codigos] li').length).toBe(1);
  });

  it('activa y no obligatoria: ofrece «Desactivar»; con equipos recordados, «Olvidar los equipos recordados»', () => {
    const olvidarEquipos = jasmine.createSpy('olvidarEquipos').and.returnValue(of({ olvidados: 2 }));
    const { html } = montar({ ...base, estado: 'activo', obligatorio: false, codigosDisponibles: 10, equiposRecordados: 2 }, { olvidarEquipos });
    expect(html.querySelector('[data-desactivar]')).not.toBeNull();
    expect(html.querySelector('[data-codigos-disponibles]')?.classList).not.toContain('dato--aviso');
    const equipos = html.querySelector('[data-equipos-recordados]')!;
    expect(equipos.textContent).toContain('AJUSTES.MFA.EQUIPOS');
    // Primero pregunta: si se cancela, no olvida nada.
    respuesta = false;
    equipos.querySelector<HTMLButtonElement>('button')!.click();
    expect(dialogo.open).toHaveBeenCalledTimes(1);
    expect(olvidarEquipos).not.toHaveBeenCalled();
    respuesta = true;
    equipos.querySelector<HTMLButtonElement>('button')!.click();
    expect(olvidarEquipos).toHaveBeenCalledTimes(1);
  });

  it('«Desactivar» pide confirmación en rojo, dice qué se borra y sin confirmar no desactiva', () => {
    const desactivar = jasmine.createSpy('desactivar').and.returnValue(of({ desactivado: true }));
    const { c } = montar({ ...base, estado: 'activo', obligatorio: false, codigosDisponibles: 10 }, { desactivar });
    c.formulario.controls.codigo.setValue('654321');
    respuesta = false;
    c.desactivar();
    const datos = dialogo.open.calls.mostRecent().args[1].data as { destructivo: boolean; mensaje: string };
    expect(datos.destructivo).toBeTrue();
    expect(datos.mensaje).toContain('códigos de recuperación');
    expect(desactivar).not.toHaveBeenCalled();
    respuesta = true;
    c.desactivar();
    expect(desactivar).toHaveBeenCalledOnceWith('654321');
  });

  it('sin equipos recordados no ofrece olvidarlos', () => {
    const { html } = montar({ ...base, estado: 'activo', codigosDisponibles: 10, equiposRecordados: 0 });
    expect(html.querySelector('[data-equipos-recordados]')).toBeNull();
  });
});
