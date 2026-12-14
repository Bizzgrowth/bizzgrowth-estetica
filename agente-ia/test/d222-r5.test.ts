/**
 * (parte de agenda-franjas-nuevas-y-si-explicito.test.ts, partida en la para que cada archivo sea un proceso con pocas bases
 * PGlite: el aborto de V8 salía con 128 casos en un proceso): la acompañantes (B1), O1, O2, O3 y E.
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

describe('B1: quien la acompaña y también quiere cita', () => {
  const traza = (salidas: SalidaPaso[]) => salidas.map((x) => `${x.motivo}:${leido(x).slice(0, 40)}`).join(' | ');
  for (const primero of [`${QUIERE}, mi hija me acompaña y también quiere una asesoría`, `${QUIERE}, mi hija me acompaña y quiere cita`]) {
    it(`«${primero.slice(QUIERE.length + 2)}» → varias personas, sin confirmar`, async () => {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos(primero, 'la tercera', DATOS, 'sí'), { crmExtra: doble.crm });
      try {
        assert.ok(salidas.some((s) => s.motivo === 'varias_personas'), traza(salidas));
        assert.ok(!doble.llamadas.some((l) => l.ruta === 'confirmar'));
      } finally {
        await m.cerrar();
      }
    });
  }
  it('tras el resumen: «mi mamá me acompaña y también quiere cita» → varias personas', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS, 'mi mamá me acompaña y también quiere cita', 'sí'), { crmExtra: doble.crm });
    try {
      assert.equal(salidas[3]!.motivo, 'varias_personas', traza(salidas));
      assert.ok(!doble.llamadas.some((l) => l.ruta === 'confirmar'));
    } finally {
      await m.cerrar();
    }
  });
  it('control: «…, mi mamá me acompaña» confirma la de quien escribe', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(`${QUIERE}, mi mamá me acompaña`, 'la tercera', DATOS, 'sí'), { crmExtra: doble.crm });
    try {
      assert.ok(salidas.some((s) => s.motivo === 'agenda_ia_confirmada'), traza(salidas));
    } finally {
      await m.cerrar();
    }
  });
});

describe('O1, O2, O3 y E', () => {
  const traza = (salidas: SalidaPaso[]) => salidas.map((x) => `${x.motivo}:${leido(x).slice(0, 40)}`).join(' | ');
  it('O1: «la asesoría es de mi mamá» antes + sus datos con la edad en 1.ª persona → «¿Esos datos son tuyos?»; «sí» sigue', async () => {
    assert.equal(citaDeUnPariente(normalizar('la asesoría de plan premium es de mi mamá, quiero agendarla')), true);
    assert.equal(citaDeUnPariente(normalizar('mi hermana me la recomendó')), false);
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos('la asesoría de plan premium es de mi mamá, quiero agendarla', 'la tercera', DATOS, 'sí', 'sí'), { crmExtra: doble.crm });
    try {
      assert.match(leido(salidas[1]!), /¿La asesoría es para ti o para otra persona\?/, traza(salidas));
      assert.equal(leido(salidas[2]!), '¿Esos datos son tuyos? 🌸', traza(salidas));
      assert.ok(salidas.some((s) => s.motivo === 'agenda_ia_confirmada'), traza(salidas));
    } finally {
      await m.cerrar();
    }
  });

  it('O2: tras el resumen, «¿se puede cambiar la hora?» ofrece franjas; «la segunda» → resumen nuevo → «sí» confirma la nueva', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS, '¿se puede cambiar la hora?', 'la segunda', 'sí'), { crmExtra: doble.crm });
    try {
      const otras = ofrecidas(salidas[3]!);
      assert.equal(otras.length, 3, traza(salidas));
      assert.ok(!otras.includes(ofrecidas(salidas[0]!)[2]!), 'sin la hora de la reserva');
      assert.match(leido(salidas[4]!), /^Te confirmo tu asesoría/, traza(salidas));
      assert.ok(salidas.some((s) => s.motivo === 'agenda_ia_confirmada'), traza(salidas));
    } finally {
      await m.cerrar();
    }
  });

  it('O2: «otra hora el mismo día» ofrece solo franjas de ese día', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS, 'otra hora el mismo día'), { crmExtra: doble.crm });
    try {
      const reservada = ofrecidas(salidas[0]!)[2]!;
      const otras = ofrecidas(salidas[3]!);
      assert.ok(otras.length > 0, traza(salidas));
      assert.ok(otras.every((o) => enZonaNegocio(new Date(o)).fecha === enZonaNegocio(new Date(reservada)).fecha), `${reservada} → ${otras.join(', ')}`);
      assert.ok(!otras.includes(reservada));
    } finally {
      await m.cerrar();
    }
  });

  it('O3: los datos en partes tras «¿Esos datos son tuyos?» cuentan como «sí»', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(PAR_R5, 'la tercera', 'Laura Gómez Pérez', 'CC 52323819, 34 años', 'sí'), { crmExtra: doble.crm });
    try {
      assert.equal(leido(salidas[2]!), '¿Esos datos son tuyos? 🌸', traza(salidas));
      assert.notEqual(salidas[3]!.motivo, 'agenda_otra_persona', traza(salidas));
      assert.ok(salidas.some((s) => s.motivo === 'agenda_ia_confirmada'), traza(salidas));
    } finally {
      await m.cerrar();
    }
  });

  it('O3: «tengo 34» (sin «años») es la edad en primera persona: sin «¿Esos datos son tuyos?» ni volver a pedir la edad', async () => {
    assert.equal(edadEnPrimeraPersona(normalizar('Laura Gómez Pérez, CC 52323819, tengo 34')), true);
    assert.equal(edadEnPrimeraPersona(normalizar('tengo 2 hijos')), false);
    assert.equal(edadEnPrimeraPersona(normalizar('tengo 15')), false);
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(PAR_R5, 'la tercera', 'Laura Gómez Pérez, CC 52323819, tengo 34', 'sí'), { crmExtra: doble.crm });
    try {
      assert.ok(!salidas.some((s) => /Esos datos son tuyos|mayor de edad/.test(leido(s))), traza(salidas));
      assert.equal(salidas[3]!.motivo, 'agenda_ia_confirmada', traza(salidas));
    } finally {
      await m.cerrar();
    }
  });

  it('E: sin el año en las fechas del modelo, y la línea de fecha lo pide', () => {
    const ahora = new Date('2026-11-12T15:00:00Z');
    assert.equal(sinElAnio('Hoy (jueves 12 de noviembre de 2026) a la 1:00 p. m.', ahora), 'Hoy (jueves 12 de noviembre) a la 1:00 p. m.');
    assert.equal(sinElAnio('el 5 de enero de 2027', ahora), 'el 5 de enero');
    assert.equal(sinElAnio('nací el 3 de mayo de 1990', ahora), 'nací el 3 de mayo de 1990');
    assert.match(fechaParaElModelo(ahora), /no pongas el año/);
  });

  it('B2: el turno guarda la bandeja de la conversación', async () => {
    const doble = conAgenda();
    const { m } = await correr(pasos(QUIERE), { crmExtra: doble.crm });
    try {
      const r = (await (m.db as unknown as { query: (s: string) => Promise<{ rows: { inbox_id: string | null }[] }> }).query(`SELECT inbox_id::text AS inbox_id FROM conversaciones c WHERE EXISTS (SELECT 1 FROM turnos t WHERE t.chatwoot_conversacion_id = c.chatwoot_conversacion_id)`)).rows;
      assert.ok(r.length > 0 && r.every((x) => x.inbox_id === '3'), JSON.stringify(r));
    } finally {
      await m.cerrar();
    }
  });
});
const PAR_R5 = 'quiero agendar una asesoría de plan premium, mi hermana me la recomendó';
