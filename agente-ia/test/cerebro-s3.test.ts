/**
 * S3 en el cerebro con herramientas (`src/cerebro/`): la regla de traspaso del
 * contrato (S3b), la identificación como asistente virtual en el primer mensaje (S3c), el precio decible del catálogo del
 * CRM (S3d) y los mensajes nuevos llegados mientras se generaba (S3a). Modelo falso; todo sintético.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { esGuardaDeSeguridad, paraElCerebro } from '../src/cerebro/enganche';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import type { Decision } from '../src/turnos/decidir';
import { conIdentificacion, seIdentifica } from '../src/turnos/identificacion';
import { AHORA, conversacion, crmFalso, herramienta, resultadoDe, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

describe('S3b · traspaso: lo decide el modelo; las redes de seguridad solo escalan', () => {
  it('(1) la red de un síntoma tras un servicio: pasa YA al equipo especializado con la línea de urgencias, sin esperar datos', async () => {
    const c = conversacion();
    await c.turno('hola', [texto('¡Hola! 🌸 ¿En qué te ayudo?')]);
    const t = await c.turno('me hice el plan premium hace 3 días y me duele mucho y está inflamado', [texto('Lamento que te sientas así 🌸 Eso hay que revisarlo.')], { marcas: { sensible: true } });
    assert.ok(t.r);
    assert.equal(t.r.escalar, true);
    assert.equal(t.r.motivo, 'especializado');
    assert.match(t.r.nota!, /síntoma/);
    assert.match(t.r.texto, /urgencias/);
    const estado = t.modelo.vistas[0]!.mensajes.find((m) => m.role === 'system' && m.content?.startsWith('ESTADO'))!.content!;
    assert.match(estado, /síntoma tras un servicio/);
  });

  it('(1) salud por la herramienta: pasar_a_asesora con motivo sensible pasa aunque falten datos', async () => {
    const c = conversacion();
    const t = await c.turno('estoy tomando anticoagulantes y me salió un morado enorme', [
      herramienta(['pasar_a_asesora', { motivo: 'sensible', resumen: 'Morado con anticoagulantes.' }]),
      texto('Eso hay que revisarlo 🌸 El equipo especializado ya está avisado; si empeora, acude a urgencias.'),
    ]);
    const p = resultadoDe(t.modelo.vistas, 'pasar_a_asesora') as { ok: boolean; faltan?: string[]; nota: string };
    assert.equal(p.ok, true);
    // Rev. (revisión de conversaciones reales): sin una cita de por medio, la herramienta ya no le devuelve lo que
    // «falta» (el modelo se lo pedía después del traspaso); lo que se sabe y lo que falta va en la nota para el equipo.
    assert.equal(p.faltan, undefined);
    assert.match(p.nota, /No le pidas datos/);
    assert.equal(t.r!.escalar, true);
    assert.equal(t.r!.motivo, 'especializado');
  });

  it('(2) pide una persona: pasar_a_asesora pasa a la primera, sin pedirle antes los datos', async () => {
    const c = conversacion();
    const t = await c.turno('pásame con un humano', [herramienta(['pasar_a_asesora', { motivo: 'pide_persona', resumen: 'Pide una persona.' }]), texto('Listo 🌸 Tu pedido quedó para el equipo; mientras tanto, aquí sigo.')]);
    assert.equal((resultadoDe(t.modelo.vistas, 'pasar_a_asesora') as { ok: boolean }).ok, true);
    assert.equal(t.r!.escalar, true);
    assert.equal(t.r!.motivo, 'pide_humano');
  });

  it('(3) riesgo vital: escala de inmediato (con la línea de emergencia y la nota), sin esperar datos', async () => {
    const c = conversacion();
    const t = await c.turno('me quiero morir', [texto('Estoy aquí contigo 🌸')], { marcas: { riesgoVital: true }, primerMensaje: false });
    assert.equal(t.r!.escalar, true);
    assert.equal(t.r!.motivo, 'riesgo_vital');
    assert.match(t.r!.texto, /^Gracias por contármelo\. Si estás en peligro ahora, llama al 123/);
    assert.match(t.r!.nota!, /línea de emergencia/);
  });
});

describe('S3c · identificación como asistente virtual en el primer mensaje', () => {
  it('el primer mensaje lo dice; el segundo no lo repite', async () => {
    const c = conversacion();
    const t1 = await c.turno('hola', [texto('¡Hola! 🌸 ¿En qué te ayudo?')]);
    assert.equal(t1.r!.texto, '¡Hola! Soy el asistente virtual de Negocio Ejemplo. 🌸 ¿En qué te ayudo?');
    assert.ok(t1.r!.flags.includes('cerebro:identificacion'));
    const t2 = await c.turno('¿dónde quedan?', [texto('Estamos en la ciudad del negocio 🌸')]);
    assert.ok(!seIdentifica(t2.r!.texto));
  });

  it('si ya lo dice, no se toca; en inglés, en inglés', async () => {
    const c = conversacion({ idioma: 'en' });
    const t = await c.turno('hello', [texto('Hi! How can I help you?')]);
    assert.equal(t.r!.texto, "Hi! I'm the virtual assistant of Negocio Ejemplo. How can I help you?");
    assert.equal(conIdentificacion('Soy el asistente virtual del negocio 🌸'), 'Soy el asistente virtual del negocio 🌸');
    assert.equal(conIdentificacion('Te cuento: el plan premium relaja los músculos.'), 'Este chat lo atiende el asistente virtual de Negocio Ejemplo.\n\nTe cuento: el plan premium relaja los músculos.');
    assert.equal(conIdentificacion('Llama al 123.', { urgente: true }), 'Llama al 123.\n\nEste chat lo atiende el asistente virtual de Negocio Ejemplo.');
  });
});

describe('S3d · el precio decible del catálogo del CRM (y ningún otro)', () => {
  const conCatalogo = (precioDecible: string | null) => {
    const crm = crmFalso();
    return Object.assign(crm, {
      agenteCatalogoBuscar: async () => ({ resultados: [{ nombre: 'Plan premium', resumen: 'Relaja los músculos de expresión.', precioDecible }] }),
    });
  };

  it('dice el precio que el negocio marcó como decible', async () => {
    const c = conversacion({ crm: conCatalogo('1 zona: 350.000 COP') });
    const t = await c.turno('¿cuánto cuesta el plan premium?', [herramienta(['buscar_servicio', { consulta: 'plan premium' }]), texto('El plan premium para 1 zona cuesta $350.000 🌸 La asesoría cuesta $300.000.')], { primerMensaje: false });
    assert.equal(t.r!.texto, 'El plan premium para 1 zona cuesta $350.000 🌸 La asesoría cuesta $300.000.');
  });

  it('cualquier otro precio sigue bloqueado (también si el catálogo no lo marca)', async () => {
    const c1 = conversacion({ crm: conCatalogo('1 zona: 350.000 COP') });
    const t1 = await c1.turno('¿cuánto cuesta el plan premium?', [herramienta(['buscar_servicio', { consulta: 'plan premium' }]), texto('Te sale en $450.000.')], { primerMensaje: false });
    assert.doesNotMatch(t1.r!.texto, /450\.000/);
    const c2 = conversacion({ crm: conCatalogo(null) });
    const t2 = await c2.turno('¿cuánto cuesta el plan premium?', [herramienta(['buscar_servicio', { consulta: 'plan premium' }]), texto('Te sale en $350.000.')], { primerMensaje: false });
    assert.doesNotMatch(t2.r!.texto, /350\.000/);
  });
});

describe('el precio de la ficha del servicio, solo con la casilla marcada', () => {
  // `crmFalso` tiene la ficha del plan premium a 450.000 (precioReferenciaCop). Con la casilla marcada el CRM lo manda como
  // `precioDecible` («Precio: 450.000 COP»); sin ella manda null.
  const conCatalogo = (precioDecible: string | null) =>
    Object.assign(crmFalso(), {
      agenteCatalogoBuscar: async () => ({ resultados: [{ nombre: 'Plan premium', resumen: 'Relaja los músculos de expresión.', precioDecible }] }),
    });

  it('con la casilla marcada dice el precio de la ficha', async () => {
    const c = conversacion({ crm: conCatalogo('Precio: 450.000 COP') });
    const t = await c.turno('¿cuánto cuesta el plan premium?', [herramienta(['buscar_servicio', { consulta: 'plan premium' }]), texto('El plan premium cuesta $450.000 🌸 La asesoría cuesta $300.000.')], { primerMensaje: false });
    assert.equal(t.r!.texto, 'El plan premium cuesta $450.000 🌸 La asesoría cuesta $300.000.');
  });

  it('sin la casilla no dice el precio de la ficha', async () => {
    const c = conversacion({ crm: conCatalogo(null) });
    const t = await c.turno('¿cuánto cuesta el plan premium?', [herramienta(['buscar_servicio', { consulta: 'plan premium' }]), texto('El plan premium cuesta $450.000.')], { primerMensaje: false });
    assert.doesNotMatch(t.r!.texto, /450\.000/);
  });
});

describe('S3a · mensajes nuevos llegados mientras se generaba', () => {
  it('descarta la candidata y responde con el tramo ampliado; devuelve los absorbidos', async () => {
    const c = conversacion({ revisor: { revisar: async () => ({ ok: true }) } });
    let llamadas = 0;
    const t = await c.turno('¿qué es el plan premium?', [
      texto('El plan premium relaja los músculos de expresión.'),
      (mensajes) => {
        assert.match(String(mensajes.at(-2)?.content), /ella envió estos mensajes nuevos/);
        assert.equal(mensajes.at(-1)?.role, 'user');
        assert.match(String(mensajes.at(-1)?.content), /sábado/);
        return texto('El plan premium relaja los músculos de expresión. Y sí, atendemos los sábados en la mañana 🌸');
      },
    ], {
      primerMensaje: false,
      mensajesNuevos: async () => {
        llamadas += 1;
        return llamadas === 1 ? [{ id: '901', texto: '¿y atienden el sábado?' }] : [];
      },
    });
    assert.ok(t.r);
    assert.match(t.r.texto, /sábados/);
    assert.deepEqual(t.r.mensajesNuevos, [{ id: '901', texto: '¿y atienden el sábado?' }]);
    assert.ok(t.r.flags.includes('cerebro:mensajes_nuevos'));
    assert.match(t.r.historial[0]!.texto, /sábado/, 'el historial guarda también lo absorbido');
  });
});

describe('S3a · el enganche: qué turnos redacta el cerebro', () => {
  const d = (x: Partial<Decision>): Decision => ({ respuesta: 'x', escalar: false, marca: false, motivo: null, flags: [], consentimiento: null, marcarReferente: false, siguiente: { estado: 'bot', consentimiento: 'aceptado', identificada: true, insistenciasPrecio: 0 }, ...x });
  // un adjunto sin texto (o una foto que antes pasaba a una persona) ya lo atiende el modelo (r13-servicios).
  it('solo las redes que escalan (riesgo vital, urgencia) y la fontanería (pausa) siguen en el motor', () => {
    for (const motivo of ['riesgo_vital', 'urgencia_grave', 'pausa']) {
      assert.equal(esGuardaDeSeguridad({ motivo, flags: [] }), true, motivo);
      assert.equal(paraElCerebro(d({ motivo, escalar: true }), true), false, motivo);
    }
  });
  it('pide una persona, salud, queja, precio y la agenda los redacta el cerebro; sin contexto, nunca', () => {
    for (const motivo of ['pide_humano', 'especializado', 'queja', 'agenda_ia_sin_datos', null]) assert.equal(paraElCerebro(d({ motivo, escalar: motivo !== null }), true), true, String(motivo));
    assert.equal(paraElCerebro(d({}), false), false);
    assert.equal(paraElCerebro(d({ respuesta: null }), true), false);
    assert.equal(paraElCerebro(d({ consentimiento: 'aceptado' }), true), false);
  });
});
