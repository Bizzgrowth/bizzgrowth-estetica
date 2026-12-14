/**
 * PLAN-CONTEXTO fase 2: el contexto por temas (`AGENTE_CONTEXTO=modular`). El modular poda las
 * instrucciones completas y el bloque de la base; nunca añade ni cambia texto. Todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { bloqueBase } from '../src/conocimiento/base-negocio';
import { instrucciones } from '../src/llm/agente-llm';
import { configuracionContexto, llevaFecha, podarInstrucciones, REGLA_6_CORTA, temasDelTurno } from '../src/llm/contexto-modular';
import type { ContextoAgente } from '../src/comun/contratos';

const CTX = {
  cuentaId: '00000000-0000-0000-0000-000000000001',
  persona: { tipo: 'lead', id: '00000000-0000-0000-0000-0000000000aa', nombre: null, nueva: true },
  recurrente: false,
  ajustes: { tono: 'calido', costoAsesoriaCop: 300000, textoIdentificacion: 'Hola, soy el asistente virtual del negocio.' },
  servicios: [],
  referente: null,
  pausa: { global: false, cuenta: false, canal: false },
} as unknown as ContextoAgente;

describe('interruptor', () => {
  it('por defecto «completo»; «modular» se acepta; un valor raro hace fallar el arranque', () => {
    assert.equal(configuracionContexto({}), 'completo');
    assert.equal(configuracionContexto({ AGENTE_CONTEXTO: 'Modular' }), 'modular');
    assert.throws(() => configuracionContexto({ AGENTE_CONTEXTO: 'mitad' }));
  });
});

describe('temas del turno (por código)', () => {
  it('«hola» y «buenas tardes» no tocan ningún tema', () => {
    for (const t of ['hola', 'buenas tardes']) {
      const x = temasDelTurno(t);
      assert.ok(!x.precio && !x.agenda && !x.ubicacion && !x.horario && !x.necesidad, t);
      assert.equal(llevaFecha(x), false, t);
    }
  });
  it('precio, agenda, ubicación, necesidad y cuerpo', () => {
    assert.ok(temasDelTurno('¿cuánto cuesta el plan premium?').precio);
    assert.ok(temasDelTurno('quiero agendar una asesoría').agenda);
    assert.ok(temasDelTurno('¿dónde quedan?').ubicacion);
    assert.ok(temasDelTurno('mi piel está flácida, qué me recomiendan').necesidad);
    assert.ok(temasDelTurno('qué tienen para el abdomen').cuerpo);
    assert.ok(temasDelTurno('hola', { agendaEnCurso: true }).agenda);
  });
});

describe('las instrucciones podadas solo quitan', () => {
  const completas = instrucciones(CTX, [], false, 'BASE', { base: true, agendaTraspaso: true, agendaIa: true });
  it('un saludo: sin la regla de precio E, sin ejemplos de precio, regla 6 corta y sin la dirección', () => {
    const p = podarInstrucciones(completas, temasDelTurno('hola'), '$300.000');
    assert.ok(p.length < completas.length * 0.85, `${p.length} frente a ${completas.length}`);
    assert.doesNotMatch(p, /^E\. Precio/m);
    assert.doesNotMatch(p, /«¿Cuánto cuesta el Plan total\?»/);
    assert.match(p, new RegExp(REGLA_6_CORTA.slice(0, 40).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.doesNotMatch(p, /^Dirección: /m);
    assert.match(p, /^Asesoría: \$300\.000\./m);
    // Las guardas siguen enteras.
    for (const g of ['1. ', '2. ', '3. ', '4. ', '5. ', '8. ', '9. ', '10. ', 'A. ', 'B. ', 'G. ', 'H. ', 'J. ']) {
      assert.equal(p.split('\n').find((l) => l.startsWith(g)), completas.split('\n').find((l) => l.startsWith(g)), g);
    }
  });
  it('una pregunta de precio conserva E y sus ejemplos', () => {
    const p = podarInstrucciones(completas, temasDelTurno('¿cuánto cuesta?'), '$300.000');
    assert.match(p, /^E\. Precio/m);
    assert.match(p, /«¿Cuánto cuesta el Plan total\?»/);
  });
  it('con agenda va la regla 6 completa', () => {
    const p = podarInstrucciones(completas, temasDelTurno('quiero agendar'), '$300.000');
    assert.match(p, /^6\. Agendar: la agenda la lleva el sistema, no tú/m);
  });
  it('cada línea podada existe tal cual en las completas (salvo la regla 6 corta y la asesoría)', () => {
    const lineas = new Set(completas.split('\n'));
    for (const l of podarInstrucciones(completas, temasDelTurno('hola'), '$300.000').split('\n')) {
      if (l === REGLA_6_CORTA || l === 'Asesoría: $300.000.') continue;
      assert.ok(lineas.has(l), l);
    }
  });
});

describe('la regla J solo con marcas', () => {
  const completas = instrucciones(CTX, [], false, 'BASE', { base: true });
  it('sin marcas en la conversación no va; con marcas, sí', () => {
    assert.doesNotMatch(podarInstrucciones(completas, temasDelTurno('hola'), '$300.000', { conMarcas: false }), /^J\. Las marcas/m);
    assert.match(podarInstrucciones(completas, temasDelTurno('hola'), '$300.000', { conMarcas: true }), /^J\. Las marcas/m);
    assert.match(podarInstrucciones(completas, temasDelTurno('hola'), '$300.000'), /^J\. Las marcas/m);
  });
});
