/**
 * (sandbox, conversación 257): ofrecidas hoy 11:00, hoy 1:00 p. m. y mañana 9:00 a. m., «para mañana
 * en la tarde» apartaba mañana a las 9:00 a. m.: el día coincidía con UNA sola ofrecida y la franja pedida no se miraba.
 * Un día (o un orden) que señala una opción que contradice la franja o el rango pedido en el mismo mensaje no la elige.
 * Todo sintético. Reloj del motor: lunes, 10:00 en la ciudad del negocio (INICIO_MS). «Mañana» = martes 27.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { eleccionEntreOfrecidas } from '../src/motor/agenda-ia';
import { resolverDia, resolverHora } from '../src/motor/agenda-tiempo';
import { datosDeAgenda } from '../src/motor/reglas';
import { normalizar } from '../src/motor/salida';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido } from './apoyo-agenda';
import { INICIO_MS } from './e-buf-escenario';

/** Como en el sandbox: dos de hoy y una de mañana en la mañana. */
const MEZCLA = ['2026-10-26T12:00:00-05:00', '2026-10-26T13:00:00-05:00', '2026-10-27T09:00:00-05:00'];
const elegir = (texto: string, ofrecidas = MEZCLA) => {
  const d = datosDeAgenda(texto);
  return eleccionEntreOfrecidas(normalizar(texto), ofrecidas, resolverDia(d.dia, new Date(INICIO_MS)), resolverHora(d.hora));
};
const ofrecidasDe = (flags: readonly string[]) => flags.filter((f) => f.startsWith('agenda_ia:ofrecida=')).map((f) => f.slice('agenda_ia:ofrecida='.length));

describe('el día no elige una opción que contradice la franja pedida', () => {
  it('la franja o el rango que no encajan con la única opción de ese día: no se elige', () => {
    for (const t of ['para mañana en la tarde', 'mañana en la tarde', 'mañana por la tarde', 'el martes en la tarde', 'mañana tarde', 'mañana despues de las 3', 'la tercera, en la tarde']) {
      assert.equal(elegir(t), null, t);
    }
  });

  it('lo que sí encaja se sigue eligiendo', () => {
    assert.equal(elegir('para mañana'), MEZCLA[2]);
    assert.equal(elegir('mañana en la mañana'), MEZCLA[2]);
    assert.equal(elegir('mañana temprano'), MEZCLA[2]);
    assert.equal(elegir('la tercera'), MEZCLA[2]);
    assert.equal(elegir('la de la tarde', ['2026-10-26T09:00:00-05:00', '2026-10-26T13:00:00-05:00']), '2026-10-26T13:00:00-05:00');
    assert.equal(elegir('hoy en la tarde', ['2026-10-26T13:00:00-05:00', '2026-10-27T09:00:00-05:00']), '2026-10-26T13:00:00-05:00');
  });

  it('de punta a punta: no aparta la mañana y ofrece la tarde de mañana', async () => {
    const doble = dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => new Date(INICIO_MS) });
    const { salidas, m } = await correr([{ texto: 'hola, quiero agendar una asesoría' }, { texto: 'para mañana en la tarde' }], { crmExtra: doble.crm });
    try {
      const antes = ofrecidasDe(salidas[0]!.flags);
      const apartadas = doble.llamadas.filter((l) => l.ruta === 'apartar').map((l) => (l.cuerpo as { inicio: string }).inicio);
      const manana = antes.filter((iso) => iso.startsWith('2026-10-27'));
      // El caso solo prueba algo si mañana había UNA opción, en la mañana (como en el sandbox).
      if (manana.length === 1 && Number(manana[0]!.slice(11, 13)) < 12) {
        assert.ok(!apartadas.includes(manana[0]!), `apartó ${apartadas.join(', ')}; ofrecidas: ${antes.join(', ')}`);
      }
      for (const iso of apartadas) assert.ok(iso.startsWith('2026-10-27') && Number(iso.slice(11, 13)) >= 12, `apartó ${iso}`);
      const nuevas = ofrecidasDe(salidas[1]!.flags);
      assert.ok(apartadas.length > 0 || (nuevas.length > 0 && nuevas.every((iso) => iso.startsWith('2026-10-27') && Number(iso.slice(11, 13)) >= 12)), `${leido(salidas[1]!)} · ${nuevas.join(', ')}`);
    } finally {
      await m.cerrar();
    }
  });
});
