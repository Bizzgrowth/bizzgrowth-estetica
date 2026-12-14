import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import type { INestApplication } from '@nestjs/common';
import { hoyColombia, sumarDias } from '../../contratos/src/index';
import { AVISO_SEGUIMIENTO_SIN_USUARIO, AVISO_SIN_CLIENTES } from '../src/modulos/chatwoot-botones/ficha-contacto';
import { olvidarSesionesChatwoot } from '../src/modulos/chatwoot-botones/sesion-chatwoot';
import { CasosTareasContacto } from '../src/modulos/crm/casos-tareas-contacto';
import { Auditor } from '../src/nucleo/auditor';
import { BaseDatos } from '../src/nucleo/base-datos';
import { Cifrador } from '../src/nucleo/cifrador';
import { auditoriaDe, crearCitaDirecta, crearCuenta, crearProfesional, crearCliente, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';
import { chatwootFalso, levantarPanel, sellador, SESION_AGENTE, type ChatwootFalso } from './apoyo-panel-chatwoot';

/**
 * Llamadas y tareas desde la ficha del panel «Contacto» de Chatwoot, con un Chatwoot falso en 127.0.0.1: la ficha
 * enseña las tareas pendientes y las citas sin asistir; registrar una llamada o una tarea pide que quien mira esté
 * vinculado a un usuario del CRM con el módulo de la persona, y queda a nombre de ese usuario. Datos inventados.
 */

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
  ({ app, base } = await levantarPanel(pg, chatwoot, null, {}, {
    proveedores: [
      {
        provide: CasosTareasContacto,
        inject: [BaseDatos, Cifrador, Auditor],
        useFactory: (d: never, c: never, a: never) => new CasosTareasContacto(d, c, a),
      },
    ],
  }));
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

function telefono(): string {
  n += 1;
  return `+57300000${String(900 + n).padStart(4, '0')}`;
}

async function leadConConversacion(): Promise<{ id: string; conv: number }> {
  const tel = telefono();
  const id = randomUUID();
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado) VALUES ($1,$2,'Lead [EJEMPLO]',$3,$4,'whatsapp','nuevo')`,
    [id, cuentaId, tel, sellador.hash(tel)],
  );
  const conv = 900 + n;
  chatwoot.convs.push({ id: conv, inbox_id: 4, status: 'open', telefono: tel });
  return { id, conv };
}

async function clienteConConversacion(): Promise<{ id: string; conv: number }> {
  const tel = telefono();
  const id = await crearCliente(pg, cuentaId, { telefono: tel });
  await pg.query(`UPDATE clientes SET telefono_hash = $2 WHERE id = $1`, [id, sellador.hash(tel)]);
  const conv = 900 + n;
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
const enviar = (ruta: 'llamada' | 'tarea', metodo: 'POST' | 'PATCH', cuerpo: unknown) =>
  fetch(`${base}/api/chatwoot-botones/ficha/${ruta}`, { method: metodo, headers: { ...SESION_AGENTE, 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });

describe('llamadas y tareas desde la ficha de Chatwoot', () => {
  it('sin vínculo con un usuario del CRM: la ficha dice por qué y no registra nada', async () => {
    const l = await leadConConversacion();
    const s = (await ficha(l.conv)).seguimiento;
    assert.deepEqual(s, { tareas: [], noAsistio: 0, puede: false, motivo: AVISO_SEGUIMIENTO_SIN_USUARIO });
    const r = await enviar('llamada', 'POST', { conversacion: l.conv, resultado: 'contesto' });
    assert.equal(r.status, 422);
    assert.equal(((await r.json()) as any).errores.general, AVISO_SEGUIMIENTO_SIN_USUARIO);
    assert.equal((await pg.query(`SELECT 1 FROM interacciones WHERE lead_id = $1`, [l.id])).rows.length, 0);
  });

  it('con Leads: registra «volver a llamar» con su día, crea una tarea y la marca hecha; todo a nombre del usuario del CRM', async () => {
    const usuario = await vincular(['ASESOR']);
    const l = await leadConConversacion();
    assert.equal((await ficha(l.conv)).seguimiento.puede, true);

    const jueves = sumarDias(hoyColombia(), 2);
    let r = await enviar('llamada', 'POST', { conversacion: l.conv, resultado: 'volver_a_llamar', nota: 'Pide que la llamen', volverEl: jueves });
    assert.equal(r.status, 200);
    let f = (await r.json()) as any;
    assert.equal(f.notas.gestiones[0].resultado, 'volver_a_llamar');
    assert.equal(f.notas.gestiones[0].tipo, 'llamada_saliente');
    assert.deepEqual(f.seguimiento.tareas.map((t: any) => [t.titulo, t.fecha]), [['Volver a llamar', jueves]]);
    const llamada = (await auditoriaDe(pg, 'interaccion_registrada')).find((a) => a.recurso_id === l.id)!;
    assert.equal(llamada.actor_id, usuario);

    r = await enviar('tarea', 'POST', { conversacion: l.conv, titulo: 'Enviar precios', fecha: hoyColombia() });
    assert.equal(r.status, 200);
    f = (await r.json()) as any;
    assert.equal(f.seguimiento.tareas.length, 2);
    const deHoy = f.seguimiento.tareas.find((t: any) => t.titulo === 'Enviar precios');
    const creada = (await auditoriaDe(pg, 'tarea_contacto_creada')).find((a) => a.despues.tareaId === deHoy.id)!;
    assert.deepEqual([creada.actor_id, creada.despues.chatwootUsuarioId], [usuario, CHATWOOT_ASESORA]);

    r = await enviar('tarea', 'PATCH', { conversacion: l.conv, tareaId: deHoy.id, estado: 'hecha' });
    assert.equal(r.status, 200);
    f = (await r.json()) as any;
    assert.deepEqual(f.seguimiento.tareas.map((t: any) => t.titulo), ['Volver a llamar']);

    // Una fecha pasada vuelve como 422 de la ficha, con su motivo.
    r = await enviar('tarea', 'POST', { conversacion: l.conv, titulo: 'Tarde', fecha: sumarDias(hoyColombia(), -1) });
    assert.equal(r.status, 422);
    assert.match(((await r.json()) as any).errores.general, /hoy o un día que venga/);
  });

  it('no deja cerrar desde una conversación la tarea de otra persona', async () => {
    await vincular(['ASESOR']);
    const a = await leadConConversacion();
    const b = await leadConConversacion();
    const r = await enviar('tarea', 'POST', { conversacion: a.conv, titulo: 'De A', fecha: hoyColombia() });
    const tareaDeA = ((await r.json()) as any).seguimiento.tareas[0].id;
    const otra = await enviar('tarea', 'PATCH', { conversacion: b.conv, tareaId: tareaDeA, estado: 'hecha' });
    assert.equal(otra.status, 404);
    assert.equal((await pg.query<{ estado: string }>(`SELECT estado FROM tareas_contacto WHERE id = $1`, [tareaDeA])).rows[0]!.estado, 'pendiente');
  });

  it('un cliente que no asistió dos veces: alerta en la ficha, con la tarea automática; sin Clientes no se registra', async () => {
    await vincular(['ETIQUETAS']);
    const p = await clienteConConversacion();
    const profesionalId = await crearProfesional(pg, cuentaId);
    for (const horas of [30, 2]) {
      const cita = await crearCitaDirecta(pg, { cuentaId, clienteId: p.id, profesionalId, inicio: new Date(Date.now() - horas * 3600_000).toISOString() });
      await pg.query(`UPDATE citas SET estado = 'no_asistio' WHERE id = $1`, [cita]);
    }
    const f = await ficha(p.conv);
    assert.equal(f.seguimiento.noAsistio, 2);
    assert.equal(f.seguimiento.tareas.length, 2);
    assert.ok(f.seguimiento.tareas.every((t: any) => t.automatica));
    assert.ok(f.alertas.some((a: any) => a.clave === 'no_asiste' && /No asistió a 2 citas/.test(a.texto)));
    assert.equal(f.seguimiento.puede, false);
    assert.equal(f.seguimiento.motivo, AVISO_SIN_CLIENTES);
  });
});
