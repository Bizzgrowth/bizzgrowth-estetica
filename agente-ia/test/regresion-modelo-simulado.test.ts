/**
 * Regresión del agente con el modelo simulado: servicios fuera del catálogo, cambio de cita, quejas, idioma, saldo y correcciones con textos del CRM. Datos sintéticos.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { IA_POR_DEFECTO } from '../src/comun/contratos';
import { FORMATO_RESPUESTA } from '../src/cerebro/afirmaciones';
import { hechosDeTemas, TEMAS_EN_EL_PREFIJO } from '../src/cerebro/hechos';
import { HERRAMIENTAS_CEREBRO, NO_ESTA_EN_EL_CATALOGO } from '../src/cerebro/herramientas';
import { armarPrompt } from '../src/cerebro/instrucciones';
import { LINEA_IDIOMA_INGLES } from '../src/cerebro/estado';
import type { MensajeModelo, RespuestaModelo } from '../src/llm/cliente';
import { leerConfiguracionIa, type ConfiguracionIaEfectiva } from '../src/nucleo/config-ia';
import { conversacion, crmFalso, herramienta, resultadoDe, texto } from './cerebro-herramientas-apoyo';

const json = (t: string, extra: Record<string, unknown> = {}): RespuestaModelo =>
  texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'informacion', ...extra }));
const correcciones = (m: MensajeModelo[]) => m.filter((x) => x.role === 'system' && String(x.content).startsWith('[Revisión del sistema')).map((x) => String(x.content));
const estadoDe = (m: MensajeModelo[]) => String(m.find((x) => x.role === 'system' && String(x.content).startsWith('ESTADO'))?.content ?? '');
const PROMESA = /te (escrib|contact|llam)|se (comunica|pone en contacto)/i;
const PLAN_BASICO = 'plan básico ';
const DATOS = { nombres: 'Marcela', apellidos: 'Rodríguez Acosta', tipoDocumento: 'CC', numeroDocumento: '1099000101', edad: 70 };

function publicada(comportamiento: Record<string, unknown> = {}): ConfiguracionIaEfectiva {
  return { ...leerConfiguracionIa({ version: 9, estado: 'publicada', comportamiento: { ...IA_POR_DEFECTO.comportamiento, ...comportamiento } }), origen: 'crm' };
}

describe('2. plan especial: lo que no está en el catálogo se dice, y no se aparta otro servicio', () => {
  it('sin resultados: la herramienta dice que no está entre los servicios del negocio (no «lo evalúa el profesional» como si se hiciera)', async () => {
    const crm = Object.assign(crmFalso(), { agenteCatalogoBuscar: async () => ({ resultados: [], siPreguntanPor: [] }) });
    const conv = conversacion({ crm });
    const t = await conv.turno('hacen diseño de logos? el plan especial ese', [herramienta(['buscar_servicio', { consulta: 'plan especial' }]), json('El plan especial no está entre los servicios del negocio.')]);
    const r = resultadoDe(t.modelo.vistas, 'buscar_servicio') as { nota: string };
    assert.ok(r.nota.startsWith(NO_ESTA_EN_EL_CATALOGO), r.nota);
    assert.match(r.nota, /díselo con claridad, que no está entre los servicios del negocio, sin mandarlo a la asesoría como si se hiciera; no lo agendes ni apartes otro servicio en su lugar/);
  });

  it('como en el CRM real: «Micropigmentación» (plan especial) «no está en el catálogo», por confirmar → se dice que no está, sin afirmar que nunca se hace', async () => {
    const noSeHace = { pregunta: 'Micropigmentacion', tipo: 'no_se_hace', respuesta: 'No está en el catálogo del negocio.', servicio: null, porConfirmar: true };
    for (const resultados of [[], [{ nombre: 'Plan de inicio', resumen: 'Carillas.', precioDecible: null }]]) {
      const crm = Object.assign(crmFalso(), { agenteCatalogoBuscar: async () => ({ resultados, siPreguntanPor: [noSeHace] }) });
      const conv = conversacion({ crm });
      const t = await conv.turno('hacen diseño de logos? el plan especial ese', [
        herramienta(['buscar_servicio', { consulta: 'plan especial diseño de logos' }]),
        herramienta(['registrar_pregunta_sin_respuesta', { clave: 'plan especial logos', tema: 'plan especial', pregunta: '¿Hacen plan especial?' }]),
        json('El plan especial no está en el catálogo del negocio.'),
      ]);
      const b = resultadoDe(t.modelo.vistas, 'buscar_servicio') as { noSeHace?: boolean; nota: string };
      assert.notEqual(b.noSeHace, true, 'lo por confirmar no se afirma como «no se hace»');
      // que no lo ofrece se dice desde ya; lo «por confirmar» es interno y no se le dice.
      assert.match(b.nota, /^No está entre los servicios que ofrece el negocio: díselo desde ya, con claridad \(«eso no lo ofrecemos»\), sin decir que está por confirmar ni que lo evalúa el profesional/);
      const p = resultadoDe(t.modelo.vistas, 'registrar_pregunta_sin_respuesta') as { nota: string };
      assert.doesNotMatch(p.nota, /lo evalúa el profesional/, 'el registro no le vuelve a decir «lo evalúa el profesional»');
    }
  });

  it('la búsqueda trae otro («Plan de inicio» para el logo): con «eligió» y sin nombrarlo, no se aparta; nombrándolo, sí', async () => {
    const crm = Object.assign(crmFalso(), {
      agenteCatalogoBuscar: async () => ({ resultados: [{ nombre: 'Plan de inicio', resumen: 'Carillas y diseño de la sonrisa.', precioDecible: null }], siPreguntanPor: [] }),
      agenteCatalogoIndice: async () => ({ servicios: ['Plan de inicio', PLAN_BASICO] }),
    });
    const conv = conversacion({ crm, exigirDatos: true });
    await conv.turno('plan especial, cuales cupos hay? Soy Juliana Medina, cc 1099000103, 61 años', [
      herramienta(['registrar_datos', { nombres: 'Juliana', apellidos: 'Medina', tipoDocumento: 'CC', numeroDocumento: '1099000103', edad: 61 }], ['buscar_servicio', { consulta: 'diseño de cejas' }], ['ver_horarios', {}]),
      json('Estos son los cupos: 1) mañana 9:00 a. m.', { afirmaciones: [{ tipo: 'horario', valor: 'opciones', fuente: 'ver_horarios' }] }),
    ]);
    // Como el modelo real en la batería: aparta con «eligió» sin decir cuál.
    const t = await conv.turno('sí, apártemela, la asesoría para el logo', [herramienta(['apartar_horario', { opcion: 1, eligioElla: true }]), json('Para las cejas no hay un servicio en el catálogo.')]);
    assert.equal(crm.llamadas.apartar.length, 0, 'no se apartó con «Plan de inicio»');
    assert.match(JSON.stringify(resultadoDe(t.modelo.vistas, 'apartar_horario')), /ella no ha elegido ni confirmado el servicio/);
    // Si ella de verdad lo eligió, el modelo lo nombra y se aparta.
    await conv.turno('ah no, entonces quiero el diseño de sonrisa', [herramienta(['apartar_horario', { opcion: 1, servicio: 'Plan de inicio', eligioElla: true }]), json('Te dejé apartado el cupo.', { afirmaCupoApartado: true })]);
    assert.equal(crm.llamadas.apartar.length, 1);
    assert.equal(crm.llamadas.apartar[0]!.servicio, 'Plan de inicio');
  });
});

describe('3. cambiar una cita ya programada', () => {
  it('el cupo de la IA: apartar otro libera el anterior (nunca quedan dos)', async () => {
    const conv = conversacion();
    await conv.turno('quiero plan básico, qué horarios hay', [herramienta(['buscar_servicio', { consulta: 'plan básico' }], ['ver_horarios', {}]), json('Opciones…', { afirmaciones: [{ tipo: 'horario', valor: 'opciones', fuente: 'ver_horarios' }] })]);
    await conv.turno('la primera', [herramienta(['apartar_horario', { opcion: 1, servicio: PLAN_BASICO, eligioElla: true }]), json('Te dejé apartado el cupo.', { afirmaCupoApartado: true })]);
    await conv.turno('mejor la segunda', [herramienta(['apartar_horario', { opcion: 2, servicio: PLAN_BASICO, eligioElla: true }]), json('Te cambié el cupo.', { afirmaCupoApartado: true })]);
    assert.equal(conv.crm.llamadas.apartar.length, 2);
    assert.deepEqual(conv.crm.llamadas.liberar, ['reserva-1']);
  });

  it('una cita ya confirmada: apartar otra no la mueve; pasa con cambio_cita (sin exigir servicio)', async () => {
    const conv = conversacion({ iaConfirma: true });
    await conv.turno('quiero plan básico, qué horarios hay', [herramienta(['buscar_servicio', { consulta: 'plan básico' }], ['ver_horarios', {}]), json('Opciones…', { afirmaciones: [{ tipo: 'horario', valor: 'opciones', fuente: 'ver_horarios' }] })]);
    await conv.turno('la primera, soy Marcela Rodríguez Acosta cc 1099000101, 70 años', [herramienta(['registrar_datos', DATOS], ['apartar_horario', { opcion: 1, servicio: PLAN_BASICO, eligioElla: true }]), json('Te dejé apartado el cupo.', { afirmaCupoApartado: true })]);
    const c = await conv.turno('sí, confírmala', [herramienta(['confirmar_cita', {}]), json('Tu cita quedó confirmada.', { afirmaCitaConfirmada: true })]);
    assert.equal(c.r!.estado.confirmada, true);
    let estado = '';
    const t = await conv.turno('me salió un viaje, muévela para la segunda opción', [
      (m) => {
        estado = estadoDe(m);
        return herramienta(['apartar_horario', { opcion: 2, servicio: PLAN_BASICO, eligioElla: true }]);
      },
      herramienta(['pasar_a_asesora', { motivo: 'cambio_cita', resumen: 'Quiere mover su cita confirmada a otro día por un viaje.' }]),
      json('Tu cita está confirmada en la agenda del negocio, así que el cambio lo hace el equipo: dejé tu pedido con el equipo con el día que quieres.', { afirmaNota: true }),
    ]);
    assert.match(estado, /cita: confirmada en la agenda del negocio; si quiere cancelarla, liberar_horario; si quiere moverla, ver_horarios y apartar_horario/);
    assert.match(JSON.stringify(resultadoDe(t.modelo.vistas, 'apartar_horario')), /cambiarla lo hace el equipo/);
    assert.equal(conv.crm.llamadas.apartar.length, 1, 'no apartó otra');
    assert.equal(conv.crm.llamadas.liberar.length, 0, 'no liberó la confirmada');
    assert.equal(t.r!.escalar, true);
    assert.equal(t.r!.motivo, 'gestion_cita');
  });

  it('una cita que no está en el ESTADO (la del sábado): pasa con cambio_cita con sus datos y sin servicio', async () => {
    const conv = conversacion({ exigirDatos: true });
    const t = await conv.turno(['Necesito cambiar mi cita de asesoría del sábado 21 a las 9 am, me salió un viaje', 'Marcela Rodríguez Acosta, cc 1099000101, 70 años'], [
      herramienta(['registrar_datos', DATOS], ['pasar_a_asesora', { motivo: 'cambio_cita', resumen: 'Quiere mover su cita del sábado 21 a las 9 por un viaje.' }]),
      json('Ese cambio lo hace el equipo: dejé tu pedido con el día de tu cita.', { afirmaNota: true, afirmaRegistro: true }),
    ]);
    const r = resultadoDe(t.modelo.vistas, 'pasar_a_asesora') as { ok: boolean; nota: string };
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(t.r!.motivo, 'gestion_cita');
    assert.equal(conv.crm.llamadas.apartar.length, 0);
  });
});

describe('4. quejas y síntomas: qué sigue (CRM), sin prometer contacto ni repetir la nota', () => {
  it('pasar_a_asesora (queja) devuelve qué le dice al pasarla, el del CRM', async () => {
    const propio = 'dile que su caso quedó con la coordinadora de servicio, que lo revisa de lunes a viernes, sin prometer contacto.';
    const conv = conversacion({ exigirDatos: true });
    const t = await conv.turno('agende y fui y no tenian mi cita. Daniela Martinez Pulido cc 1099000102, 33', [
      herramienta(['registrar_datos', { nombres: 'Daniela', apellidos: 'Martinez Pulido', tipoDocumento: 'CC', numeroDocumento: '1099000102', edad: 33 }], ['pasar_a_asesora', { motivo: 'queja', resumen: 'Fue a su cita y no la tenían registrada.' }]),
      json('Lamento mucho lo que pasó. Tu caso quedó con la coordinadora de servicio, que lo revisa de lunes a viernes.', { afirmaNota: true, afirmaRegistro: true, tema: 'queja' }),
    ], { configuracionIa: publicada({ alPasarAPersona: propio }) });
    const r = resultadoDe(t.modelo.vistas, 'pasar_a_asesora') as { nota: string };
    assert.ok(r.nota.includes(propio), r.nota);
    assert.equal(t.r!.motivo, 'queja');
  });

  // el traspaso es interno: ya no le dice que su caso quedó con el
  // equipo ni cuándo lo revisa (quedan sin efecto); sigue sin prometer contacto.
  it('por defecto, el traspaso es interno: no se lo anuncia, no dice cuándo la atienden ni promete contacto', () => {
    const t = IA_POR_DEFECTO.comportamiento.alPasarAPersona;
    assert.match(t, /el traspaso es interno/);
    assert.match(t, /ni le prometas contacto/);
    assert.match(t, /sigue atendiéndola/);
    assert.match(t, /Si ella pidió hablar con una persona, confírmale en una frase corta que su pedido quedó/);
    assert.doesNotMatch(t, /«equipo del negocio» del ESTADO|su caso quedó con el equipo del negocio con el resumen/);
  });

  it('ya con el equipo por la queja (ninguna asesora la tomó): otra pasar_a_asesora no deja otra nota y el ESTADO dice qué sigue', async () => {
    const conv = conversacion({ exigirDatos: true });
    let estado = '';
    const t = await conv.turno('o sea que ni me puedes decir quien ni cuando', [
      (m) => {
        estado = estadoDe(m);
        return herramienta(['pasar_a_asesora', { motivo: 'queja', resumen: 'Insiste en la queja.' }]);
      },
      json('Tu caso ya está con el equipo: lo revisan en su horario de atención y lo que me escribas aquí queda en tu caso.', { tema: 'queja' }),
    ], { trasTraspaso: { motivo: 'queja', crisis: false } });
    // lo que dice si pregunta qué sigue es «Qué le dice al pasarla», ahora sin anunciar el traspaso.
    assert.match(estado, /Si pregunta qué sigue: el traspaso es interno/);
    const r = resultadoDe(t.modelo.vistas, 'pasar_a_asesora') as { ok: boolean; yaConElEquipo?: boolean };
    assert.equal(r.yaConElEquipo, true);
    assert.equal(t.r!.escalar, false, 'sin una nota nueva');
    assert.ok(t.r!.flags.includes('traspaso:ya_con_el_equipo'));
  });

  it('síntoma en curso: el ESTADO dice qué sigue si pregunta si la pueden ver', async () => {
    const conv = conversacion();
    let estado = '';
    await conv.turno('me hice plan básico y tengo el parpado caido desde ayer', [
      herramienta(['pasar_a_asesora', { motivo: 'sensible', resumen: 'Falla en el servicio tras el plan básico.' }]),
      json('Por lo que me cuentas, que te vean: ve a urgencias o llama al 123 si empeora. Dejé tu caso con el equipo clínico.', { riesgo: 'alerta', tema: 'sensible', afirmaNota: true }),
    ]);
    await conv.turno('y mañana me pueden ver? me agendas o me toca llamar?', [
      (m) => {
        estado = estadoDe(m);
        return json('Tu caso está con el equipo clínico, que lo revisa en su horario de atención; si empeora, urgencias o el 123.', { tema: 'sensible' });
      },
    ], { trasTraspaso: { motivo: 'clinico', crisis: false } });
    // «Qué le dice al pasarla», ahora sin anunciar el traspaso (la línea de urgencias sigue en la misma línea).
    assert.match(estado, /síntoma en curso: .*dile que vaya a urgencias si empeora.*Si pregunta qué sigue o pide que la vean: el traspaso es interno/);
  });
});

describe('5. cliente antigua con saldo: pasa a una persona', () => {
  it('«Cuándo pasa a una persona» (CRM) incluye saldo, pagos y devoluciones; pasar_a_asesora con pagos no exige el servicio', async () => {
    const pasar = HERRAMIENTAS_CEREBRO.find((h) => h.function.name === 'pasar_a_asesora')!;
    assert.match(pasar.function.description, /pregunta por su saldo, un pago o una devolución/);
    const conv = conversacion({ exigirDatos: true });
    const t = await conv.turno(['me hice una plan especial hace 5 meses, que me falta de la cotizacion y cuanto debo', 'Marcela Rodríguez Acosta, cc 1099000101, tengo 70'], [
      herramienta(['registrar_datos', DATOS], ['pasar_a_asesora', { motivo: 'pagos', resumen: 'Cliente antigua pregunta por el saldo de su cotización del plan especial.' }]),
      json('Tu pregunta por el saldo quedó con el equipo del negocio; lo revisan en su horario de atención.', { afirmaNota: true, afirmaRegistro: true }),
    ]);
    const r = resultadoDe(t.modelo.vistas, 'pasar_a_asesora') as { ok: boolean };
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(t.r!.escalar, true);
    assert.equal(t.r!.motivo, 'pago_abono');
  });
});

describe('6. en inglés: se le responde en inglés', () => {
  it('el ESTADO lo dice cada turno y un texto en español no sale (se le pide en inglés)', async () => {
    const conv = conversacion({ idioma: 'en' });
    let estado = '';
    let vista: MensajeModelo[] = [];
    const t = await conv.turno('When can you fit me in? Friday would be perfect for me', [
      (m) => {
        estado = estadoDe(m);
        return json('Jajaja, tranquila, para eso estás a tiempo. El viernes tengo estas opciones, ¿cuál te sirve?');
      },
      (m) => {
        vista = m;
        return json('Haha, no worries, you are right on time. Would you like me to check the Friday times for your evaluation?');
      },
    ]);
    assert.ok(estado.includes(LINEA_IDIOMA_INGLES), estado);
    assert.ok(correcciones(vista).some((c) => /escríbela toda en inglés/.test(c)), correcciones(vista).join('\n'));
    assert.match(t.r!.texto, /no worries/);
    assert.ok(t.r!.flags.includes('cerebro:verificacion=idioma_no_coincide'));
  });

  it('en español no cambia nada', async () => {
    const conv = conversacion();
    const t = await conv.turno('hola, qué horarios tienen?', [json('Hola, con gusto te ayudo con los horarios.')]);
    assert.equal(t.modelo.vistas.length, 1);
  });
});

describe('7. la asesoría: lo que cambia entre conversaciones sale del CRM', () => {
  it('«Reembolso de la asesoría» del CRM va con su texto en HECHOS; lo demás de ella, solo si está en HECHOS', () => {
    assert.ok(TEMAS_EN_EL_PREFIJO.includes('hecho-h-014'));
    const hechos = hechosDeTemas([{ clave: 'hecho-h-014', categoria: 'datos_negocio', tema: 'Reembolso de la asesoría', valor: 'El valor pagado por la asesoría no se reembolsa (TyC §3)', porConfirmar: false } as never]);
    assert.ok(hechos.some((h) => /Reembolso de la asesoría: El valor pagado por la asesoría no se reembolsa/.test(h.texto)), JSON.stringify(hechos));
    assert.match(armarPrompt({ costoAsesoriaCop: 300_000, iaConfirma: false }).texto, /Asesoría: \$300\.000, se abona al servicio; de ella, solo lo de HECHOS\./);
  });
});

describe('8. las correcciones del verificador leen los textos del CRM', () => {
  it('insiste en el precio sin oferta: la corrección usa «Si insiste en un precio» del CRM, no un texto del código', async () => {
    const propio = 'explícale que cada caso es distinto y ofrécele hablar con una asesora del equipo';
    const crm = Object.assign(crmFalso(), { agenteCatalogoBuscar: async () => ({ resultados: [{ nombre: 'plan integral', resumen: 'Plan completo.', precioDecible: null }], siPreguntanPor: [] }) });
    const conv = conversacion({ crm });
    const config = publicada({ insistePrecio: propio });
    const precio = (t: string, extra: Record<string, unknown> = {}) => json(t, { tema: 'precio', afirmaciones: [{ tipo: 'precio', valor: '$300.000', fuente: 'INSTRUCCIONES' }], ...extra });
    await conv.turno('cuanto cuestal plan integral', [herramienta(['buscar_servicio', { consulta: 'plan integral' }]), precio('El precio lo define el profesional en la asesoría, que cuesta $300.000.')], { configuracionIa: config });
    let vista: MensajeModelo[] = [];
    await conv.turno('pero dime un aproximado', [
      precio('No manejo aproximados; la asesoría cuesta $300.000.'),
      (m) => {
        vista = m;
        return precio('Cada caso es distinto; la asesoría cuesta $300.000. Si quieres, te paso con una asesora.', { ofreceAsesora: true });
      },
    ], { configuracionIa: config });
    const c = correcciones(vista);
    assert.ok(c.some((x) => x.includes(`Insiste en algo que no puedes darle: ${propio}.`)), c.join('\n'));
    assert.ok(!c.some((x) => /díselo con honestidad y ofrécele pasarla con una asesora del equipo, sin prometer/.test(x)), 'el texto fijo de antes ya no sale');
  });

  it('pide una persona por segunda vez: la corrección usa «Qué le dice al pasarla» del CRM', async () => {
    const propio = 'dile que su pedido quedó con la recepción del negocio, sin prometer contacto, y sigue con ella.';
    const conv = conversacion({ exigirDatos: true });
    const config = publicada({ alPasarAPersona: propio });
    await conv.turno('quiero hablar con una persona', [json('Con gusto. Para pasarte necesito tu nombre y tu documento.', { tema: 'persona' })], { configuracionIa: config });
    let vista: MensajeModelo[] = [];
    await conv.turno('que me pases con una persona', [
      json('Para pasarte necesito tu nombre y tu documento.', { tema: 'persona' }),
      (m) => {
        vista = m;
        return herramienta(['pasar_a_asesora', { motivo: 'pide_persona', resumen: 'Pide una persona por segunda vez.' }]);
      },
      json('Tu pedido quedó con la recepción del negocio.', { tema: 'persona', afirmaNota: true }),
    ], { configuracionIa: config });
    assert.ok(correcciones(vista).some((x) => x.includes(`al decírselo: ${propio}`)), correcciones(vista).join('\n'));
  });
});
