import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { INDICADORES_RENDIMIENTO_IA, type RendimientoIaVista } from '@bizzgrowth-crm/contratos';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { RendimientoIaComponent, RendimientoIaService } from './rendimiento-ia.component';
import { celda, csvRendimiento, numero } from './rendimiento-ia';

/**
 * «Rendimiento de la IA» en Supervisión. Se fija: el % atendido solo por la IA con su ayuda, la asesoría agendada y
 * sus tres grupos, los motivos de traspaso, el comparativo con la IA como una fila más y la asesora sin vincular, las
 * líneas sin IA aparte, el guion donde no hay dato (nunca un cero inventado), el glosario plegable, el CSV (con los
 * mismos datos y a salvo de fórmulas) y que la pantalla no hable de saldo, tokens ni consumo. Datos inventados.
 */

const VISTA: RendimientoIaVista = {
  disponible: true,
  aviso: null,
  linea: 'ambas',
  desde: '2026-11-10',
  hasta: '2026-11-23',
  resumen: {
    conversaciones: 200, soloIa: 50, porcentajeSoloIa: 25, traspasadas: 80, ventanaAbierta: 12, sinRespuestaAun: 3, esperaMin: 15,
    asesoriaAgendada: 40, porcentajeAgendada: 20, agendadaIaSola: 10, agendadaIaConPersona: 5, agendadaPersona: 25, ventanaAsesoriaAbierta: 30,
    conversacionesSinIa: 7,
  },
  porDia: [{ clave: '2026-11-10', conversaciones: 20, soloIa: 5, porcentaje: 25, ventanaAbierta: 0, asesoriaAgendada: 4 }],
  porSemana: [{ clave: '2026-11-09', conversaciones: 100, soloIa: 20, porcentaje: 20, ventanaAbierta: 0, asesoriaAgendada: 20 }],
  porLinea: [{ clave: '304', linea: '304', nombre: '+57 304', conversaciones: 190, soloIa: 48, porcentaje: 25.3, ventanaAbierta: 0, asesoriaAgendada: 38, conIa: true }],
  motivos: [{ codigo: 'agenda', etiqueta: 'Agendar o gestionar una cita', cantidad: 50, porcentaje: 62.5 }],
  filas: [
    { codigo: 'ia', nombre: 'La IA', vinculada: true, conversaciones: 190, primeraRespuestaMin: 0.5, casosPrimeraRespuesta: 190, fueraDeHorario: 60, asesoriasAgendadas: 20, conversionPorcentaje: 10.5, recuperadas: 4 },
    { codigo: 'asesora', nombre: '=Ana [EJEMPLO]', vinculada: false, conversaciones: 100, primeraRespuestaMin: 12, casosPrimeraRespuesta: 80, fueraDeHorario: null, asesoriasAgendadas: 30, conversionPorcentaje: 30, recuperadas: 9 },
  ],
  indicadores: INDICADORES_RENDIMIENTO_IA.map(i => ({ ...i })),
  notas: ['Falta el horario de atención del negocio.'],
  calculadoEn: '2026-11-23T15:00:00.000Z',
};

describe('rendimiento-ia (lo puro)', () => {
  it('celda: entre comillas, sin fórmulas; número: coma y guion sin dato', () => {
    expect(celda('=1+1')).toBe(`"'=1+1"`);
    expect(celda('di "hola"')).toBe('"di ""hola"""');
    expect(celda(null)).toBe('""');
    expect(numero(12.5, ' %')).toBe('12,5 %');
    expect(numero(null)).toBe('—');
    expect(numero(0)).toBe('0');
  });

  it('el CSV lleva resumen, días, semanas, línea, motivos, comparativo y glosario, sin consumo', () => {
    const csv = csvRendimiento(VISTA);
    expect(csv.startsWith('﻿')).toBe(true);
    for (const parte of ['% atendido solo por la IA";"25"', '"Con asesoría agendada";"40"', '"Asesoría agendada: la IA sola";"10"', '"Por día"', '"Por semana (lunes)"', `"'+57 304";"Sí"`, '"Agendar o gestionar una cita";"50";"62,5"', '"La IA";"Sí";"190";"0,5"', `"'=Ana [EJEMPLO]";"No"`, '"Qué mide cada indicador"', '"Las dos líneas con IA"']) {
      expect(csv).toContain(parte);
    }
    expect(csv).toContain('"—"');
    expect(csv).not.toMatch(/\bsaldos?\b|\btokens\b|\bconsumos?\b/i);
  });
});

describe('RendimientoIaComponent', () => {
  let fixture: ComponentFixture<RendimientoIaComponent>;
  const llamadas: string[][] = [];

  async function montar(respuesta: () => ReturnType<RendimientoIaService['leer']>): Promise<void> {
    await TestBed.configureTestingModule({
      imports: [RendimientoIaComponent],
      providers: [
        { provide: RendimientoIaService, useValue: { leer: (...a: string[]) => { llamadas.push(a); return respuesta(); } } },
        { provide: SesionService, useValue: { usuario: signal({ id: 'u-1' }), cuentaActiva: signal(null), cuentaId: () => null } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(RendimientoIaComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const texto = () => (raiz().textContent ?? '').replace(/\s+/g, ' ');

  it('el porcentaje, los motivos, la IA como una fila más y el guion donde no hay dato', async () => {
    await montar(() => of(VISTA));
    expect(raiz().querySelector('[data-ri-solo-ia]')!.textContent).toContain('25 %');
    expect(raiz().querySelector('[data-ri-solo-ia] [data-ayuda]')).not.toBeNull();
    expect(raiz().querySelector('[data-ri-motivos] [data-barra="agenda"]')!.textContent).toContain('Agendar o gestionar una cita');
    const filas = raiz().querySelectorAll('[data-ri-comparativo] [data-fila]');
    expect(Array.from(filas).map(f => f.getAttribute('data-fila'))).toEqual(['ia', 'asesora']);
    expect(filas[0]!.textContent).toContain('La IA');
    expect(filas[1]!.textContent).toContain('—');
    expect(filas[1]!.querySelector('[data-ri-sin-vincular]')).not.toBeNull();
    expect(filas[0]!.querySelector('[data-ri-sin-vincular]')).toBeNull();
    expect(raiz().querySelector('[data-ri-agendada]')!.textContent).toContain('20 %');
    expect(raiz().querySelector('[data-ri-grupos]')!.textContent).toContain('10 la IA sola');
    expect(raiz().querySelector('[data-ri-sin-ia]')!.textContent).toContain('7 conversaciones');
    expect(raiz().querySelector('[data-ri-ventana]')!.textContent).toContain('12 conversaciones');
    expect(raiz().querySelector('[data-ri-nota]')!.textContent).toContain('horario de atención');
  });

  it('QA #7: semanas y líneas van en tablas distintas; la semana se lee como fecha', async () => {
    await montar(() => of(VISTA));
    const semanas = raiz().querySelector('[data-ri-por-semana]')!;
    const lineas = raiz().querySelector('[data-ri-por-linea]')!;
    expect(semanas.textContent).not.toContain('+57 304');
    expect(semanas.textContent).not.toContain('2026-11-09');
    expect(semanas.querySelectorAll('tbody tr').length).toBe(1);
    expect(lineas.querySelector('[data-linea="304"]')!.textContent).toContain('+57 304');
  });

  it('el glosario plegable explica cada indicador en una frase, y no habla de saldo, tokens ni consumo', async () => {
    await montar(() => of(VISTA));
    const ayuda = raiz().querySelector('[data-ri-ayuda]')!;
    expect(ayuda.tagName).toBe('DETAILS');
    expect(ayuda.querySelectorAll('dt').length).toBe(INDICADORES_RENDIMIENTO_IA.length);
    expect(texto()).not.toMatch(/\bsaldos?\b|\btokens\b|\bconsumos?\b|\bgast/i);
  });

  it('pide el rango de 14 días y la línea elegida; cambiar la línea vuelve a pedir', async () => {
    llamadas.length = 0;
    await montar(() => of(VISTA));
    expect(llamadas[0]![2]).toBe('ambas');
    expect(llamadas[0]![0] < llamadas[0]![1]).toBe(true);
    fixture.componentInstance.linea.set('304');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(llamadas.some(l => l[2] === '304')).toBe(true);
  });

  it('líneas sin IA: sin «solo IA», sin motivos ni fila de la IA, y la línea marcada', async () => {
    await montar(() =>
      of({
        ...VISTA,
        linea: 'sin_ia' as const,
        resumen: { ...VISTA.resumen, soloIa: null, porcentajeSoloIa: null, conversacionesSinIa: 0 },
        porLinea: [{ clave: '9', linea: '9', nombre: 'WhatsApp QR · Sede [EJEMPLO]', conversaciones: 10, soloIa: null, porcentaje: null, ventanaAbierta: 0, asesoriaAgendada: 2, conIa: false }],
        filas: [VISTA.filas[1]!],
      }),
    );
    expect(raiz().querySelector('[data-ri-solo-ia]')).toBeNull();
    expect(raiz().querySelector('[data-ri-motivos]')).toBeNull();
    expect(raiz().querySelector('[data-linea="9"]')!.textContent).toContain('sin IA');
    expect(Array.from(raiz().querySelectorAll('[data-ri-comparativo] [data-fila]')).map(f => f.getAttribute('data-fila'))).toEqual(['asesora']);
  });

  it('sin conversaciones, sin Chatwoot o con un fallo, lo dice sin inventar ceros', async () => {
    await montar(() => of({ ...VISTA, resumen: { ...VISTA.resumen, conversaciones: 0, soloIa: 0, porcentajeSoloIa: null } }));
    expect(raiz().querySelector('[data-ri-vacio]')).not.toBeNull();
    TestBed.resetTestingModule();
    await montar(() => of({ ...VISTA, disponible: false, aviso: 'El CRM no está leyendo Chatwoot en este momento.', filas: [], indicadores: [] }));
    expect(raiz().querySelector('[data-ri-sin-lectura]')!.textContent).toContain('no está leyendo Chatwoot');
    expect((raiz().querySelector('[data-ri-csv]') as HTMLButtonElement).disabled).toBe(true);
    TestBed.resetTestingModule();
    await montar(() => throwError(() => new Error('falla')));
    expect(raiz().querySelector('[data-ri-fallo]')).not.toBeNull();
  });
});
