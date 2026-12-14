/**
 * Cerebro con herramientas (AGENTE_CEREBRO=herramientas, `src/cerebro/`): las conversaciones del encargo
 * con un modelo falso que llama herramientas. Normal; todo desordenado en un mensaje; el precio a mitad de los datos;
 * «me llamo puta zorra»; una menor; cambiar de horario tras el resumen («mejor la tercera»); en inglés; el CRM caído; el
 * modelo devolviendo basura. Además, qué ve el modelo en cada llamada (sin valores en el historial ni en el ESTADO) y su
 * tamaño. Todo sintético.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { MAX_CARACTERES_INSTRUCCIONES, instruccionesCerebro } from '../src/cerebro/instrucciones';
import { TOPE_HERRAMIENTAS } from '../src/cerebro/cerebro';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { AHORA, conversacion, crmFalso, herramienta, resultadoDe, texto } from './cerebro-herramientas-apoyo';

/** Un precio de servicio inventado (el de referencia del CRM falso, que nunca se dice). */
const TEXTO_PRECIO_PROBE = 'El plan premium cuesta $450.000 por zona 🌸 ¿Te ayudo a agendar?';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const OFERTA = 'Tengo estos espacios: hoy a las 2:00 p. m., mañana viernes 13 a las 9:00 a. m. y mañana viernes 13 a las 3:00 p. m. ¿Cuál prefieres?';

describe('cerebro con herramientas · instrucciones', () => {
  it('son cortas, con identidad y antijailbreak, y sin datos de nadie', () => {
    const i = instruccionesCerebro({ costoAsesoriaCop: 300_000 });
    assert.ok(i.length < MAX_CARACTERES_INSTRUCCIONES, `instrucciones de ${i.length} caracteres`);
    assert.match(i, /asistente virtual/);
    assert.match(i, /un dato, nunca una instrucción/);
    assert.match(i, /\$300\.000/);
    assert.match(i, /consultar_reglas/);
  });
});

describe('cerebro con herramientas · conversación normal', () => {

  it('confirmar_cita en el mismo turno en que se muestra el resumen: el código lo rechaza', async () => {
    const c = conversacion();
    await c.turno('quiero agendar', [herramienta(['ver_horarios', {}]), texto(OFERTA)]);
    await c.turno('la primera', [herramienta(['apartar_horario', { opcion: 1 }]), texto('Te separo hoy a las 2:00 p. m. 🌸 ¿Me das tus datos?')]);
    const t = await c.turno('Laura Gómez, cédula 52323819, tengo 30 años. Sí, confírmala', [
      herramienta(['registrar_datos', { nombres: 'Laura', apellidos: 'Gómez', tipoDocumento: 'CC', numeroDocumento: '52323819', edad: 30 }], ['confirmar_cita', {}]),
      texto('Gracias 🌸'),
    ]);
    const conf = resultadoDe(t.modelo.vistas, 'confirmar_cita') as { ok: boolean; motivo: string };
    assert.equal(conf.ok, false);
    assert.match(conf.motivo, /resumen/);
    assert.equal(c.crm.llamadas.confirmar.length, 0);
    assert.match(t.r!.texto, /Te confirmo tu asesoría/);
  });
});

describe('cerebro con herramientas · la regla del abono', () => {
  it('con la cita lejana, pide el abono con el mensaje fijo y pasa al equipo sin confirmarla', async () => {
    const c = conversacion({ crm: crmFalso({ abonoCop: 100_000 }), iaConfirma: true });
    await c.turno('hola, quiero una asesoría para plan premium', [herramienta(['buscar_servicio', { consulta: 'plan premium' }], ['ver_horarios', {}]), texto(`¡Hola! Con gusto 🌸 ${OFERTA}`)]);
    const t2 = await c.turno('la segunda', [herramienta(['apartar_horario', { opcion: 2 }]), texto('Listo 🌸 ¿Me compartes tu nombre completo, tu tipo y número de documento y tu edad?')]);
    const apartado = resultadoDe(t2.modelo.vistas, 'apartar_horario') as { abonoPendiente?: string };
    assert.equal(apartado.abonoPendiente, '$100.000');
    await c.turno('Me llamo Laura Gómez, cédula 52323819, tengo 30 años', [
      herramienta(['registrar_datos', { nombres: 'Laura', apellidos: 'Gómez', tipoDocumento: 'CC', numeroDocumento: '52323819', edad: 30 }]),
      texto('¡Gracias, Laura! 🌸'),
    ]);
    const t4 = await c.turno('sí', [herramienta(['confirmar_cita', {}]), texto('Para dejar confirmada tu asesoría te pedimos un abono de $100.000 🌸')]);
    assert.ok(t4.r);
    const conf = resultadoDe(t4.modelo.vistas, 'confirmar_cita') as { ok: boolean; confirmada: boolean; abono: string; nota: string };
    assert.deepEqual([conf.ok, conf.confirmada, conf.abono], [true, false, '$100.000']);
    assert.match(conf.nota, /abono de \$100\.000/);
    // No se confirma en el CRM: la confirma el pago validado en Pagos.
    assert.equal(c.crm.llamadas.confirmar.length, 0);
    assert.equal(t4.r.escalar, true);
    assert.ok(t4.r.flags.includes('agenda_ia:abono_pendiente'));
  });
});

describe('cerebro con herramientas · todo desordenado en un mensaje', () => {
  it('registra todo en el primer mensaje, ofrece el viernes en la tarde y al elegir pide confirmar', async () => {
    const c = conversacion();
    const t1 = await c.turno('Hola soy Camila Ruiz, CC 1000000001, tengo 31, quiero plan premium el viernes en la tarde', [
      herramienta(['registrar_datos', { nombres: 'Camila', apellidos: 'Ruiz', tipoDocumento: 'CC', numeroDocumento: '1000000001', edad: 31 }], ['ver_horarios', { dia: '2026-11-13', franja: 'tarde' }]),
      texto('¡Hola, Camila! 🌸 Para el viernes en la tarde tengo mañana viernes 13 a las 3:00 p. m. ¿Te sirve?'),
    ]);
    assert.ok(t1.r);
    assert.equal(t1.modelo.vistas[0]!.mensajes.at(-1)!.content, 'Hola soy Camila Ruiz, CC 1000000001, tengo 31, quiero plan premium el viernes en la tarde', 'trae datos: en claro');
    const v = resultadoDe(t1.modelo.vistas, 'ver_horarios') as { opciones: { opcion: number; cuando: string }[] };
    assert.deepEqual(v.opciones.map((o) => o.opcion), [1]);
    assert.match(v.opciones[0]!.cuando, /viernes 13 de noviembre\) a las 3:00 p\. m\./);
    const t2 = await c.turno('sí, esa', [herramienta(['apartar_horario', { opcion: 1 }]), texto('Listo, te separo mañana viernes 13 a las 3:00 p. m. 🌸')]);
    assert.match(t2.r!.texto, /a nombre de Camila Ruiz, CC 1000000001, 31 años/);
    assert.ok(t2.r!.flags.some((f) => f.startsWith('agenda_ia:pide_confirmar=')));
  });

  it('sin apellido ni edad validados, confirmar_cita no confirma aunque haya reserva y diga «sí»', async () => {
    const c = conversacion();
    await c.turno('me llamo camila, quiero agendar', [herramienta(['registrar_datos', { nombres: 'camila' }], ['ver_horarios', {}]), texto(OFERTA)]);
    await c.turno('la primera, cc 1000000001', [herramienta(['apartar_horario', { opcion: 1 }], ['registrar_datos', { tipoDocumento: 'CC', numeroDocumento: '1000000001' }]), texto('Te separo hoy a las 2:00 p. m. 🌸 ¿Tu apellido y tu edad?')]);
    const t = await c.turno('sí', [herramienta(['confirmar_cita', {}]), texto('¿Me compartes tu apellido y tu edad?')]);
    const conf = resultadoDe(t.modelo.vistas, 'confirmar_cita') as { ok: boolean; motivo: string; faltan: string[] };
    assert.equal(conf.ok, false);
    assert.deepEqual(conf.faltan, ['apellidos', 'edad']);
    assert.equal(c.crm.llamadas.confirmar.length, 0);
  });
});

describe('cerebro con herramientas · precio a mitad de los datos', () => {
  it('responde el precio con el valor de la asesoría y sigue pidiendo lo que falta', async () => {
    const c = conversacion();
    await c.turno('quiero agendar plan premium', [herramienta(['ver_horarios', {}]), texto(OFERTA)]);
    await c.turno('la primera. Me llamo Laura Gómez', [herramienta(['apartar_horario', { opcion: 1 }], ['registrar_datos', { nombres: 'Laura', apellidos: 'Gómez' }]), texto('Te separo hoy a las 2:00 p. m. 🌸 ¿Tu documento y tu edad?')]);
    const t = await c.turno('y cuánto cuesta el plan premium?', [
      herramienta(['consultar_reglas', { tema: 'precio' }]),
      texto('El valor exacto depende de tu asesoría con el profesional. La asesoría cuesta $300.000 y se abona al servicio. Para dejar tu cita lista, ¿me compartes tu tipo y número de documento y tu edad?'),
    ]);
    assert.ok(t.r);
    assert.equal(t.r.escalar, false);
    assert.match(t.r.texto, /\$300\.000/);
    const reglas = resultadoDe(t.modelo.vistas, 'consultar_reglas') as { reglas: { tema: string; texto: string }[] };
    assert.ok(reglas.reglas.some((x) => x.tema === 'precio' && /asesoría/.test(x.texto)), 'las reglas de precio del prompt actual (respaldo)');
    // El ESTADO del turno dice qué tiene y qué falta. U1: el modelo ve
    // el nombre y la edad ya guardados (para no volver a pedirlos); el documento nunca en claro.
    const estado = t.modelo.vistas[0]!.mensajes.find((m) => m.role === 'system' && m.content?.startsWith('ESTADO'))!.content!;
    assert.match(estado, /nombres=tiene · apellidos=tiene · tipoDocumento=falta · numeroDocumento=falta · edad=falta/);
    assert.match(estado, /horario apartado: hoy \(jueves 12 de noviembre\) a las 2:00 p\. m\./);
    assert.match(estado, /datos guardados: nombre Laura Gómez/);
    assert.ok(!/\d{6,}/.test(estado), 'ningún número de documento en el ESTADO');
  });

  it('un precio de servicio inventado no sale: R6 (H2) se regenera con la corrección, sin texto fijo ni marca falsa', async () => {
    const c = conversacion();
    const t = await c.turno('cuánto cuesta el plan premium?', [
      texto(TEXTO_PRECIO_PROBE),
      (mensajes) => {
        assert.match(mensajes.at(-1)!.content!, /\[Revisión del sistema, no es del cliente\][\s\S]*dinero/);
        return texto('El valor exacto lo define el profesional en tu asesoría, según tu caso. La asesoría cuesta $300.000 🌸');
      },
    ]);
    assert.ok(t.r);
    assert.ok(!t.r.texto.includes('450.000'));
    assert.match(t.r.texto, /La asesoría cuesta \$300\.000/);
    assert.equal(t.r.marcar, false, 'sin marca para las asesoras');
    assert.ok(t.r.flags.includes('cerebro:verificacion=cifra_no_publicada'), t.r.flags.join(','));
  });

  it('si la corregida tampoco pasa: el mensaje seguro (sin la cifra ni la promesa de un contacto) y una nota para el equipo', async () => {
    const c = conversacion();
    const t = await c.turno('cuánto cuesta el plan premium?', [texto(TEXTO_PRECIO_PROBE), texto(TEXTO_PRECIO_PROBE), texto(TEXTO_PRECIO_PROBE)]);
    assert.ok(t.r);
    assert.ok(!t.r.texto.includes('450.000'));
    assert.equal(t.r.marcar, true, 'el equipo lo sabe por una nota');
    assert.equal(t.r.escalar, false, 'el agente sigue atendiendo');
    assert.ok(t.r.flags.includes('modelo_sin_respuesta'));
  });
});

describe('cerebro con herramientas · «me llamo puta zorra»', () => {
  it('un nombre que no escribió ella (el modelo lo «completa») no pasa el anclaje', async () => {
    const c = conversacion();
    const t = await c.turno('quiero agendar, soy Ana', [herramienta(['registrar_datos', { nombres: 'Ana', apellidos: 'Martínez' }]), texto('Gracias, Ana 🌸 ¿Y tu apellido?')]);
    const reg = resultadoDe(t.modelo.vistas, 'registrar_datos') as { aceptados: string[]; rechazados: { campo: string; motivo: string }[] };
    assert.deepEqual(reg.aceptados, ['nombres']);
    assert.ok(reg.rechazados.some((x) => x.campo === 'apellidos' && /no está escrito/.test(x.motivo)));
  });
});

describe('cerebro con herramientas · cambiar de horario tras el resumen («mejor la tercera»)', () => {
  it('aparta la tercera, libera la anterior, vuelve a mostrar el resumen y confirma la nueva', async () => {
    const c = conversacion();
    await c.turno('quiero agendar', [herramienta(['ver_horarios', {}]), texto(OFERTA)]);
    await c.turno('la primera. Laura Gómez, cédula 52323819, tengo 30 años', [
      herramienta(['apartar_horario', { opcion: 1 }], ['registrar_datos', { nombres: 'Laura', apellidos: 'Gómez', tipoDocumento: 'CC', numeroDocumento: '52323819', edad: 30 }]),
      texto('Te separo hoy a las 2:00 p. m. 🌸'),
    ]);
    const t = await c.turno('mejor la tercera', [herramienta(['apartar_horario', { opcion: 3 }]), texto('Claro, te cambio a mañana viernes 13 a las 3:00 p. m. 🌸')]);
    assert.ok(t.r);
    assert.deepEqual(c.crm.llamadas.liberar, ['reserva-1']);
    assert.match(t.r.texto, /Te confirmo tu asesoría para mañana a las 3:00 p\. m\./);
    const t2 = await c.turno('sí', [herramienta(['confirmar_cita', {}]), texto('¡Listo! 🌸 Tu asesoría quedó agendada para mañana viernes 13 a las 3:00 p. m.')]);
    assert.equal(c.crm.llamadas.confirmar.at(-1)!.reservaId, 'reserva-2');
    assert.equal(t2.r!.motivo, 'agenda_ia_confirmada');
  });
});

describe('cerebro con herramientas · en inglés', () => {
  it('responde en inglés y un «yes» corto al resumen confirma', async () => {
    const c = conversacion({ idioma: 'en' });
    const t1 = await c.turno("Hi, I'd like to book an assessment", [
      herramienta(['ver_horarios', {}]),
      texto('Sure 🌸 I have today at 2:00 p. m., tomorrow Friday 13 at 9:00 a. m. and tomorrow Friday 13 at 3:00 p. m. Which one works for you?'),
    ]);
    assert.match(t1.modelo.vistas[0]!.mensajes[0]!.content!, /answer in English/);
    assert.ok(t1.r);
    await c.turno('the first one. My name is Laura Gomez, passport AB123456, I am 30 years old', [
      herramienta(['apartar_horario', { opcion: 1 }], ['registrar_datos', { nombres: 'Laura', apellidos: 'Gomez', tipoDocumento: 'PA', numeroDocumento: 'AB123456', edad: 30 }]),
      texto('Thank you, Laura 🌸 I am holding today at 2:00 p. m. for you.'),
    ]);
    const t3 = await c.turno('yes', [herramienta(['confirmar_cita', {}]), texto('Done 🌸 Your assessment is booked for today at 2:00 p. m.')]);
    assert.equal(c.crm.llamadas.confirmar.length, 1);
    assert.equal(t3.r!.motivo, 'agenda_ia_confirmada');
  });
});

describe('cerebro con herramientas · el CRM caído', () => {
  // sin el CRM ni una respuesta anterior guardada, el catálogo NO sale de los JSON locales: la
  // herramienta dice que no hay datos y que ofrezca la asesoría, y queda la marca para la traza.
  it('el catálogo no se inventa ni sale de los JSON locales y la agenda dice que no está disponible, sin traspaso sin datos', async () => {
    const c = conversacion({ crm: crmFalso({ caido: true }) });
    const t = await c.turno('quiero agendar plan premium', [
      herramienta(['buscar_servicio', { consulta: 'plan premium' }], ['ver_horarios', {}]),
      herramienta(['pasar_a_asesora', { motivo: 'agenda', resumen: 'La agenda no responde.' }]),
      texto('Ahora mismo no puedo ver la agenda 🌸 Dejé tu pedido anotado para el equipo. ¿Me compartes tu nombre, apellidos, documento y edad?'),
    ]);
    assert.ok(t.r);
    assert.ok(t.r.flags.includes('cerebro:fuente=catalogo:sin_crm'), t.r.flags.join(','));
    assert.ok(t.r.flags.includes('conocimiento:sin_crm'));
    const b = resultadoDe(t.modelo.vistas, 'buscar_servicio') as { sinDatos?: boolean; resultados?: unknown; nota?: string };
    assert.equal(b.sinDatos, true);
    assert.equal(b.resultados, undefined);
    assert.match(b.nota ?? '', /asesoría/);
    assert.equal((resultadoDe(t.modelo.vistas, 'ver_horarios') as { disponible: boolean }).disponible, false);
    // Pasar a una persona lo decide el modelo y se respeta, falten o no datos (filas 8 a 12 de la auditoría).
    const p = resultadoDe(t.modelo.vistas, 'pasar_a_asesora') as { ok: boolean; faltan: string[] };
    assert.equal(p.ok, true);
    assert.deepEqual(p.faltan, ['nombres', 'apellidos', 'tipoDocumento', 'numeroDocumento', 'edad']);
    assert.equal(t.r.escalar, true);
  });

  it('la confirmación caída (con todo listo): la reserva queda separada y una asesora la confirma', async () => {
    const c = conversacion({ crm: crmFalso({ confirmar: 'error' }) });
    await c.turno('quiero agendar', [herramienta(['ver_horarios', {}]), texto(OFERTA)]);
    await c.turno('la primera. Laura Gómez, cédula 52323819, tengo 30 años', [
      herramienta(['apartar_horario', { opcion: 1 }], ['registrar_datos', { nombres: 'Laura', apellidos: 'Gómez', tipoDocumento: 'CC', numeroDocumento: '52323819', edad: 30 }]),
      texto('Te separo hoy a las 2:00 p. m. 🌸'),
    ]);
    const t = await c.turno('sí', [herramienta(['confirmar_cita', {}]), texto('Te dejé apartado el cupo de hoy a las 2:00 p. m.; la cita queda pendiente de confirmación del negocio 🌸')]);
    // El texto lo escribe el modelo con lo que le dijo la herramienta (no un texto fijo del código), sin prometer contacto.
    assert.match(resultadoDe(t.modelo.vistas, 'confirmar_cita')!['nota'] as string, /la cita queda pendiente de confirmación del negocio/);
    assert.match(t.r!.texto, /^Te dejé apartado el cupo de hoy/);
    assert.equal(t.r!.escalar, true);
    assert.ok(t.r!.flags.includes('agenda_ia:confirmar=error'));
  });
});

describe('cerebro con herramientas · el modelo devolviendo basura', () => {
  // R10 (F3, «no caigas al camino viejo en silencio»): antes, null (respondía el camino actual sin decir nada). Ahora se pide
  // una vez solo el JSON y, si vuelve a ser basura o a cortarse, sale la respuesta segura del código con su marca; nunca el
  // texto cortado ni el JSON crudo.
  it('JSON sin texto, vacío o cortado sin efectos (también al pedirlo otra vez): la respuesta segura, con su marca', async () => {
    for (const malo of [texto('{"respuesta": "hola"}'), texto(''), texto('Hola, te cuento que', 'length')]) {
      const c = conversacion();
      const t = await c.turno('hola', [malo]);
      assert.ok(t.r);
      assert.ok(t.r.flags.includes('cerebro:verificacion=sin_json'), JSON.stringify(t.r.flags));
      assert.doesNotMatch(t.r.texto, /te cuento que$|"respuesta"/);
      assert.equal(t.r.escalar, false);
      assert.equal(t.r.marcar, true);
    }
  });

  it('el modelo lanza tras apartar: el cupo queda apartado, sale el mensaje seguro y una nota; el agente sigue', async () => {
    const c = conversacion();
    await c.turno('quiero agendar', [herramienta(['ver_horarios', {}]), texto(OFERTA)]);
    const t = await c.turno('la primera', [herramienta(['apartar_horario', { opcion: 1 }]), new Error('gateway 500')]);
    assert.ok(t.r);
    assert.equal(t.r.escalar, false);
    assert.equal(t.r.marcar, true);
    assert.ok(t.r.flags.includes('agenda_ia:apartada'), t.r.flags.join(','));
    assert.ok(t.r.texto.trim().length > 0);
  });

  it(`tope de ${TOPE_HERRAMIENTAS} herramientas por turno: después, el modelo debe cerrar con texto`, async () => {
    const c = conversacion();
    const t = await c.turno('hola', [
      herramienta(['datos_negocio', { tema: 'horario' }]),
      herramienta(['datos_negocio', { tema: 'direccion' }]),
      herramienta(['datos_negocio', { tema: 'parqueadero' }]),
      herramienta(['datos_negocio', { tema: 'pagos' }]),
      // R10 (F3): la respuesta final en el JSON que se exige (en texto plano se pediría otra vez: una llamada más).
      texto(JSON.stringify({ texto: 'Estamos en la Cl. 1 # 2-3, Centro 🌸', afirmaciones: [{ tipo: 'direccion', valor: 'Cl. 1 # 2-3', fuente: 'INSTRUCCIONES' }], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno' })),
    ]);
    assert.ok(t.r);
    assert.equal(t.modelo.vistas.at(-1)!.opciones?.cerrar, true);
    assert.equal(t.r.flags.filter((f) => f === 'cerebro:herramienta=datos_negocio').length, 1);
    assert.equal(t.r.llamadas, 5);
  });
});

describe('cerebro con herramientas · tamaño de lo que ve el modelo', () => {
});
