/**
 * «¿Esos datos son tuyos?» solo con una afirmación corta, moverla /
 * reprogramarla tras el resumen (O1), «es de mi <pariente>» sin falsos positivos (O2), la oferta del seguimiento con la cita
 * ya pasada (M1) y el cierre «¿Cuál de los horarios prefieres?» con horarios ya ofrecidos (M2). Todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RespuestaModelo } from '../src/llm/cliente';
import { conCierreDeLosHorarios } from '../src/llm/agente-llm';
import { TEXTO_CUAL_DE_LOS_HORARIOS, TEXTO_SEGUIMIENTO_OFERTA_VENCIDA } from '../src/motor/agenda-ia';
import { citaDeUnPariente } from '../src/motor/senales';
import { pideOtroMomento } from '../src/motor/reglas';
import { normalizar } from '../src/motor/salida';
import { textoSeguimientoAgenda } from '../src/turnos/seguimiento';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido, type SalidaPaso } from './apoyo-agenda';
import { INICIO_MS } from './e-buf-escenario';

const AHORA = new Date(INICIO_MS);
const conAgenda = () => dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA, diasCerrados: { '2026-11-02': 'festivo', '2026-11-16': 'festivo' } });
const pasos = (...textos: string[]) => textos.map((texto) => ({ texto }));
const ofrecidas = (s: SalidaPaso) => s.flags.filter((f) => f.startsWith('agenda_ia:ofrecida=')).map((f) => f.slice('agenda_ia:ofrecida='.length));
const traza = (salidas: SalidaPaso[]) => salidas.map((x) => `${x.motivo}:${leido(x).slice(0, 40)}`).join(' | ');
const QUIERE = 'quiero agendar una asesoría de plan premium';
const DATOS = 'Laura Gómez Pérez, CC 52323819, tengo 34 años';
const PAR = 'quiero agendar una asesoría de plan premium, mi hermana me la recomendó';
const MAMA = 'la asesoría de plan premium es de mi mamá, quiero agendarla';
const TUYOS = '¿Esos datos son tuyos? 🌸';

describe(': a «¿Esos datos son tuyos?» solo vale una afirmación corta', () => {
  const casos: [string, string[], number, 'asesora' | 'confirma' | 'sin_confirmar'][] = [
    // [nombre, pasos, índice de la salida que responde a «¿Esos datos son tuyos?», resultado]
    ['par: mayor suelto → otro nombre con CC y mayor', [PAR, 'la tercera', 'Laura Gómez Pérez, CC 52323819, 34 años', 'Ana Ruiz Pérez, CC 1098765432, 34 años', 'sí'], 3, 'asesora'],
    ['par: mayor suelto → otro nombre con CC', [PAR, 'la tercera', 'Laura Gómez Pérez, CC 52323819, 34 años', 'Ana Ruiz Pérez, CC 1098765432', 'sí'], 3, 'asesora'],
    ['mamá: 1.ª → otro nombre con CC', [MAMA, 'la tercera', DATOS, 'Ana Ruiz Pérez, CC 1098765432', 'sí'], 3, 'asesora'],
    ['mamá: 1.ª → los de ella: otro nombre', [MAMA, 'la tercera', DATOS, 'los de ella son Ana Ruiz Pérez, CC 1098765432', 'sí'], 3, 'asesora'],
    ['mamá: 1.ª → no, Ana Ruiz…', [MAMA, 'la tercera', DATOS, 'no, Ana Ruiz Pérez, CC 1098765432', 'sí'], 3, 'sin_confirmar'],
    ['mamá: 1.ª → el mismo nombre con la fecha (decisión: solo la afirmación corta)', [MAMA, 'la tercera', DATOS, 'Laura Gómez Pérez, nací el 3/4/1990', 'sí'], 3, 'asesora'],
    ['mamá: 1.ª → «sí»', [MAMA, 'la tercera', DATOS, 'sí', 'sí'], 3, 'confirma'],
    ['mamá: 1.ª → «sí, son míos»', [MAMA, 'la tercera', DATOS, 'sí, son míos', 'sí'], 3, 'confirma'],
    ['mamá: 1.ª → «yo»', [MAMA, 'la tercera', DATOS, 'yo', 'sí'], 3, 'confirma'],
    ['mamá: 1.ª → «son de ella»', [MAMA, 'la tercera', DATOS, 'son de ella', 'sí'], 3, 'asesora'],
    ['par: solo el nombre → completa con CC y mayor (datos en partes)', [PAR, 'la tercera', 'Laura Gómez Pérez', 'CC 52323819, 34 años', 'sí'], 3, 'confirma'],
    ['par: solo el nombre → otro nombre con CC', [PAR, 'la tercera', 'Laura Gómez Pérez', 'Ana Ruiz Pérez, CC 1098765432, 34 años', 'sí'], 3, 'asesora'],
    ['par: solo el nombre → «los de ella son CC …»', [PAR, 'la tercera', 'Laura Gómez Pérez', 'los de ella son CC 1098765432, tiene 34 años', 'sí'], 3, 'asesora'],
  ];
  for (const [nombre, t, i, esperado] of casos) {
    it(nombre, async () => {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos(...t), { crmExtra: doble.crm });
      try {
        assert.equal(leido(salidas[i - 1]!), TUYOS, traza(salidas));
        const confirmada = doble.llamadas.some((l) => l.ruta === 'confirmar');
        if (esperado === 'confirma') assert.ok(salidas.some((s) => s.motivo === 'agenda_ia_confirmada'), traza(salidas));
        if (esperado === 'asesora') {
          assert.equal(salidas[i]!.motivo, 'agenda_otra_persona', traza(salidas));
          assert.ok(!confirmada, traza(salidas));
        }
        if (esperado === 'sin_confirmar') assert.ok(!confirmada, traza(salidas));
      } finally {
        await m.cerrar();
      }
    });
  }
});

describe('O1: moverla o reprogramarla tras el resumen ofrece franjas', () => {
  it('puras', () => {
    for (const t of ['quiero reprogramarla', 'mejor muévela', '¿la puedo mover?', '¿puedo moverla para el jueves?', '¿se puede cambiar la hora?', 'otra hora el mismo día', 'reagendemosla'])
      assert.equal(pideOtroMomento(normalizar(t)), true, t);
    for (const t of ['no me puedo mover temprano', 'no puedo moverme de la casa ese día', 'sí, pero no me puedo mover temprano']) assert.equal(pideOtroMomento(normalizar(t)), false, t);
  });
  for (const x of ['quiero reprogramarla', 'mejor muévela', '¿la puedo mover?']) {
    it(`«${x}» → tres franjas sin la de la reserva; «la primera» → resumen → «sí» confirma la nueva`, async () => {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS, x, 'la primera', 'sí'), { crmExtra: doble.crm });
      try {
        assert.notEqual(salidas[3]!.motivo, 'gestion_cita', traza(salidas));
        assert.equal(ofrecidas(salidas[3]!).length, 3, traza(salidas));
        assert.ok(!ofrecidas(salidas[3]!).includes(ofrecidas(salidas[0]!)[2]!));
        assert.ok(salidas.some((s) => s.motivo === 'agenda_ia_confirmada'), traza(salidas));
      } finally {
        await m.cerrar();
      }
    });
  }
  it('«no me puedo mover temprano» sigue siendo una espera (sin verbo de cambio de cita)', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS, 'no me puedo mover temprano'), { crmExtra: doble.crm });
    try {
      assert.equal(ofrecidas(salidas[3]!).length, 0, traza(salidas));
      assert.ok(!doble.llamadas.some((l) => l.ruta === 'confirmar'));
    } finally {
      await m.cerrar();
    }
  });
});

describe('O2: «es de mi <pariente>» con el verbo y sin pasado', () => {
  it('puras', () => {
    for (const t of ['la asesoría es de mi mamá', 'es de mi hija', 'esa es de mi esposo', 'son de mi hija', 'la asesoría de plan premium es de mi mamá, quiero agendarla']) assert.equal(citaDeUnPariente(normalizar(t)), true, t);
    for (const t of ['el servicio de mi mamá salió bien', 'la cita de mi hermana fue ayer', 'el número es de mi esposo', 'la cita es de mi mamá, fue ayer']) assert.equal(citaDeUnPariente(normalizar(t)), false, t);
  });
});

describe('M1: el seguimiento con la cita a menos de 2 h o pasada ofrece franjas nuevas', () => {
  it('resumen, espera y datos', () => {
    const RES = ['agenda', 'agenda_en_curso', 'agenda_ia:agendando', 'agenda_ia:pide_confirmar', 'agenda_ia:pide_confirmar=2026-11-05T15:00:00-05:00', 'agenda_pregunta:confirmar_ia'];
    const DAT = ['agenda', 'agenda_en_curso', 'agenda_ia:agendando', 'agenda_ia:pide_datos', 'agenda_ia:apartada', 'agenda_ia:reserva=r1', 'agenda_ia:inicio=2026-11-05T09:00:00-05:00', 'agenda_pregunta:perfil_ia:documento'];
    assert.equal(textoSeguimientoAgenda('resumen', RES, [], new Date('2026-11-05T21:00:00Z')), TEXTO_SEGUIMIENTO_OFERTA_VENCIDA, 'pasada');
    assert.equal(textoSeguimientoAgenda('resumen', RES, [], new Date('2026-11-05T19:30:00Z')), TEXTO_SEGUIMIENTO_OFERTA_VENCIDA, 'a menos de 2 h');
    assert.equal(textoSeguimientoAgenda('datos', DAT, [DAT], new Date('2026-11-05T14:30:00Z')), TEXTO_SEGUIMIENTO_OFERTA_VENCIDA, 'datos con la reserva a menos de 2 h');
  });
});

describe('M2: con horarios ofrecidos, el cierre es «¿Cuál de los horarios prefieres?»', () => {
  const agenda = { enCurso: true, ofrecidasIa: ['2026-10-27T12:00:00-05:00'], ultimaPregunta: 'franja' } as never;
  const r = (texto: string, escalar = false) => ({ texto, escalar, flags: [] as string[], voz: null, redactadoPor: 'modelo', historial: null }) as never;
  it('puras: se cambia el cierre; sin horarios ofrecidos o en la oferta misma, no', () => {
    const fuera = conCierreDeLosHorarios({ agenda }, r('La asesoría cuesta $300.000 y se abona al servicio. ¿Te ayudo a agendar tu asesoría?')) as { texto: string };
    assert.equal(fuera.texto, `La asesoría cuesta $300.000 y se abona al servicio. ${TEXTO_CUAL_DE_LOS_HORARIOS}`);
    const sinOferta = conCierreDeLosHorarios({ agenda: { enCurso: true, ofrecidasIa: [], ultimaPregunta: 'perfil_ia' } as never }, r('Cuesta $300.000. ¿Te ayudo a agendar tu asesoría?')) as { texto: string };
    assert.match(sinOferta.texto, /¿Te ayudo a agendar/);
    const oferta = conCierreDeLosHorarios({ agenda, ofertaAgendaIa: { texto: 'x', inicios: [] } }, r('¿Te ayudo a agendar tu asesoría?')) as { texto: string };
    assert.match(oferta.texto, /¿Te ayudo a agendar/);
  });
  it('flujo: oferta → «¿cuánto cuesta?» (el modelo cierra ofreciendo agendar) → el cierre pregunta por los horarios', async () => {
    const modelo = (): RespuestaModelo => ({ mensaje: { role: 'assistant', content: 'La asesoría cuesta $300.000 y se abona al servicio. ¿Te ayudo a agendar tu asesoría?' }, tokensEntrada: 1, tokensSalida: 1 });
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, '¿cuánto cuesta?', 'la tercera'), { crmExtra: doble.crm, modeloCompleto: modelo });
    try {
      assert.ok(ofrecidas(salidas[0]!).length > 0, traza(salidas));
      assert.ok(!/¿Te ayudo a agendar/.test(leido(salidas[1]!)), leido(salidas[1]!));
      assert.ok(leido(salidas[1]!).endsWith(TEXTO_CUAL_DE_LOS_HORARIOS), leido(salidas[1]!));
    } finally {
      await m.cerrar();
    }
  });
  it('flujo: oferta → «¿dónde quedan?» (texto fijo) → el cierre pregunta por los horarios', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, '¿dónde quedan?'), { crmExtra: doble.crm });
    try {
      assert.ok(!/¿Te ayudo a agendar/.test(leido(salidas[1]!)), leido(salidas[1]!));
    } finally {
      await m.cerrar();
    }
  });
});
