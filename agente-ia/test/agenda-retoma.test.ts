/**
 * (conversación 32 del sandbox): la agenda pasó a una asesora por datos incompletos
 * (`agenda_ia_sin_datos`), la asesora la devolvió a la IA y el cliente dio después lo que faltaba. Antes, el traspaso
 * cortaba la agenda: la reserva apartada se perdía de vista, lo contestaba el modelo como charla y la cita quedaba sin
 * confirmar. Ahora, con la reserva todavía apartada y la conversación devuelta al bot DESPUÉS del traspaso, los datos
 * entran a la agenda y siguen al resumen y la confirmación. Todo sintético: ningún dato de un cliente real.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { agendaDeTurnos } from '../src/turnos/casos-turno';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido } from './apoyo-agenda';
import { INICIO_MS } from './e-buf-escenario';

const AHORA = new Date(INICIO_MS);
const conAgenda = () => dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA, diasCerrados: { '2026-11-02': 'festivo', '2026-11-16': 'festivo' } });
const pasos = (...textos: string[]) => textos.map((texto) => ({ texto }));
const QUIERE = 'quiero agendar una asesoría de plan premium';

type Montaje = Awaited<ReturnType<typeof correr>>['m'];
async function escribir(m: Montaje, texto: string, enS: number, id: string): Promise<{ enviado: string; flags: string[]; motivo: string | null }> {
  const t = m.trabajo({ conversacion: '9281', texto, enS } as never, id);
  await m.rafaga.anotar(t.conversacionId, t.mensajeId, t.texto, Date.parse(t.creadoEn ?? '') || Date.now());
  const antes = m.llamadas.length;
  await m.casos.procesar(t);
  const fila = (
    await (m.db as unknown as { query: (s: string, p?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> }).query(`SELECT flags, motivo FROM turnos WHERE chatwoot_mensaje_id = $1`, [t.mensajeId])
  ).rows[0];
  const enviado = m.llamadas
    .slice(antes)
    .filter((l) => l.metodo === 'enviar')
    .map((l) => String(l.args[0]))
    .join('\n');
  return { enviado, flags: ((fila?.['flags'] as string[] | null) ?? []).map(String), motivo: (fila?.['motivo'] as string | null) ?? null };
}

/**
 * (`p67-agenda-retoma` intermitente con la suite completa: el «sí» no confirmaba). PGlite fecha `now()` con
 * milisegundos: si el mensaje que sigue a la devolución entra en el mismo milisegundo, su turno queda con `recibido_en`
 * igual a `devuelta_al_bot_en` y `resumenEsLoUltimo` (el resumen tiene que ser POSTERIOR a la devolución) lo descarta: se
 * reenvía el resumen. Con una base de verdad (microsegundos) y una persona que devuelve la conversación antes de que la
 * cliente escriba, no pasa. La prueba devuelve la conversación y espera a que el reloj de la base avance.
 */
async function devolverAlBot(m: Montaje): Promise<void> {
  await m.casos.devolverAlBot('9281', true);
  const db = m.db as unknown as { query: (s: string) => Promise<{ rows: Record<string, unknown>[] }> };
  const avanzo = async () => (await db.query(`SELECT now() > devuelta_al_bot_en AS ya FROM conversaciones WHERE chatwoot_conversacion_id = '9281'`)).rows[0]?.['ya'] === true;
  while (!(await avanzo())) await new Promise((r) => setTimeout(r, 1));
}

describe('tras pasar a una asesora por datos incompletos, la agenda se retoma si vuelve a la IA', () => {
  it('caso de la conversación 32: sin datos → asesora → devuelta → da sus datos → resumen → «sí» confirma la misma reserva', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la segunda', 'ok', 'ok'), { crmExtra: doble.crm, quitarEtiqueta: true });
    try {
      assert.equal(salidas[3]!.motivo, 'agenda_ia_sin_datos', leido(salidas[3]!));
      assert.deepEqual([...doble.estados.values()], ['apartada']);
      await devolverAlBot(m);
      const datos = await escribir(m, 'Laura Gómez Pérez, CC 52323819, tengo 23 años', 900, '79101');
      assert.match(datos.enviado, /^Te confirmo tu asesoría/, datos.enviado);
      assert.ok(datos.flags.some((f) => f.startsWith('agenda_ia:pide_confirmar=')), datos.flags.join(' '));
      const si = await escribir(m, 'sí', 960, '79102');
      assert.equal(si.motivo, 'agenda_ia_confirmada', si.enviado);
      assert.equal(doble.llamadas.filter((l) => l.ruta === 'confirmar').length, 1);
      assert.equal(doble.llamadas.filter((l) => l.ruta === 'apartar').length, 1, 'confirma la reserva que ya estaba apartada, sin apartar otra');
    } finally {
      await m.cerrar();
    }
  });

  it('sin devolver al bot (sigue con la asesora) la IA no retoma la agenda', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la segunda', 'ok', 'ok'), { crmExtra: doble.crm, quitarEtiqueta: true });
    try {
      assert.equal(salidas[3]!.motivo, 'agenda_ia_sin_datos');
      const datos = await escribir(m, 'Laura Gómez Pérez, CC 52323819, tengo 23 años', 900, '79121');
      assert.doesNotMatch(datos.enviado, /Te confirmo tu asesoría/);
      assert.equal(doble.llamadas.filter((l) => l.ruta === 'confirmar').length, 0);
    } finally {
      await m.cerrar();
    }
  });

  it('agendaDeTurnos (pura): el traspaso por datos incompletos con su reserva no corta la agenda solo si se retoma', () => {
    const apartada = ['agenda', 'agenda_en_curso', 'agenda_ia:apartada', 'agenda_ia:reserva=r-1', 'agenda_ia:inicio=2026-10-27T09:00:00-05:00', 'agenda_ia:pide_datos', 'agenda_pregunta:perfil'];
    const sinDatos = ['agenda', 'agenda_traspasada', 'agenda_ia:reserva=r-1', 'agenda_ia:inicio=2026-10-27T09:00:00-05:00', 'agenda_perfil_sin_respuesta', 'agenda:servicio=plan premium'];
    const filas = [{ flags: sinDatos }, { flags: ['agenda_ia:pide_datos', 'agenda_en_curso', 'agenda_pregunta:perfil'] }, { flags: apartada }];
    assert.equal(agendaDeTurnos(filas)?.reservaIa ?? null, null, 'sin retomar, el traspaso corta como antes');
    const retomada = agendaDeTurnos(filas, undefined, { retomadaTrasSinDatos: true });
    assert.deepEqual(retomada?.reservaIa, { id: 'r-1', inicio: '2026-10-27T09:00:00-05:00' });
    assert.equal(retomada?.enCurso, true);
    assert.equal(retomada?.peticionesDatosIa ?? 0, 0, 'las peticiones de antes del traspaso no cuentan para el tope');
    assert.equal(retomada?.ultimaPregunta, 'perfil', 'lo que responda se lee como respuesta a la petición de los datos');
    assert.equal(retomada?.repeticiones, 1, 'la pregunta cuenta una vez, no las dos de antes del traspaso');
    // Otro traspaso (varias personas: reserva pendiente) no se retoma.
    const varias = [{ flags: ['agenda', 'agenda_traspasada', 'agenda_ia:reserva_pendiente', 'agenda_ia:reserva=r-1', 'agenda_ia:inicio=2026-10-27T09:00:00-05:00'] }, { flags: apartada }];
    assert.equal(agendaDeTurnos(varias, undefined, { retomadaTrasSinDatos: true })?.reservaIa ?? null, null);
  });
});
