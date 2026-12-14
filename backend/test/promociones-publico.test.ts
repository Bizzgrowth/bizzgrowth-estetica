import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { Module, type INestApplication, type LoggerService } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import {
  ACCIONES_PROMOCIONES,
  ALCANCES_PROMOCION,
  AYUDA_PROMOCION,
  IA_POR_DEFECTO,
  MATRIZ_ROLES,
  PUBLICOS_PROMOCION,
  ROLES_NEGOCIO,
  elegibilidadPromocion,
  ejemploPromocion,
  esRolSoloLectura,
  fechaBogota,
  textoPromocionParaIA,
  validarEntradaPromocion,
  vistaPreviaPromocion,
  type CodigoRolNegocio,
  type PersonaPromocion,
  type ServicioDePromocion,
  type PromocionElegible,
} from '../../contratos/src/index';
import { CuentaDelAgente } from '../src/modulos/modulo-ia/casos-ia-agente';
import { CasosPromociones, promocionesVigentes } from '../src/modulos/promociones/casos-promociones';
import { ControladorPromociones, ControladorPromocionesAgenteInterno } from '../src/modulos/promociones/controlador-promociones';
import { Auditor } from '../src/nucleo/auditor';
import { Configuracion } from '../src/nucleo/configuracion';
import { PERMISO } from '../src/nucleo/decoradores';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { GuardiaServicio } from '../src/nucleo/guardia-servicio';
import { auditoriaDe, baseConTransaccion, contextoDe, crearCuenta, crearLead, crearCliente, crearServicio, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';
import { codigosDePrueba } from './apoyo-promociones-codigo';

/**
 * promociones por público, alcance y cuándo las menciona la IA. La elegibilidad la decide
 * el CRM con una sola función (`elegibilidadPromocion`), la misma que usa la vista previa del panel; la ruta de toda la
 * cuenta solo trae las de «todas las personas» y de un servicio (un agente anterior nunca ve otras); la ruta por
 * persona, las que le aplican a esa persona según el CRM. Y quién puede ver, crear, editar, encender y borrar, igual en la
 * guardia que en el panel (`ACCIONES_PROMOCIONES`). Datos inventados.
 */

const HOY = '2026-11-22';
const CATALOGO: ServicioDePromocion[] = [
  { id: '00000000-0000-4000-8000-0000000000a1', nombre: 'Servicio de ejemplo', categoria: 'Faciales', activo: true },
  { id: '00000000-0000-4000-8000-0000000000a2', nombre: 'Limpieza general', categoria: 'Faciales', activo: true },
  { id: '00000000-0000-4000-8000-0000000000a3', nombre: 'Masaje reductor', categoria: 'Corporales', activo: true },
  { id: '00000000-0000-4000-8000-0000000000a4', nombre: 'Servicio H retirado', categoria: 'Faciales', activo: false },
];
const base: PromocionElegible = {
  alcance: 'servicio',
  servicioId: CATALOGO[0]!.id,
  servicioIds: [],
  categorias: [],
  publico: 'todos',
  inicio: '2026-11-18',
  fin: '2026-11-30',
  habilitada: true,
};

describe('contrato: la elegibilidad (una sola función)', () => {
  const personas: [string, PersonaPromocion][] = [
    ['cliente', { tipo: 'cliente' }],
    ['nueva', { tipo: 'nueva' }],
    ['nadie (toda la cuenta)', null],
  ];
  const esperado: Record<string, Record<(typeof PUBLICOS_PROMOCION)[number], boolean>> = {
    cliente: { todos: true, clientes: true, nuevos: false },
    nueva: { todos: true, clientes: false, nuevos: true },
    'nadie (toda la cuenta)': { todos: true, clientes: false, nuevos: false },
  };
  const alcances: Record<(typeof ALCANCES_PROMOCION)[number], Partial<PromocionElegible> & { procs: string[] }> = {
    servicio: { procs: ['Servicio de ejemplo'] },
    servicios: { servicioId: null, servicioIds: [CATALOGO[0]!.id, CATALOGO[2]!.id], procs: ['Masaje reductor', 'Servicio de ejemplo'] },
    categorias: { servicioId: null, categorias: ['faciales'], procs: ['Limpieza general', 'Servicio de ejemplo'] },
    catalogo: { servicioId: null, procs: ['Limpieza general', 'Masaje reductor', 'Servicio de ejemplo'] },
  };

  it('persona × público × alcance: solo a quien es de su público; el alcance, con los activos', () => {
    let casos = 0;
    for (const [nombre, persona] of personas) {
      for (const publico of PUBLICOS_PROMOCION) {
        for (const alcance of ALCANCES_PROMOCION) {
          const { procs, ...resto } = alcances[alcance];
          const e = elegibilidadPromocion({ ...base, ...resto, alcance, publico }, persona, HOY, CATALOGO);
          assert.equal(e.elegible, esperado[nombre]![publico], `${nombre} · ${publico} · ${alcance}`);
          assert.deepEqual(e.servicios, procs, `${alcance}: el inactivo no cuenta`);
          if (!e.elegible) assert.equal(e.motivo, 'publico');
          casos += 1;
        }
      }
    }
    assert.equal(casos, 3 * 3 * 4);
  });

  it('fechas e interruptor mandan antes que el público (bordes incluidos, días del negocio)', () => {
    const cliente: PersonaPromocion = { tipo: 'cliente' };
    const p = { ...base, publico: 'clientes' as const };
    assert.equal(elegibilidadPromocion(p, cliente, '2026-11-17', CATALOGO).motivo, 'programada');
    assert.equal(elegibilidadPromocion(p, cliente, '2026-11-18', CATALOGO).elegible, true);
    assert.equal(elegibilidadPromocion(p, cliente, '2026-11-30', CATALOGO).elegible, true);
    assert.equal(elegibilidadPromocion(p, cliente, '2026-12-01', CATALOGO).motivo, 'terminada');
    assert.equal(elegibilidadPromocion({ ...p, habilitada: false }, cliente, HOY, CATALOGO).motivo, 'apagada');
    assert.equal(elegibilidadPromocion({ ...p, servicioId: CATALOGO[3]!.id }, cliente, HOY, CATALOGO).motivo, 'sin_servicios');
    assert.equal(elegibilidadPromocion({ ...p, alcance: 'categorias', servicioId: null, categorias: ['Capilares'] }, cliente, HOY, CATALOGO).motivo, 'sin_servicios');
  });

  it('validación: sin alcance, público ni mención (un panel anterior) queda como siempre; valores desconocidos, rechazados', () => {
    const entrada = { servicioId: CATALOGO[0]!.id, inicio: '2026-12-01', fin: '2026-12-05', descripcion: 'Asesoría al 50 % en diciembre.', habilitada: true };
    const r = validarEntradaPromocion(entrada);
    assert.equal(r.valor?.alcance, 'servicio');
    assert.equal(r.valor?.publico, 'todos');
    assert.equal(r.valor?.mencion, 'si_pregunta');
    assert.equal(validarEntradaPromocion({ ...entrada, mencion: 'puede_ofrecer' }).valor?.mencion, 'puede_ofrecer');
    const campos = (o: unknown) => validarEntradaPromocion(o).detalles.map(d => d.campo);
    assert.deepEqual(campos({ ...entrada, mencion: 'siempre' }), ['mencion']);
    assert.deepEqual(campos({ ...entrada, publico: 'vip' }), ['publico']);
    assert.deepEqual(campos({ ...entrada, alcance: 'servicios', servicioIds: [CATALOGO[0]!.id] }), ['servicioIds'], 'para uno solo, «Un servicio»');
    assert.deepEqual(campos({ ...entrada, alcance: 'categorias', categorias: [] }), ['categorias']);
    assert.equal(validarEntradaPromocion({ ...entrada, alcance: 'catalogo' }).valor?.servicioId, null);
  });
});

describe('contrato: lo que ve el panel antes de guardar', () => {
  it('«A quién le aparece hoy»: con 0 clientes lo dice tal cual; con clientes, cuántos', () => {
    const solo = { ...base, publico: 'clientes' as const };
    const sin = vistaPreviaPromocion(solo, HOY, CATALOGO, { clientes: 0, nuevas: 40 });
    assert.equal(sin.aparece, false);
    assert.equal(sin.motivo, 'sin_clientes');
    assert.equal(sin.personas, 0);
    assert.match(sin.texto, /Hoy no hay clientes registrados en el CRM: esta promo no le aparecería a nadie/);
    const con = vistaPreviaPromocion(solo, HOY, CATALOGO, { clientes: 1234, nuevas: 40 });
    assert.equal(con.personas, 1234);
    assert.match(con.texto, /1\.234 clientes registrados/);
    assert.match(con.texto, /solo si la persona pregunta/);
    const ofrece = vistaPreviaPromocion({ ...solo, mencion: 'puede_ofrecer' }, HOY, CATALOGO, { clientes: 3, nuevas: 0 });
    assert.match(ofrece.texto, /La IA la puede ofrecer cuando se hable de ese servicio/);
    assert.equal(vistaPreviaPromocion({ ...base, publico: 'nuevos' }, HOY, CATALOGO, { clientes: 2, nuevas: 40 }).personas, 40);
    assert.equal(vistaPreviaPromocion(base, HOY, CATALOGO, { clientes: 2, nuevas: 40 }).personas, 42);
    assert.match(vistaPreviaPromocion({ ...base, habilitada: false }, HOY, CATALOGO, { clientes: 2, nuevas: 40 }).texto, /apagada/);
  });

  it('«Así la verá la IA»: la misma línea que el agente; nunca dice el público; el alcance resuelto', () => {
    const linea = textoPromocionParaIA({ servicio: 'Categoría: Faciales', servicios: ['Limpieza general', 'Servicio de ejemplo'], alcance: 'categorias', categorias: ['Faciales'], inicio: '2026-11-18', fin: '2026-11-30', descripcion: 'Limpieza al 20 %.', ofrecer: true });
    assert.equal(linea, 'Categoría Faciales (Limpieza general, Servicio de ejemplo), del 18 de noviembre de 2026 al 30 de noviembre de 2026: «Limpieza al 20 %.» (puedes ofrecerla)');
    assert.doesNotMatch(linea, /cliente|nueva|público/i);
    assert.equal(textoPromocionParaIA({ servicio: 'Servicio de ejemplo', inicio: HOY, fin: HOY, descripcion: 'Hoy [H-X] «a» $1', requiereCodigo: true }), 'Servicio de ejemplo, solo el 22 de noviembre de 2026: «Hoy (H-X) "a" $1» (solo con código)');
  });

  it('«Así respondería»: armado con los campos, sin el código; con un público restringido dice qué pasa con los demás', () => {
    const e = ejemploPromocion({ servicios: ['Servicio de ejemplo'], alcance: 'servicio', inicio: '2026-11-18', fin: '2026-11-30', descripcion: 'Asesoría al 50 %.', publico: 'clientes', mencion: 'si_pregunta' });
    assert.match(e.pregunta, /promoción en Servicio de ejemplo/);
    assert.match(e.respuesta, /Del 18 de noviembre al 30 de noviembre: Asesoría al 50 %\./);
    assert.match(e.aQuienNo, /no se la niega: le dice que lo confirma con el equipo y le pasa la conversación a una persona/);
    const codigo = ejemploPromocion({ servicios: ['Servicio de ejemplo'], alcance: 'servicio', inicio: HOY, fin: HOY, descripcion: 'Gratis con el código DP1127.', codigo: 'DP1127', publico: 'todos', mencion: 'si_pregunta' });
    assert.doesNotMatch(`${codigo.pregunta} ${codigo.respuesta}`, /DP1127/);
    assert.equal(codigo.aQuienNo, '');
    assert.match(ejemploPromocion({ servicios: ['Masaje reductor'], alcance: 'servicio', inicio: HOY, fin: HOY, descripcion: 'Dos por una.', publico: 'todos', mencion: 'puede_ofrecer' }).respuesta, /justo ahora tenemos una promoción/);
  });

  it('cada campo tiene su ayuda (?) en palabras del negocio', () => {
    for (const [campo, texto] of Object.entries(AYUDA_PROMOCION)) {
      assert.ok(texto.length >= 40 && texto.length <= 500, campo);
      assert.doesNotMatch(texto, /\b(agente|LLM|prompt|API|backend|token)\b/i, `${campo}: sin jerga`);
    }
  });
});

describe('121: la migración', () => {
  let pg: PGlite;
  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
  });
  after(async () => pg?.close());






});

describe('casos: lo que recibe el agente, según quién escribe', () => {
  let pg: PGlite;
  let casos: CasosPromociones;
  let cuentaId: string;
  let adminId: string;
  const proc: Record<string, string> = {};
  const persona: Record<'cliente' | 'lead' | 'convertido' | 'mismoCelular', string> = { cliente: '', lead: '', convertido: '', mismoCelular: '' };
  const ctx = () => contextoDe(cuentaId, adminId, 'user', 'Gestión de prueba');
  const promo = (extra: Record<string, unknown>) => ({ servicioId: proc['plan'], inicio: '2026-11-18', fin: '2026-11-30', descripcion: 'Promoción de prueba suficiente.', habilitada: true, ...extra });

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    cuentaId = await crearCuenta(pg);
    adminId = await crearUsuario(pg, cuentaId, 'Gestión de prueba', ['ADMIN']);
    proc['plan'] = await crearServicio(pg, cuentaId, 'Servicio de ejemplo');
    proc['limpieza'] = await crearServicio(pg, cuentaId, 'Limpieza general');
    proc['masaje'] = await crearServicio(pg, cuentaId, 'Masaje reductor');
    await pg.query(`UPDATE servicios SET categoria = 'Faciales' WHERE id = ANY($1::uuid[])`, [[proc['plan'], proc['limpieza']]]);
    await pg.query(`UPDATE servicios SET categoria = 'Corporales' WHERE id = $1`, [proc['masaje']]);
    persona.cliente = await crearCliente(pg, cuentaId);
    persona.lead = await crearLead(pg, cuentaId);
    persona.convertido = await crearLead(pg, cuentaId, persona.cliente);
    persona.mismoCelular = await crearLead(pg, cuentaId);
    await pg.query(`UPDATE leads SET telefono_hash = (SELECT telefono_hash FROM clientes WHERE id = $1) WHERE id = $2`, [persona.cliente, persona.mismoCelular]);
    const b = baseConTransaccion(pg);
    casos = new CasosPromociones(b as never, new Auditor(b as never), codigosDePrueba.cifrador, codigosDePrueba.sellador, { agenteTokenServicio: null });
    casos.reloj = () => new Date('2026-11-22T15:00:00Z');
    await casos.crear(ctx(), promo({ descripcion: 'Para todas: plan al 10 %.' }));
    await casos.crear(ctx(), promo({ descripcion: 'Solo clientes: plan al 30 %.', publico: 'clientes', mencion: 'puede_ofrecer' }));
    await casos.crear(ctx(), promo({ descripcion: 'Solo nuevas: asesoría al 50 %.', publico: 'nuevos' }));
    await casos.crear(ctx(), promo({ descripcion: 'Para todas, categoría Faciales al 15 %.', alcance: 'categorias', categorias: ['Faciales'], servicioId: null }));
    await casos.crear(ctx(), promo({ descripcion: 'Clientes, todo el catálogo al 5 %.', alcance: 'catalogo', servicioId: null, publico: 'clientes' }));
    await casos.crear(ctx(), promo({ descripcion: 'Clientes, apagada: no va.', publico: 'clientes', habilitada: false }));
  });
  after(async () => pg?.close());

  const descripciones = (r: { promociones: { descripcion: string }[] }) => r.promociones.map(p => p.descripcion).sort();

  it('la ruta de toda la cuenta: solo «todas las personas» y de un servicio (un agente anterior no ve ninguna otra)', async () => {
    const r = await casos.paraAgente(cuentaId);
    assert.deepEqual(descripciones(r), ['Para todas: plan al 10 %.']);
    assert.deepEqual(Object.keys(r.promociones[0]!).sort(), ['descripcion', 'fin', 'inicio', 'ref', 'servicio'], 'la forma de siempre');
    assert.equal((await promocionesVigentes(comoBaseDatos(pg) as never, cuentaId, HOY)).length, 1, 'la ficha del contacto usa la misma');
  });

  it('por persona: el cliente ve las suyas y las de todas; la nueva, las suyas y las de todas; con alcance resuelto', async () => {
    const cliente = await casos.paraAgentePersona(cuentaId, { persona: { tipo: 'cliente', id: persona.cliente } });
    assert.deepEqual(descripciones(cliente), ['Clientes, todo el catálogo al 5 %.', 'Para todas, categoría Faciales al 15 %.', 'Para todas: plan al 10 %.', 'Solo clientes: plan al 30 %.']);
    const solo = cliente.promociones.find(p => p.descripcion.startsWith('Solo clientes'))!;
    assert.equal(solo.personal, true);
    assert.equal(solo.ofrecer, true);
    assert.ok(!('publico' in solo), 'el agente no recibe cuál es el público');
    const categoria = cliente.promociones.find(p => p.alcance === 'categorias')!;
    assert.deepEqual(categoria.servicios, ['Limpieza general', 'Servicio de ejemplo']);
    assert.equal(categoria.personal, undefined);
    const lead = await casos.paraAgentePersona(cuentaId, { persona: { tipo: 'lead', id: persona.lead } });
    assert.deepEqual(descripciones(lead), ['Para todas, categoría Faciales al 15 %.', 'Para todas: plan al 10 %.', 'Solo nuevas: asesoría al 50 %.']);
  });

  it('cliente es quien está en «Clientes»: el lead convertido o con su mismo celular también; un id desconocido, nueva', async () => {
    for (const id of [persona.convertido, persona.mismoCelular]) {
      assert.ok(descripciones(await casos.paraAgentePersona(cuentaId, { persona: { tipo: 'lead', id } })).includes('Solo clientes: plan al 30 %.'), id);
    }
    const desconocida = await casos.paraAgentePersona(cuentaId, { persona: { tipo: 'cliente', id: randomUUID() } });
    assert.ok(!descripciones(desconocida).some(d => d.startsWith('Solo clientes')), 'decir «soy cliente» no basta: decide el CRM');
    assert.ok(descripciones(desconocida).includes('Solo nuevas: asesoría al 50 %.'));
    await assert.rejects(casos.paraAgentePersona(cuentaId, { persona: { tipo: 'vip', id: persona.cliente } }), /Falta la persona/);
  });

  it('el código solo se valida contra las promociones de esa persona', async () => {
    const p = await casos.crear(ctx(), promo({ descripcion: 'Clientes con código: asesoría gratis.', publico: 'clientes', codigo: 'PAC-2026' }));
    const lead = await casos.validarCodigo(cuentaId, { conversacion: 'c-lead', codigo: 'pac2026', persona: { tipo: 'lead', id: persona.lead } });
    assert.equal(lead.resultado, 'invalido');
    const sinPersona = await casos.validarCodigo(cuentaId, { conversacion: 'c-viejo', codigo: 'pac2026' });
    assert.equal(sinPersona.resultado, 'invalido', 'un agente anterior (sin persona) tampoco');
    const cliente = await casos.validarCodigo(cuentaId, { conversacion: 'c-cliente', codigo: 'PAC 2026', persona: { tipo: 'cliente', id: persona.cliente } });
    assert.equal(cliente.resultado, 'valido');
    assert.equal(cliente.resultado === 'valido' ? cliente.promocion.ref : null, p.id);
    await casos.borrar(ctx(), p.id);
  });

  it('cuántas personas hay de cada público (sin las de demostración) y la configuración las trae', async () => {
    assert.deepEqual(await casos.personas(cuentaId), { clientes: 1, nuevas: 1 }, 'el lead convertido y el del mismo celular no son nuevas');
    const demo = await crearCliente(pg, cuentaId, { telefono: '+573000000001' });
    await pg.query(`UPDATE clientes SET es_demo = true WHERE id = $1`, [demo]);
    assert.equal((await casos.personas(cuentaId)).clientes, 1);
    const conf = await casos.configuracion(ctx());
    assert.deepEqual(conf.personas, { clientes: 1, nuevas: 1 });
    assert.deepEqual(conf.categorias, ['Corporales', 'Faciales']);
    assert.ok(conf.items.every(i => ['si_pregunta', 'puede_ofrecer'].includes(i.mencion)));
  });

  it('borrar: la quita, el agente ya no la conoce y queda en la auditoría con lo que tenía (sin el código)', async () => {
    const p = await casos.crear(ctx(), promo({ descripcion: 'Una para borrar con código.', codigo: 'BORRA-1' }));
    assert.equal((await casos.borrar(ctx(), p.id)).borrada, true);
    assert.ok(!(await casos.listar(ctx())).items.some(i => i.id === p.id));
    const [r] = (await auditoriaDe(pg, 'promocion_borrada')).filter(x => x.recurso_id === p.id);
    assert.equal(r?.actor_id, adminId);
    assert.equal(r?.antes.descripcion, 'Una para borrar con código.');
    assert.equal(r?.antes.conCodigo, true);
    assert.doesNotMatch(JSON.stringify(r), /BORRA/);
    await assert.rejects(casos.borrar(ctx(), p.id), /No encontramos esa promoción/);
  });
});

//*****************************************************************//
//****  Roles: la guardia y el panel dicen lo mismo             ****//
//*****************************************************************//

const TOKEN_AGENTE = 'token-de-servicio-de-prueba-promos-publico-01';
const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined, debug: () => undefined, verbose: () => undefined };

/** Lo que el panel deja hacer a un rol (la misma regla que `puedeEscribir` del panel: el permiso y no ser de solo consulta). */
export function panelPermite(rol: CodigoRolNegocio, accion: keyof typeof ACCIONES_PROMOCIONES): boolean {
  const permiso = ACCIONES_PROMOCIONES[accion];
  const tiene = Boolean(MATRIZ_ROLES[rol][permiso]) && Boolean(MATRIZ_ROLES[rol]['promociones:ver']);
  return accion === 'ver' ? tiene : tiene && !esRolSoloLectura(rol);
}

describe('API por HTTP: cada rol, lo mismo que el panel', () => {
  let pg: PGlite;
  let app: INestApplication;
  let url: string;
  let cuentaId: string;
  let plan: string;
  let admin: string;
  let clienteId: string;
  const usuarios = {} as Record<CodigoRolNegocio, string>;

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    cuentaId = await crearCuenta(pg);
    plan = await crearServicio(pg, cuentaId, 'Servicio de ejemplo');
    for (const rol of ROLES_NEGOCIO) usuarios[rol] = await crearUsuario(pg, cuentaId, `Persona ${rol}`, [rol]);
    admin = usuarios.ADMIN;
    clienteId = await crearCliente(pg, cuentaId);
    const b = baseConTransaccion(pg);
    const casos = new CasosPromociones(b as never, new Auditor(b as never), codigosDePrueba.cifrador, codigosDePrueba.sellador, { agenteTokenServicio: null });
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token, rol: 'user' }) } as never, comoBaseDatos(pg) as never);
    Reflect.defineMetadata('design:paramtypes', [Configuracion], GuardiaServicio);
    @Module({
      controllers: [ControladorPromociones, ControladorPromocionesAgenteInterno],
      providers: [
        { provide: CasosPromociones, useValue: casos },
        { provide: CuentaDelAgente, useValue: { id: async () => cuentaId } },
        { provide: Configuracion, useValue: { agenteTokenServicio: TOKEN_AGENTE } },
        GuardiaServicio,
        { provide: APP_GUARD, useValue: guardia },
      ],
    })
    class ModuloPrueba {}
    app = await NestFactory.create(ModuloPrueba, { logger: silencio });
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new FiltroErrores());
    await app.listen(0, '127.0.0.1');
    url = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });
  after(async () => {
    await app?.close();
    await pg?.close();
  });

  async function pedir(ruta: string, token: string, metodo = 'GET', cuerpo?: unknown): Promise<{ estado: number; cuerpo: any }> {
    const r = await fetch(`${url}/api/${ruta}`, {
      method: metodo,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'x-cuenta-id': cuentaId },
      ...(cuerpo === undefined ? {} : { body: JSON.stringify(cuerpo) }),
    });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null };
  }
  const nueva = () => ({ servicioId: plan, inicio: fechaBogota(), fin: fechaBogota(), descripcion: 'Asesoría al 50 % solo hoy.', habilitada: true, publico: 'clientes', mencion: 'si_pregunta' });

  it('cada ruta pide el permiso de su acción en ACCIONES_PROMOCIONES', () => {
    const p = ControladorPromociones.prototype;
    assert.equal(Reflect.getMetadata(PERMISO, p.listar), ACCIONES_PROMOCIONES.ver);
    assert.equal(Reflect.getMetadata(PERMISO, p.crear), ACCIONES_PROMOCIONES.crear);
    assert.equal(Reflect.getMetadata(PERMISO, p.editar), ACCIONES_PROMOCIONES.editar);
    assert.equal(Reflect.getMetadata(PERMISO, p.configuracion), ACCIONES_PROMOCIONES.editar);
    assert.equal(Reflect.getMetadata(PERMISO, p.interruptor), ACCIONES_PROMOCIONES.encender);
    assert.equal(Reflect.getMetadata(PERMISO, p.borrar), ACCIONES_PROMOCIONES.borrar);
  });

  it('ver: Gestión, Supervisión, asesoría, recepción y Auditoría; cambiar: solo Gestión y Supervisión', () => {
    const quienes = (accion: keyof typeof ACCIONES_PROMOCIONES) => ROLES_NEGOCIO.filter(r => panelPermite(r, accion));
    assert.deepEqual(quienes('ver'), ['ADMIN', 'SUPERVISOR', 'ASESOR', 'RECEPCION', 'AUDITORIA']);
    for (const a of ['crear', 'editar', 'encender', 'borrar'] as const) assert.deepEqual(quienes(a), ['ADMIN', 'SUPERVISOR'], a);
  });

  it('para cada rol, el 403 cae exactamente donde el panel esconde la acción', async () => {
    let revisados = 0;
    for (const rol of ROLES_NEGOCIO) {
      const token = usuarios[rol];
      const creada = await pedir('promociones', admin, 'POST', nueva());
      assert.equal(creada.estado, 201);
      const id = creada.cuerpo.id as string;
      const resultados: Record<keyof typeof ACCIONES_PROMOCIONES, number> = {
        ver: (await pedir('promociones', token)).estado,
        crear: (await pedir('promociones', token, 'POST', nueva())).estado,
        editar: (await pedir(`promociones/${id}`, token, 'PATCH', { ...nueva(), descripcion: 'Asesoría al 40 % solo hoy.' })).estado,
        encender: (await pedir(`promociones/${id}/habilitada`, token, 'PUT', { habilitada: false })).estado,
        borrar: (await pedir(`promociones/${id}`, token, 'DELETE')).estado,
      };
      for (const accion of Object.keys(resultados) as (keyof typeof ACCIONES_PROMOCIONES)[]) {
        const permitido = panelPermite(rol, accion);
        const estado = resultados[accion];
        assert.equal(estado === 403, !permitido, `${rol} · ${accion}: ${estado}`);
        if (permitido) assert.ok(estado === 200 || estado === 201, `${rol} · ${accion}: ${estado}`);
        revisados += 1;
      }
      assert.equal((await pedir('promociones/configuracion', token)).estado === 403, !panelPermite(rol, 'editar'), `${rol} · configuración`);
      await pedir(`promociones/${id}`, admin, 'DELETE');
    }
    assert.equal(revisados, ROLES_NEGOCIO.length * 5);
  });

  it('la ruta por persona: con el token de servicio; sin él, 401; la de toda la cuenta no trae las de clientes', async () => {
    await pg.query(`DELETE FROM promociones`);
    const creada = await pedir('promociones', admin, 'POST', nueva());
    const r = await pedir('interno/agente/promociones/persona', TOKEN_AGENTE, 'POST', { persona: { tipo: 'cliente', id: clienteId } });
    assert.equal(r.estado, 200);
    assert.deepEqual(r.cuerpo.promociones.map((p: any) => p.ref), [creada.cuerpo.id]);
    assert.equal((await pedir('interno/agente/promociones/persona', admin, 'POST', { persona: { tipo: 'cliente', id: clienteId } })).estado, 401);
    assert.deepEqual((await pedir('interno/agente/promociones', TOKEN_AGENTE)).cuerpo.promociones, []);
  });
});
