/**
 * R10): reglas del código que contradecían al modelo: el modelo decide; el código no
 * le pega textos fijos por regex; solo redes de seguridad que escalan).
 *  · fuerza_agenda: un veto del código que solo miraba el tramo actual (V04: dijo «quiero agendar» y recibió «si más
 *    adelante quieres agendar, me dices»);
 * la línea de urgencias: la pone el riesgo que clasifica el modelo o la red del motor, que solo escala (ya no
 *    hay una regex que la quite ni un texto fijo de queja del código).
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { TEXTO_ALERTA_URGENCIAS } from '../src/motor/reglas';
import { comprobaciones } from '../src/revisor/comprobaciones';
import { entradaDesdeMaterialDelCerebro } from '../src/revisor/cerebro';
import { prepararVista } from '../src/revisor/vista';
import type { MaterialRevisor } from '../src/cerebro/cerebro';
import { aplicarRedaccionModelo } from '../src/turnos/decidir';
import { AHORA, conversacion, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const SIN_PRIMER = { primerMensaje: false };
const json = (x: Record<string, unknown>) => texto(JSON.stringify({ afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', ...x }));

describe('R10 · F4: fuerza_agenda lo juzga el modelo revisor con toda la conversación', () => {
  const material = (o: Partial<MaterialRevisor>): MaterialRevisor => ({
    tramos: [{ persona: ['hola, quiero agendar asesoría de plan premium'], agente: 'Con gusto 🌸 ¿Quieres que te muestre los horarios para agendar tu asesoría?' }],
    tramoActual: ['la segunda'],
    candidata: 'Todavía no te mostré horarios 🌸 ¿Quieres que te muestre los horarios disponibles para agendar tu asesoría?',
    datosRegistrados: [],
    valores: { nombres: null, apellidos: null, tipoDocumento: null, numeroDocumento: null, edad: null },
    estado: 'datos: nombres=falta',
    herramientas: [],
    identificadores: 'cerebro',
    ...o,
  });
  it('V04: ella pidió agendar en su primer mensaje: ofrecerle los horarios no se veta (ni se avisa)', () => {
    const r = comprobaciones(prepararVista(entradaDesdeMaterialDelCerebro(material({}))));
    assert.ok(!r.hallazgos.some((h) => h.codigo === 'fuerza_agenda'));
    assert.ok(!r.alertas.some((a) => /fuerza_agenda/.test(a)));
  });
  it('dijo que solo quiere información: ya no es un veto del código, sino un aviso para el modelo revisor', () => {
    const r = comprobaciones(prepararVista(entradaDesdeMaterialDelCerebro(material({ tramos: [{ persona: ['solo quiero información, no quiero agendar'], agente: 'Claro 🌸' }], tramoActual: ['¿y duele?'], candidata: 'Duele poco 🌸 ¿Quieres agendar tu asesoría?' }))));
    assert.ok(!r.hallazgos.some((h) => h.codigo === 'fuerza_agenda'));
    assert.ok(r.alertas.some((a) => /fuerza_agenda/.test(a)));
  });
  it('negativo: una candidata que no ofrece agendar no lleva aviso', () => {
    const r = comprobaciones(prepararVista(entradaDesdeMaterialDelCerebro(material({ tramos: [{ persona: ['solo quiero información'], agente: 'Claro 🌸' }], tramoActual: ['¿y duele?'], candidata: 'Duele poco: se usa el proceso tópica 🌸' }))));
    assert.ok(!r.alertas.some((a) => /fuerza_agenda/.test(a)));
  });
});

describe('R10 · F4: la línea de urgencias la decide el riesgo, no la marca del motor', () => {
  it('y la capa de decidir.ts no la pega a una redacción del cerebro (aunque el texto del motor la traiga)', () => {
    const decision = { respuesta: `Gracias por contarme.\n\n${TEXTO_ALERTA_URGENCIAS}`, escalar: false, marca: false, motivo: null, nota: null, flags: [], consentimiento: null, siguiente: { estado: 'bot' } } as never;
    const delCerebro = { texto: 'Sigo sin entenderte 🌸', escalar: false, marcar: false, motivo: null, nota: null, redactadoPor: 'modelo', flags: ['cerebro:herramientas'], llamadas: 1, historial: [], voz: null, material: [] } as never;
    const delCaminoActual = { ...(delCerebro as object), flags: ['llm'] } as never;
    assert.doesNotMatch((aplicarRedaccionModelo(decision, delCerebro, false) as { respuesta: string }).respuesta, /urgencias/);
    assert.match((aplicarRedaccionModelo(decision, delCaminoActual, false) as { respuesta: string }).respuesta, /acude a urgencias/, 'el camino actual sigue igual');
  });
  it('un síntoma clasificado por el modelo lleva la línea (una sola vez)', async () => {
    const c = conversacion();
    const { r } = await c.turno('me hice plan premium ayer y me salió un morado en la frente', [json({ texto: 'Gracias por contarme 🌸 Lo revisa el equipo especializado.', riesgo: 'alerta' })], SIN_PRIMER);
    assert.ok(r);
    assert.equal(r.texto.split('acude a urgencias').length - 1, 1, r.texto);
  });
  it('red que solo escala: la marca de salud del motor con un síntoma escrito lleva la línea aunque el modelo diga «ninguno»', async () => {
    const c = conversacion();
    const { r } = await c.turno('tengo el labio muy hinchado desde ayer', [json({ texto: 'Gracias por contarme 🌸', riesgo: 'ninguno' })], { ...SIN_PRIMER, marcas: { sensible: true } });
    assert.ok(r);
    assert.match(r.texto, /acude a urgencias/);
    assert.equal(r.escalar, true);
  });
  it('C09: si el revisor no aprueba, la respuesta del código pasa a una persona Y lleva la línea de urgencias (la verificación no se la quita)', async () => {
    const c = conversacion({ revisor: { async revisar() { return { ok: false as const, correcciones: ['x'], motivos: ['no_responde'] }; } } });
    const { r } = await c.turno('hola, me hice un servicio con ustedes la semana pasada y me duele mucho y está inflamado desde la aplicación', [json({ texto: 'a' }), json({ texto: 'b' }), json({ texto: 'c' })], { ...SIN_PRIMER, marcas: { sensible: true } });
    assert.ok(r);
    assert.equal(r.escalar, true);
    assert.match(r.texto, /acude a urgencias/);
    assert.ok(!r.flags.some((f) => f.startsWith('cerebro:texto_codigo_vetado')), r.flags.join(','));
  });
  it('negativo: una pregunta general («¿duele el plan premium?») no lleva urgencias', async () => {
    const c = conversacion();
    const { r } = await c.turno('¿duele el plan premium?', [json({ texto: 'Se siente poco: se usa el proceso tópica 🌸', riesgo: 'ninguno' })], SIN_PRIMER);
    assert.ok(r);
    assert.doesNotMatch(r.texto, /urgencias/);
  });
});
