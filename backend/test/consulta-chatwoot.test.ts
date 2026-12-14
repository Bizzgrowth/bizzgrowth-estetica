import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import type { ConversacionChatwootLeida } from '../src/integraciones/lector-chatwoot';
import { ConsultaChatwoot, ErrorChatwootNoDisponible } from '../src/modulos/chatwoot-app/consulta-chatwoot';
import { personaPorHash } from '../src/modulos/chatwoot-app/persona-de-conversacion';
import { validarConversacionId } from '../src/modulos/chatwoot-app/reglas';
import { identidadDe } from '../src/modulos/crm/conversaciones-derivadas';
import { CasosAgenteInterno } from '../src/modulos/interno/casos-agente-interno';
import { Auditor } from '../src/nucleo/auditor';
import { Configuracion } from '../src/nucleo/configuracion';
import { ErrorNoEncontrado, ErrorValidacion } from '../src/nucleo/errores-http';
import { baseConTransaccion, cifradorTransparente } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Lo que comparten las páginas y paneles del CRM dentro de Chatwoot
 * (`modulos/chatwoot-app/`): el número de conversación que llega del
 * navegador, la consulta de la conversación a Chatwoot y la persona que se
 * encuentra por su identidad. Nació con la Ficha CRM (Dashboard App), que se
 * quitó; la siguen usando el panel «Contacto», el pipeline de
 * las asesoras, los botones de la IA y el retorno a Meta.
 */

/** El hash de búsqueda, transparente: la prueba mira la regla, no el HMAC. */
const sellador = { hash: (texto: string) => `h:${texto}` };

describe('consulta-chatwoot · número de conversación', () => {
  it('acepta el display_id, en número o en texto', () => {
    assert.equal(validarConversacionId('12'), 12);
    assert.equal(validarConversacionId(7), 7);
  });

  it('rechaza todo lo que no sea un entero positivo corto: va a una URL de la API de Chatwoot', () => {
    for (const malo of ['', '0', '-1', '1.5', '12/messages', '../1', '1?x=2', 'abc', '12345678901', null, undefined, {}]) {
      assert.throws(() => validarConversacionId(malo), ErrorValidacion, `debería rechazar ${JSON.stringify(malo)}`);
    }
  });
});

//*****************************************************************//
//****  Consulta a Chatwoot (sin red: fetch simulado)          ****//
//*****************************************************************//

describe('consulta-chatwoot · consulta de la conversación en Chatwoot', () => {
  const MINIMAS: Record<string, string> = {
    DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/d',
    JWT_SECRETO: 'secreto-de-prueba-largo',
    CIFRADO_CLAVE: 'a'.repeat(64),
    HMAC_CLAVE: 'b'.repeat(64),
  };
  let previo: NodeJS.ProcessEnv;
  let fetchPrevio: typeof fetch;
  const llamadas: { url: string; headers: Record<string, string> }[] = [];

  beforeEach(() => {
    previo = { ...process.env };
    fetchPrevio = globalThis.fetch;
    llamadas.length = 0;
    Object.assign(process.env, MINIMAS, { CHATWOOT_URL: 'http://chatwoot:3000/', CHATWOOT_TOKEN: 'tok-admin', CHATWOOT_CUENTA_ID: '4' });
  });
  afterEach(() => {
    process.env = previo;
    globalThis.fetch = fetchPrevio;
  });

  function responder(estado: number, cuerpo: unknown): void {
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      llamadas.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
      return new Response(typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo), { status: estado });
    }) as typeof fetch;
  }

  it('pide la conversación de la cuenta configurada con la cabecera con guion', async () => {
    responder(200, { id: 12, status: 'open', meta: { sender: { id: 3, phone_number: '+573001112233' } } });
    const conversacion = await new ConsultaChatwoot(new Configuracion()).conversacion(12);
    assert.equal(conversacion.id, 12);
    assert.equal(llamadas[0]?.url, 'http://chatwoot:3000/api/v1/accounts/4/conversations/12');
    assert.equal(llamadas[0]?.headers['api-access-token'], 'tok-admin');
  });

  it('una conversación que no existe es 404 del CRM; un fallo de Chatwoot es 502, no 500', async () => {
    responder(404, { error: 'not found' });
    await assert.rejects(new ConsultaChatwoot(new Configuracion()).conversacion(99), ErrorNoEncontrado);
    responder(500, 'boom');
    await assert.rejects(new ConsultaChatwoot(new Configuracion()).conversacion(99), ErrorChatwootNoDisponible);
    responder(200, 'no es json');
    await assert.rejects(new ConsultaChatwoot(new Configuracion()).conversacion(99), ErrorChatwootNoDisponible);
    globalThis.fetch = (async () => { throw new Error('ECONNREFUSED'); }) as typeof fetch;
    await assert.rejects(new ConsultaChatwoot(new Configuracion()).conversacion(99), ErrorChatwootNoDisponible);
  });

  it('si Chatwoot devuelve otra conversación, no se usa', async () => {
    responder(200, { id: 13, meta: { sender: { id: 3, phone_number: '+573001112233' } } });
    await assert.rejects(new ConsultaChatwoot(new Configuracion()).conversacion(12), /no es la pedida/);
  });

  it('sin Chatwoot configurado no llama a nadie y lo dice', async () => {
    delete process.env.CHATWOOT_TOKEN;
    responder(200, {});
    await assert.rejects(new ConsultaChatwoot(new Configuracion()).conversacion(1), /Chatwoot no está conectado al CRM/);
    assert.equal(llamadas.length, 0);
  });
});

//*******************************************************************//
//****  Paridad con el agente: la misma persona en el panel      ****//
//*******************************************************************//

describe('consulta-chatwoot · paridad con la identificación del agente (API interna)', () => {
  let pgParidad: PGlite;
  before(async () => {
    pgParidad = await baseNueva();
    await aplicar(pgParidad, await migracionesDelMigrador());
  });
  after(async () => {
    await pgParidad.close();
  });

  it('el lead que abre el agente por WhatsApp (teléfono) o por DM (id de contacto) es el que encuentra el panel «Contacto»', async () => {
    const cuentaId = randomUUID();
    await pgParidad.query(`INSERT INTO cuentas (id, nombre) VALUES ($1, 'Negocio de paridad')`, [cuentaId]);
    await pgParidad.query(`INSERT INTO ajustes_cuenta (cuenta_id, texto_identificacion, costo_asesoria_cop) VALUES ($1, 'Asistente', 0)`, [cuentaId]);
    const db = baseConTransaccion(pgParidad);
    const agente = new CasosAgenteInterno(db as never, cifradorTransparente as never, sellador as never, new Auditor(db as never));

    for (const contacto of [{ telefono: ' +573004445566 ', id: 31 }, { telefono: null, id: 32 }]) {
      // El agente manda `sender.phone_number` y `sender.id` tal cual llegan (agente-ia `turnos/evento.ts`).
      const delAgente = await agente.contexto({ telefono: contacto.telefono, chatwootContactoId: contacto.id, nombre: 'Marta', chatwootConversacionId: '90' });
      // Lo mismo que hace el panel «Contacto» (`chatwoot-botones/ficha-contacto.ts`): identidad de la conversación → hash → persona.
      const conversacion: ConversacionChatwootLeida = { id: 90, inbox_id: 1, status: 'pending', created_at: 1_760_000_000, meta: { sender: { id: contacto.id, phone_number: contacto.telefono } } };
      const identidad = identidadDe(conversacion);
      assert.ok(identidad, `identidad para ${JSON.stringify(contacto)}`);
      const delPanel = await personaPorHash(db as never, cuentaId, sellador.hash(identidad));
      assert.equal(delAgente.persona.tipo, 'lead');
      assert.equal(delPanel?.tipo, 'lead');
      assert.equal(delPanel?.id, delAgente.persona.id, `misma persona para ${JSON.stringify(contacto)}`);
    }
  });
});
