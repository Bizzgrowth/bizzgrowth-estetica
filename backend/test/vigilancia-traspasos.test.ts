import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import { MODULE_METADATA, SELF_DECLARED_DEPS_METADATA } from '@nestjs/common/constants';
import { AppModule } from '../src/app.module';
import { AdministracionChatwoot } from '../src/integraciones/chatwoot';
import { LectorChatwoot, type MensajeChatwootLeido } from '../src/integraciones/lector-chatwoot';
import type { ConversacionDerivada } from '../src/modulos/crm/conversaciones-derivadas';
import { PROVEEDORES_VIGILANCIA_TRASPASOS } from '../src/modulos/vigilancia-traspasos';
import { NotasPrivadasChatwoot, cuerpoNotaPrivada } from '../src/modulos/vigilancia-traspasos/notas-privadas';
import {
  ETIQUETA_SIN_RESPUESTA,
  ETIQUETAS_TRASPASO,
  INTERRUPTOR_VIGILANCIA_TRASPASOS,
  MINUTOS_POR_DEFECTO,
  PREFIJO_AVISO,
  VARIABLE_MINUTOS,
  esTextoDeTraspaso,
  minutosDe,
  textoAviso,
} from '../src/modulos/vigilancia-traspasos/regla-traspasos';
import { AVISOS_POR_VUELTA, INTENTOS_MAXIMOS, VigilanciaTraspasos } from '../src/modulos/vigilancia-traspasos/vigilancia-traspasos';
import { Auditor } from '../src/nucleo/auditor';
import { Configuracion } from '../src/nucleo/configuracion';
import { baseConTransaccion } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * (F-07 de REV-AG;,
 * «Avisar a supervisión»): a los 15 min de un traspaso de la IA sin respuesta
 * de una persona, una nota privada, la etiqueta `sin-respuesta` y una entrada
 * de auditoría, una sola vez por traspaso; cuando una persona responde, se
 * quita la etiqueta. El cliente no recibe nada.
 *
 * Se prueba con las clases reales (lector, administración, notas, auditor
 * sobre PostgreSQL de PGlite) y un doble HTTP de Chatwoot: ninguna prueba sale
 * a la red. Datos inventados: ni nombres ni teléfonos de nadie.
 */

const MINIMAS: Record<string, string> = {
  DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/d',
  JWT_SECRETO: 'secreto-de-prueba-largo',
  CIFRADO_CLAVE: 'a'.repeat(64),
  HMAC_CLAVE: 'b'.repeat(64),
  CHATWOOT_URL: 'http://chatwoot.prueba',
  CHATWOOT_TOKEN: 'token-administracion-de-prueba',
  CHATWOOT_CUENTA_ID: '1',
  CHATWOOT_TOKEN_ENVIO: 'token-envio-de-prueba',
  CHATWOOT_USUARIOS_TECNICOS: '5',
};

/** Ids de usuarios de Chatwoot del doble. */
const BOT = 1;
const ADMIN_TECNICO = 2; // «Sistema · CRM administración», correo .invalid: técnico por agentes().
const ENVIO_TECNICO = 3; // dueño de CHATWOOT_TOKEN_ENVIO: técnico por /profile.
const LISTA_TECNICO = 5; // en CHATWOOT_USUARIOS_TECNICOS.
const ASESORA = 7; // una persona.

/** Hora del traspaso de cada prueba (segundos, como Chatwoot). */
const T0 = 1_790_000_000;
const min = (m: number) => (T0 + m * 60) * 1000;

const TEXTO_TRASPASO = 'Agente de IA: paso esta conversación a una persona. Por qué: pide hablar con una persona.';

interface ConvDoble {
  id: number;
  estado: string;
  etiquetas: string[];
  /** `priority` de Chatwoot (`low|medium|high|urgent` o null). */
  prioridad: string | null;
  mensajes: MensajeChatwootLeido[];
}

function chatwootDoble() {
  const convs = new Map<number, ConvDoble>();
  const llamadas: { metodo: string; ruta: string; cuerpo: any }[] = [];
  const cola: { ids: number[]; add: string[]; remove: string[] }[] = [];
  const reloj = { s: T0 };
  const fallar = { notas: false, prioridad: false };
  /** Ids de los mensajes que creó el CRM (por POST), para comprobar que ninguno es público. */
  const creadosPorCrm = new Set<number>();
  let siguienteId = 1000;

  const agregar = (conv: number, m: Omit<MensajeChatwootLeido, 'id'>) => {
    const c = convs.get(conv)!;
    const mensaje = { id: ++siguienteId, ...m } as MensajeChatwootLeido;
    c.mensajes.push(mensaje);
    return mensaje;
  };

  const falso = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const metodo = init?.method ?? 'GET';
    const cuerpo = init?.body ? JSON.parse(String(init.body)) : undefined;
    const token = (init?.headers as Record<string, string> | undefined)?.['api_access_token'];
    if (u.pathname === '/api/v1/profile') {
      llamadas.push({ metodo, ruta: '/profile', cuerpo });
      return token === MINIMAS.CHATWOOT_TOKEN_ENVIO ? Response.json({ id: ENVIO_TECNICO }) : new Response('{}', { status: 401 });
    }
    const ruta = u.pathname.replace('/api/v1/accounts/1', '');
    llamadas.push({ metodo, ruta, cuerpo });
    if (metodo === 'GET' && ruta === '/agents') {
      return Response.json([
        { id: ADMIN_TECNICO, name: 'Sistema · CRM administración', email: 'crm-admin@ejemplo.invalid', role: 'administrator' },
        { id: ASESORA, name: 'Asesora [EJEMPLO]', email: 'asesora@ejemplo.test', role: 'agent' },
      ]);
    }
    if (metodo === 'POST' && ruta === '/bulk_actions') {
      cola.push({ ids: cuerpo.ids, add: cuerpo.labels?.add ?? [], remove: cuerpo.labels?.remove ?? [] });
      // El trabajo de Chatwoot corre enseguida: el CRM espera a verlo hecho antes de seguir.
      queueMicrotask(procesar);
      return new Response(null, { status: 200 });
    }
    const et = /^\/conversations\/(\d+)\/labels$/.exec(ruta);
    if (et && metodo === 'GET') {
      const c = convs.get(Number(et[1]));
      return c ? Response.json({ payload: [...c.etiquetas] }) : new Response('{}', { status: 404 });
    }
    // toggle_priority de v4.17.1: síncrono, `priority.presence` (null o vacío la quitan), `head :ok`.
    const p = /^\/conversations\/(\d+)\/toggle_priority$/.exec(ruta);
    if (p && metodo === 'POST') {
      const c = convs.get(Number(p[1]));
      if (!c) return new Response('{}', { status: 404 });
      if (fallar.prioridad) return new Response('{}', { status: 500 });
      c.prioridad = typeof cuerpo?.priority === 'string' && cuerpo.priority ? cuerpo.priority : null;
      return new Response(null, { status: 200 });
    }
    const m = /^\/conversations\/(\d+)\/messages$/.exec(ruta);
    if (m) {
      const c = convs.get(Number(m[1]));
      if (!c) return new Response('{}', { status: 404 });
      if (metodo === 'GET') {
        const despues = Number(u.searchParams.get('after') ?? 0);
        return Response.json({ payload: c.mensajes.filter(x => x.id > despues).slice(0, 100) });
      }
      if (fallar.notas) return new Response('{}', { status: 500 });
      // Lo crea el dueño de CHATWOOT_TOKEN (el administrador técnico), con lo que pida el CRM.
      const creado = agregar(c.id, {
        content: cuerpo.content,
        message_type: cuerpo.message_type === 'outgoing' ? 1 : -1,
        private: cuerpo.private === true,
        created_at: reloj.s,
        sender: { id: ADMIN_TECNICO, name: 'Sistema · CRM administración', type: 'user' },
      });
      creadosPorCrm.add(creado.id);
      return Response.json({ id: creado.id });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  /** El trabajo asíncrono de Chatwoot (BulkActionsJob): primero quita, luego suma. */
  const procesar = () => {
    for (const t of cola.splice(0)) {
      for (const id of t.ids) {
        const c = convs.get(id)!;
        c.etiquetas = [...new Set([...c.etiquetas.filter(e => !t.remove.includes(e)), ...t.add])];
      }
    }
  };

  const conversacion = (id: number, estado = 'open', etiquetas: string[] = ['pide-humano']) => {
    convs.set(id, { id, estado, etiquetas: [...etiquetas], prioridad: null, mensajes: [] });
    return {
      cliente: (m: number) => agregar(id, { content: 'hola', message_type: 0, private: false, created_at: T0 + m * 60, sender: { id: 900, type: 'contact' } }),
      traspaso: (m: number, texto = TEXTO_TRASPASO) =>
        agregar(id, { content: texto, message_type: 1, private: true, created_at: T0 + m * 60, sender: { id: BOT, name: 'Agente IA', type: 'agent_bot' } }),
      persona: (m: number) =>
        agregar(id, { content: 'Hola, ya te atiendo', message_type: 1, private: false, created_at: T0 + m * 60, sender: { id: ASESORA, name: 'Asesora [EJEMPLO]', type: 'user' } }),
      notaDePersona: (m: number) =>
        agregar(id, { content: 'lo reviso', message_type: 1, private: true, created_at: T0 + m * 60, sender: { id: ASESORA, name: 'Asesora [EJEMPLO]', type: 'user' } }),
      bot: (m: number) =>
        agregar(id, { content: 'Ya te comunico', message_type: 1, private: false, created_at: T0 + m * 60, sender: { id: BOT, name: 'Agente IA', type: 'agent_bot' } }),
      tecnico: (m: number, usuario: number) =>
        agregar(id, { content: 'Recordatorio', message_type: 1, private: false, created_at: T0 + m * 60, sender: { id: usuario, name: 'Sistema', type: 'user' } }),
      estado: (nuevo: string) => {
        convs.get(id)!.estado = nuevo;
      },
    };
  };

  /** Lo que tendría en memoria un sincronizador al día: estado, etiquetas, último id y notas del agente. */
  const todas = (): ConversacionDerivada[] =>
    [...convs.values()].map(c => ({
      id: c.id,
      bandejaId: 4,
      estado: c.estado,
      creadaEn: 0,
      ultimaActividad: 0,
      marca: '',
      etiquetas: [...c.etiquetas].sort(),
      contactoId: 900,
      identidadHash: null,
      ficha: null,
      ultimoMensajeId: c.mensajes.reduce((max, x) => Math.max(max, x.id), 0),
      mensajesCompletos: true,
      mensajesCliente: 0,
      primerEntrante: null,
      primeraAgente: null,
      primeraAsesora: null,
      mensajesAgente: 0,
      asesoras: {},
      intenciones: [],
      tratamientos: {},
      notas: c.mensajes
        .filter(x => x.private && x.sender?.type === 'agent_bot')
        .map(x => ({ autor: 'Agente de IA', tipo: 'agente' as const, texto: x.content ?? '', en: x.created_at * 1000 })),
      casos: [],
      interesAgente: [],
      primerTratamiento: null,
    }));

  const escrituras = () => llamadas.filter(l => l.metodo !== 'GET');
  const notasDe = (id: number) => llamadas.filter(l => l.metodo === 'POST' && l.ruta === `/conversations/${id}/messages`);
  const etiquetasPedidas = (id: number) => llamadas.filter(l => l.ruta === '/bulk_actions' && l.cuerpo.ids.includes(id)).map(l => l.cuerpo.labels);
  const prioridadesPedidas = (id: number) => llamadas.filter(l => l.metodo === 'POST' && l.ruta === `/conversations/${id}/toggle_priority`).map(l => l.cuerpo.priority);
  /** Toda escritura que nombra la conversación `id` (nota, prioridad o etiquetas). */
  const escriturasDe = (id: number) =>
    escrituras().filter(l => l.ruta.startsWith(`/conversations/${id}/`) || (l.ruta === '/bulk_actions' && l.cuerpo.ids.includes(id)));
  return { convs, llamadas, falso, procesar, conversacion, todas, reloj, fallar, escrituras, escriturasDe, notasDe, etiquetasPedidas, prioridadesPedidas, creadosPorCrm };
}

/** Nunca un mensaje público: todo lo que el CRM escribe en mensajes es una nota privada, y no escribe en ningún otro sitio que no sean etiquetas y la prioridad. */
function sinNadaPublico(doble: ReturnType<typeof chatwootDoble>): void {
  for (const l of doble.escrituras()) {
    if (l.ruta === '/bulk_actions') continue;
    if (/^\/conversations\/\d+\/toggle_priority$/.test(l.ruta)) {
      assert.ok(l.cuerpo.priority === 'urgent' || l.cuerpo.priority === null, `prioridad inesperada: ${String(l.cuerpo.priority)}`);
      continue;
    }
    assert.match(l.ruta, /^\/conversations\/\d+\/messages$/, `escritura inesperada: ${l.metodo} ${l.ruta}`);
    assert.equal(l.cuerpo.private, true, 'toda nota del CRM es privada');
    assert.equal(l.cuerpo.message_type, 'outgoing');
  }
  for (const c of doble.convs.values()) {
    for (const m of c.mensajes) {
      if (doble.creadosPorCrm.has(m.id)) assert.equal(m.private, true, 'nada del CRM le llega al cliente');
    }
  }
}

let pg: PGlite;
let previo: NodeJS.ProcessEnv;
let fetchPrevio: typeof fetch;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  await pg.query(`UPDATE cuentas SET estado = 'archivada'`);
  await pg.query(`INSERT INTO cuentas (id, nombre) VALUES ('00000000-0000-4000-8000-0000000000e1', 'Negocio de prueba')`);
});
after(async () => {
  await pg.close();
});
beforeEach(() => {
  previo = { ...process.env };
  fetchPrevio = globalThis.fetch;
  Object.assign(process.env, MINIMAS);
  delete process.env[VARIABLE_MINUTOS];
  process.env[INTERRUPTOR_VIGILANCIA_TRASPASOS] = 'encendido';
  Logger.overrideLogger(false);
});
afterEach(() => {
  process.env = previo;
  globalThis.fetch = fetchPrevio;
});

function escenario() {
  const doble = chatwootDoble();
  globalThis.fetch = doble.falso;
  const configuracion = new Configuracion();
  const sincronizador = { estado: () => ({ disponible: true }), todas: doble.todas };
  const nueva = () =>
    new VigilanciaTraspasos(
      baseConTransaccion(pg) as never,
      configuracion,
      sincronizador as never,
      new LectorChatwoot(configuracion),
      new AdministracionChatwoot(configuracion),
      new NotasPrivadasChatwoot(configuracion),
      new Auditor(baseConTransaccion(pg) as never),
    );
  const vigilancia = nueva();
  /** Una vuelta a la hora `m` (minutos desde el traspaso); Chatwoot aplica después lo encolado. */
  const vuelta = async (m: number, v = vigilancia) => {
    doble.reloj.s = T0 + m * 60;
    const r = await v.vigilar(min(m), process.env);
    doble.procesar();
    return r;
  };
  return { doble, vigilancia, vuelta, nueva };
}

async function auditoria(accion: string, conversacion: number) {
  const r = await pg.query<{ despues: Record<string, unknown>; actor_id: string | null; cuenta_id: string | null }>(
    `SELECT despues, actor_id, cuenta_id FROM auditoria WHERE accion = $1 AND (despues->>'chatwootConversacionId')::int = $2`,
    [accion, conversacion],
  );
  return r.rows;
}

describe('vigilancia de traspasos · la regla', () => {
  it('reconoce las dos notas de traspaso del agente y no la de la «marca en silencio»', () => {
    assert.equal(esTextoDeTraspaso(TEXTO_TRASPASO), true);
    assert.equal(esTextoDeTraspaso('Agente de IA: WhatsApp rechazó mi última respuesta y la persona NO la recibió (error: x). Paso la conversación a una persona.'), true);
    assert.equal(esTextoDeTraspaso('Agente de IA (sigue atendiendo; no se le avisó al cliente): para el equipo. Por qué: precio.'), false);
    assert.equal(esTextoDeTraspaso('Agente de IA: no envié mi respuesta automática porque una persona del equipo ya atiende esta conversación.'), false);
  });

  it('los minutos: 15 por defecto; un valor inválido vuelve a 15 y se marca', () => {
    assert.deepEqual(minutosDe({}), { minutos: MINUTOS_POR_DEFECTO, valido: true });
    assert.deepEqual(minutosDe({ [VARIABLE_MINUTOS]: '30' }), { minutos: 30, valido: true });
    assert.deepEqual(minutosDe({ [VARIABLE_MINUTOS]: 'quince' }), { minutos: 15, valido: false });
    assert.deepEqual(minutosDe({ [VARIABLE_MINUTOS]: '0' }), { minutos: 15, valido: false });
    assert.deepEqual(minutosDe({ [VARIABLE_MINUTOS]: '1441' }), { minutos: 15, valido: false });
  });

  it('el texto del aviso: el prefijo fijo (la marca) y los minutos, nada del cliente', () => {
    const texto = textoAviso(16);
    assert.ok(texto.startsWith(PREFIJO_AVISO));
    assert.match(texto, /desde hace 16 min: revisar/);
  });

  it('el cuerpo de la nota es siempre privado', () => {
    assert.deepEqual(cuerpoNotaPrivada('x'), { content: 'x', message_type: 'outgoing', private: true, content_type: 'text' });
  });
});

describe('vigilancia de traspasos · contrato con el agente de IA (lee su código)', () => {
  const raiz = join(__dirname, '..', '..', 'agente-ia', 'src', 'turnos');
  const decidir = readFileSync(join(raiz, 'decidir.ts'), 'utf8');
  const casosTurno = readFileSync(join(raiz, 'casos-turno.ts'), 'utf8');
  /** La plantilla de texto de la línea que contiene `frase`, con cada `${…}` cambiado por «x». */
  const plantilla = (fuente: string, frase: string) => {
    const linea = fuente.split('\n').find(l => l.includes(frase));
    assert.ok(linea, `el agente ya no escribe «${frase}»: revisar regla-traspasos.ts`);
    const literal = /[`'](.*)[`']/.exec(linea)![1]!;
    return literal.replace(/\$\{[^}]*\}/g, 'x');
  };



  it('las etiquetas de traspaso son las del agente salvo filtro-contenido (que nunca pasa a una persona)', () => {
    const bloque = /export const ETIQUETAS_DEL_AGENTE = \[([\s\S]*?)\] as const/.exec(decidir);
    assert.ok(bloque, 'no se encontró ETIQUETAS_DEL_AGENTE en el agente');
    const delAgente = [...bloque[1]!.matchAll(/'([a-z-]+)'/g)].map(m => m[1]!);
    // `agenda-asesora` la pone la agenda del agente (`agente-ia/src/motor/agenda-ia.ts`) cuando la
    // IA no puede cerrar la cita; vale si está en ETIQUETAS_DEL_AGENTE o como literal en ese módulo.
    const agendaDelAgente = readFileSync(join(raiz, '..', 'motor', 'agenda-ia.ts'), 'utf8');
    for (const e of ETIQUETAS_TRASPASO) {
      const enAgenda = e === 'agenda-asesora' && new RegExp(`=\\s*'${e}'`).test(agendaDelAgente);
      assert.ok(delAgente.includes(e) || enAgenda, `${e} ya no es una etiqueta del agente`);
    }
    assert.ok(!ETIQUETAS_TRASPASO.has('ia-agendando'), 'ia-agendando: la IA sigue atendiendo, no es un traspaso');
    assert.ok(!ETIQUETAS_TRASPASO.has('filtro-contenido'));
    assert.ok(!ETIQUETAS_TRASPASO.has(ETIQUETA_SIN_RESPUESTA));
  });
});

describe('vigilancia de traspasos · contra Chatwoot (doble, sin red)', () => {
  it('un traspaso sin respuesta 16 min: nota privada, etiqueta y auditoría, UNA vez aunque pasen varias vueltas (y tras reiniciar)', async () => {
    const e = escenario();
    const c = e.doble.conversacion(101, 'open', ['pide-humano', 'caliente']);
    c.cliente(-0.2);
    const traspaso = c.traspaso(0);

    assert.equal((await e.vuelta(14)).avisos, 0, 'a los 14 min, todavía nada');
    assert.equal((await e.vuelta(15)).avisos, 0, 'a los 15 justos, tampoco: «más de» 15');
    assert.equal(e.doble.escrituras().length, 0);

    const r = await e.vuelta(16);
    assert.equal(r.avisos, 1);
    const notas = e.doble.notasDe(101);
    assert.equal(notas.length, 1);
    assert.ok(String(notas[0]!.cuerpo.content).startsWith('Sin respuesta de una persona desde hace 16 min: revisar'));
    assert.deepEqual(e.doble.etiquetasPedidas(101), [{ add: [ETIQUETA_SIN_RESPUESTA] }], 'solo añade: no nombra las demás');
    assert.deepEqual([...e.doble.convs.get(101)!.etiquetas].sort(), ['caliente', 'pide-humano', 'sin-respuesta']);

    for (const m of [17, 18, 25, 60]) await e.vuelta(m);
    // Un proceso nuevo (reinicio): relee Chatwoot y encuentra su propia nota.
    await e.vuelta(61, e.nueva());
    assert.equal(e.doble.notasDe(101).length, 1, 'la nota no se repite');
    assert.equal(e.doble.etiquetasPedidas(101).length, 1, 'la etiqueta tampoco');

    const registro = await auditoria('traspaso_sin_respuesta', 101);
    assert.equal(registro.length, 1);
    assert.equal(registro[0]!.actor_id, null);
    assert.equal(registro[0]!.cuenta_id, '00000000-0000-4000-8000-0000000000e1');
    assert.equal(registro[0]!.despues.traspasoMensajeId, traspaso.id);
    assert.equal(registro[0]!.despues.minutos, 16);
    assert.deepEqual(Object.keys(registro[0]!.despues).sort(), ['avisoMensajeId', 'bandejaId', 'chatwootConversacionId', 'minutos', 'traspasoMensajeId']);
    sinNadaPublico(e.doble);
  });

  it('con una respuesta de una persona a los 10 min, nada', async () => {
    const e = escenario();
    const c = e.doble.conversacion(102);
    c.traspaso(0);
    await e.vuelta(5);
    c.persona(10);
    for (const m of [11, 16, 30, 120]) await e.vuelta(m);
    assert.equal(e.doble.escrituras().length, 0);
    assert.equal((await auditoria('traspaso_sin_respuesta', 102)).length, 0);
    assert.equal(e.doble.llamadas.filter(l => l.metodo === 'GET' && l.ruta === '/conversations/102/messages').length, 2, 'solo se relee cuando hay mensajes nuevos');
  });

  it('una respuesta de una persona posterior al aviso quita la etiqueta (solo esa) y lo deja en la auditoría', async () => {
    const e = escenario();
    const c = e.doble.conversacion(103, 'open', ['agendar-asesoria']);
    c.traspaso(0);
    await e.vuelta(16);
    assert.deepEqual([...e.doble.convs.get(103)!.etiquetas].sort(), ['agendar-asesoria', 'sin-respuesta']);
    c.persona(20);
    const r = await e.vuelta(21);
    assert.equal(r.quitadas, 1);
    assert.deepEqual(e.doble.etiquetasPedidas(103).at(-1), { add: [], remove: [ETIQUETA_SIN_RESPUESTA] });
    assert.deepEqual(e.doble.convs.get(103)!.etiquetas, ['agendar-asesoria']);
    for (const m of [22, 40]) await e.vuelta(m);
    assert.equal(e.doble.etiquetasPedidas(103).length, 2, 'una para poner y una para quitar');
    assert.equal(e.doble.notasDe(103).length, 1);
    const atendido = await auditoria('traspaso_sin_respuesta_atendido', 103);
    assert.equal(atendido.length, 1);
    assert.equal(atendido[0]!.despues.respondidaTrasMinutos, 20);
    sinNadaPublico(e.doble);
  });

  it('quita la etiqueta aunque la persona responda y resuelva la conversación', async () => {
    const e = escenario();
    const c = e.doble.conversacion(104);
    c.traspaso(0);
    await e.vuelta(16);
    c.persona(18);
    c.estado('resolved');
    await e.vuelta(19);
    assert.ok(!e.doble.convs.get(104)!.etiquetas.includes(ETIQUETA_SIN_RESPUESTA));
  });

  it('el agent bot, los usuarios técnicos y las notas privadas de una persona no cuentan como respuesta', async () => {
    const e = escenario();
    const c = e.doble.conversacion(105);
    c.traspaso(0);
    c.bot(2);
    c.tecnico(3, LISTA_TECNICO);
    c.tecnico(4, ENVIO_TECNICO);
    c.tecnico(5, ADMIN_TECNICO);
    c.notaDePersona(6);
    assert.equal((await e.vuelta(16)).avisos, 1);
    assert.equal(e.doble.notasDe(105).length, 1);
    sinNadaPublico(e.doble);
  });

  it('apagado (vacío, «apagado» o un valor mal escrito): ni lee ni escribe; con el freno del servidor, ni arranca el temporizador', async () => {
    for (const valor of ['', 'apagado', 'encendid0']) {
      process.env[INTERRUPTOR_VIGILANCIA_TRASPASOS] = valor;
      const e = escenario();
      const c = e.doble.conversacion(106);
      c.traspaso(0);
      const r = await e.vuelta(30);
      assert.equal(r.estado, 'apagado');
      assert.equal(e.doble.llamadas.length, 0, `con «${valor}» no hay ni una llamada a Chatwoot`);
      e.vigilancia.onModuleInit();
      // Vacía manda el CRM (el negocio la enciende sin reiniciar): el temporizador corre y cada vuelta mira el interruptor.
      assert.equal((e.vigilancia as unknown as { temporizador: unknown }).temporizador === null, valor !== '');
      e.vigilancia.onModuleDestroy();
    }
  });

  it('respeta los minutos configurados', async () => {
    process.env[VARIABLE_MINUTOS] = '30';
    const e = escenario();
    const c = e.doble.conversacion(107);
    c.traspaso(0);
    for (const m of [16, 29, 30]) assert.equal((await e.vuelta(m)).avisos, 0, `a los ${m} min con 30 configurados, nada`);
    assert.equal((await e.vuelta(31)).avisos, 1);
    assert.match(String(e.doble.notasDe(107)[0]!.cuerpo.content), /desde hace 31 min/);
  });

  it('el reloj corre desde el traspaso: un cliente que insiste no aplaza el aviso', async () => {
    const e = escenario();
    const c = e.doble.conversacion(108);
    c.traspaso(0);
    c.cliente(5);
    c.cliente(10);
    c.cliente(15.5);
    assert.equal((await e.vuelta(16)).avisos, 1);
  });

  it('pendiente (de vuelta con la IA) o resuelta sin respuesta: nada', async () => {
    const e = escenario();
    e.doble.conversacion(109, 'pending').traspaso(0);
    e.doble.conversacion(110, 'resolved').traspaso(0);
    await e.vuelta(30);
    assert.equal(e.doble.escrituras().length, 0);
  });

  it('la nota de la marca en silencio no es un traspaso (aunque una persona la abra con la etiqueta del agente)', async () => {
    const e = escenario();
    e.doble.conversacion(111, 'open', ['precio']).traspaso(0, 'Agente de IA (sigue atendiendo; no se le avisó al cliente): para el equipo. Por qué: precio.');
    await e.vuelta(30);
    assert.equal(e.doble.escrituras().length, 0);
  });

  it('un traspaso sin etiqueta del agente (la etiqueta es de mejor esfuerzo) también se vigila, por su nota', async () => {
    const e = escenario();
    e.doble.conversacion(112, 'open', []).traspaso(0);
    assert.equal((await e.vuelta(16)).avisos, 1);
  });

  it('un traspaso nuevo después de una respuesta se vigila otra vez: una nota por traspaso', async () => {
    const e = escenario();
    const c = e.doble.conversacion(113);
    c.traspaso(0);
    await e.vuelta(16);
    c.persona(18);
    await e.vuelta(19);
    // Vuelve a la IA, que la pasa otra vez a personas.
    c.estado('pending');
    c.cliente(60);
    c.estado('open');
    const segundo = c.traspaso(61);
    assert.equal((await e.vuelta(70)).avisos, 0);
    assert.equal((await e.vuelta(78)).avisos, 1);
    await e.vuelta(90);
    assert.equal(e.doble.notasDe(113).length, 2);
    const registro = await auditoria('traspaso_sin_respuesta', 113);
    assert.deepEqual(registro.map(r => r.despues.traspasoMensajeId).at(-1), segundo.id);
    assert.equal(registro.length, 2);
    sinNadaPublico(e.doble);
  });

  it('si Chatwoot no deja escribir la nota, se reintenta como mucho INTENTOS_MAXIMOS veces y no pone la etiqueta ni audita', async () => {
    const e = escenario();
    e.doble.conversacion(114).traspaso(0);
    e.doble.fallar.notas = true;
    for (let m = 16; m < 16 + INTENTOS_MAXIMOS + 5; m++) await e.vuelta(m);
    assert.equal(e.doble.notasDe(114).length, INTENTOS_MAXIMOS);
    assert.equal(e.doble.etiquetasPedidas(114).length, 0);
    assert.equal((await auditoria('traspaso_sin_respuesta', 114)).length, 0);
  });

  it('nunca un mensaje público: ni al avisar, ni al reintentar la etiqueta, ni al quitarla, ni tras reiniciar', async () => {
    const e = escenario();
    const c = e.doble.conversacion(116);
    c.cliente(-1);
    c.traspaso(0);
    c.bot(1);
    for (const m of [10, 16, 17]) await e.vuelta(m);
    c.persona(20);
    await e.vuelta(21);
    c.cliente(22);
    for (const m of [30, 60]) await e.vuelta(m);
    await e.vuelta(61, e.nueva());
    assert.equal(e.doble.notasDe(116).length, 1);
    assert.ok(e.doble.escrituras().length >= 3, 'hubo nota, etiqueta puesta y etiqueta quitada');
    sinNadaPublico(e.doble);
    const publicosDelCrm = [...e.doble.convs.get(116)!.mensajes].filter(m => e.doble.creadosPorCrm.has(m.id) && !m.private);
    assert.deepEqual(publicosDelCrm, []);
  });

  it(`al encender con muchos traspasos viejos, como mucho ${AVISOS_POR_VUELTA} avisos por vuelta`, async () => {
    const e = escenario();
    for (let i = 0; i < AVISOS_POR_VUELTA + 5; i++) e.doble.conversacion(200 + i).traspaso(0);
    assert.equal((await e.vuelta(120)).avisos, AVISOS_POR_VUELTA);
    assert.equal((await e.vuelta(121)).avisos, 5);
    assert.equal((await e.vuelta(122)).avisos, 0);
    sinNadaPublico(e.doble);
  });

  it('sin una pasada buena del sincronizador, o en el worker, no hace nada', async () => {
    const e = escenario();
    e.doble.conversacion(115).traspaso(0);
    const configuracion = new Configuracion();
    const ciega = new VigilanciaTraspasos(
      baseConTransaccion(pg) as never,
      configuracion,
      { estado: () => ({ disponible: false }), todas: e.doble.todas } as never,
      new LectorChatwoot(configuracion),
      new AdministracionChatwoot(configuracion),
      new NotasPrivadasChatwoot(configuracion),
      new Auditor(baseConTransaccion(pg) as never),
    );
    assert.equal((await e.vuelta(30, ciega)).estado, 'sin_lectura');
    assert.equal(e.doble.llamadas.length, 0);
    process.env.MODO_PROCESO = 'worker';
    const enWorker = new VigilanciaTraspasos({} as never, new Configuracion(), {} as never, {} as never, {} as never, {} as never, {} as never);
    enWorker.onModuleInit();
    assert.equal((enWorker as unknown as { temporizador: unknown }).temporizador, null);
  });
});

describe('vigilancia de traspasos · prioridad «urgent» (R-15 y plan 5.1 del informe del negocio)', () => {
  it('al avisar pone la prioridad «urgent» junto con la etiqueta, una sola vez (ni en las vueltas siguientes ni tras reiniciar)', async () => {
    const e = escenario();
    const c = e.doble.conversacion(120);
    c.traspaso(0);
    await e.vuelta(15);
    assert.deepEqual(e.doble.prioridadesPedidas(120), [], 'antes del aviso, nada');
    assert.equal((await e.vuelta(16)).avisos, 1);
    assert.deepEqual(e.doble.prioridadesPedidas(120), ['urgent']);
    assert.equal(e.doble.convs.get(120)!.prioridad, 'urgent');
    assert.ok(e.doble.convs.get(120)!.etiquetas.includes(ETIQUETA_SIN_RESPUESTA));
    for (const m of [17, 30]) await e.vuelta(m);
    await e.vuelta(31, e.nueva());
    assert.deepEqual(e.doble.prioridadesPedidas(120), ['urgent'], 'no se repite');
    sinNadaPublico(e.doble);
  });

  it('cuando responde una persona, se quita la prioridad (null) con la etiqueta, una vez', async () => {
    const e = escenario();
    const c = e.doble.conversacion(121);
    c.traspaso(0);
    await e.vuelta(16);
    c.persona(20);
    const r = await e.vuelta(21);
    assert.equal(r.quitadas, 1);
    assert.deepEqual(e.doble.prioridadesPedidas(121), ['urgent', null]);
    assert.equal(e.doble.convs.get(121)!.prioridad, null);
    assert.ok(!e.doble.convs.get(121)!.etiquetas.includes(ETIQUETA_SIN_RESPUESTA));
    for (const m of [22, 40]) await e.vuelta(m);
    assert.deepEqual(e.doble.prioridadesPedidas(121), ['urgent', null], 'no se vuelve a pedir');
    sinNadaPublico(e.doble);
  });

  it('si Chatwoot rechaza la prioridad, la nota, la etiqueta y la auditoría siguen, y al responder la etiqueta se quita igual', async () => {
    const e = escenario();
    const c = e.doble.conversacion(122, 'open', ['pide-humano']);
    c.traspaso(0);
    e.doble.fallar.prioridad = true;
    const r = await e.vuelta(16);
    assert.equal(r.avisos, 1);
    assert.equal(e.doble.prioridadesPedidas(122).length, 1, 'se intentó una vez');
    assert.equal(e.doble.convs.get(122)!.prioridad, null);
    assert.equal(e.doble.notasDe(122).length, 1, 'la nota sigue');
    assert.deepEqual([...e.doble.convs.get(122)!.etiquetas].sort(), ['pide-humano', 'sin-respuesta'], 'la etiqueta sigue');
    assert.equal((await auditoria('traspaso_sin_respuesta', 122)).length, 1, 'la auditoría sigue');
    await e.vuelta(17);
    assert.equal(e.doble.notasDe(122).length, 1, 'el fallo de la prioridad no repite la nota');
    assert.equal(e.doble.etiquetasPedidas(122).length, 1, 'ni la etiqueta');
    c.persona(20);
    assert.equal((await e.vuelta(21)).quitadas, 1);
    assert.deepEqual(e.doble.convs.get(122)!.etiquetas, ['pide-humano']);
    assert.equal((await auditoria('traspaso_sin_respuesta_atendido', 122)).length, 1);
    sinNadaPublico(e.doble);
  });

  it('una conversación sin traspaso no se toca: solo la del traspaso recibe «urgent»', async () => {
    const e = escenario();
    const sinTraspaso = e.doble.conversacion(123, 'open', ['pide-humano']);
    sinTraspaso.cliente(0);
    sinTraspaso.persona(1);
    e.doble.conversacion(124, 'open', ['caliente']).cliente(0);
    e.doble.conversacion(125, 'open', ['precio']).traspaso(0, 'Agente de IA (sigue atendiendo; no se le avisó al cliente): para el equipo. Por qué: precio.');
    e.doble.conversacion(126).traspaso(0);
    for (const m of [16, 30, 60]) await e.vuelta(m);
    for (const id of [123, 124, 125]) {
      assert.deepEqual(e.doble.escriturasDe(id), [], `la ${id} no tiene traspaso: ni nota, ni etiqueta, ni prioridad`);
      assert.equal(e.doble.convs.get(id)!.prioridad, null);
    }
    assert.deepEqual(e.doble.prioridadesPedidas(126), ['urgent']);
    sinNadaPublico(e.doble);
  });
});

describe('vigilancia de traspasos · registro en la API', () => {
  it('AppModule registra el servicio y la salida, y todo lo que inyectan está registrado', () => {
    const proveedores = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AppModule) as unknown[];
    for (const p of PROVEEDORES_VIGILANCIA_TRASPASOS) assert.ok(proveedores.includes(p), `${p.name} no está en AppModule`);
    const dependencias = (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, VigilanciaTraspasos) as { index: number; param: unknown }[]).map(d => d.param);
    assert.equal(dependencias.length, 7);
    for (const d of dependencias) assert.ok(proveedores.includes(d), `${(d as { name?: string }).name} no está registrado en AppModule`);
  });
});

describe('vigilancia de traspasos · escenarios de la auditoría A-VIG', () => {
  it('A: traspaso devuelto a la IA sin respuesta humana; una persona la toma (open) a los 60 min: ¿aviso inmediato?', async () => {
    const e = escenario();
    const c = e.doble.conversacion(301);
    c.traspaso(0);
    await e.vuelta(3);
    c.estado('pending'); // una persona la devuelve a la IA a los 5 min, sin escribir
    e.doble.convs.get(301)!.mensajes.push({ id: 5000, content: 'Conversación marcada como pendiente', message_type: 2, private: false, created_at: T0 + 5 * 60, content_attributes: { activity: { type: 'conversation_status_changed', status: 'pending' } } } as never);
    await e.vuelta(10);
    c.cliente(20);
    c.bot(21); // la IA atiende
    await e.vuelta(30);
    c.estado('open'); // a los 60 una asesora la toma
    const r = await e.vuelta(61);
    console.log('AUDITOR-A avisos=', r.avisos, 'nota=', JSON.stringify(e.doble.notasDe(301).map(n => n.cuerpo.content)));
  });

  it('B: la asesora respondió segundos antes de la nota de traspaso (turno omitido, H3): ¿aviso a los 16?', async () => {
    const e = escenario();
    const c = e.doble.conversacion(302);
    c.cliente(-2);
    c.persona(-0.5);
    c.traspaso(0);
    const r = await e.vuelta(16);
    console.log('AUDITOR-B avisos=', r.avisos);
  });

  it('C: tras reiniciar, una etiqueta que falló al ponerse ya no se reintenta', async () => {
    const e = escenario();
    const c = e.doble.conversacion(303);
    c.traspaso(0);
    const original = e.doble.falso;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/bulk_actions')) return new Response('{}', { status: 500 });
      return original(url, init);
    }) as typeof fetch;
    await e.vuelta(16);
    globalThis.fetch = original;
    const reiniciada = e.nueva();
    await e.vuelta(17, reiniciada);
    await e.vuelta(18, reiniciada);
    console.log('AUDITOR-C etiquetas=', JSON.stringify(e.doble.convs.get(303)!.etiquetas), 'notas=', e.doble.notasDe(303).length);
  });

  it('D: lecturas GET de mensajes en 10 vueltas sin mensajes nuevos', async () => {
    const e = escenario();
    const c = e.doble.conversacion(304);
    c.traspaso(0);
    for (let m = 1; m <= 10; m++) await e.vuelta(m);
    const gets = e.doble.llamadas.filter(l => l.metodo === 'GET' && l.ruta === '/conversations/304/messages').length;
    console.log('AUDITOR-D GET mensajes=', gets);
  });
});
