/**
 * el traspaso es interno (nota privada y asignación). La IA nunca le dice a la
 * cliente «te paso con una persona», «paso la conversación…», «tu caso quedó con el equipo» ni «el equipo atiende el chat
 * el martes…»; sigue sin prometer contacto. Excepción: si ELLA pidió una persona, que su pedido quedó. En una crisis,
 * la línea de ayuda sigue. Con un comprobante (imagen o documento): «¡Gracias! Recibimos tu comprobante y lo estamos
 * revisando», con variaciones; «ya pagué» sin adjunto no pasa a nadie. Modelo falso; textos inventados.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { anunciaTraspaso, MOTIVO_ANUNCIA_TRASPASO, sinAnunciarTraspaso, TEXTO_PASA_A_PERSONA, TEXTO_RIESGO_VITAL_EN, textoPasaAPersona } from '../src/cerebro/cerebro';
import { AL_PASAR_INTERNO, textosNegocio } from '../src/cerebro/textos-negocio';
import * as reglas from '../src/motor/reglas';
import * as agendaIa from '../src/motor/agenda-ia';
import * as agendaPerfil from '../src/motor/agenda-perfil';
import * as decidir from '../src/turnos/decidir';
import * as acuse from '../src/turnos/acuse-traspaso';
import * as horario from '../src/turnos/horario';
import { TEXTO_GRACIAS_DOCUMENTO, TEXTOS_GRACIAS_COMPROBANTE, textoGraciasFotos, type FotoLeida } from '../src/turnos/fotos';
import { IA_POR_DEFECTO } from '../../contratos/src/modulo-ia';
import { AHORA, conversacion, herramienta, resultadoDe, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const fin = (t: string, extra: Record<string, unknown> = {}) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'queja', abuso: 'ninguno', ...extra }));

describe('el traspaso no se le anuncia', () => {
  it('reconoce los anuncios, no lo que no lo es', () => {
    for (const t of ['Paso la conversación a una asesora 🌸', 'Te paso con una persona del equipo', 'Tu caso quedó con el equipo del negocio.', 'Ya le dejé tu caso al equipo especializado, que lo revisa hoy.', 'Una persona del equipo te escribe en breve.', 'El equipo atiende el chat el martes desde las 8:00 a. m.', 'Ya le avisé a una persona del equipo para que también te acompañe.', "I've let our negociol team know."]) assert.ok(anunciaTraspaso(t), t);
    for (const t of [TEXTO_PASA_A_PERSONA, 'La cita queda pendiente de confirmación del negocio.', '¡Gracias! Recibimos tu comprobante y lo estamos revisando 🌸', 'Eso lo revisa el profesional en la asesoría.', 'Si prefieres hablar con una persona del equipo, dímelo.']) assert.ok(!anunciaTraspaso(t), t);
    assert.equal(sinAnunciarTraspaso('Lamento lo que pasó. Paso la conversación a una asesora.\n\n¿Te ayudo con algo más?'), 'Lamento lo que pasó.\n\n¿Te ayudo con algo más?');
  });

  it('ningún texto fijo que ve el cliente anuncia el traspaso', () => {
    const fijos: Record<string, unknown> = { ...reglas, ...agendaIa, ...agendaPerfil, ...decidir, ...acuse, ...horario };
    const textos = Object.entries(fijos).filter(([k, v]) => /^(?:TEXTO_|OFERTA_)/.test(k) && typeof v === 'string') as [string, string][];
    assert.ok(textos.length > 40, String(textos.length));
    for (const [k, v] of textos) assert.ok(!anunciaTraspaso(v) && !/paso la conversaci[oó]n/i.test(v), `${k}: ${v}`);
    assert.ok(!anunciaTraspaso(TEXTO_GRACIAS_DOCUMENTO));
    assert.ok(!anunciaTraspaso(TEXTO_RIESGO_VITAL_EN));
  });

  it('crisis: la línea de ayuda sigue (123 y Línea 106), sin anunciar a una persona del equipo', () => {
    assert.match(reglas.TEXTO_RIESGO_VITAL, /\b123\b/);
    assert.match(reglas.TEXTO_RIESGO_VITAL, /Línea 106/);
    assert.doesNotMatch(reglas.TEXTO_RIESGO_VITAL, /persona del equipo/);
  });

  it('fuera de horario no dice cuándo atiende el equipo; con un síntoma, la línea de urgencias', () => {
    const domingo = new Date('2026-11-15T15:00:00Z');
    assert.equal(textoPasaAPersona(domingo), TEXTO_PASA_A_PERSONA);
    assert.match(textoPasaAPersona(domingo, { sensible: true, sintoma: true }), /urgencias/);
    assert.doesNotMatch(textoPasaAPersona(domingo, { sensible: true, sintoma: true }), /atiende el chat|escribamos/);
    assert.doesNotMatch(horario.sinPromesaInmediata('Gracias por contarme. Ya te escribe una asesora.', 'el lunes desde las 8:00 a. m.'), /atiende el chat|lunes/);
    assert.doesNotMatch(acuse.textoAcuseTraspaso('el lunes desde las 8:00 a. m.'), /atiende el chat/);
  });

  it('lo sembrado en «Qué le dice al pasarla» se cambia por el texto interno; lo que escribió el negocio, no', () => {
    const conDe = (alPasarAPersona: string) => textosNegocio({ comportamiento: { alPasarAPersona } } as never).alPasarAPersona;
    assert.equal(conDe(IA_POR_DEFECTO.comportamiento.alPasarAPersona), AL_PASAR_INTERNO);
    assert.equal(conDe('dile que su pedido quedó para el equipo (sin prometer contacto) y sigue atendiéndola.'), AL_PASAR_INTERNO);
    assert.equal(conDe('respóndele con calidez y sigue.'), 'respóndele con calidez y sigue.');
    assert.equal(textosNegocio(null).alPasarAPersona, AL_PASAR_INTERNO);
  });

  it('en el turno: si el modelo le anuncia el traspaso, se corrige una vez y, si insiste, esas frases salen', async () => {
    const anuncio = () => fin('Lamento mucho lo que pasó. Paso la conversación a una persona del equipo para que lo revise.');
    let correccion = '';
    const t = await conversacion().turno('estoy muy molesta, me atendieron mal', [
      herramienta(['pasar_a_asesora', { motivo: 'queja', resumen: 'Queja por la atención.' }]),
      anuncio(),
      (m) => ((correccion = String(m.at(-1)?.content)), anuncio()),
    ]);
    assert.match(correccion, /le anuncia el traspaso/);
    assert.ok(t.r!.flags.includes(`cerebro:suave=${MOTIVO_ANUNCIA_TRASPASO}`));
    assert.equal(t.r!.escalar, true, 'el traspaso interno sigue');
    assert.doesNotMatch(t.r!.texto, /Paso la conversación/);
    assert.match(t.r!.texto, /Lamento mucho lo que pasó/);
  });
});

describe('pagos: solo con el comprobante pasa a una persona', () => {
  const foto = (descripcion: string): FotoLeida => ({ tipo: 'comprobante_pago', requierePersona: true, descripcion });

  it('con un comprobante: agradece y dice que lo están revisando, con variaciones, sin aprobarlo ni prometer contacto', () => {
    const vistos = new Set(['Transferencia Nequi de 300.000', 'Consignación Bancolombia', 'Pago PSE', 'Comprobante Daviplata', 'Recibo de caja'].map((d) => textoGraciasFotos([foto(d)])));
    assert.ok(vistos.size >= 2, 'varía');
    for (const t of TEXTOS_GRACIAS_COMPROBANTE) {
      assert.match(t, /comprobante/);
      assert.match(t, /revisando/);
      assert.doesNotMatch(t, /aprobad|confirmad|te escrib|te confirm|te contact|persona|asesora|equipo/i);
    }
  });

  it('«ya pagué» sin adjunto: pasar_a_asesora con motivo pagos no pasa; se le pide el comprobante', async () => {
    const t = await conversacion().turno('listo, ya pagué la asesoría', [
      herramienta(['pasar_a_asesora', { motivo: 'pagos', resumen: 'Dice que ya pagó.' }]),
      fin('¡Gracias por avisarme! ¿Me envías el comprobante (foto, captura o PDF)?', { tema: 'agenda' }),
    ]);
    const p = resultadoDe(t.modelo.vistas, 'pasar_a_asesora') as { ok: boolean; motivo: string };
    assert.equal(p.ok, false);
    assert.match(p.motivo, /sin comprobante/);
    assert.equal(t.r!.escalar, false);
  });

  it('el saldo o una devolución sí pasan', async () => {
    const t = await conversacion().turno('quiero que me devuelvan el abono, ya pagué y no voy a ir', [
      herramienta(['pasar_a_asesora', { motivo: 'pagos', resumen: 'Pide la devolución del abono.' }]),
      fin('Entiendo 🌸 Quedó registrada tu solicitud de devolución.', { tema: 'agenda' }),
    ]);
    assert.equal((resultadoDe(t.modelo.vistas, 'pasar_a_asesora') as { ok: boolean }).ok, true);
    assert.equal(t.r!.escalar, true);
  });
});
