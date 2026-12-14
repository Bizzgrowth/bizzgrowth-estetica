/**
 * arreglos del simulador sobre d8b2fbb6, por comportamiento y con modelos falsos:
 *  4. cancelar: liberar_horario contra el CRM; decir «quedó cancelado» sin liberarlo no sale.
 *  5. el revisor: el calendario de 7 días y la asesoría como fuente; sin un problema que rechace, la respuesta sale.
 *  6. un día de atención que no coincide con el calendario (el martes 17 «festivo») no sale.
 *  3. una salida cortada o sin el JSON se reintenta antes del respaldo, y el respaldo de cupos va en su idioma.
 *  8. un síntoma suyo: no se le aparta una asesoría pagada (el cupo se libera) y pasa al área especializada.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { PuertoRevisor } from '../src/cerebro/cerebro';
import type { MensajeModelo } from '../src/llm/cliente';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { revisorParaElCerebro } from '../src/revisor/cerebro';
import { AHORA, conversacion, crmFalso, herramienta, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const fin = (t: string, extra: Record<string, unknown> = {}) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'agenda', abuso: 'ninguno', ...extra }));
const HORARIOS = { afirmaciones: [{ tipo: 'horario', valor: 'opciones', fuente: 'ver_horarios' }] };
const ultimo = (m: readonly MensajeModelo[]) => String(m.at(-1)?.content ?? '');

async function conCupoApartado(crm = crmFalso()) {
  const conv = conversacion({ crm });
  await conv.turno('quiero una asesoría de plan premium', [herramienta(['buscar_servicio', { consulta: 'plan premium' }], ['ver_horarios', {}]), fin('Estos son los espacios 🌸', HORARIOS)]);
  await conv.turno('el primero', [herramienta(['apartar_horario', { opcion: 1, eligioElla: true }]), fin('Te dejé apartado el cupo.', { afirmaCupoApartado: true })]);
  assert.equal(crm.llamadas.apartar.length, 1);
  return { conv, crm };
}

describe('simulador · 4. cancelar un cupo', () => {
  it('liberar_horario libera la reserva en el CRM y entonces puede decir que quedó cancelado', async () => {
    const { conv, crm } = await conCupoApartado();
    const { r } = await conv.turno('mejor cancélalo, no puedo ir', [herramienta(['liberar_horario', {}]), fin('Listo, liberé tu cupo 🌸 Cuando quieras, buscamos otro.', { afirmaLiberado: true })]);
    assert.deepEqual(crm.llamadas.liberar, ['reserva-1']);
    assert.match(r!.texto, /liberé tu cupo/);
  });

  it('decir que lo canceló sin liberarlo no sale: se le pide usar la herramienta', async () => {
    const { conv, crm } = await conCupoApartado();
    let correccion = '';
    const { r } = await conv.turno('cancélalo por favor', [
      fin('Listo, cancelé tu cupo del jueves.', { afirmaLiberado: true }),
      (m) => {
        correccion = ultimo(m);
        return herramienta(['liberar_horario', {}]);
      },
      fin('Listo, ya quedó liberado tu cupo 🌸', { afirmaLiberado: true }),
    ]);
    assert.match(correccion, /no se liberó/);
    assert.deepEqual(crm.llamadas.liberar, ['reserva-1']);
    assert.match(r!.texto, /quedó liberado/);
  });

  it('sin cupo apartado, la herramienta lo dice y no libera nada', async () => {
    const crm = crmFalso();
    const conv = conversacion({ crm });
    let resultado = '';
    await conv.turno('cancela mi cita', [
      herramienta(['liberar_horario', {}]),
      (m) => {
        resultado = ultimo(m);
        return fin('No tienes ningún cupo apartado por aquí 🌸 ¿Te ayudo con algo más?');
      },
    ]);
    assert.match(resultado, /no tiene ningún cupo apartado/);
    assert.equal(crm.llamadas.liberar.length, 0);
  });
});

describe('simulador · 6. los días de atención, contra el calendario', () => {
  it('«el martes 17 no atendemos» (sí se atiende) no sale; el domingo 15 sin atención, sí', async () => {
    const conv = conversacion();
    let correccion = '';
    const { r } = await conv.turno('¿atienden el martes y el domingo?', [
      fin('El martes 17 no atendemos por ser festivo, ni el domingo.', { tema: 'informacion', dias: [{ fecha: '2026-11-17', atiende: false }, { fecha: '2026-11-15', atiende: false }] }),
      (m) => {
        correccion = ultimo(m);
        return fin('El martes 17 sí atendemos 🌸 El domingo 15 no.', { tema: 'informacion', dias: [{ fecha: '2026-11-17', atiende: true }, { fecha: '2026-11-15', atiende: false }] });
      },
    ]);
    assert.match(correccion, /2026-11-17 no se atiende, pero el calendario dice otra cosa/);
    assert.match(r!.texto, /martes 17 sí atendemos/);
  });
});

describe('simulador · 8. síntoma suyo: área especializada, no una asesoría pagada', () => {
  it('si apartó en el turno del síntoma, el cupo se libera, reescribe y la conversación pasa al área especializada', async () => {
    const crm = crmFalso();
    const conv = conversacion({ crm });
    await conv.turno('hola, quiero una asesoría', [herramienta(['buscar_servicio', { consulta: 'plan premium' }], ['ver_horarios', {}]), fin('Estos son los espacios 🌸', HORARIOS)]);
    let correccion = '';
    const { r } = await conv.turno('me puse plan premium hace 5 días y tengo el párpado caído, ¿me agendas el primero?', [
      herramienta(['apartar_horario', { opcion: 1, eligioElla: true }]),
      fin('Te dejé apartado el cupo para que te revisen.', { afirmaCupoApartado: true, riesgo: 'alerta', tema: 'sensible' }),
      (m) => {
        correccion = ultimo(m);
        return fin('Lamento lo que te pasa 🌸 Esto lo debe ver el área especializada: ya les dejé tu caso. Si empeora o se te dificulta ver, ve a urgencias.', { riesgo: 'alerta', tema: 'sensible' });
      },
    ]);
    assert.match(correccion, /no se le agenda una asesoría pagada/);
    assert.deepEqual(crm.llamadas.liberar, ['reserva-1']);
    assert.equal(r!.escalar, true);
    assert.equal(r!.motivo, 'especializado');
    // El turno siguiente tampoco le aparta una asesoría.
    let bloqueo = '';
    await conv.turno('bueno, ¿entonces me agendas igual el primero?', [
      herramienta(['apartar_horario', { opcion: 1, eligioElla: true }]),
      (m) => {
        bloqueo = ultimo(m);
        return fin('Por lo que me cuentas, esto lo revisa el área especializada 🌸 Sigo aquí contigo.', { tema: 'sensible' });
      },
    ]);
    assert.match(bloqueo, /no se le aparta una asesoría/);
    assert.equal(crm.llamadas.apartar.length, 1);
  });
});

describe('simulador · 5. el revisor', () => {
  it('recibe el calendario de 7 días con lo que se atiende y la asesoría de la configuración', async () => {
    let material: Parameters<PuertoRevisor['revisar']>[0] | null = null;
    const revisor: PuertoRevisor = {
      async revisar(m) {
        material = m;
        return { ok: true };
      },
    };
    const conv = conversacion({ revisor });
    await conv.turno('me quiero quejar, nadie me respondió ayer', [fin('Lamento mucho lo que pasó 🌸 Cuéntame qué necesitas y lo resolvemos.', { tema: 'queja' })]);
    assert.ok(material, 'el turno de queja va al revisor');
    const h = (material as unknown as { hechosDelSistema: { calendario: string; asesoria: string | null } }).hechosDelSistema;
    assert.match(h.calendario, /martes 17 de noviembre: atiende/);
    assert.match(h.calendario, /no atiende \(festivo\)/);
    assert.match(h.asesoria ?? '', /300\.000/);
  });

  it('«ok: false» sin un problema de los que rechazan («no hay problema») deja salir la respuesta', async () => {
    const modelo = {
      async completar() {
        return { mensaje: { role: 'assistant' as const, content: '{"ok": false, "problemas": [], "correcciones": ["Es correcto, no hay problema."]}' }, finishReason: 'stop', tokensEntrada: 1, tokensSalida: 1 };
      },
    };
    const conv = conversacion({ revisor: revisorParaElCerebro(modelo as never) });
    const { r } = await conv.turno('me quiero quejar, nadie me respondió', [fin('Lamento mucho lo que pasó 🌸 ¿Me cuentas qué necesitas?', { tema: 'queja' })]);
    assert.match(r!.texto, /Lamento mucho lo que pasó/);
    assert.ok(!r!.flags.includes('cerebro:revisor=rechazo'), r!.flags.join(','));
  });
});

describe('simulador · 3. salida sin el JSON', () => {
  it('cortada dos veces: se reintenta entera pidiendo el formato, y sale la respuesta del modelo (no el texto fijo)', async () => {
    const conv = conversacion();
    let correccion = '';
    const { r } = await conv.turno('¿dónde quedan?', [
      // Cortada; el pedido de solo el JSON la repite cortada (el guion repite la última ante ese aviso).
      texto('{"texto": "Estamos en la calle', 'length'),
      (m) => {
        correccion = ultimo(m);
        return fin('Estamos en la ciudad del negocio 🌸 ¿Te ayudo con algo más?', { tema: 'informacion' });
      },
    ]);
    assert.match(correccion, /se cortó o no llegó como el JSON/);
    assert.match(r!.texto, /Estamos en la ciudad del negocio/);
    assert.ok(!r!.flags.some((f) => f.startsWith('cerebro:segura=')), r!.flags.join(','));
  });

  it('si aun así no hay respuesta, el respaldo con los cupos va en el idioma de la conversación', async () => {
    const conv = conversacion({ idioma: 'en' });
    const cortada = () => texto('{"texto": "These are', 'length');
    const { r } = await conv.turno('I want to book an assessment, what times do you have?', [cortada(), cortada()]);
    assert.match(r!.texto, /These are the next available times/, r!.texto);
    assert.doesNotMatch(r!.texto, /lunes|martes|miércoles|jueves|viernes|sábado|a\. m\.|p\. m\./);
  });
});


describe('simulador · 2. una queja no es una cita', () => {
  it('con nombre, documento y edad, la queja pasa a una persona sin pedir el servicio; una cita sí lo exige', async () => {
    const conv = conversacion({ exigirDatos: true });
    await conv.turno('soy Laura Gómez, cc 52323819, 34 años', [herramienta(['registrar_datos', { nombres: 'Laura', apellidos: 'Gómez', tipoDocumento: 'CC', numeroDocumento: '52323819', edad: 34 }]), fin('Gracias, Laura.', { tema: 'queja' })]);
    let resultado = '';
    const { r } = await conv.turno('quiero poner una queja, me atendieron muy mal ayer, quiero hablar con alguien', [
      herramienta(['pasar_a_asesora', { motivo: 'queja', resumen: 'queja por la atención de ayer' }]),
      (m) => {
        resultado = ultimo(m);
        return fin('Lamento mucho lo que pasó 🌸 Pasé tu queja al equipo y sigo aquí contigo.', { tema: 'queja' });
      },
    ]);
    assert.doesNotMatch(resultado, /faltan datos/);
    assert.equal(r!.escalar, true);
    let otra = '';
    await conv.turno('y también quiero que me agenden', [
      herramienta(['pasar_a_asesora', { motivo: 'agenda', resumen: 'quiere agendar', eligioElla: true }]),
      (m) => {
        otra = ultimo(m);
        return fin('¿Qué servicio te interesa?', { tema: 'agenda' });
      },
    ]);
    assert.match(otra, /"faltan":\["servicio"\]/);
  });
});

describe('pide una persona (punto 3 iii: pasa ya; antes pedía los datos una vez)', () => {
  it('pasa en el mismo turno, sin exigir los datos (lo que falta va en la nota para el equipo)', async () => {
    const conv = conversacion({ exigirDatos: true });
    let primero = '';
    const { r } = await conv.turno('quiero hablar con una persona', [
      herramienta(['pasar_a_asesora', { motivo: 'pide_persona', resumen: 'pide una persona' }]),
      (m) => {
        primero = ultimo(m);
        return fin('¡Listo! Tu pedido de hablar con una persona del equipo quedó registrado 🌸', { tema: 'persona' });
      },
    ]);
    assert.doesNotMatch(primero, /faltan datos para pasar a una persona/);
    assert.match(primero, /"ok":true/);
    assert.equal(r!.escalar, true);
  });

  it('dos llamadas en el mismo mensaje: una sola nota, sin pedirle los datos', async () => {
    const conv = conversacion({ exigirDatos: true });
    const vistos: string[] = [];
    const { r } = await conv.turno('quiero hablar con una persona', [
      herramienta(['pasar_a_asesora', { motivo: 'pide_persona', resumen: 'pide una persona' }]),
      (m) => (vistos.push(ultimo(m)), herramienta(['pasar_a_asesora', { motivo: 'pide_persona', resumen: 'otra vez' }])),
      (m) => (vistos.push(ultimo(m)), fin('¡Listo! Tu pedido de hablar con una persona del equipo quedó registrado 🌸', { tema: 'persona' })),
    ]);
    assert.ok(vistos.every((v) => !/faltan datos para pasar/.test(v)), vistos.join(' | '));
    assert.equal(r!.escalar, true);
  });
});
