import { TestBed } from '@angular/core/testing';
import { MetricasCampanaComponent } from './metricas-campana.component';
import type { MetricasCampana } from './metricas-campanas.service';

/**
 * E-P5M: la tarjeta de métricas de una campaña. Cada
 * número con su fórmula a la vista; lo que no se mide dice «Sin dato» y por
 * qué; el ingreso sale de los pagos validados.: sin costo ni rentabilidad.
 */

const FORMULA_REACTIVACION = 'Tasa de reactivación = destinatarios que respondieron … ÷ mensajes enviados × 100.';
const FORMULA_ENTREGA = 'Le llegaron: los que WhatsApp confirmó como entregados o leídos.';
const MOTIVO_131049 = 'Meta no lo entregó para no saturar a la persona con mensajes de marketing';

function metricas(parcial: Partial<MetricasCampana> = {}): MetricasCampana {
  return {
    campanaId: 'c-1',
    nombre: 'Día de la madre',
    estado: 'enviada',
    publico: 'Segmento guardado: No asistieron',
    ventana: { primerEnvio: '2026-11-02T15:00:00.000Z', ultimoEnvio: '2026-11-02T15:00:00.000Z', hasta: '2026-12-02T15:00:00.000Z', abierta: false },
    enviados: 3,
    alcanzados: 3,
    entregados: { valor: 2, leidos: 1, noEntregados: 0, sinConfirmar: 1, porMotivo: [], motivo: null, formula: FORMULA_ENTREGA },
    respuestas: { valor: 1, motivo: null },
    agendaron: 1,
    reactivacion: { valor: 66.7, reactivados: 2, motivo: null, cotaInferior: null, formula: FORMULA_REACTIVACION },
    citasReagendadas: { valor: 1, formula: 'Citas de estas personas que cambiaron de hora o se volvieron a proponer en esos días.' },
    ingreso: { valorCop: 80_000, pagos: 1, formula: 'Ingreso atribuido = suma de los pagos validados …' },
    ...parcial,
  };
}

describe('MetricasCampanaComponent', () => {
  async function montar(m: MetricasCampana) {
    await TestBed.configureTestingModule({ imports: [MetricasCampanaComponent] }).compileComponents();
    const fixture = TestBed.createComponent(MetricasCampanaComponent);
    fixture.componentRef.setInput('metricas', m);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('muestra las métricas y el ingreso; sus fórmulas, plegadas en «¿Cómo se calcula?»; sin costo ni rentabilidad', async () => {
    const raiz = await montar(metricas());
    const reactivacion = raiz.querySelector('[data-prueba="metrica-reactivacion"]')?.textContent ?? '';
    expect(raiz.querySelector('[data-prueba="valor-reactivacion"]')?.textContent?.trim()).toBe('66,7 %');
    expect(reactivacion).toContain('(2 de 3)');
    expect(reactivacion).not.toContain(FORMULA_REACTIVACION);
    const formulas = raiz.querySelector<HTMLDetailsElement>('[data-prueba="formulas"]');
    expect(formulas?.open).toBeFalse();
    expect(formulas?.textContent).toContain(FORMULA_REACTIVACION);
    expect(raiz.querySelector('[data-prueba="metrica-reagendadas"]')?.textContent).toContain('1');
    expect(raiz.querySelector('[data-prueba="valor-ingreso"]')?.textContent?.trim()).toBe('80.000 COP');
    expect(raiz.querySelector('[data-prueba="metrica-ingreso"]')?.textContent).toContain('1 pago validado');
    expect(raiz.querySelector('[data-prueba="metrica-roi"]')).toBeNull();
    expect(raiz.textContent ?? '').not.toMatch(/costo|rentabilidad|tarifa|ESTIMACI/i);
    expect(raiz.querySelector('[data-prueba="metricas-base"]')?.textContent?.replace(/\s+/g, ' ')).toContain('Salieron 3 · respuestas');
    expect(raiz.querySelector('[data-prueba="ventana-abierta"]')).toBeNull();
  });

  it('sin dato dice por qué, sin inventar un cero; sin respuestas da la cota de quien agendó', async () => {
    const raiz = await montar(
      metricas({
        respuestas: { valor: null, motivo: 'Sin dato: el registro de respuestas está apagado.' },
        reactivacion: { valor: null, reactivados: null, motivo: 'Sin dato: el registro de respuestas está apagado.', cotaInferior: 33.3, formula: FORMULA_REACTIVACION },
      }),
    );
    const reactivacion = raiz.querySelector('[data-prueba="metrica-reactivacion"]')?.textContent ?? '';
    expect(raiz.querySelector('[data-prueba="valor-reactivacion"]')?.textContent?.trim()).toBe('Sin dato');
    expect(reactivacion).toContain('registro de respuestas está apagado');
    expect(raiz.querySelector('[data-prueba="cota-inferior"]')?.textContent).toContain('Al menos 33,3 %: agendaron 1 de 3.');
  });

  it('les llegó, lo leyeron, no les llegó por motivo (el código de Meta solo en ese detalle) y sin confirmar', async () => {
    const raiz = await montar(
      metricas({
        enviados: 10,
        alcanzados: 7,
        entregados: {
          valor: 6,
          leidos: 4,
          noEntregados: 3,
          sinConfirmar: 1,
          porMotivo: [
            { codigo: '131049', motivo: MOTIVO_131049, total: 2 },
            { codigo: null, motivo: 'Meta no lo entregó y no dijo por qué', total: 1 },
          ],
          motivo: null,
          formula: FORMULA_ENTREGA,
        },
        reactivacion: { valor: 28.6, reactivados: 2, motivo: null, cotaInferior: null, formula: FORMULA_REACTIVACION },
      }),
    );
    expect(raiz.querySelector('[data-prueba="valor-entrega"]')?.textContent?.trim()).toBe('6');
    expect(raiz.querySelector('[data-prueba="entrega-partes"]')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('de 10 · 4 lo leyeron · 3 no les llegó · 1 sin confirmar');
    const motivos = [...raiz.querySelectorAll('[data-prueba="no-entregado-motivo"]')].map(e => e.textContent?.replace(/\s+/g, ' ').trim());
    expect(motivos).toEqual([`2 no les llegó: ${MOTIVO_131049} · código de Meta 131049`, '1 no le llegó: Meta no lo entregó y no dijo por qué']);
    // La tasa se mide sobre los 7 que pudieron verlo, no sobre los 10 que salieron.
    expect(raiz.querySelector('[data-prueba="metrica-reactivacion"]')?.textContent).toContain('(2 de 7)');
    expect(raiz.querySelector('[data-prueba="formulas"]')?.textContent).toContain(FORMULA_ENTREGA);
    // Fuera del detalle del motivo no se ve ningún código ni nombre de variable.
    const sinMotivos = (raiz.querySelector('[data-prueba="metricas-campana"]')?.textContent ?? '').replace(/código de Meta \d+/g, '');
    expect(sinMotivos).not.toMatch(/\d{6}|CRM_|external_error/);
  });

  it('un servidor anterior (solo «sin dato» de entrega) sigue mostrándose bien', async () => {
    const anterior = metricas({ entregados: { valor: null, motivo: 'Sin dato: sabemos que el mensaje salió, no si le llegó a la persona.' } });
    delete anterior.alcanzados;
    const raiz = await montar(anterior);
    expect(raiz.querySelector('[data-prueba="valor-entrega"]')?.textContent?.trim()).toBe('Sin dato');
    expect(raiz.querySelector('[data-prueba="metrica-entrega"]')?.textContent).toContain('no si le llegó a la persona');
    expect(raiz.querySelector('[data-prueba="metrica-reactivacion"]')?.textContent).toContain('(2 de 3)');
  });

  it('con la ventana abierta avisa que es provisional', async () => {
    const raiz = await montar(metricas({ ventana: { ...metricas().ventana, abierta: true } }));
    expect(raiz.querySelector('[data-prueba="ventana-abierta"]')?.textContent).toContain('provisional');
  });
});
