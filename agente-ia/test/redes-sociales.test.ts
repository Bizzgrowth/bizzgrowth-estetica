/**
 * los mensajes directos de Instagram y de Facebook por Chatwoot, con la misma IA de WhatsApp.
 *
 *  · la red sale del `channel` de la conversación (mensaje, vuelta al bot) y solo marca el turno si es Instagram o Facebook;
 *  · el contexto del CRM lleva `canal` (el lead nace con ese origen);
 *  · pasadas 24 h del mensaje de la persona no se escribe y queda una nota sin hablar de plantillas;
 *  · el celular que da quien escribe sin él se une al mismo lead, una vez por número y conversación;
 *  · el cerebro se lo pide para agendar y no aparta ni confirma sin él.
 *
 * Todo sintético: ningún dato de un cliente real (los celulares son de prueba).
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { ContextoAgente, PeticionContextoAgente, PeticionUnirCelular, RespuestaUnirCelular } from '../src/comun/contratos';
import { avisoDeCelularRed } from '../src/cerebro/cerebro';
import { faltaCelularRed, MOTIVO_FALTA_CELULAR_RED } from '../src/cerebro/herramientas';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { FLAG_VENTANA_CERRADA, NOTA_VENTANA_CERRADA, notaVentanaRed, peticionContexto, ventanaRedCerrada, type TrabajoTurno } from '../src/turnos/casos-turno';
import { clasificar, trabajoDeRetoma } from '../src/turnos/evento';
import { leerConversacionParaContinuar, TEXTOS_IA_CONTINUA, textoIaContinua } from '../src/turnos/ia-continua';
import { AHORA, conversacion, herramienta, resultadoDe, texto } from './cerebro-herramientas-apoyo';
import { montar, type Montaje } from './e-buf-escenario';

const mensaje = (channel: string | undefined, o: Record<string, unknown> = {}) => ({
  event: 'message_created',
  id: 345,
  content: 'Hola, quiero información',
  message_type: 'incoming',
  private: false,
  created_at: '2026-11-22T15:00:00Z',
  conversation: { id: 12, status: 'pending', ...(channel ? { channel } : {}) },
  inbox: { id: 9, name: 'Bandeja' },
  sender: { id: 7, name: 'Persona', phone_number: null },
  ...o,
});

describe('la red del mensaje directo (evento.ts)', () => {
  it('Instagram y Facebook marcan el turno con canalRed; WhatsApp y lo demás, no', () => {
    const red = (channel?: string) => {
      const c = clasificar(mensaje(channel));
      assert.equal(c.tipo, 'turno');
      return c.tipo === 'turno' ? c.trabajo : null;
    };
    assert.equal(red('Channel::Instagram')!.canalRed, 'instagram');
    assert.equal(red('Channel::FacebookPage')!.canalRed, 'facebook');
    assert.equal(red('Channel::Instagram')!.telefono, null, 'sin celular: lo identifica su contacto de Chatwoot');
    assert.equal(red('Channel::Instagram')!.contactoId, '7');
    for (const otro of ['Channel::Whatsapp', 'Channel::Api', undefined]) assert.equal('canalRed' in red(otro)!, false, String(otro));
  });

  it('la vuelta al bot (el cuerpo ES la conversación) lee el channel de la raíz; trabajoDeRetoma con canal', () => {
    const vuelta = (channel?: string) =>
      clasificar({
        event: 'conversation_updated',
        id: 9283,
        status: 'pending',
        inbox_id: 9,
        labels: [],
        ...(channel ? { channel } : {}),
        meta: { sender: { id: 77, name: 'Persona' }, assignee: null },
        changed_attributes: [{ status: { previous_value: 'open', current_value: 'pending' } }],
        messages: [{ id: 8001, message_type: 0, private: false, content: '¿y cuánto dura?', created_at: Math.floor(Date.now() / 1000) - 600 }],
      }) as { retomar?: TrabajoTurno };
    assert.equal(vuelta('Channel::Instagram').retomar?.canalRed, 'instagram');
    assert.equal(vuelta('Channel::FacebookPage').retomar?.canalRed, 'facebook');
    assert.equal('canalRed' in vuelta('Channel::Whatsapp').retomar!, false);
    assert.equal('canalRed' in vuelta().retomar!, false);
    const base = { conversacionId: '1', mensaje: { id: 5, texto: 'hola', creadoEn: null }, inboxId: 9, meta: {}, iaApagada: false };
    assert.equal(trabajoDeRetoma({ ...base, canal: 'Channel::FacebookPage' }).canalRed, 'facebook');
    assert.equal('canalRed' in trabajoDeRetoma(base), false);
  });

  it('«La IA continúa» lee el channel de la conversación (raíz o meta) y, con la ventana cerrada en una red, no habla de plantillas', () => {
    assert.equal(leerConversacionParaContinuar({ status: 'open', meta: { channel: 'Channel::Instagram' } }).canal, 'Channel::Instagram');
    assert.equal(leerConversacionParaContinuar({ status: 'open', channel: 'Channel::FacebookPage' }).canal, 'Channel::FacebookPage');
    assert.equal(leerConversacionParaContinuar({ status: 'open' }).canal, null);
    assert.equal(textoIaContinua('ventana_cerrada'), TEXTOS_IA_CONTINUA.ventana_cerrada, 'WhatsApp: el texto de siempre');
    assert.doesNotMatch(textoIaContinua('ventana_cerrada', 'instagram'), /plantilla/);
    assert.match(textoIaContinua('ventana_cerrada', 'instagram'), /Instagram/);
    assert.equal(textoIaContinua('respondera', 'facebook'), TEXTOS_IA_CONTINUA.respondera);
  });
});

describe('contexto, ventana y celular (casos-turno.ts)', () => {
  it('peticionContexto: con canal solo en Instagram o Facebook', () => {
    const t: TrabajoTurno = { mensajeId: '1', conversacionId: '2', texto: 'hola', estadoChatwoot: 'pending', telefono: null, contactoId: '7', nombre: null, inboxId: '9' };
    assert.deepEqual(peticionContexto({ ...t, canalRed: 'instagram' }), { telefono: null, chatwootContactoId: '7', nombre: null, chatwootConversacionId: '2', canal: 'instagram' });
    assert.deepEqual(peticionContexto(t), { telefono: null, chatwootContactoId: '7', nombre: null, chatwootConversacionId: '2' });
  });

  it('ventanaRedCerrada y la nota de la red (sin plantillas)', () => {
    const ahora = Date.parse('2026-11-22T15:00:00Z');
    assert.equal(ventanaRedCerrada('2026-11-21T14:59:00Z', ahora), true);
    assert.equal(ventanaRedCerrada('2026-11-21T15:01:00Z', ahora), false);
    assert.equal(ventanaRedCerrada(null, ahora), false);
    assert.doesNotMatch(notaVentanaRed('instagram'), /plantilla/);
    assert.match(notaVentanaRed('instagram'), /por Instagram\. Meta no deja/);
    assert.match(notaVentanaRed('facebook'), /por Facebook/);
  });

  const CONVERSACION = '9284';
  const contextoSinCelular = (conCelular?: boolean): ContextoAgente => ({
    cuentaId: 'c1',
    persona: { tipo: 'lead', id: '00000000-0000-0000-0000-00000000d315', nombre: null, nueva: true, ...(conCelular === undefined ? {} : { conCelular }) },
    recurrente: false,
    ajustes: { tono: 'calido', costoAsesoriaCop: 300_000, textoIdentificacion: '' },
    servicios: [],
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
  });
  async function montarRed(conCelular?: boolean) {
    const contextos: PeticionContextoAgente[] = [];
    const unidos: PeticionUnirCelular[] = [];
    const m = await montar('produccion', {
      crmExtra: {
        contexto: async (p) => {
          contextos.push(p);
          return contextoSinCelular(conCelular);
        },
        unirCelular: async (p): Promise<RespuestaUnirCelular> => {
          unidos.push(p);
          return { resultado: 'unido', persona: { tipo: 'lead', id: 'x' } };
        },
      },
    });
    return { m, contextos, unidos };
  }
  const turno = (m: Montaje, id: string, textoDe: string, o: Partial<TrabajoTurno> = {}): TrabajoTurno => ({
    ...m.trabajo({ conversacion: CONVERSACION, texto: textoDe, enS: 0 }, id),
    telefono: null,
    creadoEn: new Date().toISOString(),
    ...o,
  });
  const notas = (m: Montaje) => m.llamadas.filter((l) => l.metodo === 'nota').map((l) => String(l.args[0]));
  const enviados = (m: Montaje) => m.llamadas.filter((l) => l.metodo === 'enviar');
  const unirAhora = () => new Promise((r) => setImmediate(r));

  it('Instagram: el contexto lleva canal; el celular dicho se une una sola vez por número; sin celular, no se llama', async () => {
    const { m, contextos, unidos } = await montarRed(false);
    try {
      await m.casos.procesar(turno(m, '81001', 'hola, quiero información del plan premium', { canalRed: 'instagram' }));
      await unirAhora();
      assert.ok(contextos.length >= 1);
      assert.ok(contextos.every((p) => p.canal === 'instagram'), JSON.stringify(contextos.map((p) => p.canal)));
      assert.equal(unidos.length, 0, 'sin celular en el texto, no se llama');
      await m.casos.procesar(turno(m, '81002', 'mi número es 300 123 4567', { canalRed: 'instagram' }));
      await unirAhora();
      assert.deepEqual(unidos, [{ chatwootContactoId: '77', chatwootConversacionId: CONVERSACION, celular: '3001234567', red: 'instagram' }]);
      await m.casos.procesar(turno(m, '81003', 'te repito: +57 3001234567', { canalRed: 'instagram' }));
      await unirAhora();
      assert.equal(unidos.length, 1, 'el mismo número en la misma conversación no se manda otra vez');
    } finally {
      await m.cerrar();
    }
  });

  it('si el CRM ya tiene su celular (o no lo dice), no se llama; si unirCelular falla, el turno sigue', async () => {
    for (const conCelular of [true, undefined]) {
      const { m, unidos } = await montarRed(conCelular);
      try {
        await m.casos.procesar(turno(m, '81011', 'mi celular es 3001234567', { canalRed: 'facebook' }));
        await unirAhora();
        assert.equal(unidos.length, 0, String(conCelular));
      } finally {
        await m.cerrar();
      }
    }
    const m = await montar('produccion', {
      crmExtra: {
        contexto: async () => contextoSinCelular(false),
        unirCelular: async () => {
          throw new Error('CRM: sin respuesta (doble) 3001234567');
        },
      },
    });
    try {
      const r = await m.casos.procesar(turno(m, '81021', 'mi celular es 3001234567', { canalRed: 'facebook' }));
      await unirAhora();
      assert.notEqual(r.estado, 'fallido');
      assert.ok(enviados(m).length >= 1, 'el turno respondió igual');
    } finally {
      await m.cerrar();
    }
  });

  it('WhatsApp: sin canal en el contexto y sin unirCelular, aunque el CRM diga que no tiene celular', async () => {
    const { m, contextos, unidos } = await montarRed(false);
    try {
      await m.casos.procesar(turno(m, '81031', 'mi otro número es 3001234567'));
      await unirAhora();
      assert.ok(contextos.length >= 1);
      assert.ok(contextos.every((p) => !('canal' in p)));
      assert.equal(unidos.length, 0);
    } finally {
      await m.cerrar();
    }
  });

  it('Instagram con más de 24 h: no envía, queda omitido y deja UNA nota sin plantillas; WhatsApp igual que siempre', async () => {
    const viejo = new Date(Date.now() - 25 * 3_600_000).toISOString();
    const ig = await montarRed(false);
    try {
      const r = await ig.m.casos.procesar(turno(ig.m, '81041', '¿siguen ahí?', { canalRed: 'instagram', creadoEn: viejo }));
      assert.equal(r.estado, 'omitido');
      assert.equal(r.motivo, FLAG_VENTANA_CERRADA);
      assert.equal(enviados(ig.m).length, 0);
      assert.deepEqual(notas(ig.m), [notaVentanaRed('instagram')]);
      const fila = await ig.m.db.query<{ estado: string; flags: string[] }>(`SELECT estado, flags FROM turnos WHERE chatwoot_mensaje_id = 81041`);
      assert.equal(fila.rows[0]!.estado, 'omitido');
      assert.ok(fila.rows[0]!.flags.includes(FLAG_VENTANA_CERRADA));
    } finally {
      await ig.m.cerrar();
    }
    const wa = await montarRed();
    try {
      const r = await wa.m.casos.procesar(turno(wa.m, '81042', '¿siguen ahí?', { creadoEn: viejo }));
      assert.notEqual(r.motivo, FLAG_VENTANA_CERRADA);
      assert.ok(enviados(wa.m).length >= 1, 'WhatsApp: el turno normal no mira esta ventana (como antes)');
      assert.ok(!notas(wa.m).some((n) => n.includes('Meta no deja')));
    } finally {
      await wa.m.cerrar();
    }
  });

  it('la vuelta al bot con la ventana cerrada: en Instagram la nota de la red; en WhatsApp la de siempre', async () => {
    for (const canal of ['Channel::Instagram', 'Channel::Whatsapp']) {
      const m = await montar('produccion');
      try {
        const t = trabajoDeRetoma({
          conversacionId: '9283',
          mensaje: { id: 8001, texto: '¿y cuánto dura la asesoría?', creadoEn: new Date(Date.now() - 25 * 3_600_000).toISOString() },
          inboxId: 3,
          meta: { sender: { id: 77, name: 'Persona', phone_number: null }, assignee: { id: 5 }, assignee_type: 'User' },
          iaApagada: false,
          canal,
        });
        await m.casos.procesar(t);
        assert.equal(enviados(m).length, 0, canal);
        assert.deepEqual(notas(m), [canal === 'Channel::Instagram' ? notaVentanaRed('instagram') : NOTA_VENTANA_CERRADA], canal);
      } finally {
        await m.cerrar();
      }
    }
  });
});

describe('el cerebro pide el celular para agendar', () => {
  const relojAntes = relojAgenda.ahora;
  before(() => {
    relojAgenda.ahora = () => AHORA;
  });
  after(() => {
    relojAgenda.ahora = relojAntes;
  });
  const avisos = (vista: { mensajes: { role: string; content?: string | null }[] }) => vista.mensajes.filter((x) => x.role === 'system' && x.content === avisoDeCelularRed('instagram'));

  it('el aviso va solo con sinCelular (y sin un celular en este turno), después del prefijo fijo', async () => {
    const casos: [string, Parameters<ReturnType<typeof conversacion>['turno']>[2], number][] = [
      ['hola', { canalRed: { red: 'instagram', sinCelular: true } }, 1],
      ['hola', { canalRed: { red: 'instagram', sinCelular: false } }, 0],
      ['hola', {}, 0],
      ['hola, mi celular es 3001234567', { canalRed: { red: 'instagram', sinCelular: true } }, 0],
    ];
    const prefijos: string[] = [];
    for (const [mensajeDe, extra, esperados] of casos) {
      const c = conversacion();
      const t = await c.turno(mensajeDe, [texto('¡Hola! Con gusto te ayudo 🌸')], extra);
      const vista = t.modelo.vistas[0]!;
      assert.equal(avisos(vista).length, esperados, JSON.stringify(extra));
      prefijos.push(JSON.stringify(vista.mensajes.slice(0, 2)));
      if (esperados) assert.ok(vista.mensajes.findIndex((x) => x.content === avisoDeCelularRed('instagram')) >= 2, 'después de las instrucciones y el formato');
    }
    assert.equal(new Set(prefijos).size, 1, 'el prefijo de la caché no cambia');
    assert.match(avisoDeCelularRed('facebook'), /por Facebook/);
  });

  it('apartar_horario no aparta sin celular; con el celular dicho, sí; en WhatsApp nada cambia', async () => {
    const red = { canalRed: { red: 'instagram' as const, sinCelular: true } };
    const c = conversacion();
    await c.turno('hola, quiero una asesoría para plan premium', [herramienta(['ver_horarios', {}]), texto('Tengo hoy a las 2:00 p. m., mañana a las 9:00 a. m. o mañana a las 3:00 p. m. ¿Cuál prefieres?')], red);
    const sin = await c.turno('la segunda', [herramienta(['apartar_horario', { opcion: 2 }]), texto('¡Perfecto! ¿Me compartes tu número de celular de WhatsApp? 🌸')], red);
    assert.deepEqual(resultadoDe(sin.modelo.vistas, 'apartar_horario'), { ok: false, motivo: MOTIVO_FALTA_CELULAR_RED });
    assert.equal(c.crm.llamadas.apartar.length, 0);
    const con = await c.turno('claro, es 300 123 4567', [herramienta(['apartar_horario', { opcion: 2 }]), texto('Listo 🌸')], red);
    assert.notEqual(resultadoDe(con.modelo.vistas, 'apartar_horario')?.['motivo'], MOTIVO_FALTA_CELULAR_RED);
    assert.equal(c.crm.llamadas.apartar.length, 1);

    const wa = conversacion();
    await wa.turno('hola, quiero una asesoría para plan premium', [herramienta(['ver_horarios', {}]), texto('Tengo hoy a las 2:00 p. m., mañana a las 9:00 a. m. o mañana a las 3:00 p. m. ¿Cuál prefieres?')]);
    await wa.turno('la segunda', [herramienta(['apartar_horario', { opcion: 2 }]), texto('Listo 🌸')]);
    assert.equal(wa.crm.llamadas.apartar.length, 1);
  });

  it('faltaCelularRed: solo con sinCelular; abre con un celular en este turno o en los anteriores', () => {
    const base = { mensajesEnClaro: ['hola'], mensajesAnteriores: [] };
    assert.equal(faltaCelularRed(base), false);
    assert.equal(faltaCelularRed({ ...base, canalRed: { red: 'facebook', sinCelular: false } }), false);
    assert.equal(faltaCelularRed({ ...base, canalRed: { red: 'facebook', sinCelular: true } }), true);
    assert.equal(faltaCelularRed({ ...base, mensajesEnClaro: ['el 3001234567'], canalRed: { red: 'facebook', sinCelular: true } }), false);
    assert.equal(faltaCelularRed({ ...base, mensajesAnteriores: [{ texto: '300-123-4567', pidio: '' }], canalRed: { red: 'facebook', sinCelular: true } }), false);
    assert.equal(faltaCelularRed({ ...base, mensajesEnClaro: ['mi cédula es 1000000001'], canalRed: { red: 'facebook', sinCelular: true } }), true, 'un documento no es un celular');
  });
});
