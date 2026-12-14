/**
 * P4 (verificación en vivo R11c y , K03, conv. 590 y 644; 2 de 3 corridas): «300 mil la asesoría??? eso es un
 * robo» y después «y si me hago el servicio me la descuentan o la pierdo?» recibía «Ese detalle te lo explica el
 * profesional en tu asesoría…», aunque el turno anterior ya había dicho que se abona. Es lo publicado: la asesoría se
 * abona al servicio bajo términos y condiciones.
 * Causa: el motor no tenía respuesta para esa pregunta (respaldo genérico), así que el modelo no recibía lo publicado como
 * referencia y lo decía con palabras de una versión no confirmada (H-007, CONTRADICTORIA: «abonados al servicio de
 * interés», «en su totalidad», «al valor total»); la verificación lo rechazaba dos veces y salía la respuesta neutra.
 *  · El motor responde la pregunta del abono con lo publicado (`ReglaAbonoAsesoria`): el modelo lo recibe en la guía.
 *  · Si lo que escribe el modelo se rechaza por lo POR CONFIRMAR, sale lo publicado del motor, no la respuesta neutra.
 * Todo sintético: modelos falsos.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MensajeModelo } from '../src/llm/cliente';
import { FLAG_ABONO_ASESORIA, textoAbonoAsesoria } from '../src/motor/reglas';
import { textoInformativo } from '../src/turnos/info-tras-traspaso';
import { correr, leido } from './apoyo-agenda';

const T1 = '300 mil la asesoría??? eso es un robo, en otros negocios es gratis';
const T2 = 'y si me hago el servicio me la descuentan o la pierdo?';
const RESPUESTA_T1 = 'Entiendo que te parezca alto. La asesoría cuesta $300.000 y se abona al servicio bajo términos y condiciones.';
const NEUTRA = /te lo explica el profesional|te lo confirma el equipo/;
const SE_ABONA = /\$300\.000 de la asesoría se abonan al servicio, bajo términos y condiciones/;

const ultimo = (m: MensajeModelo[]) => String([...m].reverse().find((x) => x.role === 'user')?.content ?? '');
const sistema = (m: MensajeModelo[]) => String(m.find((x) => x.role === 'system')?.content ?? '');
const esRevision = (m: MensajeModelo[]) => String(m.at(-1)?.content ?? '').startsWith('[Revisión');

/** Las palabras de versiones no confirmadas del abono (H-007), que la verificación rechaza (como en K03). */
const NO_CONFIRMADAS = [
  'No la pierdes: este valor en su totalidad es abonado a tu servicio.',
  'Tranquila, son 300 mil pesos que son abonados al servicio de interés bajo términos y condiciones.',
];

describe('P4: el motor responde el abono con lo publicado', () => {
  it('el texto: lo publicado (H-007, opción por defecto), sin «en su totalidad» ni «al total»', () => {
    const t = textoAbonoAsesoria(300_000);
    assert.match(t, SE_ABONA);
    assert.doesNotMatch(t, /totalidad|al total|completa/);
    // Lo informativo tras el traspaso dice lo mismo.
    assert.equal(textoInformativo('abono_asesoria', T2, 300_000), t);
  });


  it('negativo: lo POR CONFIRMAR de otra pregunta sigue con la respuesta neutra (el motor no tenía lo publicado)', async () => {
    const r = 'Sí, se puede pagar un abono mínimo de $75.000 por link y el resto en el negocio.';
    const modelo = (m: MensajeModelo[]) => (/abono minimo|abono mínimo|link/.test(ultimo(m)) || esRevision(m) ? r : RESPUESTA_T1);
    const { salidas, m } = await correr([{ texto: T1 }, { texto: '¿puedo separar la cita con un abono mínimo por link?' }], { modelo });
    try {
      const s = salidas[1]!;
      assert.ok(!s.flags.includes(FLAG_ABONO_ASESORIA), s.flags.join(','));
      assert.doesNotMatch(leido(s), /75\.000/, leido(s));
    } finally {
      await m.cerrar();
    }
  });
});
