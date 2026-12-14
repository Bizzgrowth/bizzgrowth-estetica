import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { type INestApplication, Logger, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { AdministracionChatwoot } from '../src/integraciones/chatwoot';
import {
  ACCION_PUESTA,
  ESCRITURAS_POR_VUELTA,
  ETIQUETA_DATOS_MINIMOS,
  EtiquetaDatosMinimos,
  INTENTOS_MAXIMOS,
  INTERRUPTOR_DATOS_MINIMOS,
  REENVIO_MS,
} from '../src/modulos/chatwoot-botones/etiqueta-datos-minimos';
import { celularMostrado, CLAVES_DATOS_MINIMOS, datosMinimosCompletos, ETIQUETADOR_DATOS_MINIMOS } from '../src/modulos/chatwoot-botones/ficha-contacto';
import { CLAVES_LLENABLES, CLIENTE_EXTRAER_DATOS, type ExtraccionAgente, type PropuestaAgente } from '../src/modulos/chatwoot-botones/llenar-con-ia';
import { PROVEEDORES_PANEL_CHATWOOT } from '../src/modulos/chatwoot-botones/panel';
import { olvidarSesionesChatwoot } from '../src/modulos/chatwoot-botones/sesion-chatwoot';
import { SincronizadorChatwoot } from '../src/modulos/crm/sincronizador-chatwoot';
import type { ConversacionDerivada } from '../src/modulos/crm/conversaciones-derivadas';
import { Auditor } from '../src/nucleo/auditor';
import { BaseDatos } from '../src/nucleo/base-datos';
import { Cifrador } from '../src/nucleo/cifrador';
import { Configuracion } from '../src/nucleo/configuracion';
import { baseConTransaccion, crearCuenta } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';
import { chatwootFalso, levantarPanel, sellador, SESION_AGENTE, type ChatwootFalso } from './apoyo-panel-chatwoot';

/**
 * Requerimiento 03 del negocio, «Datos mínimos»: la etiqueta `datos-minimos` de Chatwoot cuando la ficha
 * del CRM tiene nombres, primer apellido, tipo y número de documento y el celular, válidos (`etiqueta-datos-minimos.ts`
 * y `datosMinimosCompletos` de `ficha-contacto.ts`).
 *
 * Lo que se fija, por (la temperatura llenó Chatwoot de 470 mensajes de actividad poniendo y quitando
 * etiquetas): solo se PONE, con un delta que no nombra otra etiqueta; nunca se reenvía si ya la tiene; dos vueltas
 * seguidas escriben una sola vez, y tampoco tras un reinicio (la auditoría es la memoria); los reintentos tienen
 * tope; apagado no hace nada; al guardar desde la ficha y tras «Llenar con IA», en esa conversación; ni el registro
 * ni la auditoría llevan datos de la persona.
 *
 * Datos inventados ([EJEMPLO], .invalid, +5700…). Ninguna prueba sale a la red.
 */

Logger.overrideLogger(false);

const cifrador = new Cifrador({ cifradoClave: randomBytes(32) } as never);
const NOMBRE = 'Ana [EJEMPLO]';
const APELLIDO = 'Ejemplo';
const DOCUMENTO = '1000000001';

let pg: PGlite;
let cuentaId = '';
let siguiente = 7_000;

/** Lo que llega a `AdministracionChatwoot.cambiarEtiquetas`, y un fallo a voluntad. */
function chatwootDoble() {
  const doble = {
    llamadas: [] as { id: number; quitar: string[]; poner: string[] }[],
    falla: null as Error | null,
    configurada: () => true,
    async cambiarEtiquetas(id: number, quitar: readonly string[], poner: readonly string[]): Promise<void> {
      doble.llamadas.push({ id, quitar: [...quitar], poner: [...poner] });
      if (doble.falla) throw doble.falla;
    },
  };
  return doble;
}

function conversacion(id: number, datos: Partial<ConversacionDerivada>): ConversacionDerivada {
  return { id, bandejaId: 4, estado: 'open', ultimaActividad: 1_000, etiquetas: [], identidadHash: null, ficha: null, ...datos } as ConversacionDerivada;
}

function servicio(lista: ConversacionDerivada[], doble = chatwootDoble()) {
  const db = baseConTransaccion(pg);
  const sincronizador = { estado: () => ({ disponible: true }), todas: () => lista };
  const etiquetas = new EtiquetaDatosMinimos(db as never, { modoProceso: 'api' }, sincronizador as never, doble, cifrador, new Auditor(db as never));
  return { etiquetas, doble };
}

interface Datos {
  nombres?: string | null;
  primerApellido?: string | null;
  tipoDocumento?: string | null;
  documento?: string | null;
  /** La identidad (`+<cifras>` o `chatwoot:<id>`, LLENAR-IA-9NOV). */
  telefono?: string;
  /** LLENAR-IA-9NOV (061): el celular que la persona escribió en el chat. */
  celularContacto?: string | null;
}

/** Un lead sin convertir; por defecto, con los cinco datos mínimos. */
async function lead(d: Datos = {}, extra: { estado?: string; demo?: boolean; clienteId?: string } = {}): Promise<{ id: string; hash: string; tel: string }> {
  const n = siguiente++;
  const tel = d.telefono ?? `+57000000${n}`;
  const id = randomUUID();
  const v = <K extends keyof Datos>(k: K, defecto: string) => (k in d ? (d[k] ?? null) : defecto);
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, es_demo, cliente_id,
                        nombres_cifrado, primer_apellido_cifrado, tipo_documento, documento_cifrado, celular_contacto_cifrado)
     VALUES ($1,$2,$3,$4,$5,'whatsapp',$6,$7,$8,$9,$10,$11,$12,$13)`,
    [
      id,
      cuentaId,
      cifrador.cifrar('Lead [EJEMPLO]'),
      cifrador.cifrar(tel),
      sellador.hash(tel),
      extra.estado ?? 'nuevo',
      extra.demo ?? false,
      extra.clienteId ?? null,
      cifrador.sellar(v('nombres', NOMBRE)),
      cifrador.sellar(v('primerApellido', APELLIDO)),
      v('tipoDocumento', 'CC'),
      cifrador.sellar(v('documento', DOCUMENTO)),
      cifrador.sellar(d.celularContacto ?? null),
    ],
  );
  return { id, hash: sellador.hash(tel), tel };
}

async function cliente(): Promise<{ id: string; hash: string }> {
  const n = siguiente++;
  const tel = `+57000000${n}`;
  const id = randomUUID();
  const documento = String(1_100_000_000 + n);
  await pg.query(
    `INSERT INTO clientes (id, cuenta_id, nombres_cifrado, primer_apellido_cifrado, tipo_documento, documento_cifrado, documento_hash, telefono_cifrado, telefono_hash)
     VALUES ($1,$2,$3,$4,'CC',$5,$6,$7,$8)`,
    [id, cuentaId, cifrador.cifrar(NOMBRE), cifrador.cifrar(APELLIDO), cifrador.cifrar(documento), sellador.hash(documento), cifrador.cifrar(tel), sellador.hash(tel)],
  );
  return { id, hash: sellador.hash(tel) };
}

const auditorias = async (conversacionId?: number) =>
  (
    await pg.query<{ accion: string; recurso: string; recurso_id: string; despues: Record<string, unknown> }>(
      `SELECT accion, recurso, recurso_id, despues FROM auditoria WHERE accion = $1 ORDER BY ocurrido_en, id`,
      [ACCION_PUESTA],
    )
  ).rows.filter((f) => conversacionId === undefined || f.despues['chatwootConversacionId'] === conversacionId);

const ENCENDIDO = { [INTERRUPTOR_DATOS_MINIMOS]: 'encendido' };
let convId = 90_000;
const nuevaConv = () => convId++;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
});

after(async () => {
  await pg.close();
});

describe('datos mínimos · la regla (la misma de «Datos de la persona»)', () => {
  const completos = { nombres: NOMBRE, primer_apellido: APELLIDO, tipo_documento: 'CC', documento: DOCUMENTO, celular: '+573001234567' };

  it('son los obligatorios de la sección más el celular', () => {
    assert.deepEqual([...CLAVES_DATOS_MINIMOS], ['nombres', 'primer_apellido', 'tipo_documento', 'documento', 'celular']);
  });

  it('los cinco, válidos → completos; segundo apellido, fecha o correo no hacen falta', () => {
    assert.equal(datosMinimosCompletos(completos), true);
    assert.equal(datosMinimosCompletos({ ...completos, tipo_documento: 'PA', documento: 'AB12345' }), true);
  });

  it('falta uno (o viene en blanco) → no', () => {
    for (const k of CLAVES_DATOS_MINIMOS) {
      assert.equal(datosMinimosCompletos({ ...completos, [k]: null }), false, `sin ${k}`);
      assert.equal(datosMinimosCompletos({ ...completos, [k]: '   ' }), false, `${k} en blanco`);
    }
  });

  it('presente pero inválido → no (validación del CRM y celular de 8 a 15 cifras)', () => {
    assert.equal(datosMinimosCompletos({ ...completos, documento: '12AB' }), false, 'CC con letras');
    assert.equal(datosMinimosCompletos({ ...completos, tipo_documento: 'XX' }), false, 'tipo fuera de la lista');
    assert.equal(datosMinimosCompletos({ ...completos, nombres: 'A' }), false, 'nombre de una letra');
    assert.equal(datosMinimosCompletos({ ...completos, celular: '12345' }), false, 'celular corto');
    assert.equal(datosMinimosCompletos({ ...completos, celular: 'chatwoot:55' }), false, 'no es un teléfono');
  });

  it('LLENAR-IA-9NOV: con identidad chatwoot: cuenta el celular de contacto; sin él, nunca la identidad', () => {
    assert.equal(datosMinimosCompletos({ ...completos, celular: celularMostrado('3001234567', 'chatwoot:55').valor }), true);
    assert.equal(datosMinimosCompletos({ ...completos, celular: celularMostrado(null, 'chatwoot:55').valor }), false);
    assert.equal(datosMinimosCompletos({ ...completos, celular: celularMostrado(null, '+573001234567').valor }), true, 'con WhatsApp, el de WhatsApp');
  });
});

describe('datos mínimos · registro', () => {
  it('va en PROVEEDORES_PANEL_CHATWOOT (que monta AppModule) y la ficha recibe la MISMA instancia por el símbolo', async () => {
    assert.ok((PROVEEDORES_PANEL_CHATWOOT as unknown[]).includes(EtiquetaDatosMinimos));
    const alias = (PROVEEDORES_PANEL_CHATWOOT as unknown[]).find((p) => typeof p === 'object' && p !== null && (p as { provide?: unknown }).provide === ETIQUETADOR_DATOS_MINIMOS);
    assert.equal((alias as { useExisting?: unknown })?.useExisting, EtiquetaDatosMinimos);
    assert.ok((Reflect.getMetadata('providers', AppModule) as unknown[]).includes(EtiquetaDatosMinimos));
    @Module({
      providers: [
        { provide: BaseDatos, useValue: {} },
        { provide: Configuracion, useValue: { modoProceso: 'worker' } },
        { provide: SincronizadorChatwoot, useValue: {} },
        { provide: AdministracionChatwoot, useValue: {} },
        { provide: Cifrador, useValue: cifrador },
        { provide: Auditor, useValue: {} },
        EtiquetaDatosMinimos,
        { provide: ETIQUETADOR_DATOS_MINIMOS, useExisting: EtiquetaDatosMinimos },
      ],
    })
    class ModuloRegistro {}
    const contexto = await NestFactory.createApplicationContext(ModuloRegistro, { logger: false });
    try {
      assert.equal(contexto.get(ETIQUETADOR_DATOS_MINIMOS), contexto.get(EtiquetaDatosMinimos));
    } finally {
      await contexto.close();
    }
  });
});

describe('datos mínimos · la vuelta periódica (lo que ya constaba)', () => {
  it('datos completos → la pone con un delta que solo añade, y lo audita sin datos de la persona', async () => {
    const l = await lead();
    const id = nuevaConv();
    const { etiquetas, doble } = servicio([conversacion(id, { identidadHash: l.hash, etiquetas: ['agendar-asesoria'] })]);
    const r = await etiquetas.reconciliar(1_000_000, ENCENDIDO);
    assert.equal(r.escrituras, 1);
    assert.deepEqual(doble.llamadas, [{ id, quitar: [], poner: [ETIQUETA_DATOS_MINIMOS] }], 'solo añade; no nombra agendar-asesoria ni otra');
    const [a, ...resto] = await auditorias(id);
    assert.equal(resto.length, 0);
    assert.deepEqual([a!.recurso, a!.recurso_id, a!.despues], ['lead', l.id, { chatwootConversacionId: id, origen: 'reconciliacion' }]);
    const texto = JSON.stringify(a);
    for (const dato of [NOMBRE, APELLIDO, DOCUMENTO, l.tel, l.tel.slice(1)]) assert.ok(!texto.includes(dato), `la auditoría no lleva «${dato}»`);
  });

  it('con el conector de verdad: lee, pide el delta de /bulk_actions (solo add, sin «remove» vacío) y relee hasta verla', async () => {
    const l = await lead();
    const id = nuevaConv();
    const enviados: { metodo: string; ruta: string; cuerpo: unknown }[] = [];
    let enChatwoot = ['agendar-asesoria'];
    const fetchPrevio = globalThis.fetch;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const metodo = init?.method ?? 'GET';
      const cuerpo = JSON.parse(String(init?.body ?? 'null')) as { labels?: { add?: string[] } } | null;
      enviados.push({ metodo, ruta: new URL(url).pathname, cuerpo });
      if (metodo === 'POST') {
        enChatwoot = [...enChatwoot, ...(cuerpo?.labels?.add ?? [])];
        return new Response(null, { status: 200 });
      }
      return Response.json({ payload: enChatwoot });
    }) as typeof fetch;
    try {
      const conector = new AdministracionChatwoot({ chatwoot: { url: 'http://chatwoot.prueba.invalid', token: 't', cuentaId: '1' } } as never);
      const db = baseConTransaccion(pg);
      const sincronizador = { estado: () => ({ disponible: true }), todas: () => [conversacion(id, { identidadHash: l.hash })] };
      const e = new EtiquetaDatosMinimos(db as never, { modoProceso: 'api' }, sincronizador as never, conector, cifrador, new Auditor(db as never));
      assert.equal((await e.reconciliar(1_000_000, ENCENDIDO)).escrituras, 1);
    } finally {
      globalThis.fetch = fetchPrevio;
    }
    const lista = `/api/v1/accounts/1/conversations/${id}/labels`;
    assert.deepEqual(enviados, [
      { metodo: 'GET', ruta: lista, cuerpo: null },
      { metodo: 'POST', ruta: '/api/v1/accounts/1/bulk_actions', cuerpo: { type: 'Conversation', ids: [id], labels: { add: [ETIQUETA_DATOS_MINIMOS] } } },
      { metodo: 'GET', ruta: lista, cuerpo: null },
    ]);
  });

  it('falta uno o no es válido → no la pone', async () => {
    const lista: ConversacionDerivada[] = [];
    for (const d of [{ nombres: null }, { primerApellido: null }, { tipoDocumento: null, documento: null }, { documento: null }, { documento: '12AB' }, { telefono: '+5712' }] as Datos[]) {
      const l = await lead(d);
      lista.push(conversacion(nuevaConv(), { identidadHash: l.hash }));
    }
    const { etiquetas, doble } = servicio(lista);
    const r = await etiquetas.reconciliar(1_000_000, ENCENDIDO);
    assert.equal(r.escrituras, 0);
    assert.equal(r.invalidas, 2, 'el documento con letras y el celular corto; los que faltan ni se descifran');
    assert.deepEqual(doble.llamadas, []);
  });

  it('LLENAR-IA-9NOV: identidad chatwoot: con celular de contacto válido → la pone; sin él → no (nunca cuenta la identidad)', async () => {
    const con = await lead({ telefono: `chatwoot:${siguiente + 500_000}`, celularContacto: '3001234567' });
    const sin = await lead({ telefono: `chatwoot:${siguiente + 600_000}` });
    const idCon = nuevaConv();
    const idSin = nuevaConv();
    const { etiquetas, doble } = servicio([conversacion(idCon, { identidadHash: con.hash }), conversacion(idSin, { identidadHash: sin.hash })]);
    const r = await etiquetas.reconciliar(1_000_000, ENCENDIDO);
    // La base es compartida con las pruebas anteriores: se mira lo escrito, no los totales.
    assert.equal(r.escrituras, 1);
    assert.deepEqual(doble.llamadas, [{ id: idCon, quitar: [], poner: [ETIQUETA_DATOS_MINIMOS] }], 'solo la del celular de contacto');
  });

  it('ya la tiene → no escribe', async () => {
    const l = await lead();
    const { etiquetas, doble } = servicio([conversacion(nuevaConv(), { identidadHash: l.hash, etiquetas: ['frio', ETIQUETA_DATOS_MINIMOS] })]);
    const r = await etiquetas.reconciliar(1_000_000, ENCENDIDO);
    assert.deepEqual([r.escrituras, r.yaLaTiene], [0, 1]);
    assert.deepEqual(doble.llamadas, []);
  });

  it('dos vueltas seguidas → una sola escritura; tampoco si una persona la quita ni tras un reinicio', async () => {
    const l = await lead();
    const id = nuevaConv();
    const c = conversacion(id, { identidadHash: l.hash });
    const doble = chatwootDoble();
    const { etiquetas } = servicio([c], doble);
    const t0 = 5_000_000;
    assert.equal((await etiquetas.reconciliar(t0, ENCENDIDO)).escrituras, 1);
    // La foto todavía no la ve (Chatwoot la aplica en un trabajo asíncrono): no se reenvía.
    const segunda = await etiquetas.reconciliar(t0 + 60_000, ENCENDIDO);
    assert.deepEqual([segunda.escrituras, segunda.pendientes], [0, 1]);
    // Chatwoot la aplicó y el sincronizador la trae.
    c.etiquetas = [ETIQUETA_DATOS_MINIMOS];
    assert.deepEqual((await etiquetas.reconciliar(t0 + 120_000, ENCENDIDO)).yaLaTiene, 1);
    // Una persona la quita a mano: el CRM no vuelve a ponerla.
    c.etiquetas = [];
    const quitada = await etiquetas.reconciliar(t0 + REENVIO_MS * 3, ENCENDIDO);
    assert.deepEqual([quitada.escrituras, quitada.yaPuesta], [0, 1]);
    // Reinicio: otro proceso, la misma base. La auditoría dice que ya se puso.
    const reinicio = servicio([c], doble).etiquetas;
    const tras = await reinicio.reconciliar(t0 + REENVIO_MS * 4, ENCENDIDO);
    assert.deepEqual([tras.escrituras, tras.yaPuesta], [0, 1]);
    assert.equal(doble.llamadas.length, 1, 'una sola escritura en Chatwoot');
    assert.equal((await auditorias(id)).length, 1, 'una sola entrada de auditoría');
  });

  it(`sin verla aplicada se reintenta pasado REENVIO_MS, como mucho ${INTENTOS_MAXIMOS} veces en total; nunca en bucle`, async () => {
    const l = await lead();
    const id = nuevaConv();
    const { etiquetas, doble } = servicio([conversacion(id, { identidadHash: l.hash })]);
    const t0 = 9_000_000;
    for (let i = 0; i < INTENTOS_MAXIMOS + 3; i++) await etiquetas.reconciliar(t0 + i * REENVIO_MS, ENCENDIDO);
    assert.equal(doble.llamadas.length, INTENTOS_MAXIMOS);
    assert.equal((await auditorias(id)).length, 1, 'los reintentos no se auditan otra vez');
    const ultima = await etiquetas.reconciliar(t0 + 20 * REENVIO_MS, ENCENDIDO);
    assert.deepEqual([ultima.escrituras, ultima.rendidas], [0, 1]);
  });

  it('si Chatwoot falla, no audita y reintenta pasado REENVIO_MS (con el mismo tope)', async () => {
    const l = await lead();
    const id = nuevaConv();
    const { etiquetas, doble } = servicio([conversacion(id, { identidadHash: l.hash })]);
    doble.falla = new Error('Chatwoot respondió 500 a POST /bulk_actions');
    const t0 = 20_000_000;
    assert.equal((await etiquetas.reconciliar(t0, ENCENDIDO)).fallidas, 1);
    assert.equal((await etiquetas.reconciliar(t0 + 60_000, ENCENDIDO)).pendientes, 1, 'no se insiste en la vuelta siguiente');
    assert.equal((await auditorias(id)).length, 0);
    doble.falla = null;
    assert.equal((await etiquetas.reconciliar(t0 + REENVIO_MS, ENCENDIDO)).escrituras, 1);
    assert.equal(doble.llamadas.length, 2);
    assert.equal((await auditorias(id)).length, 1);
  });

  it('apagado (vacío, «apagado» u otro valor) → no lee ni escribe nada', async () => {
    const l = await lead();
    const { etiquetas, doble } = servicio([conversacion(nuevaConv(), { identidadHash: l.hash })]);
    for (const entorno of [{}, { [INTERRUPTOR_DATOS_MINIMOS]: 'apagado' }, { [INTERRUPTOR_DATOS_MINIMOS]: 'si' }]) {
      assert.equal((await etiquetas.reconciliar(1_000_000, entorno)).estado, 'apagado');
    }
    assert.deepEqual(doble.llamadas, []);
  });

  it('cliente: la encuentra también por la ficha de su lead y elige la conversación más reciente', async () => {
    const p = await cliente();
    const suLead = await lead({ nombres: null, primerApellido: null, tipoDocumento: null, documento: null }, { estado: 'convertido', clienteId: p.id });
    const vieja = nuevaConv();
    const reciente = nuevaConv();
    const { etiquetas, doble } = servicio([
      conversacion(vieja, { identidadHash: p.hash, ultimaActividad: 1_000 }),
      conversacion(reciente, { ficha: { tipo: 'lead', id: suLead.id }, ultimaActividad: 9_000 }),
    ]);
    const r = await etiquetas.reconciliar(1_000_000, ENCENDIDO);
    assert.equal(r.escrituras, 1);
    assert.deepEqual(doble.llamadas.map((x) => x.id), [reciente], 'solo la más reciente');
    assert.equal((await auditorias(reciente))[0]?.recurso, 'cliente');
  });

  it('lead convertido, perdido o de demo, o sin conversación → ninguna llamada', async () => {
    const convertido = await lead({}, { estado: 'convertido' });
    const perdido = await lead({}, { estado: 'perdido' });
    const demo = await lead({}, { demo: true });
    await lead();
    const { etiquetas, doble } = servicio([
      conversacion(nuevaConv(), { identidadHash: convertido.hash }),
      conversacion(nuevaConv(), { identidadHash: perdido.hash }),
      conversacion(nuevaConv(), { identidadHash: demo.hash }),
    ]);
    const r = await etiquetas.reconciliar(1_000_000, ENCENDIDO);
    assert.equal(r.escrituras, 0);
    assert.ok(r.sinConversacion >= 1);
    assert.deepEqual(doble.llamadas, []);
  });

  it(`como mucho ${ESCRITURAS_POR_VUELTA} escrituras por vuelta; el resto, en la siguiente`, async () => {
    const lista: ConversacionDerivada[] = [];
    for (let i = 0; i < ESCRITURAS_POR_VUELTA + 2; i++) lista.push(conversacion(nuevaConv(), { identidadHash: (await lead()).hash }));
    const { etiquetas, doble } = servicio(lista);
    const primera = await etiquetas.reconciliar(30_000_000, ENCENDIDO);
    assert.equal(primera.escrituras, ESCRITURAS_POR_VUELTA);
    assert.ok(primera.aplazadas >= 2);
    const segunda = await etiquetas.reconciliar(30_060_000, ENCENDIDO);
    assert.ok(segunda.escrituras >= 2);
    assert.equal(new Set(doble.llamadas.map((x) => x.id)).size, doble.llamadas.length, 'ninguna conversación dos veces');
    for (const c of lista) assert.ok(doble.llamadas.some((x) => x.id === c.id), `la ${c.id} recibió la etiqueta`);
  });
});

describe('datos mínimos · al guardar desde la ficha y tras «Llenar con IA»', () => {
  let chatwoot: ChatwootFalso;
  let app: INestApplication;
  let base = '';
  let doble = chatwootDoble();
  const sincronizado: ConversacionDerivada[] = [];
  const agente = {
    propuestos: {} as Partial<PropuestaAgente>,
    async extraer(): Promise<ExtraccionAgente> {
      return { propuestos: Object.fromEntries(CLAVES_LLENABLES.map((k) => [k, this.propuestos[k] ?? null])) as PropuestaAgente, llamadas: 1, tokens: 10 };
    },
  };
  const etiquetador = {
    actual: null as EtiquetaDatosMinimos | null,
    alGuardar: (...args: Parameters<EtiquetaDatosMinimos['alGuardar']>) => etiquetador.actual!.alGuardar(...args),
  };

  before(async () => {
    chatwoot = await chatwootFalso();
    ({ app, base } = await levantarPanel(pg, chatwoot, null, { llenarIa: true }, {
      cifrador,
      proveedores: [
        { provide: CLIENTE_EXTRAER_DATOS, useValue: agente },
        { provide: ETIQUETADOR_DATOS_MINIMOS, useValue: etiquetador },
      ],
    }));
  });
  after(async () => {
    await app.close();
    await chatwoot.cerrar();
  });

  let previo: NodeJS.ProcessEnv;
  beforeEach(() => {
    previo = { ...process.env };
    process.env[INTERRUPTOR_DATOS_MINIMOS] = 'encendido';
    delete process.env.CHATWOOT_BANDEJAS_CRM;
    olvidarSesionesChatwoot();
    chatwoot.bandejasDe['tok-agente'] = [4, 7];
    agente.propuestos = {};
    ({ etiquetas: etiquetador.actual, doble } = servicio(sincronizado));
  });
  afterEach(() => {
    process.env = previo;
  });

  /** Un lead con nombre y apellido (le falta el documento) y su conversación en el Chatwoot falso. */
  async function leadConConversacion(etiquetas: string[] = [], bandeja = 4): Promise<{ id: string; conv: number }> {
    const l = await lead({ tipoDocumento: null, documento: null });
    const conv = nuevaConv();
    chatwoot.convs.push({ id: conv, inbox_id: bandeja, status: 'open', telefono: l.tel, etiquetas });
    return { id: l.id, conv };
  }
  const patch = (conversacion: number, campos: Record<string, string | null>) =>
    fetch(`${base}/api/chatwoot-botones/ficha/datos`, { method: 'PATCH', headers: { ...SESION_AGENTE, 'Content-Type': 'application/json' }, body: JSON.stringify({ conversacion, campos }) });
  const llenar = (conversacion: number) =>
    fetch(`${base}/api/chatwoot-botones/ficha/llenar-ia`, { method: 'POST', headers: { ...SESION_AGENTE, 'Content-Type': 'application/json' }, body: JSON.stringify({ conversacion }) });

  it('al completar los datos en la ficha → la pone en ESA conversación; guardar otra vez no la repite', async () => {
    const { id, conv } = await leadConConversacion(['agendar-asesoria']);
    const r = await patch(conv, { tipo_documento: 'CC', documento: '1000000777' });
    assert.equal(r.status, 200, await r.clone().text());
    assert.deepEqual(doble.llamadas, [{ id: conv, quitar: [], poner: [ETIQUETA_DATOS_MINIMOS] }]);
    const [a] = await auditorias(conv);
    assert.deepEqual([a?.recurso, a?.recurso_id, a?.despues], ['lead', id, { chatwootConversacionId: conv, origen: 'ficha' }]);
    // El Chatwoot falso no aplica la etiqueta: la conversación sigue sin ella y aun así no se reenvía.
    assert.equal((await patch(conv, { documento: '1000000778' })).status, 200);
    assert.equal(doble.llamadas.length, 1);
    // La vuelta periódica, con la foto aún sin la etiqueta, tampoco la repite.
    sincronizado.push(conversacion(conv, { identidadHash: sellador.hash(chatwoot.convs.find((c) => c.id === conv)!.telefono!) }));
    await etiquetador.actual!.reconciliar(Date.now(), process.env);
    assert.equal(doble.llamadas.length, 1);
    sincronizado.length = 0;
  });

  it('LLENAR-IA-9NOV: un lead sin número de WhatsApp (chatwoot:) con los datos → la pone cuando la asesora escribe su celular', async () => {
    const contactoId = 800_000 + siguiente;
    const l = await lead({ telefono: `chatwoot:${contactoId}` });
    const conv = nuevaConv();
    chatwoot.convs.push({ id: conv, inbox_id: 4, status: 'open', telefono: null, contactoId });
    assert.equal((await patch(conv, { segundo_apellido: 'Otro' })).status, 200);
    assert.deepEqual(doble.llamadas, [], 'sin celular (la identidad no cuenta), no');
    const r = await patch(conv, { celular: '+57 300 123 4567' });
    assert.equal(r.status, 200, await r.clone().text());
    assert.deepEqual(doble.llamadas, [{ id: conv, quitar: [], poner: [ETIQUETA_DATOS_MINIMOS] }]);
    assert.deepEqual((await auditorias(conv)).map((a) => [a.recurso, a.recurso_id]), [['lead', l.id]]);
  });

  it('si aún falta un dato → no la pone', async () => {
    const { conv } = await leadConConversacion();
    assert.equal((await patch(conv, { segundo_apellido: 'Otro' })).status, 200);
    assert.deepEqual(doble.llamadas, []);
  });

  it('si la conversación ya la tiene → no escribe', async () => {
    const { conv } = await leadConConversacion([ETIQUETA_DATOS_MINIMOS]);
    assert.equal((await patch(conv, { tipo_documento: 'CC', documento: '1000000779' })).status, 200);
    assert.deepEqual(doble.llamadas, []);
  });

  it('tras «Llenar con IA» que completa el documento → la pone, con origen llenar_ia', async () => {
    const { conv } = await leadConConversacion();
    agente.propuestos = { tipo_documento: 'CC', documento: '1000000780' };
    const r = await llenar(conv);
    assert.equal(r.status, 200, await r.clone().text());
    assert.deepEqual(((await r.json()) as { llenados: string[] }).llenados.sort(), ['documento', 'tipo_documento']);
    assert.deepEqual(doble.llamadas.map((x) => x.id), [conv]);
    assert.equal((await auditorias(conv))[0]?.despues['origen'], 'llenar_ia');
  });

  it('con el interruptor apagado → la ficha guarda y no toca la etiqueta', async () => {
    process.env[INTERRUPTOR_DATOS_MINIMOS] = 'apagado';
    const { conv } = await leadConConversacion();
    assert.equal((await patch(conv, { tipo_documento: 'CC', documento: '1000000781' })).status, 200);
    assert.deepEqual(doble.llamadas, []);
    assert.equal((await auditorias(conv)).length, 0);
  });

  it('fuera de CHATWOOT_BANDEJAS_CRM → no la pone', async () => {
    process.env.CHATWOOT_BANDEJAS_CRM = '4';
    const { conv } = await leadConConversacion([], 7);
    assert.equal((await patch(conv, { tipo_documento: 'CC', documento: '1000000782' })).status, 200);
    assert.deepEqual(doble.llamadas, []);
  });

  it('si el etiquetador falla, la ficha guarda igual y responde 200', async () => {
    const { conv } = await leadConConversacion();
    doble.falla = new Error('Chatwoot no respondió');
    const r = await patch(conv, { tipo_documento: 'CC', documento: '1000000783' });
    assert.equal(r.status, 200);
    assert.equal(doble.llamadas.length, 1);
    assert.equal((await auditorias(conv)).length, 0);
  });
});
