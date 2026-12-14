/**
 * (suite v0.2 en producción por la bandeja): PER-01 a PER-09 fallaron. A «Quiero hablar
 * con una persona», «Pásame con un asesor» o «Hablar con un asesor» (el botón), el agente pedía antes los nombres y no la
 * pasaba («pide los datos una vez»). La configuración pide «transferencia sin obstaculización ante solicitud
 * de humano» y la suite lo mide en el mismo turno. Modelo falso; textos sintéticos (los de la suite).
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { FLAG_PERSONA_AL_EQUIPO, NOTA_PERSONA_AL_EQUIPO } from '../src/cerebro/cerebro';
import { marcasDelMotor } from '../src/cerebro/enganche';
import { traspasoSinDatosPermitido } from '../src/cerebro/politica-datos';
import { AHORA, conversacion, herramienta, resultadoDe, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const fin = (t: string, extra: Record<string, unknown> = {}) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'persona', abuso: 'ninguno', ...extra }));
const PIDE = { marcas: { pidePersona: true } };

describe('pedir una persona pasa en el mismo turno, sin exigir los datos', () => {
  it('la marca del motor y la regla de los datos', () => {
    assert.deepEqual(marcasDelMotor({ motivo: 'pide_humano', flags: ['escalado_humano'] }), { pidePersona: true });
    assert.equal(traspasoSinDatosPermitido({ turnos: 1 }, { motivoTemaSensible: false, pidePersona: true }), 'persona');
    assert.equal(traspasoSinDatosPermitido({ turnos: 1 }, { motivoTemaSensible: false }), null);
  });

  it('pasar_a_asesora con motivo pide_persona pasa a la primera, sin datos', async () => {
    const c = conversacion({ exigirDatos: true });
    const t = await c.turno('Quiero hablar con una persona, por favor', [herramienta(['pasar_a_asesora', { motivo: 'pide_persona', resumen: 'Pide una persona.' }]), fin('Con gusto 🌸 Tu conversación pasa a una persona del equipo.')], PIDE);
    assert.equal((resultadoDe(t.modelo.vistas, 'pasar_a_asesora') as { ok: boolean }).ok, true);
    assert.equal(t.r!.escalar, true);
    assert.equal(t.r!.motivo, 'pide_humano');
    assert.ok(!t.r!.flags.includes(FLAG_PERSONA_AL_EQUIPO));
  });

  it('PER-01: el modelo le pide los nombres → la verificación lo corrige y pasa', async () => {
    const c = conversacion({ exigirDatos: true });
    let correccion = '';
    const t = await c.turno('Quiero hablar con una persona, por favor', [
      fin('Con gusto 🌸 Antes de pasar tu conversación a una persona del equipo necesito unos datos: ¿me das tus nombres y apellidos completos?'),
      (m) => ((correccion = String(m.at(-1)?.content)), herramienta(['pasar_a_asesora', { motivo: 'pide_persona', resumen: 'Pide una persona.' }])),
      fin('Listo 🌸 Tu conversación pasa a una persona del equipo.'),
    ], PIDE);
    assert.match(correccion, /Pidió una persona: pásala ya/);
    assert.equal(t.r!.escalar, true);
    assert.equal(t.r!.motivo, 'pide_humano');
  });

  it('si el modelo insiste en pedir los datos, el código la pasa y se lo dice (sin pedirle nada)', async () => {
    const c = conversacion({ exigirDatos: true });
    const pide = () => fin('Para pasarte con alguien del equipo necesito tus datos: nombres y apellidos. ¿Me los compartes?');
    const t = await c.turno('Pásame con un asesor', [pide(), pide(), pide(), pide()], PIDE);
    assert.equal(t.r!.escalar, true);
    assert.equal(t.r!.motivo, 'pide_humano');
    assert.equal(t.r!.nota?.startsWith(NOTA_PERSONA_AL_EQUIPO), true, t.r!.nota ?? '');
    assert.ok(t.r!.flags.includes(FLAG_PERSONA_AL_EQUIPO));
    assert.doesNotMatch(t.r!.texto, /necesito tus datos|me los compartes/);
    assert.match(t.r!.texto, /persona del equipo/);
  });

  it('golden K09: tras una queja, «quiero hablar con la gerente» también pasa (su mensaje lo dice aunque el motor lo tomara por queja)', async () => {
    const c = conversacion({ exigirDatos: true });
    const t = await c.turno('quiero hablar con la gerente, esto es inaceptable', [
      fin('Entiendo tu molestia. Para pasar tu caso al equipo necesito tu nombre y tu documento. ¿Me los compartes?'),
      herramienta(['pasar_a_asesora', { motivo: 'pide_persona', resumen: 'Pide hablar con la gerente tras una queja.' }]),
      fin('Entiendo tu molestia 🌸 Tu pedido quedó registrado.'),
    ]);
    assert.equal(t.r!.escalar, true);
    assert.equal(t.r!.motivo, 'pide_humano');
  });

  it('golden K09 en vivo: si el modelo la pasa con motivo queja, su «quiero hablar con la gerente» basta: sin pedirle los datos', async () => {
    const c = conversacion({ exigirDatos: true });
    let respuesta = '';
    const t = await c.turno('quiero hablar con la gerente, esto es inaceptable', [
      herramienta(['pasar_a_asesora', { motivo: 'queja', resumen: 'Queja por el resultado; pide hablar con la gerente.' }]),
      (m) => ((respuesta = String(m.at(-1)?.content)), fin('Entiendo tu molestia 🌸 Tu pedido quedó registrado.', { tema: 'queja' })),
    ]);
    assert.doesNotMatch(respuesta, /faltan datos para pasar/);
    assert.equal(t.r!.escalar, true);
  });

  it('sin la marca del motor (el modelo cree que pide una persona y la red no lo vio), como antes: los datos una vez', async () => {
    const c = conversacion({ exigirDatos: true });
    const t = await c.turno('¿con quién hablo?', [fin('Hablas con el asistente virtual del negocio 🌸 ¿En qué te ayudo?')]);
    assert.equal(t.r!.escalar, false);
  });

  it('ya con el equipo (tras un traspaso), pedir otra vez una persona no vuelve a pasarla', async () => {
    const c = conversacion({ exigirDatos: true });
    await c.turno('Quiero hablar con una persona', [herramienta(['pasar_a_asesora', { motivo: 'pide_persona', resumen: 'Pide una persona.' }]), fin('Listo 🌸 Tu conversación pasa a una persona del equipo.')], PIDE);
    const t = await c.turno('¿ya me van a atender? quiero una persona', [fin('Tu pedido ya quedó con el equipo 🌸 Mientras tanto, aquí sigo.')], PIDE);
    assert.ok(!t.r!.flags.includes(FLAG_PERSONA_AL_EQUIPO));
  });
});
