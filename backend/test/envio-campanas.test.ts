import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { mock } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import { MensajeriaChatwoot } from '../src/integraciones/chatwoot';
import { MARCA_EJEMPLO, PREFIJO_EJEMPLO } from '../src/modulos/plantillas-whatsapp/casos-plantillas-whatsapp';
import {
  CasosCampanas,
  ENVIO_DETENIDO_POR_PERSONA,
  FALLO_SIN_CONFIRMAR,
  FALLO_SIN_PRIMER_NOMBRE,
  MOTIVO_MISMO_TELEFONO,
  MOTIVOS_EXCLUSION,
  PARADAS,
  CAMPANA_SIN_PLANTILLA,
} from '../src/modulos/supervision/casos-campanas';
import { CasosEnvioCampanas } from '../src/modulos/supervision/casos-envio-campanas';
import { ControladorEnvioCampanas } from '../src/modulos/supervision/controlador-envio-campanas';
import {
  EJEMPLO_NO_SE_ENVIA,
  ENVIO_APAGADO,
  ENVIO_FRENADO,
  ESTADO_ENVIO_CAMPANAS,
  type EstadoEnvioCampanas,
  fueraDeVentana,
  MARCA_DATO_EJEMPLO,
  OPCIONES_ENVIO_CAMPANAS,
  type OpcionesEnvioCampanas,
  PREFIJO_PLANTILLA_EJEMPLO,
  primerNombre,
  proveedoresEnvioCampanas,
  rellenarCuerpo,
  variablesNoPermitidas,
} from '../src/modulos/supervision/envio-campanas';
import { Auditor } from '../src/nucleo/auditor';
import { PERMISO } from '../src/nucleo/decoradores';
import { ErrorReglaNegocio } from '../src/nucleo/errores-http';
import { interruptorDelPanelEncendido, olvidarDecisionesNegocio } from '../src/modulos/interruptores/estado';
import { contextoDe } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';
import { autorizarComercial } from './apoyo-autorizacion';

/**
 * Envío real de campañas detrás de `CRM_ENVIO_CAMPANAS`.
 *
 * Contra PostgreSQL de verdad (PGlite, con la 036), el código real de
 * `casos-campanas.ts`, el conector real de Chatwoot (`MensajeriaChatwoot`) y
 * un Chatwoot falso detrás de `fetch`: ninguna prueba sale a la red. Las
 * opciones salen siempre de `proveedoresEnvioCampanas(entorno)`, que es lo que
 * registra `app.module.ts`: si el interruptor se ignora, estas pruebas lo ven.
 */

Logger.overrideLogger(false);

let pg: PGlite;

/** Lunes, 10:00 en la zona del negocio: dentro de la ventana de la spec de P5 l.55. */
const LUNES_10 = new Date('2026-10-26T15:00:00Z');
const MARTES_10 = new Date('2026-10-27T15:00:00Z');
const URL_CHATWOOT = 'http://chatwoot.prueba';
const BANDEJA_LINEA = '4';
const CONFIG_CHATWOOT = {
  chatwoot: { url: URL_CHATWOOT, token: 'token-admin', tokenEnvio: 'token-envio', cuentaId: '1', inboxId: '1', equipoRecepcionId: null },
};
/** Todo lo que hace falta para enviar, menos el interruptor. */
const CONFIGURADO = {
  CRM_ENVIO_CAMPANAS_BANDEJA: BANDEJA_LINEA,
  CHATWOOT_URL: URL_CHATWOOT,
  CHATWOOT_TOKEN: 'token-admin',
  CHATWOOT_CUENTA_ID: '1',
  CHATWOOT_TOKEN_ENVIO: 'token-envio',
};
const ENCENDIDO = { ...CONFIGURADO, CRM_ENVIO_CAMPANAS: 'encendido' };

const CUERPO = 'Hola {{1}}, ¿te ayudamos a reagendar tu asesoría?';
const PLANTILLA_LINEA = {
  name: 'reagendar_asesoria',
  language: 'es',
  status: 'APPROVED',
  category: 'MARKETING',
  components: [{ type: 'BODY', text: CUERPO }],
};

//*************************************************//
//****  Chatwoot falso (sin red)               ****//
//*************************************************//

interface Peticion {
  metodo: string;
  ruta: string;
  cuerpo: unknown;
}

class ChatwootFalso {
  readonly peticiones: Peticion[] = [];
  readonly mensajes: { conversacion: number; telefono: string; cuerpo: Record<string, unknown> }[] = [];
  readonly plantillas = new Map<string, unknown[]>([[BANDEJA_LINEA, [PLANTILLA_LINEA]]]);
  private readonly contactos = new Map<string, number>();
  private readonly conversaciones: { id: number; contacto: number; inbox: number; status: string }[] = [];
  private readonly etiquetas = new Map<number, string[]>();
  private siguiente = 100;
  /** Los mensajes devuelven 500 (Meta o Chatwoot rechazan). */
  fallarMensajes = false;
  /** Espera antes de aceptar un mensaje: deja que dos envíos se intercalen. */
  demoraMensajeMs = 0;

  telefonoDe(conversacion: number): string {
    const conv = this.conversaciones.find(c => c.id === conversacion);
    for (const [telefono, id] of this.contactos) if (id === conv?.contacto) return telefono;
    return '?';
  }

  readonly fetch = async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const completa = String(url);
    assert.ok(completa.startsWith(`${URL_CHATWOOT}/api/v1/accounts/1/`), `nada sale del Chatwoot falso: ${completa}`);
    const ruta = completa.slice(`${URL_CHATWOOT}/api/v1/accounts/1`.length);
    const metodo = init?.method ?? 'GET';
    const cuerpo = init?.body ? JSON.parse(String(init.body)) : undefined;
    this.peticiones.push({ metodo, ruta, cuerpo });
    const json = (valor: unknown, estado = 200) => new Response(JSON.stringify(valor), { status: estado });
    const [camino, consulta] = ruta.split('?');
    let m: RegExpExecArray | null;

    if ((m = /^\/inboxes\/(\d+)$/.exec(camino ?? '')) && metodo === 'GET') {
      const lista = this.plantillas.get(m[1]!);
      return lista ? json({ id: Number(m[1]), message_templates: lista }) : json({ error: 'no encontrada' }, 404);
    }
    if (camino === '/contacts/search' && metodo === 'GET') {
      const telefono = decodeURIComponent(new URLSearchParams(consulta ?? '').get('q') ?? '');
      const id = this.contactos.get(telefono);
      return json({ payload: id ? [{ id, phone_number: telefono }] : [] });
    }
    if (camino === '/contacts' && metodo === 'POST') {
      const id = this.siguiente++;
      this.contactos.set((cuerpo as { phone_number: string }).phone_number, id);
      return json({ payload: { contact: { id } } });
    }
    if ((m = /^\/contacts\/(\d+)\/conversations$/.exec(camino ?? ''))) {
      const contacto = Number(m[1]);
      return json({
        payload: this.conversaciones.filter(c => c.contacto === contacto).map(c => ({ id: c.id, inbox_id: c.inbox, status: c.status, last_activity_at: c.id })),
      });
    }
    if ((m = /^\/contacts\/(\d+)\/contact_inboxes$/.exec(camino ?? ''))) {
      return json({ source_id: `src-${m[1]}-${(cuerpo as { inbox_id: number }).inbox_id}` });
    }
    if (camino === '/conversations' && metodo === 'POST') {
      const datos = cuerpo as { contact_id: number; inbox_id: number };
      const id = this.siguiente++;
      this.conversaciones.push({ id, contacto: datos.contact_id, inbox: datos.inbox_id, status: 'open' });
      return json({ id, status: 'open', meta: {} });
    }
    if ((m = /^\/conversations\/(\d+)\/labels$/.exec(camino ?? ''))) {
      const conv = Number(m[1]);
      if (metodo === 'POST') this.etiquetas.set(conv, (cuerpo as { labels: string[] }).labels);
      return json({ payload: this.etiquetas.get(conv) ?? [] });
    }
    if ((m = /^\/conversations\/(\d+)\/messages$/.exec(camino ?? '')) && metodo === 'POST') {
      if (this.demoraMensajeMs > 0) await new Promise(listo => setTimeout(listo, this.demoraMensajeMs));
      if (this.fallarMensajes) return json({ error: 'Meta rechazó el mensaje para +573001112233' }, 500);
      const conversacion = Number(m[1]);
      this.mensajes.push({ conversacion, telefono: this.telefonoDe(conversacion), cuerpo: cuerpo as Record<string, unknown> });
      return json({ id: this.siguiente++ });
    }
    if (/^\/conversations\/(\d+)\/(toggle_status|assignments)$/.test(camino ?? '')) return json({});
    return json({ error: `ruta no prevista: ${metodo} ${ruta}` }, 404);
  };
}

let chatwoot: ChatwootFalso;
const fetchOriginal = globalThis.fetch;
beforeEach(() => {
  chatwoot = new ChatwootFalso();
  globalThis.fetch = chatwoot.fetch as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = fetchOriginal;
});

//*************************************************//
//****  Base y montaje                         ****//
//*************************************************//

/** Lo que una prueba quiere que pase después de la próxima transacción (cada envío confirma en la suya). */
const despuesDeTransaccion: (() => Promise<void>)[] = [];

type Cliente = { query(texto: string, params?: unknown[]): Promise<{ rows: any[]; rowCount: number }> };

/**
 * `BaseDatos` sobre PGlite. `morirAlConfirmar(n)`: la n-ésima confirmación
 * («enviado») lanza, como si el proceso muriera justo después de que Chatwoot
 * aceptara el mensaje.
 */
function baseDatos(base: PGlite, opciones: { morirAlConfirmar?: number } = {}) {
  const simple = comoBaseDatos(base);
  let confirmaciones = 0;
  return {
    query: simple.query,
    async transaccion<T>(trabajo: (clienteBd: Cliente) => Promise<T>): Promise<T> {
      const resultado = await base.transaction(async tx =>
        trabajo({
          async query(texto: string, params: unknown[] = []) {
            if (/SET estado = 'enviado'/.test(texto)) {
              confirmaciones += 1;
              if (confirmaciones === opciones.morirAlConfirmar) throw new Error('proceso muerto (simulado)');
            }
            const r = await tx.query(texto, params);
            return { rows: r.rows as any[], rowCount: r.rows.length > 0 ? r.rows.length : (r.affectedRows ?? 0) };
          },
        }),
      );
      await despuesDeTransaccion.shift()?.();
      return resultado;
    },
  };
}

/** Cifra marcando: así se ve que el contenido guardado pasó por el cifrador. Los datos de prueba se guardan en claro. */
const cifrador = { cifrar: (texto: string) => `cifrado(${texto})`, descifrar: (texto: string) => texto };

function valorDe(proveedores: ReturnType<typeof proveedoresEnvioCampanas>, simbolo: symbol): unknown {
  const p = proveedores.find(x => typeof x === 'object' && x !== null && 'provide' in x && x.provide === simbolo) as { useValue?: unknown } | undefined;
  return p?.useValue;
}

/** Monta los casos de uso con lo que registraría `app.module.ts` para ese entorno. */
function montar(entorno: NodeJS.ProcessEnv, extra: { reloj?: () => Date; db?: ReturnType<typeof baseDatos> } = {}) {
  const proveedores = proveedoresEnvioCampanas(entorno);
  const estado = valorDe(proveedores, ESTADO_ENVIO_CAMPANAS) as EstadoEnvioCampanas;
  const registradas = valorDe(proveedores, OPCIONES_ENVIO_CAMPANAS) as OpcionesEnvioCampanas | undefined;
  const opciones = registradas ? { ...registradas, reloj: extra.reloj ?? (() => LUNES_10), dormir: async () => undefined } : null;
  const db = extra.db ?? baseDatos(pg);
  const mensajeria = new MensajeriaChatwoot(CONFIG_CHATWOOT as never);
  return {
    estado,
    registradas,
    campanas: new CasosCampanas(db as never, new Auditor(db as never), cifrador as never, mensajeria, opciones, null, null, estado),
    envio: new CasosEnvioCampanas(db as never, new Auditor(db as never), mensajeria, estado, opciones),
  };
}

interface Escenario {
  cuentaId: string;
  autor: string;
  aprobador: string;
  profesionalId: string;
}

async function escenario(): Promise<Escenario> {
  const cuentaId = randomUUID();
  const autor = randomUUID();
  const aprobador = randomUUID();
  const profesionalId = randomUUID();
  await pg.query(`INSERT INTO cuentas (id, nombre) VALUES ($1, 'Negocio de prueba')`, [cuentaId]);
  for (const [id, nombre] of [[autor, 'Autora'], [aprobador, 'Aprobadora']] as const) {
    await pg.query(
      `INSERT INTO usuarios (id, nombre_completo, email, password_hash, rol, cuenta_id) VALUES ($1, $2, $3, 'x', 'user', $4)`,
      [id, nombre, `${id}@prueba.co`, cuentaId],
    );
  }
  await pg.query(`INSERT INTO profesionales (id, cuenta_id, usuario_id, nombre_visible) VALUES ($1, $2, $3, 'Profesional Prueba')`, [
    profesionalId,
    cuentaId,
    aprobador,
  ]);
  return { cuentaId, autor, aprobador, profesionalId };
}

async function consentir(e: Escenario, clienteId: string, estado: 'aceptado' | 'rechazado', haceMinutos: number): Promise<void> {
  await pg.query(
    `INSERT INTO auditoria (id, cuenta_id, accion, recurso, recurso_id, despues, ocurrido_en)
     VALUES ($1, $2, $3, 'cliente', $4, '{"canal":"whatsapp"}'::jsonb, now() - make_interval(mins => $5))`,
    [randomUUID(), e.cuentaId, estado === 'aceptado' ? 'consentimiento_datos_aceptado' : 'consentimiento_datos_rechazado', clienteId, haceMinutos],
  );
}

let telefonos = 0;
/** Cliente del segmento «no asistió», con consentimiento aceptado. Teléfono fuera del rango de la demo (390). */
async function cliente(
  e: Escenario,
  nombre: string,
  opciones: { telefono?: string; telefonoHash?: string } = {},
): Promise<{ id: string; telefono: string }> {
  const id = randomUUID();
  telefonos += 1;
  const telefono = opciones.telefono ?? `+57301${String(telefonos).padStart(7, '0')}`;
  await pg.query(
    `INSERT INTO clientes (id, cuenta_id, nombres_cifrado, primer_apellido_cifrado, telefono_cifrado, telefono_hash)
     VALUES ($1, $2, $3, 'Pérez', $4, $5)`,
    [id, e.cuentaId, nombre, telefono, opciones.telefonoHash ?? `h-${telefono}`],
  );
  // toda campaña exige la autorización comercial por plantilla; esta persona la tiene (apoyo-autorizacion.ts).
  await autorizarComercial(pg, e.cuentaId, 'cliente', id);
  await pg.query(
    `INSERT INTO citas (id, cuenta_id, cliente_id, profesional_id, tipo, motivo, inicio, fin, estado)
     VALUES ($1, $2, $3, $4, 'asesoria', 'Asesoría', now() - interval '3 days', now() - interval '3 days' + interval '30 minutes', 'no_asistio')`,
    [randomUUID(), e.cuentaId, id, e.profesionalId],
  );
  await consentir(e, id, 'aceptado', 60);
  return { id, telefono };
}

async function plantillaCrm(
  e: Escenario,
  datos: { nombre?: string; cuerpo?: string; descripcion?: string | null; estado?: string } = {},
): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO plantillas_whatsapp (id, cuenta_id, nombre, categoria, idioma, cuerpo, ejemplos, descripcion, estado, meta_id, enviada_en)
     VALUES ($1, $2, $3, 'marketing', 'es', $4, '["Ana"]'::jsonb, $5, $6, '990000000000999', now())`,
    [id, e.cuentaId, datos.nombre ?? 'reagendar_asesoria', datos.cuerpo ?? CUERPO, datos.descripcion ?? null, datos.estado ?? 'aprobada'],
  );
  return id;
}

/** Crea, prepara y aprueba (otra persona) una campaña de «no asistió» con plantilla. */
async function campanaAprobada(c: CasosCampanas, e: Escenario, plantillaId: string, nombre = 'Reagendar asesorías'): Promise<string> {
  const creada = await c.crear(contextoDe(e.cuentaId, e.autor), { nombre, segmento: 'no_asistio', mensaje: 'se reemplaza por el cuerpo', plantillaId });
  await c.preparar(contextoDe(e.cuentaId, e.autor), creada.id);
  await c.aprobar(contextoDe(e.cuentaId, e.aprobador), creada.id, { aprobar: true });
  return creada.id;
}

async function envios(campanaId: string) {
  const r = await pg.query<{
    cliente_id: string;
    estado: string;
    motivo_exclusion: string | null;
    motivo_fallo: string | null;
    reservado_en: Date | null;
    token_envio: string | null;
    id_externo: string | null;
    conversacion_externa: string | null;
    contenido_cifrado: string | null;
    plantilla_nombre: string | null;
  }>(
    `SELECT cliente_id, estado, motivo_exclusion, motivo_fallo, reservado_en, token_envio, id_externo, conversacion_externa,
            contenido_cifrado, plantilla_nombre
     FROM envios_campana WHERE campana_id = $1`,
    [campanaId],
  );
  return new Map(r.rows.map(f => [f.cliente_id, f]));
}

async function estadoCampana(id: string): Promise<string> {
  return (await pg.query<{ estado: string }>(`SELECT estado FROM campanas WHERE id = $1`, [id])).rows[0]!.estado;
}

async function auditado(recursoId: string, accion: string): Promise<number> {
  return (await pg.query(`SELECT 1 FROM auditoria WHERE recurso_id = $1 AND accion = $2`, [recursoId, accion])).rows.length;
}

const telefonosEnviados = () => chatwoot.mensajes.map(m => m.telefono);
const escrituras = () => chatwoot.peticiones.filter(p => p.metodo !== 'GET');

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

//*************************************************//
//****  El interruptor                         ****//
//*************************************************//

describe('envío de campañas · el interruptor CRM_ENVIO_CAMPANAS (apagado por defecto)', () => {
  for (const [nombre, valor] of [
    ['sin la variable', undefined],
    ['vacía', ''],
    ['«apagado»', 'apagado'],
    ['un valor que no se entiende («si»)', 'si'],
    ['«1»', '1'],
  ] as const) {
    it(`apagado (${nombre}): no se registra el proveedor, «enviar» dice que está apagado y no sale nada`, async () => {
      const entorno: NodeJS.ProcessEnv = { ...CONFIGURADO };
      if (valor !== undefined) entorno.CRM_ENVIO_CAMPANAS = valor;
      const m = montar(entorno);
      // Vacía o sin la variable manda el CRM (se enciende en Campañas); cualquier otro valor frena desde el servidor.
      const esperado = valor === undefined || valor === '' ? ENVIO_APAGADO : ENVIO_FRENADO;
      assert.equal(m.registradas, undefined, 'apagado no se registra OPCIONES_ENVIO_CAMPANAS');
      assert.equal(m.estado.estado, 'apagado');
      assert.equal(m.estado.motivo, esperado);
      assert.match(esperado, /^El envío de campañas está apagado/);
      assert.doesNotMatch(esperado, /CRM_ENVIO_CAMPANAS|av[ií]sanos|escr[ií]benos/i, 'sin el nombre de la variable ni «escríbenos»');

      const e = await escenario();
      const ana = await cliente(e, 'Ana');
      const id = await campanaAprobada(m.campanas, e, await plantillaCrm(e));
      await assert.rejects(
        m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id),
        (error: unknown) => error instanceof ErrorReglaNegocio && error.message === esperado,
      );
      assert.equal(chatwoot.peticiones.length, 0, 'ni una llamada a Chatwoot');
      assert.equal((await envios(id)).get(ana.id)?.estado, 'pendiente');
      assert.equal(await estadoCampana(id), 'aprobada');
      assert.equal(await auditado(id, 'campana_envio_no_activo'), 1);
      // La pantalla lo dice igual.
      const vista = m.envio.estado();
      assert.equal(vista.encendido, false);
      assert.equal(vista.motivo, esperado);
    });
  }

  for (const [caso, entorno, esperado] of [
    ['sin bandeja', { ...ENCENDIDO, CRM_ENVIO_CAMPANAS_BANDEJA: '' }, /falta elegir la línea de WhatsApp por la que salen las campañas/],
    ['con una bandeja que no es un número', { ...ENCENDIDO, CRM_ENVIO_CAMPANAS_BANDEJA: 'linea-a' }, /falta elegir la línea de WhatsApp por la que salen las campañas/],
    ['sin el token del usuario técnico de envío', { ...ENCENDIDO, CHATWOOT_TOKEN_ENVIO: '' }, /falta el usuario con el que el CRM escribe en Chatwoot/],
    ['sin Chatwoot configurado', { ...ENCENDIDO, CHATWOOT_URL: '' }, /Chatwoot no está conectado al CRM/],
    ['con un tope que no es un número', { ...ENCENDIDO, CRM_ENVIO_CAMPANAS_TOPE_DIARIO: 'muchos' }, /tope diario de envíos está mal configurado/],
  ] as const) {
    it(`encendido ${caso}: no se registra, no sale nada y dice qué falta`, async () => {
      const m = montar(entorno);
      assert.equal(m.registradas, undefined);
      assert.equal(m.estado.estado, 'sin_configurar');
      assert.equal(m.estado.encendido, true);
      assert.match(m.estado.motivo ?? '', esperado);

      const e = await escenario();
      await cliente(e, 'Ana');
      const id = await campanaAprobada(m.campanas, e, await plantillaCrm(e));
      await assert.rejects(
        m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id),
        (error: unknown) => error instanceof ErrorReglaNegocio && esperado.test(error.message),
      );
      assert.equal(chatwoot.peticiones.length, 0);
      assert.equal(await estadoCampana(id), 'aprobada');
    });
  }

  it('encendido y configurado: solo entonces se registra, con la bandeja, un lote por «Enviar», ritmo, tope y ventana', () => {
    const m = montar({ ...ENCENDIDO, CRM_ENVIO_CAMPANAS_TOPE_DIARIO: '30', CRM_ENVIO_CAMPANAS_POR_MINUTO: '12', CRM_ENVIO_CAMPANAS_LOTE: '5' });
    assert.equal(m.estado.estado, 'encendido');
    assert.equal(m.estado.motivo, null);
    assert.deepEqual(m.registradas, {
      plantilla: '',
      tamanoLote: 5,
      lotesPorEnvio: 1,
      topeDiario: 30,
      intervaloMs: 5000,
      // lo del envío en segundo plano («Enviar lote» por la API sigue de uno en uno).
      enParalelo: 16,
      frenoIa: 150,
      bandeja: BANDEJA_LINEA,
      ventanaLegal: true,
    });
    // Un lote que no cabe en 45 s al ritmo pedido se recorta y se avisa.
    const grande = montar({ ...ENCENDIDO, CRM_ENVIO_CAMPANAS_POR_MINUTO: '6', CRM_ENVIO_CAMPANAS_LOTE: '40' });
    assert.equal(grande.registradas?.tamanoLote, 4);
    assert.match(grande.estado.avisos.join(' '), /no cabe en 45 s/);
    // la pantalla no dice lo que cuesta un mensaje, ni el presupuesto en dinero.
    assert.equal('costo' in m.envio.estado(), false);
    assert.deepEqual(Object.keys(m.envio.estado().presupuesto).sort(), ['activo', 'motivo']);
  });

  it('el .env.example del CRM lo deja en manos del negocio (sin decisión, apagado), en su bloque', () => {
    const texto = readFileSync(join(process.cwd(), '..', '.env.example'), 'utf8');
    assert.match;
    // 195: «panel» = lo enciende el negocio en Campañas; mientras no lo decida, no sale nada.
    assert.match(texto, /^CRM_ENVIO_CAMPANAS=panel$/m);
    olvidarDecisionesNegocio();
    assert.equal(interruptorDelPanelEncendido('envio_campanas', { CRM_ENVIO_CAMPANAS: /^CRM_ENVIO_CAMPANAS=(.*)$/m.exec(texto)![1] }), false);
    for (const variable of ['CRM_ENVIO_CAMPANAS_BANDEJA', 'CRM_ENVIO_CAMPANAS_TOPE_DIARIO', 'CRM_ENVIO_CAMPANAS_LOTE', 'CRM_ENVIO_CAMPANAS_POR_MINUTO']) {
      assert.match(texto, new RegExp(`^${variable}=$`, 'm'));
    }
  });
});

//*************************************************//
//****  El envío real                          ****//
//*************************************************//

describe('envío de campañas · encendido, por la bandeja de la línea y con {{1}} = primer nombre', () => {
  it('sale a los destinatarios válidos con la variable rellena, y queda la evidencia por envío', async () => {
    const m = montar(ENCENDIDO);
    const e = await escenario();
    const ana = await cliente(e, 'Ana María');
    const bea = await cliente(e, 'BEATRIZ');
    const id = await campanaAprobada(m.campanas, e, await plantillaCrm(e));

    const resultado = await m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id);

    assert.deepEqual(resultado, { enviados: 2, excluidos: 0, fallidos: 0, pendientes: 0, detenidaPor: [] });
    assert.deepEqual(telefonosEnviados().sort(), [ana.telefono, bea.telefono].sort());
    const porTelefono = new Map(chatwoot.mensajes.map(x => [x.telefono, x.cuerpo]));
    for (const [persona, primero] of [[ana, 'Ana'], [bea, 'Beatriz']] as const) {
      const cuerpo = porTelefono.get(persona.telefono)!;
      assert.deepEqual(cuerpo['template_params'], {
        name: 'reagendar_asesoria',
        category: 'MARKETING',
        language: 'es',
        processed_params: { body: { '1': primero } },
      });
      assert.equal(cuerpo['content'], `Hola ${primero}, ¿te ayudamos a reagendar tu asesoría?`);
      assert.equal(cuerpo['private'], false);
    }
    // Por la bandeja de la línea, no por la de los avisos (CHATWOOT_INBOX_ID = 1).
    assert.ok(chatwoot.peticiones.some(p => p.ruta === `/inboxes/${BANDEJA_LINEA}`));
    assert.ok(!chatwoot.peticiones.some(p => p.ruta === '/inboxes/1'));
    for (const p of chatwoot.peticiones.filter(x => x.ruta.endsWith('/contact_inboxes') || x.ruta === '/conversations')) {
      assert.equal((p.cuerpo as { inbox_id: number }).inbox_id, Number(BANDEJA_LINEA));
    }

    const filas = await envios(id);
    for (const [persona, primero] of [[ana, 'Ana'], [bea, 'Beatriz']] as const) {
      const fila = filas.get(persona.id)!;
      assert.equal(fila.estado, 'enviado');
      assert.ok(fila.id_externo && fila.conversacion_externa && fila.reservado_en && fila.token_envio);
      assert.equal(fila.contenido_cifrado, `cifrado(Hola ${primero}, ¿te ayudamos a reagendar tu asesoría?)`);
      assert.equal(fila.plantilla_nombre, 'reagendar_asesoria');
    }
    assert.equal(await estadoCampana(id), 'enviada');
    assert.equal(await auditado(id, 'campana_enviada'), 1);
  });

  it('quien pidió la baja o retiró el consentimiento entre la preparación y el lote no recibe nada', async () => {
    const m = montar(ENCENDIDO);
    const e = await escenario();
    const ana = await cliente(e, 'Ana');
    const bea = await cliente(e, 'Bea');
    const caro = await cliente(e, 'Carolina');
    const dani = await cliente(e, 'Daniela');
    const id = await campanaAprobada(m.campanas, e, await plantillaCrm(e));
    assert.equal([...(await envios(id)).values()].filter(f => f.estado === 'pendiente').length, 4);

    // Después de aprobar: Bea pide no recibir mensajes, Carolina retira el
    // consentimiento y Daniela queda en «no contactar».
    await pg.query(`UPDATE clientes SET modo_comunicacion = 'no_escribir' WHERE id = $1`, [bea.id]);
    await consentir(e, caro.id, 'rechazado', 0);
    await pg.query(`UPDATE clientes SET estado = 'no_contactar' WHERE id = $1`, [dani.id]);

    const resultado = await m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id);

    assert.deepEqual(telefonosEnviados(), [ana.telefono]);
    assert.equal(resultado.enviados, 1);
    assert.equal(resultado.excluidos, 3);
    const filas = await envios(id);
    assert.equal(filas.get(bea.id)?.motivo_exclusion, MOTIVOS_EXCLUSION.noContactar);
    assert.equal(filas.get(caro.id)?.motivo_exclusion, MOTIVOS_EXCLUSION.sinConsentimiento);
    assert.equal(filas.get(dani.id)?.motivo_exclusion, MOTIVOS_EXCLUSION.noContactar);
    for (const p of [bea, caro, dani]) assert.equal(filas.get(p.id)?.reservado_en, null, 'ni siquiera se reservó');
  });

  it('reinicio a mitad de un lote: nadie recibe dos veces; lo que quedó sin confirmar se cierra como fallido y no se repite', async () => {
    const e = await escenario();
    const ana = await cliente(e, 'Ana');
    const bea = await cliente(e, 'Bea');
    const caro = await cliente(e, 'Carolina');
    const preparacion = montar(ENCENDIDO);
    const id = await campanaAprobada(preparacion.campanas, e, await plantillaCrm(e));

    // Proceso 1: el segundo mensaje sale de Chatwoot y el proceso muere antes de registrarlo.
    const proceso1 = montar(ENCENDIDO, { db: baseDatos(pg, { morirAlConfirmar: 2 }) });
    await assert.rejects(proceso1.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id), /proceso muerto/);
    assert.equal(chatwoot.mensajes.length, 2);
    const segundo = chatwoot.mensajes[1]!.telefono;

    // Proceso 2 (el reinicio): solo sale la tercera persona.
    const proceso2 = montar(ENCENDIDO);
    const resultado = await proceso2.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id);
    assert.equal(resultado.enviados, 1);
    assert.equal(chatwoot.mensajes.length, 3);
    assert.equal(new Set(telefonosEnviados()).size, 3, 'tres personas, tres mensajes: nadie dos veces');
    assert.deepEqual(new Set(telefonosEnviados()), new Set([ana.telefono, bea.telefono, caro.telefono]));
    // La del medio sigue tomada: la campaña no se da por enviada.
    assert.equal(resultado.pendientes, 1);
    assert.deepEqual(resultado.detenidaPor, [PARADAS.enOtroEnvio]);
    assert.equal(await estadoCampana(id), 'aprobada');

    // Pasados 10 minutos, se cierra como «sin confirmar»: fallido, y no se le vuelve a escribir.
    const masTarde = montar(ENCENDIDO, { reloj: () => new Date(LUNES_10.getTime() + 11 * 60_000) });
    const cierre = await masTarde.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id);
    assert.equal(cierre.enviados, 0);
    assert.equal(cierre.fallidos, 1);
    assert.equal(chatwoot.mensajes.length, 3, 'no se repite');
    const persona = [ana, bea, caro].find(p => p.telefono === segundo)!;
    const fila = (await envios(id)).get(persona.id)!;
    assert.equal(fila.estado, 'fallido');
    assert.equal(fila.motivo_fallo, FALLO_SIN_CONFIRMAR);
    assert.equal(await estadoCampana(id), 'enviada');
  });

  it('dos «Enviar» a la vez no le escriben dos veces a nadie', async () => {
    const e = await escenario();
    const personas = [];
    for (const nombre of ['Ana', 'Bea', 'Carolina', 'Daniela', 'Elena']) personas.push(await cliente(e, nombre));
    const id = await campanaAprobada(montar(ENCENDIDO).campanas, e, await plantillaCrm(e));
    chatwoot.demoraMensajeMs = 5;

    const [uno, dos] = await Promise.all([
      montar(ENCENDIDO).campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id),
      montar(ENCENDIDO).campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id),
    ]);

    assert.equal(uno.enviados + dos.enviados, 5);
    assert.equal(chatwoot.mensajes.length, 5);
    assert.equal(new Set(telefonosEnviados()).size, 5);
  });

  it('el tope diario corta: lo que pasa del tope queda pendiente y sale otro día', async () => {
    const entorno = { ...ENCENDIDO, CRM_ENVIO_CAMPANAS_TOPE_DIARIO: '2' };
    const e = await escenario();
    for (const nombre of ['Ana', 'Bea', 'Carolina']) await cliente(e, nombre);
    const id = await campanaAprobada(montar(entorno).campanas, e, await plantillaCrm(e));

    const primero = await montar(entorno).campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id);
    assert.deepEqual(primero, { enviados: 2, excluidos: 0, fallidos: 0, pendientes: 1, detenidaPor: [PARADAS.topeDiario] });
    const otraVez = await montar(entorno).campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id);
    assert.deepEqual(otraVez, { enviados: 0, excluidos: 0, fallidos: 0, pendientes: 1, detenidaPor: [PARADAS.topeDiario] });
    assert.equal(chatwoot.mensajes.length, 2);
    assert.equal(await estadoCampana(id), 'aprobada');
    assert.equal(await auditado(id, 'campana_envio_parcial'), 2);

    const manana = await montar(entorno, { reloj: () => MARTES_10 }).campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id);
    assert.deepEqual(manana, { enviados: 1, excluidos: 0, fallidos: 0, pendientes: 0, detenidaPor: [] });
    assert.equal(new Set(telefonosEnviados()).size, 3);
    assert.equal(await estadoCampana(id), 'enviada');
  });

  it('cada «Enviar» manda un lote: lo demás espera a la siguiente pulsación', async () => {
    const entorno = { ...ENCENDIDO, CRM_ENVIO_CAMPANAS_LOTE: '2' };
    const e = await escenario();
    for (const nombre of ['Ana', 'Bea', 'Carolina']) await cliente(e, nombre);
    const id = await campanaAprobada(montar(entorno).campanas, e, await plantillaCrm(e));

    const primero = await montar(entorno).campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id);
    assert.deepEqual(primero, { enviados: 2, excluidos: 0, fallidos: 0, pendientes: 1, detenidaPor: [PARADAS.siguienteLote] });
    const segundo = await montar(entorno).campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id);
    assert.deepEqual(segundo, { enviados: 1, excluidos: 0, fallidos: 0, pendientes: 0, detenidaPor: [] });
    assert.equal(new Set(telefonosEnviados()).size, 3);
  });

  it('va al ritmo configurado: espera entre un mensaje y el siguiente', async () => {
    const e = await escenario();
    for (const nombre of ['Ana', 'Bea', 'Carolina']) await cliente(e, nombre);
    const id = await campanaAprobada(montar(ENCENDIDO).campanas, e, await plantillaCrm(e));
    const esperas: number[] = [];
    const proveedores = proveedoresEnvioCampanas({ ...ENCENDIDO, CRM_ENVIO_CAMPANAS_POR_MINUTO: '30' });
    const opciones = { ...(valorDe(proveedores, OPCIONES_ENVIO_CAMPANAS) as OpcionesEnvioCampanas), reloj: () => LUNES_10, dormir: async (ms: number) => void esperas.push(ms) };
    const db = baseDatos(pg);
    const c = new CasosCampanas(db as never, new Auditor(db as never), cifrador as never, new MensajeriaChatwoot(CONFIG_CHATWOOT as never), opciones);
    await c.enviar(contextoDe(e.cuentaId, e.aprobador), id);
    assert.deepEqual(esperas, [2000, 2000], 'dos esperas de 2 s entre tres mensajes');
  });

  it('el lote entero cabe en 45 s: con un Chatwoot lento, para y deja el resto para el siguiente lote (A-ENV)', async () => {
    const e = await escenario();
    for (const nombre of ['Ana', 'Bea', 'Carolina']) await cliente(e, nombre);
    const id = await campanaAprobada(montar(ENCENDIDO).campanas, e, await plantillaCrm(e));
    // Cada espera del ritmo «tarda» 46 s de reloj: tras el primer mensaje ya no cabe otro en el lote.
    let desfase = 0;
    const base = Date.now();
    const relojFalso = mock.method(Date, 'now', () => base + desfase);
    try {
      const proveedores = proveedoresEnvioCampanas({ ...ENCENDIDO, CRM_ENVIO_CAMPANAS_POR_MINUTO: '30' });
      const opciones = {
        ...(valorDe(proveedores, OPCIONES_ENVIO_CAMPANAS) as OpcionesEnvioCampanas),
        reloj: () => LUNES_10,
        dormir: async () => {
          desfase += 46_000;
        },
      };
      const db = baseDatos(pg);
      const c = new CasosCampanas(db as never, new Auditor(db as never), cifrador as never, new MensajeriaChatwoot(CONFIG_CHATWOOT as never), opciones);
      await c.enviar(contextoDe(e.cuentaId, e.aprobador), id);
    } finally {
      relojFalso.mock.restore();
    }
    const estados = [...(await envios(id)).values()].map(v => v.estado).sort();
    assert.deepEqual(estados, ['enviado', 'pendiente', 'pendiente'], 'uno sale; los otros dos, al siguiente lote');
  });
});

//*************************************************//
//****  Lo que nunca sale                      ****//
//*************************************************//

describe('envío de campañas · lo que nunca sale', () => {
  it('la plantilla de ejemplo no sale nunca, ni con el envío encendido', async () => {
    const m = montar(ENCENDIDO);
    for (const datos of [
      { nombre: 'ejemplo_recordatorio_asesoria', descripcion: '[EJEMPLO] Borrador inventado en el cierre .' },
      { nombre: 'recordatorio_real', descripcion: 'Inventada [EJEMPLO]' },
    ]) {
      const e = await escenario();
      const ana = await cliente(e, 'Ana');
      // Aprobada a mano en la base, como si alguien se saltara la regla.
      const id = await campanaAprobada(m.campanas, e, await plantillaCrm(e, datos));
      await assert.rejects(
        m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id),
        (error: unknown) => error instanceof ErrorReglaNegocio && error.message === EJEMPLO_NO_SE_ENVIA,
      );
      assert.equal(chatwoot.peticiones.length, 0);
      assert.equal((await envios(id)).get(ana.id)?.estado, 'pendiente');
      assert.equal(await auditado(id, 'campana_ejemplo_no_sale'), 1);
      // Segunda barrera: la base no deja tomar ni marcar como enviado un envío de esa campaña.
      await assert.rejects(
        pg.query(`UPDATE envios_campana SET reservado_en = now(), token_envio = gen_random_uuid() WHERE campana_id = $1`, [id]),
        /envio_ejemplo_no_sale/,
      );
      await assert.rejects(pg.query(`UPDATE envios_campana SET estado = 'enviado' WHERE campana_id = $1`, [id]), /envio_ejemplo_no_sale/);
    }
  });

  it('una campaña con nombre o segmento de ejemplo tampoco sale', async () => {
    const m = montar(ENCENDIDO);
    const e = await escenario();
    await cliente(e, 'Ana');
    const id = await campanaAprobada(m.campanas, e, await plantillaCrm(e), '[EJEMPLO] Campaña inventada');
    await assert.rejects(m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id), (error: unknown) => (error as Error).message === EJEMPLO_NO_SE_ENVIA);
    assert.equal(chatwoot.peticiones.length, 0);
  });

  it('las marcas de ejemplo son las mismas que las de las plantillas', () => {
    assert.equal(PREFIJO_PLANTILLA_EJEMPLO, PREFIJO_EJEMPLO);
    assert.equal(MARCA_DATO_EJEMPLO, MARCA_EJEMPLO);
  });

  it('una plantilla que dejó de estar aprobada en el CRM corta el envío antes del siguiente mensaje', async () => {
    const m = montar(ENCENDIDO);
    const e = await escenario();
    for (const nombre of ['Ana', 'Bea', 'Carolina']) await cliente(e, nombre);
    const plantillaId = await plantillaCrm(e);
    const id = await campanaAprobada(m.campanas, e, plantillaId);

    // Meta la pausa (y el CRM lo sincroniza) justo después del primer mensaje.
    despuesDeTransaccion.push(async () => {
      await pg.query(`UPDATE plantillas_whatsapp SET estado = 'pausada' WHERE id = $1`, [plantillaId]);
    });
    try {
      const resultado = await m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id);
      assert.deepEqual(resultado, { enviados: 1, excluidos: 0, fallidos: 0, pendientes: 2, detenidaPor: [PARADAS.plantillaNoAprobada] });
    } finally {
      despuesDeTransaccion.length = 0;
    }
    assert.equal(chatwoot.mensajes.length, 1);
    assert.equal(await estadoCampana(id), 'aprobada');
  });

  it('una plantilla que ya no está aprobada en Chatwoot (Meta) para todo sin tocar la bandeja y sin marcar a nadie', async () => {
    const m = montar(ENCENDIDO);
    const e = await escenario();
    const personas = [await cliente(e, 'Ana'), await cliente(e, 'Bea')];
    const id = await campanaAprobada(m.campanas, e, await plantillaCrm(e));
    chatwoot.plantillas.set(BANDEJA_LINEA, [{ ...PLANTILLA_LINEA, status: 'PAUSED' }]);

    const resultado = await m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id);

    assert.deepEqual(resultado, { enviados: 0, excluidos: 0, fallidos: 0, pendientes: 2, detenidaPor: [PARADAS.plantillaNoAprobada] });
    assert.equal(escrituras().length, 0, 'ni contacto, ni conversación, ni mensaje');
    const filas = await envios(id);
    for (const p of personas) {
      assert.equal(filas.get(p.id)?.estado, 'pendiente');
      assert.equal(filas.get(p.id)?.reservado_en, null, 'la reserva se devuelve: no salió nada');
    }
  });

  it('una plantilla que pide un dato que no es el primer nombre no sale', async () => {
    const m = montar(ENCENDIDO);
    const e = await escenario();
    await cliente(e, 'Ana');
    const id = await campanaAprobada(m.campanas, e, await plantillaCrm(e, { nombre: 'con_servicio', cuerpo: 'Hola {{1}}, ¿cómo te fue con {{2}}?' }));
    await assert.rejects(m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id), (error: unknown) => /\{\{2\}\}/.test((error as Error).message));
    assert.equal(chatwoot.peticiones.length, 0);
  });

  it('una campaña sin plantilla propia no sale: en producción no hay plantilla global', async () => {
    const m = montar(ENCENDIDO);
    const e = await escenario();
    await cliente(e, 'Ana');
    const creada = await m.campanas.crear(contextoDe(e.cuentaId, e.autor), {
      nombre: 'Sin plantilla',
      segmento: 'no_asistio',
      mensaje: 'Hola, ¿te ayudamos a reagendar tu asesoría?',
    });
    await m.campanas.preparar(contextoDe(e.cuentaId, e.autor), creada.id);
    await m.campanas.aprobar(contextoDe(e.cuentaId, e.aprobador), creada.id, { aprobar: true });
    await assert.rejects(m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), creada.id), (error: unknown) => (error as Error).message === CAMPANA_SIN_PLANTILLA);
    assert.equal(chatwoot.peticiones.length, 0);
  });

  it('fuera de la ventana horaria no sale nada', async () => {
    const e = await escenario();
    await cliente(e, 'Ana');
    const id = await campanaAprobada(montar(ENCENDIDO).campanas, e, await plantillaCrm(e));
    for (const momento of ['2026-11-01T15:00:00Z', '2026-10-26T11:30:00Z', '2026-11-02T15:00:00Z']) {
      const m = montar(ENCENDIDO, { reloj: () => new Date(momento) });
      await assert.rejects(m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id), /Fuera del horario de envío/, momento);
    }
    assert.equal(chatwoot.peticiones.length, 0);
  });

  it('el mismo teléfono en dos registros de la misma campaña (un lead y un cliente sin enlazar) recibe un solo mensaje', async () => {
    const m = montar(ENCENDIDO);
    const e = await escenario();
    const ana = await cliente(e, 'Ana', { telefono: '+573019990001', telefonoHash: 'h-compartido' });
    const id = await campanaAprobada(m.campanas, e, await plantillaCrm(e));
    // Un lead con el mismo teléfono, sin enlazar al cliente, que también es destinatario
    // (como en un segmento por pipeline que mezcla leads y clientes).
    const leadId = randomUUID();
    await pg.query(
      `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, creado_en, primera_respuesta_en)
       VALUES ($1, $2, 'Ana', '+573019990001', 'h-compartido', 'whatsapp', 'nuevo', now() - interval '5 days', now() - interval '5 days')`,
      [leadId, e.cuentaId],
    );
    await autorizarComercial(pg, e.cuentaId, 'lead', leadId);
    await pg.query(
      `INSERT INTO auditoria (id, cuenta_id, accion, recurso, recurso_id, despues, ocurrido_en)
       VALUES ($1, $2, 'consentimiento_datos_aceptado', 'lead', $3, '{"canal":"whatsapp"}'::jsonb, now() - interval '1 hour')`,
      [randomUUID(), e.cuentaId, leadId],
    );
    await pg.query(
      `INSERT INTO envios_campana (id, campana_id, cuenta_id, lead_id, estado, creado_en) VALUES ($1, $2, $3, $4, 'pendiente', now() + interval '1 second')`,
      [randomUUID(), id, e.cuentaId, leadId],
    );

    const resultado = await m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id);

    assert.equal(resultado.enviados, 1);
    assert.equal(resultado.excluidos, 1);
    assert.deepEqual(telefonosEnviados(), ['+573019990001']);
    assert.equal((await envios(id)).get(ana.id)?.estado, 'enviado');
    const delLead = await pg.query<{ estado: string; motivo_exclusion: string }>(
      `SELECT estado, motivo_exclusion FROM envios_campana WHERE campana_id = $1 AND lead_id = $2`,
      [id, leadId],
    );
    assert.deepEqual([delLead.rows[0]?.estado, delLead.rows[0]?.motivo_exclusion], ['excluido', MOTIVO_MISMO_TELEFONO]);
  });

  it('un contacto comercial por día: quien recibió otra campaña hoy queda para mañana', async () => {
    const m = montar(ENCENDIDO);
    const e = await escenario();
    const ana = await cliente(e, 'Ana');
    const primera = await campanaAprobada(m.campanas, e, await plantillaCrm(e), 'Primera');
    const segunda = await campanaAprobada(m.campanas, e, await plantillaCrm(e, { nombre: 'otra_plantilla' }), 'Segunda');
    chatwoot.plantillas.set(BANDEJA_LINEA, [PLANTILLA_LINEA, { ...PLANTILLA_LINEA, name: 'otra_plantilla' }]);

    assert.equal((await m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), primera)).enviados, 1);
    const hoy = await m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), segunda);
    assert.deepEqual(hoy, { enviados: 0, excluidos: 0, fallidos: 0, pendientes: 1, detenidaPor: [PARADAS.frecuencia] });
    assert.equal((await envios(segunda)).get(ana.id)?.estado, 'pendiente');

    const manana = await montar(ENCENDIDO, { reloj: () => MARTES_10 }).campanas.enviar(contextoDe(e.cuentaId, e.aprobador), segunda);
    assert.equal(manana.enviados, 1);
    assert.deepEqual(telefonosEnviados(), [ana.telefono, ana.telefono]);
  });

  it('sin primer nombre utilizable no se le escribe: queda fallido con su motivo y no se llama a Chatwoot por ella', async () => {
    const m = montar(ENCENDIDO);
    const e = await escenario();
    const numero = await cliente(e, '3001234567');
    const ana = await cliente(e, 'Ana');
    const id = await campanaAprobada(m.campanas, e, await plantillaCrm(e));
    const resultado = await m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id);
    assert.equal(resultado.enviados, 1);
    assert.equal(resultado.fallidos, 1);
    assert.deepEqual(telefonosEnviados(), [ana.telefono]);
    const fila = (await envios(id)).get(numero.id)!;
    assert.deepEqual([fila.estado, fila.motivo_fallo, fila.reservado_en], ['fallido', FALLO_SIN_PRIMER_NOMBRE, null]);
  });

  it('tres fallos seguidos del proveedor paran el lote; el motivo se guarda sin el teléfono', async () => {
    const m = montar(ENCENDIDO);
    const e = await escenario();
    for (const nombre of ['Ana', 'Bea', 'Carolina', 'Daniela']) await cliente(e, nombre);
    const id = await campanaAprobada(m.campanas, e, await plantillaCrm(e));
    chatwoot.fallarMensajes = true;
    const resultado = await m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id);
    assert.deepEqual(resultado, { enviados: 0, excluidos: 0, fallidos: 3, pendientes: 1, detenidaPor: [PARADAS.fallosSeguidos] });
    const detalle = await m.envio.detalle(contextoDe(e.cuentaId, e.aprobador), id);
    assert.equal(detalle.fallidos, 3);
    assert.equal(detalle.fallidosPorMotivo.length, 1);
    assert.match(detalle.fallidosPorMotivo[0]!.motivo, /\[número\]/);
    assert.doesNotMatch(detalle.fallidosPorMotivo[0]!.motivo, /3001112233/);
  });
});

//*************************************************//
//****  Kill switch por campaña y detalle      ****//
//*************************************************//

describe('envío de campañas · detener y reanudar', () => {
  it('«Detener» para antes del siguiente mensaje, «Enviar» se niega mientras tanto y «Reanudar» deja seguir', async () => {
    const m = montar(ENCENDIDO);
    const e = await escenario();
    for (const nombre of ['Ana', 'Bea', 'Carolina']) await cliente(e, nombre);
    const id = await campanaAprobada(m.campanas, e, await plantillaCrm(e));

    despuesDeTransaccion.push(async () => {
      await m.envio.detener(contextoDe(e.cuentaId, e.aprobador), id, { motivo: 'Un cliente se quejó' });
    });
    try {
      const resultado = await m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id);
      assert.deepEqual(resultado, { enviados: 1, excluidos: 0, fallidos: 0, pendientes: 2, detenidaPor: [PARADAS.campana] });
    } finally {
      despuesDeTransaccion.length = 0;
    }
    const detalle = await m.envio.detalle(contextoDe(e.cuentaId, e.autor), id);
    assert.equal(detalle.detenida?.por, 'Aprobadora');
    assert.equal(detalle.detenida?.motivo, 'Un cliente se quejó');
    await assert.rejects(m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id), (error: unknown) => (error as Error).message === ENVIO_DETENIDO_POR_PERSONA);
    assert.equal(chatwoot.mensajes.length, 1);

    await m.envio.reanudar(contextoDe(e.cuentaId, e.aprobador), id);
    const resto = await m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id);
    assert.equal(resto.enviados, 2);
    assert.equal(new Set(telefonosEnviados()).size, 3);
    assert.equal(await auditado(id, 'campana_envio_detenido_por_persona'), 1);
    assert.equal(await auditado(id, 'campana_envio_reanudado'), 1);
  });

  it('el detalle cuenta por estado y contra el tope de hoy', async () => {
    const m = montar({ ...ENCENDIDO, CRM_ENVIO_CAMPANAS_TOPE_DIARIO: '5' });
    const e = await escenario();
    await cliente(e, 'Ana');
    const bea = await cliente(e, 'Bea');
    const id = await campanaAprobada(m.campanas, e, await plantillaCrm(e));
    await pg.query(`UPDATE clientes SET modo_comunicacion = 'no_escribir' WHERE id = $1`, [bea.id]);
    await m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id);
    const detalle = await m.envio.detalle(contextoDe(e.cuentaId, e.autor), id);
    assert.deepEqual(
      [detalle.enviados, detalle.excluidos, detalle.pendientes, detalle.enTransito, detalle.hoy, detalle.topeDiario, detalle.restantesHoy],
      [1, 1, 0, 0, 1, 5, 4],
    );
    assert.equal(detalle.estadoCampana, 'enviada');
  });

  it('las rutas llevan el permiso de Campañas para ver, administrar para pausar y enviar para reanudar', () => {
    const permiso = (metodo: keyof ControladorEnvioCampanas) =>
      Reflect.getMetadata(PERMISO, ControladorEnvioCampanas.prototype[metodo] as object) as string | undefined;
    assert.equal(permiso('estado'), 'campana:leer');
    assert.equal(permiso('detalle'), 'campana:leer');
    assert.equal(permiso('detener'), 'campana:administrar');
    // Reanudar deja salir lo pendiente, como enviar (`permiso-enviar-campanas.test.ts`).
    assert.equal(permiso('reanudar'), 'campana:enviar');
  });
});

//*************************************************//
//****  Funciones puras                        ****//
//*************************************************//

describe('envío de campañas · ventana, primer nombre y variables', () => {
  it('la ventana de la spec de P5 l.55: lun–vie 7–19, sáb 8–15, nunca domingos ni festivos, ni fuera de la lista de festivos', () => {
    assert.equal(fueraDeVentana(LUNES_10), null);
    assert.equal(fueraDeVentana(new Date('2026-10-26T12:00:00Z')), null, 'lunes 7:00');
    assert.notEqual(fueraDeVentana(new Date('2026-10-26T11:59:00Z')), null, 'lunes 6:59');
    assert.notEqual(fueraDeVentana(new Date('2026-10-27T00:00:00Z')), null, 'lunes 19:00');
    assert.equal(fueraDeVentana(new Date('2026-10-31T19:59:00Z')), null, 'sábado 14:59');
    assert.notEqual(fueraDeVentana(new Date('2026-10-31T20:00:00Z')), null, 'sábado 15:00');
    assert.match(fueraDeVentana(new Date('2026-11-01T15:00:00Z')) ?? '', /domingos/);
    assert.match(fueraDeVentana(new Date('2026-11-02T15:00:00Z')) ?? '', /festivo/);
    // la lista de festivos se calcula hasta 2100 (antes llegaba al -2027 y el envío se detenía):
    // el lunes -2027 es hábil; más allá de 2100 se sigue deteniendo.
    assert.equal(fueraDeVentana(new Date('2027-12-27T15:00:00Z')), null, 'lunes -2027');
    assert.match(fueraDeVentana(new Date('2101-01-03T15:00:00Z')) ?? '', /calendario de festivos/);
  });

  it('solo el primer nombre: nunca el apellido, un número, un correo ni una persona inventada', () => {
    assert.equal(primerNombre('Ana María Pérez'), 'Ana');
    assert.equal(primerNombre('MARÍA'), 'María');
    assert.equal(primerNombre('  luz   dary '), 'Luz');
    assert.equal(primerNombre("D'Angelo"), "D'angelo");
    for (const malo of ['3001234567', '+573001234567', 'ana@correo.co', '[EJEMPLO] Ana', 'Ana (demo)', 'Laura (ejemplo)', '💅', 'A', '', null]) {
      assert.equal(primerNombre(malo), null, String(malo));
    }
  });

  it('variables: el CRM solo rellena {{1}}', () => {
    assert.deepEqual(variablesNoPermitidas('Hola {{1}}'), []);
    assert.deepEqual(variablesNoPermitidas('Sin variables'), []);
    assert.deepEqual(variablesNoPermitidas('Hola {{1}}, tu {{2}} y {{3}}'), [2, 3]);
    assert.equal(rellenarCuerpo('Hola {{1}}, ¿vienes?', ['Ana']), 'Hola Ana, ¿vienes?');
  });
});

describe('envío de campañas · migración 036', () => {

});

//*************************************************//
//**** campañas por la línea B ****//
//*************************************************//

describe('una plantilla sale por la bandeja de su WABA; las campañas, por la de CRM_ENVIO_CAMPANAS_BANDEJA', () => {
  // Las campañas salen por la línea B ; la línea A  es otra WABA con sus propias plantillas.
  const POR_LA_304 = { ...ENCENDIDO, CRM_ENVIO_CAMPANAS_BANDEJA: '6' };
  async function deBandeja(e: Escenario, bandeja: string, nombre = 'reagendar_asesoria'): Promise<string> {
    const id = await plantillaCrm(e, { nombre });
    await pg.query(`UPDATE plantillas_whatsapp SET bandeja_origen = $2 WHERE id = $1`, [id, bandeja]);
    return id;
  }

  it('con una plantilla leída de la bandeja 6, sale por la 6 (ni por la 4 ni por CHATWOOT_INBOX_ID)', async () => {
    chatwoot.plantillas.set('6', [PLANTILLA_LINEA]);
    const m = montar(POR_LA_304);
    const e = await escenario();
    await cliente(e, 'Ana María');
    const id = await campanaAprobada(m.campanas, e, await deBandeja(e, '6'));
    const resultado = await m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id);
    assert.equal(resultado.enviados, 1);
    assert.ok(chatwoot.peticiones.some(p => p.ruta === '/inboxes/6'));
    assert.ok(!chatwoot.peticiones.some(p => p.ruta === '/inboxes/4' || p.ruta === '/inboxes/1'));
    for (const p of chatwoot.peticiones.filter(x => x.ruta.endsWith('/contact_inboxes') || x.ruta === '/conversations')) {
      assert.equal((p.cuerpo as { inbox_id: number }).inbox_id, 6);
    }
  });

  it('una plantilla de la bandeja 4 no se usa en una campaña que sale por la 6: ni al crearla ni al enviarla', async () => {
    const m = montar(POR_LA_304);
    const e = await escenario();
    await cliente(e, 'Ana María');
    const de300 = await deBandeja(e, '4', 'asesoria_revision_v2');
    await assert.rejects(
      m.campanas.crear(contextoDe(e.cuentaId, e.autor), { nombre: 'Con la de la línea A', segmento: 'no_asistio', mensaje: 'x', plantillaId: de300 }),
      (error: unknown) => (error as { detalles?: { campo: string; mensaje: string }[] }).detalles?.some(d => d.campo === 'plantillaId' && /línea 4/.test(d.mensaje)) === true,
    );
    // Una campaña ya aprobada con una plantilla de la 6 que después pasa a ser de la 4 (otra lectura): no sale y lo dice.
    const id = await campanaAprobada(m.campanas, e, await deBandeja(e, '6', 'otra_de_la_304'));
    await pg.query(`UPDATE plantillas_whatsapp SET bandeja_origen = '4' WHERE nombre = 'otra_de_la_304' AND cuenta_id = $1`, [e.cuentaId]);
    await assert.rejects(
      m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id),
      (error: unknown) => error instanceof ErrorReglaNegocio && /es de la línea 4/.test(error.message) && /las campañas salen por la línea/.test(error.message),
    );
    assert.equal(chatwoot.mensajes.length, 0);
    assert.equal((await pg.query(`SELECT 1 FROM auditoria WHERE cuenta_id = $1 AND accion = 'campana_plantilla_otra_bandeja'`, [e.cuentaId])).rows.length, 1);
  });

  it('PARADAS tiene su código y el panel su texto', () => {
    assert.equal(PARADAS.plantillaOtraBandeja, 'plantilla_otra_bandeja');
    const textos = readFileSync(join(process.cwd(), '..', 'frontend-crm', 'src', 'app', 'paginas', 'panel', 'campanas', 'textos-campanas.ts'), 'utf8');
    assert.match(textos, /plantilla_otra_bandeja:/);
  });
});
