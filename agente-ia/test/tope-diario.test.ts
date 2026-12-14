/**
 * (sandbox, conversación 256): con el tope diario de tokens alcanzado, la IA pasó a una persona
 * sin llamar al modelo y la nota decía solo «fallo, plazo o tope». Ahora la nota dice que es el tope diario (todas las
 * conversaciones pasan a personas hasta la medianoche) y un fallo puntual conserva su nota de siempre. Todo sintético;
 * el modelo es un doble.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import { FLAG_TOPE_DIARIO, MOTIVO_MODELO_SIN_RESPUESTA, NOTA_TOPE_DIARIO, notaDeEscalado, TEXTO_MODELO_SIN_RESPUESTA } from '../src/turnos/decidir';
import { correr, leido } from './apoyo-agenda';
import { CONFIGURACIONES } from './e-buf-escenario';

const MODO = { modo: { modo: 'modelo', bandejas: [] as string[] } };
const conTope = (tokensDia: number) => ({ ...MODO, llm: { ...(CONFIGURACIONES.produccion.llm as object), tokensDia } });

describe('el tope diario de uso de la IA se dice en la nota', () => {
  it('la nota del tope no es la de un fallo puntual', () => {
    const tope = notaDeEscalado(MOTIVO_MODELO_SIN_RESPUESTA, null, [FLAG_TOPE_DIARIO, MOTIVO_MODELO_SIN_RESPUESTA]);
    assert.ok(tope.includes(NOTA_TOPE_DIARIO), tope);
    const fallo = notaDeEscalado(MOTIVO_MODELO_SIN_RESPUESTA, null, ['llm_error', MOTIVO_MODELO_SIN_RESPUESTA]);
    assert.match(fallo, /no respondió a tiempo/);
    assert.doesNotMatch(fallo, /tope diario/);
  });

  // S3d: sin el modelo, ya no pasa a una persona: responde el motor y la marca para el equipo lo dice.
  it('de punta a punta: sin hueco en el tope, no llama al modelo, responde el motor y la nota lo dice', async () => {
    let llamadas = 0;
    const { salidas, m } = await correr([{ texto: 'quiero agendar una cita para hoy' }], {
      modelo: () => {
        llamadas += 1;
        return 'no debería llamarse';
      },
      extra: conTope(1_000),
      // El día ya gastó su tope (como el en local: 1.988.800 de 2.000.000).
      antes: async (mm) => {
        await mm.db.query(`INSERT INTO consumo_llm (dia, tokens_entrada) VALUES ((now() AT TIME ZONE 'America/Bogota')::date, 1000)`);
      },
    });
    try {
      const s = salidas[0]!;
      assert.equal(llamadas, 0);
      assert.ok(!leido(s).includes(TEXTO_MODELO_SIN_RESPUESTA), leido(s));
      assert.deepEqual([s.estado, s.motivo], ['enviado', MOTIVO_MODELO_SIN_RESPUESTA]);
      assert.equal(s.abrir, 0);
      assert.ok(s.notas.some((n) => n.includes(NOTA_TOPE_DIARIO)), s.notas.join('\n'));
    } finally {
      await m.cerrar();
    }
  });

  it('el log avisa que se alcanzó el tope (una línea, no una por mensaje)', async () => {
    const avisos: string[] = [];
    const original = Logger.prototype.warn;
    Logger.prototype.warn = function (this: Logger, mensaje: unknown, ...resto: unknown[]) {
      avisos.push(String(mensaje));
      return original.call(this, mensaje, ...(resto as []));
    };
    const { m } = await correr([{ texto: 'hola, quiero agendar' }, { texto: 'para mañana' }, { texto: '¿hay alguien?' }], {
      modelo: () => 'no debería llamarse',
      extra: conTope(1_000),
      antes: async (mm) => {
        await mm.db.query(`INSERT INTO consumo_llm (dia, tokens_entrada) VALUES ((now() AT TIME ZONE 'America/Bogota')::date, 1000)`);
      },
    }).finally(() => {
      Logger.prototype.warn = original;
    });
    try {
      assert.equal(avisos.filter((a) => a.startsWith('Tope diario de tokens alcanzado')).length, 1, avisos.join('\n'));
    } finally {
      await m.cerrar();
    }
  });

  it('un fallo del modelo (no el tope) conserva la nota de siempre', async () => {
    const { salidas, m } = await correr([{ texto: 'quiero información del plan premium' }], {
      modelo: () => {
        throw new Error('gateway caído (doble)');
      },
      extra: MODO,
    });
    try {
      const s = salidas[0]!;
      assert.ok(s.notas.some((n) => /no respondió a tiempo/.test(n)), s.notas.join('\n'));
      assert.ok(!s.notas.some((n) => n.includes(NOTA_TOPE_DIARIO)));
    } finally {
      await m.cerrar();
    }
  });
});
