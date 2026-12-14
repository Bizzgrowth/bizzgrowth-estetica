import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { type INestApplication, type LoggerService, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import {
  ETIQUETAS_RESERVADAS_DISPARADOR,
  FRESCURA_MENSAJE_MS,
  MATRIZ_ROLES,
  PERMISO_PIPELINE,
  ROLES_NEGOCIO,
  coincideMensaje,
  esRolSoloLectura,
  palabrasEnTexto,
  validarEntradaDisparador,
  type CodigoRolNegocio,
  type PipelineVista,
} from '../../contratos/src/index';
import { CasosDisparadores } from '../src/modulos/pipeline-asesoras/casos-disparadores';
import { CasosPipelineAsesoras } from '../src/modulos/pipeline-asesoras/casos-pipeline-asesoras';
import { ControladorDisparadores } from '../src/modulos/pipeline-asesoras/controlador-disparadores';
import { cumpleCondicion, disparosPorMensajes, type ConversacionCondicion, type DisparadorMotor } from '../src/modulos/pipeline-asesoras/disparadores';
import { CONTROLADORES_PIPELINE_ASESORAS, PROVEEDORES_PIPELINE_ASESORAS } from '../src/modulos/pipeline-asesoras/index';
import { MotorDisparadores } from '../src/modulos/pipeline-asesoras/motor-disparadores';
import type { PersonaPipeline } from '../src/modulos/pipeline-asesoras/persona-de-conversacion';
import { Auditor } from '../src/nucleo/auditor';
import type { Contexto } from '../src/nucleo/contexto';
import { PERMISO, SOLO_LEE } from '../src/nucleo/decoradores';
import { ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearLead, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * (lista única fila 17): disparadores por mensaje o por condición, contra PostgreSQL real (PGlite).
 *
 * Lo que se fija:
 * - las reglas puras: palabras completas sin mayúsculas ni tildes, «alguna» o «todas», líneas, `activoDesde`, frescura,
 *   «una vez», sin respuesta en N horas, temperatura y origen; la validación (etiquetas reservadas, lo que no aplica);
 * - los casos: crear, probar con un texto (no guarda nada), editar (reactivar mira desde ahora), borrar; un equipo que
 *   asigna solo se rechaza; sin `pipeline:administrar`, prohibido;
 * - el motor con dobles (ninguna prueba sale a la red): apagado no encola y omite lo pendiente; un mensaje dispara una
 *   vez; etiqueta, nota PRIVADA, equipo (omitido si ya lo tiene una persona) y mover de etapa; nunca un mensaje público;
 * - permisos iguales en el panel y en la API: por HTTP con la guardia real, 403 por rol exactamente donde el panel no
 *   enseña Automatizaciones.
 * Todo dato es inventado ([EJEMPLO]).
 */

const AHORA = Date.parse('2026-11-23T15:00:00Z');
const HORA = 3_600_000;

function disparador(o: Partial<DisparadorMotor> = {}): DisparadorMotor {
  return {
    id: randomUUID(),
    cuentaId: 'c',
    nombre: 'Prueba [EJEMPLO]',
    condicion: 'mensaje',
    palabras: ['precio'],
    modoPalabras: 'alguna',
    lineas: [],
    horas: null,
    temperatura: null,
    origen: null,
    unaVez: true,
    accion: 'nota',
    activoDesde: AHORA - 10 * HORA,
    ...o,
  };
}

function conversacion(o: Partial<ConversacionCondicion> = {}): ConversacionCondicion {
  return {
    id: 10,
    bandejaId: 4,
    estado: 'open',
    creadaEn: AHORA - 5 * HORA,
    ultimaActividad: AHORA - HORA,
    ultimoEntrante: AHORA - 4 * HORA,
    ultimoNegocio: AHORA - 3 * HORA,
    anuncio: false,
    lead: null,
    ...o,
  };
}

describe('reglas puras', () => {
  it('palabras completas, sin mayúsculas ni tildes; frases; «todas» exige todas', () => {
    assert.deepEqual(palabrasEnTexto('¿Cuál es el PRECIO de la asesoría?', ['precio', 'asesoria']), ['precio', 'asesoria']);
    assert.deepEqual(palabrasEnTexto('preciosa el negocio', ['precio']), [], 'una palabra dentro de otra no cuenta');
    assert.deepEqual(palabrasEnTexto('quiero más información por favor', ['mas informacion']), ['mas informacion']);
    assert.equal(coincideMensaje('el precio', { palabras: ['precio', 'cita'], modoPalabras: 'todas' }), null);
    assert.deepEqual(coincideMensaje('el precio de la cita', { palabras: ['precio', 'cita'], modoPalabras: 'todas' }), ['precio', 'cita']);
  });

  it('mensajes: solo su línea, desde que está activo, frescos y una vez por conversación', () => {
    const d = disparador({ lineas: [4] });
    const lectura = (bandejaId: number, mensajes: { id: number; en: number; texto: string }[]) => ({ conversacionId: 10, bandejaId, mensajes });
    assert.equal(disparosPorMensajes([d], lectura(7, [{ id: 1, en: AHORA, texto: 'precio' }]), AHORA).length, 0, 'otra línea');
    assert.equal(disparosPorMensajes([d], lectura(4, [{ id: 1, en: AHORA - 11 * HORA, texto: 'precio' }]), AHORA).length, 0, 'antes de activarlo');
    const viejo = disparador({ activoDesde: 0 });
    assert.equal(disparosPorMensajes([viejo], lectura(4, [{ id: 1, en: AHORA - FRESCURA_MENSAJE_MS - 1, texto: 'precio' }]), AHORA).length, 0, 'demasiado viejo');
    const dos = disparosPorMensajes([d], lectura(4, [{ id: 2, en: AHORA, texto: 'precio' }, { id: 3, en: AHORA, texto: 'otro precio' }]), AHORA);
    assert.deepEqual(dos.map(x => [x.clave, x.detalle]), [['una', 'palabra: precio']]);
    const cada = disparosPorMensajes([disparador({ unaVez: false })], lectura(4, [{ id: 2, en: AHORA, texto: 'precio' }, { id: 3, en: AHORA, texto: 'precio' }]), AHORA);
    assert.deepEqual(cada.map(x => x.clave), ['m:2', 'm:3']);
    // El detalle nunca lleva el texto del cliente.
    assert.ok(!JSON.stringify(dos).includes('otro'));
  });

  it('sin respuesta: el último mensaje es del negocio, posterior a activarlo, y pasaron las horas', () => {
    const d = disparador({ condicion: 'sin_respuesta', palabras: [], horas: 2, unaVez: false });
    assert.deepEqual(cumpleCondicion(d, conversacion(), AHORA), { clave: `s:${AHORA - 3 * HORA}`, detalle: 'sin respuesta 2 h' });
    assert.equal(cumpleCondicion({ ...d, horas: 4 }, conversacion(), AHORA), null, 'aún no pasan las horas');
    assert.equal(cumpleCondicion(d, conversacion({ ultimoEntrante: AHORA - HORA }), AHORA), null, 'el cliente ya respondió');
    assert.equal(cumpleCondicion(d, conversacion({ estado: 'resolved' }), AHORA), null, 'resuelta');
    assert.equal(cumpleCondicion({ ...d, activoDesde: AHORA - 2 * HORA }, conversacion(), AHORA), null, 'lo de antes de activarlo no cuenta');
    assert.equal(cumpleCondicion({ ...d, lineas: [9] }, conversacion(), AHORA), null, 'otra línea');
    assert.equal(cumpleCondicion({ ...d, unaVez: true }, conversacion(), AHORA)?.clave, 'una');
  });

  it('temperatura y origen: una vez; origen solo para conversaciones nuevas', () => {
    const t = disparador({ condicion: 'temperatura', palabras: [], temperatura: 'caliente' });
    assert.equal(cumpleCondicion(t, conversacion({ lead: { nivel: 'caliente', canal: 'whatsapp' } }), AHORA)?.clave, 'una');
    assert.equal(cumpleCondicion(t, conversacion({ lead: { nivel: 'tibio', canal: 'whatsapp' } }), AHORA), null);
    assert.equal(cumpleCondicion(t, conversacion({ lead: null }), AHORA), null);
    const o = disparador({ condicion: 'origen', palabras: [], origen: 'instagram' });
    assert.ok(cumpleCondicion(o, conversacion({ lead: { nivel: null, canal: 'instagram' } }), AHORA));
    assert.equal(cumpleCondicion(o, conversacion({ lead: { nivel: null, canal: 'instagram' }, creadaEn: AHORA - 11 * HORA }), AHORA), null, 'ya existía');
    const anuncio = disparador({ condicion: 'origen', palabras: [], origen: 'anuncio' });
    assert.ok(cumpleCondicion(anuncio, conversacion({ anuncio: true }), AHORA));
    assert.equal(cumpleCondicion(anuncio, conversacion({ anuncio: false }), AHORA), null);
  });

  it('validación: cada condición y acción con lo suyo; las etiquetas reservadas no se ponen', () => {
    const base = { nombre: 'Precio [EJEMPLO]', condicion: 'mensaje', palabras: ['Precio', 'precio', 'Asesoría'], accion: 'nota', nota: 'Pregunta el precio.' };
    const ok = validarEntradaDisparador(base);
    assert.deepEqual(ok.valor?.palabras, ['precio', 'asesoria']);
    assert.equal(ok.valor?.unaVez, true);
    for (const etiqueta of Object.keys(ETIQUETAS_RESERVADAS_DISPARADOR)) {
      const r = validarEntradaDisparador({ ...base, accion: 'etiqueta', nota: undefined, etiqueta });
      assert.equal(r.valor, null, etiqueta);
      assert.match(r.detalles[0]!.mensaje, /no se pone con un disparador/);
    }
    assert.equal(validarEntradaDisparador({ ...base, accion: 'etiqueta', nota: undefined, etiqueta: 'base-noviembre' }).valor, null);
    assert.ok(validarEntradaDisparador({ ...base, accion: 'etiqueta', nota: undefined, etiqueta: 'pregunto-precio' }).valor);
    assert.equal(validarEntradaDisparador({ ...base, horas: 3 }).valor, null, 'horas no aplica a mensaje');
    assert.equal(validarEntradaDisparador({ ...base, palabras: [] }).valor, null);
    assert.equal(validarEntradaDisparador({ nombre: 'x', condicion: 'sin_respuesta', horas: 0, accion: 'nota', nota: 'n' }).valor, null);
    assert.equal(validarEntradaDisparador({ nombre: 'x', condicion: 'sin_respuesta', horas: 169, accion: 'nota', nota: 'n' }).valor, null);
    assert.equal(validarEntradaDisparador({ nombre: 'x', condicion: 'temperatura', temperatura: 'caliente', unaVez: false, accion: 'nota', nota: 'n' }).valor?.unaVez, true, 'temperatura siempre una vez');
    assert.equal(validarEntradaDisparador({ nombre: 'x', condicion: 'origen', origen: 'tiktok', accion: 'nota', nota: 'n' }).valor, null);
    assert.equal(validarEntradaDisparador({ ...base, etapaId: randomUUID() }).valor, null, 'etapa no aplica a nota');
  });
});

//****  Con base de datos  ****//

let pg: PGlite;
let cuentaId: string;
let admin: Contexto;
let asesora: Contexto;
const db = () => baseConTransaccion(pg);
const casosPipeline = () => new CasosPipelineAsesoras(db() as never, cifradorTransparente as never, new Auditor(db() as never), { resolver: async () => assert.fail('no se consulta Chatwoot') } as never);

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  admin = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Administración [EJEMPLO]', ['ADMIN']));
  asesora = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Asesora [EJEMPLO]', ['ASESOR']));
});

after(async () => {
  await pg?.close();
});

afterEach(async () => {
  await pg.query(`DELETE FROM disparador_ejecuciones`);
  await pg.query(`DELETE FROM disparadores`);
});

const EQUIPOS = [
  { id: 3, nombre: 'Asesoras [EJEMPLO]', asignaSolo: false },
  { id: 5, nombre: 'Rueda [EJEMPLO]', asignaSolo: true },
];
const lecturaDisponible = { estado: () => ({ disponible: true, bandejas: [{ id: 4, nombre: 'Línea B [EJEMPLO]' }, { id: 7, nombre: 'QR [EJEMPLO]' }] }) };
const casos = () => new CasosDisparadores(db() as never, new Auditor(db() as never), lecturaDisponible as never, { configurada: () => true, equipos: async () => EQUIPOS } as never);

async function pipelineCon(etapas: string[]): Promise<PipelineVista> {
  let p = await casosPipeline().crearPipeline(admin, { nombre: `Disparadores ${randomUUID().slice(0, 6)} [EJEMPLO]`, equipo: 'contact_center', tipoPersona: 'lead' });
  for (const e of etapas) p = await casosPipeline().crearEtapa(admin, p.id, { nombre: e });
  return p;
}

describe('casos (configurar, probar, registro)', () => {
  it('crea por mensaje y por condición; prueba un texto sin guardarlo', async () => {
    const nota = await casos().crear(admin, { nombre: 'Pregunta precio [EJEMPLO]', condicion: 'mensaje', palabras: ['precio'], lineas: [4], accion: 'nota', nota: 'Pregunta el precio.' });
    assert.equal(nota.activo, true);
    assert.deepEqual(nota.lineas, [4]);
    await casos().crear(admin, { nombre: 'Sin respuesta [EJEMPLO]', condicion: 'sin_respuesta', horas: 24, accion: 'etiqueta', etiqueta: 'seguimiento' });
    const prueba = await casos().probar(admin, { texto: '¿Qué PRECIO tiene?', lineaId: 4 });
    assert.deepEqual(prueba.coinciden.map(c => [c.nombre, c.palabras]), [['Pregunta precio [EJEMPLO]', ['precio']]]);
    assert.equal(prueba.probados, 1, 'solo los de mensaje');
    assert.equal((await casos().probar(admin, { texto: 'precio', lineaId: 7 })).coinciden.length, 0, 'otra línea');
    // El texto de prueba no queda en ninguna parte.
    const auditoria = await pg.query<{ t: string }>(`SELECT coalesce(string_agg(despues::text, ' '), '') AS t FROM auditoria WHERE recurso = 'disparador'`);
    assert.ok(!auditoria.rows[0]!.t.includes('Qué'));
    assert.equal((await pg.query(`SELECT 1 FROM disparador_ejecuciones`)).rows.length, 0);
    assert.equal((await casos().listar(admin)).length, 2);
  });

  it('mover: a una etapa de un pipeline activo; equipo: no uno que asigna solo; línea: una que lee el CRM', async () => {
    const p = await pipelineCon(['Interesada']);
    const mover = await casos().crear(admin, { nombre: 'Mover [EJEMPLO]', condicion: 'mensaje', palabras: ['agendar'], accion: 'mover_etapa', etapaId: p.etapas.at(-1)!.id });
    assert.equal(mover.etapaNombre, 'Interesada');
    const equipo = await casos().crear(admin, { nombre: 'Equipo [EJEMPLO]', condicion: 'temperatura', temperatura: 'caliente', accion: 'equipo', equipoId: 3 });
    assert.equal(equipo.equipoNombre, 'Asesoras [EJEMPLO]');
    await assert.rejects(casos().crear(admin, { nombre: 'Rueda [EJEMPLO]', condicion: 'temperatura', temperatura: 'caliente', accion: 'equipo', equipoId: 5 }), (e: Error) => e instanceof ErrorValidacion && /asigna solo/.test(e.message));
    await assert.rejects(casos().crear(admin, { nombre: 'Línea [EJEMPLO]', condicion: 'mensaje', palabras: ['hola'], lineas: [99], accion: 'nota', nota: 'n' }), ErrorValidacion);
    await assert.rejects(casos().crear(admin, { nombre: 'Meta [EJEMPLO]', condicion: 'mensaje', palabras: ['pague'], accion: 'etiqueta', etiqueta: 'cita-agendada' }), ErrorValidacion);
  });

  it('editar: nombre y activo; reactivar mira desde ahora; lo demás no se edita; borrar deja el registro', async () => {
    const d = await casos().crear(admin, { nombre: 'Uno [EJEMPLO]', condicion: 'mensaje', palabras: ['hola'], accion: 'nota', nota: 'n' });
    await pg.query(`UPDATE disparadores SET activo_desde = now() - interval '2 days' WHERE id = $1`, [d.id]);
    const apagado = await casos().editar(admin, d.id, { activo: false });
    assert.equal(apagado.activo, false);
    const encendido = await casos().editar(admin, d.id, { activo: true, nombre: 'Otro [EJEMPLO]' });
    assert.equal(encendido.nombre, 'Otro [EJEMPLO]');
    assert.ok(Date.parse(encendido.activoDesde) > Date.now() - 60_000, 'mira desde que se volvió a activar');
    await assert.rejects(casos().editar(admin, d.id, { palabras: ['otra'] }), (e: Error) => e instanceof ErrorValidacion && /no se cambia/.test(e.message));
    await pg.query(
      `INSERT INTO disparador_ejecuciones (id, cuenta_id, disparador_id, nombre, condicion, accion, detalle, chatwoot_conversacion_id, clave)
       VALUES ($1, $2, $3, 'Otro', 'mensaje', 'nota', 'palabra: hola', 10, 'una')`,
      [randomUUID(), cuentaId, d.id],
    );
    await casos().borrar(admin, d.id);
    const registro = await casos().registro(admin, undefined, undefined);
    assert.equal(registro.length, 1);
    assert.equal(registro[0]!.disparadorId, null);
  });

  it('sin pipeline:administrar, prohibido en todos los casos (también probar y el registro)', async () => {
    for (const intento of [
      () => casos().listar(asesora),
      () => casos().estado(asesora),
      () => casos().opciones(asesora),
      () => casos().crear(asesora, { nombre: 'x', condicion: 'mensaje', palabras: ['hola'], accion: 'nota', nota: 'n' }),
      () => casos().probar(asesora, { texto: 'hola' }),
      () => casos().registro(asesora, undefined, undefined),
    ]) {
      await assert.rejects(intento(), ErrorProhibido);
    }
  });
});

//****  El motor, con dobles  ****//

function motor(o: { asignadaA?: number | null; persona?: PersonaPipeline | null; conversaciones?: unknown[] } = {}) {
  const etiquetas: { conversacion: number; poner: readonly string[] }[] = [];
  const notas: { conversacion: number; texto: string }[] = [];
  const equipos: { conversacion: number; equipo: number }[] = [];
  const movidos: unknown[] = [];
  const oyentes: ((l: never) => void)[] = [];
  const lectura = {
    estado: () => ({ disponible: true }),
    todas: () => o.conversaciones ?? [],
    conversacion: () => ({ asignadaA: o.asignadaA ?? null }),
    alMensajesEntrantes: (f: (l: never) => void) => oyentes.push(f),
  };
  const chatwoot = {
    configurada: () => true,
    async cambiarEtiquetas(conversacion: number, _q: readonly string[], poner: readonly string[]) {
      etiquetas.push({ conversacion, poner });
    },
    equipos: async () => EQUIPOS,
    async asignarEquipo(conversacion: number, equipo: number) {
      equipos.push({ conversacion, equipo });
    },
  };
  // Solo existe la nota privada: el doble no tiene cómo mandar un mensaje público.
  const notasDoble = {
    async notaPrivada(conversacion: number, texto: string) {
      notas.push({ conversacion, texto });
      return 1;
    },
  };
  const personas = { resolver: async (_c: string, conversacion: unknown) => ({ conversacionId: Number(conversacion), persona: o.persona ?? null }) };
  const mover = {
    async moverPorDisparador(datos: unknown) {
      movidos.push(datos);
      return casosPipeline().moverPorDisparador(datos as never);
    },
  };
  const m = new MotorDisparadores(db() as never, { modoProceso: 'api' } as never, lectura as never, chatwoot as never, notasDoble as never, personas as never, mover as never);
  m.entorno = { CRM_DISPARADORES: 'encendido' };
  return { motor: m, etiquetas, notas, equipos, movidos, oyentes };
}

async function ejecuciones() {
  return (await pg.query<{ estado: string; clave: string; detalle: string; ultimo_error: string | null }>(`SELECT estado, clave, detalle, ultimo_error FROM disparador_ejecuciones ORDER BY creado_en, id`)).rows;
}

describe('el motor', () => {
  it('apagado: no encola nada y lo pendiente queda omitido', async () => {
    await casos().crear(admin, { nombre: 'Precio [EJEMPLO]', condicion: 'mensaje', palabras: ['precio'], accion: 'nota', nota: 'n' });
    const { motor: m, notas } = motor();
    m.entorno = {};
    assert.equal(await m.alLlegarMensajes({ conversacionId: 10, bandejaId: 4, mensajes: [{ id: 1, en: Date.now(), texto: 'precio', respondeA: null, respondeAExterno: null }] }), 0);
    m.entorno = { CRM_DISPARADORES: 'encendido' };
    await m.alLlegarMensajes({ conversacionId: 10, bandejaId: 4, mensajes: [{ id: 1, en: Date.now(), texto: 'precio', respondeA: null, respondeAExterno: null }] });
    m.entorno = { CRM_DISPARADORES: 'apagado' };
    const r = await m.ejecutar();
    assert.equal(r.estado, 'apagado');
    assert.equal(r.omitidas, 1);
    assert.deepEqual(notas, [], 'nada salió');
  });

  it('un mensaje con la palabra: nota PRIVADA, una vez aunque llegue repetido; el registro no lleva el texto', async () => {
    await casos().crear(admin, { nombre: 'Precio [EJEMPLO]', condicion: 'mensaje', palabras: ['precio'], accion: 'nota', nota: 'Pregunta el precio.' });
    const { motor: m, notas, oyentes } = motor();
    m.onModuleInit();
    m.onModuleDestroy();
    const lectura = { conversacionId: 21, bandejaId: 4, identidadHash: null, porTelefono: true, mensajes: [{ id: 5, en: Date.now(), texto: 'Hola, ¿cuál es el precio? [EJEMPLO]', respondeA: null, respondeAExterno: null }] };
    oyentes[0]!(lectura as never);
    oyentes[0]!(lectura as never);
    await m.alDia();
    const r = await m.ejecutar();
    assert.equal(r.hechas, 1);
    assert.deepEqual(notas, [{ conversacion: 21, texto: 'Disparador «Precio [EJEMPLO]»: Pregunta el precio.' }]);
    const filas = await ejecuciones();
    assert.deepEqual(filas.map(f => [f.estado, f.clave, f.detalle]), [['hecha', 'una', 'palabra: precio']]);
    assert.ok(!JSON.stringify(filas).includes('cuál'));
  });

  it('etiqueta; equipo omitido si ya la tiene una persona; disparador apagado antes de ejecutarse, omitido', async () => {
    await casos().crear(admin, { nombre: 'Etiqueta [EJEMPLO]', condicion: 'mensaje', palabras: ['promocion'], accion: 'etiqueta', etiqueta: 'interes-promocion' });
    const equipo = await casos().crear(admin, { nombre: 'Equipo [EJEMPLO]', condicion: 'mensaje', palabras: ['promocion'], accion: 'equipo', equipoId: 3 });
    const { motor: m, etiquetas, equipos } = motor({ asignadaA: 12 });
    await m.alLlegarMensajes({ conversacionId: 30, bandejaId: 7, mensajes: [{ id: 9, en: Date.now(), texto: 'Promocion', respondeA: null, respondeAExterno: null }] });
    await m.ejecutar();
    assert.deepEqual(etiquetas, [{ conversacion: 30, poner: ['interes-promocion'] }]);
    assert.deepEqual(equipos, []);
    assert.match((await ejecuciones()).find(f => f.estado === 'omitida')!.ultimo_error!, /ya la tiene una persona/);

    await pg.query(`DELETE FROM disparador_ejecuciones`);
    const libre = motor({ asignadaA: null });
    await libre.motor.alLlegarMensajes({ conversacionId: 31, bandejaId: 7, mensajes: [{ id: 10, en: Date.now(), texto: 'promocion', respondeA: null, respondeAExterno: null }] });
    await casos().editar(admin, equipo.id, { activo: false });
    await libre.motor.ejecutar();
    assert.deepEqual(libre.equipos, []);
    assert.match((await ejecuciones()).find(f => f.estado === 'omitida')!.ultimo_error!, /se apagó o se borró/);
  });

  it('pasa a un equipo sin asignación automática', async () => {
    await casos().crear(admin, { nombre: 'Equipo [EJEMPLO]', condicion: 'mensaje', palabras: ['promocion'], accion: 'equipo', equipoId: 3 });
    const { motor: m, equipos } = motor({ asignadaA: null });
    await m.alLlegarMensajes({ conversacionId: 32, bandejaId: 4, mensajes: [{ id: 11, en: Date.now(), texto: 'promocion', respondeA: null, respondeAExterno: null }] });
    await m.ejecutar();
    assert.deepEqual(equipos, [{ conversacion: 32, equipo: 3 }]);
  });

  it('mover de etapa: la persona de la conversación va a la etapa; sin ficha, omitida', async () => {
    const p = await pipelineCon(['Nuevo', 'Quiere agendar']);
    const destino = p.etapas.find(e => e.nombre === 'Quiere agendar')!.id;
    await casos().crear(admin, { nombre: 'Agendar [EJEMPLO]', condicion: 'mensaje', palabras: ['agendar'], accion: 'mover_etapa', etapaId: destino });
    const leadId = await crearLead(pg, cuentaId);
    const conFicha = motor({ persona: { tipo: 'lead', id: leadId } });
    await conFicha.motor.alLlegarMensajes({ conversacionId: 40, bandejaId: 4, mensajes: [{ id: 12, en: Date.now(), texto: 'quiero agendar', respondeA: null, respondeAExterno: null }] });
    await conFicha.motor.ejecutar();
    const pos = await pg.query<{ etapa_id: string }>(`SELECT etapa_id FROM pipeline_posiciones WHERE lead_id = $1`, [leadId]);
    assert.equal(pos.rows[0]?.etapa_id, destino);
    const audit = await pg.query<{ despues: { disparador?: string } }>(`SELECT despues FROM auditoria WHERE accion = 'pipeline_persona_movida' AND recurso_id = $1`, [leadId]);
    assert.ok(audit.rows[0]?.despues.disparador, 'la auditoría dice qué disparador');

    const sinFicha = motor({ persona: null });
    await sinFicha.motor.alLlegarMensajes({ conversacionId: 41, bandejaId: 4, mensajes: [{ id: 13, en: Date.now(), texto: 'agendar', respondeA: null, respondeAExterno: null }] });
    await sinFicha.motor.ejecutar();
    assert.match((await ejecuciones()).find(f => f.estado === 'omitida')!.ultimo_error!, /no tiene ficha/);
  });

  it('condición: sin respuesta en N horas, encolada una vez por espera', async () => {
    const d = await casos().crear(admin, { nombre: 'Sin respuesta [EJEMPLO]', condicion: 'sin_respuesta', horas: 2, unaVez: false, accion: 'etiqueta', etiqueta: 'sin-contestar' });
    await pg.query(`UPDATE disparadores SET activo_desde = now() - interval '1 day' WHERE id = $1`, [d.id]);
    const ahora = Date.now();
    const conv = { id: 50, bandejaId: 4, estado: 'open', creadaEn: ahora - 10 * HORA, ultimaActividad: ahora - 3 * HORA, ultimoEntrante: ahora - 4 * HORA, ultimoNegocio: ahora - 3 * HORA, ficha: null, identidadHash: null, anuncio: null };
    const { motor: m, etiquetas } = motor({ conversaciones: [conv] });
    await m.ejecutar();
    await m.ejecutar();
    assert.deepEqual(etiquetas, [{ conversacion: 50, poner: ['sin-contestar'] }]);
    assert.equal((await ejecuciones()).length, 1);
  });
});

//****  Permisos iguales en el panel y en la API  ****//

describe('permisos: 403 por rol exactamente donde el panel no enseña Automatizaciones', () => {
  const RAIZ = join(__dirname, '..', '..');
  const leerPanel = (ruta: string) => readFileSync(join(RAIZ, 'frontend-crm', 'src', 'app', ruta), 'utf8');
  const deja = (rol: CodigoRolNegocio, escribe: boolean) => MATRIZ_ROLES[rol]['pipeline:administrar'] !== undefined && (!escribe || !esRolSoloLectura(rol));
  const personas = new Map<CodigoRolNegocio, string>();
  let app: INestApplication;
  let base = '';
  const llamadas: string[] = [];
  const anota = (nombre: string) => async () => {
    llamadas.push(nombre);
    return { ok: nombre };
  };
  const ID = '00000000-0000-4000-8000-000000000001';
  const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined };

  before(async () => {
    for (const rol of ROLES_NEGOCIO) personas.set(rol, await crearUsuario(pg, cuentaId, `${rol} [EJEMPLO]`, [rol]));
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token.split(':')[0], rol: token.split(':')[1] }) } as never, comoBaseDatos(pg) as never);
    @Module({
      controllers: [ControladorDisparadores],
      providers: [
        {
          provide: CasosDisparadores,
          useValue: { estado: anota('estado'), opciones: anota('opciones'), registro: anota('registro'), listar: anota('listar'), crear: anota('crear'), probar: anota('probar'), editar: anota('editar'), borrar: anota('borrar') },
        },
        { provide: APP_GUARD, useValue: guardia },
      ],
    })
    class ModuloPrueba {}
    app = await NestFactory.create(ModuloPrueba, { logger: silencio });
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new FiltroErrores());
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });

  after(async () => {
    await app?.close();
  });

  it('cada ruta pide pipeline:administrar; probar es un POST que solo lee; están registradas', () => {
    for (const metodo of ['estado', 'opciones', 'registro', 'listar', 'crear', 'probar', 'editar', 'borrar']) {
      const manejador = (ControladorDisparadores.prototype as unknown as Record<string, object>)[metodo]!;
      assert.equal(Reflect.getMetadata(PERMISO, manejador), PERMISO_PIPELINE.administrar, metodo);
    }
    assert.equal(Reflect.getMetadata(SOLO_LEE, (ControladorDisparadores.prototype as unknown as Record<string, object>)['probar']!), true);
    assert.ok((CONTROLADORES_PIPELINE_ASESORAS as readonly unknown[]).includes(ControladorDisparadores));
    assert.ok((PROVEEDORES_PIPELINE_ASESORAS as readonly unknown[]).includes(MotorDisparadores));
    // El panel: Automatizaciones solo con `puedeEscribir(sesion, pipeline:administrar)`, y dentro, los disparadores.
    assert.match(leerPanel('paginas/pipeline-asesoras/pipeline-asesoras.component.ts'), /puedeConfigurar = puedeEscribir\(this\.sesion, PERMISO_PIPELINE\.administrar\)/);
    assert.match(leerPanel('paginas/pipeline-asesoras/pipeline-asesoras.component.ts'), /if \(!this\.puedeConfigurar\) return 'tablero'/);
    assert.match(leerPanel('paginas/pipeline-asesoras/configuracion/automatizaciones.component.html'), /<app-disparadores-pipeline/);
    assert.match(leerPanel('paginas/pipeline-asesoras/configuracion/disparadores.component.ts'), /puedeConfigurar = puedeEscribir\(this\.sesion, PERMISO_PIPELINE\.administrar\)/);
  });

  /** [método, ruta, caso, ¿escribe para la guardia?]. */
  const RUTAS: ['GET' | 'POST' | 'PATCH' | 'DELETE', string, string, boolean][] = [
    ['GET', 'pipeline-asesoras/disparadores/estado', 'estado', false],
    ['GET', 'pipeline-asesoras/disparadores/opciones', 'opciones', false],
    ['GET', 'pipeline-asesoras/disparadores/registro', 'registro', false],
    ['GET', 'pipeline-asesoras/disparadores', 'listar', false],
    ['POST', 'pipeline-asesoras/disparadores', 'crear', true],
    ['POST', 'pipeline-asesoras/disparadores/probar', 'probar', false],
    ['PATCH', `pipeline-asesoras/disparadores/${ID}`, 'editar', true],
    ['DELETE', `pipeline-asesoras/disparadores/${ID}`, 'borrar', true],
  ];

  for (const rol of ROLES_NEGOCIO) {
    it(`${rol}: cada ruta pasa si y solo si el panel la enseña`, async () => {
      for (const [metodo, ruta, caso, escribe] of RUTAS) {
        llamadas.length = 0;
        const r = await fetch(`${base}/api/${ruta}`, {
          method: metodo,
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${personas.get(rol)!}:user`, 'X-Cuenta-Id': cuentaId },
          ...(metodo === 'POST' || metodo === 'PATCH' ? { body: '{}' } : {}),
        });
        await r.text();
        if (deja(rol, escribe)) {
          assert.equal(r.status, metodo === 'POST' ? 201 : 200, `${rol} ${metodo} ${ruta}`);
          assert.deepEqual(llamadas, [caso], `${rol} ${ruta}`);
        } else {
          assert.equal(r.status, 403, `${rol} ${metodo} ${ruta}`);
          assert.deepEqual(llamadas, [], `${rol} ${ruta}: no llega al caso de uso`);
        }
      }
    });
  }
});
