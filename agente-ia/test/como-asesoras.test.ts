/**
 * lo que hacen las asesoras del negocio y a la IA le faltaba (`src/cerebro/como-asesoras.ts`): la
 * bienvenida corta con el nombre, el precio aproximado, «está caro», el cierre tras un «gracias», cómo prepararse para la
 * asesoría y el seguimiento con el servicio. Casos inventados con la forma de los reales (sin datos de nadie).
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { normalizar } from '../src/motor/salida';
import type { MensajeModelo } from '../src/llm/cliente';
import { ENCABEZADO_AVISOS, lineasDeAviso } from '../src/cerebro/calidad-turno';
import { diceQueEsCaro, interesReciente, lineasComoAsesoras, pidePrecioAproximado, preguntaComoPrepararse, soloAgradece, textoSeguimientoConInteres } from '../src/cerebro/como-asesoras';
import { desdeMinDeSeguimiento, Seguimiento, TEXTO_SEGUIMIENTO, textoDeSeguimiento } from '../src/turnos/seguimiento';
import { basePGlite } from './apoyo';
import { AHORA, conversacion, crmFalso, texto } from './cerebro-herramientas-apoyo';

const n = normalizar;
const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const fin = (t: string, extra: Record<string, unknown> = {}) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'informacion', abuso: 'ninguno', ...extra }));
const sistema = (m: readonly MensajeModelo[]) => m.filter((x) => x.role === 'system').map((x) => x.content ?? '').join('\n');

describe('señales de palabras', () => {
  it('B4: precio aproximado, rango o presupuesto (y no una pregunta de precio cualquiera)', () => {
    for (const t of ['Me puedes dar un precio aproximado por favor?', 'Qué promedio tiene el valor?', 'más o menos cuánto vale', 'Para saber si cuento con el presupuesto', 'un rango de precios para el plan total', 'desde qué precio está este servicio']) {
      assert.equal(pidePrecioAproximado(n(t)), true, t);
    }
    for (const t of ['¿cuánto cuesta la asesoría?', 'quiero agendar', 'aproximadamente a las 3 puedo ir']) assert.equal(pidePrecioAproximado(n(t)), false, t);
  });

  it('B9: «está caro» o «no me alcanza»', () => {
    for (const t of ['Noo muy caro', 'me parece costoso', 'no me alcanza por ahora', 'no tengo la plata ahorita', 'la asesoría es muy cara']) assert.equal(diceQueEsCaro(n(t)), true, t);
    for (const t of ['¿cuánto vale?', 'me encanta', 'el carro lo dejo en el parqueadero']) assert.equal(diceQueEsCaro(n(t)), false, t);
  });

  it('B8: solo agradece o se despide (un «sí», una pregunta o un dato no)', () => {
    for (const t of ['Gracias', 'Muchas gracias', 'ok gracias 🙏', 'Listo, mil gracias, feliz tarde', 'gracias a ti, bendiciones', 'Muchas gracias por la información']) assert.equal(soloAgradece(n(t)), true, t);
    for (const t of ['sí, gracias', 'gracias, ¿y dónde quedan?', 'gracias, yo te aviso', 'Gracias, mi nombre es Ana', 'ok', 'gracias, quiero agendar para el sábado']) assert.equal(soloAgradece(n(t)), false, t);
  });
});

describe('avisos del turno', () => {
  it('B8: tras un «gracias», el cierre de las asesoras con la franja, sin volver a ofrecer ni preguntar, y nada más', () => {
    const l = lineasComoAsesoras({ turno: n('Muchas gracias'), ahora: AHORA, primerTurno: true });
    assert.equal(l.length, 1, 'el cierre manda: ni la bienvenida ni otra línea');
    assert.match(l[0]!, /Solo agradece o se despide/);
    assert.match(l[0]!, /que tengas un lindo día/, 'a las 10:00 de la ciudad del negocio');
    assert.match(l[0]!, /No le vuelvas a ofrecer la asesoría, no le repitas información y no le hagas ninguna pregunta/);
    assert.match(l[0]!, /No prometas que alguien la contactará/);
    const conCupo = lineasComoAsesoras({ turno: n('gracias'), ahora: new Date('2026-11-13T01:00:00Z'), conHorarios: true });
    assert.match(conCupo[0]!, /feliz noche/);
    assert.match(conCupo[0]!, /si tiene un cupo apartado o le faltan datos, recuérdaselo en media frase/);
  });

  it('B2: la primera respuesta es corta y pide el nombre como las asesoras; las siguientes no', () => {
    const l = lineasComoAsesoras({ turno: n('Hola quiero información del Plan total'), ahora: AHORA, primerTurno: true });
    assert.equal(l.length, 1);
    assert.match(l[0]!, /sé breve, como la bienvenida de las asesoras/);
    // Rev. (revisión de conversaciones reales): «qué te gustaría mejorar» solo si no dijo qué busca ni preguntó algo.
    assert.match(l[0]!, /«¿Con quién tengo el gusto\?», y «qué te gustaría mejorar» solo si no dijo qué busca ni preguntó algo concreto/);
    assert.match(l[0]!, /registrar_datos/);
    assert.deepEqual(lineasComoAsesoras({ turno: n('Hola quiero información del Plan total'), ahora: AHORA }), []);
    // Con salud o alarma en el primer mensaje, ni la pide ni se acorta: ese turno es de las salvaguardas.
    for (const t of ['tengo los ojos hinchados desde ayer y me duelen', 'me hice un servicio y está morado', 'estoy embarazada, ¿me puedo hacer el plan premium?']) {
      assert.deepEqual(lineasComoAsesoras({ turno: n(t), ahora: AHORA, primerTurno: true }), [], t);
    }
  });

  it('B4 y B9: precio aproximado y «está caro», sin cifras ni descuentos inventados y sin prometer contacto', () => {
    const precio = lineasComoAsesoras({ turno: n('pero algo aproximado por favor para saber si puedo, por el presupuesto'), ahora: AHORA }).join('\n');
    assert.match(precio, /No des ninguna cifra, rango ni «desde» de un servicio que no sea su precioDecible/);
    assert.match(precio, /el profesional dedica ese espacio a entender su caso/);
    const caro = lineasComoAsesoras({ turno: n('uy no, muy caro'), ahora: AHORA }).join('\n');
    assert.match(caro, /No inventes descuentos, rebajas ni facilidades de pago/);
    assert.match(caro, /sin urgencia falsa/);
    for (const t of [precio, caro]) {
      assert.doesNotMatch(t, /te paso con|una persona (?:te|le) (?:escribe|contacta|llama)/i, 'ni traspaso anunciado ni contacto prometido');
    }
  });

  it('B10: con lo publicado, cita los HECHOS; sin publicar, no lo inventa', () => {
    const con = lineasComoAsesoras({ turno: n('¿puedo ir acompañada?'), ahora: AHORA, hechosPreparacion: ['H-TEMA-HECHO-H-026'] }).join('\n');
    assert.match(con, /con lo publicado \(\[H-TEMA-HECHO-H-026\]\)/);
    const sin = lineasComoAsesoras({ turno: n('¿puedo ir acompañada?'), ahora: AHORA, hechosPreparacion: [] }).join('\n');
    assert.match(sin, /no lo inventes/);
    assert.match(sin, /registrar_pregunta_sin_respuesta/);
  });

  it('en los avisos de siempre: van detrás de los de  y nunca con un medicamento suyo', () => {
    const l = lineasDeAviso({ mensajes: ['Gracias, yo te aviso'], ahora: AHORA });
    assert.equal(l.length, 1, 'lo deja para después; no es solo un cierre');
    assert.match(l[0]!, /Dice que lo deja para después/);
    const med = lineasDeAviso({ mensajes: ['tomo anticoagulantes, ¿qué valor aproximado tiene?'], ahora: AHORA, medicamento: true });
    assert.ok(med.every((x) => !/aproximado, un rango/.test(x)));
    assert.deepEqual(lineasDeAviso({ mensajes: ['¿dónde quedan?'], ahora: AHORA }), [], 'un turno normal no lleva avisos');
  });
});

describe('en el cerebro', () => {
  it('primer turno: el aviso de la bienvenida va después del ESTADO; un turno normal después, no', async () => {
    const c = conversacion();
    const t1 = await c.turno('hola, ¿dónde quedan?', [fin('Estamos en la ciudad del negocio.')]);
    const s1 = sistema(t1.modelo.vistas[0]!.mensajes);
    assert.match(s1, new RegExp(`${ENCABEZADO_AVISOS.replace(/[[\]]/g, '\\$&')}\\n· Es tu primera respuesta en esta conversación`));
    assert.ok(t1.r!.flags.includes('cerebro:avisos_turno'));
    const t2 = await c.turno('¿y tienen parqueadero?', [fin('Sí, hay parqueadero sujeto a disponibilidad.')]);
    assert.doesNotMatch(sistema(t2.modelo.vistas[0]!.mensajes), /Avisos del sistema para este turno/);
    assert.ok(!t2.r!.flags.includes('cerebro:avisos_turno'));
  });

  it('«gracias» a mitad de la conversación: el aviso del cierre', async () => {
    const c = conversacion();
    await c.turno('hola, ¿dónde quedan?', [fin('Estamos en la ciudad del negocio.')]);
    const t = await c.turno('Muchas gracias', [fin('Con gusto, que tengas un lindo día 🌸')]);
    assert.match(sistema(t.modelo.vistas[0]!.mensajes), /Solo agradece o se despide/);
    assert.match(t.r!.texto, /Con gusto/);
  });

  // Los temas de la carga real del CRM (`hecho-h-026` y `hecho-h-027`), con textos inventados.
  function crmConPreparacion() {
    const base = crmFalso();
    const categoria = base.agenteNegocioCategoria;
    return Object.assign(base, {
      async agenteNegocioCategoria(c: string) {
        const r = await categoria(c);
        const extra = [
          { clave: 'hecho-h-026', categoria: 'datos_negocio', tema: 'Acompañante', valor: 'Máximo un acompañante por cliente; no es obligatorio.', porConfirmar: false },
          { clave: 'hecho-h-027', categoria: 'datos_negocio', tema: 'Recomendaciones para el día de la asesoría', valor: 'Traer el documento.', porConfirmar: false },
        ];
        return c === 'datos_negocio' ? { temas: [...r.temas.filter((t: { clave: string }) => !extra.some((e) => e.clave === t.clave)), ...extra] } : r;
      },
    });
  }
});

describe('B1 · seguimiento con el servicio', () => {

  it('AGENTE_SEGUIMIENTO_DESDE_MIN: 180 sin la variable; de 30 a 600; fuera de rango no arranca', () => {
    assert.equal(desdeMinDeSeguimiento({}), 180);
    assert.equal(desdeMinDeSeguimiento({ AGENTE_SEGUIMIENTO_DESDE_MIN: ' 60 ' }), 60);
    for (const v of ['20', '601', 'una hora', '-5', '1.5']) assert.throws(() => desdeMinDeSeguimiento({ AGENTE_SEGUIMIENTO_DESDE_MIN: v }), /entre 30 y 600/, v);
  });
});
