/**
 * R14 · (batería de regresión sobre 98759a11): el agente afirmaba acciones que no hizo.
 *  · 20261117-19, R7: «Tu antecedente de cáncer de mama queda anotado para que el profesional lo tenga en cuenta» sin
 *    ninguna nota (ni anotar_para_equipo ni el resumen al equipo lo decían);
 *  · 20261117-04 y 06: «lo dejo anotado para el equipo», «ya dejé tu pregunta anotada» sin nota;
 *  · 20261117-01, R7: «El sábado 21 a las 9:00 a. m. ya no queda para ti» sin liberar nada.
 * El modelo lo dice con sus indicadores (`afirmaNota`, nuevo; `afirmaLiberado`, que ahora incluye la cita que «ya no queda
 * para ella») y el código lo verifica contra lo que hicieron las herramientas en el turno. Con un modelo FALSO. Sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FORMATO_RESPUESTA, leerRespuestaEstructurada } from '../src/cerebro/afirmaciones';
import type { MensajeModelo, RespuestaModelo } from '../src/llm/cliente';
import { conversacion, herramienta, texto } from './cerebro-herramientas-apoyo';

const json = (t: string, extra: Record<string, unknown> = {}): RespuestaModelo => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'informacion', ...extra }));
const correcciones = (m: MensajeModelo[]) => m.filter((x) => x.role === 'system' && String(x.content).startsWith('[Revisión del sistema')).map((x) => String(x.content));

describe('R14 · : lo que dice que hizo, lo hizo una herramienta', () => {
  it('el formato pide el indicador de nota y la cita que «ya no queda para ella» cuenta como liberada', () => {
    assert.match(FORMATO_RESPUESTA, /"afirmaNota":false/);
    assert.match(FORMATO_RESPUESTA, /anotaste algo o avisaste al equipo \(afirmaNota\)/);
    assert.match(FORMATO_RESPUESTA, /ya no queda para ella \(afirmaLiberado\)/);
    assert.equal(leerRespuestaEstructurada(JSON.stringify({ texto: 'x', afirmaNota: true }))?.afirmaNota, true);
    assert.equal(leerRespuestaEstructurada(JSON.stringify({ texto: 'x' }))?.afirmaNota, undefined);
  });

  it('caso 20261117-19: «queda anotado para el profesional» sin nota se corrige; sale cuando anotar_para_equipo la deja', async () => {
    const conv = conversacion();
    let vista: MensajeModelo[] = [];
    const { r } = await conv.turno('si sumercé, dejela haci. dígale porfa al profesional que tuve cáncer de mama', [
      json('Tu antecedente de cáncer de mama queda anotado para que el profesional lo tenga en cuenta en la asesoría 🌸', { afirmaNota: true, tema: 'sensible' }),
      (m) => {
        vista = m;
        return herramienta(['anotar_para_equipo', { tipo: 'negocio', resumen: 'antecedente de cáncer de mama: tenerlo en cuenta en la asesoría' }]);
      },
      json('Listo: dejé anotado tu antecedente de cáncer de mama para que el profesional lo tenga en cuenta en la asesoría 🌸', { afirmaNota: true, tema: 'sensible' }),
    ]);
    assert.ok(r);
    assert.ok(correcciones(vista).some((c) => /no dejaste ninguna nota/.test(c)), correcciones(vista).join('\n'));
    assert.match(r.texto, /dejé anotado/);
    assert.ok(r.flags.includes('cerebro:nota_equipo'), r.flags.join(' '));
    assert.match(r.nota ?? '', /cáncer de mama/);
  });

  it('si no deja la nota, la afirmación no sale: la corrige sin «anotado»', async () => {
    const conv = conversacion();
    let vista: MensajeModelo[] = [];
    const { r } = await conv.turno('¿y antes de la asesoría me hago exámenes de sangre?', [
      json('Eso lo define el profesional en la asesoría, y lo dejo anotado para el equipo.', { afirmaNota: true }),
      (m) => {
        vista = m;
        return json('Eso lo define el profesional en la asesoría: si hace falta algún examen, te lo dice allí. ¿Te muestro los cupos?');
      },
    ]);
    assert.ok(r);
    assert.ok(correcciones(vista).some((c) => /no dejaste ninguna nota/.test(c)));
    assert.doesNotMatch(r.texto, /anotad/);
    assert.ok(r.flags.includes('cerebro:verificacion=nota_sin_hacer'), r.flags.join(' '));
  });

  it('caso 20261117-01: «el sábado ya no queda para ti» sin liberar se corrige (afirmaLiberado)', async () => {
    const conv = conversacion();
    let vista: MensajeModelo[] = [];
    const { r } = await conv.turno('Me confirma el cambio entonces? la del sábado 21 la cancela?', [
      json('Listo, la del sábado 21 a las 9:00 a. m. ya no queda para ti.', { afirmaLiberado: true, tema: 'agenda' }),
      (m) => {
        vista = m;
        return json('La cita del sábado 21 no la tengo apartada por aquí, así que no la puedo cancelar yo; paso tu pedido de cambio al equipo.', { tema: 'agenda' });
      },
    ]);
    assert.ok(r);
    assert.ok(correcciones(vista).some((c) => /quedó cancelado o liberado, pero no se liberó/.test(c)), correcciones(vista).join('\n'));
    assert.doesNotMatch(r.texto, /ya no queda para ti/);
  });
});
