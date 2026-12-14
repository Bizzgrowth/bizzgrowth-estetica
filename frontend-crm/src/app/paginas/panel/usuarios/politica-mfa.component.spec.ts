import { TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import type { ResumenPoliticaMfa } from '@bizzgrowth-crm/contratos';
import { of, throwError } from 'rxjs';
import { MfaService } from '../../../core/shared/services/mfa.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { PoliticaMfaComponent, diaSiguiente } from './politica-mfa.component';

/**
 * «Código de seguridad obligatorio» en Usuarios. Apagado de fábrica; encenderlo pide un día a partir de
 * mañana (la misma regla que la API); cada rol dice cuántos ya lo tienen y abajo se ve quién falta.
 */
describe('PoliticaMfaComponent', () => {
  const base: ResumenPoliticaMfa = {
    encendida: false,
    exigidaDesde: null,
    roles: ['owner', 'admin', 'ADMIN', 'SUPERVISOR', 'AUDITORIA'],
    hoy: '2026-11-24',
    vigente: false,
    actualizadoEn: null,
    actualizadoPor: null,
    personas: [
      { rol: 'owner', nombre: 'Dirección', total: 2, conCodigo: 1 },
      { rol: 'SUPERVISOR', nombre: 'Supervisión', total: 1, conCodigo: 0 },
      { rol: 'ASESOR', nombre: 'Asesor comercial', total: 0, conCodigo: 0 },
    ],
    pendientes: [],
  };

  function montar(resumen: ResumenPoliticaMfa, guardar = (p: unknown) => of({ ...resumen, ...(p as object) })) {
    const guardarPolitica = jasmine.createSpy('guardarPolitica').and.callFake(guardar);
    const exito = jasmine.createSpy('exito');
    TestBed.configureTestingModule({
      imports: [PoliticaMfaComponent],
      providers: [
        provideNoopAnimations(),
        { provide: MfaService, useValue: { politica: () => of(resumen), guardarPolitica } },
        { provide: NotificadorService, useValue: { exito, error: () => undefined } },
      ],
    });
    const fixture = TestBed.createComponent(PoliticaMfaComponent);
    fixture.detectChanges();
    return { c: fixture.componentInstance, fixture, html: fixture.nativeElement as HTMLElement, guardarPolitica, exito };
  }

  it('apagado de fábrica: lo dice, el día está deshabilitado y cada rol cuenta quién ya lo tiene', () => {
    const { html } = montar(base);
    expect(html.querySelector('[data-estado-politica]')?.textContent).toContain('Apagado');
    expect((html.querySelector('[data-dia]') as HTMLInputElement).disabled).toBeTrue();
    expect((html.querySelector('[data-dia]') as HTMLInputElement).min).toBe('2026-11-25');
    expect((html.querySelector('[data-rol="owner"]') as HTMLInputElement).checked).toBeTrue();
    expect((html.querySelector('[data-rol="ASESOR"]') as HTMLInputElement).checked).toBeFalse();
    expect(html.textContent).toContain('1 de 2 ya lo tienen');
    expect(html.textContent).toContain('nadie con este rol');
    expect((html.querySelector('[data-guardar]') as HTMLButtonElement).disabled).toBeTrue();
    // Cada campo con su ayuda (?).
    expect(html.querySelectorAll('[data-ayuda]').length).toBeGreaterThanOrEqual(4);
  });

  it('encenderlo con el día de hoy no se envía y explica por qué; con mañana, guarda', () => {
    const { c, fixture, html, guardarPolitica, exito } = montar(base);
    c.encendida.set(true);
    c.dia.set('2026-11-24');
    c.guardar();
    fixture.detectChanges();
    expect(guardarPolitica).not.toHaveBeenCalled();
    expect(html.querySelector('[data-error]')?.textContent).toContain('a partir de mañana');
    c.dia.set('2026-12-01');
    c.guardar();
    expect(guardarPolitica).toHaveBeenCalledOnceWith({
      encendida: true,
      exigidaDesde: '2026-12-01',
      roles: ['owner', 'admin', 'ADMIN', 'SUPERVISOR', 'AUDITORIA'],
    });
    expect(exito).toHaveBeenCalled();
    fixture.detectChanges();
    expect(html.querySelector('[data-estado-politica]')?.textContent).toContain('Se exigirá desde el 1 de diciembre');
  });

  it('en vigor: avisa antes de sumar un rol y lista a quien falta', () => {
    const vigente: ResumenPoliticaMfa = {
      ...base,
      encendida: true,
      exigidaDesde: '2026-11-20',
      vigente: true,
      roles: ['owner'],
      pendientes: [{ nombre: 'Persona de ejemplo', rol: 'Dirección' }],
    };
    const { c, fixture, html } = montar(vigente);
    expect(html.querySelector('[data-estado-politica]')?.textContent).toContain('Exigido desde el 20 de noviembre');
    expect(html.querySelector('[data-pendientes]')?.textContent).toContain('Persona de ejemplo · Dirección');
    expect(html.querySelector('[data-aviso-sumar]')).toBeNull();
    c.cambiarRol('SUPERVISOR', { target: { checked: true } } as unknown as Event);
    fixture.detectChanges();
    expect(html.querySelector('[data-aviso-sumar]')).not.toBeNull();
    c.descartar();
    fixture.detectChanges();
    expect(html.querySelector('[data-aviso-sumar]')).toBeNull();
  });

  it('es un interruptor apagado de fábrica; encendido con día, dice en palabras qué va a pasar antes de guardar', () => {
    const { c, fixture, html } = montar(base);
    expect(html.querySelector('mat-slide-toggle[data-encendida]')).not.toBeNull();
    expect(html.querySelector('[data-vista-previa]')).toBeNull();
    c.cambiarEncendida(true);
    fixture.detectChanges();
    expect(html.querySelector('[data-vista-previa]')).toBeNull();
    c.dia.set('2026-12-01');
    fixture.detectChanges();
    const vista = html.querySelector('[data-vista-previa]')?.textContent ?? '';
    expect(vista).toContain('Hasta el 1 de diciembre');
    expect(vista).toContain('el CRM les pedirá activarlo');
    // Nada técnico del servidor en pantalla.
    expect(html.textContent).not.toContain('sistema ya lo exige');
  });

  it('con una sola persona en Dirección y Dirección exigida, recomienda tener dos', () => {
    const unaSola = { ...base, personas: [{ rol: 'owner' as const, nombre: 'Dirección', total: 1, conCodigo: 0 }] };
    const { c, fixture, html } = montar(unaSola);
    expect(html.querySelector('[data-una-direccion]')).toBeNull();
    c.cambiarEncendida(true);
    fixture.detectChanges();
    expect(html.querySelector('[data-una-direccion]')?.textContent).toContain('te recomendamos tener dos');
    c.cambiarRol('owner', { target: { checked: false } } as unknown as Event);
    fixture.detectChanges();
    expect(html.querySelector('[data-una-direccion]')).toBeNull();
  });

  it('si la API rechaza, deja su mensaje a la vista', () => {
    const { c, fixture, html } = montar(base, () => throwError(() => ({ codigo: 'validacion', mensaje: 'Hay un rol que no existe.' })));
    c.encendida.set(true);
    c.dia.set('2026-12-01');
    c.guardar();
    fixture.detectChanges();
    expect(html.querySelector('[data-error]')?.textContent).toContain('Hay un rol que no existe.');
  });

  it('diaSiguiente cruza meses y años', () => {
    expect(diaSiguiente('2026-11-30')).toBe('2026-12-01');
    expect(diaSiguiente('2026-12-31')).toBe('2027-01-01');
  });
});
