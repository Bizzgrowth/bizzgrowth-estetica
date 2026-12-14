import assert from 'node:assert/strict';
import { createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { TelefonoColombia } from '../../contratos/src/index';
import { identidadDe } from '../src/modulos/crm/conversaciones-derivadas';
import { descifradorCon, informeDuplicados, selladorCon } from '../src/modulos/crm/informe-duplicados';
import { identidadDeContacto, normalizarTelefono } from '../src/modulos/crm/telefono-normalizado';
import { CasosAgenteInterno } from '../src/modulos/interno/casos-agente-interno';
import { Auditor } from '../src/nucleo/auditor';
import { baseConTransaccion, cifradorTransparente, crearCuenta, crearLead } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * v-07: «control de duplicados por número de teléfono… y no
 * puede haber un lead en su pipeline al mismo tiempo».
 *
 * Lo que se fija: el alta del agente normaliza el teléfono con el MISMO
 * validador del alta manual antes del hash, así que cuatro formas del mismo
 * celular abren un solo lead; un E.164 extranjero se conserva tal cual; el
 * cruce de conversaciones usa la misma regla; el informe cuenta sin imprimir
 * teléfonos; y un lead no puede estar en dos columnas del pipeline.
 *
 * Teléfonos inventados.
 */

const FORMAS = ['300 123 4567', '+57 300 123 4567', '573001234567', '(300)1234567'];

describe('teléfono normalizado', () => {
  it('las cuatro formas del mismo celular dan el mismo E.164, igual que el alta manual', () => {
    for (const forma of FORMAS) {
      assert.equal(normalizarTelefono(forma), '+573001234567', forma);
      assert.equal(normalizarTelefono(forma), TelefonoColombia.parse(forma)?.e164, `mismo validador: ${forma}`);
    }
    assert.equal(normalizarTelefono('0057 300 123 4567'), '+573001234567');
    assert.equal(normalizarTelefono('300.123.4567'), '+573001234567');
  });

  it('lo que no es un celular colombiano se conserva en E.164, de forma determinista', () => {
    assert.equal(normalizarTelefono('+1 (305) 555-0123'), '+13055550123');
    // Un E.164 extranjero que ya trae «+» no se reinterpreta como colombiano.
    assert.equal(normalizarTelefono('+3521234567'), '+3521234567');
    // Un fijo colombiano con +57 queda como lo tiene Chatwoot.
    assert.equal(normalizarTelefono('+57 601 234 5678'), '+576012345678');
    assert.equal(normalizarTelefono('6012345678'), '+6012345678');
  });

  it('con «+» admite de 2 a 15 dígitos, como Chatwoot (contact.rb:56); sin «+», de 8 a 15 (A14)', () => {
    // Un E.164 corto que Chatwoot acepta no pierde su identidad (si no, el agente abriría otro lead).
    assert.equal(normalizarTelefono('+12'), '+12');
    assert.equal(normalizarTelefono('+1234567'), '+1234567');
    assert.equal(normalizarTelefono('+123456789012345'), '+123456789012345');
    assert.equal(normalizarTelefono('+1'), null);
    assert.equal(normalizarTelefono('+1234567890123456'), null);
    assert.equal(normalizarTelefono('1234567'), null, 'sin «+», un número corto no dice de dónde es');
    assert.equal(identidadDeContacto('+1234567', 9), '+1234567');
  });

  it('lo que no es un teléfono no tiene forma', () => {
    for (const malo of ['', '   ', 'abc', '+57 300 123 456a', '1234567', '+0123456789', '1'.repeat(16)]) {
      assert.equal(normalizarTelefono(malo), null, JSON.stringify(malo));
    }
  });

  it('sin teléfono (o con uno inválido) la identidad es el contacto de Chatwoot', () => {
    assert.equal(identidadDeContacto(null, 31), 'chatwoot:31');
    assert.equal(identidadDeContacto('abc', '31'), 'chatwoot:31');
    assert.equal(identidadDeContacto('', null), null);
    assert.equal(identidadDeContacto('300 123 4567', 31), '+573001234567');
  });

  it('el cruce de conversaciones (sincronizador y ficha) usa la misma identidad que el alta del agente', () => {
    for (const forma of [...FORMAS, '+573001234567']) {
      const c = { id: 1, inbox_id: 4, status: 'open', created_at: 0, meta: { sender: { id: 9, phone_number: forma } } };
      assert.equal(identidadDe(c), identidadDeContacto(forma, 9));
    }
    assert.equal(identidadDe({ id: 1, inbox_id: 4, status: 'open', created_at: 0, meta: { sender: { id: 9, phone_number: null } } }), 'chatwoot:9');
  });
});

let pg: PGlite;
before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});
after(async () => {
  await pg.close();
});

const CLAVE_HMAC = randomBytes(32);
const sellar = selladorCon(CLAVE_HMAC);

describe('alta de leads por el agente', () => {
  it('«300 123 4567», «+57 300 123 4567», «573001234567» y «(300)1234567» → el mismo hash y un solo lead', async () => {
    const cuentaId = await crearCuenta(pg);
    await pg.query(`UPDATE cuentas SET estado = 'archivada' WHERE id <> $1`, [cuentaId]);
    const db = baseConTransaccion(pg);
    const agente = new CasosAgenteInterno(db as never, cifradorTransparente as never, { hash: sellar } as never, new Auditor(db as never));
    const ids = new Set<string>();
    for (const [i, forma] of FORMAS.entries()) {
      const contexto = await agente.contexto({ telefono: forma, chatwootContactoId: 100 + i, nombre: 'Prueba', chatwootConversacionId: String(200 + i) });
      assert.equal(contexto.persona.tipo, 'lead');
      ids.add(contexto.persona.id);
    }
    assert.equal(ids.size, 1, 'un solo lead');
    const filas = await pg.query<{ telefono_hash: string; telefono_cifrado: string }>(`SELECT telefono_hash, telefono_cifrado FROM leads WHERE cuenta_id = $1`, [cuentaId]);
    assert.equal(filas.rows.length, 1);
    assert.equal(filas.rows[0]?.telefono_hash, sellar('+573001234567'));
    assert.equal(filas.rows[0]?.telefono_cifrado, '+573001234567', 'se guarda el E.164, no lo que llegó');
  });
});

describe('un lead en dos pipelines', () => {
  it('no puede pasar: un solo `lead_scores` por lead (PK) y un solo `estado`', async () => {
    const cuentaId = await crearCuenta(pg);
    const leadId = await crearLead(pg, cuentaId);
    await pg.query(`INSERT INTO lead_scores (lead_id, cuenta_id, score, nivel) VALUES ($1,$2,30,'frio')`, [leadId, cuentaId]);
    await assert.rejects(
      pg.query(`INSERT INTO lead_scores (lead_id, cuenta_id, score, nivel) VALUES ($1,$2,80,'caliente')`, [leadId, cuentaId]),
      /lead_scores_pkey/,
    );
    const columnas = await pg.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'leads' AND column_name = 'estado'`,
    );
    assert.equal(columnas.rows[0]?.n, 1);
  });
});

/** Cifra como `Cifrador` (aes-256-gcm, `v1.iv.tag.datos`) para que el informe descifre de verdad. */
function cifradorCon(clave: Buffer) {
  return (plano: string) => {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', clave, iv);
    const datos = Buffer.concat([c.update(plano, 'utf8'), c.final()]);
    return `v1.${iv.toString('base64url')}.${c.getAuthTag().toString('base64url')}.${datos.toString('base64url')}`;
  };
}

describe('informe de duplicados (solo lectura)', () => {
  it('agrupa por teléfono normalizado, cuenta los hashes que cambiarían y no imprime teléfonos', () => {
    const clave = randomBytes(32);
    const cifrar = cifradorCon(clave);
    const cuenta = randomUUID();
    const otra = randomUUID();
    const fila = (telefono: string, hashDe: string, cuentaId = cuenta) => ({ id: randomUUID(), cuenta_id: cuentaId, telefono_cifrado: cifrar(telefono), telefono_hash: sellar(hashDe) });
    const bien = fila('+573001234567', '+573001234567');
    const viejo = fila('3001234567', '3001234567'); // guardado sin normalizar: mismo teléfono, otro hash
    const otraCuenta = fila('+573001234567', '+573001234567', otra);
    const solo = fila('+573007654321', '+573007654321');
    const dm = fila('chatwoot:55', 'chatwoot:55');
    const roto = { id: randomUUID(), cuenta_id: cuenta, telefono_cifrado: 'v1.x.y.z', telefono_hash: 'x' };

    const informe = informeDuplicados([bien, viejo, otraCuenta, solo, dm, roto], descifradorCon(clave), sellar);
    assert.equal(informe.leads, 6);
    assert.deepEqual(informe.grupos, [{ cuentaId: cuenta, ids: [bien.id, viejo.id].sort() }], 'otra cuenta no es duplicado');
    assert.equal(informe.leadsEnGrupos, 2);
    assert.equal(informe.hashDistinto, 1);
    assert.deepEqual(informe.idsHashDistinto, [viejo.id]);
    assert.equal(informe.identidadContacto, 1);
    assert.equal(informe.noLegibles, 1);
    assert.doesNotMatch(JSON.stringify(informe), /\+57|3001234567|7654321|chatwoot:/, 'ni teléfonos ni identidades');
  });
});
