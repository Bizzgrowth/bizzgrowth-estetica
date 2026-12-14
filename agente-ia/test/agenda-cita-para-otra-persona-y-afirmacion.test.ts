/**
 * de la.
 * Cada escenario del informe es una prueba: falla con el árbol de la y pasa con la. Arreglos estructurales
 * del coordinador: la afirmación se analiza por palabras (lista cerrada; nunca con «?»), la cita queda «a tu
 * nombre» y cualquier mención de otra persona pasa a una asesora, el marcador tapa todo menos la pregunta, el tope de
 * ofertas solo libra lo NUEVO y hay un tope total, y la agenda de la IA nunca queda invisible. Todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MensajeModelo, RespuestaModelo } from '../src/llm/cliente';
import { afirmaConfirmar, niegaOEspera } from '../src/motor/agenda-ia';
import { textoSinElPerfil } from '../src/motor/agenda-perfil';
import { normalizar } from '../src/motor/salida';
import { citaParaOtraPersona } from '../src/motor/senales';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido, type SalidaPaso } from './apoyo-agenda';
import { INICIO_MS, type Montaje } from './e-buf-escenario';

/** Lunes, 10:00 de la ciudad del negocio: la oferta es hoy a las 12, mañana a las 8 y mañana a las 12 (la tercera). */
const AHORA = new Date(INICIO_MS);
const conAgenda = () => dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA });
const pasos = (...textos: string[]) => textos.map((texto) => ({ texto }));
const etiquetas = (s: SalidaPaso) => s.etiquetas.flat();
const ofrecidas = (s: SalidaPaso) => s.flags.filter((f) => f.startsWith('agenda_ia:ofrecida=')).map((f) => f.slice('agenda_ia:ofrecida='.length));
const esResumen = (s: SalidaPaso) => s.flags.includes('agenda_pregunta:confirmar_ia');
const QUIERE = 'quiero agendar una asesoría de plan premium';
/** Ajuste del merge (la edad se pide en número; «sí soy mayor de edad» sin número no completa los datos). */
const DATOS = 'Laura Gómez Pérez, CC 52323819, tengo 34 años';
const TERCERA = '2026-10-27T12:00:00-05:00';
type Doble = ReturnType<typeof conAgenda>;
const confirmadas = (d: Doble) => d.llamadas.filter((l) => l.ruta === 'confirmar').map((l) => (l.cuerpo as { reservaId: string }).reservaId);
const reservaDe = (d: Doble, inicio: string) => {
  const r = [...d.apartadas.values()].find((x) => x.ok && Date.parse(x.inicio) === Date.parse(inicio));
  return r?.ok ? r.reservaId : null;
};

describe(' B1: la cita para otra persona (forma general) y «a tu nombre»', () => {
  it('pura: el detector reconoce las formas del informe y no las de quien habla de sí misma', () => {
    for (const t of [
      'quiero agendarle una asesoría a mi mamá',
      'es para mi mami',
      'es para mi marido',
      'la cita es para mi señora',
      'es para mi mujer',
      'es para mi hermanita',
      'es para otra persona',
      'la cita no es para mí',
      'para una amiga',
      'le quiero sacar una cita a mi mamá',
      'le quiero sacar una cita a mi mamá para plan premium',
      'es para ella',
      'quiero regalarle una asesoría a mi mamá',
      'es para mi compañera',
      'mi mami quiere plan premium',
      'el cliente es mi mamá',
      'ah, y es para mi mami',
      'quiero agendar una asesoría, es para mi marido',
      'mi suegra quiere una asesoría',
      'es para mi abuelita',
      'a nombre de mi esposo',
    ]) {
      assert.equal(citaParaOtraPersona(normalizar(t)), true, t);
    }
    for (const t of [QUIERE, DATOS, 'mi mamá me recomendó el negocio', 'vengo con mi mamá', 'es para mí', 'la quiero para el viernes en la tarde', 'la tercera', 'sí', 'para el plan premium']) {
      assert.equal(citaParaOtraPersona(normalizar(t)), false, t);
    }
  });

  const casos: [string, string[]][] = [
    ['O1 «quiero agendarle una asesoría a mi mamá»', ['quiero agendarle una asesoría a mi mamá', 'la tercera', 'Rosa Pérez Gómez, CC 41234567, sí es mayor de edad', 'sí']],
    ['O2 «ah, y es para mi mami» tras el resumen', [QUIERE, 'la tercera', DATOS, 'ah, y es para mi mami', 'sí']],
    ['O4 «es para mi marido»', ['quiero agendar una asesoría, es para mi marido', 'la tercera', 'Carlos Pérez Gómez, CC 41234567, sí es mayor de edad', 'sí']],
    ['O5 «la cita no es para mí»', [QUIERE, 'la tercera', 'la cita no es para mí', 'Rosa Pérez Gómez, CC 41234567, mayor de edad', 'sí']],
    ['O6 «le quiero sacar una cita a mi mamá»', ['le quiero sacar una cita a mi mamá para plan premium', 'la tercera', 'Rosa Pérez Gómez, CC 41234567, sí es mayor de edad', 'sí']],
    ['O7 «es para otra persona»', [QUIERE, 'la tercera', 'es para otra persona', 'Rosa Pérez Gómez, CC 41234567, mayor de edad', 'sí']],
  ];
  for (const [nombre, textos] of casos) {
    it(`${nombre}: nunca confirma; pasa a una asesora con agenda-asesora y una nota sin datos personales`, async () => {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos(...textos), { crmExtra: doble.crm, quitarEtiqueta: true });
      try {
        assert.deepEqual(confirmadas(doble), [], 'nunca se confirma');
        assert.ok(![...doble.estados.values()].includes('confirmada'));
        assert.ok(!salidas.some((s) => s.motivo === 'agenda_ia_confirmada'));
        // Ajuste del merge: en la rama de desarrollo `agenda_ia:otra_persona` es también la memoria del turno que lo dice (en
        // producción, `cita_otra_persona`); el traspaso es el turno de la agenda que la traspasa.
        const i = salidas.findIndex((s) => s.flags.includes('agenda_ia:otra_persona') && s.flags.includes('agenda_traspasada'));
        assert.ok(i >= 0, salidas.map((s) => `${s.texto} → ${s.motivo}: ${s.flags.join(',')}`).join('\n'));
        const t = salidas[i]!;
        assert.equal(t.estado, 'escalado');
        assert.ok(etiquetas(t).includes('agenda-asesora'), etiquetas(t).join(','));
        assert.ok(!etiquetas(t).includes('agendar-asesoria'));
        assert.match(t.notas.join('\n'), /otra persona/);
        assert.doesNotMatch(t.notas.join('\n'), /Rosa|Carlos|Laura|Gómez|Pérez|41234567|52323819/);
        for (const s of salidas.slice(i + 1)) assert.equal(s.motivo, 'ya_escalada', s.texto);
      } finally {
        await m.cerrar();
      }
    });
  }

  it('el cupo separado y el resumen dicen que la cita queda a nombre de quien escribe', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS), { crmExtra: doble.crm });
    try {
      assert.match(leido(salidas[1]!), /a tu nombre/);
      // Ajuste del merge: el resumen de la rama de desarrollo («Te confirmo tu asesoría para… ¿La dejo agendada a tu nombre?
      // Responde sí para confirmar. Si la cita es para otra persona, avísame…»); lo de la se mantiene.
      assert.match(leido(salidas[2]!).replace(/\s+/g, ' '), /¿La dejo agendada a tu nombre\? Responde sí para confirmar\./);
    } finally {
      await m.cerrar();
    }
  });
});

describe(' B2, O2 y O6: la afirmación por palabras', () => {
  it('pura: una pregunta nunca afirma; las afirmaciones claras sí; «bueno» solo no', () => {
    for (const t of ['¿sí?', 'sí?', 'sí? ', '¿ok?', '¿confirmado?', 'bueno', 'gracias', 'hmm ok', 'creo que sí', 'sí creo', 'Sí... no sé', 'sí, ¿cuánto cuesta?']) {
      assert.equal(afirmaConfirmar(normalizar(t)), false, t);
    }
    for (const t of ['sí, de acuerdo', 'sí, agéndala', 'si claro que si', 'si esta bien', 'Sí señora, muchas gracias', 'vale', 'jajaja sí', 'sí 👍', 'Siii 🙏', 'ok', 'dale', 'listo', 'Correcto', 'bueno, sí', 'sí, por favor', 'confirmo']) {
      assert.equal(afirmaConfirmar(normalizar(t)), true, t);
    }
    for (const t of ['déjame ver', 'dejame revisar mi agenda', 'un momento', 'momento', 'ahorita te digo', 'si me toca reprogramar', 'ok espera', 'mejor no']) {
      assert.equal(niegaOEspera(normalizar(t)), true, t);
      assert.equal(afirmaConfirmar(normalizar(t)), false, t);
    }
  });

  for (const r of ['¿sí?', 'sí? ', '¿ok?', '¿confirmado?']) {
    it(`B2: tras el resumen, «${r}» no confirma`, async () => {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS, r), { crmExtra: doble.crm });
      try {
        assert.ok(esResumen(salidas[2]!));
        assert.deepEqual(confirmadas(doble), [], r);
        assert.notEqual(salidas[3]!.motivo, 'agenda_ia_confirmada', r);
        assert.deepEqual([...doble.estados.values()], ['apartada'], r);
      } finally {
        await m.cerrar();
      }
    });
  }

  for (const r of ['sí, de acuerdo', 'sí, agéndala', 'si claro que si', 'Sí señora, muchas gracias', 'jajaja sí']) {
    it(`O2: tras el resumen, «${r}» confirma`, async () => {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS, r), { crmExtra: doble.crm });
      try {
        assert.equal(salidas[3]!.motivo, 'agenda_ia_confirmada', `${r}: ${leido(salidas[3]!)}`);
        assert.deepEqual(confirmadas(doble), [reservaDe(doble, TERCERA)]);
      } finally {
        await m.cerrar();
      }
    });
  }

  for (const r of ['déjame ver', 'dejame revisar mi agenda', 'un momento', 'si me toca reprogramar', 'ahorita te digo']) {
    it(`O6: tras el resumen, «${r}» es una espera (texto fijo), nunca «menos de 2 h» ni otro resumen`, async () => {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS, r), { crmExtra: doble.crm });
      try {
        const s = salidas[3]!;
        assert.notEqual(s.motivo, 'agenda_menos_2h', r);
        assert.ok(s.flags.includes('agenda_ia:espera_confirmar'), `${r}: ${s.motivo} ${s.flags.join(',')}`);
        assert.ok(!esResumen(s), r);
        assert.deepEqual(confirmadas(doble), [], r);
      } finally {
        await m.cerrar();
      }
    });
  }
});

describe(' B3: el nombre nunca llega al modelo; la pregunta sí', () => {
  it('pura: se tapa todo menos la pregunta', () => {
    const casos: [string, RegExp | null][] = [
      ['laura gomez perez cc 52323819 cuanto cuesta', /cuanto cuesta/],
      ['cedula 1020345678 nombre Laura Gomez Perez, cuánto vale?', /cuánto vale\?/],
      ['mi cédula es 52323819 y quería saber si la asesoría tiene costo', /quería saber si la asesoría tiene costo/],
      ['Ana María Ruiz Pérez ¿la asesoría la hace el profesional?', /¿la asesoría la hace el profesional\?/],
      ['Laura Gómez Pérez, CC 52323819, mayor de edad. ¿Cuánto cuesta la asesoría?', /¿Cuánto cuesta la asesoría\?/],
      ['soy Laura Gómez y mi documento es 52.323.819, ¿atienden sábados?', /¿atienden sábados\?/],
      ['Sí soy mayor. Laura Gómez. ¿cuánto vale?', /¿cuánto vale\?/],
      ['Mi nombre es laura gomez, ¿cuánto vale?', /¿cuánto vale\?/],
      ['Hola, soy Laura Gómez Pérez, quería preguntar el precio', /quería preguntar el precio/],
      ['mi nombre es laura gomez perez y mi cedula 52323819 cuanto vale', /cuanto vale/],
      ['Laura Gómez Pérez, CC 52323819, sí soy mayor de edad', null],
    ];
    for (const [t, pregunta] of casos) {
      const r = textoSinElPerfil(t);
      assert.doesNotMatch(r, /\b(?:laura|gomez|gómez|perez|pérez|ana|maría|ruiz)\b|52323819|52\.323\.819|1020345678/i, `${t} → ${r}`);
      assert.match(r, /\[sus datos para agendar\]/, `${t} → ${r}`);
      if (pregunta) assert.match(r, pregunta, `${t} → ${r}`);
      else assert.equal(r, '[sus datos para agendar]', `${t} → ${r}`);
    }
    assert.equal(textoSinElPerfil('¿cuánto cuesta la asesoría?'), '¿cuánto cuesta la asesoría?');
  });

  for (const texto of ['laura gomez perez cc 52323819 cuanto cuesta', 'cedula 1020345678 nombre Laura Gomez Perez, cuánto vale?']) {
    it(`de punta a punta: «${texto}» con la reserva: ni el nombre ni el documento llegan al modelo`, async () => {
      const doble = conAgenda();
      const { m } = await correr(pasos(QUIERE, 'la tercera', texto), { crmExtra: doble.crm });
      try {
        const alModelo = JSON.stringify(m.peticiones);
        assert.doesNotMatch(alModelo, /laura|gomez|perez|52323819|1020345678/i);
      } finally {
        await m.cerrar();
      }
    });
  }
});

describe(' B4: la oferta nunca es sin fin', () => {
  const casos: [string, string[]][] = [
    ['«el viernes» ×6', [QUIERE, 'el viernes', 'el viernes', 'el viernes', 'el viernes', 'el viernes', 'el viernes']],
    ['«ninguno, mejor el viernes» ×5', [QUIERE, 'ninguno, mejor el viernes', 'ninguno, mejor el viernes', 'ninguno, mejor el viernes', 'ninguno, mejor el viernes', 'ninguno, mejor el viernes']],
    ['«a las 7 pm» ×5', [QUIERE, 'a las 7 pm', 'a las 7 pm', 'a las 7 pm', 'a las 7 pm', 'a las 7 pm']],
    ['un día nuevo en cada mensaje (tope total)', [QUIERE, 'el martes', 'el miércoles', 'el jueves', 'el viernes', 'el sábado', 'el lunes']],
  ];
  for (const [nombre, textos] of casos) {
    it(`${nombre}: a una asesora con agenda-asesora y nota; como mucho 4 ofertas`, async () => {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos(...textos), { crmExtra: doble.crm, quitarEtiqueta: true });
      try {
        const i = salidas.findIndex((s) => s.motivo === 'agendar_incompleto');
        assert.ok(i >= 0, salidas.map((s) => `${s.texto} → ${s.motivo}`).join('\n'));
        assert.ok(etiquetas(salidas[i]!).includes('agenda-asesora'));
        assert.ok(salidas[i]!.notas.length > 0, 'con nota');
        assert.ok(salidas.filter((s) => ofrecidas(s).length > 0).length <= 4, 'como mucho 4 ofertas');
      } finally {
        await m.cerrar();
      }
    });
  }
});

describe(' O1: con franjas ofrecidas después de la reserva, no se resume la vieja', () => {
  it('resumen → «mejor el viernes» → «sí»: no vuelve a resumir el martes', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS, 'mejor el viernes', 'sí'), { crmExtra: doble.crm });
    try {
      const s = salidas[4]!;
      assert.doesNotMatch(leido(s), /mañana a las 12:00/, leido(s));
      assert.ok(!esResumen(s) || !leido(s).includes('12:00'));
      assert.deepEqual(confirmadas(doble), []);
    } finally {
      await m.cerrar();
    }
  });

  it('resumen → «mejor el viernes» → «ninguno me sirve» → «la primera» → «sí»: nunca confirma el martes 12:00', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS, 'mejor el viernes', 'ninguno me sirve', 'la primera', 'sí'), { crmExtra: doble.crm });
    try {
      assert.ok(ofrecidas(salidas[4]!).length > 0, `«ninguno me sirve» ofrece otras: ${leido(salidas[4]!)}`);
      assert.ok(!confirmadas(doble).includes(reservaDe(doble, TERCERA)!), 'nunca la del martes 12:00');
    } finally {
      await m.cerrar();
    }
  });
});

/** Un doble del modelo que, en cada turno, anota «agendar» para el equipo y después responde `texto`. */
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

describe(' O4: ia-agendando con la consulta del calendario del mismo turno', () => {
  it('el primer mensaje lo toma el modelo y marca «agendar» sin consulta previa: con el calendario encendido, ia-agendando sin nota', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos('¿cuánto dura la asesoría de plan premium?'), {
      crmExtra: doble.crm,
      antes: (mm) => modeloQueAnotaAgendar(mm, 'Dura unos 30 minutos. ¿Te ayudo a agendarla?'),
    });
    try {
      const s = salidas[0]!;
      assert.equal(s.motivo, 'agendar');
      assert.deepEqual(etiquetas(s), ['ia-agendando']);
      assert.deepEqual(s.notas.filter((n) => /sigue atendiendo|para el equipo/.test(n)), []);
    } finally {
      await m.cerrar();
    }
  });
});

describe(' O5: si el CRM falla a mitad de la agenda, a una asesora (visible)', () => {
  it('«la tercera» con el calendario sin responder: agenda-asesora y nota, no «¿Qué día te queda mejor…?»', async () => {
    const doble = conAgenda();
    let llamadas = 0;
    const crm = {
      ...doble.crm,
      agendaIaFranjas: async (q: Parameters<NonNullable<typeof doble.crm.agendaIaFranjas>>[0]) => {
        llamadas += 1;
        if (llamadas >= 2) throw new Error('sin respuesta (doble)');
        return doble.crm.agendaIaFranjas!(q);
      },
    };
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera'), { crmExtra: crm, quitarEtiqueta: true });
    try {
      const s = salidas[1]!;
      assert.equal(s.estado, 'escalado', `${s.motivo}: ${leido(s)}`);
      assert.ok(etiquetas(s).includes('agenda-asesora'), etiquetas(s).join(','));
      assert.ok(s.notas.length > 0);
      assert.doesNotMatch(leido(s), /qué día te queda mejor/i);
    } finally {
      await m.cerrar();
    }
  });
});
