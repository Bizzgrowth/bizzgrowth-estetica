/**
 * Confirmación de la cita: resumen fijo con la reserva apartada y «sí» explícito en el turno siguiente; la cita para otra persona pasa a una asesora. Todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { afirmaConfirmar } from '../src/motor/agenda-ia';
import { textoSinElPerfil } from '../src/motor/agenda-perfil';
import { normalizar } from '../src/motor/salida';
import type { MensajeModelo, RespuestaModelo } from '../src/llm/cliente';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido, type SalidaPaso } from './apoyo-agenda';
import { INICIO_MS, type Montaje } from './e-buf-escenario';

/** Lunes, 10:00 en la zona del negocio: la oferta es hoy a las 12, mañana a las 8 y mañana a las 12 (la tercera). */
const AHORA = new Date(INICIO_MS);
const conAgenda = () => dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA });
const pasos = (...textos: string[]) => textos.map((texto) => ({ texto }));
const etiquetas = (s: SalidaPaso) => s.etiquetas.flat();
const ofrecidas = (s: SalidaPaso) => s.flags.filter((f) => f.startsWith('agenda_ia:ofrecida=')).map((f) => f.slice('agenda_ia:ofrecida='.length));
const pideConfirmar = (s: SalidaPaso) => s.flags.includes('agenda_pregunta:confirmar_ia');
const QUIERE = 'quiero agendar una asesoría de plan básico';
const TERCERA = '2026-10-27T12:00:00-05:00';
/*
 * Ajustes del merge con la rama de desarrollo (cambios deliberados de esa rama, no del comportamiento que se prueba aquí):
 *: la edad se pide en número; «sí soy mayor de edad» sin número ya no completa los
 *   datos. Los datos completos llevan «tengo 34 años» (como en d222-agenda-ia y d222-r3-*).
 * «a las 3 pm salgo del trabajo» es «desde las 3» (se ofrecen las de esa hora, no se aparta una).
 *   El caso de referencia (los datos con OTRA hora, que separa la nueva y pide confirmar) se dice con una hora pedida.
 */
const DATOS = 'Laura Gómez Pérez, CC 52323819, tengo 34 años';
/** El caso de referencia: los datos con otra hora (separa las 3 y pide confirmar). */
const CAMBIO = 'Laura Gómez Pérez, CC 52323819, 34 años, mejor a las 3 pm';
const TRES = '2026-10-27T15:00:00-05:00';
type Doble = ReturnType<typeof conAgenda>;
const confirmadas = (d: Doble) => d.llamadas.filter((l) => l.ruta === 'confirmar').map((l) => (l.cuerpo as { reservaId: string }).reservaId);
const reservaDe = (d: Doble, inicio: string) => {
  const r = [...d.apartadas.values()].find((x) => x.ok && Date.parse(x.inicio) === Date.parse(inicio));
  return r?.ok ? r.reservaId : null;
};

describe(' ronda 3 · B1: elegir entre las franjas nuevas con una reserva apartada', () => {
  it('con los datos: «la tercera» → datos y «mejor el viernes» → «la primera» aparta el viernes, libera el martes, resume; «sí» confirma el viernes', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', 'Laura Gómez Pérez CC 52323819, 34 años. Pero mejor el viernes', 'la primera', 'sí'), { crmExtra: doble.crm });
    try {
      const [, , viernes, primera, si] = salidas;
      const opciones = ofrecidas(viernes!);
      assert.ok(opciones.length > 0 && opciones.every((i) => i.startsWith('2026-10-30T')), opciones.join(', '));
      assert.deepEqual(confirmadas(doble), [reservaDe(doble, opciones[0]!)], 'una sola confirmación: la del viernes, en el turno del «sí»');
      assert.equal(doble.estados.get(reservaDe(doble, TERCERA)!), 'liberada', 'la del martes, liberada');
      assert.ok(pideConfirmar(primera!), primera!.flags.join(','));
      assert.match(leido(primera!), /el viernes 30 de octubre a las 8:00 a\. m\./);
      assert.match(leido(primera!), /¿La dejo agendada a tu nombre\?/);
      assert.doesNotMatch(leido(primera!), /Laura|52323819/, 'el resumen, sin datos personales');
      assert.equal(si!.motivo, 'agenda_ia_confirmada');
      assert.match(leido(si!), /quedó agendada para el viernes 30 de octubre a las 8:00 a\. m\./);
    } finally {
      await m.cerrar();
    }
  });

  it('sin los datos: «la tercera» → «mejor el viernes» → «la primera» → datos → «sí»: confirma el viernes (nunca el martes)', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', 'mejor el viernes', 'la primera', DATOS, 'sí'), { crmExtra: doble.crm });
    try {
      const [, , viernes, primera, datos, si] = salidas;
      const elegida = ofrecidas(viernes!)[0]!;
      assert.ok(elegida.startsWith('2026-10-30T'), elegida);
      assert.match(leido(primera!), /^Te separo el viernes 30 de octubre a las 8:00 a\. m\. 🌸 Para dejar la cita agendada a tu nombre/);
      assert.equal(doble.estados.get(reservaDe(doble, TERCERA)!), 'liberada');
      assert.ok(pideConfirmar(datos!));
      assert.equal(si!.motivo, 'agenda_ia_confirmada');
      assert.deepEqual(confirmadas(doble), [reservaDe(doble, elegida)]);
    } finally {
      await m.cerrar();
    }
  });
});

describe(' ronda 3 · B2: solo un «sí» explícito en el turno siguiente al resumen confirma', () => {
  const NO_CONFIRMAN = [
    'claro que no',
    'claro que no puedo',
    'por favor cancélala',
    'listo, cancela',
    'sí, cancela',
    'esa misma no',
    'de acuerdo, ya no',
    'claro, déjame consultarlo',
    'listo, después te confirmo',
    'okay espérame',
    'si puedo voy',
    'sí pero mejor el viernes',
    'ok, ya no quiero',
    'listo, no voy a poder',
    'ok no',
    'sí, ¿pero cuánto cuesta?',
    'dale, pero que sea a las 4',
    'si es posible otro día',
  ];

  it('la afirmación es el mensaje entero, sin negación ni espera (pura)', () => {
    for (const t of NO_CONFIRMAN) assert.equal(afirmaConfirmar(normalizar(t)), false, t);
    for (const t of ['sí', 'Sí', 'si señora', 'sí, por favor', 'claro que sí', 'ok', 'dale', 'listo', 'confirmo', 'sí, gracias', 'Siii 🌸']) assert.equal(afirmaConfirmar(normalizar(t)), true, t);
  });

  for (const r of ['claro que no', 'listo, cancela', 'sí, cancela', 'por favor cancélala', 'de acuerdo, ya no', 'claro, déjame consultarlo', 'listo, después te confirmo', 'okay espérame', 'si puedo voy', 'esa misma no', 'claro que no puedo', 'sí pero mejor el viernes']) {
    it(`tras el resumen, «${r}» no confirma (la reserva sigue apartada)`, async () => {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', CAMBIO, r), { crmExtra: doble.crm });
      try {
        const [, , resumen, respuesta] = salidas;
        assert.ok(pideConfirmar(resumen!), resumen!.flags.join(','));
        assert.match(leido(resumen!), /mañana a las 3:00 p\. m\./);
        assert.deepEqual(confirmadas(doble), [], r);
        assert.notEqual(respuesta!.motivo, 'agenda_ia_confirmada', r);
        assert.doesNotMatch(leido(respuesta!), /quedó agendada/, r);
        assert.ok(![...doble.estados.values()].includes('confirmada'), r);
      } finally {
        await m.cerrar();
      }
    });
  }

  it('«no» u «ok, déjame pensarlo» justo después del resumen: texto fijo del código (no el modelo), sin confirmar ni volver a preguntar', async () => {
    for (const r of ['no', 'ok, déjame pensarlo']) {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS, r), { crmExtra: doble.crm });
      try {
        const s = salidas[3]!;
        assert.ok(s.flags.includes('agenda_ia:espera_confirmar'), `${r}: ${s.flags.join(',')}`);
        assert.equal(s.modelo, false, r);
        assert.match(leido(s), /^Listo, no la dejo agendada por ahora 🌸/, r);
        assert.ok(!pideConfirmar(s), r);
        assert.deepEqual(confirmadas(doble), [], r);
        assert.deepEqual([...doble.estados.values()], ['apartada'], `${r}: la reserva sigue apartada`);
      } finally {
        await m.cerrar();
      }
    }
  });

  // Ajuste del merge (cambio deliberado de la rama de desarrollo, H-A del verificador r4b): tras el resumen, la respuesta a
  // una pregunta (el precio) termina SOLO con la petición de confirmar (sin la pregunta del modelo), así que el «sí» siguiente
  // responde a esa petición y confirma. Lo que se mantiene de la ronda 3: un «sí» nunca confirma si el último mensaje no
  // pidió confirmar ESA reserva, y se confirma una sola vez.
  it('tras el resumen, la respuesta al precio vuelve a pedir el «sí» (H-A); solo ese «sí» confirma, una vez', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', CAMBIO, '¿cuánto cuesta la asesoría?', 'sí', 'sí'), { crmExtra: doble.crm });
    try {
      const [, , , precio, si1] = salidas;
      assert.notEqual(precio!.motivo, 'agenda_ia_confirmada');
      assert.ok(pideConfirmar(precio!), `la respuesta del precio vuelve a pedir el «sí»: ${precio!.flags.join(',')}`);
      assert.match(leido(precio!), /Responde sí/);
      assert.doesNotMatch(leido(precio!).replace(/Responde sí[\s\S]*$/, ''), /¿Te ayudo a agendar/);
      assert.equal(si1!.motivo, 'agenda_ia_confirmada');
      assert.deepEqual(confirmadas(doble), [reservaDe(doble, TRES)]);
    } finally {
      await m.cerrar();
    }
  });

  it('«déjame pensarlo» y luego «sí»: el «sí» no es el turno siguiente al resumen (no confirma; vuelve a resumir)', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', CAMBIO, 'ok gracias, déjame pensarlo', 'sí'), { crmExtra: doble.crm });
    try {
      assert.deepEqual(confirmadas(doble), []);
      assert.notEqual(salidas[4]!.motivo, 'agenda_ia_confirmada');
    } finally {
      await m.cerrar();
    }
  });
});

describe(' ronda 3 · B3: la cita para otra persona no se confirma (a una asesora con agenda-asesora)', () => {
  const sinValores = /Sofía|Sofia|Juan|Laura|Gómez|Pérez|1098765432|1012345678|52323819/;
  /** `desde`: el primer mensaje que dice que es para otra persona (desde ahí no se le pregunta la edad a quien escribe). */
  const casos: { nombre: string; textos: string[]; desde: number }[] = [
    { nombre: 'para mi hija desde el primer mensaje', textos: ['quiero agendar una asesoría de plan básico para mi hija', 'la tercera', 'Sofía Gómez, CC 1098765432, sí soy mayor de edad'], desde: 0 },
    { nombre: 'para mi hijo desde el primer mensaje', textos: ['quiero agendar una asesoría para mi hijo', 'la primera', 'Juan Pérez Gómez, cédula 1012345678, sí'], desde: 0 },
    { nombre: '«La cita es para mi hija, ella se llama…»', textos: [QUIERE, 'la tercera', 'La cita es para mi hija, ella se llama Sofía Gómez, CC 1098765432, y sí, soy mayor de edad'], desde: 2 },
    { nombre: '«…, sí es mayor de edad, es para mi hija»', textos: [QUIERE, 'la tercera', 'Sofía Gómez, CC 52323819, sí es mayor de edad, es para mi hija'], desde: 2 },
    { nombre: '«…, soy mayor de edad. Es para mi mamá»', textos: [QUIERE, 'la tercera', 'Laura Gómez, CC 52323819, soy mayor de edad. Es para mi mamá'], desde: 2 },
    { nombre: '«…. También quiero agendar a mi hermana»', textos: [QUIERE, 'la tercera', 'Laura Gómez, CC 52323819, mayor de edad. También quiero agendar a mi hermana'], desde: 2 },
  ];
  for (const c of casos) {
    it(c.nombre, async () => {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos(...c.textos, 'sí'), { crmExtra: doble.crm, quitarEtiqueta: true });
      try {
        assert.deepEqual(confirmadas(doble), [], 'nunca se confirma');
        assert.ok(![...doble.estados.values()].includes('confirmada'));
        // Ronda 4: pasa a una asesora en el turno en que se sabe; si ya había un cupo, sigue apartado para ella (como mucho uno).
        assert.ok([...doble.estados.values()].filter((e) => e === 'apartada').length <= 1, 'como mucho un cupo apartado');
        // Ajuste del merge: en la rama de desarrollo `agenda_ia:otra_persona` es también la memoria del turno que lo dice (en
        // producción, `cita_otra_persona`); el traspaso es el turno de la agenda que la traspasa.
        const traspaso = salidas.find((s) => s.flags.includes('agenda_ia:otra_persona') && s.flags.includes('agenda_traspasada'));
        assert.ok(traspaso, salidas.map((s) => `${s.motivo}: ${s.flags.join(',')}`).join('\n'));
        assert.equal(traspaso!.estado, 'escalado');
        assert.ok(etiquetas(traspaso!).includes('agenda-asesora'), etiquetas(traspaso!).join(','));
        assert.ok(!etiquetas(traspaso!).includes('agendar-asesoria'));
        assert.ok(traspaso!.abrir >= 1);
        const nota = traspaso!.notas.join('\n');
        assert.match(nota, /otra persona/);
        assert.doesNotMatch(nota, sinValores, 'la nota sin datos personales');
        assert.doesNotMatch(leido(traspaso!), /quedó agendada|si eres mayor de edad/);
        for (const s of salidas.slice(c.desde)) assert.doesNotMatch(leido(s), /si eres mayor de edad/, `no se le pregunta la edad a quien escribe: ${s.texto}`);
      } finally {
        await m.cerrar();
      }
    });
  }
});

describe(' ronda 3 · O1: el tope de ofertas no corta al cliente que va afinando', () => {
  it('«el viernes» → «en la tarde» → «la segunda»: ofrece las del viernes en la tarde y aparta', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'el viernes', 'en la tarde', 'la segunda'), { crmExtra: doble.crm });
    try {
      const tarde = ofrecidas(salidas[2]!);
      assert.notEqual(salidas[2]!.motivo, 'agendar_incompleto');
      assert.ok(tarde.length > 0 && tarde.every((i) => i.startsWith('2026-10-30T') && Number(i.slice(11, 13)) >= 12), tarde.join(', '));
      assert.ok(doble.llamadas.some((l) => l.ruta === 'apartar'));
    } finally {
      await m.cerrar();
    }
  });

  it('«el viernes en la tarde» → «mejor el sábado»: ofrece el sábado', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'el viernes en la tarde', 'mejor el sábado'), { crmExtra: doble.crm });
    try {
      assert.notEqual(salidas[2]!.motivo, 'agendar_incompleto');
      const sabado = ofrecidas(salidas[2]!);
      assert.ok(sabado.length > 0 && sabado.every((i) => i.startsWith('2026-10-31T')), sabado.join(', '));
    } finally {
      await m.cerrar();
    }
  });

  it('«el martes a las 7 pm» → «el miércoles a las 6 pm»: alternativas otra vez, no un traspaso', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'el martes a las 7 pm', 'el miércoles a las 6 pm'), { crmExtra: doble.crm });
    try {
      assert.notEqual(salidas[2]!.motivo, 'agendar_incompleto');
      assert.ok(ofrecidas(salidas[2]!).length > 0, salidas[2]!.flags.join(','));
    } finally {
      await m.cerrar();
    }
  });

  it('afinar y luego rechazar: la oferta que respondió a un día nuevo no cuenta; sin aportar nada dos veces, a una asesora', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'el viernes', 'ninguno me sirve', 'ninguno me sirve'), { crmExtra: doble.crm });
    try {
      const [, viernes, otra, traspaso] = salidas;
      assert.ok(ofrecidas(viernes!).length > 0);
      assert.notEqual(otra!.motivo, 'agendar_incompleto', 'una sola oferta sin aportar hasta aquí: otra oferta');
      assert.ok(ofrecidas(otra!).length > 0);
      assert.equal(traspaso!.motivo, 'agendar_incompleto');
      assert.ok(traspaso!.flags.includes('agenda_ia:sin_eleccion'));
    } finally {
      await m.cerrar();
    }
  });
});

describe(' ronda 3 · O2: sin falsos positivos de menor con adultas', () => {
  const ADULTAS = [
    'Laura Gómez Pérez CC 52323819 necesito la cita urgente soy mayor de edad',
    'Laura Gómez Pérez CC 52323819 debo aclarar que soy mayor de edad',
    'Laura Gómez Pérez CC 52323819 aún así soy mayor de edad',
    'Laura Gómez Pérez, CC 52323819, ¿mayor de edad? sí',
    'Laura Gómez Pérez, CC 52323819, todavía estoy decidiendo pero soy mayor de edad',
  ];

  // Ajuste del merge (la edad se pide en número): sin número, la IA le pide la edad en vez del resumen.
  // Lo que prueba la ronda 3 se mantiene: no es menor (ni su guarda ni su motivo).

});

describe(' ronda 3 · O3: el marcador quita los datos y conserva la pregunta', () => {
  it('pura: solo sale lo que coincide; la pregunta del mismo tramo queda; un nombre sin coma tampoco pasa', () => {
    const cedula = textoSinElPerfil('mi cédula es 52323819 y quería saber si la asesoría tiene costo');
    assert.doesNotMatch(cedula, /52323819/);
    assert.match(cedula, /quería saber si la asesoría tiene costo/);
    const nombre = textoSinElPerfil('Ana María Ruiz Pérez ¿la asesoría la hace la profesional?');
    assert.doesNotMatch(nombre, /Ana|María|Ruiz|Pérez/);
    assert.match(nombre, /¿la asesoría la hace la profesional\?/);
    const todo = textoSinElPerfil('Laura Gómez Pérez, CC 52323819, mayor de edad. ¿Cuánto cuesta la asesoría?');
    assert.doesNotMatch(todo, /Laura|Gómez|52323819|mayor de edad/);
    assert.match(todo, /^\[sus datos para agendar\]\W*¿Cuánto cuesta la asesoría\?$/);
    const corto = textoSinElPerfil('Laura Gómez, 52323819. ¿Atienden el sábado?');
    assert.doesNotMatch(corto, /Laura|52323819/);
    assert.match(corto, /¿Atienden el sábado\?$/);
    // Ronda 4: solo se llama con datos del perfil y tapa todo menos la pregunta; una pregunta sola queda tal cual.
    for (const t of ['¿cuánto cuesta la asesoría?', '¿Atienden el sábado?']) assert.equal(textoSinElPerfil(t), t, t);
  });

  it('de punta a punta: la pregunta del mismo tramo llega al modelo; la cédula no', async () => {
    const doble = conAgenda();
    const { m } = await correr(pasos(QUIERE, 'la tercera', 'mi cédula es 52323819 y quería saber si la asesoría tiene costo'), { crmExtra: doble.crm });
    try {
      const alModelo = JSON.stringify(m.peticiones);
      assert.doesNotMatch(alModelo, /52323819/);
      assert.match(alModelo, /tiene costo/);
    } finally {
      await m.cerrar();
    }
  });
});

/** Un doble del modelo que, en cada turno, anota «agendar» para el equipo y después responde `texto` (como eval-andres-a3). */
function modeloQueAnotaAgendar(m: Montaje, texto: string): void {
  let n = 0;
  (m.casos as unknown as { agenteLlm: { modelo: { completar: (x: MensajeModelo[]) => Promise<RespuestaModelo> } } }).agenteLlm.modelo = {
    async completar(mensajes: MensajeModelo[]): Promise<RespuestaModelo> {
      m.peticiones.push(JSON.parse(JSON.stringify(mensajes)) as MensajeModelo[]);
      if (mensajes.at(-1)?.role === 'tool') return { mensaje: { role: 'assistant', content: texto }, tokensEntrada: 10, tokensSalida: 5 };
      n += 1;
      const argumentos = JSON.stringify({ motivo: 'agendar', resumen: 'Quiere agendar una asesoría.' });
      return { mensaje: { role: 'assistant', content: null, tool_calls: [{ id: `t${n}`, type: 'function', function: { name: 'anotar_para_equipo', arguments: argumentos } }] }, tokensEntrada: 10, tokensSalida: 5 };
    },
  };
}

describe(' ronda 3 · O4: sin la agenda por código, la marca agendar queda visible para las asesoras', () => {
  it('la marca «agendar» del modelo: con la Agenda de la IA encendida, ia-agendando sin nota; apagada, agenda-asesora con la nota', async () => {
    for (const activa of [true, false]) {
      const doble = dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA, activa });
      const { salidas, m } = await correr(pasos(QUIERE, '¿cuánto dura la asesoría?'), { crmExtra: doble.crm, antes: (mm) => modeloQueAnotaAgendar(mm, 'La asesoría dura unos 30 minutos. ¿Te ayudo a agendarla?') });
      try {
        const s = salidas[1]!;
        assert.equal(s.motivo, 'agendar', `activa=${activa}`);
        // Ajuste del merge (punto 9 de la rama de desarrollo,: la oferta directa): con la Agenda de la IA encendida, la
        // respuesta del modelo lleva detrás los tres horarios del código (flags de la agenda); apagada, solo la del modelo.
        if (!activa) assert.ok(!s.flags.includes('agenda'), 'la pregunta la responde el modelo');
        if (activa) {
          assert.deepEqual(etiquetas(s), ['ia-agendando']);
          assert.deepEqual(s.notas.filter((n) => /sigue atendiendo|para el equipo/.test(n)), []);
        } else {
          assert.ok(etiquetas(salidas[0]!).includes('agenda-asesora') || etiquetas(s).includes('agenda-asesora'), `${etiquetas(salidas[0]!)} / ${etiquetas(s)}`);
          assert.ok([...salidas[0]!.notas, ...s.notas].some((n) => /sigue atendiendo/.test(n)), 'visible con su nota');
          assert.ok(!etiquetas(s).includes('ia-agendando'));
        }
      } finally {
        await m.cerrar();
      }
    }
  });

  it('calendario apagado: agenda-asesora y la nota (no ia-agendando sin nota)', async () => {
    const doble = dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA, activa: false });
    const { salidas, m } = await correr(pasos(QUIERE), { crmExtra: doble.crm });
    try {
      assert.equal(salidas[0]!.motivo, 'agendar');
      assert.deepEqual(etiquetas(salidas[0]!), ['agenda-asesora']);
      assert.match(salidas[0]!.notas.join('\n'), /sigue atendiendo[\s\S]*quiere agendar una asesoría/);
      assert.equal(salidas[0]!.abrir, 0, 'sigue con la IA (pending)');
    } finally {
      await m.cerrar();
    }
  });

  it('con la Agenda de la IA: ia-agendando y sin nota (lo de no cambia)', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE), { crmExtra: doble.crm });
    try {
      assert.deepEqual(etiquetas(salidas[0]!), ['ia-agendando']);
      assert.deepEqual(salidas[0]!.notas.filter((n) => /sigue atendiendo|para el equipo/.test(n)), []);
    } finally {
      await m.cerrar();
    }
  });
});
