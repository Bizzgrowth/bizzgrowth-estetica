import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { SENALES_POSIBLE_CLIENTE, textoMotivoPosibleCliente } from '../../contratos/src/index';
import { CasosCrm } from '../src/modulos/crm/casos-crm';
import type { MensajesConversacion } from '../src/modulos/crm/sincronizador-chatwoot';
import { CasosPosiblesClientes } from '../src/modulos/posibles-clientes/casos-posibles-clientes';
import { juntarMotivos, senalesDeMensaje } from '../src/modulos/posibles-clientes/reglas-posibles-clientes';
import { Auditor } from '../src/nucleo/auditor';
import { Cifrador } from '../src/nucleo/cifrador';
import type { Contexto } from '../src/nucleo/contexto';
import { ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { auditoriaDe, baseConTransaccion, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * (lista única fila 63): «Posibles clientes» desde Chatwoot.
 * 1. Las señales (puras): las de mejor precisión del análisis, atadas a este negocio; las imprecisas no.
 *  2. Detectar es repetible: la misma lectura dos veces no cambia nada; nunca se guarda el texto; un lead ya cliente o
 *     sin lead no se propone.
 * 3. Nada se convierte solo; «Pasar a cliente» usa la lógica única de (origen `posibles`); «Descartar» se queda.
 *  4. Ver y actuar piden Clientes y Leads; la asesora ve solo los suyos.
 * Frases y datos inventados ([EJEMPLO]).
 */

const asesora = (texto: string, privado = false) => senalesDeMensaje({ texto, autor: 'asesora', privado });
const persona = (texto: string) => senalesDeMensaje({ texto, autor: 'cliente', privado: false });

describe('las señales', () => {
  it('la asesora confirma o agenda la cita (no cuando pregunta o la ofrece)', () => {
    assert.deepEqual(asesora('Listo, tu cita quedó confirmada para el martes a las 3 pm.'), ['asesora_confirmo_cita']);
    assert.deepEqual(asesora('Le agendamos su asesoría con la doctora.'), ['asesora_confirmo_cita']);
    assert.deepEqual(asesora('Queda agendada para el 12 de noviembre.'), ['asesora_confirmo_cita']);
    assert.deepEqual(asesora('¿Te agendo la cita para mañana?'), []);
    assert.deepEqual(asesora('Si quieres te agendamos una cita.'), []);
    assert.deepEqual(asesora('Tu cita quedó confirmada', true), [], 'una nota privada no confirma una cita');
  });

  it('la nota privada «CLIENTE ANTIGUA» (solo en notas privadas)', () => {
    assert.deepEqual(asesora('CLIENTE ANTIGUA, viene por retoque', true), ['nota_cliente_antigua']);
    assert.deepEqual(asesora('Ya es cliente del negocio', true), ['nota_cliente_antigua']);
    assert.deepEqual(asesora('Cliente antigua', false), []);
  });

  it('la persona cuenta que ya se atendió AQUÍ; sin decir dónde o «soy cliente nueva», no', () => {
    assert.deepEqual(persona('Hola, yo me lo hice con ustedes en agosto'), ['dice_atendida_en_el_negocio']);
    assert.deepEqual(persona('Soy cliente de la doctora desde el año pasado'), ['dice_atendida_en_el_negocio']);
    assert.deepEqual(persona('Me hice la plan hace un año'), [], 'sin decir dónde: muchas fueron a otro negocio');
    assert.deepEqual(persona('Soy cliente nueva'), [], 'el botón del anuncio');
    assert.deepEqual(persona('Tengo cita el jueves'), [], '«tengo cita»: casi siempre una asesoría apartada');
  });

  it('ficha del cliente, abono, asesoría previa y control', () => {
    assert.deepEqual(persona('Quisiera saber qué dice mi ficha del cliente'), ['dice_historia_o_abono']);
    assert.deepEqual(persona('Ya hice el abono ayer'), ['dice_historia_o_abono']);
    assert.deepEqual(persona('Ya fui a asesoría la semana pasada'), ['dice_asesoria_previa']);
    assert.deepEqual(persona('Me toca el control este mes'), ['dice_control']);
    assert.deepEqual(persona('¿Cuánto vale el control?'), [], 'una pregunta no cuenta');
  });

  it('el motivo no dice nada de salud: solo quién, qué en general y la fecha', () => {
    for (const senal of SENALES_POSIBLE_CLIENTE) {
      const texto = textoMotivoPosibleCliente(senal, '2026-11-12T15:00:00Z');
      assert.match(texto, /12 de noviembre de 2026/);
      assert.doesNotMatch(texto, /plan|membresía|servicio-x|paquete|avanzado/i);
    }
    assert.equal(textoMotivoPosibleCliente('asesora_confirmo_cita', '2026-11-12T15:00:00Z'), 'La asesora confirmó su cita el 12 de noviembre de 2026.');
  });

  it('juntar motivos: una entrada por señal, la más reciente, en orden de fuerza; lo desconocido se descarta', () => {
    const juntos = juntarMotivos(
      [{ senal: 'dice_control', en: '2026-11-05T00:00:00Z', conversacion: 1 }, { senal: 'otra', en: '2026-11-05T00:00:00Z', conversacion: 1 }],
      [
        { senal: 'dice_control', en: '2026-11-10T00:00:00Z', conversacion: 2 },
        { senal: 'asesora_confirmo_cita', en: '2026-11-01T00:00:00Z', conversacion: 2 },
      ],
    );
    assert.deepEqual(juntos.map(m => [m.senal, m.conversacion]), [['asesora_confirmo_cita', 2], ['dice_control', 2]]);
  });
});

const cifrador = new Cifrador({ cifradoClave: randomBytes(32) } as never);
const sellador = { hash: (t: string) => `h:${t}` };
let pg: PGlite;
let cuentaId = '';
let admin: Contexto;
let asesoraCtx: Contexto;
let asesoraId = '';
let recepcion: Contexto;
let n = 200;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  admin = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Gestión [EJEMPLO]', ['ADMIN']));
  asesoraId = await crearUsuario(pg, cuentaId, 'Asesora [EJEMPLO]', ['ASESOR']);
  asesoraCtx = contextoDe(cuentaId, asesoraId);
  recepcion = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Recepción [EJEMPLO]', ['RECEPCION']));
});

after(async () => {
  await pg.close();
});

const db = () => baseConTransaccion(pg);
const crm = () => new CasosCrm(db() as never, cifrador as never, sellador as never, new Auditor(db() as never) as never);
const casos = () => new CasosPosiblesClientes(db() as never, cifrador as never, new Auditor(db() as never), crm(), null);

async function lead(datos: { nombres?: string | null; asignadoA?: string | null } = {}): Promise<{ id: string; tel: string }> {
  const id = randomUUID();
  const tel = `+57300000${String(n++).padStart(4, '0')}`;
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, nombres_cifrado, primer_apellido_cifrado, asignado_a)
     VALUES ($1,$2,$3,$4,$5,'whatsapp','nuevo',$6,$7,$8)`,
    [
      id,
      cuentaId,
      cifrador.cifrar('Perfil de WhatsApp [EJEMPLO]'),
      cifrador.cifrar(tel),
      sellador.hash(tel),
      cifrador.sellar(datos.nombres === undefined ? 'Ana [EJEMPLO]' : datos.nombres),
      cifrador.sellar(datos.nombres === null ? null : 'Ejemplo'),
      datos.asignadoA ?? null,
    ],
  );
  return { id, tel };
}

function lectura(tel: string, mensajes: MensajesConversacion['mensajes'], conversacionId = 77): MensajesConversacion {
  return { conversacionId, bandejaId: 6, identidadHash: sellador.hash(tel), porTelefono: true, mensajes };
}

const CONFIRMA = { id: 1, en: Date.parse('2026-11-12T15:00:00Z'), texto: 'Tu cita quedó confirmada para el jueves.', autor: 'asesora' as const, privado: false };

describe('detectar (repetible, sin texto)', () => {
  it('una señal propone al lead; la misma lectura otra vez no cambia nada; el texto no se guarda', async () => {
    const { id, tel } = await lead();
    assert.equal(await casos().registrar(lectura(tel, [CONFIRMA]), cuentaId), 1);
    assert.equal(await casos().registrar(lectura(tel, [CONFIRMA]), cuentaId), 0, 'idempotente: al arrancar se relee todo');
    const fila = (await pg.query<{ motivos: unknown; estado: string }>(`SELECT motivos, estado FROM posibles_clientes WHERE lead_id = $1`, [id])).rows[0]!;
    assert.equal(fila.estado, 'propuesto');
    assert.deepEqual(fila.motivos, [{ senal: 'asesora_confirmo_cita', en: '2026-11-12T15:00:00.000Z', conversacion: 77 }]);
    assert.doesNotMatch(JSON.stringify(fila.motivos), /jueves|confirmada/);
    const lista = await casos().listar(admin);
    const item = lista.items.find(i => i.leadId === id)!;
    assert.equal(item.nombre, 'Ana [EJEMPLO] Ejemplo');
    assert.deepEqual(item.motivos.map(m => m.texto), ['La asesora confirmó su cita el 12 de noviembre de 2026.']);
  });

  it('sin señales, sin lead o con un cliente con ese celular: no se propone nada', async () => {
    const { tel } = await lead();
    assert.equal(await casos().registrar(lectura(tel, [{ ...CONFIRMA, texto: 'Hola, ¿en qué te ayudo?' }]), cuentaId), 0);
    assert.equal(await casos().registrar(lectura('+573009999999', [CONFIRMA]), cuentaId), 0);
    const otro = await lead();
    await pg.query(
      `INSERT INTO clientes (id, cuenta_id, nombres_cifrado, primer_apellido_cifrado, telefono_cifrado, telefono_hash) VALUES ($1,$2,'x','y','z',$3)`,
      [randomUUID(), cuentaId, sellador.hash(otro.tel)],
    );
    assert.equal(await casos().registrar(lectura(otro.tel, [CONFIRMA]), cuentaId), 0);
  });

  it('nada se convierte solo: detectar no crea clientes ni toca el lead', async () => {
    const { id, tel } = await lead();
    const antes = (await pg.query(`SELECT count(*)::int AS n FROM clientes`)).rows[0];
    await casos().registrar(lectura(tel, [CONFIRMA]), cuentaId);
    assert.deepEqual((await pg.query(`SELECT count(*)::int AS n FROM clientes`)).rows[0], antes);
    assert.equal((await pg.query<{ estado: string }>(`SELECT estado FROM leads WHERE id = $1`, [id])).rows[0]!.estado, 'nuevo');
    const codigo = readFileSync(join(__dirname, '..', 'src', 'modulos', 'posibles-clientes', 'casos-posibles-clientes.ts'), 'utf8');
    const registrar = codigo.slice(codigo.indexOf('async registrar('), codigo.indexOf('async listar('));
    assert.doesNotMatch(registrar, /pasarAClienteDe|INSERT INTO clientes/);
  });
});

describe('revisar: pasar a cliente o descartar', () => {
  it('«Pasar a cliente» usa la lógica única (origen posibles) y deja la propuesta convertida', async () => {
    const { id, tel } = await lead();
    await casos().registrar(lectura(tel, [CONFIRMA]), cuentaId);
    const propuesta = (await casos().listar(admin)).items.find(i => i.leadId === id)!;
    const r = await casos().pasar(admin, propuesta.id);
    assert.equal(r.resultado, 'creado');
    const leadFila = (await pg.query<{ estado: string; cliente_id: string }>(`SELECT estado, cliente_id FROM leads WHERE id = $1`, [id])).rows[0]!;
    assert.equal(leadFila.estado, 'convertido');
    assert.equal(leadFila.cliente_id, r.clienteId);
    assert.ok((await auditoriaDe(pg, 'lead_convertido')).some(a => a.recurso_id === id && a.despues.origen === 'posibles'));
    assert.ok(!(await casos().listar(admin)).items.some(i => i.id === propuesta.id), 'ya no espera revisión');
    assert.ok((await casos().listar(admin, { estado: 'convertido' })).items.some(i => i.id === propuesta.id));
  });

  it('si faltan datos, 422 con lo que falta y la propuesta sigue', async () => {
    const { id, tel } = await lead({ nombres: null });
    await casos().registrar(lectura(tel, [CONFIRMA]), cuentaId);
    const propuesta = (await casos().listar(admin)).items.find(i => i.leadId === id)!;
    assert.equal(propuesta.nombre, 'Perfil de WhatsApp [EJEMPLO]');
    await assert.rejects(casos().pasar(admin, propuesta.id), ErrorValidacion);
    assert.ok((await casos().listar(admin)).items.some(i => i.id === propuesta.id));
  });

  it('«Descartar» se queda aunque lleguen otras señales', async () => {
    const { id, tel } = await lead();
    await casos().registrar(lectura(tel, [CONFIRMA]), cuentaId);
    const propuesta = (await casos().listar(admin)).items.find(i => i.leadId === id)!;
    await casos().descartar(admin, propuesta.id);
    await casos().registrar(lectura(tel, [{ id: 9, en: Date.parse('2026-11-20T12:00:00Z'), texto: 'CLIENTE ANTIGUA', autor: 'asesora', privado: true }]), cuentaId);
    assert.ok(!(await casos().listar(admin)).items.some(i => i.id === propuesta.id));
    assert.ok((await casos().listar(admin, { estado: 'descartado' })).items.some(i => i.id === propuesta.id));
    await assert.rejects(casos().pasar(admin, propuesta.id), /Ya se descartó/);
  });

  it('sin Leads (Recepción) no se ve ni se actúa; la asesora ve sus leads y los sin asesora, nunca los de otra', async () => {
    await assert.rejects(casos().listar(recepcion), ErrorProhibido);
    const suyo = await lead({ asignadoA: asesoraId });
    await casos().registrar(lectura(suyo.tel, [CONFIRMA]), cuentaId);
    const otraAsesora = await crearUsuario(pg, cuentaId, 'Otra asesora [EJEMPLO]', ['ASESOR']);
    const deOtra = await lead({ asignadoA: otraAsesora });
    await casos().registrar(lectura(deOtra.tel, [CONFIRMA]), cuentaId);
    const lista = await casos().listar(asesoraCtx);
    assert.ok(lista.items.some(i => i.leadId === suyo.id));
    assert.ok(!lista.items.some(i => i.leadId === deOtra.id), 'nunca el de otra asesora (ámbito «propios»)');
    const ajena = (await casos().listar(admin)).items.find(i => i.leadId === deOtra.id)!;
    await assert.rejects(casos().descartar(asesoraCtx, ajena.id), /No encontramos ese posible cliente/);
  });
});
