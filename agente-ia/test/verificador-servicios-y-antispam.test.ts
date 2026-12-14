/**
 * R4: los hallazgos del verificador independiente sobre la rama `jonathan` que tocan agente-llm.ts,
 * antispam.ts y seudonimizar.ts. Cada caso falla antes de su arreglo:
 *  · H4: con AGENTE_VALIDADOR=encendido y sin veredicto válido (error, basura, plazo, «ok» como texto), la respuesta sale
 *    con las MISMAS servicios que con el validador apagado (falla cerrado hacia el comportamiento de hoy);
 *  · H10: el antispam solo calla por repetición lo que no tiene contenido (saludos, emojis, basura); nunca a quien pide una
 *    persona, habla de dolor o de salud, menciona una edad o una menor, o pregunta algo;
 *  · H12: el nombre y los apellidos validados de la agenda se seudonimizan en el mensaje del turno y en lo que ve el validador;
 *  · pendiente heredado: `textoDelNegocio` tapa la edad del cliente («34 años») si se conoce su valor;
 *  · H11: un monto tras «cédula» o «celular», una fecha de agenda seguida de «nacimiento» y un nombre conocido que es palabra
 *    corriente («rosa rico») no salen en claro.
 * Sin red: un modelo falso con guion. Datos inventados.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import type { ContextoAgente } from '../src/comun/contratos';
import type { Conocimiento } from '../src/conocimiento/conocimiento';
import { AgenteLlm, FLAG_VALIDADOR_SIN_RESPUESTA, historialConLoEnviado, textoDelNegocio, type PeticionRedaccion } from '../src/llm/agente-llm';
import type { MensajeModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { MemoriaHistorial, type Historial } from '../src/llm/historial';
import { seudonimizar } from '../src/llm/seudonimizar';
import type { EstadoAgenda } from '../src/motor/reglas';
import type { BaseDatos } from '../src/nucleo/base-datos';
import type { Configuracion } from '../src/nucleo/configuracion';
import { decidirSpam, FLAG_SPAM_REPETIDO, huella, MOTIVO_SPAM_RUIDO, PREFIJO_HUELLA, sinContenido, type TurnoReciente } from '../src/turnos/antispam';
import { redisEnMemoria, validarSecuencia } from './apoyo';

Logger.overrideLogger(false);

function contexto(nombre: string | null = 'Laura Pérez'): ContextoAgente {
  return {
    cuentaId: '00000000-0000-0000-0000-000000000001',
    persona: { tipo: 'lead', id: '00000000-0000-0000-0000-0000000000aa', nombre, nueva: false },
    recurrente: false,
    ajustes: { tono: 'calido', costoAsesoriaCop: 300_000, textoIdentificacion: 'Soy el asistente virtual.' },
    servicios: [{ nombre: 'Plan premium', descripcionPublica: 'Plan premium', precioReferenciaCop: 950_000 }],
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
  };
}

const texto = (contenido: string, finishReason: string | null = 'stop'): RespuestaModelo => ({ mensaje: { role: 'assistant', content: contenido }, tokensEntrada: 100, tokensSalida: 20, finishReason });
const crudo = (contenido: string): RespuestaModelo => ({ mensaje: { role: 'assistant', content: contenido }, tokensEntrada: 50, tokensSalida: 10, finishReason: 'stop' });

interface Llamada {
  mensajes: MensajeModelo[];
  validador: boolean;
}

/** El agente con un modelo falso (como en validador.test.ts): el validador va sin herramientas y con JSON. */
function banco(guion: (RespuestaModelo | Error | 'nunca')[], guionValidador: (RespuestaModelo | Error | 'nunca')[] = [], modo: 'apagado' | 'sombra' | 'encendido' = 'apagado') {
  const llamadas: Llamada[] = [];
  const modelo: PuertoModelo = {
    async completar(mensajes, herramientas, _plazo, opciones) {
      const validador = herramientas.length === 0 && opciones?.formatoJson === true;
      llamadas.push({ mensajes: structuredClone(mensajes), validador });
      if (!validador) validarSecuencia(mensajes);
      const paso = (validador ? guionValidador : guion).shift();
      if (!paso) throw new Error(`el guion ${validador ? 'del validador' : 'del modelo'} se agotó`);
      if (paso === 'nunca') return new Promise<RespuestaModelo>(() => undefined);
      if (paso instanceof Error) throw paso;
      return paso;
    },
  };
  const db = {
    async query(sql: string) {
      if (sql.includes('INSERT INTO consumo_llm')) return { rows: [{ dia: '2026-11-14' }], rowCount: 1 };
      if (sql.includes('UPDATE consumo_llm')) return { rows: [], rowCount: 1 };
      if (sql.includes('count(*)')) return { rows: [{ n: '0' }], rowCount: 1 };
      if (sql.includes('jsonb_array_elements_text')) return { rows: [], rowCount: 0 };
      throw new Error(`SQL no esperado: ${sql.slice(0, 60)}`);
    },
  } as unknown as BaseDatos;
  const configuracion = {
    llm: { modo: 'pruebas', inboxesPrueba: ['9'], url: 'http://llm-gateway:4000', clave: 'sk-prueba', modelo: 'agente', tokensDia: 1_000_000, turnosConversacion: 20 },
  } as unknown as Configuracion;
  const conocimiento = { async buscar() { return []; } } as unknown as Conocimiento;
  const historial = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined }) as unknown as Historial;
  const agente = new AgenteLlm(db, configuracion, conocimiento, historial, modelo);
  agente.modoValidador = modo;
  agente.plazoValidadorMs = 50;
  return { agente, llamadas };
}

const RESPALDO = 'Texto del motor de reglas.';
const peticion = (cambios: Partial<PeticionRedaccion> = {}): PeticionRedaccion => ({
  conversacionId: '88',
  texto: '¿Qué es el plan premium?',
  contexto: contexto(),
  respaldo: RESPALDO,
  ...cambios,
});

describe('R4 · H4: encendido y sin veredicto válido, las mismas servicios que apagado', () => {
  const PROMESA = 'El plan premium relaja los músculos de expresión. Una asesora te llama mañana para coordinar tu asesoría.';
  const LARGO = `El plan premium relaja los músculos de expresión. ${'Su efecto se nota a los pocos días y dura varios meses según cada persona. '.repeat(28)}`.trim();
  const sinVeredicto: [string, RespuestaModelo | Error | 'nunca'][] = [
    ['un error', new Error('caído')],
    ['basura', crudo('Sí, está bien.')],
    ['«ok» como texto', crudo('{"ok":"false","motivos":["promesa_falsa"]}')],
    ['«ok» como texto (true)', crudo('{"ok":"true"}')],
    ['el plazo vencido', 'nunca'],
    ['cortado', { ...crudo('{"ok": true}'), finishReason: 'length' }],
  ];

  it('la referencia: apagado quita la promesa y recorta lo largo', async () => {
    const r = await banco([texto(PROMESA)]).agente.redactar(peticion());
    assert.equal(r.texto, 'El plan premium relaja los músculos de expresión.');
    const largo = await banco([texto(LARGO)]).agente.redactar(peticion());
    assert.ok(LARGO.length > 2000 && largo.texto.length <= 900, String(largo.texto.length));
  });

  for (const [nombre, fallo] of sinVeredicto) {
    it(`validador con ${nombre}: la promesa se quita y el texto largo se recorta, con la marca de sin respuesta`, async () => {
      const apagado = await banco([texto(PROMESA)]).agente.redactar(peticion());
      const r = await banco([texto(PROMESA)], [fallo], 'encendido').agente.redactar(peticion());
      assert.equal(r.texto, apagado.texto);
      assert.ok(r.flags.includes(FLAG_VALIDADOR_SIN_RESPUESTA), r.flags.join(','));
      // Las mismas marcas que apagado, más la del validador.
      assert.deepEqual(r.flags.filter((f) => f !== FLAG_VALIDADOR_SIN_RESPUESTA), apagado.flags);
      // Lo que queda en el historial del modelo tampoco lleva la promesa.
      assert.ok(!JSON.stringify(r.historial).includes('te llama mañana'), JSON.stringify(r.historial));
      const largoApagado = await banco([texto(LARGO)]).agente.redactar(peticion());
      const largo = await banco([texto(LARGO)], [fallo], 'encendido').agente.redactar(peticion());
      assert.equal(largo.texto, largoApagado.texto);
      assert.ok(largo.texto.length <= 900, String(largo.texto.length));
    });
  }

  it('la regeneración sin veredicto también sale con las servicios (no la candidata cruda)', async () => {
    const b = banco(
      [texto('El plan premium relaja los músculos.'), texto(PROMESA)],
      [crudo(JSON.stringify({ ok: false, motivos: ['no_responde'] })), new Error('caído')],
      'encendido',
    );
    const r = await b.agente.redactar(peticion());
    assert.equal(r.texto, 'El plan premium relaja los músculos de expresión.');
    assert.ok(r.flags.includes(FLAG_VALIDADOR_SIN_RESPUESTA), r.flags.join(','));
  });

  it('con un veredicto ok, encendido sigue sin servicios (lo juzgó el validador)', async () => {
    const r = await banco([texto(PROMESA)], [crudo('{"ok": true}')], 'encendido').agente.redactar(peticion());
    assert.equal(r.texto, PROMESA);
  });
});

describe('R4 · H10: el antispam solo calla por repetición lo que no tiene contenido', () => {
  const enviado = (flags: string[], haceMin = 1): TurnoReciente => ({ estado: 'enviado', flags, haceMin });
  const omitido = (flags: string[], haceMin = 1): TurnoReciente => ({ estado: 'omitido', flags, haceMin });
  /** La conversación con `t` repetido `veces` (del más nuevo al más viejo, como los lee casos-turno). */
  const repetir = (t: string, veces: number) => {
    const h = `${PREFIJO_HUELLA}${huella(t)}`;
    const resultados: (string | null)[] = [];
    const recientes: TurnoReciente[] = [];
    for (let i = 0; i < veces; i++) {
      const d = decidirSpam(t, null, recientes);
      resultados.push(d.omitir);
      recientes.unshift(d.omitir ? omitido([h, ...d.marcas.filter((m) => m !== h)]) : enviado(d.marcas));
    }
    return resultados;
  };
  for (const t of ['quiero hablar con una persona', 'me duele mucho la cara despues del servicio', 'cuanto cuesta el plan premium?', 'tengo 17', 'tengo 34 años', 'Cuánto dura la asesoría']) {
    it(`«${t}» ×3 (y ×5): nunca se omite`, () => {
      assert.deepEqual(repetir(t, 3), [null, null, null]);
      assert.deepEqual(repetir(t, 5), [null, null, null, null, null]);
    });
  }
  it('«hola» ×6: se responden los dos primeros y desde el tercero se omite', () => {
    assert.deepEqual(repetir('hola', 6), [null, null, MOTIVO_SPAM_RUIDO, MOTIVO_SPAM_RUIDO, MOTIVO_SPAM_RUIDO, MOTIVO_SPAM_RUIDO]);
    const h = `${PREFIJO_HUELLA}${huella('buenas tardes')}`;
    assert.ok(decidirSpam('Buenas tardes', null, [enviado([h]), enviado([h])]).marcas.includes(FLAG_SPAM_REPETIDO));
  });
  it('sin contenido: saludos solos, emojis y basura; con contenido, lo demás', () => {
    for (const t of ['hola', 'Holaaa!!', 'buenas tardes', 'hola buenas noches', '😊😊', '...', 'jajaja']) assert.equal(sinContenido(t), true, t);
    for (const t of ['hola, quiero info', 'tengo 17', 'sí', 'gracias', 'plan premium?', 'quiero hablar con una persona']) assert.equal(sinContenido(t), false, t);
  });
  it('quien pide una persona o habla de dolor no se calla tampoco por velocidad', () => {
    const muchas = Array.from({ length: 16 }, (_, i) => enviado([], i * 0.1));
    assert.equal(decidirSpam('quiero hablar con una persona', null, muchas).omitir, null);
    assert.equal(decidirSpam('me duele mucho la cara', null, muchas).omitir, null);
    assert.notEqual(decidirSpam('otra pregunta distinta', null, muchas).omitir, null);
  });
});

describe('R4 · H12: el nombre y los apellidos validados de la agenda no salen en claro', () => {
  const agenda = {
    enCurso: true,
    servicio: 'plan premium',
    dia: null,
    hora: null,
    datosRecordadosIa: { nombres: 'Laura', apellidos: 'Gómez Ruiz', numeroDocumento: '52323819', edad: 34 },
  } as unknown as EstadoAgenda;

  it('ni al modelo que conversa ni al validador («laura gomez ruiz cc …»)', async () => {
    const b = banco([texto('Gracias, [NOMBRE]. El plan premium relaja los músculos de expresión.')], [crudo('{"ok": true}')], 'sombra');
    await b.agente.redactar(peticion({ texto: 'laura gomez ruiz cc 52323819, que es el plan premium?', agenda }));
    const todo = JSON.stringify(b.llamadas.map((l) => l.mensajes));
    assert.ok(!/gomez|g[oó]mez|ruiz/i.test(todo), todo.slice(-600));
    assert.ok(b.llamadas.some((l) => l.validador));
  });
  // R3-I (prueba sospechosa de -r4/verificador-r4b.md): la de arriba solo miraba el mensaje del turno,
  // que se seudonimiza con su propia lista de nombres: quitar `nombresDeLaAgenda` de `nombresDe` no la hacía fallar. Esta
  // mira también los pendientes, la ráfaga, la candidata que ve el validador, el documento y la edad.
  it('tampoco en los pendientes, la ráfaga ni la candidata; ni su documento ni su edad', async () => {
    const b = banco(
      [texto('Gracias, Gómez Ruiz. El plan premium relaja los músculos de expresión. Con tus 34 años es un buen momento para la asesoría.')],
      [crudo('{"ok": true}')],
      'sombra',
    );
    const r = await b.agente.redactar(
      peticion({
        texto: '¿Qué es el plan premium?',
        agenda,
        pendientes: [{ id: 5, autor: 'cliente', texto: 'laura gomez ruiz, cc 52323819, tengo 34 años', creadoEnMs: Date.now() - 60_000 }],
        previos: ['gomez ruiz por aqui, 34 años'],
      }),
    );
    assert.equal(r.redactadoPor, 'modelo', r.flags.join(','));
    const alModelo = JSON.stringify(b.llamadas.filter((l) => !l.validador).map((l) => l.mensajes));
    const alValidador = JSON.stringify(b.llamadas.filter((l) => l.validador).map((l) => l.mensajes));
    assert.ok(alValidador.length > 0);
    for (const [quien, todo] of [['modelo', alModelo], ['validador', alValidador]] as const) {
      assert.ok(!/g[oó]mez|ruiz/i.test(todo), `${quien}: ${todo.slice(-800)}`);
      assert.ok(!/52323819|34 años/.test(todo), `${quien}: ${todo.slice(-800)}`);
    }
    // La candidata del validador lleva las marcas.
    assert.match(alValidador, /\[NOMBRE\]|\[EDAD\]/);
  });

  it('también con lo validado en este turno (`extraccionIa`) y sin nada recordado', async () => {
    const b = banco([texto('El plan premium relaja los músculos de expresión.')]);
    const conExtraccion = { enCurso: true, extraccionIa: { nombres: 'Laura', apellidos: 'Gómez' } } as unknown as EstadoAgenda;
    await b.agente.redactar(peticion({ texto: 'laura gomez, cual es el horario?', agenda: conExtraccion }));
    assert.ok(!/gomez/i.test(JSON.stringify(b.llamadas.map((l) => l.mensajes))));
  });
});

describe('R4 · pendiente heredado: la edad del cliente en el texto del negocio', () => {
  it('se tapa «34 años» si se conoce su edad; no «hace 34 años» ni otra cifra ni sin edad conocida', () => {
    assert.equal(textoDelNegocio('Laura, con tus 34 años la asesoría es ideal.', ['Laura'], { edad: 34 }), '[NOMBRE], con tus [EDAD] años la asesoría es ideal.');
    assert.equal(textoDelNegocio('Tienes 34 años y CC 52323819.', [], { edad: 34 }), 'Tienes [EDAD] años y CC [NUMERO].');
    assert.equal(textoDelNegocio('El negocio abrió hace 34 años.', [], { edad: 34 }), 'El negocio abrió hace 34 años.');
    assert.equal(textoDelNegocio('El efecto dura 2 años.', [], { edad: 34 }), 'El efecto dura 2 años.');
    assert.equal(textoDelNegocio('Con 34 años de experiencia.', [], { edad: 34 }), 'Con 34 años de experiencia.');
    assert.equal(textoDelNegocio('Tienes 34 años.', []), 'Tienes 34 años.');
  });
  it('historialConLoEnviado la tapa en lo enviado', () => {
    const h = historialConLoEnviado([{ rol: 'user', texto: 'x' }, { rol: 'assistant', texto: 'y' }], 'Listo, Laura: 34 años, todo en orden.', ['Laura'], { edad: 34 });
    assert.equal(h?.[1]?.texto, 'Listo, [NOMBRE]: [EDAD] años, todo en orden.');
  });
  it('lo que el modelo redacta con su edad entra al historial y al validador sin ella', async () => {
    const agenda = { enCurso: false, datosRecordadosIa: { nombres: 'Laura', apellidos: 'Gómez', edad: 41 } } as unknown as EstadoAgenda;
    const b = banco([texto('Gracias, [NOMBRE]. Anoté que tienes 41 años. El plan premium relaja los músculos de expresión.')], [crudo('{"ok": true}')], 'sombra');
    const r = await b.agente.redactar(peticion({ agenda }));
    assert.equal(r.redactadoPor, 'modelo', r.flags.join(','));
    assert.ok(b.llamadas.some((l) => l.validador));
    assert.ok(JSON.stringify(r.historial).includes('[EDAD] años'), JSON.stringify(r.historial));
    assert.ok(!JSON.stringify(r.historial).includes('41 años'), JSON.stringify(r.historial));
    const alValidador = JSON.stringify(b.llamadas.filter((l) => l.validador).map((l) => l.mensajes));
    assert.ok(!alValidador.includes('41 años'), alValidador.slice(-300));
  });
});

describe('R4 · H11: por los huecos de F-21 no sale ningún dato del cliente', () => {
  const s = (t: string, nombres: string[] = []) => seudonimizar(t, nombres, { fechasDeAgenda: true }).texto;
  it('un número tras «cédula», «cc» o «celular» no es un monto aunque diga «pesos»', () => {
    assert.ok(!s('mi cedula 1.000.000.001 pesos').includes('1.000.000.001'));
    assert.ok(!s('cc 52.323.819 pesos').includes('52.323.819'));
    assert.ok(!s('mi celular 3001234567 cop').includes('3001234567'));
    // Un monto sigue en claro.
    assert.equal(s('tengo $1.500.000 para el servicio'), 'tengo $1.500.000 para el servicio');
  });
  it('una fecha tras un día de la semana seguida de «mi fecha de nacimiento» se tapa', () => {
    assert.ok(!s('el martes 17 de noviembre, esa es mi fecha de nacimiento').includes('17 de noviembre'));
    assert.equal(s('puedo el martes 17 de noviembre en la tarde'), 'puedo el martes 17 de noviembre en la tarde');
  });
  it('un nombre conocido que es palabra corriente («rosa rico») no sale en minúsculas junto a su apellido', () => {
    assert.ok(!/rosa|rico/i.test(s('rosa rico cc 52323819', ['Rosa Rico'])));
    assert.ok(!/rico/i.test(s('laura rico, quiero plan premium', ['Laura Rico'])));
    // Sola y en minúscula sigue siendo la palabra de siempre.
    assert.equal(s('quiero agua de rosa y piel clara', ['Rosa Rico']), 'quiero agua de rosa y piel clara');
  });
  it('documento, celular y fecha de nacimiento siguen tapados con el día de la semana delante', () => {
    const t = s('el martes 17 de noviembre, cc 52323819, cel 300 123 4567, naci el 3 de mayo de 1990');
    assert.ok(t.includes('17 de noviembre'));
    assert.ok(!/52323819|300 123 4567|1990/.test(t), t);
  });
});
