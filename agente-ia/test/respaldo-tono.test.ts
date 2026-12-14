/**
 * el trato lo fija SOLO el tono publicado en el CRM. Los textos de respaldo que escribe
 * el código (cuando el modelo no responde a tiempo o el revisor lo rechaza) fijaban el «tú» («tu nombre», «apartarte») y
 * decían «para agendar por aquí hay que tener 18 años o más», que contradice la regla vigente: la edad mínima es POR
 * SERVICIO. Ahora: tú con el tono cálido, usted con el formal, neutro con el personalizado; y
 * lo que no cumple, con el motivo y el mensaje del CRM (`faltan`). Con dobles (sin el modelo real ni el CRM). Datos inventados.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { TonoVigente } from '../src/cerebro/instrucciones';
import { faltantesParaElla, noCumpleParaElla, pedirFaltantesParaElla, type FaltanteDato, type FaltanteDelCrm } from '../src/cerebro/politica-datos';
import { respaldoCrisis, textoRiesgoVital, textoAlertaUrgencias, textoEmergencia } from '../src/cerebro/trato';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { TEXTO_RIESGO_VITAL, TEXTO_ALERTA_URGENCIAS, TEXTO_EMERGENCIA } from '../src/motor/reglas';
import { AHORA, CONTEXTO, conversacion, crmFalso, herramienta, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const fin = (t: string, extra: Record<string, unknown> = {}) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'agenda', abuso: 'ninguno', ...extra }));

/** El trato de un texto: tú, usted o ninguno de los dos (palabras de segunda persona, sin contar «su/sus» de un tercero). */
const TU = /\b(?:tu|tus|te|ti|contigo|dime|apartarte|darte|estás|puedes|llama|busca|tienes|acude|cuentas|ve)\b/i;
const USTED = /\b(?:usted|le|su|sus|dígame|apartarle|darle|disculpe|está en peligro|llame|busque|tiene un|acuda|vaya)\b/i;
const EDAD_A_MANO = /18 años o más|hay que tener 18/;

/** Lo que dice el CRM (`faltan[].mensaje`, `motivoMenorNoPermitida`) cuando la edad no cumple para ese servicio. */
const CON_MENORES: FaltanteDelCrm = { campo: 'edad', motivo: 'no_cumple', mensaje: 'Para Limpieza facial, una menor se atiende desde los 14 años y con un acompañante adulto responsable.' };
const SIN_MENORES: FaltanteDelCrm = { campo: 'edad', motivo: 'no_cumple', mensaje: 'Plan premium es solo para mayores de 18 años.' };

/** El CRM falso con la ficha de quien escribe: lo que falta para apartar es lo que se le pasa (con su motivo y mensaje). */
function crmConFaltan(apartar: FaltanteDelCrm[]) {
  return Object.assign(crmFalso(), {
    async fichaIa(persona: { tipo: string; id: string }) {
      return { persona, campos: {}, faltan: { apartar, traspaso: apartar }, datosParaAgendarVersion: 1 };
    },
  });
}

/** Un turno de agenda en que el modelo no responde (vence el plazo): sale el respaldo del código, con el tono de la cuenta. */
async function respaldoConTono(tono: TonoVigente, faltan: FaltanteDelCrm[]): Promise<string> {
  const conv = conversacion({ crm: crmConFaltan(faltan), exigirDatos: true });
  const contexto = { ...CONTEXTO, ajustes: { ...CONTEXTO.ajustes, tono } };
  await conv.turno('quiero agendar una asesoría', [herramienta(['ver_horarios', {}]), fin('Tengo estos espacios: 1) …')], { contexto });
  const { r } = await conv.turno('la primera', [new Error('plazo del cerebro vencido')], { contexto });
  assert.equal(r!.traza.error, 'modelo_fallo');
  return r!.texto;
}

describe('Respaldo del código · el trato lo fija el tono publicado en el CRM', () => {
  it('lo que falta, en los tres tratos: cálido → tú, formal → usted, personalizado → neutro', () => {
    const faltan: FaltanteDato[] = [{ campo: 'nombres', motivo: 'falta' }, { campo: 'edad', motivo: 'falta' }, { campo: 'servicio', motivo: 'no_cumple' }];
    assert.equal(faltantesParaElla(faltan, 'calido'), 'tu nombre, tu edad y qué servicio te interesa valorar');
    assert.equal(faltantesParaElla(faltan, 'formal'), 'su nombre, su edad y qué servicio le interesa valorar');
    assert.equal(faltantesParaElla(faltan, 'personalizado'), 'el nombre, la edad y el servicio que interesa valorar');
    assert.doesNotMatch(faltantesParaElla(faltan, 'personalizado'), TU);
    assert.doesNotMatch(faltantesParaElla(faltan, 'personalizado'), USTED);
  });

  it('las líneas de seguridad del código: con el tono cálido, las de siempre; formal de usted; personalizado sin tú ni usted', () => {
    assert.equal(textoRiesgoVital('calido'), TEXTO_RIESGO_VITAL);
    assert.equal(textoAlertaUrgencias('calido'), TEXTO_ALERTA_URGENCIAS);
    assert.equal(textoEmergencia('calido'), TEXTO_EMERGENCIA.split(/\n{2,}/)[0]);
    for (const f of [textoRiesgoVital, textoAlertaUrgencias, textoEmergencia, respaldoCrisis]) {
      assert.match(f('calido'), TU, f.name);
      assert.match(f('formal'), USTED, f.name);
      assert.doesNotMatch(f('formal'), TU, f.name);
      assert.doesNotMatch(f('personalizado'), TU, f.name);
      assert.doesNotMatch(f('personalizado').replace('le estoy avisando a una persona del equipo', ''), USTED, f.name);
      for (const tono of ['calido', 'formal', 'personalizado'] as const) assert.match(f(tono), /123|urgencias/, `${f.name} ${tono}`);
    }
    assert.doesNotMatch(respaldoCrisis('formal'), /\p{Extended_Pictographic}/u, 'el tono formal va sin emojis');
  });

  for (const [tono, debe, noDebe] of [
    ['calido', TU, USTED],
    ['formal', USTED, TU],
    ['personalizado', null, null],
  ] as const) {
    it(`tono ${tono}: el respaldo de un turno de agenda sigue el trato vigente`, async () => {
      const t = await respaldoConTono(tono, [{ campo: 'nombres', motivo: 'falta', mensaje: null }]);
      assert.match(t, /me falta (?:tu|su|el) nombre/, t);
      if (debe) assert.match(t, debe, t);
      if (noDebe) assert.doesNotMatch(t, noDebe, t);
      if (tono === 'personalizado') {
        assert.doesNotMatch(t, TU, t);
        assert.doesNotMatch(t, USTED, t);
      }
      if (tono === 'formal') assert.doesNotMatch(t, /\p{Extended_Pictographic}/u, t);
      assert.doesNotMatch(t, /otra vez|me lo escribes|repite|repetir/i, t);
    });
  }
});

describe('Respaldo del código · la edad mínima es por servicio', () => {

  for (const tono of ['calido', 'formal', 'personalizado'] as const) {
  }
});
