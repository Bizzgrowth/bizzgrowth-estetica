/**
 * S3c y S3d en el CAMINO ACTUAL (sin el cerebro con herramientas): el primer mensaje se identifica como
 * asistente virtual, un fallo del modelo no traspasa por sí solo, el precio que el
 * catálogo del CRM marca como decible pasa la verificación (y ningún otro) y «yes», «ok», «sí claro» confirman tras el
 * resumen en modo modelo. CasosTurno con PGlite y modelo falso; todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cifras, preciosDeciblesDe, verificarSalida } from '../src/llm/verificar-salida';
import { afirmaConfirmar } from '../src/motor/agenda-ia';
import { normalizar } from '../src/motor/salida';
import { aplicarRedaccionModelo, decidir, MOTIVO_MODELO_SIN_RESPUESTA, TEXTO_MODELO_SIN_RESPUESTA } from '../src/turnos/decidir';
import { formatearMensaje } from '../src/turnos/formato';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido } from './apoyo-agenda';
import { INICIO_MS } from './e-buf-escenario';

const AHORA = new Date(INICIO_MS);
const pasos = (...textos: string[]) => textos.map((texto) => ({ texto }));

describe('S3c · camino actual: el primer mensaje dice que es el asistente virtual', () => {
  it('el saludo del primer mensaje lo dice (con el modelo) y el segundo no lo repite', async () => {
    const { salidas, m } = await correr([{ texto: 'hola', conversacion: '9282' }, { texto: 'quiero información del plan premium', conversacion: '9282' }], {
      modelo: () => '¡Hola! Qué gusto saludarte. ¿En qué te puedo ayudar?',
    });
    try {
      assert.match(leido(salidas[0]!), /Soy el asistente virtual de Negocio Ejemplo\./, leido(salidas[0]!));
      assert.ok(salidas[0]!.flags.includes('identificacion_art15'), salidas[0]!.flags.join(','));
      assert.doesNotMatch(leido(salidas[1]!), /asistente virtual/);
    } finally {
      await m.cerrar();
    }
  });

  it('también cuando responde el motor sin el modelo (una guarda) en el primer mensaje', async () => {
    const { salidas, m } = await correr([{ texto: 'tengo 15 años y quiero plan premium', conversacion: '9282' }]);
    try {
      assert.match(leido(salidas[0]!), /asistente virtual/, leido(salidas[0]!));
    } finally {
      await m.cerrar();
    }
  });
});

describe('S3d · camino actual: un fallo del modelo no traspasa por sí solo', () => {
  it('el modelo falla: sale la respuesta del motor, la conversación sigue con la IA y queda una marca para el equipo', async () => {
    const { salidas, m } = await correr(pasos('quiero información del plan premium'), {
      modelo: () => {
        throw new Error('gateway caído (doble)');
      },
    });
    try {
      const s = salidas[0]!;
      assert.notEqual(s.estado, 'escalado', `${leido(s)} | ${s.flags.join(',')}`);
      assert.equal(s.estado, 'enviado');
      assert.ok(!leido(s).includes(TEXTO_MODELO_SIN_RESPUESTA), leido(s));
      assert.ok(leido(s).trim().length > 0);
      assert.ok(s.flags.includes(MOTIVO_MODELO_SIN_RESPUESTA), s.flags.join(','));
      assert.equal(s.abrir, 0, 'no la abre para el equipo');
    } finally {
      await m.cerrar();
    }
  });

  it('si el motor ya la pasaba por su propio motivo (pide una persona), el fallo del modelo sigue pasándola', () => {
    const d = decidir('quiero hablar con una persona', 'pending', { consentimiento: 'aceptado', identificada: true, insistenciasPrecio: 0, estado: 'bot' }, {
      cuentaId: 'c',
      persona: { tipo: 'lead', id: 'p', nombre: null, nueva: false },
      recurrente: false,
      ajustes: { tono: 'calido', costoAsesoriaCop: 300_000, textoIdentificacion: '' },
      servicios: [],
      referente: null,
      pausa: { global: false, cuenta: false, canal: false },
    }, []);
    assert.equal(d.escalar, true);
    const fallo = aplicarRedaccionModelo(d, { texto: '', escalar: false, motivo: null, flags: ['llm_error'] }, false);
    assert.equal(fallo.escalar, true);
    assert.equal(fallo.motivo, d.motivo);
    assert.equal(fallo.respuesta, formatearMensaje(TEXTO_MODELO_SIN_RESPUESTA));
  });

  it('sin texto del motor, una pregunta que sigue la conversación (nunca un traspaso)', () => {
    const d = decidir('hola', 'pending', { consentimiento: 'aceptado', identificada: true, insistenciasPrecio: 0, estado: 'bot' }, {
      cuentaId: 'c',
      persona: { tipo: 'lead', id: 'p', nombre: null, nueva: false },
      recurrente: false,
      ajustes: { tono: 'calido', costoAsesoriaCop: 300_000, textoIdentificacion: '' },
      servicios: [],
      referente: null,
      pausa: { global: false, cuenta: false, canal: false },
    }, []);
    const fallo = aplicarRedaccionModelo({ ...d, escalar: false, respuesta: null }, { texto: '', escalar: false, motivo: null, flags: ['llm_sin_respuesta'] }, false);
    assert.equal(fallo.escalar, false);
    assert.equal(fallo.marca, true);
    assert.match(fallo.respuesta!, /Cuéntame un poco más/);
  });
});

describe('S3d · camino actual: el precio decible del catálogo del CRM', () => {
  it('verificarSalida: el valor decible pasa; cualquier otro precio sigue siendo una fuga', () => {
    const decibles = preciosDeciblesDe(['1 zona: 350.000 COP · 2 zonas: 600.000 COP']);
    assert.deepEqual(decibles.sort(), [350_000, 600_000]);
    assert.equal(verificarSalida('El plan premium para 1 zona cuesta $350.000.', [1_000_000], 300_000, '', undefined, { preciosDecibles: decibles }).ok, true);
    assert.equal(verificarSalida('El plan premium para 1 zona cuesta $350.000.', [1_000_000], 300_000).ok, false, 'sin el catálogo, bloqueado como antes');
    const otro = verificarSalida('El plan premium cuesta $450.000.', [1_000_000], 300_000, '', undefined, { preciosDecibles: decibles });
    assert.equal(otro.ok, false);
    assert.equal(otro.motivo, 'fuga_precio');
    // El precio de referencia del CRM (no decible) sigue bloqueado aunque haya otros decibles.
    assert.equal(verificarSalida('Cuesta $1.000.000.', [1_000_000], 300_000, '', undefined, { preciosDecibles: decibles }).ok, false);
    // En otra moneda nunca.
    assert.ok(cifras('350.000 dólares').every((c) => c.extranjera));
    assert.equal(verificarSalida('Cuesta 350.000 dólares.', [1_000_000], 300_000, '', undefined, { preciosDecibles: decibles }).ok, false);
  });

  it('de punta a punta: con el precio decible del CRM, el modelo puede decirlo; sin él, no', async () => {
    const respuesta = 'El plan premium para 1 zona cuesta $350.000 🌸 La asesoría cuesta $300.000 y se abona al servicio.';
    const conCatalogo = (precioDecible: string | null) => ({
      agenteCatalogoBuscar: async () => ({ resultados: [{ nombre: 'Plan premium', resumen: 'Plan premium.', precioDecible }] }),
    });
    const a = await correr(pasos('¿cuánto cuesta el plan premium?'), { modelo: () => respuesta, crmExtra: conCatalogo('1 zona: 350.000 COP') });
    try {
      assert.match(leido(a.salidas[0]!), /\$350\.000/, leido(a.salidas[0]!));
      assert.ok(a.m.peticiones.some((p) => p.some((x) => /Precio que el negocio permite decir/.test(String(x.content)))), 'el modelo lo recibe en la guía');
    } finally {
      await a.m.cerrar();
    }
    const b = await correr(pasos('¿cuánto cuesta el plan premium?'), { modelo: () => respuesta, crmExtra: conCatalogo(null) });
    try {
      assert.doesNotMatch(leido(b.salidas[0]!), /350\.000/, leido(b.salidas[0]!));
    } finally {
      await b.m.cerrar();
    }
  });
});

describe('S3d · camino actual: «yes», «ok», «sí claro» confirman tras el resumen (modo modelo)', () => {
  it('afirmaConfirmar acepta el «sí» en inglés y sigue sin aceptar negaciones ni preguntas', () => {
    for (const t of ['yes', 'Yes please', 'ok', 'okay thanks', 'sí claro', 'yeah', 'sure']) assert.equal(afirmaConfirmar(normalizar(t)), true, t);
    for (const t of ['yes?', 'no', 'not yet', 'ok, después te confirmo', 'yes, but cancel']) assert.equal(afirmaConfirmar(normalizar(t)), false, t);
  });

  for (const si of ['yes', 'ok', 'sí claro']) {
    it(`«${si}» tras el resumen confirma la cita`, async () => {
      const doble = dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA, diasCerrados: { '2026-11-02': 'festivo', '2026-11-16': 'festivo' } });
      const { salidas, m } = await correr(pasos('quiero agendar una asesoría de plan premium', 'la tercera', 'Laura Gómez Pérez, CC 52323819, tengo 34 años', si), { crmExtra: doble.crm });
      try {
        assert.match(leido(salidas[2]!), /^Te confirmo/, leido(salidas[2]!));
        assert.equal(salidas[3]!.motivo, 'agenda_ia_confirmada', `${leido(salidas[3]!)} | ${salidas[3]!.flags.join(',')}`);
        assert.ok(doble.llamadas.some((l) => l.ruta === 'confirmar'));
      } finally {
        await m.cerrar();
      }
    });
  }
});
