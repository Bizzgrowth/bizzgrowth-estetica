import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { ACCIONES_RESERVADAS, MATRIZ_ROLES, MODULOS, ROLES_NEGOCIO } from '../../contratos/src/index';
import { asegurarFichaProfesional } from '../src/modulos/agenda/ficha-profesional';
import { CasosCalendario } from '../src/modulos/agenda/casos-calendario';
import { CasosProfesionalesAgenda } from '../src/modulos/agenda/casos-profesionales-agenda';
import { consultarProfesionalesIa } from '../src/modulos/modulo-ia/profesionales-ia';
import { CasosProtocolos, codigoDesdeNombre } from '../src/modulos/protocolos/casos-protocolos';
import { sembrarProtocolos } from '../src/modulos/protocolos/sembrar-protocolos';
import { CODIGO_SEGUIMIENTO_GENERAL } from '../src/modulos/protocolos/protocolos-semilla';
import { Auditor } from '../src/nucleo/auditor';
import {
  auditoriaDe,
  baseConTransaccion,
  cifradorTransparente,
  contextoDe,
  crearCitaDirecta,
  crearCuenta,
  crearCliente,
  crearServicio,
  crearUsuario,
} from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, hasta, migracionesDelMigrador } from './apoyo-pglite';

/**
 * un solo módulo «Agenda»; todos los profesionales con el rol en la agenda (la 153 y la ficha que
 * nace al dar el rol); y en «Seguimiento», crear y borrar protocolos. Datos inventados.
 */

describe('un solo módulo «Agenda»', () => {
  it('«Agenda de la IA» y sus reglas ya no son módulos: son acciones de la Agenda con los mismos roles de antes', () => {
    const rutas = MODULOS.map(m => m.ruta);
    assert.ok(!rutas.includes('/panel/agenda-ia'));
    assert.ok(!rutas.includes('/panel/agenda-ia/reglas'));
    assert.equal(ACCIONES_RESERVADAS['agenda-ia:ver'], 'cita:leer');
    assert.equal(ACCIONES_RESERVADAS['agenda-ia:administrar'], 'cita:leer');
    // Nadie ve «Lo que agenda la IA» sin ver la Agenda: la pestaña vive dentro del módulo.
    for (const rol of ROLES_NEGOCIO) {
      if ('agenda-ia:ver' in MATRIZ_ROLES[rol] || 'agenda-ia:administrar' in MATRIZ_ROLES[rol]) assert.ok('cita:leer' in MATRIZ_ROLES[rol], rol);
    }
  });
});

describe('los profesionales con el rol salen en la agenda', () => {
  let pg: PGlite;
  before(async () => {
    pg = await baseNueva();
  });
  after(async () => {
    await pg?.close();
  });




});

describe('Seguimiento: crear y borrar protocolos', () => {
  let pg: PGlite;
  let cuentaId: string;
  let casos: CasosProtocolos;
  let ctx: ReturnType<typeof contextoDe>;
  let servicioId: string;

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    cuentaId = await crearCuenta(pg);
    servicioId = await crearServicio(pg, cuentaId, 'Servicio B');
    await sembrarProtocolos(comoBaseDatos(pg) as never, cuentaId);
    const base = baseConTransaccion(pg);
    casos = new CasosProtocolos(base as never, cifradorTransparente as never, new Auditor(base as never));
    ctx = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Gestión inventada', ['ADMIN']));
  });
  after(async () => {
    await pg?.close();
  });

  const cuerpo = (nombre: string) => ({
    nombre,
    descripcion: '',
    servicioId,
    confirmadoPorNegocio: true,
    hitos: [
      { nombre: 'Control', tipo: 'control', diasDesdeServicio: 15, ventanaDias: 2, pideFoto: false, guiaMensaje: '', escalarA: 'profesional' },
      { nombre: '¿Cómo sigues?', tipo: 'seguimiento', diasDesdeServicio: 1, ventanaDias: 0, pideFoto: true, guiaMensaje: '', escalarA: 'auxiliar' },
    ],
  });

  it('el código sale del nombre, sin tildes ni signos, y cabe en 40', () => {
    assert.equal(codigoDesdeNombre('Servicio B (cara)'), 'negocio_servicio_b_cara');
    assert.equal(codigoDesdeNombre('¡¡¡'), 'negocio_protocolo');
    assert.ok(codigoDesdeNombre('x'.repeat(120)).length <= 40);
  });

  it('crear: versión 1, pasos ordenados por día, código propio sin chocar y en la auditoría', async () => {
    const uno = await casos.crear(ctx, cuerpo('Servicio B'));
    assert.equal(uno.version, 1);
    assert.equal(uno.codigo, 'negocio_servicio_b');
    assert.equal(uno.servicioNombre, 'Servicio B');
    assert.deepEqual(uno.hitos.map(h => h.diasDesdeServicio), [1, 15]);
    const dos = await casos.crear(ctx, cuerpo('Servicio B'));
    assert.equal(dos.codigo, 'negocio_servicio_b_2');
    assert.equal((await auditoriaDe(pg, 'protocolo_creado')).length, 2);
    await assert.rejects(() => casos.crear(ctx, { ...cuerpo('Sin pasos'), hitos: [] }), /Revisa el protocolo/);
  });

  it('borrar: deja de estar en la lista, queda en la auditoría; el general de los días 1 a 3 no se borra', async () => {
    const creado = await casos.crear(ctx, cuerpo('Para borrar'));
    assert.deepEqual(await casos.borrar(ctx, creado.id), { borrado: true });
    const lista = await casos.listar(ctx);
    assert.ok(!lista.items.some(p => p.id === creado.id));
    assert.equal((await auditoriaDe(pg, 'protocolo_borrado')).length, 1);
    const general = lista.items.find(p => p.codigo === CODIGO_SEGUIMIENTO_GENERAL);
    assert.ok(general, 'la semilla trae el general');
    await assert.rejects(() => casos.borrar(ctx, general.id), /no se borra/);
    await assert.rejects(() => casos.borrar(ctx, creado.id), /No encontramos/);
  });
});

describe('profesionales sin usuario del CRM («Agenda › Horario de los profesionales»)', () => {
  let pg: PGlite;
  let cuentaId: string;
  let casos: CasosProfesionalesAgenda;
  let calendario: CasosCalendario;
  let gestion: ReturnType<typeof contextoDe>;

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    cuentaId = await crearCuenta(pg);
    const base = baseConTransaccion(pg);
    casos = new CasosProfesionalesAgenda(base as never, new Auditor(base as never));
    calendario = new CasosCalendario(base as never, new Auditor(base as never), cifradorTransparente as never);
    gestion = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Gestión inventada', ['ADMIN']));
  });
  after(async () => {
    await pg?.close();
  });

  const hoy = new Date().toISOString().slice(0, 10);
  const nombresEnAgenda = async (ctx: ReturnType<typeof contextoDe>) =>
    (await calendario.calendario(ctx, { desde: hoy, hasta: hoy })).profesionales.map(e => e.nombre);
  const nombresDeLaIa = async () => (await consultarProfesionalesIa(comoBaseDatos(pg) as never, cuentaId)).map(e => e.nombre);

  it('se agrega con solo el nombre (sin usuario) y sale en la agenda, sin horario, y para la IA', async () => {
    const creado = await casos.crear(gestion, { nombre: '  Profesional   Inventada  Tres ', color: '#b7791f' });
    assert.equal(creado.nombre, 'Profesional Inventada Tres');
    assert.equal(creado.usuarioId, null);
    assert.equal(creado.colorElegido, '#B7791F');
    assert.equal(creado.color, '#B7791F');
    assert.equal(creado.tieneHorario, false);
    assert.ok((await nombresEnAgenda(gestion)).includes('Profesional Inventada Tres'));
    assert.ok((await nombresDeLaIa()).includes('Profesional Inventada Tres'));
    await assert.rejects(() => casos.crear(gestion, { nombre: 'X' }), /Revisa el profesional/);
    await assert.rejects(() => casos.crear(gestion, { nombre: 'Profesional Color Raro', color: '#123456' }), /Revisa el profesional/);
  });

  it('el vínculo con un usuario es opcional, del negocio y de una sola ficha; con él, el Profesional ve solo la suya', async () => {
    const usuario = await crearUsuario(pg, cuentaId, 'Dr. Con Usuario', ['PROFESIONAL']);
    assert.ok((await casos.listar(gestion)).usuariosLibres.some(u => u.id === usuario));
    const uno = await casos.crear(gestion, { nombre: 'Dr. Con Usuario', usuarioId: usuario });
    assert.equal(uno.usuarioId, usuario);
    await assert.rejects(() => casos.crear(gestion, { nombre: 'Otra ficha', usuarioId: usuario }), /ya está vinculada/);
    const ajeno = await crearUsuario(pg, await crearCuenta(pg), 'De otro negocio');
    await assert.rejects(() => casos.crear(gestion, { nombre: 'Ajeno', usuarioId: ajeno }), /Revisa el usuario/);
    const comoEl = contextoDe(cuentaId, usuario);
    assert.deepEqual(await nombresEnAgenda(comoEl), ['Dr. Con Usuario']);
    // Quien solo ve lo suyo no administra a los demás (la API responde 403).
    assert.equal((await casos.listar(comoEl)).puedeGestionar, false);
    await assert.rejects(() => casos.crear(comoEl, { nombre: 'Profesional No Debe' }), /Solo quien ve la agenda de todos/);
    // La asesora (Agenda con ámbito «propios») ve a todos en la agenda, pero tampoco administra la lista.
    const asesora = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Asesora Inventada Agenda', ['ASESOR']));
    assert.ok((await casos.listar(asesora)).items.length > 1);
    assert.equal((await casos.listar(asesora)).puedeGestionar, false);
    await assert.rejects(() => casos.crear(asesora, { nombre: 'Profesional Tampoco' }), /Solo quien ve la agenda de todos/);
    await assert.rejects(() => casos.editar(asesora, uno.id, { nombre: 'Otro nombre' }), /Solo quien ve la agenda de todos/);
    // Desvincular deja la ficha sin usuario.
    assert.equal((await casos.editar(gestion, uno.id, { usuarioId: null })).usuarioId, null);
  });

  it('desactivar lo saca de la agenda y de la IA sin perder nada; reactivar lo devuelve', async () => {
    const e = await casos.crear(gestion, { nombre: 'Profesional Se Desactiva' });
    assert.equal((await casos.editar(gestion, e.id, { activo: false })).activo, false);
    assert.ok(!(await nombresEnAgenda(gestion)).includes('Profesional Se Desactiva'));
    assert.ok(!(await nombresDeLaIa()).includes('Profesional Se Desactiva'));
    assert.ok((await casos.listar(gestion)).items.some(x => x.id === e.id && !x.activo), 'sigue en la lista, desactivado');
    await casos.editar(gestion, e.id, { activo: true });
    assert.ok((await nombresEnAgenda(gestion)).includes('Profesional Se Desactiva'));
    assert.equal((await auditoriaDe(pg, 'profesional_desactivado')).length, 1);
  });

  it('borrar solo sin citas; con citas pide desactivar', async () => {
    const sinCitas = await casos.crear(gestion, { nombre: 'Profesional Sin Citas' });
    assert.deepEqual(await casos.borrar(gestion, sinCitas.id), { borrado: true });
    assert.ok(!(await casos.listar(gestion)).items.some(x => x.id === sinCitas.id));
    const conCitas = await casos.crear(gestion, { nombre: 'Profesional Con Citas' });
    const clienteId = await crearCliente(pg, cuentaId);
    await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: conCitas.id, inicio: new Date(Date.now() + 86_400_000).toISOString() });
    await assert.rejects(() => casos.borrar(gestion, conCitas.id), /desactívalo/);
  });
});
