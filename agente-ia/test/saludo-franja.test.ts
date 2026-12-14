import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { conLaFranjaDelNegocio, relojNatural } from '../src/turnos/naturalidad';
import { montar, webhook } from './e-buf-escenario';

// banco de 41 casos corrido de noche (19:50–20:50 de la ciudad del negocio): 33 respuestas del modelo decían «buenas
// tardes». El modelo no sabe la hora; el saludo con franja se corrige por código.
const NOCHE = new Date('2026-11-01T01:30:00Z'); // 20:30 en la ciudad del negocio
const MANANA = new Date('2026-11-01T14:00:00Z'); // 9:00 en la ciudad del negocio

describe('saludo del modelo con la franja de la ciudad del negocio (conLaFranjaDelNegocio, pura)', () => {
  it('de noche, «¡Buenas tardes!» pasa a «¡Buenas noches!» y el resto queda igual', () => {
    assert.equal(conLaFranjaDelNegocio('¡Buenas tardes! La asesoría dura unos 30 minutos 🌸', '¿cuánto dura?', NOCHE), '¡Buenas noches! La asesoría dura unos 30 minutos 🌸');
  });
  it('respeta minúsculas y corrige «buenos días» de noche', () => {
    assert.equal(conLaFranjaDelNegocio('Hola, buenos días. Te cuento.', 'hola', NOCHE), 'Hola, buenas noches. Te cuento.');
  });
  it('por la mañana, «buenas noches» pasa a «buenos días»', () => {
    assert.equal(conLaFranjaDelNegocio('¡Buenas noches, Ana!', 'hola', MANANA), '¡Buenos días, Ana!');
  });
  it('si el cliente abrió con una franja, se devuelve la suya (aunque no sea la de la ciudad del negocio)', () => {
    assert.equal(conLaFranjaDelNegocio('¡Buenas noches! Claro.', 'buenas tardes, una pregunta', NOCHE), '¡Buenas tardes! Claro.');
  });
  it('sin saludo con franja, el texto queda idéntico; y es idempotente', () => {
    const t = 'Claro, te cuento: la cita es en la tarde del jueves.';
    assert.equal(conLaFranjaDelNegocio(t, 'hola', NOCHE), t);
    const una = conLaFranjaDelNegocio('¡Buenas tardes!', 'hola', NOCHE);
    assert.equal(conLaFranjaDelNegocio(una, 'hola', NOCHE), una);
  });
});

describe('saludo del modelo con la franja de la ciudad del negocio (de punta a punta, CasosTurno)', () => {
  const real = relojNatural.ahora;
  after(() => {
    relojNatural.ahora = real;
  });
  it('de noche, lo que el modelo saluda como «buenas tardes» sale como «buenas noches»', async () => {
    const t = await montar('produccion', {
      extra: { chatwoot: { equipoEscaladoId: '7', usuariosTecnicos: [], tokenLectura: 'lectura' }, rafaga: { esperaMs: 0, topeMs: 15_000 } },
      modelo: () => '¡Buenas tardes! Con gusto te ayudo. ¿Qué servicio te interesa? 🌸',
    });
    relojNatural.ahora = () => NOCHE; // después de montar: el escenario fija su propio reloj
    try {
      const base = Date.now();
      const propio = { ...t.trabajo({ conversacion: '9311', texto: 'quiero información', enS: 0 }, '8101'), creadoEn: new Date(base - 1_000).toISOString() };
      await webhook(t, propio);
      try { await t.casos.procesar(propio); } catch { /* la ráfaga puede pedir reintento */ }
      t.casos.ahoraMs = () => base + 20_000;
      try { await t.casos.procesar(propio); } catch { /* ya respondido */ }
      const enviados = t.llamadas.filter((l) => l.metodo === 'enviar').map((l) => String(l.args[0]));
      assert.ok(enviados.length >= 1, 'respondió');
      assert.ok(enviados.some((x) => /buenas noches/i.test(x)), `dice «buenas noches»: ${JSON.stringify(enviados)}`);
      assert.ok(!enviados.some((x) => /buenas tardes/i.test(x)), `no dice «buenas tardes»: ${JSON.stringify(enviados)}`);
    } finally {
      await t.cerrar();
    }
  });
});
