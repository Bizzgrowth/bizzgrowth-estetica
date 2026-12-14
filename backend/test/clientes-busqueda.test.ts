import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { CasosCrm } from '../src/modulos/crm/casos-crm';
import { Auditor } from '../src/nucleo/auditor';
import { SelladorBusqueda } from '../src/nucleo/cifrador';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * la búsqueda de clientes por nombre miraba solo los 300 más recientes (el nombre va
 * cifrado y se descifraba un bloque acotado): con los 5.000 clientes sembrados para medir, quien no estaba entre los
 * 300 últimos no aparecía por su nombre. Ahora mira todos, con los nombres descifrados guardados por cliente y
 * `actualizado_en`. Datos inventados; el cifrador es transparente (el «cifrado» es el texto).
 */

const sellador = new SelladorBusqueda({ hmacClave: 'clave-de-prueba-hmac' } as never);
let pg: PGlite;
let cuentaId: string;
let usuarioId: string;
let primera: string;

async function cliente(nombres: string, apellido: string, n: number, creadoHaceDias: number): Promise<string> {
  const id = randomUUID();
  const telefono = `+57301${String(n).padStart(7, '0')}`;
  await pg.query(
    `INSERT INTO clientes (id, cuenta_id, nombres_cifrado, primer_apellido_cifrado, telefono_cifrado, telefono_hash, creado_en)
     VALUES ($1, $2, $3, $4, $5, $6, now() - ($7 || ' days')::interval)`,
    [id, cuentaId, nombres, apellido, telefono, sellador.hash(telefono), String(creadoHaceDias)],
  );
  return id;
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  usuarioId = await crearUsuario(pg, cuentaId, 'Recepción ');
  // La más vieja de 320: fuera de los 300 más recientes que miraba la búsqueda de antes.
  primera = await cliente('Úrsula', 'Quintero', 0, 400);
  for (let i = 1; i < 320; i += 1) await cliente(`Relleno ${i}`, 'Ejemplo', i, 320 - i);
});

after(async () => {
  await pg.close();
});

describe('clientes · : búsqueda por nombre en toda la cuenta', () => {
  const casos = () => {
    const db = baseConTransaccion(pg);
    return new CasosCrm(db as never, cifradorTransparente as never, sellador, new Auditor(db as never));
  };
  const ctx = () => contextoDe(cuentaId, usuarioId, 'admin');

  it('encuentra a un cliente que no está entre las 300 más recientes, sin tildes ni mayúsculas', async () => {
    const lista = await casos().listarClientes(ctx(), 'ursula quin', undefined);
    assert.deepEqual(lista.items.map(p => p.id), [primera]);
    assert.equal(lista.items[0]!.nombres, 'Úrsula');
  });

  it('respeta el límite, de la más reciente a la más vieja, y un nombre cambiado se busca por el nuevo', async () => {
    const c = casos();
    const cinco = await c.listarClientes(ctx(), 'relleno', '5');
    assert.deepEqual(cinco.items.map(p => p.nombres), ['Relleno 319', 'Relleno 318', 'Relleno 317', 'Relleno 316', 'Relleno 315']);
    await pg.query(`UPDATE clientes SET nombres_cifrado = 'Valeria' WHERE id = $1`, [primera]);
    try {
      assert.deepEqual((await c.listarClientes(ctx(), 'valeria', undefined)).items.map(p => p.id), [primera]);
      assert.deepEqual((await c.listarClientes(ctx(), 'ursula', undefined)).items, []);
    } finally {
      await pg.query(`UPDATE clientes SET nombres_cifrado = 'Úrsula' WHERE id = $1`, [primera]);
    }
  });

  it('otra cuenta no ve a nadie; el celular sigue buscando por su huella', async () => {
    const otra = await crearCuenta(pg);
    const ajena = contextoDe(otra, await crearUsuario(pg, otra, 'Otro negocio '), 'admin');
    assert.deepEqual((await casos().listarClientes(ajena, 'ursula', undefined)).items, []);
    assert.deepEqual((await casos().listarClientes(ctx(), '3010000000', undefined)).items.map(p => p.id), [primera]);
  });
});
