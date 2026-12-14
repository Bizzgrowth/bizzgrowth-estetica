import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import type { INestApplication } from '@nestjs/common';
import { AppModule } from '../src/app.module';
import { CasosFichaContacto, ControladorFichaContacto, INICIO_NOTA_TRASPASO, interesesDe, notaDeTraspaso } from '../src/modulos/chatwoot-botones/ficha-contacto';
import { INTERRUPTOR_FICHA_CHATWOOT, opcionesPanelChatwoot } from '../src/modulos/chatwoot-botones/panel-comun';
import { olvidarSesionesChatwoot } from '../src/modulos/chatwoot-botones/sesion-chatwoot';
import { Auditor } from '../src/nucleo/auditor';
import { PUBLICO } from '../src/nucleo/decoradores';
import { auditoriaDe, baseConTransaccion, cifradorTransparente, crearCitaDirecta, crearCuenta, crearProfesional, crearCliente } from './apoyo-casos';
import { autorizarComercial } from './apoyo-autorizacion';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';
import { chatwootFalso, levantarPanel, sellador, SESION_AGENTE, SESION_OTRA_CUENTA, TOKEN_CRM, type ChatwootFalso } from './apoyo-panel-chatwoot';

/**
 * La ficha del panel «Contacto» de Chatwoot: `GET /api/chatwoot-botones/ficha?conversacion=N`, lo que
 * pinta `frontend-crm/public/chatwoot/ficha-contacto.js` en lugar de las 8 secciones nativas.
 *
 * Lo que se fija:
 * - apagada por defecto (`CRM_FICHA_CHATWOOT`): `{activo:false}`, sin preguntar nada (el script no toca el panel);
 * - el permiso es el de Chatwoot (sesión de la cuenta: si no, 401; conversación que Chatwoot no le deja ver: 403);
 * - los datos son SOLO los de la persona de esa conversación (otra persona de la misma cuenta nunca aparece);
 * - lo que trae: nombre, teléfono, intereses (CRM + agente, sin repetir), próxima cita que sigue en pie y la lista,
 * etapa del pipeline, temperatura, consentimiento (el último), autorización comercial, el último resumen
 *   de traspaso de la IA (solo una nota privada del bot que empieza como la del agente) y notas con gestiones;
 * - cada lectura queda en la auditoría, sin datos personales;
 * - sin la tabla de la autorización (053 sin aplicar) la ficha sale igual, con `sin_dato`.
 * Datos inventados ([EJEMPLO], .invalid, +5700…).
 */

let pg: PGlite;
let chatwoot: ChatwootFalso;
let app: INestApplication;
let base = '';
let cuentaId = '';
let clienteId = '';
let leadId = '';
const TEL = '+570000000101';
const TEL_OTRA = '+570000000202';
const TEL_LEAD = '+570000000303';

const ahoraMas = (dias: number) => new Date(Date.now() + dias * 86_400_000).toISOString();

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  const profesional = await crearProfesional(pg, cuentaId, 'Profesional [EJEMPLO]');
  clienteId = await crearCliente(pg, cuentaId, { nombres: 'Laura', primerApellido: 'Ejemplo', telefono: TEL });
  await pg.query(`UPDATE clientes SET telefono_hash = $1, notas_comerciales = 'Prefiere la tarde [EJEMPLO]' WHERE id = $2`, [sellador.hash(TEL), clienteId]);
  const proc = randomUUID();
  await pg.query(`INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica) VALUES ($1,$2,'P-FICHA','membresía','general','x')`, [proc, cuentaId]);
  leadId = randomUUID();
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, cliente_id, servicio_interes_id)
     VALUES ($1,$2,'Laura',$3,$4,'whatsapp','convertido',$5,$6)`,
    [leadId, cuentaId, TEL, sellador.hash(TEL), clienteId, proc],
  );
  await pg.query(`INSERT INTO lead_scores (lead_id, cuenta_id, score, nivel) VALUES ($1,$2,80,'caliente')`, [leadId, cuentaId]);
  // Citas: una pasada, una futura CANCELADA (no es «la próxima») y una futura en pie.
  await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: profesional, inicio: ahoraMas(-10), estado: 'asistio' });
  await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: profesional, inicio: ahoraMas(1), estado: 'cancelada' });
  await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: profesional, inicio: ahoraMas(3), estado: 'confirmada_local', tipo: 'servicio' });
  // Pipeline de clientes (recepción) con una etapa.
  const pipeline = randomUUID();
  const etapa = randomUUID();
  await pg.query(`INSERT INTO pipelines (id, cuenta_id, nombre, equipo, tipo_persona) VALUES ($1,$2,'Recepción [EJEMPLO]','recepcion','cliente')`, [pipeline, cuentaId]);
  await pg.query(`INSERT INTO pipeline_etapas (id, pipeline_id, nombre, orden) VALUES ($1,$2,'Confirmar cita',0)`, [etapa, pipeline]);
  await pg.query(`INSERT INTO pipeline_posiciones (id, pipeline_id, cuenta_id, tipo_persona, cliente_id, etapa_id) VALUES ($1,$2,$3,'cliente',$4,$5)`, [randomUUID(), pipeline, cuentaId, clienteId, etapa]);
  // Consentimiento: primero rechazado, luego aceptado (cuenta el último).
  const auditor = new Auditor(baseConTransaccion(pg) as never);
  await auditor.registrar({ cuentaId, actorId: null, accion: 'consentimiento_datos_rechazado', recurso: 'lead', recursoId: leadId, solicitudId: randomUUID(), despues: {} });
  await new Promise((r) => setTimeout(r, 5));
  await auditor.registrar({ cuentaId, actorId: null, accion: 'consentimiento_datos_aceptado', recurso: 'lead', recursoId: leadId, solicitudId: randomUUID(), despues: {} });
  await autorizarComercial(pg, cuentaId, 'cliente', clienteId, { decision: 'aceptada' });
  await pg.query(`INSERT INTO interacciones (id, cuenta_id, cliente_id, tipo, resultado, nota) VALUES ($1,$2,$3,'llamada_saliente','contesto','Confirmó por teléfono [EJEMPLO]')`, [randomUUID(), cuentaId, clienteId]);
  // Otra persona de la misma cuenta: nunca debe aparecer.
  const otra = await crearCliente(pg, cuentaId, { nombres: 'Marta', primerApellido: 'Otra', telefono: TEL_OTRA });
  await pg.query(`UPDATE clientes SET telefono_hash = $1, notas_comerciales = 'NOTA DE OTRA PERSONA' WHERE id = $2`, [sellador.hash(TEL_OTRA), otra]);
  // Un lead sin cliente.
  await pg.query(`INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, notas) VALUES ($1,$2,'Sofía [EJEMPLO]',$3,$4,'whatsapp','nuevo','Quiere info de paquete')`, [
    randomUUID(),
    cuentaId,
    TEL_LEAD,
    sellador.hash(TEL_LEAD),
  ]);
  chatwoot = await chatwootFalso();
  ({ app, base } = await levantarPanel(pg, chatwoot, null));
});

after(async () => {
  await app.close();
  await chatwoot.cerrar();
  await pg.close();
});

const nota = (id: number, contenido: string, o: Record<string, unknown> = {}) => ({ id, content: contenido, private: true, message_type: 1, created_at: 1_793_000_000 + id, sender: { type: 'agent_bot', id: 1 }, ...o });

beforeEach(() => {
  olvidarSesionesChatwoot();
  chatwoot.peticiones.length = 0;
  chatwoot.convs = [
    {
      id: 42,
      inbox_id: 4,
      status: 'open',
      telefono: TEL,
      nombre: 'Laura WhatsApp',
      interes: 'membresía, paquete',
      mensajes: [
        nota(500, `${INICIO_NOTA_TRASPASO} Por qué: pidió una persona. Resumen de la conversación (sin datos personales): intereses: membresía.`),
        { id: 501, content: 'hola', private: false, message_type: 0, created_at: 1_793_000_501, sender: { type: 'contact' } },
        nota(502, `${INICIO_NOTA_TRASPASO} Por qué: pregunta de salud. Resumen de la conversación (sin datos personales): intereses: paquete.`),
        // Ni una nota de una persona ni un mensaje público con el mismo texto son el resumen de la IA.
        nota(503, `${INICIO_NOTA_TRASPASO} copiado por una asesora`, { sender: { type: 'user', id: 9 } }),
        nota(504, `${INICIO_NOTA_TRASPASO} público`, { private: false }),
      ],
    },
    { id: 43, inbox_id: 4, status: 'pending', telefono: TEL_LEAD },
    { id: 44, inbox_id: 4, status: 'pending', telefono: '+570000000999' },
    { id: 77, inbox_id: 5, status: 'open', telefono: TEL_OTRA },
  ];
});

const pedir = (conversacion: string | number, cabeceras: Record<string, string> = SESION_AGENTE, url = base) =>
  fetch(`${url}/api/chatwoot-botones/ficha?conversacion=${encodeURIComponent(String(conversacion))}`, { headers: cabeceras });

describe('ficha del panel «Contacto» · CRM', () => {
  it('la ruta es pública para la guardia del CRM (la sesión es la de Chatwoot) y está registrada en AppModule', () => {
    assert.equal(Reflect.getMetadata(PUBLICO, ControladorFichaContacto.prototype.ficha), true);
    assert.ok((Reflect.getMetadata('controllers', AppModule) as unknown[]).includes(ControladorFichaContacto));
  });

  it('CRM_FICHA_CHATWOOT: apagada por defecto; solo «encendido» enciende', () => {
    assert.equal(opcionesPanelChatwoot(null, {}).ficha, false);
    assert.equal(opcionesPanelChatwoot(null, { [INTERRUPTOR_FICHA_CHATWOOT]: 'encendido' }).ficha, true);
  });

  it('apagada: {activo:false} sin preguntar nada a Chatwoot (el script deja el panel nativo)', async () => {
    const apagada = await levantarPanel(pg, chatwoot, null, { ficha: false });
    try {
      assert.deepEqual(await (await pedir(42, SESION_AGENTE, apagada.base)).json(), { activo: false });
      assert.deepEqual(chatwoot.peticiones, []);
    } finally {
      await apagada.app.close();
    }
  });

  it('en una bandeja que el CRM no lee (fuera de CHATWOOT_BANDEJAS_CRM y que no es una línea por QR conocida) no hay ficha: {activo:false} y el panel nativo', async () => {
    chatwoot.convs.push({ id: 91, inbox_id: 7, status: 'open', telefono: TEL });
    const bandejasAntes = chatwoot.bandejasDe['tok-agente'];
    chatwoot.bandejasDe['tok-agente'] = [...(bandejasAntes ?? [4]), 7];
    const previo = process.env.CHATWOOT_BANDEJAS_CRM;
    process.env.CHATWOOT_BANDEJAS_CRM = '4,6';
    try {
      assert.deepEqual(await (await pedir(91)).json(), { activo: false });
      assert.equal((await (await pedir(42)).json() as any).activo, true, 'la 4 sigue con ficha');
    } finally {
      chatwoot.bandejasDe['tok-agente'] = bandejasAntes ?? [4];
      if (previo === undefined) delete process.env.CHATWOOT_BANDEJAS_CRM;
      else process.env.CHATWOOT_BANDEJAS_CRM = previo;
    }
  });

  it('una línea por QR (la 7, que el sincronizador reconoce) sí tiene ficha: persona, origen «WhatsApp QR · <línea>», etapa editable y sin «Llenar con IA»', async () => {
    // El lead de la conversación, con el teléfono verificado como lo deja Evolution: `identifier` = JID y contact_inbox de la 7 (Channel::Api).
    const tel = '+570000000707';
    await pg.query(`INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, utm_origen) VALUES ($1,$2,'Qr [EJEMPLO]',$3,$4,'whatsapp','nuevo','whatsapp_qr')`, [
      randomUUID(),
      cuentaId,
      tel,
      sellador.hash(tel),
    ]);
    const apiQr = { source_id: '6f0c0b8e-uuid-de-chatwoot', inbox: { id: 7, channel_type: 'Channel::Api' } };
    chatwoot.convs.push(
      { id: 95, inbox_id: 7, status: 'open', telefono: tel, identificador: '570000000707@s.whatsapp.net', contactInboxes: [apiQr] },
      // El mismo caso con el `identifier` de otro número (o un JID @lid): no está verificado.
      { id: 96, inbox_id: 7, status: 'open', telefono: tel, identificador: '570000000999@s.whatsapp.net', contactInboxes: [apiQr], contactoId: 5096 },
      { id: 97, inbox_id: 7, status: 'open', telefono: tel, identificador: '1234567890@lid', contactInboxes: [apiQr], contactoId: 5097 },
    );
    chatwoot.bandejasDe['tok-agente'] = [4, 7];
    const sincronizador = {
      conversacion: () => undefined,
      filtroBandejas: () => new Set([4, 6, 7]),
      lineaQr: (id: number) => (id === 7 ? 'WhatsApp QR · Recepción [EJEMPLO]' : null),
    };
    const { SincronizadorChatwoot } = await import('../src/modulos/crm/sincronizador-chatwoot');
    const conQr = await levantarPanel(pg, chatwoot, null, { llenarIa: true }, { proveedores: [{ provide: SincronizadorChatwoot, useValue: sincronizador }] });
    const previo = process.env.CHATWOOT_BANDEJAS_CRM;
    process.env.CHATWOOT_BANDEJAS_CRM = '4,6';
    try {
      const f = (await (await pedir(95, SESION_AGENTE, conQr.base)).json()) as any;
      assert.equal(f.activo, true);
      assert.equal(f.persona.tipo, 'lead');
      assert.deepEqual(f.origen, { tipo: 'linea_qr', linea: 'WhatsApp QR · Recepción [EJEMPLO]' });
      assert.equal(f.llenarIa, false, 'sin IA en una línea por QR');
      assert.equal(f.motivoNoEditable, null, 'la etapa y la temperatura se cambian como en la 4');
      for (const conv of [96, 97]) {
        const g = (await (await pedir(conv, SESION_AGENTE, conQr.base)).json()) as any;
        assert.equal(g.persona, null, `conversación ${conv}: sin verificar, sin ficha del CRM`);
      }
      // La 4 sigue con su origen de siempre (sin anuncio: null).
      assert.equal(((await (await pedir(42, SESION_AGENTE, conQr.base)).json()) as any).origen, null);
    } finally {
      await conQr.app.close();
      chatwoot.bandejasDe['tok-agente'] = [4];
      if (previo === undefined) delete process.env.CHATWOOT_BANDEJAS_CRM;
      else process.env.CHATWOOT_BANDEJAS_CRM = previo;
    }
  });

  it('sin sesión o de otra cuenta: 401; una conversación que Chatwoot no le deja ver: 403', async () => {
    assert.equal((await pedir(42, {})).status, 401);
    assert.equal((await pedir(42, SESION_OTRA_CUENTA)).status, 401);
    const r = await pedir(77);
    assert.equal(r.status, 403);
    assert.ok(!JSON.stringify(await r.json()).includes('Marta'));
  });

  it('cliente: todo lo útil para la asesora, solo de ella', async () => {
    const r = await pedir(42);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const f = (await r.json()) as any;
    assert.equal(f.activo, true);
    assert.deepEqual(f.persona, { tipo: 'cliente', nombre: 'Laura Ejemplo', estado: 'activo', rutaCrm: `/panel/clientes?ficha=${clienteId}` });
    // la ficha trae también el id del contacto en Chatwoot y su @usuario (null si escribe con número).
    assert.deepEqual(f.contacto, { nombre: 'Laura WhatsApp', telefono: TEL, usuario: null, id: f.contacto.id });
    assert.equal(typeof f.contacto.id, 'number');
    assert.deepEqual(f.intereses, ['membresía', 'paquete'], 'el del CRM y el del agente, sin repetir (sin distinguir mayúsculas)');
    assert.equal(f.citas.proxima.estado, 'confirmada_local', 'la cancelada no es la próxima');
    assert.equal(f.citas.proxima.tipo, 'servicio');
    assert.equal(f.citas.lista.length, 3);
    assert.deepEqual(f.pipeline.map((p: any) => [p.pipeline, p.etapa]), [['Recepción [EJEMPLO]', 'Confirmar cita']]);
    assert.equal(f.temperatura, 'caliente');
    assert.equal(f.consentimientoDatos.estado, 'aceptado', 'el último registro');
    assert.equal(f.autorizacionComercial, 'aceptada');
    assert.match(f.resumenTraspaso.texto, /pregunta de salud/, 'la ÚLTIMA nota de traspaso del bot');
    assert.equal(f.notas.texto, 'Prefiere la tarde [EJEMPLO]');
    assert.deepEqual(f.notas.gestiones.map((g: any) => [g.tipo, g.resultado]), [['llamada_saliente', 'contesto']]);
    const todo = JSON.stringify(f);
    assert.ok(!todo.includes('Marta') && !todo.includes('NOTA DE OTRA PERSONA'), 'nada de otra persona');
  });

  it('lead sin cliente: sin citas; persona lead con sus notas', async () => {
    const f = (await (await pedir(43)).json()) as any;
    assert.equal(f.persona.tipo, 'lead');
    assert.equal(f.persona.nombre, 'Sofía [EJEMPLO]');
    assert.deepEqual(f.citas, { proxima: null, lista: [] });
    assert.equal(f.notas.texto, 'Quiere info de paquete');
    assert.equal(f.consentimientoDatos.estado, 'sin_registro');
    assert.equal(f.autorizacionComercial, 'sin_registro');
    assert.equal(f.resumenTraspaso, null);
  });

  it('contacto sin ficha en el CRM: persona null y solo lo de Chatwoot', async () => {
    const f = (await (await pedir(44)).json()) as any;
    assert.equal(f.persona, null);
    assert.equal(f.contacto.telefono, '+570000000999');
    assert.deepEqual(f.citas, { proxima: null, lista: [] });
  });

  it('cada lectura queda en la auditoría: la persona, la conversación y el usuario de Chatwoot (sin datos personales)', async () => {
    await pedir(42);
    const ultima = (await auditoriaDe(pg, 'ficha_contacto_chatwoot_leida')).at(-1)!;
    assert.equal(ultima.recurso_id, clienteId);
    assert.deepEqual(ultima.despues, { chatwootConversacionId: 42, chatwootUsuarioId: 9, encontrada: true });
    assert.equal(ultima.actor_id, null);
  });

  it('el resumen de traspaso se lee con la sesión de quien mira (sus mensajes) y busca hacia atrás por páginas', async () => {
    const conv = chatwoot.convs[0]!;
    conv.mensajes = [
      nota(100, `${INICIO_NOTA_TRASPASO} Por qué: antigua.`),
      ...Array.from({ length: 45 }, (_, i) => ({ id: 200 + i, content: `m${i}`, private: false, message_type: i % 2, created_at: 1_793_001_000 + i, sender: { type: i % 2 ? 'user' : 'contact' } })),
    ];
    const f = (await (await pedir(42)).json()) as any;
    assert.match(f.resumenTraspaso.texto, /antigua/);
    assert.ok(chatwoot.peticiones.some((p) => p.includes('/conversations/42/messages?before=')), 'pasó de página');
  });
});

describe('ficha del panel «Contacto» · piezas', () => {
  it('notaDeTraspaso: solo notas PRIVADAS del BOT que empiezan como la del agente; la más reciente', () => {
    assert.equal(notaDeTraspaso([]), null);
    assert.equal(notaDeTraspaso([nota(1, 'Agente de IA: otra cosa')]), null);
    assert.equal(notaDeTraspaso([nota(1, `${INICIO_NOTA_TRASPASO} x`, { sender: { type: 'user' } })]), null);
    assert.equal(notaDeTraspaso([nota(1, `${INICIO_NOTA_TRASPASO} x`, { private: false })]), null);
    assert.match(notaDeTraspaso([nota(2, `${INICIO_NOTA_TRASPASO} nueva`), nota(1, `${INICIO_NOTA_TRASPASO} vieja`)])!.texto, /nueva/);
  });



  it('interesesDe: separa por comas, quita vacíos y repetidos sin distinguir mayúsculas, conserva el orden', () => {
    assert.deepEqual(interesesDe('membresía', 'membresía, paquete , ', null, 'Paquete'), ['membresía', 'paquete']);
  });

  it('sin la tabla de la autorización comercial (053 sin aplicar): la ficha sale igual con «sin_dato»', async () => {
    const db = baseConTransaccion(pg);
    const rota = {
      query: (texto: string, params?: unknown[]) => (texto.includes('autorizaciones_comerciales') ? Promise.reject(new Error('relation "autorizaciones_comerciales" does not exist')) : db.query(texto, params)),
    };
    const casos = new CasosFichaContacto(
      { cuenta: { baseUrl: chatwoot.url, accountId: '1', token: TOKEN_CRM }, iaContinua: false, ficha: true },
      rota as never,
      cifradorTransparente as never,
      sellador,
      { registrar: async () => undefined },
      { actualizarClienteDe: async () => undefined },
    );
    const f = (await casos.ficha({ 'x-cw-access-token': 'tok-agente', 'x-cw-client': 'cli-b', 'x-cw-uid': 'asesora@ejemplo.invalid' }, '42')) as any;
    assert.equal(f.autorizacionComercial, 'sin_dato');
    assert.equal(f.persona.nombre, 'Laura Ejemplo');
  });
});
