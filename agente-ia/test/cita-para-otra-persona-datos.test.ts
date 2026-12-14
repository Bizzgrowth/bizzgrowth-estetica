/**
 * R10N06): agenda para la mamá. Da nombre, CC y edad de la mamá, el modelo los registra como de otra
 * persona y la respuesta (del código, tras el revisor) pedía «tu nombre, tus apellidos…» dos veces sin explicar por qué.
 * El modelo y el revisor tienen que saber para quién es la cita y qué datos hacen falta de quién. Modelo falso.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { INSTRUCCIONES_REVISOR } from '../src/revisor/revisor';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import type { MensajeModelo } from '../src/llm/cliente';
import { AHORA, conversacion, herramienta, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const SIN_PRIMER = { primerMensaje: false };
const json = (x: Record<string, unknown>) => texto(JSON.stringify({ afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', ...x }));
const estado = (ms: readonly MensajeModelo[]) => ms.find((m) => m.role === 'system' && m.content?.startsWith('ESTADO'))!.content!;
const NUNCA_APRUEBA = { async revisar() { return { ok: false as const, correcciones: ['x'], motivos: ['no_responde'] }; } };
const DATOS_MAMA = 'ella se llama Rosa Elena Díaz Mora, cc 41234567, tiene 62 años';

async function hastaLosDatosDeLaMama(revisor?: { revisar(): Promise<{ ok: false; correcciones: string[]; motivos: string[] } | { ok: true }> }) {
  const c = conversacion(revisor ? { revisor } : {});
  await c.turno('hola quiero agendar una asesoría para mi mamá, para plan integral', [herramienta(['ver_horarios', {}]), json({ texto: 'Estos son los horarios para la asesoría de tu mamá 🌸 ¿Cuál le sirve?', afirmaciones: [{ tipo: 'horario', valor: 'opciones', fuente: 'ver_horarios' }] })], SIN_PRIMER);
  await c.turno('la primera', [herramienta(['apartar_horario', { opcion: 1 }]), json({ texto: 'Listo 🌸 ¿Me compartes los datos de tu mamá?', afirmaCupoApartado: true })], SIN_PRIMER);
  return c;
}

describe('R10 · N06: la cita para otra persona, con los datos de quién hacen falta y por qué', () => {
  it('el ESTADO le dice al modelo que los datos de la mamá no se guardan y que faltan los de quien escribe', async () => {
    const c = await hastaLosDatosDeLaMama();
    const t = await c.turno(DATOS_MAMA, [
      herramienta(['registrar_datos', { nombres: 'Rosa Elena', apellidos: 'Díaz Mora', tipoDocumento: 'CC', numeroDocumento: '41234567', edad: 62, paraQuien: 'otra_persona' }]),
      json({ texto: 'Gracias por los datos de tu mamá 🌸 Como la cita es para ella, una asesora la confirma contigo: ¿me compartes tus datos?' }),
    ], SIN_PRIMER);
    assert.ok(t.r);
    const otraLlamada = await c.turno('ok', [json({ texto: '¿Me compartes tus datos? 🌸' })], SIN_PRIMER);
    const e = estado(otraLlamada.modelo.vistas[0]!.mensajes);
    // Sin la ficha del beneficiario en el CRM (este CRM falso no tiene `beneficiarios`), como antes: no se guardan.
    assert.match(e, /la cita es para otra persona: no se aparta por aquí y sus datos no se guardan/);
    assert.match(e, /con los datos de QUIEN ESCRIBE \(nombres, apellidos, tipoDocumento, numeroDocumento, edad\)/);
  });
  it('el revisor sabe que pedir los datos de quien escribe, explicándolo, no es pide_lo_dado', () => {
    assert.match(INSTRUCCIONES_REVISOR, /paraQuien es "otra_persona", los datos que dio son de esa persona: pedir los de quien escribe, diciendo por qué, no es pide_lo_dado/);
  });
});
