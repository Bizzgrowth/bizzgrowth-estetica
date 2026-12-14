/**
 * R3-I: los hallazgos del segundo verificador independiente (auditoria-r4/verificador-r4b.md) que tocan
 * agente-llm.ts, validador.ts, verificar-salida.ts, seudonimizar.ts y consumo.ts. Cada caso falla antes de su arreglo:
 *  · H-I (por defecto): quitar la frase del traspaso se lleva las que dependen de ella («… 🌸 Ella te ayuda con eso.»);
 * H-J (por defecto): el nombre recordado no llega en claro al modelo en los turnos siguientes («¡Hola, Marcela!»);
 *  · H-G: el pasaporte alfanumérico, la edad, el mes y el año de nacimiento y los nombres sin contexto no llegan en claro
 *    al modelo ni al validador; tampoco el documento y la edad validados por la agenda, donde aparezcan;
 *  · H-H (encendido): un rechazo sin motivo conocido, un validador que tarda o basura que se lee como JSON es «sin
 *    veredicto» y sale como apagado (nunca la plantilla);
 *  · H-P (sombra): los tokens del validador no cuentan para LLM_TOKENS_DIA; con su tope propio alcanzado, no corre.
 * Sin red: un modelo falso con guion. Datos inventados.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import type { ContextoAgente } from '../src/comun/contratos';
import type { Conocimiento } from '../src/conocimiento/conocimiento';
import {
  AgenteLlm,
  FLAG_VALIDADOR_OK,
  FLAG_VALIDADOR_PLANTILLA,
  FLAG_VALIDADOR_SIN_RESPUESTA,
  historialConLoEnviado,
  PREFIJO_VALIDADOR_RECHAZO,
  sinPromesaDeContacto,
  type PeticionRedaccion,
  type Redaccion,
} from '../src/llm/agente-llm';
import type { MensajeModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { CuentaDiaria, FRACCION_TOPE_VALIDADOR, topeValidador, VARIABLE_TOPE_VALIDADOR } from '../src/llm/consumo';
import { MemoriaHistorial, type Historial } from '../src/llm/historial';
import { seudonimizar } from '../src/llm/seudonimizar';
import { dependeDeLaAnterior, quitarFrasesConMarcador, quitarTraspaso } from '../src/llm/verificar-salida';
import type { EstadoAgenda } from '../src/motor/reglas';
import type { BaseDatos } from '../src/nucleo/base-datos';
import type { Configuracion } from '../src/nucleo/configuracion';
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

const texto = (contenido: string): RespuestaModelo => ({ mensaje: { role: 'assistant', content: contenido }, tokensEntrada: 100, tokensSalida: 20, finishReason: 'stop' });
const crudo = (contenido: string): RespuestaModelo => ({ mensaje: { role: 'assistant', content: contenido }, tokensEntrada: 50, tokensSalida: 10, finishReason: 'stop' });

interface Llamada {
  mensajes: MensajeModelo[];
  validador: boolean;
}

/** El agente con un modelo falso y una base falsa que lleva la cuenta del día como `consumo_llm` (tope incluido). */
function banco(guion: (RespuestaModelo | Error)[], guionValidador: (RespuestaModelo | Error | 'nunca')[] = [], modo: 'apagado' | 'sombra' | 'encendido' = 'apagado', tokensDia = 1_000_000) {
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
  const consumo = { gastados: 0, reservados: 0, llamadas: 0 };
  const db = {
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes('INSERT INTO consumo_llm')) {
        const [tokens, tope] = params as [number, number];
        if (consumo.gastados + consumo.reservados + tokens > tope) return { rows: [], rowCount: 0 };
        consumo.reservados += tokens;
        return { rows: [{ dia: '2026-11-14' }], rowCount: 1 };
      }
      if (sql.includes('UPDATE consumo_llm')) {
        const [, reserva, n, entrada, salida] = params as [string, number, number, number, number];
        consumo.reservados -= reserva;
        consumo.llamadas += n;
        consumo.gastados += entrada + salida;
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('count(*)')) return { rows: [{ n: '0' }], rowCount: 1 };
      if (sql.includes('jsonb_array_elements_text')) return { rows: [], rowCount: 0 };
      throw new Error(`SQL no esperado: ${sql.slice(0, 60)}`);
    },
  } as unknown as BaseDatos;
  const configuracion = {
    llm: { modo: 'pruebas', inboxesPrueba: ['9'], url: 'http://llm-gateway:4000', clave: 'sk-prueba', modelo: 'agente', tokensDia, turnosConversacion: 20 },
  } as unknown as Configuracion;
  const conocimiento = { async buscar() { return []; } } as unknown as Conocimiento;
  const historial = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined }) as unknown as Historial;
  const agente = new AgenteLlm(db, configuracion, conocimiento, historial, modelo);
  agente.modoValidador = modo;
  agente.plazoValidadorMs = 50;
  return { agente, llamadas, historial, consumo };
}

const RESPALDO = 'Texto del motor de reglas.';
const peticion = (cambios: Partial<PeticionRedaccion> = {}): PeticionRedaccion => ({
  conversacionId: '91',
  texto: '¿Qué es el plan premium?',
  contexto: contexto(),
  respaldo: RESPALDO,
  ...cambios,
});
const todoA = (llamadas: Llamada[], validador: boolean) => JSON.stringify(llamadas.filter((l) => l.validador === validador).map((l) => l.mensajes));

describe('R3-I · H-I: con la frase del traspaso salen las que dependen de ella', () => {
  it('«Te paso con una asesora 🌸 Ella te ayuda con eso.» queda vacía (antes, «Ella te ayuda con eso.»)', () => {
    assert.equal(quitarTraspaso('Te paso con una asesora 🌸 Ella te ayuda con eso.'), '');
  });
  it('los pronombres, «esa persona», «te ayuda», «te escribe»; en cadena; y lo que no depende se queda', () => {
    assert.equal(quitarTraspaso('Te paso con una asesora 🌸 Te ayuda con eso. ¿Algo más?'), '¿Algo más?');
    assert.equal(quitarTraspaso('Te paso con una asesora 🌸 Esa persona te escribe pronto. Él te confirma la hora. Cualquier duda, aquí estoy.'), 'Cualquier duda, aquí estoy.');
    assert.equal(quitarTraspaso('Te paso con una asesora. Con ella resuelves lo de la cita.'), '');
    // «El equipo…» (artículo, sin tilde) no depende de la quitada; lo de antes del traspaso tampoco.
    assert.equal(quitarTraspaso('Te paso con una asesora. El equipo te confirma la cita.'), 'El equipo te confirma la cita.');
    assert.equal(quitarTraspaso('Lo revisamos ese mismo día. Te paso con una asesora 🌸 Ella te ayuda.'), 'Lo revisamos ese mismo día.');
    // Sin traspaso, nada cambia (aunque empiece por «Ella»).
    assert.equal(quitarTraspaso('Claro 🌸 Ella es el profesional que te valora.'), 'Claro 🌸 Ella es el profesional que te valora.');
  });
  it('también al quitar una frase con un marcador', () => {
    assert.equal(quitarFrasesConMarcador('Te escribo al [TELEFONO] 🌸 Te llama hoy mismo. ¿Algo más?'), '¿Algo más?');
    assert.equal(quitarFrasesConMarcador('¡Claro! 🌸 Te escribo al [TELEFONO]. Cualquier duda, aquí estoy.'), '¡Claro! 🌸 Cualquier duda, aquí estoy.');
  });
  it('y al quitar la promesa de contacto (sinPromesaDeContacto)', () => {
    const r = { texto: 'El plan premium relaja los músculos. Una asesora te escribe hoy 🌸 Ella te ayuda con la cita.', escalar: false, flags: [] } as unknown as Redaccion;
    // El emoji de cierre de la promesa se queda con la frase anterior (como antes); «Ella te ayuda…» sale con la promesa.
    assert.equal(sinPromesaDeContacto({ traspaso: false, respaldo: RESPALDO }, r).texto, 'El plan premium relaja los músculos. 🌸');
  });
  it('qué depende y qué no', () => {
    for (const f of ['Ella te ayuda con eso.', 'Él te escribe.', 'ellos te confirman', 'Esa persona te llama.', 'Te ayuda con eso.', 'Te escribe pronto.', 'Y ella te cuenta.']) assert.equal(dependeDeLaAnterior(f), true, f);
    for (const f of ['El equipo te confirma la cita.', 'Te cuento cómo es la asesoría.', 'La asesoría cuesta lo mismo.', 'Elena es el profesional.', '¿Algo más?']) assert.equal(dependeDeLaAnterior(f), false, f);
  });
  it('de punta a punta, con los interruptores por defecto', async () => {
    const b = banco([texto('El plan premium relaja los músculos de expresión. Te paso con una asesora 🌸 Ella te ayuda con eso.')]);
    const r = await b.agente.redactar(peticion());
    assert.equal(r.texto, 'El plan premium relaja los músculos de expresión.');
  });
});

describe('R3-I · H-J: el nombre recordado no llega en claro al modelo en los turnos siguientes', () => {
  it('«me llamo Marcela» → «¡Hola, Marcela!» se envía, pero el turno siguiente ve «[NOMBRE]» (y así se guarda)', async () => {
    const b = banco([texto('¡Hola, [NOMBRE]! El plan premium relaja los músculos de expresión.'), texto('Su efecto dura varios meses.')]);
    const p = peticion({ contexto: contexto(null), texto: 'me llamo Marcela, ¿qué es el plan premium?' });
    const r1 = await b.agente.redactar(p);
    assert.equal(r1.texto, '¡Hola, Marcela! El plan premium relaja los músculos de expresión.');
    // Como casos-turno.ts hoy: lo enviado al historial, con los nombres del CRM y del perfil (que no son «Marcela»).
    const h = historialConLoEnviado(r1.historial, r1.texto, [null, undefined]);
    await b.agente.recordar('91', 'm1', h ?? [], 1);
    assert.ok(!JSON.stringify(await b.historial.leer('91')).includes('Marcela'), JSON.stringify(await b.historial.leer('91')));
    await b.agente.redactar(peticion({ contexto: contexto(null), texto: '¿y cuánto dura?' }));
    const segundo = JSON.stringify(b.llamadas[1]?.mensajes);
    assert.ok(!segundo.includes('Marcela'), segundo.slice(-600));
    assert.ok(segundo.includes('¡Hola, [NOMBRE]!'), segundo.slice(-600));
  });
  it('aunque se haya guardado en claro (por otro camino): al leerlo para el modelo se tapa; también en los pendientes', async () => {
    const b = banco([texto('Su efecto dura varios meses.')], [crudo('{"ok": true}')], 'sombra');
    await b.historial.recordarNombre('91', 'Marcela');
    await b.historial.anotar('91', 'm0', [{ rol: 'user', texto: 'me llamo [NOMBRE]' }, { rol: 'assistant', texto: '¡Hola, Marcela! Encantada.' }], Date.now(), 1);
    await b.agente.redactar(peticion({ contexto: contexto(null), texto: '¿y cuánto dura?', pendientes: [{ id: 2, autor: 'cliente', texto: 'marcela otra vez, ¿duele?', creadoEnMs: Date.now() - 30_000 }] }));
    assert.ok(!/marcela/i.test(todoA(b.llamadas, false)), todoA(b.llamadas, false).slice(-600));
    assert.ok(!/marcela/i.test(todoA(b.llamadas, true)), todoA(b.llamadas, true).slice(-600));
  });
});

describe('R3-I · H-G: pasaporte, edad, nacimiento y nombres sin contexto', () => {
  const s = (t: string, nombres: string[] = []) => seudonimizar(t, nombres, { fechasDeAgenda: true }).texto;
  it('el pasaporte alfanumérico junto a «pasaporte», «passport», «PA» o «PPT»', () => {
    assert.equal(s('mi pasaporte es C01X00T47'), 'mi pasaporte es [DOCUMENTO]');
    assert.equal(s('passport AB1234567 please'), 'passport [DOCUMENTO] please');
    assert.equal(s('PA C01X00T47'), 'PA [DOCUMENTO]');
    assert.equal(s('PPT 4567890A'), 'PPT [DOCUMENTO]');
    // Sin cifra no es un número; «pa» en minúsculas es «para».
    assert.equal(s('tengo pasaporte venezolano'), 'tengo pasaporte venezolano');
    assert.equal(s('pa que sirve el plan premium'), 'pa que sirve el plan premium');
  });
  it('la edad que dice, en cifras o en letras; no la duración ni otras cifras', () => {
    assert.equal(s('tengo 30'), 'tengo [EDAD]');
    assert.equal(s('tengo 30 años y quiero plan premium'), 'tengo [EDAD] años y quiero plan premium');
    assert.equal(s('tengo treinta y dos años'), 'tengo [EDAD] años');
    assert.equal(s('tengo diez y nueve'), 'tengo [EDAD]');
    assert.equal(s('mi edad es 41'), 'mi edad es [EDAD]');
    assert.equal(s('I am 30 years old'), 'I am [EDAD] years old');
    assert.equal(s('Laura, 52 años de edad'), 'Laura, [EDAD] años de edad');
    for (const t of ['tengo 3 años con estas manchas', 'tengo 2 preguntas', 'hace 30 años me hice plan premium', 'el efecto dura 2 años', 'tengo $1.500.000 para el servicio', 'cuánto cuesta? $300.000']) assert.equal(s(t), t);
  });
  it('el mes o el año de nacimiento («nací en marzo de 1990»); no un horario de la agenda', () => {
    for (const t of ['naci en marzo de 1990', 'nací en 1990', 'born in March 1990', 'mi fecha de nacimiento es 03/1990', 'mi cumpleaños es en diciembre']) {
      assert.ok(!/marzo|march|1990|diciembre/i.test(s(t)), `${t} → ${s(t)}`);
      assert.match(s(t), /\[FECHA\]/);
    }
    assert.equal(s('nací en la ciudad del negocio'), 'nací en la ciudad del negocio');
    assert.equal(s('puedo el martes 17 de noviembre a las 3 pm'), 'puedo el martes 17 de noviembre a las 3 pm');
  });
  it('un nombre sin contexto junto a un dato suyo («Sofía Müller pasaporte C01X00T47 tengo 30»); no un servicio', () => {
    assert.equal(s('Sofía Müller pasaporte C01X00T47 tengo 30'), '[NOMBRE] pasaporte [DOCUMENTO] tengo [EDAD]');
    assert.equal(s('Quiero Plan completo, tengo 40 años'), 'Quiero Plan completo, tengo [EDAD] años');
    // Sin un dato suyo, las mayúsculas siguen siendo lo de siempre (productos, marcas).
    assert.equal(s('Me interesa Plan especial en plan base'), 'Me interesa Plan especial en plan base');
  });
  it('el documento y la edad que validó la agenda, donde aparezcan', () => {
    const t = seudonimizar('Sofía, 30 años, doc C01X-00T47', [], { documento: ['C01X00T47'], edad: 30 }).texto;
    assert.equal(t, 'Sofía, [EDAD] años, doc [DOCUMENTO]');
  });

  it('de punta a punta en modo reglas: ni el modelo ni el validador lo reciben en claro', async () => {
    const b = banco([texto('Gracias. El plan premium relaja los músculos de expresión.')], [crudo('{"ok": true}')], 'sombra');
    await b.agente.redactar(peticion({ contexto: contexto(null), texto: 'Sofía Müller pasaporte C01X00T47 tengo 30, naci en marzo de 1990. ¿Qué es el plan premium?' }));
    for (const validador of [false, true]) {
      const todo = todoA(b.llamadas, validador);
      assert.ok(todo.length > 2, String(validador));
      assert.ok(!/Sof[ií]a|M[uü]ller|C01X00T47|tengo 30|marzo|1990/i.test(todo), `${validador ? 'validador' : 'modelo'}: ${todo.slice(-700)}`);
    }
  });

  it('con lo validado por la agenda: el mensaje, el historial, los pendientes, la ráfaga y la candidata', async () => {
    const agenda = { enCurso: true, datosRecordadosIa: { nombres: 'Sofía', apellidos: 'Müller', tipoDocumento: 'PA', numeroDocumento: 'C01X00T47', edad: 30 } } as unknown as EstadoAgenda;
    const b = banco([texto('Listo, anoté el pasaporte C01X00T47 y tus 30 años. El plan premium relaja los músculos de expresión.')], [crudo('{"ok": true}')], 'sombra');
    await b.historial.anotar('91', 'm0', [{ rol: 'user', texto: 'mis datos' }, { rol: 'assistant', texto: 'Perfecto, Sofía: pasaporte C01X00T47 y 30 años.' }], Date.now(), 1);
    const r = await b.agente.redactar(
      peticion({
        texto: 'confirmo: c01x00t47, 30 años',
        agenda,
        pendientes: [{ id: 2, autor: 'cliente', texto: 'el pasaporte es c01x00t47', creadoEnMs: Date.now() - 30_000 }],
        previos: ['soy sofia muller, 30 años'],
      }),
    );
    assert.ok(b.llamadas.some((l) => l.validador), r.flags.join(','));
    for (const validador of [false, true]) {
      const todo = todoA(b.llamadas, validador);
      assert.ok(!/C01X00T47|30 años|Sof[ií]a|M[uü]ller/i.test(todo), `${validador ? 'validador' : 'modelo'}: ${todo.slice(-700)}`);
    }
    assert.ok(!/C01X00T47|30 años/i.test(JSON.stringify(r.historial)), JSON.stringify(r.historial));
  });
});

describe('R3-I · H-H (encendido): sin veredicto válido sale como apagado, nunca la plantilla', () => {
  const PROMESA = 'El plan premium relaja los músculos de expresión. Una asesora te llama mañana para coordinar tu asesoría.';
  for (const [caso, paso] of [
    ['{"ok":false} sin motivos', crudo('{"ok": false}')],
    ['motivos desconocidos', crudo('{"ok": false, "motivos": ["otro"], "explicacion": "algo"}')],
    ['motivos vacíos', crudo('{"ok": false, "motivos": []}')],
    ['basura que se lee como JSON', crudo('{"resultado": "bien"}')],
    ['tarda más que su plazo', 'nunca'],
  ] as [string, RespuestaModelo | 'nunca'][]) {
    it(`${caso}`, async () => {
      const apagado = await banco([texto(PROMESA)]).agente.redactar(peticion());
      const b = banco([texto(PROMESA)], [paso], 'encendido');
      const r = await b.agente.redactar(peticion());
      assert.equal(r.texto, apagado.texto);
      assert.equal(r.texto, 'El plan premium relaja los músculos de expresión.');
      assert.ok(r.flags.includes(FLAG_VALIDADOR_SIN_RESPUESTA), r.flags.join(','));
      assert.ok(!r.flags.includes(FLAG_VALIDADOR_PLANTILLA) && !r.flags.some((f) => f.startsWith(PREFIJO_VALIDADOR_RECHAZO)), r.flags.join(','));
      // Ni regeneración: una sola llamada al modelo que conversa.
      assert.equal(b.llamadas.filter((l) => !l.validador).length, 1);
    });
  }
  it('un rechazo con un motivo conocido sigue siendo un veto (regenera)', async () => {
    const b = banco([texto(PROMESA), texto('El plan premium relaja los músculos de expresión. ¿Te cuento cómo es la asesoría?')], [crudo('{"ok": false, "motivos": ["promesa_falsa", "otro"]}'), crudo('{"ok": true}')], 'encendido');
    const r = await b.agente.redactar(peticion());
    assert.ok(r.flags.includes(`${PREFIJO_VALIDADOR_RECHAZO}promesa_falsa`), r.flags.join(','));
  });
});

describe('R3-I · H-P: el validador tiene su propio tope y no le quita cupo a la conversación', () => {
  it('sus tokens no se anotan en LLM_TOKENS_DIA (la fila del día de los turnos)', async () => {
    const b = banco([texto('El plan premium relaja los músculos de expresión.')], [crudo('{"ok": true}')], 'sombra');
    const r = await b.agente.redactar(peticion());
    assert.ok(r.flags.includes(FLAG_VALIDADOR_OK), r.flags.join(','));
    // Solo los del modelo que conversa (100 + 20); antes, también los del validador (50 + 10).
    assert.equal(b.consumo.gastados, 120);
    assert.equal(b.agente.cuentaValidador.gastadosHoy(), 60);
    assert.equal(r.llamadas, 2);
  });
  it('con el tope del día casi lleno, la sombra no le quita el turno siguiente a la conversación', async () => {
    // Tope 15.150: tras un turno (120 del modelo) cabe otra reserva de 15.000 solo si los 60 del validador no cuentan.
    const b = banco([texto('El plan premium relaja los músculos de expresión.'), texto('Su efecto dura varios meses.')], [crudo('{"ok": true}'), crudo('{"ok": true}')], 'sombra', 15_150);
    // El tope propio del validador, holgado (por defecto sería el 25 % de 15.150, menos que una reserva suya).
    b.agente.cuentaValidador = new CuentaDiaria(1_000_000);
    const r1 = await b.agente.redactar(peticion());
    assert.equal(r1.redactadoPor, 'modelo');
    assert.ok(r1.flags.includes(FLAG_VALIDADOR_OK), r1.flags.join(','));
    const r2 = await b.agente.redactar(peticion({ texto: '¿Y cuánto dura?' }));
    assert.ok(!r2.flags.includes('llm_tope_diario'), r2.flags.join(','));
    assert.equal(r2.redactadoPor, 'modelo');
  });
  it('con su tope propio alcanzado, el validador no corre (sin veredicto) y la respuesta es la de apagado', async () => {
    const b = banco([texto('El plan premium relaja los músculos de expresión.')], [crudo('{"ok": false, "motivos": ["repite"]}')], 'sombra');
    b.agente.cuentaValidador = new CuentaDiaria(1_000);
    const r = await b.agente.redactar(peticion());
    assert.equal(r.texto, 'El plan premium relaja los músculos de expresión.');
    assert.ok(r.flags.includes(FLAG_VALIDADOR_SIN_RESPUESTA), r.flags.join(','));
    assert.equal(b.llamadas.filter((l) => l.validador).length, 0);
    // Encendido, igual: sale como apagado.
    const e = banco([texto('El plan premium relaja los músculos de expresión. Una asesora te llama mañana.')], [], 'encendido');
    e.agente.cuentaValidador = new CuentaDiaria(1_000);
    const re = await e.agente.redactar(peticion());
    assert.equal(re.texto, 'El plan premium relaja los músculos de expresión.');
    assert.ok(re.flags.includes(FLAG_VALIDADOR_SIN_RESPUESTA));
  });
  it('LLM_TOKENS_DIA_VALIDADOR: un entero positivo; si no, el 25 % de LLM_TOKENS_DIA', () => {
    assert.deepEqual(topeValidador({ [VARIABLE_TOPE_VALIDADOR]: '50000' }, 2_000_000), { tope: 50_000, valido: true });
    assert.deepEqual(topeValidador({}, 2_000_000), { tope: 2_000_000 * FRACCION_TOPE_VALIDADOR, valido: true });
    assert.deepEqual(topeValidador({ [VARIABLE_TOPE_VALIDADOR]: 'mucho' }, 2_000_000), { tope: 500_000, valido: false });
    assert.deepEqual(topeValidador({ [VARIABLE_TOPE_VALIDADOR]: '0' }, 2_000_000), { tope: 500_000, valido: false });
  });
  it('la cuenta del día: aparta, liquida y vuelve a cero al cambiar el día del negocio', () => {
    let ahora = Date.parse('2026-11-14T15:00:00Z');
    const c = new CuentaDiaria(10_000, () => ahora);
    assert.equal(c.reservar(6_000), true);
    assert.equal(c.reservar(6_000), false);
    c.liquidar(6_000, 700);
    assert.equal(c.gastadosHoy(), 700);
    assert.equal(c.reservar(6_000), true);
    c.liquidar(6_000, 9_000);
    assert.equal(c.reservar(6_000), false);
    // Medianoche de la ciudad del negocio (05:00 UTC).
    ahora = Date.parse('2026-11-15T05:00:01Z');
    assert.equal(c.gastadosHoy(), 0);
    assert.equal(c.reservar(6_000), true);
  });
});
