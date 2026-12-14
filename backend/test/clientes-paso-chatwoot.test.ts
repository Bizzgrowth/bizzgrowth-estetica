import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import type { INestApplication } from '@nestjs/common';
import { AVISO_SIN_CLIENTES, AVISO_SIN_USUARIO_CRM } from '../src/modulos/chatwoot-botones/ficha-contacto';
import { olvidarSesionesChatwoot } from '../src/modulos/chatwoot-botones/sesion-chatwoot';
import { Cifrador } from '../src/nucleo/cifrador';
import { auditoriaDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';
import { chatwootFalso, levantarPanel, sellador, SESION_AGENTE, type ChatwootFalso } from './apoyo-panel-chatwoot';

/**
 * «Pasar a cliente» desde el panel «Contacto» de Chatwoot, con un Chatwoot falso en 127.0.0.1.
 * Quien lo pulsa (la asesora 9 de Chatwoot) necesita estar vinculada a su usuario del CRM y que ese usuario tenga
 * Clientes; la ficha dice por qué no se puede y, si se puede, qué hará. El paso es el del CRM (origen `chatwoot`, con
 * el usuario del CRM y el id de Chatwoot en la auditoría). Datos inventados ([EJEMPLO]).
 */

const cifrador = new Cifrador({ cifradoClave: randomBytes(32) } as never);
const CHATWOOT_ASESORA = 9;

let pg: PGlite;
let chatwoot: ChatwootFalso;
let app: INestApplication;
let base = '';
let cuentaId = '';
let n = 0;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  chatwoot = await chatwootFalso();
  ({ app, base } = await levantarPanel(pg, chatwoot, null, {}, { cifrador }));
});

after(async () => {
  await app.close();
  await chatwoot.cerrar();
  await pg.close();
});

beforeEach(async () => {
  olvidarSesionesChatwoot();
  await pg.query(`DELETE FROM usuarios_chatwoot`);
});

/** Un lead con su conversación en la bandeja 4 y sus datos de la ficha (056) cifrados. */
async function leadConConversacion(apellido: string | null = 'Ejemplo'): Promise<{ id: string; conv: number }> {
  n += 1;
  const conv = 800 + n;
  const tel = `+57300000${String(800 + n).padStart(4, '0')}`;
  const id = randomUUID();
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, nombres_cifrado, primer_apellido_cifrado)
     VALUES ($1,$2,$3,$4,$5,'whatsapp','nuevo',$6,$7)`,
    [id, cuentaId, cifrador.cifrar('Perfil [EJEMPLO]'), cifrador.cifrar(tel), sellador.hash(tel), cifrador.cifrar('Sofía'), cifrador.sellar(apellido)],
  );
  chatwoot.convs.push({ id: conv, inbox_id: 4, status: 'open', telefono: tel });
  return { id, conv };
}

async function vincular(roles: string[]): Promise<string> {
  const usuario = await crearUsuario(pg, cuentaId, 'Asesora [EJEMPLO]', roles);
  await pg.query(`INSERT INTO usuarios_chatwoot (cuenta_id, usuario_id, chatwoot_user_id) VALUES ($1,$2,$3)`, [cuentaId, usuario, CHATWOOT_ASESORA]);
  return usuario;
}

const ficha = async (conversacion: number) => {
  const r = await fetch(`${base}/api/chatwoot-botones/ficha?conversacion=${conversacion}`, { headers: SESION_AGENTE });
  assert.equal(r.status, 200);
  return (await r.json()) as any;
};
const pasar = (conversacion: number) =>
  fetch(`${base}/api/chatwoot-botones/ficha/pasar-a-cliente`, { method: 'POST', headers: { ...SESION_AGENTE, 'Content-Type': 'application/json' }, body: JSON.stringify({ conversacion }) });

describe('«Pasar a cliente» desde Chatwoot', () => {
  it('sin vínculo con un usuario del CRM, o sin Clientes: no se ofrece, dice por qué y el POST no hace nada', async () => {
    const l = await leadConConversacion();
    assert.deepEqual((await ficha(l.conv)).pasarACliente, { puede: false, motivo: AVISO_SIN_USUARIO_CRM, plan: null });
    let r = await pasar(l.conv);
    assert.equal(r.status, 422);
    assert.equal(((await r.json()) as any).errores.general, AVISO_SIN_USUARIO_CRM);

    await vincular(['ETIQUETAS']);
    assert.equal((await ficha(l.conv)).pasarACliente.motivo, AVISO_SIN_CLIENTES);
    r = await pasar(l.conv);
    assert.equal(r.status, 422);
    assert.equal((await pg.query<{ estado: string }>(`SELECT estado FROM leads WHERE id = $1`, [l.id])).rows[0]!.estado, 'nuevo');
  });

  it('con Clientes: dice qué hará; al pulsarlo crea el cliente, la ficha ya es de cliente y la auditoría dice quién (CRM y Chatwoot)', async () => {
    const usuario = await vincular(['ASESOR']);
    const l = await leadConConversacion();
    const antes = (await ficha(l.conv)).pasarACliente;
    assert.equal(antes.puede, true);
    assert.equal(antes.plan.accion, 'crear');
    assert.equal(antes.plan.datos.nombres, 'Sofía');
    const r = await pasar(l.conv);
    assert.equal(r.status, 200);
    const cuerpo = (await r.json()) as any;
    assert.equal(cuerpo.resultado.resultado, 'creado');
    assert.equal(cuerpo.ficha.persona.tipo, 'cliente');
    assert.equal(cuerpo.ficha.pasarACliente, null);
    const conv = (await auditoriaDe(pg, 'lead_convertido')).find(a => a.recurso_id === l.id)!;
    assert.deepEqual([conv.actor_id, conv.despues.origen, conv.despues.chatwootUsuarioId], [usuario, 'chatwoot', CHATWOOT_ASESORA]);
    const creada = await pg.query<{ creado_por: string | null }>(`SELECT creado_por::text FROM clientes WHERE id = $1`, [cuerpo.resultado.clienteId]);
    assert.deepEqual(creada.rows, [{ creado_por: usuario }], 'la creó el usuario del CRM vinculado a quien la pasó');
  });

  it('si al lead le falta el apellido: lo dice y el POST responde 422 sin crear nada', async () => {
    await vincular(['ASESOR']);
    const l = await leadConConversacion(null);
    const oferta = (await ficha(l.conv)).pasarACliente;
    assert.equal(oferta.puede, false);
    assert.match(oferta.motivo, /Falta primer apellido/);
    const r = await pasar(l.conv);
    assert.equal(r.status, 422);
    assert.match(((await r.json()) as any).errores.general, /Falta primer apellido/);
    assert.equal((await pg.query(`SELECT 1 FROM clientes WHERE cuenta_id = $1`, [cuentaId])).rows.length, 1, 'solo el de la prueba anterior');
  });
});
