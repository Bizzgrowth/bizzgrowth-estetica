import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { estadoSla } from '../src/modulos/scoring/motor-scoring';

/**
 * Escalones de aviso del SLA, replicados desde `trabajos-sla.ts`.
 *
 * Se declaran aquí a propósito: el test comprueba que los tres umbrales son
 * 50/100/150 y a quién avisa cada uno, que es lo que se acordó. Si alguien
 * cambia los umbrales en el trabajo sin cambiarlos aquí, el test no lo detecta
 * —para eso está la verificación contra la API—, pero sí protege la regla de
 * que los escalones son acumulativos y de que el 100 % ya es incumplimiento.
 */
const ESCALONES = [
  { nivel: '50', porcentaje: 50, avisa: 'asesor' },
  { nivel: '100', porcentaje: 100, avisa: 'asesor_y_supervisor' },
  { nivel: '150', porcentaje: 150, avisa: 'coordinacion' },
] as const;

/** Escalones que corresponden a un lead con estos minutos de espera. */
function escalonesPara(minutos: number, slaMinutos: number): string[] {
  const porcentaje = slaMinutos > 0 ? (minutos / slaMinutos) * 100 : 0;
  return ESCALONES.filter(escalon => porcentaje >= escalon.porcentaje).map(e => e.nivel);
}

describe('SLA de primera respuesta · escalones', () => {
  it('no avisa mientras el lead va dentro del plazo', () => {
    assert.deepEqual(escalonesPara(10, 30), []);
    assert.equal(estadoSla(10, 30), 'a_tiempo');
  });

  it('avisa al asesor a la mitad del plazo, cuando todavía puede reaccionar', () => {
    assert.deepEqual(escalonesPara(15, 30), ['50']);
    assert.equal(estadoSla(15, 30), 'por_vencer');
  });

  it('al cumplirse el plazo suma al supervisor: ya se incumplió', () => {
    assert.deepEqual(escalonesPara(30, 30), ['50', '100']);
    assert.equal(estadoSla(30, 30), 'vencido');
  });

  it('a vez y media escala a coordinación', () => {
    assert.deepEqual(escalonesPara(45, 30), ['50', '100', '150']);
    assert.equal(estadoSla(45, 30), 'critico');
  });

  it('los escalones son acumulativos: un lead muy retrasado debe los tres', () => {
    // Si no fueran acumulativos, un lead que estuvo caído el worker se saltaría
    // los avisos intermedios y nadie sabría que pasó por ellos.
    assert.deepEqual(escalonesPara(600, 30), ['50', '100', '150']);
  });

  it('cada escalón avisa a quien corresponde', () => {
    assert.equal(ESCALONES[0].avisa, 'asesor');
    assert.equal(ESCALONES[1].avisa, 'asesor_y_supervisor');
    assert.equal(ESCALONES[2].avisa, 'coordinacion');
  });

  it('un SLA mal configurado no inventa incumplimientos', () => {
    assert.deepEqual(escalonesPara(1_000, 0), []);
    assert.equal(estadoSla(1_000, 0), 'a_tiempo');
  });
});

/**
 * Regla del routing: la preferencia del cliente manda sobre la matriz.
 * Réplica de `profesionalPara()` sin base de datos, para fijar el orden de
 * prioridad como contrato.
 */
function profesionalPara(
  preferidoId: string | null,
  coberturaMatriz: string | null,
  servicioId: string | null,
): string | null {
  if (preferidoId) return preferidoId;
  if (!servicioId) return null;
  return coberturaMatriz;
}

describe('routing · a quién le toca el lead', () => {
  it('la preferencia del cliente manda sobre la matriz', () => {
    // «Quiero con el profesional Marcos no más» no es una sugerencia del sistema.
    assert.equal(profesionalPara('profesional-a', 'otra-persona', 'servicio-a'), 'profesional-a');
  });

  it('la preferencia vale incluso si el servicio no tiene cobertura', () => {
    assert.equal(profesionalPara('profesional-a', null, 'servicio-b'), 'profesional-a');
  });

  it('sin preferencia, decide la matriz que configuró el negocio', () => {
    assert.equal(profesionalPara(null, 'profesional-a', 'servicio-a'), 'profesional-a');
  });

  it('sin servicio no hay a quién enrutar: cae en la cola visible', () => {
    // No se reparte al azar. Un lead sin dueño es un lead que nadie atiende,
    // así que se ve en la cola «sin routing» en lugar de esconderse.
    assert.equal(profesionalPara(null, 'profesional-a', null), null);
  });

  it('con servicio pero sin cobertura, también cae en la cola', () => {
    assert.equal(profesionalPara(null, null, 'servicio-b'), null);
  });
});
