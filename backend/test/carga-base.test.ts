import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import { etiquetaDeBase, MARCA_NOTA_CAMPANA, slugEtiqueta, tieneMarcaCampana, textoNotaCampana } from '../../contratos/src/index';
import { CasosCargaBase, type FotoChatwoot } from '../src/modulos/carga-base/casos-carga-base';
import { ControladorCargaBase } from '../src/modulos/carga-base/controlador-carga-base';
import { PERMISO, SOLO_LEE } from '../src/nucleo/decoradores';
import { ChatwootCargaBaseHttp } from '../src/modulos/carga-base/chatwoot-carga-base';
import { configuracionCargaBase, elegirConversacion, esperaSaturado } from '../src/modulos/carga-base/reglas-carga-base';
import { TrabajoCargaBase } from '../src/modulos/carga-base/trabajo-carga-base';
import { leerLista } from '../src/modulos/supervision/campanas-lista';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorConflicto, ErrorReglaNegocio } from '../src/nucleo/errores-http';
import { baseConTransaccion, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { ChatwootFalso, ID_ENVIO, TOKEN_ADMIN, TOKEN_ENVIO } from './apoyo-chatwoot-carga';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * «Cargar base a Chatwoot» y la nota de campaña.
 *
 * Contra PostgreSQL (PGlite con todas las migraciones, 109 incluida), el código real de la carga y su conector HTTP real
 * (`ChatwootCargaBaseHttp`) contra un Chatwoot falso por HTTP (`apoyo-chatwoot-carga.ts`). Nada sale a la red de verdad.
 * Teléfonos inventados (+57304…, fuera del rango de la demostración).
 */

Logger.overrideLogger(false);

let pg: PGlite;
const cw = new ChatwootFalso();
const cifrador = { cifrar: (t: string) => `cifrado(${t})`, descifrar: (t: string) => t.replace(/^cifrado\((.*)\)$/s, '$1') };
const sellador = { hash: (v: string) => `h-${v}` };
const LUNES = new Date('2026-11-23T15:00:00Z');

let numeros = 0;
function celular(): string {
  numeros += 1;
  return `+57304${String(numeros + 5_000_000).padStart(7, '0')}`;
}
const nacional = (e164: string) => e164.replace('+57', '');

function entorno(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    CRM_CARGA_BASE: 'encendido',
    CRM_ENVIO_CAMPANAS_BANDEJA: '6',
    CRM_PLANTILLAS_BANDEJAS: '4',
    CHATWOOT_URL: cw.url,
    CHATWOOT_TOKEN: TOKEN_ADMIN,
    CHATWOOT_CUENTA_ID: '1',
    CHATWOOT_TOKEN_ENVIO: TOKEN_ENVIO,
    CRM_CARGA_BASE_POR_MINUTO: '300',
    CRM_CARGA_BASE_EN_PARALELO: '4',
    CRM_CARGA_BASE_EQUIPOS: '6:3,4:2',
    ...extra,
  };
}

function montar(opciones: { entorno?: Record<string, string>; foto?: FotoChatwoot | null; dormirReal?: boolean } = {}) {
  const reloj = { ahora: LUNES };
  const db = baseConTransaccion(pg);
  const http = new ChatwootCargaBaseHttp({ chatwoot: { url: cw.url, token: TOKEN_ADMIN, cuentaId: '1', inboxId: null, equipoRecepcionId: null, tokenEnvio: TOKEN_ENVIO } as never });
  const config = configuracionCargaBase(entorno(opciones.entorno));
  const crearCasos = () =>
    new CasosCargaBase(db as never, new Auditor(db as never), cifrador, sellador, http, {
      config,
      ahora: () => reloj.ahora,
      ...(opciones.dormirReal ? {} : { dormir: async () => undefined }),
    }, opciones.foto ?? null);
  const casos = crearCasos();
  return { reloj, casos, crearCasos, db };
}

async function escenario() {
  const cuentaId = await crearCuenta(pg);
  const usuario = await crearUsuario(pg, cuentaId, 'Coordinadora');
  return { cuentaId, contexto: contextoDe(cuentaId, usuario, 'admin') };
}

/** Avanza la carga hasta terminarla, moviendo el reloj si Chatwoot pidió esperar. */
async function correr(casos: CasosCargaBase, reloj: { ahora: Date }, id: string, vueltas = 50) {
  for (let i = 0; i < vueltas; i += 1) {
    const r = await casos.avanzar(id);
    if (r.terminada) return;
    if (r.saturada) reloj.ahora = new Date(reloj.ahora.getTime() + (r.esperaMs ?? 0) + 1);
  }
  throw new Error('la carga no terminó');
}

const TEXTO = 'Temporada Alta 🖤 50 % en servicio de ejemplo esta semana. Responde y te contamos.';
const notasDe = (conversacionId: number) => cw.mensajes.filter(m => m.conversation_id === conversacionId && m.private);

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  await cw.arrancar();
});
after(async () => {
  await cw.parar();
  await pg.close();
});
beforeEach(() => cw.limpiar());

describe('reglas puras', () => {
  it('la marca de la nota y las etiquetas', () => {
    const nota = textoNotaCampana('Temporada Alta', '2026-11-18', TEXTO);
    assert.equal(nota, `${MARCA_NOTA_CAMPANA} (Temporada Alta, 2026-11-18): ${TEXTO}`);
    assert.ok(tieneMarcaCampana(nota));
    assert.ok(!tieneMarcaCampana(`Nota: ${nota}`), 'la marca va al principio');
    assert.equal(etiquetaDeBase('Temporada Alta — Noviembre!'), 'base-temporada-alta-noviembre');
    assert.equal(slugEtiqueta('  Clientes 2024 (VIP) '), 'clientes-2024-vip');
    assert.equal(etiquetaDeBase('¡¡!!'), null);
  });

  it('qué conversación recibe la nota: la viva de la línea; resuelta solo con lock_to_single_conversation', () => {
    const c = (id: number, bandeja: string, estado: string, act: number) => ({ id, bandeja, estado, asignada: null, ultimaActividad: act });
    assert.deepEqual(elegirConversacion([c(1, '6', 'resolved', 9), c(2, '6', 'open', 5), c(3, '4', 'open', 10)], '6', false), { tipo: 'existente', conversacion: c(2, '6', 'open', 5) });
    assert.deepEqual(elegirConversacion([c(1, '6', 'resolved', 9), c(3, '4', 'open', 10)], '6', false), { tipo: 'crear' }, 'una resuelta no sirve: la respuesta abriría otra');
    assert.deepEqual(elegirConversacion([c(1, '6', 'resolved', 9)], '6', true), { tipo: 'existente', conversacion: c(1, '6', 'resolved', 9) });
  });

  it('la espera ante Chatwoot saturado: Retry-After o 15 s, 30 s, 60 s… hasta 2 min', () => {
    assert.equal(esperaSaturado(1, null), 15_000);
    assert.equal(esperaSaturado(2, null), 30_000);
    assert.equal(esperaSaturado(9, null), 120_000);
    assert.equal(esperaSaturado(1, 200_000), 200_000);
  });

  it('apagada por defecto, y sin el token de envío tampoco', () => {
    assert.equal(configuracionCargaBase({}).encendida, false);
    assert.equal(configuracionCargaBase({ ...entorno(), CRM_CARGA_BASE_POR_MINUTO: '600' }).porMinuto, 60, 'más de 300 no vale: queda el de por defecto');
    // el apagado lo lee el negocio, sin el nombre de la variable.
    assert.match(configuracionCargaBase({}).motivo ?? '', /^La carga a Chatwoot está apagada/);
    assert.doesNotMatch(configuracionCargaBase({}).motivo ?? '', /CRM_CARGA_BASE/);
    const sinEnvio = configuracionCargaBase({ ...entorno(), CHATWOOT_TOKEN_ENVIO: '' });
    assert.equal(sinEnvio.encendida, false);
    assert.match(sinEnvio.motivo ?? '', /usuario con el que el CRM escribe en Chatwoot/);
    assert.deepEqual(configuracionCargaBase(entorno()).equipos, { '6': '3', '4': '2' });
  });

  it('la lista lee «etiqueta» y «nota» con encabezado, hasta 10.000 filas; la de campañas no cambia', () => {
    const contenido = 'Teléfono;Nombre;Etiqueta;Nota\n3041112233;Ana;VIP;Prefiere tarde\n3041112234;Luz;;\n';
    const base = leerLista(contenido, { extras: true, maximoFilas: 10_000 });
    assert.deepEqual(base.validas.map(f => [f.etiqueta, f.nota]), [['VIP', 'Prefiere tarde'], ['', '']]);
    const campana = leerLista(contenido);
    assert.equal(campana.validas[0]!.etiqueta, undefined, 'sin `extras`, como en ');
    const muchas = ['telefono', ...Array.from({ length: 6000 }, (_, i) => `304${String(2_000_000 + i).padStart(7, '0')}`)].join('\n');
    assert.throws(() => leerLista(muchas), /demasiadas filas/);
    assert.equal(leerLista(muchas, { maximoFilas: 10_000 }).validas.length, 6000);
  });
});

describe('rutas y permisos', () => {
  it('ver: campana:leer; revisar, poner en marcha, pausar, reanudar y cancelar: campana:administrar', () => {
    const permiso = (m: keyof ControladorCargaBase) => Reflect.getMetadata(PERMISO, ControladorCargaBase.prototype[m] as object) as string | undefined;
    assert.deepEqual(
      (['opciones', 'revisar', 'listar', 'detalle', 'pausar', 'iniciar', 'reanudar', 'cancelar'] as const).map(m => `${m}:${permiso(m)}`),
      [
        'opciones:campana:leer',
        'revisar:campana:administrar',
        'listar:campana:leer',
        'detalle:campana:leer',
        'pausar:campana:administrar',
        'iniciar:campana:administrar',
        'reanudar:campana:administrar',
        'cancelar:campana:administrar',
      ],
    );
    assert.equal(Reflect.getMetadata(SOLO_LEE, ControladorCargaBase.prototype.revisar), true, 'revisar es un POST que no escribe');
  });
});

describe('revisar (no escribe nada, ni en el CRM ni en Chatwoot)', () => {
  it('resumen con el cruce de la foto de Chatwoot: chat abierto, con asesora, solo resueltos y nuevos', async () => {
    const e = await escenario();
    const [a, b, c, d] = [celular(), celular(), celular(), celular()];
    const foto: FotoChatwoot = {
      estado: () => ({ configurado: true, disponible: true, ultimaSincronizacion: null, version: 1, conversaciones: 3, bandejas: [], error: null, cuentaChatwoot: '1' }),
      filtroBandejas: () => null,
      nombreBandeja: (id: number) => `Línea ${id}`,
      todas: () =>
        [
          { bandejaId: 6, identidadHash: sellador.hash(a), estado: 'open', asignadaA: 7 },
          { bandejaId: 6, identidadHash: sellador.hash(b), estado: 'pending', asignadaA: null },
          { bandejaId: 6, identidadHash: sellador.hash(c), estado: 'resolved', asignadaA: null },
          { bandejaId: 4, identidadHash: sellador.hash(d), estado: 'open', asignadaA: 9 },
        ] as never,
    };
    const { casos } = montar({ foto });
    const contenido = `telefono;nombre;etiqueta;nota\n${nacional(a)};Ana;VIP;\n${nacional(b)};Bea;;Llamar\n${nacional(c)};Cata;Clientes 2024;\n${nacional(d)};Dora;;\n123;Mal;;\n${nacional(a)};Ana otra vez;;`;
    const r = await casos.revisar(e.contexto, { contenido, bandeja: '6' });
    assert.equal(r.lista.validas, 4);
    assert.equal(r.lista.invalidas.total, 1);
    assert.equal(r.lista.duplicadas.total, 1);
    assert.equal(r.lista.nuevos, 4);
    assert.deepEqual(r.chatwoot, { conDato: true, conChatAbierto: 2, conAsesora: 1, soloResueltos: 1, sinChat: 1 });
    assert.equal(r.chatsNuevos, 2, 'con «abiertas», 2 chats llegarían a las asesoras');
    assert.deepEqual(r.etiquetas, ['clientes-2024', 'vip']);
    assert.equal(r.conNota, 1);
    assert.equal(cw.peticiones.length, 0, 'revisar no llama a Chatwoot');
    assert.equal((await pg.query(`SELECT count(*)::int AS n FROM leads WHERE cuenta_id = $1`, [e.cuentaId])).rows[0]!['n' as never], 0);
    assert.equal(casos.opcionesDeCarga().lineas.map(l => `${l.bandeja}:${l.nombre}:${l.porDefecto}`).join(','), '6:Línea 6:true,4:Línea 4:false');
  });

  it('sin la foto de Chatwoot, «ya en Chatwoot» no se sabe (null), no se inventa', async () => {
    const e = await escenario();
    const { casos } = montar();
    const r = await casos.revisar(e.contexto, { contenido: `telefono\n${nacional(celular())}` });
    assert.equal(r.chatwoot.conDato, false);
    assert.equal(r.chatsNuevos, null);
  });
});

describe('cargar: modo «cerradas» (por defecto)', () => {
  it('crea contacto y chat en la línea, la nota privada con la marca, las etiquetas; nunca un mensaje público; el chat abierto de una asesora no cambia', async () => {
    const e = await escenario();
    const { casos, reloj } = montar();
    const nuevo = celular();
    const sinChat = celular();
    const conAsesora = celular();
    const resuelto = celular();
    cw.sembrar(sinChat);
    const abierta = cw.sembrar(conAsesora, { bandeja: 6, status: 'open', assignee_id: 7, labels: ['agendar-asesoria'] }).conversacion!;
    const vieja = cw.sembrar(resuelto, { bandeja: 6, status: 'resolved' }).conversacion!;
    const contenido = `telefono;nombre;etiqueta;nota\n${nacional(nuevo)};Ana Pérez;VIP;Prefiere la tarde\n${nacional(sinChat)};Bea;;\n${nacional(conAsesora)};Cata;;\n${nacional(resuelto)};Dora;;`;
    const carga = await casos.iniciar(e.contexto, { nombre: 'Temporada Alta noviembre', contenido, bandeja: '6', campana: { nombre: 'Temporada Alta', texto: TEXTO, fecha: '2026-11-18' } });
    assert.equal(carga.estado, 'en_curso');
    assert.equal(carga.modo, 'cerradas');
    assert.equal(carga.etiqueta, 'base-temporada-alta-noviembre');
    assert.equal(carga.cifras.total, 4);
    assert.equal(carga.cifras.leadsCreados, 4);
    // Los leads, antes de tocar Chatwoot: origen «otro» y la base en la campaña de atribución.
    const leads = await pg.query<{ utm_origen: string; utm_campana: string }>(`SELECT utm_origen, utm_campana FROM leads WHERE cuenta_id = $1`, [e.cuentaId]);
    assert.deepEqual([...new Set(leads.rows.map(l => `${l.utm_origen}|${l.utm_campana}`))], ['otro|Base: Temporada Alta noviembre']);
    assert.equal(cw.peticiones.length, 0, 'iniciar no llama a Chatwoot: lo hace el trabajo');

    await correr(casos, reloj, carga.id);
    const fin = await casos.detalle(e.contexto, carga.id);
    assert.equal(fin.estado, 'terminada');
    assert.deepEqual(
      { hechas: fin.cifras.hechas, fallidas: fin.cifras.fallidas, contactos: fin.cifras.contactosCreados, creados: fin.cifras.chatsCreados, existentes: fin.cifras.chatsExistentes, notas: fin.cifras.notas },
      { hechas: 4, fallidas: 0, contactos: 1, creados: 3, existentes: 1, notas: 4 },
    );
    assert.equal(cw.publicos().length, 0, 'ningún mensaje público: nada sale por WhatsApp');
    assert.equal(cw.contactos.filter(c => c.phone_number === nuevo)[0]!.name, 'Ana Pérez');

    // El nuevo: chat creado en la 6, «pending» (bandeja con bot), sin persona asignada, con el source_id = cifras del teléfono.
    const contactoNuevo = cw.contactos.find(c => c.phone_number === nuevo)!;
    const chatNuevo = cw.conversaciones.find(c => c.contact_id === contactoNuevo.id)!;
    assert.equal(chatNuevo.inbox_id, 6);
    assert.equal(chatNuevo.status, 'pending');
    assert.equal(chatNuevo.assignee_id, null);
    assert.equal(chatNuevo.source_id, nuevo.slice(1));
    assert.deepEqual(chatNuevo.labels.sort(), ['base-temporada-alta-noviembre', 'vip']);
    const notas = notasDe(chatNuevo.id);
    assert.equal(notas.length, 2, 'la de campaña y la de la fila');
    assert.equal(notas[0]!.content, `${MARCA_NOTA_CAMPANA} (Temporada Alta, 2026-11-18): ${TEXTO}`);
    assert.equal(notas[0]!.sender_id, ID_ENVIO, 'la firma el usuario técnico de envío');
    assert.equal(notas[1]!.content, '📝 Nota de la base «Temporada Alta noviembre»: Prefiere la tarde');
    assert.ok(!tieneMarcaCampana(notas[1]!.content), 'la nota de la fila no lleva la marca: la IA no la lee');

    // La de la asesora: misma conversación, mismo estado y misma asesora; solo nota y etiqueta sumada.
    assert.equal(abierta.status, 'open');
    assert.equal(abierta.assignee_id, 7);
    assert.deepEqual(abierta.labels.sort(), ['agendar-asesoria', 'base-temporada-alta-noviembre']);
    assert.equal(notasDe(abierta.id).length, 1);
    assert.ok(!cw.peticiones.some(p => p.ruta.endsWith(`/conversations/${abierta.id}/toggle_status`) || p.ruta.endsWith(`/conversations/${abierta.id}/assignments`)));

    // La resuelta no se reabre: se crea otra (la respuesta caería en una nueva) y la vieja queda igual.
    assert.equal(vieja.status, 'resolved');
    assert.equal(notasDe(vieja.id).length, 0);
    assert.equal(cw.conversaciones.filter(c => c.contact_id === vieja.contact_id).length, 2);

    // Lo cifrado se borra al terminar cada fila; queda el hash.
    const filas = await pg.query<{ telefono_cifrado: string | null; nombre_cifrado: string | null; nota_cifrada: string | null; telefono_hash: string }>(
      `SELECT telefono_cifrado, nombre_cifrado, nota_cifrada, telefono_hash FROM cargas_base_filas WHERE carga_id = $1`,
      [carga.id],
    );
    assert.ok(filas.rows.every(f => f.telefono_cifrado === null && f.nombre_cifrado === null && f.nota_cifrada === null && f.telefono_hash.startsWith('h-')));
    // La auditoría, solo cifras.
    const auditoria = await pg.query<{ accion: string; despues: unknown }>(`SELECT accion, despues FROM auditoria WHERE recurso = 'carga_base' AND recurso_id = $1 ORDER BY ocurrido_en`, [carga.id]);
    assert.deepEqual(auditoria.rows.map(a => a.accion), ['carga_base_iniciada', 'carga_base_terminada']);
    const texto = JSON.stringify(auditoria.rows);
    for (const t of [nuevo, nacional(nuevo), 'Ana', 'Prefiere', 'plan']) assert.ok(!texto.includes(t), `la auditoría no lleva «${t}»`);
  });

  it('idempotente: subir la misma lista otra vez no duplica contactos, chats ni notas', async () => {
    const e = await escenario();
    const { casos, reloj } = montar();
    const [a, b] = [celular(), celular()];
    const contenido = `telefono;nombre\n${nacional(a)};Ana\n${nacional(b)};Bea`;
    const campana = { nombre: 'Temporada Alta', texto: TEXTO, fecha: '2026-11-18' };
    const primera = await casos.iniciar(e.contexto, { nombre: 'Temporada Alta', contenido, campana });
    await correr(casos, reloj, primera.id);
    const antes = { contactos: cw.contactos.length, chats: cw.conversaciones.length, mensajes: cw.mensajes.length };
    // Otro día (la fecha de la nota cambiaría), la misma lista y el mismo texto.
    reloj.ahora = new Date(LUNES.getTime() + 86_400_000);
    const segunda = await casos.iniciar(e.contexto, { nombre: 'Temporada Alta', contenido, campana: { nombre: 'Temporada Alta', texto: TEXTO } });
    await correr(casos, reloj, segunda.id);
    assert.deepEqual({ contactos: cw.contactos.length, chats: cw.conversaciones.length, mensajes: cw.mensajes.length }, antes);
    const fin = await casos.detalle(e.contexto, segunda.id);
    assert.deepEqual({ creados: fin.cifras.chatsCreados, existentes: fin.cifras.chatsExistentes, notas: fin.cifras.notas, repetidas: fin.cifras.notasRepetidas, leads: fin.cifras.leadsCreados }, { creados: 0, existentes: 2, notas: 0, repetidas: 2, leads: 0 });
  });

  it('una carga a la vez por cuenta, y apagada no arranca', async () => {
    const e = await escenario();
    const { casos } = montar();
    const contenido = `telefono\n${nacional(celular())}`;
    const c = await casos.iniciar(e.contexto, { nombre: 'Una', contenido });
    await assert.rejects(casos.iniciar(e.contexto, { nombre: 'Otra', contenido }), ErrorConflicto);
    await casos.cancelar(e.contexto, c.id);
    const apagada = montar({ entorno: { CRM_CARGA_BASE: 'apagado' } }).casos;
    await assert.rejects(apagada.iniciar(e.contexto, { nombre: 'Tres', contenido }), ErrorReglaNegocio);
  });
});

describe('cargar: modo «abiertas para las asesoras»', () => {
  it('en la línea con bot: la crea, la abre con el administrador técnico (no queda asignada al usuario técnico) y la pasa al equipo', async () => {
    const e = await escenario();
    const { casos, reloj } = montar();
    const [nuevo, conAsesora] = [celular(), celular()];
    const abierta = cw.sembrar(conAsesora, { bandeja: 6, status: 'pending' }).conversacion!;
    const carga = await casos.iniciar(e.contexto, { nombre: 'Clientes 2024', contenido: `telefono\n${nacional(nuevo)}\n${nacional(conAsesora)}`, modo: 'abiertas' });
    await correr(casos, reloj, carga.id);
    const contacto = cw.contactos.find(c => c.phone_number === nuevo)!;
    const chat = cw.conversaciones.find(c => c.contact_id === contacto.id)!;
    assert.equal(chat.status, 'open');
    assert.equal(chat.team_id, 3, 'el equipo de la línea 6 (CRM_CARGA_BASE_EQUIPOS)');
    assert.equal(chat.assignee_id, null, 'el usuario técnico no queda como asesora');
    const abrir = cw.peticiones.filter(p => p.ruta.endsWith(`/conversations/${chat.id}/toggle_status`));
    assert.deepEqual(abrir.map(p => p.token), [TOKEN_ADMIN]);
    assert.equal(abierta.status, 'pending', 'la que ya existía no cambia de estado');
    assert.equal(notasDe(chat.id).length, 0, 'sin texto de campaña, sin nota');
  });

  it('en la línea sin bot: la crea abierta y con su equipo, sin abrirla aparte', async () => {
    const e = await escenario();
    const { casos, reloj } = montar();
    const nuevo = celular();
    const carga = await casos.iniciar(e.contexto, { nombre: 'Línea A', contenido: `telefono\n${nacional(nuevo)}`, modo: 'abiertas', bandeja: '4' });
    await correr(casos, reloj, carga.id);
    const chat = cw.conversaciones.find(c => c.contact_id === cw.contactos.find(x => x.phone_number === nuevo)!.id)!;
    assert.deepEqual({ estado: chat.status, bandeja: chat.inbox_id, equipo: chat.team_id }, { estado: 'open', bandeja: 4, equipo: 2 });
    assert.ok(!cw.peticiones.some(p => p.ruta.endsWith('/toggle_status')));
  });

  it('«cerradas» en la línea sin bot: pospuesta hasta que responda (no resuelta, no abierta)', async () => {
    const e = await escenario();
    const { casos, reloj } = montar();
    const nuevo = celular();
    const carga = await casos.iniciar(e.contexto, { nombre: 'Línea A cerradas', contenido: `telefono\n${nacional(nuevo)}`, bandeja: '4' });
    await correr(casos, reloj, carga.id);
    const chat = cw.conversaciones.find(c => c.contact_id === cw.contactos.find(x => x.phone_number === nuevo)!.id)!;
    assert.equal(chat.status, 'snoozed');
  });
});

describe('Chatwoot saturado, caídas y dos réplicas', () => {
  it('429: la carga espera (Retry-After o 15 s…), no pierde ni repite nada, y sigue sola', async () => {
    const e = await escenario();
    const { casos, reloj } = montar();
    const telefonos = [celular(), celular(), celular()];
    const carga = await casos.iniciar(e.contexto, { nombre: 'Saturada', contenido: ['telefono', ...telefonos.map(nacional)].join('\n'), campana: { texto: TEXTO } });
    cw.saturar = 1;
    const r = await casos.avanzar(carga.id);
    assert.equal(r.saturada, true);
    assert.equal(r.esperaMs, 15_000, 'Retry-After 7 s, pero la espera mínima es 15 s');
    const espera = (await casos.detalle(e.contexto, carga.id)).espera ?? '';
    assert.match(espera, /Chatwoot pidió esperar/);
    // Antes de que pase la espera no hace nada (tampoco la otra réplica: está en la base).
    const llamadas = cw.peticiones.length;
    assert.equal((await casos.avanzar(carga.id)).procesadas, 0);
    assert.equal(cw.peticiones.length, llamadas);
    reloj.ahora = new Date(reloj.ahora.getTime() + 15_001);
    await correr(casos, reloj, carga.id);
    assert.equal(cw.contactos.length, 3);
    assert.equal(cw.conversaciones.length, 3);
    assert.equal(cw.mensajes.filter(m => m.private).length, 3);
  });

  it('se cae justo tras crear la nota (500): al retomar la encuentra y no la repite', async () => {
    const e = await escenario();
    const { casos, reloj } = montar();
    const tel = celular();
    const carga = await casos.iniciar(e.contexto, { nombre: 'Caída', contenido: `telefono\n${nacional(tel)}`, campana: { texto: TEXTO } });
    cw.fallarTrasGuardarNota = true;
    const r = await casos.avanzar(carga.id);
    assert.equal(r.saturada, true, 'un 5xx es esperar, como un 429');
    // Otro proceso (otra réplica, tras un reinicio) la retoma.
    const otra = montar();
    otra.reloj.ahora = new Date(reloj.ahora.getTime() + 60_000);
    await correr(otra.casos, otra.reloj, carga.id);
    assert.equal(cw.conversaciones.length, 1);
    assert.equal(cw.mensajes.length, 1, 'una sola nota');
    assert.equal((await casos.detalle(e.contexto, carga.id)).cifras.notasRepetidas, 1);
  });

  it('dos réplicas a la vez: cada carga la recorre una, sin duplicados', async () => {
    const e = await escenario();
    const a = montar();
    const b = montar();
    const telefonos = Array.from({ length: 12 }, () => celular());
    const carga = await a.casos.iniciar(e.contexto, { nombre: 'Dos réplicas', contenido: ['telefono', ...telefonos.map(nacional)].join('\n'), campana: { texto: TEXTO } });
    const t1 = new TrabajoCargaBase(a.db as never, { modoProceso: 'api' }, a.casos);
    const t2 = new TrabajoCargaBase(b.db as never, { modoProceso: 'api' }, b.casos);
    for (let i = 0; i < 10; i += 1) {
      await Promise.all([t1.vuelta(() => LUNES), t2.vuelta(() => LUNES)]);
      if ((await a.casos.detalle(e.contexto, carga.id)).estado === 'terminada') break;
    }
    assert.equal((await a.casos.detalle(e.contexto, carga.id)).estado, 'terminada');
    assert.equal(cw.contactos.length, 12);
    assert.equal(cw.conversaciones.length, 12);
    assert.equal(cw.mensajes.length, 12);
  });

  it('401/403 (el usuario técnico no es miembro de la bandeja) la pausa con el motivo; reanudar sigue', async () => {
    const e = await escenario();
    const { casos, reloj } = montar();
    const http = new ChatwootCargaBaseHttp({ chatwoot: { url: cw.url, token: TOKEN_ADMIN, cuentaId: '1', inboxId: null, equipoRecepcionId: null, tokenEnvio: 'token-vencido' } as never });
    const rota = new CasosCargaBase(baseConTransaccion(pg) as never, new Auditor(baseConTransaccion(pg) as never), cifrador, sellador, http, { config: configuracionCargaBase(entorno()), ahora: () => reloj.ahora, dormir: async () => undefined });
    const carga = await casos.iniciar(e.contexto, { nombre: 'Sin permiso', contenido: `telefono\n${nacional(celular())}` });
    await rota.avanzar(carga.id);
    const pausada = await casos.detalle(e.contexto, carga.id);
    assert.equal(pausada.estado, 'pausada');
    assert.match(pausada.espera ?? '', /no deja escribir al CRM en esa línea/);
    await casos.reanudar(e.contexto, carga.id);
    await correr(casos, reloj, carga.id);
    assert.equal((await casos.detalle(e.contexto, carga.id)).cifras.hechas, 1);
  });
});

describe('medición local contra el Chatwoot falso', () => {
  it('filas por minuto al ritmo máximo configurable (300/min, 8 a la vez, 15 ms por llamada)', async t => {
    const e = await escenario();
    const { casos } = montar({ entorno: { CRM_CARGA_BASE_POR_MINUTO: '300', CRM_CARGA_BASE_EN_PARALELO: '8' }, dormirReal: true });
    cw.latenciaMs = 15;
    const telefonos = Array.from({ length: 60 }, () => celular());
    const carga = await casos.iniciar(e.contexto, { nombre: 'Medición', contenido: ['telefono;nombre', ...telefonos.map(x => `${nacional(x)};Persona`)].join('\n'), campana: { texto: TEXTO } });
    const inicio = Date.now();
    while ((await casos.avanzar(carga.id)).terminada === false) {
      /* una vuelta tras otra, como el trabajo */
    }
    const minutos = (Date.now() - inicio) / 60_000;
    const porMinuto = telefonos.length / minutos;
    const llamadas = cw.peticiones.length;
    t.diagnostic(`medición: ${telefonos.length} filas en ${(minutos * 60).toFixed(1)} s → ${porMinuto.toFixed(0)} filas/min; ${llamadas} llamadas (${(llamadas / telefonos.length).toFixed(2)} por fila) → ${(llamadas / minutos).toFixed(0)} llamadas/min`);
    assert.equal(cw.mensajes.filter(m => m.private).length, 60);
    assert.equal(cw.publicos().length, 0);
    assert.ok(porMinuto > 200 && porMinuto <= 330, `el ritmo manda (${porMinuto.toFixed(0)}/min)`);
  });
});

void randomUUID;
