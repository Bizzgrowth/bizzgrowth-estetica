/**
 * e2e final con DeepSeek: «la tercera» aparta → datos + «mejor otro día, ¿tienes el sábado?»
 * → la oferta incluía la MISMA hora de la reserva → «la primera» (esa hora) → «¿Cuál de estos prefieres?» → «sí» → otra vez
 * «¿Cuál de estos prefieres?»: bucle, nunca confirmaba. Ahora: (2) con una reserva vigente la oferta no repite su hora;
 * (1) elegir entre las ofrecidas después la hora de la reserva vigente es elegir esa reserva (resumen o datos); (3) el
 * «¿Cuál de estos prefieres?» no sale dos veces seguidas. Todo sintético (la secuencia con el martes del doble).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido, type SalidaPaso } from './apoyo-agenda';
import { INICIO_MS } from './e-buf-escenario';
import { anunciaTraspaso } from '../src/turnos/sin-anunciar';
import { TEXTO_SIN_ELECCION } from '../src/motor/agenda-ia';

const AHORA = new Date(INICIO_MS);
const conAgenda = () => dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA, diasCerrados: { '2026-11-02': 'festivo', '2026-11-16': 'festivo' } });
const pasos = (...textos: string[]) => textos.map((texto) => ({ texto }));
const ofrecidas = (s: SalidaPaso) => s.flags.filter((f) => f.startsWith('agenda_ia:ofrecida=')).map((f) => f.slice('agenda_ia:ofrecida='.length));
const traza = (salidas: SalidaPaso[]) => salidas.map((x) => `${x.motivo}:${leido(x).slice(0, 40)}`).join(' | ');
const CUAL = /^¿Cuál de estos prefieres\?/;
const RESERVADA = '2026-10-27T12:00:00-05:00';
const S4 = ['Quiero agendar asesoría de plan avanzado', 'la tercera', 'Carolina Díaz Mora, cédula 39765432, 34 años. Pero mejor otro día, ¿tienes el martes?'];
type Db = { query: (s: string, p?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };

describe('E2E final S4: «la primera» con la misma hora de la reserva ya no deja un bucle', () => {
  it('la secuencia exacta: la oferta nueva no repite la hora apartada; «la primera» → resumen → «sí» confirma', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(...S4, 'la primera', 'sí'), { crmExtra: doble.crm });
    try {
      assert.equal(ofrecidas(salidas[1]!).length, 0);
      assert.ok(ofrecidas(salidas[2]!).length > 0, traza(salidas));
      assert.ok(!ofrecidas(salidas[2]!).includes(RESERVADA), `la oferta repite la reservada: ${ofrecidas(salidas[2]!).join(', ')}`);
      assert.match(leido(salidas[3]!), /^Te confirmo tu asesoría/, traza(salidas));
      assert.equal(salidas[4]!.motivo, 'agenda_ia_confirmada', traza(salidas));
      assert.ok(!salidas.some((s) => CUAL.test(leido(s))), traza(salidas));
    } finally {
      await m.cerrar();
    }
  });

  it('(1) si la oferta posterior trae la hora de la reserva vigente, elegirla es elegir esa reserva: resumen y «sí» la confirma', async () => {
    const doble = conAgenda();
    const { m } = await correr(pasos(...S4), { crmExtra: doble.crm });
    try {
      const db = m.db as unknown as Db;
      // La oferta posterior con la hora de la reserva en primer lugar (como en el e2e, antes del arreglo 2).
      const fila = (await db.query(`SELECT id, flags FROM turnos WHERE flags ? 'agenda_ia:ofrecidas' ORDER BY recibido_en DESC LIMIT 1`)).rows[0]!;
      const flags = (fila['flags'] as string[]).filter((f) => !f.startsWith('agenda_ia:ofrecida='));
      const nuevas = [RESERVADA, '2026-10-27T08:00:00-05:00', '2026-10-27T10:00:00-05:00'].map((x) => `agenda_ia:ofrecida=${x}`);
      await db.query(`UPDATE turnos SET flags = $2::jsonb WHERE id = $1`, [fila['id'], JSON.stringify([...flags, ...nuevas])]);
      const turno = async (texto: string, id: string, enS: number) => {
        const t = m.trabajo({ conversacion: '9281', texto, enS } as never, id);
        await m.rafaga.anotar(t.conversacionId, t.mensajeId, t.texto, Date.parse(t.creadoEn ?? '') || Date.now());
        const r = await m.casos.procesar(t);
        return { motivo: r.motivo, texto: String(m.llamadas.filter((l) => l.metodo === 'enviar').at(-1)?.args[0] ?? '') };
      };
      const a = await turno('la primera', '79901', 6000);
      assert.match(a.texto, /^Te confirmo tu asesoría para mañana a las 12:00 p\. m\./, a.texto);
      const b = await turno('sí', '79902', 6600);
      assert.equal(b.motivo, 'agenda_ia_confirmada', b.texto);
      assert.equal(doble.llamadas.filter((l) => l.ruta === 'apartar').length, 1, 'no vuelve a apartar la misma hora');
    } finally {
      await m.cerrar();
    }
  });

  it('(3) «¿Cuál de estos prefieres?» no sale dos veces seguidas: con los datos, a una asesora (nunca el resumen de la hora que dejó; auditoría final O2)', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos('Quiero agendar asesoría de plan avanzado', 'la tercera', 'Carolina Díaz Mora, cédula 39765432, 34 años', '¿tienes algo el martes?', 'sí', 'sí', 'sí'), {
      crmExtra: doble.crm,
    });
    try {
      assert.match(leido(salidas[4]!), CUAL, traza(salidas));
      assert.doesNotMatch(leido(salidas[5]!), CUAL, traza(salidas));
      assert.doesNotMatch(leido(salidas[5]!), /^Te confirmo tu asesoría/, traza(salidas));
      // (traspaso interno): pasa al equipo (agendar_completo, con nota) sin anunciárselo a ella.
      assert.equal(leido(salidas[5]!), TEXTO_SIN_ELECCION, traza(salidas));
      assert.ok(!anunciaTraspaso(leido(salidas[5]!)), traza(salidas));
      assert.equal(salidas[5]!.motivo, 'agendar_completo', traza(salidas));
      assert.ok(!salidas.some((s) => s.motivo === 'agenda_ia_confirmada'), traza(salidas));
    } finally {
      await m.cerrar();
    }
  });

  it('(auditoría final O2) «ninguno me sirve, ¿otro día?» → oferta → «sí» → «sí»: a una asesora, nunca el resumen de la hora rechazada', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos('Quiero agendar asesoría de plan avanzado', 'la tercera', 'Carolina Díaz Mora, cédula 39765432, 34 años', 'ninguno me sirve, ¿otro día?', 'sí', 'sí', 'sí'), {
      crmExtra: doble.crm,
    });
    try {
      // El resumen de las 12:00 sale antes del rechazo (paso 3); después del rechazo (paso 4 en adelante), nunca.
      assert.ok(!salidas.slice(4).some((s) => /^Te confirmo tu asesoría/.test(leido(s))), traza(salidas));
      assert.ok(!salidas.some((s) => s.motivo === 'agenda_ia_confirmada'), traza(salidas));
      // al equipo (agendar_completo) sin anunciárselo; ninguna salida le anuncia el traspaso.
      assert.ok(salidas.some((s) => s.motivo === 'agendar_completo'), traza(salidas));
      assert.ok(!salidas.some((s) => anunciaTraspaso(leido(s))), traza(salidas));
    } finally {
      await m.cerrar();
    }
  });

  it('(3) sin los datos: a la segunda, a una asesora con la reserva separada (nunca un bucle)', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos('Quiero agendar asesoría de plan avanzado', 'la tercera', '¿tienes algo el martes?', 'sí', 'sí'), { crmExtra: doble.crm });
    try {
      const cuales = salidas.filter((s) => CUAL.test(leido(s))).length;
      assert.ok(cuales <= 1, traza(salidas));
      assert.ok(!doble.llamadas.some((l) => l.ruta === 'confirmar'));
    } finally {
      await m.cerrar();
    }
  });
});
