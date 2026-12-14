/**
 * (parte de agenda-franjas-nuevas-y-si-explicito.test.ts, partida en la para que cada archivo sea un proceso con pocas bases
 * PGlite: el aborto de V8 salía con 128 casos en un proceso): la confirmación explícita (B2), elegir entre las franjas nuevas (B1) y las puras.
 * Todo sintético: ningún dato de un cliente real.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MensajeModelo, RespuestaModelo } from '../src/llm/cliente';
import { afirmaConfirmar, niegaOEspera, rangoDeHora } from '../src/motor/agenda-ia';
import { paraElModelo, textoSinElPerfil } from '../src/motor/agenda-perfil';
import { conElDiaReal, enZonaNegocio, fechaParaElModelo, relojAgenda, sinElAnio } from '../src/motor/agenda-tiempo';
import { Seguimiento } from '../src/turnos/seguimiento';
import { datosDeAgenda } from '../src/motor/reglas';
import { unSoloSaludo } from '../src/turnos/formato';
import { agendaDeTurnos } from '../src/turnos/casos-turno';
import { citaParaOtraPersona, diceParaMi, mencionaPariente, paraMiYOtra, soloQuienLaAcompana, citaDeUnPariente, edadEnPrimeraPersona } from '../src/motor/senales';
import { normalizar } from '../src/motor/salida';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido, type SalidaPaso } from './apoyo-agenda';
import { INICIO_MS } from './e-buf-escenario';

const AHORA = new Date(INICIO_MS);
const conAgenda = () => dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA, diasCerrados: { '2026-11-02': 'festivo', '2026-11-16': 'festivo' } });
const pasos = (...textos: string[]) => textos.map((texto) => ({ texto }));
const etiquetas = (s: SalidaPaso) => s.etiquetas.flat();
const ofrecidas = (s: SalidaPaso) => s.flags.filter((f) => f.startsWith('agenda_ia:ofrecida=')).map((f) => f.slice('agenda_ia:ofrecida='.length));
const QUIERE = 'quiero agendar una asesoría de plan premium';
const TERCERA = '2026-10-27T12:00:00-05:00';
const DATOS = 'Laura Gómez Pérez, CC 52323819, tengo 34 años';

/** Las 12 respuestas del auditor que confirmaban (más variantes de espera). */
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
  'no',
];

describe(' puras', () => {
  it('afirmaConfirmar: solo un «sí» corto y entero; ninguna de las frases del auditor', () => {
    for (const t of ['sí', 'Sí señora', 'dale', 'confirmo', 'sí, confírmala', 'claro que sí', 'ok', 'listo', 'perfecto, gracias', 'Sí por favor']) {
      assert.equal(afirmaConfirmar(normalizar(t)), true, t);
    }
    for (const t of NO_CONFIRMAN) assert.equal(afirmaConfirmar(normalizar(t)), false, t);
    for (const t of ['¿cuánto cuesta?', 'sí, pero mejor a las 3', 'sí, el jueves', 'esa']) assert.equal(afirmaConfirmar(normalizar(t)), false, t);
  });

  it('niegaOEspera: las negativas y esperas del auditor', () => {
    for (const t of NO_CONFIRMAN.filter((x) => x !== 'si puedo voy' && x !== 'esa misma no' && x !== 'claro que no puedo')) assert.equal(niegaOEspera(normalizar(t)), true, t);
    assert.equal(niegaOEspera(normalizar('sí')), false);
  });
});

describe(': la confirmación es siempre explícita', () => {
  it('ninguna de las 12 frases del auditor confirma tras el resumen; la reserva sigue apartada', async () => {
    for (const negativa of NO_CONFIRMAN) {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS, negativa), { crmExtra: doble.crm });
      try {
        const s = salidas[3]!;
        assert.notEqual(s.motivo, 'agenda_ia_confirmada', negativa);
        assert.ok(!doble.llamadas.some((l) => l.ruta === 'confirmar'), `${negativa}: no llama a confirmar`);
        assert.doesNotMatch(leido(s), /quedó agendada/, negativa);
        assert.deepEqual([...doble.estados.values()], ['apartada'], negativa);
      } finally {
        await m.cerrar();
      }
    }
  });

  // R4b: antes la respuesta al precio terminaba en «¿Te ayudo a agendar…?» y un «sí» respondía a otra
  // cosa (volvía el resumen). Ahora la pregunta se responde y detrás se repite SOLO la petición de confirmar (sin otra
  // pregunta): el «sí» que sigue responde a esa petición y confirma. Lo que no cambia: nunca confirma un «sí» a otra pregunta.
  it('tras el resumen, la respuesta a otra pregunta termina en la petición de confirmar (sola), y el «sí» confirma', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS, '¿y cuánto cuesta la asesoría?', 'sí'), { crmExtra: doble.crm });
    try {
      const precio = leido(salidas[3]!);
      assert.match(precio, /¿Te dejo agendada tu asesoría para mañana a las 12:00 p\. m\.\? Responde sí para confirmar 🌸$/, precio);
      assert.equal((precio.match(/\?/g) ?? []).length, 1, `una sola pregunta: ${precio}`);
      assert.doesNotMatch(precio, /a nombre de|Te confirmo tu asesoría/, 'no el resumen entero');
      assert.equal(salidas[4]!.motivo, 'agenda_ia_confirmada', leido(salidas[4]!));
    } finally {
      await m.cerrar();
    }
  });

  it('nunca confirma en el turno de los datos; tras dos resúmenes sin «sí», a una asesora con la reserva separada', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS, 'mmm', 'aja'), { crmExtra: doble.crm });
    try {
      const [, , r1, r2, asesora] = salidas;
      assert.match(leido(r1!), /^Te confirmo/);
      assert.match(leido(r2!), /^Te confirmo/);
      assert.equal(asesora!.motivo, 'agendar_completo');
      assert.ok(etiquetas(asesora!).includes('agenda-asesora'));
      assert.ok(!etiquetas(asesora!).includes('agendar-asesoria'));
      assert.ok(!doble.llamadas.some((l) => l.ruta === 'confirmar'));
    } finally {
      await m.cerrar();
    }
  });
});

describe(': elegir entre las franjas nuevas confirma la nueva', () => {
  it('«la tercera» → datos → «mejor el viernes» → «la primera» → aparta el viernes, libera el martes, resumen del viernes → «sí» → confirma el viernes', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS, 'mejor el viernes', 'la primera', 'sí'), { crmExtra: doble.crm });
    try {
      const [, , , viernes, elige, si] = salidas;
      const delViernes = ofrecidas(viernes!);
      assert.ok(delViernes.length > 0 && delViernes.every((i) => i.startsWith('2026-10-30T')), delViernes.join(', '));
      assert.match(leido(elige!), /^Te confirmo tu asesoría para el viernes 30 de octubre/);
      assert.ok(elige!.flags.includes(`agenda_ia:pide_confirmar=${delViernes[0]}`));
      assert.equal(si!.motivo, 'agenda_ia_confirmada');
      assert.match(leido(si!), /quedó agendada para el viernes 30 de octubre/);
      const confirmar = doble.llamadas.filter((l) => l.ruta === 'confirmar');
      assert.equal(confirmar.length, 1);
      const viernesReserva = [...doble.apartadas.values()].find((r) => r.ok && r.inicio === delViernes[0])!;
      assert.equal((confirmar[0]!.cuerpo as { reservaId: string }).reservaId, viernesReserva.ok ? viernesReserva.reservaId : '');
      const martes = [...doble.apartadas.values()].find((r) => r.ok && r.inicio === TERCERA)!;
      assert.equal(doble.estados.get(martes.ok ? martes.reservaId : ''), 'liberada');
    } finally {
      await m.cerrar();
    }
  });

  it('sin datos: «la tercera» → «mejor el viernes» → «la primera» → pide los datos para el viernes (no el martes)', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', 'mejor el viernes', 'la primera'), { crmExtra: doble.crm });
    try {
      assert.match(leido(salidas[3]!), /^Te separo el viernes 30 de octubre a las/);
      assert.ok(!doble.llamadas.some((l) => l.ruta === 'confirmar'));
    } finally {
      await m.cerrar();
    }
  });
});
