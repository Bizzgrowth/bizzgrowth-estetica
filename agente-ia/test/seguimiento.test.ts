/**
 * seguimiento único si el cliente no responde. Datos sintéticos; Chatwoot y CRM de mentira.
 * las correcciones de la auditoría independiente (cada una con su prueba).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { basePGlite } from './apoyo';
import {
  Seguimiento,
  TEXTO_SEGUIMIENTO,
  bandejasDeSeguimiento,
  enHorarioDeSeguimiento,
  etiquetaImpideSeguimiento,
  sesionPermiteSeguimiento,
  turnoPermiteSeguimiento,
  etapaDeAgenda,
  textoSeguimientoAgenda,
  turnoPermiteSeguimientoAgenda,
  notaAgendaEsperando,
} from '../src/turnos/seguimiento';
import { agendaDeTurnos } from '../src/turnos/casos-turno';
import { TEXTO_SEGUIMIENTO_OFERTA_VENCIDA } from '../src/motor/agenda-ia';
import { leerEstadoConversacion } from '../src/turnos/relectura';
import { PodaTurnos } from '../src/turnos/poda';

// Miércoles, 10:00 en la ciudad del negocio (15:00 UTC): en horario. 23:00 en la ciudad del negocio: fuera.
const EN_HORARIO = new Date('2026-11-04T15:00:00Z');
const DE_NOCHE = new Date('2026-11-05T04:00:00Z');

interface Visto { id: string; saliente: boolean; privado: boolean; remitenteTipo: string | null; remitenteId: string | null; actividad?: true }
interface EstadoFalso { estado: string; etiquetas?: string[]; recientes: Visto[]; bandeja?: number; mensajes?: { id: number; tipo: number; privado: boolean; remitenteTipo: string | null }[] }

function chatwootFalso(estado: Record<string, EstadoFalso>, opciones: { sinCruda?: boolean } = {}) {
  const enviados: { conversacion: string; texto: string }[] = [];
  const puerto: Record<string, unknown> = {
    async conversacion(id: string) {
      const e = estado[id];
      if (!e) throw new Error('no existe');
      return { estado: e.estado, asignada: null, recientes: e.recientes, etiquetas: e.etiquetas ?? [] };
    },
    async leerMensajes(id: string) {
      const e = estado[id];
      if (!e) throw new Error('no existe');
      // Sin `mensajes`, como sin token de lectura: decide con `recientes` (la relectura de show).
      return e.mensajes ? e.mensajes.map((m) => ({ ...m, texto: '', creadoEnMs: 0, remitenteId: null, estado: 'sent', adjuntos: [] })) : null;
    },
    async enviar(conversacion: string, texto: string) {
      enviados.push({ conversacion, texto });
      return '999';
    },
  };
  if (!opciones.sinCruda) {
    puerto['conversacionCruda'] = async (id: string) => {
      const e = estado[id];
      if (!e) throw new Error('no existe');
      return { inbox_id: e.bandeja ?? 4, meta: { sender: { id: 9000 + Number(id), phone_number: '+573000000000', name: 'Cliente Ejemplo' } } };
    };
  }
  return { enviados, puerto };
}

/** El CRM de mentira: el corte (pausa) que se le pida, o que no responde. */
function crmFalso(pausa: { global?: boolean; cuenta?: boolean; canal?: boolean } | 'falla' = {}) {
  const pedidas: unknown[] = [];
  return {
    pedidas,
    puerto: {
      async pausa(peticion: unknown) {
        pedidas.push(peticion);
        if (pausa === 'falla') throw new Error('CRM 503');
        return { global: false, cuenta: false, canal: false, ...pausa };
      },
    },
  };
}

const ia = (id: string): Visto => ({ id, saliente: true, privado: false, remitenteTipo: 'agent_bot', remitenteId: '1' });
const cliente = (id: string): Visto => ({ id, saliente: false, privado: false, remitenteTipo: 'contact', remitenteId: '9' });
const asesora = (id: string): Visto => ({ id, saliente: true, privado: false, remitenteTipo: 'user', remitenteId: '14' });

interface Fila { conv: number; horas: number; recibidoHoras?: number; flags?: string[]; motivo?: string | null; estado?: string; escalar?: boolean; convEstado?: string; devueltaHoras?: number }

async function preparar(filas: Fila[]) {
  const { db } = await basePGlite();
  let msj = 1;
  for (const f of filas) {
    await db.query(
      `INSERT INTO conversaciones (chatwoot_conversacion_id, estado, devuelta_al_bot_en)
       VALUES ($1, $2, CASE WHEN $3::int IS NULL THEN NULL ELSE now() - make_interval(mins => $3::int) END) ON CONFLICT DO NOTHING`,
      [f.conv, f.convEstado ?? 'bot', f.devueltaHoras === undefined ? null : Math.round(f.devueltaHoras * 60)],
    );
    await db.query(
      `INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado, motivo, flags, escalar, recibido_en, terminado_en)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5::jsonb, $6, now() - make_interval(mins => $8), now() - make_interval(mins => $7))`,
      [msj++, f.conv, f.estado ?? 'enviado', f.motivo ?? null, JSON.stringify(f.flags ?? []), f.escalar ?? false, Math.round(f.horas * 60), Math.round((f.recibidoHoras ?? f.horas) * 60)],
    );
  }
  return db;
}

const nuevo = (db: unknown, modo: string, cw: { puerto: unknown }, crm: { puerto: unknown } = crmFalso(), bandejas?: number[]) =>
  new Seguimiento(db as never, { seguimiento: modo, ...(bandejas ? { seguimientoBandejas: bandejas } : {}) } as never, cw.puerto as never, crm.puerto as never);

describe('seguimiento si el cliente no responde', () => {

  it('sombra: registra a quién se le escribiría y no envía nada; una sola vez', async () => {
    const db = await preparar([{ conv: 101, horas: 4 }, { conv: 102, horas: 1 }, { conv: 103, horas: 30 }]);
    const cw = chatwootFalso({ '101': { estado: 'pending', recientes: [cliente('1'), ia('2')] } });
    const s = nuevo(db, 'sombra', cw);
    const r = await s.vuelta(EN_HORARIO);
    assert.deepEqual(r, { sombra: 1, enviados: 0, omitidos: 0 });
    assert.equal(cw.enviados.length, 0);
    const r2 = await s.vuelta(EN_HORARIO);
    assert.equal(r2.sombra, 0, 'no se repite');
    const filas = (await db.query(`SELECT chatwoot_conversacion_id::text AS c, modo, motivo FROM seguimientos`)).rows;
    assert.deepEqual(filas, [{ c: '101', modo: 'sombra', motivo: null }]);
  });

  it('encendido: envía el texto fijo una sola vez, en horario y solo si lo último lo dijo la IA', async () => {
    const db = await preparar([
      { conv: 201, horas: 5 },
      { conv: 202, horas: 5 },
      { conv: 203, horas: 5 },
      { conv: 204, horas: 5 },
    ]);
    const cw = chatwootFalso({
      '201': { estado: 'pending', recientes: [cliente('1'), ia('2')] },
      '202': { estado: 'pending', recientes: [ia('1'), cliente('2')] },
      '203': { estado: 'open', recientes: [cliente('1'), ia('2')] },
      '204': { estado: 'pending', etiquetas: ['ia-apagada'], recientes: [cliente('1'), ia('2')] },
    });
    const s = nuevo(db, 'encendido', cw);
    assert.deepEqual(await s.vuelta(DE_NOCHE), { sombra: 0, enviados: 0, omitidos: 0 }, 'de noche no hace nada');
    const r = await s.vuelta(EN_HORARIO);
    assert.deepEqual(r, { sombra: 0, enviados: 1, omitidos: 3 });
    assert.deepEqual(cw.enviados, [{ conversacion: '201', texto: TEXTO_SEGUIMIENTO }]);
    assert.deepEqual(await s.vuelta(EN_HORARIO), { sombra: 0, enviados: 0, omitidos: 0 }, 'nunca dos veces');
  });

  it('una persona respondió después de la IA: no se le escribe', async () => {
    const db = await preparar([{ conv: 401, horas: 5 }]);
    const cw = chatwootFalso({ '401': { estado: 'pending', recientes: [ia('1'), asesora('2')] } });
    const s = nuevo(db, 'encendido', cw);
    assert.deepEqual(await s.vuelta(EN_HORARIO), { sombra: 0, enviados: 0, omitidos: 1 });
    assert.equal(cw.enviados.length, 0);
  });

  it('la bandeja 5 de pruebas (banco) y lo que Chatwoot no devuelve: ni se escribe ni se registra', async () => {
    const db = await preparar([{ conv: 601, horas: 5 }, { conv: 602, horas: 5 }, { conv: 603, horas: 5 }]);
    const cw = chatwootFalso({
      '601': { estado: 'pending', bandeja: 5, recientes: [cliente('1'), ia('2')] },
      '602': { estado: 'pending', bandeja: 4, recientes: [cliente('1'), ia('2')] },
    });
    const s = nuevo(db, 'sombra', cw);
    assert.deepEqual(await s.vuelta(EN_HORARIO), { sombra: 1, enviados: 0, omitidos: 0 });
    const filas = (await db.query(`SELECT chatwoot_conversacion_id::text AS c, modo, motivo FROM seguimientos ORDER BY 1`)).rows;
    assert.deepEqual(filas, [
      { c: '601', modo: 'omitido', motivo: 'otra_bandeja' },
      { c: '602', modo: 'sombra', motivo: null },
      { c: '603', modo: 'omitido', motivo: 'chatwoot_no_responde' },
    ]);
  });

  it('sin hambre: 25 del banco más antiguas y bloqueadas por flags no impiden llegar a la real', async () => {
    const filas = [
      ...Array.from({ length: 25 }, (_, i) => ({ conv: 700 + i, horas: 20 })),
      ...Array.from({ length: 25 }, (_, i) => ({ conv: 800 + i, horas: 19, flags: ['agenda_en_curso'] })),
      { conv: 900, horas: 4 },
    ];
    const db = await preparar(filas);
    const estado: Record<string, EstadoFalso> = { '900': { estado: 'pending', bandeja: 4, recientes: [cliente('1'), ia('2')] } };
    for (let i = 0; i < 25; i++) estado[String(700 + i)] = { estado: 'pending', bandeja: 5, recientes: [cliente('1'), ia('2')] };
    const cw = chatwootFalso(estado);
    const s = nuevo(db, 'sombra', cw);
    let total = 0;
    for (let v = 0; v < 3; v++) total += (await s.vuelta(EN_HORARIO)).sombra;
    assert.equal(total, 1, 'la real (900) llega en pocas vueltas');
    const real = (await db.query(`SELECT modo FROM seguimientos WHERE chatwoot_conversacion_id = 900`)).rows;
    assert.deepEqual(real, [{ modo: 'sombra' }]);
  });

  it('apagado: no lee nada', async () => {
    const db = await preparar([{ conv: 501, horas: 5 }]);
    const cw = chatwootFalso({ '501': { estado: 'pending', recientes: [cliente('1'), ia('2')] } });
    const s = nuevo(db, 'apagado', cw);
    assert.deepEqual(await s.vuelta(EN_HORARIO), { sombra: 0, enviados: 0, omitidos: 0 });
  });
});

describe('correcciones de la ', () => {
  it('1 (alta) · con el corte del CRM (global, de cuenta o de canal) no se envía ni se deja fila; al quitarlo, se envía', async () => {
    for (const corte of [{ global: true }, { cuenta: true }, { canal: true }]) {
      const db = await preparar([{ conv: 1001, horas: 5 }]);
      const cw = chatwootFalso({ '1001': { estado: 'pending', recientes: [cliente('1'), ia('2')] } });
      const crm = crmFalso(corte);
      assert.deepEqual(await nuevo(db, 'encendido', cw, crm).vuelta(EN_HORARIO), { sombra: 0, enviados: 0, omitidos: 0 }, JSON.stringify(corte));
      assert.equal(cw.enviados.length, 0);
      assert.deepEqual((await db.query('SELECT 1 FROM seguimientos')).rows, [], 'sin fila: se reintenta cuando se quite');
      assert.equal(crm.pedidas.length, 1);
      assert.deepEqual(crm.pedidas[0], { telefono: '+573000000000', chatwootContactoId: '10001', nombre: 'Cliente Ejemplo', chatwootConversacionId: '1001', bandejaId: '4' });
      // Se quita el corte: la siguiente vuelta envía.
      assert.equal((await nuevo(db, 'encendido', cw, crmFalso()).vuelta(EN_HORARIO)).enviados, 1);
      assert.deepEqual(cw.enviados.map((e) => e.conversacion), ['1001']);
    }
  });

  it('1 (alta) · si el CRM no responde, falla cerrado: no envía ni deja fila', async () => {
    const db = await preparar([{ conv: 1002, horas: 5 }]);
    const cw = chatwootFalso({ '1002': { estado: 'pending', recientes: [cliente('1'), ia('2')] } });
    assert.equal((await nuevo(db, 'encendido', cw, crmFalso('falla')).vuelta(EN_HORARIO)).enviados, 0);
    assert.equal(cw.enviados.length, 0);
    assert.deepEqual((await db.query('SELECT 1 FROM seguimientos')).rows, []);
  });

  it('2 (alta) · por defecto solo la bandeja 4; la 6 solo si se pone en AGENTE_SEGUIMIENTO_BANDEJAS', async () => {
    assert.deepEqual([...bandejasDeSeguimiento({})], [4]);
    assert.deepEqual([...bandejasDeSeguimiento({ AGENTE_SEGUIMIENTO_BANDEJAS: ' 4, 6 ' })], [4, 6]);
    for (const malo of ['seis', '4;6', '4,,6', '0', '-4']) assert.throws(() => bandejasDeSeguimiento({ AGENTE_SEGUIMIENTO_BANDEJAS: malo }), /AGENTE_SEGUIMIENTO_BANDEJAS/, malo);
    const estado = { '1101': { estado: 'pending', bandeja: 6, recientes: [cliente('1'), ia('2')] } };
    const db = await preparar([{ conv: 1101, horas: 5 }]);
    await nuevo(db, 'sombra', chatwootFalso(estado)).vuelta(EN_HORARIO);
    assert.deepEqual((await db.query('SELECT modo, motivo FROM seguimientos')).rows, [{ modo: 'omitido', motivo: 'otra_bandeja' }], 'la 6 no entra por defecto');
    const db2 = await preparar([{ conv: 1101, horas: 5 }]);
    await nuevo(db2, 'sombra', chatwootFalso(estado), crmFalso(), [4, 6]).vuelta(EN_HORARIO);
    assert.deepEqual((await db2.query('SELECT modo, motivo FROM seguimientos')).rows, [{ modo: 'sombra', motivo: null }], 'con 4,6 sí');
  });

  it('3 (media) · la actividad de la etiqueta de temperatura no es «el cliente escribió»; una nota privada tampoco', async () => {
    // Forma real de conversations#show (v4.17.1): messages = [el último de cualquier tipo]; last_non_activity_message aparte.
    const show = leerEstadoConversacion({
      status: 'pending', meta: {}, labels: ['tibio'],
      messages: [{ id: 12, message_type: 2, private: false, content: 'Sistema · CRM administración (no borrar) agregó tibio' }],
      last_non_activity_message: { id: 11, message_type: 1, private: false, sender: { type: 'agent_bot', id: 1 } },
    });
    assert.equal(show.recientes.find((m) => m.id === '12')?.actividad, true);
    assert.equal(show.recientes.find((m) => m.id === '11')?.actividad, undefined);
    const db = await preparar([{ conv: 1201, horas: 5 }, { conv: 1202, horas: 5 }, { conv: 1203, horas: 5 }]);
    const cw = chatwootFalso({
      '1201': { ...show, bandeja: 4 },
      // El índice de mensajes (token de lectura): la IA, luego una nota privada y una actividad.
      '1202': { estado: 'pending', recientes: [], mensajes: [{ id: 20, tipo: 0, privado: false, remitenteTipo: 'contact' }, { id: 21, tipo: 1, privado: false, remitenteTipo: 'agent_bot' }, { id: 22, tipo: 1, privado: true, remitenteTipo: 'user' }, { id: 23, tipo: 2, privado: false, remitenteTipo: null }] },
      // Y si el cliente sí escribió después, no.
      '1203': { estado: 'pending', recientes: [], mensajes: [{ id: 30, tipo: 1, privado: false, remitenteTipo: 'agent_bot' }, { id: 31, tipo: 2, privado: false, remitenteTipo: null }, { id: 32, tipo: 0, privado: false, remitenteTipo: 'contact' }] },
    });
    await nuevo(db, 'sombra', cw).vuelta(EN_HORARIO);
    const filas = (await db.query('SELECT chatwoot_conversacion_id::text AS c, motivo FROM seguimientos ORDER BY 1')).rows;
    assert.deepEqual(filas, [{ c: '1201', motivo: null }, { c: '1202', motivo: null }, { c: '1203', motivo: 'la_cliente_escribio' }]);
  });

  it('4 (media) · mira TODOS los turnos de la sesión: tras riesgo, salud, agenda o un traspaso y un turno neutro, no se escribe', async () => {
    const db = await preparar([
      { conv: 1301, horas: 8, flags: ['riesgo_vital'], motivo: 'riesgo_vital' },
      { conv: 1301, horas: 5, flags: ['llm', 'modo:modelo'] },
      { conv: 1302, horas: 8, flags: ['agendar_completo'], motivo: 'agendar' },
      { conv: 1302, horas: 5, flags: ['llm'] },
      { conv: 1303, horas: 8, flags: ['sensible:medicamento'] },
      { conv: 1303, horas: 5, flags: ['llm'] },
      { conv: 1304, horas: 8, estado: 'escalado', escalar: true, motivo: 'pide_humano' },
      { conv: 1304, horas: 5, flags: ['llm'] },
      // Antes de que una persona se la devolviera (devuelta hace 6 h): ya no cuenta.
      { conv: 1305, horas: 8, flags: ['riesgo_vital'], devueltaHoras: 6 },
      { conv: 1305, horas: 5, flags: ['llm'] },
      // Hace más de 72 h: ya no cuenta.
      { conv: 1306, horas: 80, flags: ['agenda_en_curso'] },
      { conv: 1306, horas: 5, flags: ['llm'] },
    ]);
    const todas = Object.fromEntries(['1301', '1302', '1303', '1304', '1305', '1306'].map((c) => [c, { estado: 'pending', recientes: [cliente('1'), ia('2')] }]));
    const cw = chatwootFalso(todas);
    assert.equal((await nuevo(db, 'encendido', cw).vuelta(EN_HORARIO)).enviados, 2);
    assert.deepEqual(cw.enviados.map((e) => e.conversacion).sort(), ['1305', '1306']);
  });

  it('4 (media) · la memoria «dijo que no o se despidió» (n:1), pagos*, idioma:en y todo agenda_* lo impiden; el motivo con datos o personas también', () => {
    assert.equal(turnoPermiteSeguimiento(['agenda:nat=m:4;o:2;p:1;n:1;q:1;u:0;k:-1;h:abc', 'llm', 'modo:modelo'], null), false);
    assert.equal(turnoPermiteSeguimiento(['agenda:nat=m:4;o:2;p:1;n:0;q:1;u:0;k:-1;h:abc', 'llm', 'modo:modelo'], null), true);
    for (const f of ['pagos', 'pagos_concreto', 'pagos_promociones', 'pagos_medios', 'idioma:en', 'idioma:en_traducida', 'idioma:sin_traduccion', 'agenda_completa', 'agenda_traspasada', 'agenda_cerrada', 'agenda_ia:apartada', 'agenda_ia:apagada', 'agenda_fuera_de_horario:festivo', 'envia_datos', 'tambien_datos', 'estado_cita']) {
      assert.equal(turnoPermiteSeguimiento(['llm', f], null), false, f);
    }
    for (const m of ['revocacion_datos', 'solicitud_datos', 'atendida_por_personas', 'tomada_por_persona', 'gestion_cita', 'agenda_menos_2h', 'pagos', 'pago_abono']) {
      assert.equal(turnoPermiteSeguimiento(['llm'], m), false, m);
    }
    assert.equal(sesionPermiteSeguimiento([{ flags: ['llm'], motivo: null, escalar: false, estado: 'enviado' }, { flags: [], motivo: null, escalar: false, estado: 'incierto' }]), false, 'incierto pasa a personas');
    assert.equal(sesionPermiteSeguimiento([{ flags: ['llm'], motivo: 'rafaga_agrupada', escalar: false, estado: 'omitido' }, { flags: ['llm'], motivo: null, escalar: false, estado: 'enviado' }]), true);
  });

  it('5 (media) · en sombra, las que ya tienen fila no ocupan las plazas: la candidata nueva llega', async () => {
    const db = await preparar([...Array.from({ length: 20 }, (_, i) => ({ conv: 1500 + i, horas: 4 })), { conv: 1600, horas: 10 }]);
    for (let i = 0; i < 20; i++) await db.query(`INSERT INTO seguimientos (chatwoot_conversacion_id, modo, motivo) VALUES ($1, 'sombra', 'la_cliente_escribio')`, [1500 + i]);
    const estado: Record<string, EstadoFalso> = { '1600': { estado: 'pending', recientes: [cliente('1'), ia('2')] } };
    for (let i = 0; i < 20; i++) estado[String(1500 + i)] = { estado: 'pending', recientes: [ia('1'), cliente('2')] };
    const s = nuevo(db, 'sombra', chatwootFalso(estado));
    assert.equal((await s.vuelta(EN_HORARIO)).sombra, 1);
    assert.deepEqual((await db.query('SELECT modo, motivo FROM seguimientos WHERE chatwoot_conversacion_id = 1600')).rows, [{ modo: 'sombra', motivo: null }]);
    // En encendido, las filas `sombra` sí vuelven (se convierten); las `enviado` u `omitido`, no.
    assert.equal((await s.candidatas('encendido')).length, 21);
    await db.query(`UPDATE seguimientos SET modo = 'omitido' WHERE chatwoot_conversacion_id = 1500`);
    assert.equal((await s.candidatas('encendido')).length, 20);
    assert.equal((await s.candidatas('sombra')).length, 0);
  });

  it('6 (baja) · empate de recibido_en (ráfaga): decide el turno no omitido, sea cual sea el orden de inserción', async () => {
    for (const orden of [['omitido', 'enviado'], ['enviado', 'omitido']]) {
      const { db } = await basePGlite();
      await db.query(`INSERT INTO conversaciones (chatwoot_conversacion_id, estado) VALUES (7, 'bot')`);
      for (const [i, estado] of orden.entries()) {
        await db.query(
          `INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado, flags, escalar, recibido_en, terminado_en)
           VALUES (gen_random_uuid(), $1, 7, $2, '[]'::jsonb, false, date_trunc('second', now() - interval '5 hours'), date_trunc('second', now() - interval '5 hours'))`,
          [i + 1, estado],
        );
      }
      const s = nuevo(db, 'sombra', chatwootFalso({}));
      assert.equal((await s.candidatas()).length, 1, orden.join(' → '));
    }
  });

  it('6 (baja) · festivos: el lunes  (festivo) a las 10:00 no es horario de chat', () => {
    assert.equal(enHorarioDeSeguimiento(new Date('2026-11-16T15:00:00Z')), false);
    assert.equal(enHorarioDeSeguimiento(new Date('2026-11-17T15:00:00Z')), true, 'el martes sí');
    assert.equal(enHorarioDeSeguimiento(new Date('2026-11-07T17:30:00Z')), true, 'sábado 12:30');
    assert.equal(enHorarioDeSeguimiento(new Date('2026-11-07T18:30:00Z')), false, 'sábado 13:30');
  });

  it('6 (baja) · la ventana de 22 h cuenta también desde que llegó el mensaje del cliente (recibido_en)', async () => {
    const db = await preparar([{ conv: 1701, horas: 20, recibidoHoras: 30 }, { conv: 1702, horas: 20, recibidoHoras: 20.5 }]);
    const cw = chatwootFalso({ '1701': { estado: 'pending', recientes: [cliente('1'), ia('2')] }, '1702': { estado: 'pending', recientes: [cliente('1'), ia('2')] } });
    assert.equal((await nuevo(db, 'encendido', cw).vuelta(EN_HORARIO)).enviados, 1);
    assert.deepEqual(cw.enviados.map((e) => e.conversacion), ['1702']);
  });

  it('6 (baja) · sin conversacionCruda (no se puede saber la bandeja) falla cerrado: otra_bandeja', async () => {
    const db = await preparar([{ conv: 1801, horas: 5 }]);
    const cw = chatwootFalso({ '1801': { estado: 'pending', bandeja: 5, recientes: [cliente('1'), ia('2')] } }, { sinCruda: true });
    assert.equal((await nuevo(db, 'encendido', cw).vuelta(EN_HORARIO)).enviados, 0);
    assert.deepEqual((await db.query('SELECT modo, motivo FROM seguimientos')).rows, [{ modo: 'omitido', motivo: 'otra_bandeja' }]);
  });

  it('9 (baja) · la poda borra las filas de seguimiento con la retención de los turnos', async () => {
    const db = await preparar([{ conv: 1901, horas: 5 }, { conv: 1902, horas: 5 }]);
    await db.query(`INSERT INTO seguimientos (chatwoot_conversacion_id, modo, motivo, actualizado_en) VALUES (1901, 'enviado', NULL, now() - interval '91 days'), (1902, 'sombra', NULL, now() - interval '89 days')`);
    await new PodaTurnos(db as never, { retencionTurnosDias: 90 } as never).podar();
    assert.deepEqual((await db.query('SELECT chatwoot_conversacion_id::text AS c FROM seguimientos')).rows, [{ c: '1902' }]);
  });
});

/*
 * seguimiento de la agenda (oferta, datos, resumen). Datos sintéticos.
 */
const agendaNuevo = (db: unknown, modo: string, cw: { puerto: unknown }, crm: { puerto: unknown } = crmFalso(), visible = true) => {
  const s = new Seguimiento(db as never, { seguimiento: 'apagado', seguimientoAgenda: modo, seguimientoBandejas: [4], agendaVisible: visible } as never, cw.puerto as never, crm.puerto as never);
  // Las filas de prueba son de «hace horas»: la visibilidad las mira desde antes del arranque solo en las pruebas.
  s.visibleDesde = new Date(0);
  return s;
};
const RESUMEN = ['agenda', 'agenda_en_curso', 'agenda_ia:agendando', 'agenda_ia:pide_confirmar', 'agenda_ia:pide_confirmar=2026-11-05T15:00:00-05:00', 'agenda_pregunta:confirmar_ia'];
const DATOS_FALTAN = ['agenda', 'agenda_en_curso', 'agenda_ia:agendando', 'agenda_ia:pide_datos', 'agenda_ia:apartada', 'agenda_ia:reserva=r1', 'agenda_ia:inicio=2026-11-05T09:00:00-05:00', 'agenda_pregunta:perfil_ia:documento+mayor_de_edad'];
const OFERTA = ['agenda', 'agenda_en_curso', 'agenda_ia:agendando', 'agenda_ia:ofrecidas', 'agenda_ia:ofrecida=2026-11-05T08:00:00-05:00', 'agenda_ia:ofrecida=2026-11-05T12:00:00-05:00', 'agenda_pregunta:franja'];

describe(' seguimiento de la agenda (punto 8)', () => {

  it('encendido: una vez por espera, el texto de su etapa; con ia-agendando sí; nunca dos en 24 h', async () => {
    const db = await preparar([{ conv: 401, horas: 3, flags: RESUMEN, motivo: null }, { conv: 402, horas: 3, flags: DATOS_FALTAN, motivo: null }, { conv: 403, horas: 1, flags: OFERTA }]);
    const cw = chatwootFalso({
      '401': { estado: 'pending', etiquetas: ['ia-agendando'], recientes: [cliente('1'), ia('2')] },
      '402': { estado: 'pending', etiquetas: ['ia-agendando'], recientes: [cliente('1'), ia('2')] },
      '403': { estado: 'pending', recientes: [cliente('1'), ia('2')] },
    });
    const s = agendaNuevo(db, 'encendido', cw);
    assert.deepEqual(await s.vueltaAgenda(DE_NOCHE), { sombra: 0, enviados: 0, omitidos: 0, visibles: 0 }, 'de noche nada');
    const r = await s.vueltaAgenda(EN_HORARIO);
    assert.equal(r.enviados, 2, JSON.stringify(r));
    assert.deepEqual(cw.enviados.map((e) => e.conversacion).sort(), ['401', '402'], 'la 403 aún no lleva 2 h');
    assert.match(cw.enviados.find((e) => e.conversacion === '401')!.texto, /Responde sí para confirmar/);
    assert.match(cw.enviados.find((e) => e.conversacion === '402')!.texto, /solo me falta tu tipo y número de documento/);
    assert.equal((await s.vueltaAgenda(EN_HORARIO)).enviados, 0, 'una sola vez');
  });

  it('sombra: registra sin enviar; el seguimiento de  sigue sin tocar la agenda', async () => {
    const db = await preparar([{ conv: 701, horas: 3, flags: OFERTA }]);
    const cw = chatwootFalso({ '701': { estado: 'pending', recientes: [cliente('1'), ia('2')] } });
    const r = await agendaNuevo(db, 'sombra', cw).vueltaAgenda(EN_HORARIO);
    assert.equal(r.sombra, 1);
    assert.deepEqual(cw.enviados, []);
    const filas = (await db.query(`SELECT etapa, modo FROM seguimientos_agenda`)).rows;
    assert.deepEqual(filas, [{ etapa: 'oferta', modo: 'sombra' }]);
    assert.equal(turnoPermiteSeguimiento(OFERTA, null), false, ' no la toca');
  });
});


/*
 * O3 (reserva caducada), O4 (la espera y «nunca invisible») y O5 (asignada a una persona).
 */
const ESPERA = ['agenda', 'agenda_en_curso', 'agenda_ia:agendando', 'agenda_ia:espera_confirmar', 'agenda_ia:reserva=r9', 'agenda_ia:inicio=2026-11-05T15:00:00-05:00'];
/** Un Chatwoot de mentira con etiquetas, notas y asignación. */
function chatwootCompleto(estado: Record<string, EstadoFalso & { asignada?: { tipo: string; id: string } }>) {
  const base = chatwootFalso(estado);
  const etiquetas: { conversacion: string; etiquetas: string[] }[] = [];
  const notas: { conversacion: string; texto: string }[] = [];
  const p = base.puerto as Record<string, unknown>;
  const original = p['conversacion'] as (id: string) => Promise<Record<string, unknown>>;
  p['conversacion'] = async (id: string) => ({ ...(await original(id)), asignada: estado[id]?.asignada ?? null });
  p['sumarEtiquetas'] = async (conversacion: string, e: string[]) => void etiquetas.push({ conversacion, etiquetas: e });
  p['nota'] = async (conversacion: string, texto: string) => void notas.push({ conversacion, texto });
  return { ...base, etiquetas, notas };
}

describe('seguimiento de la agenda: caducidad, espera, nunca invisible y asignada', () => {
  it('O3: con la reserva caducada (o a punto) no dice «sigue separado»: ofrece buscar otros espacios', () => {
    const hace = (h: number) => EN_HORARIO.getTime() - h * 3_600_000;
    assert.match(textoSeguimientoAgenda('datos', DATOS_FALTAN, [DATOS_FALTAN], EN_HORARIO, hace(3))!, /^Para dejar agendada tu asesoría/);
    assert.match(textoSeguimientoAgenda('datos', DATOS_FALTAN, [DATOS_FALTAN], EN_HORARIO, hace(23.5))!, /^Si quieres, te busco otros espacios/);
    assert.match(textoSeguimientoAgenda('resumen', RESUMEN, [], EN_HORARIO, hace(23.5))!, /^Si quieres, te busco otros espacios/);
  });

  it('O4: tras «déjame pensarlo», el seguimiento es el resumen y deja un turno con PIDE_CONFIRMAR (el «sí» siguiente confirma)', async () => {
    assert.equal(etapaDeAgenda(ESPERA), 'espera');
    assert.equal(textoSeguimientoAgenda('espera', ESPERA, [], EN_HORARIO), '¿Te dejo agendada tu asesoría para mañana a las 3:00 p. m.? Responde sí para confirmar 🌸');
    const db = await preparar([{ conv: 801, horas: 3, flags: ESPERA }]);
    const cw = chatwootCompleto({ '801': { estado: 'pending', etiquetas: ['ia-agendando'], recientes: [cliente('1'), ia('2')] } });
    const r = await agendaNuevo(db, 'encendido', cw).vueltaAgenda(EN_HORARIO);
    assert.equal(r.enviados, 1);
    const filas = (await db.query(`SELECT chatwoot_mensaje_id::text AS id, flags FROM turnos WHERE chatwoot_conversacion_id = 801 ORDER BY recibido_en DESC`)).rows as { id: string; flags: string[] }[];
    assert.equal(filas[0]!.id, '999', 'el turno del seguimiento lleva el id del mensaje enviado');
    const agenda = agendaDeTurnos([{ flags: filas[0]!.flags }, { flags: ['agenda', 'agenda_ia:apartada', 'agenda_ia:reserva=r9', 'agenda_ia:inicio=2026-11-05T15:00:00-05:00'] }]);
    assert.equal(agenda?.pideConfirmarIa, '2026-11-05T15:00:00-05:00');
  });

  it('O4 «nunca invisible»: la agenda que espera más de 6 h recibe agenda-asesora y una nota, una vez, aunque el seguimiento esté apagado', async () => {
    const db = await preparar([
      { conv: 811, horas: 7, flags: OFERTA },
      { conv: 812, horas: 7, flags: ESPERA },
      { conv: 813, horas: 2, flags: OFERTA },
      { conv: 814, horas: 7, flags: OFERTA },
    ]);
    const cw = chatwootCompleto({
      '811': { estado: 'pending', recientes: [cliente('1'), ia('2')] },
      '812': { estado: 'pending', etiquetas: ['ia-agendando'], recientes: [cliente('1'), ia('2')] },
      '813': { estado: 'pending', recientes: [cliente('1'), ia('2')] },
      '814': { estado: 'open', recientes: [cliente('1'), ia('2')] },
    });
    const s = agendaNuevo(db, 'apagado', cw);
    const r = await s.vueltaAgenda(EN_HORARIO);
    assert.equal(r.visibles, 2);
    assert.deepEqual(cw.etiquetas.map((e) => e.conversacion).sort(), ['811', '812']);
    assert.ok(cw.etiquetas.every((e) => e.etiquetas.includes('agenda-asesora')));
    assert.match(cw.notas.find((n) => n.conversacion === '812')!.texto, /dijo que lo pensaba.*reserva r9/);
    assert.doesNotMatch(cw.notas.map((n) => n.texto).join(' '), /Laura|52323819/);
    assert.equal(cw.enviados.length, 0, 'no le escribe al cliente');
    assert.equal((await s.vueltaAgenda(EN_HORARIO)).visibles, 0, 'una vez por espera');
    assert.match(notaAgendaEsperando('datos', DATOS_FALTAN), /le pidió sus datos/);
  });

  it('O5: asignada a una persona (aunque siga en pending): no se le escribe', async () => {
    const db = await preparar([{ conv: 821, horas: 3, flags: RESUMEN }]);
    const cw = chatwootCompleto({ '821': { estado: 'pending', asignada: { tipo: 'User', id: '14' }, recientes: [cliente('1'), ia('2')] } });
    await agendaNuevo(db, 'encendido', cw).vueltaAgenda(EN_HORARIO);
    assert.deepEqual(cw.enviados, []);
  });
});


describe('O2: la fecha desde la que mira la visibilidad no se reinicia con cada arranque', () => {
  it('la primera vuelta la guarda en agenda_ajustes y la siguiente instancia (otro arranque) la reutiliza', async () => {
    const db = await preparar([{ conv: 851, horas: 7, flags: OFERTA }]);
    const cw = chatwootCompleto({ '851': { estado: 'pending', recientes: [cliente('1'), ia('2')] } });
    const primero = new Seguimiento(db as never, { seguimiento: 'apagado', seguimientoAgenda: 'apagado', seguimientoBandejas: [4], agendaVisible: true } as never, cw.puerto as never, crmFalso().puerto as never);
    assert.equal((await primero.vueltaAgenda(EN_HORARIO)).visibles, 0, 'la espera es anterior al primer arranque');
    const guardada = (await db.query(`SELECT valor FROM agenda_ajustes WHERE clave = 'visible_desde'`)).rows[0] as { valor: unknown } | undefined;
    assert.ok(guardada, 'guardada');
    await db.query(`UPDATE agenda_ajustes SET valor = now() - interval '30 days' WHERE clave = 'visible_desde'`);
    const segundo = new Seguimiento(db as never, { seguimiento: 'apagado', seguimientoAgenda: 'apagado', seguimientoBandejas: [4], agendaVisible: true } as never, cw.puerto as never, crmFalso().puerto as never);
    assert.equal((await segundo.vueltaAgenda(EN_HORARIO)).visibles, 1, 'con la fecha guardada (y no la del nuevo arranque), se hace visible');
  });
});


describe('E2E  · las bandejas del seguimiento de la agenda con  apagado', () => {
  it('seguimiento=apagado + seguimientoAgenda=encendido + AGENTE_SEGUIMIENTO_BANDEJAS=1 ⇒ la bandeja 1 se sigue', async () => {
    const antes = process.env['AGENTE_SEGUIMIENTO_BANDEJAS'];
    process.env['AGENTE_SEGUIMIENTO_BANDEJAS'] = '1';
    try {
      const db = await preparar([{ conv: 861, horas: 3, flags: RESUMEN }]);
      const cw = chatwootCompleto({ '861': { estado: 'pending', bandeja: 1, recientes: [cliente('1'), ia('2')] } });
      const s = new Seguimiento(db as never, { seguimiento: 'apagado', seguimientoAgenda: 'encendido', agendaVisible: false } as never, cw.puerto as never, crmFalso().puerto as never);
      assert.deepEqual([...s.bandejas], [1]);
      assert.equal((await s.vueltaAgenda(EN_HORARIO)).enviados, 1);
      const sinNada = new Seguimiento(db as never, { seguimiento: 'apagado', seguimientoAgenda: 'apagado', agendaVisible: false } as never, cw.puerto as never, crmFalso().puerto as never);
      assert.deepEqual([...sinNada.bandejas], [4], 'con todo apagado, la de siempre');
    } finally {
      if (antes === undefined) delete process.env['AGENTE_SEGUIMIENTO_BANDEJAS'];
      else process.env['AGENTE_SEGUIMIENTO_BANDEJAS'] = antes;
    }
  });

  it('«otra bandeja» no consume la espera: si después la bandeja entra en la configuración, se le escribe', async () => {
    const db = await preparar([{ conv: 871, horas: 3, flags: RESUMEN }]);
    const cw = chatwootCompleto({ '871': { estado: 'pending', bandeja: 6, recientes: [cliente('1'), ia('2')] } });
    const solo4 = new Seguimiento(db as never, { seguimiento: 'apagado', seguimientoAgenda: 'encendido', seguimientoBandejas: [4], agendaVisible: false } as never, cw.puerto as never, crmFalso().puerto as never);
    assert.equal((await solo4.vueltaAgenda(EN_HORARIO)).enviados, 0);
    assert.equal((await db.query(`SELECT 1 FROM seguimientos_agenda WHERE chatwoot_conversacion_id = 871`)).rows.length, 0, 'sin fila definitiva');
    const con6 = new Seguimiento(db as never, { seguimiento: 'apagado', seguimientoAgenda: 'encendido', seguimientoBandejas: [4, 6], agendaVisible: false } as never, cw.puerto as never, crmFalso().puerto as never);
    assert.equal((await con6.vueltaAgenda(EN_HORARIO)).enviados, 1);
  });
});

describe('las esperas de otra bandeja no ocupan el tope de la vuelta', () => {
  const RES = ['agenda', 'agenda_en_curso', 'agenda_ia:agendando', 'agenda_ia:pide_confirmar', 'agenda_ia:pide_confirmar=2026-11-20T09:00:00-05:00', 'agenda_pregunta:confirmar_ia'];
  async function montar(guardada: boolean) {
    const { db } = await basePGlite();
    let n = 1;
    const fila = async (conv: number, horas: number, bandeja: number) => {
      await db.query(`INSERT INTO conversaciones (chatwoot_conversacion_id, estado, consentimiento, inbox_id) VALUES ($1, 'bot', 'aceptado', $2) ON CONFLICT DO NOTHING`, [conv, guardada ? bandeja : null]);
      await db.query(
        `INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado, flags, escalar, recibido_en, terminado_en)
         VALUES (gen_random_uuid(), $1, $2, 'enviado', $3::jsonb, false, now() - make_interval(mins => $4), now() - make_interval(mins => $4))`,
        [n++, conv, JSON.stringify(RES), Math.round(horas * 60)],
      );
    };
    for (let i = 0; i < 60; i++) await fila(2000 + i, 7, 6); // bandeja 6, más nuevas
    await fila(4000, 7.5, 4); // bandeja 4, un poco más vieja
    const leidas: string[] = [];
    const enviados: string[] = [];
    const etiquetas: string[] = [];
    const cw = {
      async conversacion(c: string) {
        leidas.push(c);
        return { estado: 'pending', asignada: null, recientes: [{ id: '1', saliente: false, privado: false, remitenteTipo: 'contact', remitenteId: '9' }, { id: '2', saliente: true, privado: false, remitenteTipo: 'agent_bot', remitenteId: '1' }], etiquetas: [] };
      },
      async conversacionCruda(c: string) {
        leidas.push(`cruda:${c}`);
        return { inbox_id: c === '4000' ? 4 : 6, meta: { sender: { id: 1, phone_number: '+57300', name: 'X' } } };
      },
      async leerMensajes() {
        return null;
      },
      async enviar(c: string) {
        enviados.push(c);
        return '999';
      },
      async sumarEtiquetas(c: string) {
        etiquetas.push(c);
      },
      async nota() {},
    };
    const crm = { async pausa() { return { global: false, cuenta: false, canal: false }; } };
    const s = new Seguimiento(db as never, { seguimiento: 'apagado', seguimientoAgenda: 'encendido', seguimientoBandejas: [4], agendaVisible: true } as never, cw as never, crm as never);
    s.visibleDesde = new Date(0);
    return { db, s, leidas, enviados, etiquetas };
  }
  // Un jueves a las 10:00 de la ciudad del negocio (en horario de chat); las filas son relativas a now() de la base.
  const EN_HORARIO_R5 = new Date('2026-11-12T15:00:00Z');

  for (const guardada of [true, false]) {
    it(`60 esperas en la bandeja 6 y 1 en la 4 (${guardada ? 'bandeja guardada' : 'filas viejas sin bandeja'}): la de la 4 recibe seguimiento y visibilidad en la primera vuelta`, async () => {
      const { db, s, leidas, enviados, etiquetas } = await montar(guardada);
      const r1 = await s.vueltaAgenda(EN_HORARIO_R5);
      assert.ok(enviados.includes('4000'), JSON.stringify(r1));
      assert.ok(etiquetas.includes('4000'), JSON.stringify(r1));
      assert.ok(!enviados.some((c) => c !== '4000') && !etiquetas.some((c) => c !== '4000'));
      if (guardada) assert.ok(!leidas.some((l) => /^(?:cruda:)?20\d\d$/.test(l)), 'con la bandeja guardada no se lee Chatwoot de las otras');
      // Sin la bandeja guardada, la primera vuelta la averigua y la guarda: la segunda ya no lee las de la 6.
      const antes = leidas.length;
      await s.vueltaAgenda(EN_HORARIO_R5);
      assert.ok(!leidas.slice(antes).some((l) => /^(?:cruda:)?20\d\d$/.test(l)), leidas.slice(antes).slice(0, 5).join(','));
      const sinGuardar = (await db.query(`SELECT count(*)::text AS n FROM conversaciones WHERE inbox_id IS NULL`)) as { rows: { n: string }[] };
      assert.equal(sinGuardar.rows[0]!.n, '0');
    });
  }
});
