import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { CasosFichaIa } from '../src/modulos/modulo-ia/casos-ficha-ia';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorNoEncontrado } from '../src/nucleo/errores-http';
import { baseConTransaccion, cifradorTransparente, crearCuenta, crearLead, crearCliente } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * R14 (batería de regresión, caso «memoria»): la ficha que lee el agente (`GET /api/interno/agente/ficha`) trae las
 * reservas vivas de quien escribe, de cualquier conversación: la reserva es de la persona, no de la conversación. Solo las
 * suyas (privacidad: otra persona, otra cuenta o un beneficiario no cuentan), solo apartadas o confirmadas y por venir.
 * PostgreSQL de verdad (PGlite); datos inventados.
 */

let pg: PGlite;
let cuentaId: string;
let fichas: CasosFichaIa;
const DIA = 24 * 60 * 60 * 1000;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg, 300000);
  const db = baseConTransaccion(pg);
  // Las semillas de apoyo-casos guardan en claro: el cifrador transparente las lee tal cual.
  fichas = new CasosFichaIa(db as never, cifradorTransparente as never, new Auditor(db as never));
});

after(async () => {
  await pg?.close();
});

async function reserva(
  datos: { lead?: string | null; cliente?: string | null; conversacion: string; enDias: number; estado?: string; beneficiario?: string | null; cuenta?: string; servicio?: string | null },
): Promise<string> {
  const id = randomUUID();
  const inicio = new Date(Date.now() + datos.enDias * DIA);
  await pg.query(
    `INSERT INTO agenda_ia_reservas (id, cuenta_id, inicio, fin, estado, chatwoot_conversacion_id, servicio, lead_id, cliente_id, idempotencia, beneficiario_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      id,
      datos.cuenta ?? cuentaId,
      inicio.toISOString(),
      new Date(inicio.getTime() + 30 * 60_000).toISOString(),
      datos.estado ?? 'apartada',
      datos.conversacion,
      datos.servicio === undefined ? 'Servicio de ejemplo' : datos.servicio,
      datos.lead ?? null,
      datos.cliente ?? null,
      `prueba-${id}`,
      datos.beneficiario ?? null,
    ],
  );
  return id;
}

describe('R14 · reservas vivas en la ficha que lee el agente', () => {
  it('la misma persona, desde otra conversación, ve su cupo apartado y su cita confirmada; nada más', async () => {
    const lead = await crearLead(pg, cuentaId);
    const apartada = await reserva({ lead, conversacion: '1001', enDias: 2 });
    const confirmada = await reserva({ lead, conversacion: '1002', enDias: 5, estado: 'confirmada', servicio: null });
    // No vivas: liberada, caducada (liberada), rechazada, escalada y pasada.
    await reserva({ lead, conversacion: '1001', enDias: 1, estado: 'liberada' });
    await reserva({ lead, conversacion: '1001', enDias: 3, estado: 'rechazada' });
    await pg.query(`INSERT INTO agenda_ia_reservas (id, cuenta_id, inicio, fin, estado, escalada, chatwoot_conversacion_id, lead_id, idempotencia) VALUES ($1, $2, $3, $4, 'escalada', true, '1001', $5, $6)`, [
      randomUUID(),
      cuentaId,
      new Date(Date.now() + 4 * DIA).toISOString(),
      new Date(Date.now() + 4 * DIA + 1_800_000).toISOString(),
      lead,
      `prueba-${randomUUID()}`,
    ]);
    await reserva({ lead, conversacion: '1001', enDias: -1 });

    const ficha = await fichas.leerParaAgente(cuentaId, { tipo: 'lead', id: lead });
    assert.deepEqual(
      ficha.reservas?.map(r => [r.id, r.estado, r.servicio]),
      [
        [apartada, 'apartada', 'Servicio de ejemplo'],
        [confirmada, 'confirmada', null],
      ],
    );
    assert.match(ficha.reservas![0]!.inicio, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}-05:00$/);
    // La ficha de siempre (la del panel) no cambia.
    assert.equal((await fichas.leer(cuentaId, { tipo: 'lead', id: lead })).reservas, undefined);
  });

  it('privacidad: otra persona (otro contacto) y otra cuenta no ven las reservas de la primera', async () => {
    const marcela = await crearLead(pg, cuentaId);
    const otra = await crearLead(pg, cuentaId);
    await reserva({ lead: marcela, conversacion: '1072', enDias: 2 });
    assert.deepEqual((await fichas.leerParaAgente(cuentaId, { tipo: 'lead', id: otra })).reservas, []);
    const otraCuenta = await crearCuenta(pg, 0);
    const leadAjeno = await crearLead(pg, otraCuenta);
    await reserva({ lead: leadAjeno, conversacion: '1073', enDias: 2, cuenta: otraCuenta, servicio: null });
    assert.deepEqual((await fichas.leerParaAgente(cuentaId, { tipo: 'lead', id: marcela })).reservas?.length, 1);
    // Una persona de otra cuenta no existe en esta: 404, sin reservas.
    await assert.rejects(fichas.leerParaAgente(cuentaId, { tipo: 'lead', id: leadAjeno }), ErrorNoEncontrado);
  });

  it('la cita para otra persona (beneficiario) no cuenta como cupo de quien escribe', async () => {
    const lead = await crearLead(pg, cuentaId);
    const { id: beneficiario } = await fichas.crearBeneficiario(cuentaId, { solicitante: { tipo: 'lead', id: lead }, relacion: 'mamá', chatwootConversacionId: '1080' });
    await reserva({ lead, conversacion: '1080', enDias: 2, beneficiario });
    assert.deepEqual((await fichas.leerParaAgente(cuentaId, { tipo: 'lead', id: lead })).reservas, []);
    // La ficha del beneficiario no lleva reservas (no es quien escribe).
    assert.equal((await fichas.leerParaAgente(cuentaId, { tipo: 'beneficiario', id: beneficiario })).reservas, undefined);
  });

  it('un cliente ve también la reserva que apartó cuando era su lead', async () => {
    const cliente = await crearCliente(pg, cuentaId, { nombres: 'Inventada', documento: null });
    const lead = await crearLead(pg, cuentaId, cliente);
    const comoLead = await reserva({ lead, conversacion: '1090', enDias: 2 });
    const comoCliente = await reserva({ cliente, conversacion: '1091', enDias: 6 });
    const ficha = await fichas.leerParaAgente(cuentaId, { tipo: 'cliente', id: cliente });
    assert.deepEqual(ficha.reservas?.map(r => r.id), [comoLead, comoCliente]);
  });
});
