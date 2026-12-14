import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { type INestApplication, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { CATEGORIAS_CORRECCION_IA, type InformeCorreccionesIa } from '../../contratos/src/index';
import type { MensajeChatwootLeido } from '../src/integraciones/lector-chatwoot';
import { BuscadorClientesIa, leerBusquedaCliente, sinTildes } from '../src/modulos/agente/busqueda-cliente-ia';
import { CasosRespuestasIa } from '../src/modulos/agente/casos-respuestas-ia';
import { ControladorRespuestasIa } from '../src/modulos/agente/controlador-respuestas-ia';
import { COLUMNAS_CSV_INFORME, leerRangoMeses, mesBogota, sumarMeses } from '../src/modulos/agente/informe-correcciones-ia';
import type { MensajeConAdjuntos } from '../src/modulos/agente/respuestas-ia';
import { conversacionNueva, type ConversacionDerivada } from '../src/modulos/crm/conversaciones-derivadas';
import { Auditor } from '../src/nucleo/auditor';
import { Cifrador, SelladorBusqueda } from '../src/nucleo/cifrador';
import { ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { auditoriaDe, baseConTransaccion, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * «Respuestas de la IA», 31B: búsqueda por cliente e
 * informe mensual de correcciones con su CSV (escenario 2), contra
 * PostgreSQL real (PGlite) con las migraciones del migrador, el cifrado y el
 * HMAC reales (los nombres y teléfonos de las fichas están cifrados como en
 * producción) y dobles de Chatwoot: ninguna prueba sale a la red.
 *
 * Lo que se fija:
 * - un teléfono escrito de varias formas da el mismo resultado, y encuentra la
 *   conversación aunque la persona no tenga ficha;
 * - un trozo del nombre, sin tildes ni mayúsculas, encuentra las conversaciones
 *   de la persona (y un cliente arrastra sus leads);
 * - la búsqueda no guarda nada nuevo y el término no queda en la auditoría;
 * - otra cuenta del CRM no se cuela;
 * - el informe cuenta por mes del negocio (no de UTC), bandeja y categoría, con
 *   atendidas y minutos hasta atender;
 * - el CSV no lleva textos, comentarios, nombres ni ids de conversación.
 *
 * Nombres, bandejas y usuarios llevan [EJEMPLO]; los teléfonos siguen la forma
 * de los de las demás pruebas del CRM.
 */

const configuracion = { cifradoClave: Buffer.alloc(32, 7), hmacClave: Buffer.from('clave-de-prueba-hmac-r3') };
const cifrador = new Cifrador(configuracion as never);
const sellador = new SelladorBusqueda(configuracion as never);
/** Cuántas veces se abrió un nombre cifrado: sin permiso, ninguna. */
let aperturas = 0;
const cifradorContado = {
  descifrar: (sobre: string) => {
    aperturas += 1;
    return cifrador.descifrar(sobre);
  },
};

const TEL_A = '+573001110201';
const TEL_B = '+573001110202';
const TEL_P = '+573001110204';
const TEL_LP = '+573001110205';
const TEL_SIN_FICHA = '+573001110206';
/** Las formas en que alguien escribe el teléfono de A. */
const FORMAS_TEL_A = ['300 111 0201', '+57 300 111 0201', '573001110201', '(300) 111-0201', '+57 (300) 111-0201', '0057 300 111 0201', '300.111.0201'];

let pg: PGlite;
let cuentaChatwoot: string;
let otraCuenta: string;
let lecturas = 0;
let ultimoId = 9000;
const seg = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const mensajes = new Map<number, MensajeConAdjuntos[]>();
let conversaciones: ConversacionDerivada[] = [];

function cliente(texto: string, iso: string): MensajeConAdjuntos {
  return { id: ++ultimoId, content: texto, message_type: 0, private: false, created_at: seg(iso), sender: { id: 77, type: 'contact' } };
}
function agente(texto: string, iso: string): MensajeConAdjuntos {
  return { id: ++ultimoId, content: texto, message_type: 1, private: false, created_at: seg(iso), sender: { id: 3, type: 'agent_bot', name: 'Agente' } };
}

function derivada(id: number, identidad: string, ficha: { tipo: 'lead' | 'cliente'; id: string } | null = null): ConversacionDerivada {
  const base = conversacionNueva({ id, inbox_id: 4, status: 'pending', created_at: seg('2026-10-20T15:00:00Z'), last_activity_at: seg('2026-10-20T15:01:00Z') }, sellador.hash(identidad));
  return { ...base, mensajesAgente: 1, ficha };
}

const sincronizador = {
  estado: () => ({
    configurado: true,
    disponible: true,
    ultimaSincronizacion: '2026-10-22T15:00:00.000Z',
    version: 1,
    conversaciones: conversaciones.length,
    bandejas: [
      { id: 4, nombre: 'WhatsApp [EJEMPLO]' },
      { id: 7, nombre: 'Web [EJEMPLO]' },
    ],
    error: null,
    cuentaChatwoot: '1',
  }),
  todas: () => conversaciones,
  nombreBandeja: (id: number) =>
    id === 4 ? 'WhatsApp [EJEMPLO]' : id === 7 ? 'Web [EJEMPLO]' : id === 9 ? '=HYPERLINK("https://x.ejemplo.invalid") [EJEMPLO]' : `Bandeja ${id}`,
};

const lector = {
  configurado: () => true,
  mensajesDespuesDe: async (conversacion: number, despuesDe: number): Promise<{ mensajes: MensajeChatwootLeido[]; completo: boolean }> => {
    lecturas += 1;
    return { mensajes: (mensajes.get(conversacion) ?? []).filter(m => m.id > despuesDe), completo: true };
  },
};

const db = () => baseConTransaccion(pg);
const casos = () =>
  new CasosRespuestasIa(
    db() as never,
    new Auditor(db() as never),
    sincronizador as never,
    lector as never,
    new BuscadorClientesIa(db() as never, cifradorContado as never, sellador),
  );

async function persona(cuentaId: string, rol: string | null) {
  const id = await crearUsuario(pg, cuentaId, rol ? `${rol} [EJEMPLO]` : 'Sin rol [EJEMPLO]', rol ? [rol] : []);
  return contextoDe(cuentaId, id);
}

async function lead(cuentaId: string, nombre: string, telefono: string, clienteId: string | null = null): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, utm_origen, cliente_id)
     VALUES ($1, $2, $3, $4, $5, 'whatsapp', 'nuevo', 'whatsapp', $6)`,
    [id, cuentaId, cifrador.cifrar(nombre), cifrador.cifrar(telefono), sellador.hash(telefono), clienteId],
  );
  return id;
}

async function clienteCrm(cuentaId: string, nombres: string, primerApellido: string, segundoApellido: string, telefono: string): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO clientes (id, cuenta_id, nombres_cifrado, primer_apellido_cifrado, segundo_apellido_cifrado, telefono_cifrado, telefono_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [id, cuentaId, cifrador.cifrar(nombres), cifrador.cifrar(primerApellido), cifrador.cifrar(segundoApellido), cifrador.cifrar(telefono), sellador.hash(telefono)],
  );
  return id;
}

async function contar(sql: string, params: unknown[] = []): Promise<number> {
  return Number((await pg.query<{ n: number }>(sql, params)).rows[0]?.n ?? 0);
}

async function filasPorTabla(): Promise<Record<string, number>> {
  const tablas = (await pg.query<{ tablename: string }>(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`)).rows;
  const salida: Record<string, number> = {};
  for (const { tablename } of tablas) salida[tablename] = await contar(`SELECT count(*)::int AS n FROM "${tablename}"`);
  return salida;
}

async function volcadoAuditoria(): Promise<string> {
  return (await pg.query<{ fila: string }>(`SELECT row_to_json(a)::text AS fila FROM auditoria a`)).rows.map(f => f.fila).join('\n');
}

const RANGO = { desde: '2026-10-20', hasta: '2026-10-20' };
const idsDe = (pagina: { items: { conversacion: number }[] }) => [...new Set(pagina.items.map(i => i.conversacion))].sort((a, b) => a - b);

let leadA: string;
let clienteP: string;
let leadP: string;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaChatwoot = await crearCuenta(pg);
  otraCuenta = await crearCuenta(pg);

  leadA = await lead(cuentaChatwoot, 'María José Peña [EJEMPLO]', TEL_A);
  await lead(cuentaChatwoot, 'Mariana Ruiz [EJEMPLO]', TEL_B);
  clienteP = await clienteCrm(cuentaChatwoot, 'Ángela', 'Muñoz', 'Díaz [EJEMPLO]', TEL_P);
  // Un lead convertido en P que escribió desde otro número.
  leadP = await lead(cuentaChatwoot, 'Angie [EJEMPLO]', TEL_LP, clienteP);
  // Otra cuenta del CRM: mismo nombre y mismo teléfono que personas de la cuenta de Chatwoot.
  const deOtraPorNombre = await lead(otraCuenta, 'María Otra Cuenta [EJEMPLO]', '+573001110299');
  const deOtraPorTelefono = await lead(otraCuenta, 'Otra Persona [EJEMPLO]', TEL_B);

  conversaciones = [
    derivada(201, TEL_A),
    // Instagram: sin teléfono, el agente la enlazó a la ficha de A.
    derivada(202, 'chatwoot:900', { tipo: 'lead', id: leadA }),
    derivada(203, TEL_B),
    derivada(204, TEL_P),
    derivada(205, TEL_LP, { tipo: 'lead', id: leadP }),
    // Sin ficha en el CRM: solo el teléfono.
    derivada(206, TEL_SIN_FICHA),
    // Enlazadas (a la fuerza) a fichas de otra cuenta: nunca deben salir.
    derivada(207, 'chatwoot:907', { tipo: 'lead', id: deOtraPorNombre }),
    derivada(208, 'chatwoot:908', { tipo: 'lead', id: deOtraPorTelefono }),
  ];
  for (const c of conversaciones) {
    mensajes.set(c.id, [cliente(`TXTPAC-${c.id} pregunta`, '2026-10-20T15:00:00Z'), agente(`TXTAG-${c.id} respuesta`, '2026-10-20T15:00:30Z')]);
  }
});

after(async () => {
  await pg.close();
});

//*****************************************************************//
//****  Búsqueda por cliente                                   ****//
//*****************************************************************//

describe('respuestas de la IA · búsqueda por cliente (reglas puras)', () => {
  it('un teléfono se normaliza a E.164 y un nombre queda sin tildes, en minúsculas y con los espacios juntados', () => {
    for (const forma of FORMAS_TEL_A) assert.deepEqual(leerBusquedaCliente(forma), { tipo: 'telefono', telefono: TEL_A }, forma);
    assert.deepEqual(leerBusquedaCliente('  MARÍA   José  '), { tipo: 'nombre', nombre: 'maria jose' });
    assert.equal(sinTildes('Muñoz Díaz'), 'munoz diaz');
    assert.equal(leerBusquedaCliente(undefined), null);
    assert.equal(leerBusquedaCliente('   '), null);
  });

  it('rechaza un teléfono incompleto, un nombre de menos de 3 letras, algo que no es texto o demasiado largo', () => {
    for (const malo of ['300 12', '+57', 'ab', 'a1', 'x'.repeat(81)]) assert.throws(() => leerBusquedaCliente(malo), ErrorValidacion, malo);
    assert.throws(() => leerBusquedaCliente(3001110201), ErrorValidacion);
  });
});

describe('respuestas de la IA · búsqueda por cliente', () => {
  it('un teléfono escrito de varias formas da el mismo resultado: sus conversaciones, también la enlazada por ficha', async () => {
    const ctx = await persona(cuentaChatwoot, 'IA');
    for (const forma of FORMAS_TEL_A) {
      const pagina = await casos().buscar(ctx, { ...RANGO, cliente: forma });
      assert.deepEqual(idsDe(pagina), [201, 202], forma);
      assert.deepEqual(pagina.busqueda, { tipo: 'telefono', conversaciones: 2, truncada: false }, forma);
    }
  });

  it('por teléfono encuentra la conversación aunque la persona no tenga ficha en el CRM', async () => {
    const ctx = await persona(cuentaChatwoot, 'IA');
    assert.deepEqual(idsDe(await casos().buscar(ctx, { ...RANGO, cliente: '300 111 0206' })), [206]);
    const nadie = await casos().buscar(ctx, { ...RANGO, cliente: '300 111 0277' });
    assert.deepEqual(nadie.items, []);
    assert.equal(nadie.busqueda?.conversaciones, 0);
  });

  it('un cliente arrastra sus leads y un lead convertido, su cliente', async () => {
    const ctx = await persona(cuentaChatwoot, 'SUPERVISOR');
    assert.deepEqual(idsDe(await casos().buscar(ctx, { ...RANGO, cliente: '300 111 0204' })), [204, 205], 'por el teléfono del cliente');
    assert.deepEqual(idsDe(await casos().buscar(ctx, { ...RANGO, cliente: '300 111 0205' })), [204, 205], 'por el del lead convertido');
  });

  it('por nombre: un trozo, sin tildes ni mayúsculas, de leads y de clientes', async () => {
    const ctx = await persona(cuentaChatwoot, 'IA');
    const buscar = async (cliente: string) => idsDe(await casos().buscar(ctx, { ...RANGO, cliente }));
    assert.deepEqual(await buscar('maria'), [201, 202, 203], '«María José» y «Mariana»');
    assert.deepEqual(await buscar('MARÍA JOSÉ'), [201, 202]);
    assert.deepEqual(await buscar('jose pena'), [201, 202], 'la ñ se busca como n');
    assert.deepEqual(await buscar('peña'), [201, 202]);
    assert.deepEqual(await buscar('angela munoz'), [204, 205], 'nombres y apellidos del cliente, con sus leads');
    assert.deepEqual(await buscar('díaz'), [204, 205], 'el segundo apellido también cuenta');
    assert.deepEqual(await buscar('angie'), [204, 205], 'el nombre del lead lleva a su cliente');
    assert.deepEqual(await buscar('rodríguez'), []);
    const pagina = await casos().buscar(ctx, { ...RANGO, cliente: 'maria' });
    assert.deepEqual(pagina.busqueda, { tipo: 'nombre', conversaciones: 3, truncada: false });
  });

  it('por nombre, si una tabla llega al tope de personas, avisa de que la búsqueda quedó truncada (A-T31B)', async () => {
    const { PERSONAS_BUSQUEDA_IA_MAX } = await import('../../contratos/src/index');
    const llena = await crearCuenta(pg);
    await pg.query(
      `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, utm_origen)
       SELECT gen_random_uuid(), $1, $2, $2, md5(i::text), 'whatsapp', 'nuevo', 'whatsapp' FROM generate_series(1, $3::int) AS i`,
      [llena, cifrador.cifrar('Relleno [EJEMPLO]'), PERSONAS_BUSQUEDA_IA_MAX],
    );
    const buscador = new BuscadorClientesIa(db() as never, cifrador as never, sellador);
    assert.equal((await buscador.buscar(llena, { tipo: 'nombre', nombre: 'relleno' }, [])).truncada, true);
    assert.equal((await buscador.buscar(cuentaChatwoot, { tipo: 'nombre', nombre: 'relleno' }, [])).truncada, false);
  });

  it('otra cuenta del CRM no se cuela: ni por nombre ni por teléfono', async () => {
    const ctx = await persona(cuentaChatwoot, 'ADMIN');
    assert.deepEqual(idsDe(await casos().buscar(ctx, { ...RANGO, cliente: 'otra' })), [], 'los leads de otra cuenta no se buscan');
    assert.deepEqual(idsDe(await casos().buscar(ctx, { ...RANGO, cliente: '300 111 0202' })), [203], 'la 208 es de un lead de otra cuenta con ese teléfono');
    const deOtra = await persona(otraCuenta, 'ADMIN');
    const pagina = await casos().buscar(deOtra, { ...RANGO, cliente: '300 111 0202' });
    assert.deepEqual(pagina.items, [], 'la otra cuenta no ve conversaciones de Chatwoot');
  });

  it('combina con los demás filtros de la lista (fechas, conversación)', async () => {
    const ctx = await persona(cuentaChatwoot, 'IA');
    assert.deepEqual(idsDe(await casos().buscar(ctx, { ...RANGO, cliente: TEL_A, conversacion: 202 })), [202]);
    assert.deepEqual(idsDe(await casos().buscar(ctx, { desde: '2026-10-21', hasta: '2026-10-21', cliente: TEL_A })), [], 'fuera del rango');
  });

  it('no guarda nada nuevo: solo una fila de auditoría por búsqueda, con el tipo y sin el término', async () => {
    const ctx = await persona(cuentaChatwoot, 'IA');
    const antes = await filasPorTabla();
    await casos().buscar(ctx, { ...RANGO, cliente: '+57 (300) 111-0201' });
    const despues = await filasPorTabla();
    for (const [tabla, n] of Object.entries(despues)) assert.equal(n, (antes[tabla] ?? 0) + (tabla === 'auditoria' ? 1 : 0), tabla);

    await casos().buscar(ctx, { ...RANGO, cliente: 'María José Peña' });
    const trazas = (await pg.query<{ despues: Record<string, unknown> }>(
      `SELECT despues FROM auditoria WHERE accion = 'respuestas_ia_leidas' AND actor_id = $1 ORDER BY ocurrido_en`,
      [ctx.actor.id],
    )).rows;
    assert.deepEqual(trazas.map(t => t.despues['cliente']), ['telefono', 'nombre']);
    assert.deepEqual(trazas[0]!.despues['conversaciones'], [202, 201], 'qué conversaciones se vieron, como en la lista');
  });

  it('el término no queda en la auditoría: ni crudo, ni normalizado, ni sus dígitos, ni el HMAC del teléfono, ni el nombre', async () => {
    const ctx = await persona(cuentaChatwoot, 'SUPERVISOR');
    for (const cliente of [...FORMAS_TEL_A, '300 111 0206', 'María José Peña', 'angela munoz', 'Rodríguez']) {
      await casos().buscar(ctx, { ...RANGO, cliente });
    }
    const volcado = await volcadoAuditoria();
    const prohibidos = [
      ...FORMAS_TEL_A,
      TEL_A,
      '3001110201',
      TEL_SIN_FICHA,
      '3001110206',
      sellador.hash(TEL_A),
      sellador.hash(TEL_SIN_FICHA),
      'María',
      'maria',
      'Peña',
      'pena',
      'angela',
      'munoz',
      'Rodríguez',
      'rodriguez',
    ];
    for (const texto of prohibidos) assert.equal(volcado.includes(texto), false, `«${texto}» quedó en la auditoría`);
    for (const texto of ['TXTPAC', 'TXTAG']) assert.equal(volcado.includes(texto), false, `«${texto}» (texto de la conversación) quedó en la auditoría`);
  });

  it('la lista por GET no acepta el cliente (iría en la URL) y la búsqueda exige a quién buscar', async () => {
    const ctx = await persona(cuentaChatwoot, 'IA');
    await assert.rejects(casos().listar(ctx, { ...RANGO, cliente: '3001110201' }), ErrorValidacion);
    await assert.rejects(casos().buscar(ctx, { ...RANGO }), ErrorValidacion);
    await assert.rejects(casos().buscar(ctx, { ...RANGO, cliente: '' }), ErrorValidacion);
    await assert.rejects(casos().buscar(ctx, [] as never), ErrorValidacion);
    await assert.rejects(casos().buscar(ctx, { ...RANGO, cliente: '300 12' }), ErrorValidacion);
  });

  it('sin permiso, 403 antes de abrir un solo nombre o leer Chatwoot', async () => {
    const antes = { aperturas, lecturas };
    for (const rol of [null, 'PROFESIONAL', 'RECEPCION', 'ASESOR', 'AUDITORIA']) {
      const ctx = await persona(cuentaChatwoot, rol);
      await assert.rejects(casos().buscar(ctx, { ...RANGO, cliente: 'maria' }), ErrorProhibido, String(rol));
    }
    assert.deepEqual({ aperturas, lecturas }, antes);
  });
});

//*****************************************************************//
//****  Informe mensual                                         ****//
//*****************************************************************//

/** Marcas con ids, comentarios y autores únicos: el CSV no puede llevar ninguno. */
const COMENTARIO = 'COMENTARIO-QWZ debía decir otra cosa';
const AUTOR = 'Supervisora NOMBREUNICO-KQ [EJEMPLO]';
let siguienteMensaje = 88800000;

async function marca(
  cuentaId: string,
  autor: string,
  categoria: string,
  bandeja: number | null,
  marcadaEn: string,
  atendidaEn: string | null = null,
): Promise<void> {
  siguienteMensaje += 1;
  await pg.query(
    `INSERT INTO correcciones_agente (id, cuenta_id, chatwoot_conversacion_id, chatwoot_mensaje_id, chatwoot_bandeja_id, respondida_en,
       categoria, comentario, marcada_por, marcada_en, atendida_por, atendida_en)
     VALUES ($1, $2, 734501, $3, $4, $5, $6, $7, $8, $5, $9, $10)`,
    [randomUUID(), cuentaId, siguienteMensaje, bandeja, marcadaEn, categoria, COMENTARIO, autor, atendidaEn ? autor : null, atendidaEn],
  );
}

const fila = (informe: InformeCorreccionesIa, mes: string, bandejaId: number | null, categoria: string) =>
  informe.filas.find(f => f.mes === mes && f.bandejaId === bandejaId && f.categoria === categoria);

describe('respuestas de la IA · informe mensual de correcciones', () => {
  before(async () => {
    const autor = await crearUsuario(pg, cuentaChatwoot, AUTOR, ['SUPERVISOR']);
    const autorOtra = await crearUsuario(pg, otraCuenta, AUTOR, ['SUPERVISOR']);
    // 22:00 en la zona del negocio, aunque en UTC ya sea.
    await marca(cuentaChatwoot, autor, 'alucinacion', 4, '2026-10-01T03:00:00Z');
    // 00:30 en la zona del negocio; atendida 30 min después.
    await marca(cuentaChatwoot, autor, 'alucinacion', 4, '2026-10-01T05:30:00Z', '2026-10-01T06:00:00Z');
    // 18:00; atendida 90 min después.
    await marca(cuentaChatwoot, autor, 'alucinacion', 4, '2026-10-31T23:00:00Z', '2026-11-01T00:30:00Z');
    // 23:59 en la zona del negocio, aunque en UTC ya sea. Sin atender.
    await marca(cuentaChatwoot, autor, 'tono', 7, '2026-11-01T04:59:00Z');
    // 00:00 en la zona del negocio; atendida un día después.
    await marca(cuentaChatwoot, autor, 'precio_revelado', 4, '2026-11-01T05:00:00Z', '2026-11-02T05:00:00Z');
    // Sin bandeja (la conversación no tenía bandeja al marcar).
    await marca(cuentaChatwoot, autor, 'otro', null, '2026-10-15T15:00:00Z');
    // Otra cuenta, con una bandeja cuyo nombre parece una fórmula.
    await marca(otraCuenta, autorOtra, 'tono', 9, '2026-10-10T15:00:00Z');
  });

  it('cuenta por mes del negocio, no de UTC: a las 22:00 es septiembre y a las 23:59 es octubre', async () => {
    const ctx = await persona(cuentaChatwoot, 'SUPERVISOR');
    const informe = await casos().informe(ctx, { desde: '2026-09', hasta: '2026-11' });
    assert.deepEqual(informe.meses, ['2026-09', '2026-10', '2026-11']);
    assert.deepEqual(
      informe.porMes.map(m => [m.mes, m.marcadas, m.atendidas, m.pendientes]),
      [
        ['2026-09', 1, 0, 1],
        ['2026-10', 4, 2, 2],
        ['2026-11', 1, 1, 0],
      ],
    );
    const octubre = await casos().informe(ctx, { desde: '2026-10', hasta: '2026-10' });
    assert.equal(octubre.total.marcadas, 4, 'ni la del del negocio ni la del del negocio');
    assert.deepEqual(octubre.porMes.map(m => m.mes), ['2026-10']);
  });

  it('por bandeja y categoría, con atendidas, pendientes y minutos hasta atender (mediana y promedio)', async () => {
    const ctx = await persona(cuentaChatwoot, 'IA');
    const informe = await casos().informe(ctx, { desde: '2026-09', hasta: '2026-11' });
    assert.deepEqual(fila(informe, '2026-10', 4, 'alucinacion'), {
      mes: '2026-10',
      bandejaId: 4,
      bandeja: 'WhatsApp [EJEMPLO]',
      categoria: 'alucinacion',
      marcadas: 2,
      atendidas: 2,
      pendientes: 0,
      minutosHastaAtenderMediana: 30,
      minutosHastaAtenderPromedio: 60,
    });
    assert.equal(fila(informe, '2026-10', 7, 'tono')?.pendientes, 1);
    assert.equal(fila(informe, '2026-10', 7, 'tono')?.minutosHastaAtenderMediana, null, 'sin atendidas no hay tiempo');
    assert.equal(fila(informe, '2026-10', null, 'otro')?.bandeja, 'Sin bandeja');
    assert.equal(fila(informe, '2026-11', 4, 'precio_revelado')?.minutosHastaAtenderMediana, 24 * 60);
    assert.equal(fila(informe, '2026-09', 4, 'alucinacion')?.marcadas, 1);
    assert.equal(informe.filas.length, 5);
    assert.deepEqual(
      [...informe.filas].map(f => f.mes),
      [...informe.filas].map(f => f.mes).sort(),
      'por mes, en orden',
    );
  });

  it('los totales salen de las marcas, no de sumar a mano: por categoría (todas, también en cero) y general', async () => {
    const ctx = await persona(cuentaChatwoot, 'SUPERVISOR');
    const informe = await casos().informe(ctx, { desde: '2026-09', hasta: '2026-11' });
    assert.deepEqual(informe.porCategoria.map(c => c.categoria), [...CATEGORIAS_CORRECCION_IA]);
    assert.deepEqual(
      Object.fromEntries(informe.porCategoria.map(c => [c.categoria, c.marcadas])),
      { falta_informacion: 0, alucinacion: 3, precio_revelado: 1, tono: 1, especializado_sin_escalar: 0, otro: 1 },
    );
    assert.deepEqual(informe.total, {
      marcadas: 6,
      atendidas: 3,
      pendientes: 3,
      minutosHastaAtenderMediana: 90,
      minutosHastaAtenderPromedio: Math.round((30 + 90 + 1440) / 3),
    });
    assert.equal(informe.porMes.reduce((n, m) => n + m.marcadas, 0), informe.total.marcadas);
    assert.equal(informe.filas.reduce((n, f) => n + f.marcadas, 0), informe.total.marcadas);
  });

  it('filtra por bandeja y es de la cuenta: la otra cuenta solo ve la suya', async () => {
    const ctx = await persona(cuentaChatwoot, 'SUPERVISOR');
    const web = await casos().informe(ctx, { desde: '2026-09', hasta: '2026-11', bandeja: '7' });
    assert.equal(web.bandeja, 7);
    assert.deepEqual(web.filas.map(f => [f.mes, f.categoria, f.marcadas]), [['2026-10', 'tono', 1]]);
    const deOtra = await casos().informe(await persona(otraCuenta, 'ADMIN'), { desde: '2026-09', hasta: '2026-11' });
    assert.equal(deOtra.total.marcadas, 1);
    assert.equal((await casos().informe(ctx, { desde: '2026-09', hasta: '2026-11', bandeja: '9' })).total.marcadas, 0);
  });

  it('por defecto, los últimos 6 meses del negocio contando el actual; valida el formato y el tope de 24 meses', async () => {
    // 22:00 en la zona del negocio = en UTC: el mes actual es octubre.
    const ahora = Date.parse('2026-11-01T03:00:00Z');
    const rango = leerRangoMeses({}, ahora);
    assert.equal(rango.hasta, '2026-10');
    assert.equal(rango.desde, '2026-05');
    assert.equal(rango.meses.length, 6);
    assert.equal(mesBogota(ahora), '2026-10');
    assert.equal(sumarMeses('2026-01', -1), '2025-12');
    assert.equal(sumarMeses('2026-12', 1), '2027-01');
    assert.equal(leerRangoMeses({ desde: '2024-11', hasta: '2026-10' }, ahora).meses.length, 24);
    for (const malo of [{ desde: '2026-13' }, { hasta: '2026-1' }, { desde: '2026-11', hasta: '2026-10' }, { desde: '2024-10', hasta: '2026-10' }]) {
      assert.throws(() => leerRangoMeses(malo, ahora), ErrorValidacion, JSON.stringify(malo));
    }
    const ctx = await persona(cuentaChatwoot, 'SUPERVISOR');
    await assert.rejects(casos().informe(ctx, { bandeja: 'abc' }), ErrorValidacion);
    await assert.rejects(casos().informeCsv(ctx, { separador: '|' }), ErrorValidacion);
    const porDefecto = await casos().informe(ctx, {}, ahora);
    assert.deepEqual(porDefecto.meses, ['2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10']);
    assert.equal(porDefecto.total.marcadas, 5, 'de mayo a octubre del negocio: todas menos la del ');
  });

  it('el CSV no lleva textos, comentarios, nombres de personas ni ids de conversación o mensaje', async () => {
    const ctx = await persona(cuentaChatwoot, 'SUPERVISOR');
    const { nombre, csv } = await casos().informeCsv(ctx, { desde: '2026-09', hasta: '2026-11' });
    assert.equal(nombre, 'correcciones-ia-2026-09-a-2026-11.csv');
    assert.ok(csv.startsWith('﻿'), 'BOM para Excel');
    const lineas = csv.slice(1).split('\r\n');
    assert.equal(lineas[0], COLUMNAS_CSV_INFORME.map(c => `"${c}"`).join(','));
    const informe = await casos().informe(ctx, { desde: '2026-09', hasta: '2026-11' });
    assert.equal(lineas.length, informe.filas.length + 1, 'una línea por fila del informe');
    assert.ok(lineas.includes('"2026-10","4","WhatsApp [EJEMPLO]","alucinacion","Inventó algo","2","2","0","30","60"'), lineas.join('\n'));
    const prohibidos = [COMENTARIO, 'COMENTARIO', AUTOR, 'NOMBREUNICO', '734501', '88800', 'TXTPAC', 'TXTAG', 'María', 'maria', TEL_A, '3001110201'];
    for (const texto of prohibidos) assert.equal(csv.includes(texto), false, `«${texto}» está en el CSV`);
    const usuarios = (await pg.query<{ nombre_completo: string; email: string }>(`SELECT nombre_completo, email FROM usuarios`)).rows;
    for (const u of usuarios) {
      assert.equal(csv.includes(u.nombre_completo), false, `nombre de usuario «${u.nombre_completo}» en el CSV`);
      assert.equal(csv.includes(u.email), false, 'correo de usuario en el CSV');
    }

    const traza = (await auditoriaDe(pg, 'informe_correcciones_ia_exportado')).filter(t => t.actor_id === ctx.actor.id);
    assert.equal(traza.length, 1, 'cada descarga queda en la auditoría');
    assert.deepEqual(traza[0]!.despues, { desde: '2026-09', hasta: '2026-11', bandeja: null, filas: 5, marcadas: 6, separador: ',' });
  });

  it('el CSV con «;» y una bandeja cuyo nombre parece fórmula: se neutraliza', async () => {
    const ctx = await persona(otraCuenta, 'ADMIN');
    const { csv } = await casos().informeCsv(ctx, { desde: '2026-10', hasta: '2026-10', separador: ';' });
    const lineas = csv.slice(1).split('\r\n');
    assert.equal(lineas[0], COLUMNAS_CSV_INFORME.map(c => `"${c}"`).join(';'));
    assert.equal(lineas[1], `"2026-10";"9";"'=HYPERLINK(""https://x.ejemplo.invalid"") [EJEMPLO]";"tono";"Tono";"1";"0";"1";"";""`);
  });

  it('sin `ia:gestionar`, 403 (también ASESOR y AUDITORÍA, desde la 074); IA sí lo ve; el informe no lee Chatwoot', async () => {
    const antes = lecturas;
    for (const rol of [null, 'PROFESIONAL', 'RECEPCION', 'ASESOR', 'AUDITORIA']) {
      const ctx = await persona(cuentaChatwoot, rol);
      await assert.rejects(casos().informe(ctx, {}), ErrorProhibido, String(rol));
      await assert.rejects(casos().informeCsv(ctx, {}), ErrorProhibido, String(rol));
    }
    const conPermiso = await persona(cuentaChatwoot, 'IA');
    assert.equal((await casos().informe(conPermiso, { desde: '2026-09', hasta: '2026-11' })).total.marcadas, 6);
    assert.equal(lecturas, antes);
  });
});

//*****************************************************************//
//****  Por HTTP                                                ****//
//*****************************************************************//

describe('respuestas de la IA · búsqueda e informe por HTTP', () => {
  let app: INestApplication;
  let base: string;

  before(async () => {
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token, rol: 'user' }) } as never, comoBaseDatos(pg) as never);
    @Module({
      controllers: [ControladorRespuestasIa],
      providers: [
        { provide: CasosRespuestasIa, useValue: casos() },
        { provide: APP_GUARD, useValue: guardia },
      ],
    })
    class ModuloPrueba {}
    app = await NestFactory.create(ModuloPrueba, { logger: false });
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new FiltroErrores());
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });
  after(async () => {
    await app?.close();
  });

  async function pedir(metodo: 'GET' | 'POST', ruta: string, usuarioId: string, cuerpo?: unknown) {
    const r = await fetch(`${base}/api/${ruta}`, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${usuarioId}` },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    return { estado: r.status, json: (await r.json()) as Record<string, unknown> };
  }

  it('POST /respuestas-ia/busqueda responde 200 con la lista; por GET con el cliente en la URL, 422', async () => {
    const asesora = (await persona(cuentaChatwoot, 'IA')).actor.id;
    const ok = await pedir('POST', 'respuestas-ia/busqueda', asesora, { ...RANGO, cliente: '+57 300 111 0201' });
    assert.equal(ok.estado, 200, JSON.stringify(ok.json));
    assert.deepEqual(idsDe(ok.json as never), [201, 202]);
    assert.equal((await pedir('GET', 'respuestas-ia?cliente=3001110201', asesora)).estado, 422);
    assert.equal((await pedir('POST', 'respuestas-ia/busqueda', asesora, { cliente: 'ab' })).estado, 422);
  });

  it('GET /respuestas-ia/informe y /informe/csv; 403 sin permiso', async () => {
    const supervisora = (await persona(cuentaChatwoot, 'SUPERVISOR')).actor.id;
    const informe = await pedir('GET', 'respuestas-ia/informe?desde=2026-09&hasta=2026-11', supervisora);
    assert.equal(informe.estado, 200, JSON.stringify(informe.json));
    assert.equal((informe.json['total'] as { marcadas: number }).marcadas, 6);
    const csv = await pedir('GET', 'respuestas-ia/informe/csv?desde=2026-09&hasta=2026-11&separador=%3B', supervisora);
    assert.equal(csv.estado, 200, JSON.stringify(csv.json));
    assert.equal(csv.json['nombre'], 'correcciones-ia-2026-09-a-2026-11.csv');
    assert.ok(String(csv.json['csv']).includes('"mes";"bandeja_id"'));
    const profesional = (await persona(cuentaChatwoot, 'PROFESIONAL')).actor.id;
    for (const [metodo, ruta, cuerpo] of [
      ['GET', 'respuestas-ia/informe', undefined],
      ['GET', 'respuestas-ia/informe/csv', undefined],
      ['POST', 'respuestas-ia/busqueda', { cliente: 'maria' }],
    ] as const) {
      assert.equal((await pedir(metodo, ruta, profesional, cuerpo)).estado, 403, ruta);
    }
  });
});
