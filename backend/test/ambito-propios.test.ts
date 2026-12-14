import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { CasosAgenda } from '../src/modulos/agenda/casos-agenda';
import { CasosCalendario } from '../src/modulos/agenda/casos-calendario';
import { CasosConfirmaciones } from '../src/modulos/agenda/casos-confirmaciones';
import { CasosAsesoraLead } from '../src/modulos/crm/asesora-del-lead';
import { CasosConversaciones } from '../src/modulos/crm/casos-conversaciones';
import { CasosCrm } from '../src/modulos/crm/casos-crm';
import { CasosTareasContacto } from '../src/modulos/crm/casos-tareas-contacto';
import { CasosIdentidad } from '../src/modulos/identidad/casos-identidad';
import { CasosMetricasDashboard } from '../src/modulos/metricas-dashboard/casos-metricas-dashboard';
import { CasosProtocolos } from '../src/modulos/protocolos/casos-protocolos';
import { sembrarProtocolos } from '../src/modulos/protocolos/sembrar-protocolos';
import { CasosScoring } from '../src/modulos/scoring/casos-scoring';
import { Auditor } from '../src/nucleo/auditor';
import { SelladorBusqueda } from '../src/nucleo/cifrador';
import type { Contexto } from '../src/nucleo/contexto';
import { ErrorNoEncontrado, ErrorProhibido } from '../src/nucleo/errores-http';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCitaDirecta, crearCuenta, crearProfesional, crearLead, crearCliente, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * el ámbito «propios» de la matriz (`MATRIZ_ROLES`) se cumple en leads, clientes, citas y lo que
 * cuelga de ellos (gestiones, tareas, conversaciones, contadores). Un asesor y un profesional sobre lo suyo y lo
 * ajeno: la lista filtra, el contador cuenta solo lo propio, y leer o escribir lo ajeno es 404 (no 403: no se confirma
 * que existe). La regla única está en `src/nucleo/ambito-propios.ts`. PostgreSQL real (PGlite con el migrador); datos
 * inventados.
 */

let pg: PGlite;
const sellador = new SelladorBusqueda({ hmacClave: randomBytes(32) } as never);

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

const db = () => baseConTransaccion(pg);
const auditor = () => new Auditor(db() as never);
const crm = () => new CasosCrm(db() as never, cifradorTransparente as never, sellador, auditor());
const agenda = () => new CasosAgenda(db() as never, auditor(), cifradorTransparente as never);
const calendario = () => new CasosCalendario(db() as never, auditor(), cifradorTransparente as never);
const sinEnvios = { nombre: 'sin-envios', disponible: async () => true, enviar: async () => assert.fail('no envía mensajes') };
const confirmaciones = () => new CasosConfirmaciones(db() as never, cifradorTransparente as never, auditor(), sinEnvios as never);
const tareas = () => new CasosTareasContacto(db() as never, cifradorTransparente as never, auditor());
const asesoraLead = () => new CasosAsesoraLead(db() as never, auditor());
const sinChatwoot = { estado: () => ({ configurado: false }), todas: () => [] };
const conversaciones = () => new CasosConversaciones(db() as never, cifradorTransparente as never, auditor(), sinChatwoot as never);
const routingFalso = { reenrutarCuenta: async () => ({ enrutados: 0, sinRouting: 0 }) };
const scoring = () => new CasosScoring(db() as never, cifradorTransparente as never, auditor(), { todas: () => [], alCambiar: () => undefined } as never, routingFalso as never);
const dashboard = () => new CasosMetricasDashboard(comoBaseDatos(pg) as never, scoring());
const protocolos = () => new CasosProtocolos(db() as never, cifradorTransparente as never, auditor());
const identidad = () => new CasosIdentidad(db() as never, { hash: async (t: string) => t } as never, {} as never, auditor(), {} as never);

/** AAAA-MM-DD del negocio. */
const diaBogota = (instante: Date) => instante.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });

async function conRol(cuentaId: string, usuarioId: string, rol: string): Promise<void> {
  await pg.query(`INSERT INTO usuario_roles (usuario_id, rol_id) SELECT $1, id FROM roles WHERE codigo = $2`, [usuarioId, rol]);
}

async function asignar(leadId: string, usuarioId: string | null): Promise<void> {
  await pg.query(`UPDATE leads SET asignado_a = $2 WHERE id = $1`, [leadId, usuarioId]);
}

/**
 * Un negocio con dos asesores, un profesional con su agenda, otro profesional y una auxiliar.
 * - Leads: uno de A, uno de B y uno sin asesora.
 * - Clientes: la de A (llegó por un lead suyo), la de B (ídem), la del profesional (tiene cita en su agenda) y otra.
 * - Citas: la de A (la agendó A, de su cliente, con el otro profesional), la del profesional y la otra.
 */
async function negocio() {
  const cuentaId = await crearCuenta(pg);
  const adminId = await crearUsuario(pg, cuentaId, 'Gestión [EJEMPLO]', ['ADMIN']);
  const asesorA = await crearUsuario(pg, cuentaId, 'Asesor A [EJEMPLO]', ['ASESOR']);
  const asesorB = await crearUsuario(pg, cuentaId, 'Asesor B [EJEMPLO]', ['ASESOR']);
  const auxiliar = await crearUsuario(pg, cuentaId, 'Auxiliar [EJEMPLO]', ['AUXILIAR']);
  const profesional = await crearProfesional(pg, cuentaId, 'Profesional Propia [EJEMPLO]');
  const profesionalUsuario = (await pg.query<{ usuario_id: string }>(`SELECT usuario_id::text FROM profesionales WHERE id = $1`, [profesional])).rows[0]!.usuario_id;
  await conRol(cuentaId, profesionalUsuario, 'PROFESIONAL');
  const otroProfesional = await crearProfesional(pg, cuentaId, 'Profesional Otra [EJEMPLO]');

  const leadA = await crearLead(pg, cuentaId);
  const leadB = await crearLead(pg, cuentaId);
  const leadLibre = await crearLead(pg, cuentaId);
  await asignar(leadA, asesorA);
  await asignar(leadB, asesorB);

  const clienteA = await crearCliente(pg, cuentaId, { nombres: 'Cliente A', documento: '1000000001' });
  const clienteB = await crearCliente(pg, cuentaId, { nombres: 'Cliente B', documento: '1000000002' });
  const clienteEsp = await crearCliente(pg, cuentaId, { nombres: 'Cliente Esp', documento: '1000000003' });
  const clienteOtro = await crearCliente(pg, cuentaId, { nombres: 'Cliente Otro', documento: '1000000004' });
  await pg.query(`UPDATE clientes SET telefono_hash = $2 WHERE id = $1`, [clienteB, sellador.hash('+573005550002')]);
  await asignar(await crearLead(pg, cuentaId, clienteA), asesorA);
  await asignar(await crearLead(pg, cuentaId, clienteB), asesorB);

  const inicio = new Date(Date.now() + 2 * 86_400_000);
  inicio.setUTCHours(15, 0, 0, 0);
  const cita = (clienteId: string, profesionalId: string, creadaPor: string | null, minutos: number) =>
    crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId, creadaPor, inicio: new Date(inicio.getTime() + minutos * 60_000).toISOString() });
  const citaA = await cita(clienteA, otroProfesional, asesorA, 0);
  const citaEsp = await cita(clienteEsp, profesional, adminId, 60);
  const citaOtro = await cita(clienteOtro, otroProfesional, adminId, 120);

  return {
    cuentaId,
    dia: diaBogota(inicio),
    ctx: {
      admin: contextoDe(cuentaId, adminId),
      a: contextoDe(cuentaId, asesorA),
      b: contextoDe(cuentaId, asesorB),
      profesional: contextoDe(cuentaId, profesionalUsuario),
      auxiliar: contextoDe(cuentaId, auxiliar),
    },
    ids: { asesorA, asesorB, otroProfesional },
    leads: { a: leadA, b: leadB, libre: leadLibre },
    clientes: { a: clienteA, b: clienteB, esp: clienteEsp, otro: clienteOtro },
    citas: { a: citaA, esp: citaEsp, otro: citaOtro },
  };
}

const ids = (items: readonly { id: string }[]) => new Set(items.map(i => i.id));
const notasDe = async (leadId: string) => (await pg.query<{ notas: string | null }>(`SELECT notas FROM leads WHERE id = $1`, [leadId])).rows[0]!.notas;

describe('� Leads con ámbito «propios»', () => {
  it('la lista trae sus leads y los sin asesora; Gestión, todos', async () => {
    const c = await negocio();
    const deA = ids((await crm().listarLeads(c.ctx.a, 50)).items);
    assert.ok(deA.has(c.leads.a) && deA.has(c.leads.libre), 'el suyo y el sin asesora');
    assert.ok(!deA.has(c.leads.b), 'nunca el de otra asesora');
    const todos = ids((await crm().listarLeads(c.ctx.admin, 50)).items);
    assert.ok(todos.has(c.leads.a) && todos.has(c.leads.b) && todos.has(c.leads.libre));
  });

  it('el lead de otra asesora es 404 en ficha, edición, gestiones, conversaciones, paso a cliente y asignación, y no se escribe', async () => {
    const c = await negocio();
    const ajeno = c.leads.b;
    await assert.rejects(crm().datosEdicionLead(c.ctx.a, ajeno), ErrorNoEncontrado);
    await assert.rejects(crm().datosFichaLead(c.ctx.a, ajeno), ErrorNoEncontrado);
    await assert.rejects(crm().editarLead(c.ctx.a, ajeno, { notas: 'Escrito por otra asesora' }), ErrorNoEncontrado);
    assert.equal(await notasDe(ajeno), null, 'la escritura no ocurrió');
    await assert.rejects(crm().listarInteracciones(c.ctx.a, 'lead', ajeno), ErrorNoEncontrado);
    await assert.rejects(crm().registrarInteraccion(c.ctx.a, 'lead', ajeno, { tipo: 'llamada_saliente', resultado: 'contesto' }), ErrorNoEncontrado);
    await assert.rejects(crm().verPasoACliente(c.ctx.a, ajeno), ErrorNoEncontrado);
    await assert.rejects(crm().pasarACliente(c.ctx.a, ajeno), ErrorNoEncontrado);
    await assert.rejects(conversaciones().dePersona(c.ctx.a, 'lead', ajeno), ErrorNoEncontrado);
    await assert.rejects(asesoraLead().asignar(c.ctx.a, ajeno, { usuarioId: c.ids.asesorA }), ErrorNoEncontrado);
    await assert.rejects(scoring().marcarPrimeraRespuesta(c.ctx.a, ajeno), ErrorNoEncontrado);

    // El suyo sí, y Gestión cualquiera.
    await crm().editarLead(c.ctx.a, c.leads.a, { notas: 'Llamar el jueves' });
    assert.equal(await notasDe(c.leads.a), 'Llamar el jueves');
    await crm().editarLead(c.ctx.admin, ajeno, { notas: 'Revisado' });
    assert.equal(await notasDe(ajeno), 'Revisado');
  });

  it('el tablero por temperatura cuenta solo lo que ve', async () => {
    const c = await negocio();
    const total = (k: Awaited<ReturnType<CasosScoring['kanban']>>) => k.columnas!.caliente.total + k.columnas!.tibio.total + k.columnas!.frio.total;
    const deA = await scoring().kanban(c.ctx.a);
    const tarjetas = new Set([...deA.caliente, ...deA.tibio, ...deA.frio].map(t => t.leadId));
    assert.ok(!tarjetas.has(c.leads.b));
    assert.equal(total(deA), tarjetas.size);
    assert.ok(total(await scoring().kanban(c.ctx.admin)) > total(deA));
  });
});

describe('� Tareas de contacto y «Para hoy»', () => {
  it('las tareas de un lead ajeno no se ven ni se cambian (404); la de otra persona en un lead sin asesora, 403', async () => {
    const c = await negocio();
    const hoy = diaBogota(new Date());
    const deB = await tareas().crear(c.ctx.b, 'lead', c.leads.b, { titulo: 'Llamar al cliente', fecha: hoy });
    await assert.rejects(tareas().deLaPersona(c.ctx.a, 'lead', c.leads.b), ErrorNoEncontrado);
    await assert.rejects(tareas().crear(c.ctx.a, 'lead', c.leads.b, { titulo: 'Tarea ajena', fecha: hoy }), ErrorNoEncontrado);
    await assert.rejects(tareas().cambiar(c.ctx.a, 'lead', c.leads.b, deB.id, { estado: 'cancelada' }), ErrorNoEncontrado);
    await assert.rejects(tareas().cambiar(c.ctx.a, 'lead', c.leads.b, deB.id, { responsableId: c.ids.asesorA }), ErrorNoEncontrado);
    const fila = (await pg.query<{ estado: string; responsable_id: string }>(`SELECT estado, responsable_id::text FROM tareas_contacto WHERE id = $1`, [deB.id])).rows[0]!;
    assert.deepEqual(fila, { estado: 'pendiente', responsable_id: c.ids.asesorB }, 'la tarea sigue igual');

    const libre = await tareas().crear(c.ctx.a, 'lead', c.leads.libre, { titulo: 'Volver a escribir', fecha: hoy });
    await assert.rejects(tareas().cambiar(c.ctx.b, 'lead', c.leads.libre, libre.id, { estado: 'cancelada' }), ErrorProhibido);
    await tareas().cambiar(c.ctx.a, 'lead', c.leads.libre, libre.id, { estado: 'hecha' });

    const paraHoyA = await tareas().paraHoy(c.ctx.a, 'todas');
    const deHoy = new Set([...paraHoyA.vencidas, ...paraHoyA.deHoy].map(t => t.id));
    assert.ok(!deHoy.has(deB.id), '«Para hoy» no trae las de un lead ajeno');
    assert.equal(paraHoyA.alcance, 'mias');
    const deGestion = await tareas().paraHoy(c.ctx.admin, 'todas');
    assert.ok([...deGestion.vencidas, ...deGestion.deHoy].some(t => t.id === deB.id));
  });
});

describe('� Clientes con ámbito «propios»', () => {
  it('lista, búsqueda y ficha: el asesor y el profesional ven solo las suyas; lo ajeno es 404 al leer y al escribir', async () => {
    const c = await negocio();
    assert.deepEqual(ids((await crm().listarClientes(c.ctx.a, undefined, 50)).items), new Set([c.clientes.a]));
    assert.deepEqual(ids((await crm().listarClientes(c.ctx.profesional, undefined, 50)).items), new Set([c.clientes.esp]));
    assert.equal((await crm().listarClientes(c.ctx.admin, undefined, 50)).items.length, 4);
    assert.deepEqual((await crm().listarClientes(c.ctx.a, '3005550002', 50)).items, [], 'la búsqueda por celular no trae a una ajena');
    assert.equal((await crm().listarClientes(c.ctx.admin, '3005550002', 50)).items.length, 1);
    assert.deepEqual((await crm().listarClientes(c.ctx.a, 'Cliente', 50)).items.map(p => p.id), [c.clientes.a], 'ni la búsqueda por nombre');

    for (const ctx of [c.ctx.a, c.ctx.profesional]) {
      await assert.rejects(crm().obtenerCliente(ctx, c.clientes.b), ErrorNoEncontrado);
      await assert.rejects(crm().actualizarCliente(ctx, c.clientes.b, { notasComerciales: 'Escrito sin ser suya' }), ErrorNoEncontrado);
      await assert.rejects(crm().listarInteracciones(ctx, 'cliente', c.clientes.b), ErrorNoEncontrado);
      await assert.rejects(tareas().deLaPersona(ctx, 'cliente', c.clientes.b), ErrorNoEncontrado);
      await assert.rejects(conversaciones().dePersona(ctx, 'cliente', c.clientes.b), ErrorNoEncontrado);
    }
    const notas = (await pg.query<{ notas_comerciales: string | null }>(`SELECT notas_comerciales FROM clientes WHERE id = $1`, [c.clientes.b])).rows[0]!;
    assert.equal(notas.notas_comerciales, null, 'la escritura no ocurrió');

    assert.equal((await crm().obtenerCliente(c.ctx.a, c.clientes.a)).id, c.clientes.a);
    assert.equal((await crm().obtenerCliente(c.ctx.profesional, c.clientes.esp)).id, c.clientes.esp);
    await crm().actualizarCliente(c.ctx.profesional, c.clientes.esp, { notasComerciales: 'Prefiere la tarde' });
  });

  it('la auxiliar, con la agenda y las órdenes de todas, encuentra a cualquier cliente, pero solo edita las suyas', async () => {
    const c = await negocio();
    assert.equal((await crm().listarClientes(c.ctx.auxiliar, undefined, 50)).items.length, 4);
    assert.equal((await crm().obtenerCliente(c.ctx.auxiliar, c.clientes.b)).id, c.clientes.b);
    await assert.rejects(crm().actualizarCliente(c.ctx.auxiliar, c.clientes.b, { notasComerciales: 'x' }), ErrorNoEncontrado);
    await assert.rejects(crm().listarInteracciones(c.ctx.auxiliar, 'cliente', c.clientes.b), ErrorNoEncontrado);
  });

  it('Seguimiento ve a las mismos clientes que Clientes: a quien ve allí le inicia un protocolo; a la ajena, 404', async () => {
    const c = await negocio();
    await sembrarProtocolos(db() as never, c.cuentaId);
    const protocoloId = (await pg.query<{ id: string }>(`SELECT id FROM protocolos WHERE cuenta_id = $1 AND activo ORDER BY codigo LIMIT 1`, [c.cuentaId])).rows[0]!.id;
    const todas = Object.values(c.clientes);
    const esperado = new Map([
      [c.ctx.auxiliar, new Set(todas)],
      [c.ctx.a, new Set([c.clientes.a])],
      [c.ctx.profesional, new Set([c.clientes.esp])],
    ]);
    for (const [ctx, suyas] of esperado) {
      const enClientes = ids((await crm().listarClientes(ctx, undefined, 50)).items);
      assert.deepEqual(enClientes, suyas);
      for (const clienteId of todas) {
        const intento = protocolos().instanciar(ctx, { protocoloId, clienteId });
        if (enClientes.has(clienteId)) assert.ok((await intento).tareas > 0, `${ctx.actor.id} inicia el de ${clienteId}`);
        else await assert.rejects(intento, ErrorNoEncontrado, `${ctx.actor.id} no ve a ${clienteId}`);
      }
    }
  });

  it('el cliente que crea un asesor es suya: la ve, la lista, la edita y cuenta; otra asesora no', async () => {
    const c = await negocio();
    const creada = await crm().crearCliente(c.ctx.a, { nombres: 'Nueva', primerApellido: 'Creada', telefono: '+573005550101', canalOrigen: 'local' });
    const fila = (await pg.query<{ creado_por: string | null }>(`SELECT creado_por::text FROM clientes WHERE id = $1`, [creada.id])).rows[0]!;
    assert.equal(fila.creado_por, c.ids.asesorA, 'queda quién la creó');

    assert.equal((await crm().obtenerCliente(c.ctx.a, creada.id)).id, creada.id);
    assert.ok(ids((await crm().listarClientes(c.ctx.a, undefined, 50)).items).has(creada.id), 'en su lista');
    assert.deepEqual((await crm().listarClientes(c.ctx.a, 'Creada', 50)).items.map(p => p.id), [creada.id], 'y en su búsqueda');
    await crm().actualizarCliente(c.ctx.a, creada.id, { notasComerciales: 'Prefiere la mañana' });
    assert.equal((await dashboard().metricas(c.ctx.a, '7')).clientes?.total, 2, 'el contador la cuenta');

    await assert.rejects(crm().obtenerCliente(c.ctx.b, creada.id), ErrorNoEncontrado);
    await assert.rejects(crm().actualizarCliente(c.ctx.b, creada.id, { notasComerciales: 'Escrito sin ser suya' }), ErrorNoEncontrado);
    assert.ok(!ids((await crm().listarClientes(c.ctx.b, undefined, 50)).items).has(creada.id), 'no en la lista de otra asesora');
    const notas = (await pg.query<{ notas_comerciales: string | null }>(`SELECT notas_comerciales FROM clientes WHERE id = $1`, [creada.id])).rows[0]!;
    assert.equal(notas.notas_comerciales, 'Prefiere la mañana');
  });

  it('el profesional que crea un cliente también la tiene como suya', async () => {
    const c = await negocio();
    const creada = await crm().crearCliente(c.ctx.profesional, { nombres: 'De el profesional', primerApellido: 'Creada', telefono: '+573005550102', canalOrigen: 'local' });
    assert.equal((await crm().obtenerCliente(c.ctx.profesional, creada.id)).id, creada.id);
    assert.ok(ids((await crm().listarClientes(c.ctx.profesional, undefined, 50)).items).has(creada.id));
    await assert.rejects(crm().obtenerCliente(c.ctx.a, creada.id), ErrorNoEncontrado);
  });

  it('eliminar a quien la creó deja al cliente, sin autor', async () => {
    const c = await negocio();
    const asesoraC = await crearUsuario(pg, c.cuentaId, 'Asesora C [EJEMPLO]', ['ASESOR']);
    const creada = await crm().crearCliente(contextoDe(c.cuentaId, asesoraC), { nombres: 'Sin autora', primerApellido: 'Creada', telefono: '+573005550103', canalOrigen: 'local' });
    assert.deepEqual(await identidad().eliminar(c.ctx.admin, asesoraC), { eliminado: true });
    const fila = (await pg.query<{ creado_por: string | null }>(`SELECT creado_por::text FROM clientes WHERE id = $1`, [creada.id])).rows[0];
    assert.deepEqual(fila, { creado_por: null });
    assert.equal((await crm().obtenerCliente(c.ctx.admin, creada.id)).id, creada.id);
  });



  it('el contador de clientes del Inicio cuenta solo las suyas', async () => {
    const c = await negocio();
    assert.equal((await dashboard().metricas(c.ctx.a, '7')).clientes?.total, 1);
    assert.equal((await dashboard().metricas(c.ctx.profesional, '7')).clientes?.total, 1);
    assert.equal((await dashboard().metricas(c.ctx.admin, '7')).clientes?.total, 4);
    const leadsDe = async (ctx: Contexto) => (await dashboard().metricas(ctx, '7')).porCanal!.reduce((s, x) => s + x.cantidad, 0);
    assert.ok((await leadsDe(c.ctx.a)) < (await leadsDe(c.ctx.admin)), 'los leads activos por canal, también');
  });
});

describe('� Citas con ámbito «propios»', () => {
  it('la lista de citas: el asesor, las que agendó o de sus clientes; el profesional, su agenda; Gestión, todas', async () => {
    const c = await negocio();
    const desde = new Date(Date.now() - 86_400_000).toISOString();
    const hasta = new Date(Date.now() + 5 * 86_400_000).toISOString();
    assert.deepEqual(ids((await agenda().listarCitas(c.ctx.a, desde, hasta)).items), new Set([c.citas.a]));
    assert.deepEqual(ids((await agenda().listarCitas(c.ctx.profesional, desde, hasta)).items), new Set([c.citas.esp]));
    assert.equal((await agenda().listarCitas(c.ctx.admin, desde, hasta)).items.length, 3);
    assert.deepEqual(ids((await agenda().citasDeCliente(c.ctx.a, c.clientes.a)).items), new Set([c.citas.a]));
    const cola = (await confirmaciones().pendientesDeConfirmar(c.ctx.a)).items.map(i => i.citaId);
    assert.deepEqual(cola, [c.citas.a], 'la cola de confirmaciones, igual');
  });

  it('una cita ajena es 404 al confirmarla, marcar la llegada, moverla, cambiarle el estado o ver sus avisos, y no cambia', async () => {
    const c = await negocio();
    for (const [ctx, ajena] of [[c.ctx.a, c.citas.esp], [c.ctx.profesional, c.citas.otro]] as const) {
      await assert.rejects(confirmaciones().confirmar(ctx, ajena, 'panel'), ErrorNoEncontrado);
      await assert.rejects(confirmaciones().registrarLlegada(ctx, ajena, true), ErrorNoEncontrado);
      await assert.rejects(confirmaciones().historial(ctx, ajena), ErrorNoEncontrado);
      await assert.rejects(agenda().transicionar(ctx, ajena, { estado: 'cancelada' }), ErrorNoEncontrado);
      await assert.rejects(agenda().reprogramarCita(ctx, ajena, { inicio: new Date(Date.now() + 3 * 86_400_000).toISOString() }), ErrorNoEncontrado);
    }
    const estados = await pg.query<{ estado: string }>(`SELECT estado FROM citas WHERE id = ANY($1::uuid[])`, [[c.citas.esp, c.citas.otro]]);
    assert.deepEqual(estados.rows.map(f => f.estado), ['propuesta', 'propuesta']);
    // Agendar a un cliente ajena la volvería «suya» (la agendó): 404 antes de escribir.
    const inicio = new Date(Date.now() + 3 * 86_400_000);
    const cuerpo = (clienteId: string) => ({
      clienteId,
      profesionalId: c.ids.otroProfesional,
      tipo: 'asesoria',
      motivo: 'Asesoría',
      inicio: inicio.toISOString(),
      fin: new Date(inicio.getTime() + 30 * 60_000).toISOString(),
    });
    await assert.rejects(agenda().crearCita(c.ctx.a, cuerpo(c.clientes.b)), ErrorNoEncontrado);
    const deB = await pg.query(`SELECT 1 FROM citas WHERE cliente_id = $1`, [c.clientes.b]);
    assert.equal(deB.rows.length, 0);
    await confirmaciones().confirmar(c.ctx.a, c.citas.a, 'panel');
  });

  it('en el calendario el asesor ve los huecos ocupados de todos, pero de una cita ajena no ve cliente ni motivo; el resumen cuenta las suyas', async () => {
    const c = await negocio();
    const vista = await calendario().calendario(c.ctx.a, { desde: c.dia, hasta: c.dia });
    const citas = vista.profesionales.flatMap(e => e.citas);
    const porId = new Map(citas.map(x => [x.id, x]));
    assert.equal(citas.length, 3, 'los tres huecos ocupados');
    assert.equal(porId.get(c.citas.a)?.motivo, 'Asesoría');
    for (const ajena of [c.citas.esp, c.citas.otro]) {
      assert.equal(porId.get(ajena)?.motivo, null);
      assert.equal(porId.get(ajena)?.clienteNombre, null);
    }
    const dias = (await calendario().resumen(c.ctx.a, { desde: c.dia, hasta: c.dia })).dias;
    assert.equal(dias[0]?.citas, 1);
    assert.equal((await calendario().resumen(c.ctx.admin, { desde: c.dia, hasta: c.dia })).dias[0]?.citas, 3);
  });
});
