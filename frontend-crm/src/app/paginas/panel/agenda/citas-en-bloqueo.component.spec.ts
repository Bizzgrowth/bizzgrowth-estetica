import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import type { CitaAfectadaBloqueo, VistaAjustesAgendaIa } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ejemploAbono, errorAbono, ReglaAbonoComponent } from '../agenda-ia/regla-abono.component';
import { CitasEnBloqueoComponent, decisionDe, tramoMovido } from './citas-en-bloqueo.component';

/**
 * Reasignación asistida (las citas que caen en un bloqueo, dentro del panel «Bloquear agenda») y la regla del abono de
 * «Lo que agenda la IA». Datos [EJEMPLO]; nada sale a la red.
 */

function cita(extra: Partial<CitaAfectadaBloqueo> = {}): CitaAfectadaBloqueo {
  return {
    citaId: 'c-1',
    inicio: '2099-03-03T14:00:00.000Z',
    fin: '2099-03-03T14:30:00.000Z',
    tipo: 'asesoria',
    motivo: 'Asesoría de consultoría estratégica [EJEMPLO]',
    estado: 'propuesta',
    clienteNombre: 'Lucía [EJEMPLO]',
    servicio: 'Consultoría estratégica',
    razonAlternativas: 'servicio',
    alternativas: [{ profesionalId: 'e-b', nombre: 'Profesional B [EJEMPLO]' }],
    dejada: false,
    avisoCliente: { posible: true, motivo: null },
    ...extra,
  };
}

describe('Reasignación asistida · reglas del panel', () => {
  it('mover conserva la duración; sin fecha u hora completas, nada', () => {
    expect(tramoMovido(cita(), '2099-03-04', '10:00')).toEqual({ inicio: '2099-03-04T15:00:00.000Z', fin: '2099-03-04T15:30:00.000Z' });
    expect(tramoMovido(cita(), '', '10:00')).toBeNull();
  });

  it('arma la decisión de cada opción y no avisa si el aviso no es posible', () => {
    const base = { profesionalId: 'e-b', fecha: '2099-03-04', hora: '10:00', avisar: true };
    expect(decisionDe(cita(), { ...base, accion: 'otro_profesional' })).toEqual({ decision: { accion: 'otro_profesional', profesionalId: 'e-b', avisarCliente: true } });
    expect(decisionDe(cita({ avisoCliente: { posible: false, motivo: 'apagado' } }), { ...base, accion: 'otro_horario' })).toEqual({
      decision: { accion: 'otro_horario', inicio: '2099-03-04T15:00:00.000Z', fin: '2099-03-04T15:30:00.000Z', avisarCliente: false },
    });
    expect(decisionDe(cita(), { ...base, accion: 'dejar' })).toEqual({ decision: { accion: 'dejar' } });
    expect('error' in decisionDe(cita(), { ...base, profesionalId: '', accion: 'otro_profesional' })).toBeTrue();
  });
});

describe('CitasEnBloqueoComponent', () => {
  it('propone pasarla al primero libre, dice qué va a pasar y aplica la decisión', async () => {
    await TestBed.configureTestingModule({
      imports: [CitasEnBloqueoComponent],
      providers: [provideNoopAnimations(), provideHttpClient(), provideHttpClientTesting(), { provide: NotificadorService, useValue: { error: () => undefined, exito: () => undefined } }],
    }).compileComponents();
    const fixture = TestBed.createComponent(CitasEnBloqueoComponent);
    fixture.componentRef.setInput('citas', [cita(), cita({ citaId: 'c-2', alternativas: [], servicio: null, razonAlternativas: 'comparten' })]);
    fixture.componentRef.setInput('ausente', 'Profesional A [EJEMPLO]');
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.citas__titulo')?.textContent).toContain('Sus 2 citas');
    expect(el.querySelector('[data-cita="c-1"] [data-vista-previa]')?.textContent).toContain('pasa a Profesional B [EJEMPLO] el mismo día');
    // Sin nadie libre: no se puede pasar, se propone dejarla.
    expect((el.querySelector('[data-cita="c-2"] [data-accion="otro_profesional"]') as HTMLInputElement).disabled).toBeTrue();
    expect(el.querySelector('[data-cita="c-2"] [data-sin-alternativas]')?.textContent).toContain('Nadie más está libre');
    expect((el.querySelector('[data-cita="c-2"] [data-accion="dejar"]') as HTMLInputElement).checked).toBeTrue();

    (el.querySelector('[data-cita="c-1"] [data-aplicar]') as HTMLButtonElement).click();
    const http = TestBed.inject(HttpTestingController);
    const req = http.expectOne(r => r.url.endsWith('/api/agenda/bloqueos/citas/c-1') && r.method === 'POST');
    expect(req.request.body).toEqual({ accion: 'otro_profesional', profesionalId: 'e-b', avisarCliente: true });
    req.flush({ citaId: 'c-1', accion: 'otro_profesional', aviso: 'enviado', mensaje: 'Pasada al otro profesional.' });
    fixture.detectChanges();
    expect(el.querySelector('[data-cita="c-1"] [data-resultado]')?.textContent).toContain('Pasada al otro profesional.');
  });
});

describe('Regla del abono', () => {
  const regla = { abonoActivo: true, abonoDias: 2, abonoTipo: 'porcentaje' as const, abonoValor: 50 };

  it('explica con un ejemplo lo que va a pasar, y si falta algo lo dice', () => {
    expect(ejemploAbono(regla, 300_000)).toContain('le pide un abono de $150.000');
    expect(ejemploAbono(regla, 300_000)).toContain('más de 2 días');
    expect(ejemploAbono(regla, null)).toContain('Falta el precio de la asesoría');
    expect(ejemploAbono({ ...regla, abonoActivo: false }, 300_000)).toContain('Apagada');
    expect(errorAbono({ ...regla, abonoValor: 120 })).toContain('1 a 100');
    expect(errorAbono({ ...regla, abonoTipo: 'monto', abonoValor: 10 })).toContain('El monto va de');
    expect(errorAbono({ ...regla, abonoActivo: false, abonoValor: 0 })).toBeNull();
  });

  it('muestra el valor de hoy y guarda solo la regla del abono', async () => {
    await TestBed.configureTestingModule({
      imports: [ReglaAbonoComponent],
      providers: [provideNoopAnimations(), provideRouter([]), provideHttpClient(), provideHttpClientTesting(), { provide: NotificadorService, useValue: { error: () => undefined, exito: () => undefined } }],
    }).compileComponents();
    const fixture = TestBed.createComponent(ReglaAbonoComponent);
    const vista = {
      zona: 'America/Bogota',
      ajustes: { abonoActivo: false, abonoDias: 2, abonoTipo: 'monto', abonoValor: 0 },
      horario: [],
      festivosNacionales: [],
      festivosConocidosHasta: '2099-12-31',
      precioAsesoriaCop: 300_000,
    } as unknown as VistaAjustesAgendaIa;
    fixture.componentRef.setInput('vista', vista);
    fixture.componentRef.setInput('puedeAdministrar', true);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-abono-ejemplo]')?.textContent).toContain('Apagada');
    fixture.componentInstance.cambiar({ abonoActivo: true, abonoTipo: 'porcentaje', abonoValor: 50 });
    fixture.detectChanges();
    expect(el.querySelector('[data-abono-hoy]')?.textContent).toContain('Hoy serían $150.000');
    (el.querySelector('[data-abono-guardar]') as HTMLButtonElement).click();
    const req = TestBed.inject(HttpTestingController).expectOne(r => r.method === 'PATCH' || r.method === 'PUT');
    expect(req.request.body).toEqual({ abonoActivo: true, abonoDias: 2, abonoTipo: 'porcentaje', abonoValor: 50 });
  });
});
