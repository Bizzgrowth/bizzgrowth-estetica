import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import type { ConversacionDerivada } from '../src/modulos/crm/conversaciones-derivadas';
import { CasosRouting } from '../src/modulos/scoring/casos-routing';
import { CasosScoring } from '../src/modulos/scoring/casos-scoring';
import { sembrarScoring } from '../src/modulos/scoring/criterios-iniciales';
import { Auditor } from '../src/nucleo/auditor';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * P2 · guardas entre cuentas (cierre de la auditoría independiente).
 *
 * La auditoría mutó tres guardas de `cuenta_id` y ninguna prueba lo vio por
 * una aserción:
 *  - M2a: `recalcularCuenta` sin `cuenta_id` en el SELECT de leads (solo
 *    fallaba por la clave foránea `lead_scores_cuenta_del_lead`);
 *  - M2c: `reenrutarCuenta` sin `cuenta_id` en el SELECT de leads (el UPDATE
 *    guardado lo neutralizaba salvo en los contadores que ve el panel);
 *  - M2d: el UPDATE que guarda `servicio_interes_id` sin `cuenta_id`
 *    (redundante con el SELECT guardado: solo se ve si a ese UPDATE le llega
 *    el id de un lead de otra cuenta, que es justo lo que la guarda impide).
 *
 * Dos cuentas en la misma base, con un lead en cada una que comparte teléfono
 * con la conversación de WhatsApp (que es de la cuenta A, la de Chatwoot).
 * Una base espía registra a qué leads intenta escribir cada caso de uso; para
 * M2d, además, le cambia al UPDATE el id del lead por el de la otra cuenta.
 */

Logger.overrideLogger(false);

const HASH_COMPARTIDO = 'hash-telefono-compartido';

let pg: PGlite;
let cuentaA: string;
let cuentaB: string;
let usuarioA: string;
let servicioA: string;
let a1: string;
let a2: string;
let b1: string;
let b2: string;

async function lead(cuentaId: string, nombre: string, hash: string): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, utm_origen)
     VALUES ($1,$2,$3,'+573001110001',$4,'whatsapp','nuevo','whatsapp')`,
    [id, cuentaId, nombre, hash],
  );
  return id;
}

async function plan(cuentaId: string): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica, precio_referencia_cop, activo)
     VALUES ($1,$2,'plan','Servicio de ejemplo','general','Servicio de ejemplo.',900000,true)`,
    [id, cuentaId],
  );
  return id;
}

/** La conversación (cuenta A, la que tiene Chatwoot): pide agendar y nombra servicio de ejemplo. */
function conversacion(): ConversacionDerivada {
  const ahora = Date.now();
  return {
    id: 10,
    bandejaId: 4,
    estado: 'open',
    creadaEn: ahora - 3_600_000,
    ultimaActividad: ahora - 600_000,
    marca: 'm',
    etiquetas: [],
    contactoId: 501,
    identidadHash: HASH_COMPARTIDO,
    ficha: null,
    ultimoMensajeId: 1004,
    mensajesCompletos: true,
    mensajesCliente: 2,
    primerEntrante: ahora - 3_600_000,
    primeraAgente: ahora - 3_500_000,
    primeraAsesora: ahora - 600_000,
    mensajesAgente: 1,
    asesoras: { '7': { mensajes: 1, primera: ahora - 600_000 } },
    intenciones: ['quiere_agendar'],
    tratamientos: { 'servicio-de-ejemplo': { veces: 1, ultima: ahora - 3_600_000 } },
    notas: [],
  };
}

const sincronizador = { todas: () => [conversacion()], alCambiar: () => {} };
const routingFalso = { reenrutarCuenta: async () => ({ enrutados: 0, sinRouting: 0 }) };

type Base = ReturnType<typeof baseConTransaccion>;

/**
 * Base espía: anota el lead (primer parámetro) de cada escritura sobre
 * `lead_scores` o `leads` ANTES de mandarla, así se ve aunque PostgreSQL la
 * rechace. `alterar` puede cambiar los parámetros (inyección de fallo de M2d).
 */
function espia(alterar?: (sql: string, params: unknown[]) => unknown[] | undefined): { db: Base; escrituras: { sql: string; leadId: unknown }[] } {
  const base = baseConTransaccion(pg);
  const escrituras: { sql: string; leadId: unknown }[] = [];
  const db: Base = {
    ...base,
    async query(texto: string, params: unknown[] = []) {
      const finales = alterar?.(texto, params) ?? params;
      if (/^\s*(INSERT INTO lead_scores|UPDATE leads)\b/.test(texto)) escrituras.push({ sql: texto.trim().split('\n')[0]!, leadId: finales[0] });
      return base.query(texto, finales);
    },
  };
  return { db, escrituras };
}

function ajenas(escrituras: { sql: string; leadId: unknown }[], propios: string[]): string[] {
  return escrituras.filter(e => !propios.includes(String(e.leadId))).map(e => `${e.sql} → ${String(e.leadId)}`);
}

const ctxA = () => contextoDe(cuentaA, usuarioA, 'admin', 'Responsable del CRM');

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaA = await crearCuenta(pg);
  usuarioA = await crearUsuario(pg, cuentaA, 'Responsable del CRM');
  cuentaB = await crearCuenta(pg);
  await crearUsuario(pg, cuentaB, 'Responsable de otro negocio');
  // La cuenta de Chatwoot es la activa más antigua: que no dependa del reloj.
  await pg.query(`UPDATE cuentas SET creado_en = now() - interval '1 day' WHERE id = $1`, [cuentaA]);
  for (const cuenta of [cuentaA, cuentaB]) await sembrarScoring(baseConTransaccion(pg) as never, cuenta);
  servicioA = await plan(cuentaA);
  await plan(cuentaB);
  a1 = await lead(cuentaA, 'Ana (A, con conversación)', HASH_COMPARTIDO);
  a2 = await lead(cuentaA, 'Alba (A)', 'hash-a2');
  b1 = await lead(cuentaB, 'Bea (B, mismo teléfono)', HASH_COMPARTIDO);
  b2 = await lead(cuentaB, 'Berta (B)', 'hash-b2');
});

after(async () => {
  await pg.close();
});

beforeEach(async () => {
  await pg.query(`DELETE FROM lead_scores`);
  await pg.query(`UPDATE leads SET servicio_interes_id = NULL, profesional_asignado_id = NULL`);
});

describe('P2 · guardas entre cuentas del scoring y la asignación (M2a, M2c, M2d)', () => {
  it('M2a · recalcular la cuenta A solo intenta escribir puntajes y servicios de leads de A', async () => {
    const { db, escrituras } = espia();
    const scoring = new CasosScoring(db as never, cifradorTransparente as never, new Auditor(db as never), sincronizador as never, routingFalso as never);

    // Si la guarda falta, PostgreSQL rechaza el puntaje cruzado por la clave
    // foránea: se captura para que lo que falle sea la aserción de abajo.
    const resultado = await scoring.recalcular(ctxA()).catch((error: unknown) => error);

    assert.deepEqual(ajenas(escrituras, [a1, a2]), [], 'recalcular la cuenta A intentó escribir sobre leads de la cuenta B');
    // el recálculo devuelve además la distribución por temperatura; también cuenta solo los 2 leads de A.
    const { recalculados, distribucion } = resultado as { recalculados: number; distribucion: Record<string, number> };
    assert.equal(recalculados, 2, 'recalcular la cuenta A cuenta solo sus 2 leads abiertos');
    assert.deepEqual(Object.keys(distribucion).sort(), ['caliente', 'frio', 'tibio']);
    assert.equal(Object.values(distribucion).reduce((suma, n) => suma + n, 0), 2, 'la distribución cuenta solo los 2 leads de A');
    const deB = await pg.query(`SELECT 1 FROM lead_scores WHERE lead_id = ANY($1::uuid[])`, [[b1, b2]]);
    assert.equal(deB.rowCount, 0, 'ningún lead de B recibe puntaje desde la cuenta A');
    // Control positivo: el lead de A con conversación sí recibió su servicio.
    const propio = await pg.query<{ servicio_interes_id: string | null }>(`SELECT servicio_interes_id FROM leads WHERE id = $1`, [a1]);
    assert.equal(propio.rows[0]?.servicio_interes_id, servicioA);
  });

  it('M2c · reenrutar la cuenta A cuenta y toca solo leads de A (completo, por contexto y acotado por teléfono)', async () => {
    const { db, escrituras } = espia();
    const routing = new CasosRouting(db as never, cifradorTransparente as never, new Auditor(db as never));

    const completo = await routing.reenrutarCuenta(cuentaA);
    assert.equal(completo.enrutados + completo.sinRouting, 2, `reenrutar A debe contar sus 2 leads, contó ${JSON.stringify(completo)}`);

    const porContexto = await routing.reenrutar(ctxA());
    assert.equal(porContexto.enrutados + porContexto.sinRouting, 2, `el botón de A debe contar sus 2 leads, contó ${JSON.stringify(porContexto)}`);

    // El recálculo automático acota por teléfono: el de B comparte teléfono y no debe entrar.
    const acotado = await routing.reenrutarCuenta(cuentaA, [HASH_COMPARTIDO]);
    assert.equal(acotado.enrutados + acotado.sinRouting, 1, `acotado al teléfono compartido, A tiene 1 lead; contó ${JSON.stringify(acotado)}`);

    assert.deepEqual(ajenas(escrituras, [a1, a2]), [], 'reenrutar la cuenta A intentó escribir sobre leads de la cuenta B');
  });

  it('M2d · el UPDATE que guarda el servicio derivado no escribe en un lead de otra cuenta aunque le llegue su id', async () => {
    let inyectadas = 0;
    const { db } = espia((sql, params) => {
      if (!/UPDATE leads SET servicio_interes_id/.test(sql) || params[0] !== a1) return undefined;
      inyectadas += 1;
      return [b1, ...params.slice(1)];
    });
    const scoring = new CasosScoring(db as never, cifradorTransparente as never, new Auditor(db as never), sincronizador as never, routingFalso as never);

    await scoring.recalcular(ctxA());

    assert.equal(inyectadas, 1, 'la inyección debió ocurrir (si no, esta prueba no prueba nada)');
    const ajeno = await pg.query<{ servicio_interes_id: string | null }>(`SELECT servicio_interes_id FROM leads WHERE id = $1`, [b1]);
    assert.equal(
      ajeno.rows[0]?.servicio_interes_id,
      null,
      'con el id de un lead de B, el UPDATE de la cuenta A no debe escribirle el servicio de A',
    );
  });
});
