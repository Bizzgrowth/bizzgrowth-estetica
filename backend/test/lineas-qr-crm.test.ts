import 'reflect-metadata';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { BandejaChatwoot, ConversacionChatwootLeida } from '../src/integraciones/lector-chatwoot';
import { LectorChatwoot } from '../src/integraciones/lector-chatwoot';
import { esBandejaQr, instanciaDeBandeja, PATRON_INSTANCIA, rotuloLineaQr } from '../src/modulos/crm/bandejas-qr';
import { SincronizadorChatwoot } from '../src/modulos/crm/sincronizador-chatwoot';
import { PATRON_INSTANCIA as PATRON_DEL_PANEL } from '../src/modulos/chatwoot-botones/numeros-qr';
import { telefonoVerificadoEnWhatsapp, usuarioQrSinNumero } from '../src/modulos/chatwoot-botones/ficha-contacto';

/**
 * las conversaciones de los números conectados por QR entran al CRM. Qué bandeja es «por
 * QR» lo dice una sola regla (`crm/bandejas-qr.ts`) sobre la lista de bandejas de Chatwoot que el sincronizador ya lee:
 * `Channel::Api` con el webhook de una instancia del panel. Sin `.env` ni Evolution: una que se conecta después entra
 * sola. Chatwoot es un doble; ninguna prueba sale a la red. Datos inventados ([EJEMPLO], .invalid, +5730099…).
 */

const WEBHOOK_7 = 'https://evo.ejemplo.invalid/chatwoot/webhook/qr-0123456789abcdef';
const WEBHOOK_8 = 'https://evo.ejemplo.invalid/chatwoot/webhook/qr-fedcba9876543210';

describe('qué bandeja es de un número por QR', () => {
  it('Channel::Api con el webhook de una instancia del panel; ni la de pruebas (sin webhook) ni otra cosa', () => {
    assert.equal(instanciaDeBandeja({ canal: 'Channel::Api', webhook: WEBHOOK_7 }), 'qr-0123456789abcdef');
    assert.equal(instanciaDeBandeja({ canal: 'Channel::Api', webhook: `${WEBHOOK_7}/` }), 'qr-0123456789abcdef');
    assert.equal(instanciaDeBandeja({ canal: 'Channel::Api', webhook: '/chatwoot/webhook/qr-0123456789abcdef' }), 'qr-0123456789abcdef');
    for (const [canal, webhook] of [
      ['Channel::Api', null], // la 5, «WhatsApp CRM»
      ['Channel::Api', ''],
      ['Channel::Whatsapp', WEBHOOK_7], // un canal de Meta nunca lo es
      ['Channel::Api', 'https://evo.ejemplo.invalid/chatwoot/webhook/qr-0123'], // no es una instancia del panel
      ['Channel::Api', 'https://evo.ejemplo.invalid/chatwoot/webhook/QR-0123456789ABCDEF'],
      ['Channel::Api', `${WEBHOOK_7}?siguiente=1`.replace('qr-0123456789abcdef?', 'qr-0123456789abcdef/x?')],
      ['Channel::Api', 'https://n8n.ejemplo.invalid/webhook/otra-cosa'],
    ] as const) {
      assert.equal(esBandejaQr({ canal, webhook }), false, `${canal} ${webhook}`);
    }
    // El panel «Números por QR» usa el mismo patrón (una sola fuente).
    assert.equal(PATRON_DEL_PANEL, PATRON_INSTANCIA);
  });

  it('el rótulo: «WhatsApp QR · <nombre>», sin repetir si ya lo dice, en una línea', () => {
    assert.equal(rotuloLineaQr('Recepción'), 'WhatsApp QR · Recepción');
    assert.equal(rotuloLineaQr('WhatsApp QR · Prueba'), 'WhatsApp QR · Prueba');
    assert.equal(rotuloLineaQr('whatsapp qr sede norte'), 'whatsapp qr sede norte');
    assert.equal(rotuloLineaQr('  Sede\n  norte  '), 'WhatsApp QR · Sede norte');
    // Lo que sugiere el panel al crearla («WhatsApp · …»): sin repetir «WhatsApp».
    assert.equal(rotuloLineaQr('WhatsApp · Recepción'), 'WhatsApp QR · Recepción');
    assert.equal(rotuloLineaQr('WhatsApp - Sede sur'), 'WhatsApp QR · Sede sur');
    assert.equal(rotuloLineaQr('WhatsApp · '), 'WhatsApp QR · WhatsApp ·');
    assert.equal(rotuloLineaQr('WhatsAppeo'), 'WhatsApp QR · WhatsAppeo');
    assert.equal(rotuloLineaQr(''), 'WhatsApp QR');
    assert.equal(rotuloLineaQr(null), 'WhatsApp QR');
  });

  it('el teléfono de una línea por QR se verifica con el JID de Evolution y el contact_inbox de esa bandeja Channel::Api', () => {
    const tel = '+573009900001';
    const contacto = (identifier: unknown, inbox: { id: number; channel_type: string } = { id: 7, channel_type: 'Channel::Api' }) => ({
      id: 10,
      phone_number: tel,
      identifier,
      contact_inboxes: [{ source_id: 'uuid-de-chatwoot', inbox }],
    });
    assert.equal(telefonoVerificadoEnWhatsapp(contacto('573009900001@s.whatsapp.net'), 10, tel, 7, { lineaQr: true }), true);
    assert.equal(telefonoVerificadoEnWhatsapp(contacto('573009900002@s.whatsapp.net'), 10, tel, 7, { lineaQr: true }), false, 'otro número');
    assert.equal(telefonoVerificadoEnWhatsapp(contacto('12345678@lid'), 10, tel, 7, { lineaQr: true }), false, 'un JID @lid no dice el número');
    assert.equal(telefonoVerificadoEnWhatsapp(contacto(null), 10, tel, 7, { lineaQr: true }), false);
    assert.equal(telefonoVerificadoEnWhatsapp(contacto('573009900001@s.whatsapp.net', { id: 5, channel_type: 'Channel::Api' }), 10, tel, 7, { lineaQr: true }), false, 'otra bandeja');
    // Sin la opción, la regla de siempre (wa_id en Channel::Whatsapp): el contacto de la línea por QR no pasa.
    assert.equal(telefonoVerificadoEnWhatsapp(contacto('573009900001@s.whatsapp.net'), 10, tel, 7), false);
  });

  it('número oculto en una línea por QR: sin teléfono, identifier @lid y contact_inbox de esa bandeja Channel::Api', () => {
    const contacto = (o: { telefono?: string | null; identifier?: unknown; inbox?: { id: number; channel_type: string } } = {}) => ({
      id: 10,
      phone_number: o.telefono ?? null,
      identifier: o.identifier === undefined ? '100000000000031@lid' : o.identifier,
      contact_inboxes: [{ source_id: 'uuid-de-chatwoot', inbox: o.inbox ?? { id: 7, channel_type: 'Channel::Api' } }],
    });
    assert.equal(usuarioQrSinNumero(contacto(), 10, 7), true);
    assert.equal(usuarioQrSinNumero(contacto(), 11, 7), false, 'otro contacto');
    assert.equal(usuarioQrSinNumero(contacto({ telefono: '+573009900001' }), 10, 7), false, 'con teléfono va por el camino del número');
    assert.equal(usuarioQrSinNumero(contacto({ identifier: '573009900001@s.whatsapp.net' }), 10, 7), false);
    assert.equal(usuarioQrSinNumero(contacto({ identifier: 'abc@lid' }), 10, 7), false);
    assert.equal(usuarioQrSinNumero(contacto({ identifier: null }), 10, 7), false);
    assert.equal(usuarioQrSinNumero(contacto({ inbox: { id: 5, channel_type: 'Channel::Api' } }), 10, 7), false, 'otra bandeja');
    assert.equal(usuarioQrSinNumero(contacto({ inbox: { id: 7, channel_type: 'Channel::Whatsapp' } }), 10, 7), false);
  });
});

/** Lo que el sincronizador usa del lector, con bandejas y conversaciones a mano. */
class LectorDoble {
  bandejasCuenta: BandejaChatwoot[] = [];
  conversaciones: ConversacionChatwootLeida[] = [];
  actualizadas: ConversacionChatwootLeida[] = [];
  lecturasBandejas = 0;
  configurado() {
    return true;
  }
  cuenta() {
    return '1';
  }
  async bandejas() {
    this.lecturasBandejas += 1;
    return this.bandejasCuenta.map((b) => ({ ...b }));
  }
  async todasLasConversaciones() {
    return this.conversaciones;
  }
  async conversacionesActualizadas() {
    return this.actualizadas;
  }
  async mensajesDespuesDe() {
    return { mensajes: [], completo: true };
  }
  async idDelToken() {
    return null;
  }
}

const conv = (id: number, bandeja: number): ConversacionChatwootLeida => ({
  id,
  inbox_id: bandeja,
  status: 'open',
  created_at: 1_793_000_000 + id,
  updated_at: 1_793_000_000 + id,
  last_activity_at: 1_793_000_000 + id,
  labels: [],
  custom_attributes: {},
  meta: { sender: { id: 9000 + id, phone_number: `+5730099${String(id).padStart(5, '0')}` } },
} as ConversacionChatwootLeida);

const entornoPrevio = process.env.CHATWOOT_BANDEJAS_CRM;
afterEach(() => {
  if (entornoPrevio === undefined) delete process.env.CHATWOOT_BANDEJAS_CRM;
  else process.env.CHATWOOT_BANDEJAS_CRM = entornoPrevio;
});

function montar() {
  const lector = new LectorDoble();
  lector.bandejasCuenta = [
    { id: 4, name: 'WhatsApp A', channel_type: 'Channel::Whatsapp', webhook_url: null },
    { id: 5, name: 'WhatsApp CRM', channel_type: 'Channel::Api', webhook_url: null },
    { id: 6, name: 'WhatsApp B', channel_type: 'Channel::Whatsapp', webhook_url: null },
    { id: 7, name: 'WhatsApp QR · Prueba', channel_type: 'Channel::Api', webhook_url: WEBHOOK_7 },
  ];
  lector.conversaciones = [conv(1, 4), conv(2, 5), conv(3, 7), conv(4, 6)];
  const sinc = new SincronizadorChatwoot(lector as unknown as LectorChatwoot, { modoProceso: 'api' } as never, { hash: (t: string) => `h:${t}` } as never);
  (sinc as unknown as { log: { log(): void; warn(): void } }).log = { log: () => undefined, warn: () => undefined };
  return { sinc, lector };
}

describe('el sincronizador lee las líneas por QR sin tocar CHATWOOT_BANDEJAS_CRM', () => {
  it('con CHATWOOT_BANDEJAS_CRM=4,6: lee la 4, la 6 y la 7 (QR); la de pruebas, no', async () => {
    process.env.CHATWOOT_BANDEJAS_CRM = '4,6';
    const { sinc } = montar();
    await sinc.sincronizar(1_793_100_000_000);
    assert.deepEqual(sinc.todas().map((c) => [c.id, c.bandejaId]).sort(), [[1, 4], [3, 7], [4, 6]]);
    assert.deepEqual([...sinc.bandejasQr()], [7]);
    assert.deepEqual([...sinc.filtroBandejas()!].sort(), [4, 6, 7]);
    assert.equal(sinc.esBandejaQr(7), true);
    assert.equal(sinc.esBandejaQr(5), false);
    assert.equal(sinc.lineaQr(7), 'WhatsApp QR · Prueba');
    assert.equal(sinc.lineaQr(4), null);
    assert.deepEqual(sinc.estado().bandejas.map((b) => b.id).sort(), [4, 6, 7]);
  });

  it('un número que se conecta después entra solo: la pasada incremental que ve su bandeja relee la lista (como mucho una vez por minuto)', async () => {
    process.env.CHATWOOT_BANDEJAS_CRM = '4,6';
    const { sinc, lector } = montar();
    const t0 = 1_793_100_000_000;
    await sinc.sincronizar(t0);
    assert.equal(lector.lecturasBandejas, 1);
    // Se conecta la 8 y llega su primera conversación.
    lector.bandejasCuenta.push({ id: 8, name: 'Sede norte', channel_type: 'Channel::Api', webhook_url: WEBHOOK_8 });
    lector.actualizadas = [conv(5, 8)];
    // A los 20 s todavía no relee (tope de una vez por minuto): la 8 no se conoce y no entra.
    await sinc.sincronizar(t0 + 20_000);
    assert.equal(lector.lecturasBandejas, 1);
    assert.equal(sinc.conversacion(5), undefined);
    // Pasado el minuto, sí: la 8 es por QR y su conversación entra.
    await sinc.sincronizar(t0 + 61_000);
    assert.equal(lector.lecturasBandejas, 2);
    assert.equal(sinc.conversacion(5)?.bandejaId, 8);
    assert.equal(sinc.lineaQr(8), 'WhatsApp QR · Sede norte');
    // Una bandeja desconocida que no es por QR (una nueva de Meta fuera de la lista) no entra.
    lector.bandejasCuenta.push({ id: 9, name: 'Instagram', channel_type: 'Channel::Instagram', webhook_url: null });
    lector.actualizadas = [conv(6, 9)];
    await sinc.sincronizar(t0 + 130_000);
    assert.equal(sinc.conversacion(6), undefined);
  });

  it('lineasQrAlDia (para el envío a Meta): sin pasada todavía, lee las bandejas una vez; con la lista reciente, no vuelve a leer', async () => {
    const { sinc, lector } = montar();
    assert.deepEqual([...(await sinc.lineasQrAlDia(1_793_100_000_000))], [7]);
    assert.equal(lector.lecturasBandejas, 1);
    await sinc.lineasQrAlDia(1_793_100_060_000);
    assert.equal(lector.lecturasBandejas, 1);
    // Chatwoot no contesta: lanza (quien llama reintenta; nunca supone que no es por QR).
    const roto = montar();
    roto.lector.bandejas = async () => Promise.reject(new Error('Chatwoot no contesta'));
    await assert.rejects(() => roto.sinc.lineasQrAlDia());
  });

  it('el lector solo trae id, nombre, canal y webhook de cada bandeja (nunca hmac_token ni secret)', async () => {
    const lector = new LectorChatwoot({ chatwoot: { url: 'http://chatwoot.prueba', token: 'tok', cuentaId: '1' } } as never);
    const previo = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ payload: [{ id: 7, name: 'WhatsApp QR · Prueba', channel_type: 'Channel::Api', webhook_url: WEBHOOK_7, hmac_token: 'SECRETO-1', secret: 'SECRETO-2' }] }),
        { status: 200 },
      )) as typeof fetch;
    try {
      const bandejas = await lector.bandejas();
      // también el proveedor (aquí ninguno: es una bandeja API).
      assert.deepEqual(bandejas, [{ id: 7, name: 'WhatsApp QR · Prueba', channel_type: 'Channel::Api', webhook_url: WEBHOOK_7, provider: null }]);
      assert.ok(!JSON.stringify(bandejas).includes('SECRETO'));
    } finally {
      globalThis.fetch = previo;
    }
  });
});

describe('migración 090', () => {

});
