import { signal } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslateModule } from '@ngx-translate/core';
import { of, throwError } from 'rxjs';
import { DEFINICION_AGENDADAS, type AgendadasVista, type EnvioAgendadasVista } from '@bizzgrowth-crm/contratos';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { AgendadasComponent, AgendadasService } from './agendadas.component';
import { csvAgendadas } from './agendadas';
import { EnvioAgendadasService, leerCorreos } from './envio-agendadas.component';

/**
 * «Agendadas hoy» en Supervisión: la definición a la vista, los totales, una fila por agendamiento con quién agendó, la
 * cita, el profesional, el abono y la línea; los filtros que vuelven a pedir; el CSV (mismos datos, sin fórmulas y sin
 * teléfono, documento ni motivo) y los avisos. Datos inventados.
 */

const VISTA: AgendadasVista = {
  desde: '2026-11-27',
  hasta: '2026-11-27',
  linea: '',
  quien: '',
  definicion: DEFINICION_AGENDADAS,
  lineasDisponibles: true,
  aviso: null,
  recortada: false,
  valorAsesoriaCop: 80000,
  totales: {
    agendadas: 2,
    porIa: 1,
    porPersonas: 1,
    sinDato: 0,
    conAbono: 1,
    abonadoCop: 50000,
    porQuien: [
      { valor: 'ia', nombre: 'La IA', total: 1 },
      { valor: 'u-1', nombre: 'Asesora Uno [EJEMPLO]', total: 1 },
    ],
    porLinea: [{ valor: '4', nombre: 'Línea 300', total: 2 }],
  },
  opcionesLinea: [{ valor: '4', nombre: 'Línea 300' }],
  opcionesQuien: [
    { valor: 'ia', nombre: 'La IA' },
    { valor: 'u-1', nombre: 'Asesora Uno [EJEMPLO]' },
  ],
  filas: [
    {
      clave: 'l:1|2026-11-27',
      cliente: 'Bea Ejemplo',
      quienId: 'ia',
      quien: 'La IA',
      confirmoNombre: 'Supervisora [EJEMPLO]',
      agendadaEn: '2026-11-27T16:00:00.000Z',
      citaInicio: '2026-12-01T15:00:00.000Z',
      profesional: 'Profesional Ejemplo',
      abono: null,
      abonadoCop: 0,
      lineaId: 4,
      lineaNombre: 'Línea 300',
      fuentes: ['agenda_ia'],
    },
    {
      clave: 'p:2|2026-11-27',
      cliente: '=Ana Ejemplo',
      quienId: 'u-1',
      quien: 'Asesora Uno [EJEMPLO]',
      confirmoNombre: null,
      agendadaEn: '2026-11-27T14:00:00.000Z',
      citaInicio: '2026-11-30T14:00:00.000Z',
      profesional: 'Profesional Ejemplo',
      abono: 'validado',
      abonadoCop: 50000,
      lineaId: 4,
      lineaNombre: 'Línea 300',
      fuentes: ['cita', 'pipeline'],
    },
  ],
  calculadoEn: '2026-11-27T20:00:00.000Z',
};

describe('agendadas (el CSV)', () => {
  it('lleva filtros, definición, totales y una fila por agendamiento con sus 13 columnas; a salvo de fórmulas', () => {
    const csv = csvAgendadas(VISTA, a => (a === 'validado' ? 'Abonó' : a), { linea: 'Todas', quien: 'Todos' });
    expect(csv.startsWith('﻿')).toBe(true);
    const lineas = csv.split('\r\n');
    const cabecera = lineas.find(l => l.startsWith('"Agendada el día"'))!;
    expect(cabecera.split(';').length).toBe(13);
    const ana = lineas.find(l => l.includes('Ana Ejemplo'))!;
    expect(ana).toContain(`"'=Ana Ejemplo"`);
    expect(ana).toContain('"Asesora Uno [EJEMPLO]"');
    expect(ana).toContain('"Abonó";"50000"');
    expect(ana).toContain('"Cita del CRM, Pipeline"');
    expect(lineas.find(l => l.includes('Bea Ejemplo'))).toContain('"Supervisora [EJEMPLO]"');
    expect(csv).toContain(DEFINICION_AGENDADAS.slice(0, 30));
    expect(csv).not.toMatch(/tel[eé]fono|documento|c[eé]dula|motivo/i);
  });
});

const ENVIO: EnvioAgendadasVista = {
  activo: true,
  frecuencia: 'hora',
  horaDesde: 8,
  horaHasta: 18,
  destinatarios: ['gerencia@ejemplo.test', 'jefa@ejemplo.test'],
  maximo: 10,
  actualizadoPor: 'Gestión [EJEMPLO]',
  actualizadoEn: '2026-11-27T15:00:00.000Z',
  ultimoEnvio: null,
};

describe('AgendadasComponent', () => {
  let fixture: ComponentFixture<AgendadasComponent>;
  const llamadas: string[][] = [];
  let guardados: unknown[];
  let dialogo: { open: jasmine.Spy };
  let respuestaDialogo: unknown;

  async function montar(respuesta: () => ReturnType<AgendadasService['leer']>, escribe = true): Promise<void> {
    guardados = [];
    respuestaDialogo = undefined;
    dialogo = { open: jasmine.createSpy('open').and.callFake(() => ({ afterClosed: () => of(respuestaDialogo) })) };
    await TestBed.configureTestingModule({
      imports: [AgendadasComponent, TranslateModule.forRoot()],
      providers: [
        { provide: AgendadasService, useValue: { leer: (...a: string[]) => { llamadas.push(a); return respuesta(); } } },
        { provide: EnvioAgendadasService, useValue: { leer: () => of(ENVIO), guardar: (c: unknown) => { guardados.push(c); return of({ ...ENVIO, ...(c as object) }); } } },
        { provide: SesionService, useValue: { usuario: signal({ id: 'u-1' }), cuentaActiva: signal(null), cuentaId: () => null, puede: () => true, soloLectura: () => !escribe } },
      ],
    })
      .overrideProvider(MatDialog, { useValue: dialogo })
      .compileComponents();
    fixture = TestBed.createComponent(AgendadasComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = (): HTMLElement => fixture.nativeElement as HTMLElement;

  afterEach(() => TestBed.resetTestingModule());

  it('hoy por defecto: título, definición en una línea, totales y una fila por agendamiento', async () => {
    llamadas.length = 0;
    await montar(() => of(VISTA));
    expect(llamadas[0]![0]).toBe(llamadas[0]![1]);
    expect(raiz().querySelector('#ag-titulo')!.textContent).toContain('Agendadas hoy');
    expect(raiz().querySelector('[data-ag-definicion]')!.textContent).toContain('reserva de la IA confirmada');
    expect(raiz().querySelector('[data-ag-total]')!.textContent).toContain('2');
    expect(raiz().querySelector('[data-ag-ia]')!.textContent).toContain('1');
    const filas = Array.from(raiz().querySelectorAll('[data-ag-fila]'));
    expect(filas.map(f => f.getAttribute('data-quien'))).toEqual(['ia', 'u-1']);
    expect(filas[0]!.textContent).toContain('Confirmó Supervisora [EJEMPLO]');
    expect(filas[0]!.querySelector('[data-abono]')!.getAttribute('data-abono')).toBe('sin-dato');
    expect(filas[1]!.querySelector('[data-abono]')!.getAttribute('data-abono')).toBe('validado');
    expect(filas[1]!.textContent).toContain('Línea 300');
    expect((raiz().querySelector('[data-ag-csv]') as HTMLButtonElement).disabled).toBe(false);
  });

  it('cambiar la persona o la fecha vuelve a pedir; el rango no queda al revés', async () => {
    llamadas.length = 0;
    await montar(() => of(VISTA));
    const c = fixture.componentInstance;
    c.quien.set('u-1');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(llamadas.some(l => l[3] === 'u-1')).toBe(true);
    c.cambiarHasta('2026-11-20');
    expect(c.desde() <= c.hasta()).toBe(true);
    fixture.detectChanges();
    expect(raiz().querySelector('#ag-titulo')!.textContent).not.toContain('hoy');
  });

  it('sin filas, con aviso o con un fallo, lo dice', async () => {
    await montar(() => of({ ...VISTA, filas: [], aviso: 'El CRM no está leyendo Chatwoot en este momento: la línea sale sin dato.' }));
    expect(raiz().querySelector('[data-ag-vacio]')).not.toBeNull();
    expect(raiz().querySelector('[data-ag-aviso]')!.textContent).toContain('no está leyendo Chatwoot');
    TestBed.resetTestingModule();
    await montar(() => throwError(() => new Error('falla')));
    expect(raiz().querySelector('[data-ag-fallo]')).not.toBeNull();
  });

  it('«Enviar este reporte por correo»: plegado; al abrirlo dice en palabras qué va a pasar; quitar un correo pide confirmación en rojo', async () => {
    await montar(() => of(VISTA));
    const detalles = raiz().querySelector<HTMLDetailsElement>('[data-envio-agendadas]')!;
    expect(detalles.open).toBe(false);
    detalles.open = true;
    detalles.dispatchEvent(new Event('toggle'));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(raiz().querySelector('[data-envio-previa]')!.textContent).toContain('Cada hora en punto, de 8:00 a. m. a 6:00 p. m.');
    const correos = raiz().querySelector<HTMLTextAreaElement>('[data-envio-correos]')!;
    correos.value = 'gerencia@ejemplo.test';
    correos.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    respuestaDialogo = false;
    raiz().querySelector<HTMLButtonElement>('[data-envio-guardar]')!.click();
    expect(dialogo.open.calls.mostRecent().args[1].data.destructivo).toBe(true);
    expect(dialogo.open.calls.mostRecent().args[1].data.detalle).toBe('jefa@ejemplo.test');
    expect(guardados).toEqual([]);
    respuestaDialogo = true;
    raiz().querySelector<HTMLButtonElement>('[data-envio-guardar]')!.click();
    expect(guardados).toEqual([{ activo: true, frecuencia: 'hora', horaDesde: 8, horaHasta: 18, destinatarios: ['gerencia@ejemplo.test'] }]);
  });

  it('los correos se leen uno por línea (o con comas) y avisa del que no lo es', () => {
    expect(leerCorreos('Gerencia@Ejemplo.test, jefa@ejemplo.test\n\ngerencia@ejemplo.test')).toEqual({ correos: ['gerencia@ejemplo.test', 'jefa@ejemplo.test'], malos: [] });
    expect(leerCorreos('no-es-correo').malos).toEqual(['no-es-correo']);
  });
});
