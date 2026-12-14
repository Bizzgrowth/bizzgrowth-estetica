/**
 * R12 · P3 (verificación en vivo R11e, conv. 682, 1 de 5 corridas). Sin una lista en el último mensaje
 * del agente («¿Qué día te queda mejor y en qué franja…?»), ante «la tercera» el modelo respondió «Perfecto, el sábado 21
 * de noviembre a las 10:00 a. m.» y debajo los tres horarios que el código ofrecía en ese turno: dio por elegida la tercera
 * de una lista que el cliente no había visto.
 *  · La regla B del prompt ya le dice que pregunte. Lo nuevo es una verificación de hecho que solo escala: con un mensaje
 *    que es una referencia por su orden y sin una lista antes (ni en el último mensaje del agente ni en los horarios que
 *    guarda el estado), una frase que afirma uno de los horarios del turno («Perfecto, el sábado 21…») o repite la opción
 *    («Listo, la tercera») se rechaza y se reescribe (la corrección le pide preguntar a qué se refiere).
 *  · Negativos: la aclaración, la oferta sola, con una lista antes, con horarios ya ofrecidos en el estado, y un mensaje
 *    que no es una referencia.
 * Todo sintético: modelos falsos y datos inventados.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import type { ContextoAgente } from '../src/comun/contratos';
import type { Conocimiento } from '../src/conocimiento/conocimiento';
import { AgenteLlm, correccionDelSistema, daPorElegidaSinLista, type PeticionRedaccion } from '../src/llm/agente-llm';
import type { MensajeModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { MemoriaHistorial, type Historial } from '../src/llm/historial';
import type { EstadoAgenda } from '../src/motor/reglas';
import type { BaseDatos } from '../src/nucleo/base-datos';
import type { Configuracion } from '../src/nucleo/configuracion';
import { redisEnMemoria } from './apoyo';
import { correr, leido } from './apoyo-agenda';

Logger.overrideLogger(false);

const AHORA = new Date('2026-11-15T19:00:00Z');
const INICIOS = ['2026-11-17T09:00:00-05:00', '2026-11-17T14:00:00-05:00', '2026-11-21T10:00:00-05:00'];
const LISTA = '- El martes 17 de noviembre a las 9:00 a. m.\n- El martes 17 de noviembre a las 2:00 p. m.\n- El sábado 21 de noviembre a las 10:00 a. m.';
const OFERTA = `Tengo estos tres espacios para tu asesoría:\n\n${LISTA}\n\n¿Cuál prefieres?`;
/** El último mensaje del agente en C21 (conv. 682): sin lista. */
const SIN_LISTA =
  'La asesoría tiene un costo de $300.000 y ese valor se abona al servicio bajo términos y condiciones.\n\n¿Qué día te queda mejor y en qué franja, en la mañana o en la tarde?';
/** Lo que salió en la conv. 682. */
const C21 = `Perfecto, el sábado 21 de noviembre a las 10:00 a. m. Te dejo los espacios que tengo disponibles para que confirmes:\n\n${LISTA}\n\n¿Cuál prefieres?`;
const ACLARA = `¿A qué te refieres con «la tercera»? Te dejo los espacios que tengo para tu asesoría:\n\n${LISTA}\n\n¿Cuál prefieres?`;

describe('R12 · P3 (C21): dar por elegida una opción sin una lista antes (daPorElegidaSinLista, pura)', () => {
  const elige = (respuesta: string, mensaje = 'la tercera', ultimo = SIN_LISTA, antes: readonly string[] = [], inicios: readonly string[] = INICIOS) =>
    daPorElegidaSinLista(respuesta, mensaje, ultimo, antes, inicios, AHORA);

  it('la respuesta de la conv. 682 y variantes que afirman la elección', () => {
    for (const r of [
      C21,
      `Listo, el sábado 21 a las 10:00 a. m. 🌸\n\n${LISTA}`,
      'Perfecto, te dejo el martes 17 de noviembre a las 2:00 p. m. para tu asesoría.',
      'Listo, la tercera 🌸',
      'Perfecto, entonces la tercera opción.',
    ]) assert.equal(elige(r), true, r);
    for (const m of ['la tercera', 'La tercera', 'la 3', 'la ultima', 'esa', 'si, la tercera', 'dale la tercera']) assert.equal(elige(C21, m), true, m);
  });

  it('negativo: la aclaración y la oferta sola no eligen nada', () => {
    for (const r of [
      ACLARA,
      OFERTA,
      `Claro que sí, te dejo los espacios que tenemos:\n\n${LISTA}\n\n¿Cuál prefieres?`,
      'Perdona, en mi mensaje anterior no te dejé una lista. ¿A qué te refieres con «la tercera»?',
      '¿Te refieres al sábado 21 de noviembre a las 10:00 a. m.?',
      'Tengo el martes 17 a las 9:00 a. m., el martes 17 a las 2:00 p. m. y el sábado 21 a las 10:00 a. m. ¿Cuál prefieres?',
    ]) assert.equal(elige(r), false, r);
  });

  it('negativo: con una lista en el último mensaje o con horarios ya ofrecidos en el estado, la elección es del motor', () => {
    assert.equal(elige(C21, 'la tercera', OFERTA), false);
    assert.equal(elige(C21, 'la tercera', SIN_LISTA, INICIOS), false);
  });

  it('negativo: un mensaje que no es una referencia por su orden', () => {
    for (const m of ['quiero el sábado a las 10', '¿cuánto vale?', 'en la mañana']) assert.equal(elige(C21, m), false, m);
  });

  it('la corrección le pide preguntar a qué se refiere, sin dar nada por elegido', () => {
    const c = correccionDelSistema('eleccion_sin_lista');
    assert.match(c, /no tenía una lista/);
    assert.match(c, /pregúntale a qué se refiere/);
    assert.match(c, /no des por elegido ningún horario/);
  });
});

/*
 * En `redactar`, como en la conv. 682: el último mensaje sin lista, el turno ofrece los tres horarios (`ofertaAgendaIa`)
 * y el modelo escribe la elección y la lista.
 */
const texto = (contenido: string): RespuestaModelo => ({ mensaje: { role: 'assistant', content: contenido }, tokensEntrada: 100, tokensSalida: 20, finishReason: 'stop' });
function banco(guion: string[]) {
  const llamadas: MensajeModelo[][] = [];
  const modelo: PuertoModelo = {
    async completar(mensajes) {
      llamadas.push(structuredClone(mensajes));
      const paso = guion.shift();
      if (paso === undefined) throw new Error('el guion del modelo se agotó');
      return texto(paso);
    },
  };
  const db = {
    async query(sql: string) {
      if (sql.includes('INSERT INTO consumo_llm')) return { rows: [{ dia: '2026-11-15' }], rowCount: 1 };
      if (sql.includes('UPDATE consumo_llm')) return { rows: [], rowCount: 1 };
      if (sql.includes('count(*)')) return { rows: [{ n: '0' }], rowCount: 1 };
      if (sql.includes('jsonb_array_elements_text')) return { rows: [], rowCount: 0 };
      throw new Error(`SQL no esperado: ${sql.slice(0, 60)}`);
    },
  } as unknown as BaseDatos;
  const configuracion = {
    llm: { modo: 'pruebas', inboxesPrueba: ['9'], url: 'http://llm-gateway:4000', clave: 'sk-prueba', modelo: 'agente', tokensDia: 1_000_000, turnosConversacion: 20 },
  } as unknown as Configuracion;
  const historial = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined }) as unknown as Historial;
  const agente = new AgenteLlm(db, configuracion, { async buscar() { return []; } } as unknown as Conocimiento, historial, modelo);
  return { agente, llamadas };
}
const CONTEXTO: ContextoAgente = {
  cuentaId: '00000000-0000-0000-0000-000000000001',
  persona: { tipo: 'lead', id: '00000000-0000-0000-0000-0000000000aa', nombre: null, nueva: false },
  recurrente: false,
  ajustes: { tono: 'calido', costoAsesoriaCop: 300_000, textoIdentificacion: 'Soy el asistente virtual.' },
  servicios: [],
  referente: null,
  pausa: { global: false, cuenta: false, canal: false },
};
async function turnoC21(guion: string[], cambios: Partial<PeticionRedaccion> = {}, ultimo = SIN_LISTA) {
  const b = banco(guion);
  await b.agente.recordar('682', '10', [{ rol: 'user', texto: 'hola quiero agendar asesoria para servicios, cuanto vale la asesoria?' }, { rol: 'assistant', texto: ultimo }], 11);
  const r = await b.agente.redactar({
    conversacionId: '682',
    texto: 'la tercera',
    contexto: CONTEXTO,
    respaldo: OFERTA,
    agendaIaActiva: true,
    agendaIaConfirma: false,
    agenda: { enCurso: true, ultimaPregunta: 'dia+hora' } as unknown as EstadoAgenda,
    ofertaAgendaIa: { texto: OFERTA, inicios: INICIOS, ahora: AHORA },
    ...cambios,
  });
  return { r, llamadas: b.llamadas };
}

describe('R12 · P3 (C21) en redactar: «Perfecto, el sábado…» sin lista antes se rechaza y se reescribe', () => {
  it('la respuesta de la conv. 682 no sale: se corrige con la aclaración', async () => {
    const { r, llamadas } = await turnoC21([C21, ACLARA]);
    assert.equal(r.texto, ACLARA);
    assert.ok(r.flags.includes('llm_corregido_eleccion_sin_lista'), r.flags.join(','));
    assert.match(String(llamadas[1]!.at(-1)!.content), /no tenía una lista/);
  });

  it('si la corrección vuelve a elegir, sale el texto del código (la oferta), nunca la elección', async () => {
    const { r } = await turnoC21([C21, `Listo, la tercera 🌸\n\n${LISTA}`]);
    assert.doesNotMatch(r.texto, /Perfecto|Listo, la tercera/);
    assert.equal(r.texto, OFERTA);
  });

  it('negativo: la aclaración del modelo sale tal cual, sin corrección', async () => {
    const { r, llamadas } = await turnoC21([ACLARA]);
    assert.equal(r.texto, ACLARA);
    assert.equal(llamadas.length, 1);
  });

  it('negativo: con la lista en su último mensaje, la elección no se rechaza aquí', async () => {
    const { r, llamadas } = await turnoC21([C21], {}, OFERTA);
    assert.equal(llamadas.length, 1);
    assert.ok(!r.flags.some((f) => f.includes('eleccion_sin_lista')), r.flags.join(','));
  });
});

describe('R12 · P3 en la conversación: «la tercera» tras el valor de la asesoría (sin lista)', () => {
  it('«Listo, la tercera» se corrige con la pregunta de a qué se refiere', async () => {
    const PREGUNTA = 'Claro 🌸 ¿A qué te refieres con «la tercera»? ¿Quieres que te ayude a agendar tu asesoría?';
    const revision = (m: MensajeModelo[]) => m.some((x) => x.role === 'system' && String(x.content).startsWith('[Revisión'));
    const modelo = (m: MensajeModelo[]) => {
      const u = String([...m].reverse().find((x) => x.role === 'user')?.content ?? '');
      if (revision(m)) return PREGUNTA;
      if (/tercera/.test(u)) return 'Listo, la tercera 🌸 Con gusto te ayudo con eso.';
      return 'La asesoría tiene un costo de $300.000 y se abona al servicio bajo términos y condiciones. ¿Quieres que te ayude a agendarla?';
    };
    const { salidas, m } = await correr([{ texto: 'hola, cuanto vale la asesoria?' }, { texto: 'la tercera' }], { modelo });
    try {
      const s = salidas[1]!;
      // El texto enviado separa sus frases en párrafos (formatearMensaje).
      assert.equal(leido(s).replace(/\s+/g, ' '), PREGUNTA, `${leido(s)} | ${s.flags.join(',')}`);
      assert.ok(s.flags.includes('llm_corregido_eleccion_sin_lista'), s.flags.join(','));
    } finally {
      await m.cerrar();
    }
  });
});
