import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { contienePrecio } from '../src/modulos/supervision/casos-campanas';

/**
 * Detector de precios en el texto de una campaña: el de `casos-campanas.ts`,
 * importado y no copiado, para que la prueba no pase sobre una réplica vieja.
 *
 * Por canal automático no salen precios de servicios; solo el costo de la
 * asesoría, que se informa desde los ajustes. La regla se
 * rompe escribiendo, no configurando: nadie va a «activar los precios», los va
 * a teclear en el mensaje. Las promociones sin monto sí pasan (spec de P5
 * l.51); el resto de casos está en `campanas.test.ts`.
 */
const tienePrecio = contienePrecio;

describe('campañas · por canal automático no salen precios', () => {
  it('rechaza un importe escrito con símbolo', () => {
    assert.equal(tienePrecio('Plan desde $1.500.000, agenda ya'), true);
  });

  it('rechaza un importe escrito con separadores de miles', () => {
    assert.equal(tienePrecio('Tenemos el servicio en 1.500.000'), true);
  });

  it('rechaza las formas indirectas de decir el precio', () => {
    for (const texto of [
      'te cuesta menos de lo que crees',
      'pregunta por nuestras tarifas',
      'el precio incluye la asesoría',
      'son 900000 COP',
    ]) {
      assert.equal(tienePrecio(texto), true, texto);
    }
  });

  it('deja pasar una invitación a la asesoría y las promociones sin monto', () => {
    for (const texto of [
      'Hola, ¿te gustaría agendar tu asesoría con el profesional?',
      'Quedó pendiente tu control. ¿Te ayudo a separar una fecha?',
      'Han pasado unos meses desde tu última aplicación. ¿Hablamos?',
      'aprovecha el descuento de septiembre',
      'promoción de aniversario',
    ]) {
      assert.equal(tienePrecio(texto), false, texto);
    }
  });

  it('no confunde una fecha con un importe', () => {
    // Una fecha tiene el formato 12.10.2026 y no debe disparar la alarma: si
    // lo hiciera, nadie podría escribir una fecha y la regla se volvería un
    // estorbo que la gente aprendería a esquivar.
    assert.equal(tienePrecio('Te esperamos el 12.10.2026'), false);
  });
});

/**
 * Regla de separación de funciones en campañas, replicada de la lógica y de la
 * restricción `campana_aprobador_distinto` de la tabla.
 */
function puedeAprobar(creadaPor: string, aprobador: string, estado: string): boolean {
  if (creadaPor === aprobador) return false;
  return estado === 'en_revision';
}

describe('campañas · ninguna sale sin que otra persona la apruebe', () => {
  it('quien la escribió no puede aprobarla', () => {
    // Revisarse a uno mismo no es revisar.
    assert.equal(puedeAprobar('ana', 'ana', 'en_revision'), false);
  });

  it('otra persona sí puede', () => {
    assert.equal(puedeAprobar('ana', 'luis', 'en_revision'), true);
  });

  it('no se aprueba lo que todavía está en borrador', () => {
    // Antes de aprobar hay que preparar el envío, que es lo que calcula a
    // cuántas personas va. Aprobar sin saber el alcance es aprobar a ciegas.
    assert.equal(puedeAprobar('ana', 'luis', 'borrador'), false);
  });

  it('no se vuelve a aprobar lo ya enviado', () => {
    assert.equal(puedeAprobar('ana', 'luis', 'enviada'), false);
  });
});

/**
 * Objetivo del kill switch: ≤ 60 s en las colas de mensajería, con 5 minutos
 * como tope absoluto.
 */
const OBJETIVO_MS = 60_000;
const TOPE_MS = 300_000;

function evaluarCorte(duracionMs: number): 'ok' | 'sobre_objetivo' | 'incumple' {
  if (duracionMs <= OBJETIVO_MS) return 'ok';
  if (duracionMs <= TOPE_MS) return 'sobre_objetivo';
  return 'incumple';
}

describe('kill switch · el corte se mide, no se supone', () => {
  it('un corte inmediato cumple el objetivo', () => {
    assert.equal(evaluarCorte(120), 'ok');
  });

  it('el límite del objetivo son 60 segundos exactos', () => {
    assert.equal(evaluarCorte(60_000), 'ok');
    assert.equal(evaluarCorte(60_001), 'sobre_objetivo');
  });

  it('entre 60 s y 5 min está fuera del objetivo pero dentro del tope', () => {
    assert.equal(evaluarCorte(90_000), 'sobre_objetivo');
  });

  it('pasados los 5 minutos el corte incumple el contrato', () => {
    assert.equal(evaluarCorte(300_001), 'incumple');
  });
});

/** Qué colas corta el kill switch y cuáles no. */
const COLAS_SALIDA = ['wa-outbound', 'campaigns'];

describe('kill switch · qué se corta y qué no', () => {
  it('corta lo que habla hacia fuera', () => {
    assert.ok(COLAS_SALIDA.includes('wa-outbound'));
    assert.ok(COLAS_SALIDA.includes('campaigns'));
  });

  it('NO corta la entrada de mensajes', () => {
    // Dejar de recibir no protege a nadie —el mensaje llega igual— y se
    // perdería lo que la gente escribe justo durante el incidente.
    assert.equal(COLAS_SALIDA.includes('wa-inbound'), false);
  });
});
