import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { CasosIdentidad } from '../src/modulos/identidad/casos-identidad';
import { CasosPerfil, FOTO_MAXIMO_BYTES } from '../src/modulos/identidad/casos-perfil';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorValidacion } from '../src/nucleo/errores-http';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, diferencias, esquema, migracionesDelMigrador, type Migracion } from './apoyo-pglite';

/**
 * Foto de perfil (rediseño de «Mi cuenta»): la 066, `POST/DELETE
 * /api/perfil/foto` y la foto en la vista de la sesión. Todo sobre PostgreSQL de verdad (PGlite). Las «fotos» son
 * bytes inventados con la firma del formato, no imágenes de nadie.
 */

/** La 066 tal como está en la carpeta. */
const SQL_066: Migracion = { version: '066', sql: '' };

/** Las migraciones del migrador más la 066 si aún no está registrada (aplicarla dos veces no cambia nada). */
async function todasConLa066(): Promise<Migracion[]> {
  const lista = await migracionesDelMigrador();
  return lista.some(m => m.version === '066') ? lista : [...lista, SQL_066];
}

/** Bytes con la cabecera del formato y relleno: pasan la comprobación de firma sin ser la foto de nadie. */
function bytesDe(tipo: 'webp' | 'jpeg' | 'png', relleno = 64): Buffer {
  const cabecera =
    tipo === 'webp'
      ? Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 0, 0, 0]), Buffer.from('WEBPVP8 ')])
      : tipo === 'jpeg'
        ? Buffer.from([0xff, 0xd8, 0xff, 0xe0])
        : Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([cabecera, Buffer.alloc(relleno, 7)]);
}

function dataUrl(tipo: string, bytes: Buffer): string {
  return `data:image/${tipo};base64,${bytes.toString('base64')}`;
}

const FOTO_WEBP = dataUrl('webp', bytesDe('webp'));
const FOTO_JPEG = dataUrl('jpeg', bytesDe('jpeg'));
const FOTO_PNG = dataUrl('png', bytesDe('png'));

async function rechazaFoto(promesa: Promise<unknown>): Promise<string> {
  let atrapado: unknown;
  try {
    await promesa;
  } catch (error) {
    atrapado = error;
  }
  assert.ok(atrapado instanceof ErrorValidacion, `se esperaba ErrorValidacion y llegó ${String(atrapado)}`);
  const detalle = atrapado.detalles.find(d => d.campo === 'foto');
  assert.ok(detalle, `foto no está en ${JSON.stringify(atrapado.detalles.map(d => d.campo))}`);
  return detalle.mensaje;
}

//************************************************//
//****  La migración                          ****//
//************************************************//

describe('066 · columna usuarios.foto', () => {
  it('base existente: conserva las filas, nacen sin foto y aplicarla dos veces = una', async () => {
    const pg = await baseNueva();
    try {
      const previas = (await migracionesDelMigrador()).filter(m => m.version < '066');
      await aplicar(pg, previas);
      const cuentaId = await crearCuenta(pg);
      const usuarioId = await crearUsuario(pg, cuentaId, 'Persona inventada');

      await aplicar(pg, [SQL_066]);
      const una = await esquema(pg);
      await aplicar(pg, [SQL_066]);
      const dos = await esquema(pg);
      assert.deepEqual(diferencias(una, dos), [], 'aplicar la 066 dos veces cambia el esquema');

      const fila = await pg.query<{ nombre_completo: string; foto: string | null }>(
        `SELECT nombre_completo, foto FROM usuarios WHERE id = $1`,
        [usuarioId],
      );
      assert.deepEqual(fila.rows[0], { nombre_completo: 'Persona inventada', foto: null });
      assert.ok(una.columnas.includes('usuarios.foto text'), 'la columna es text y admite NULL, sin DEFAULT');
      assert.ok(una.restricciones.some(r => r.startsWith('usuarios usuarios_foto_valida CHECK')));
    } finally {
      await pg.close();
    }
  });

  it('el CHECK rechaza lo que no es un data URL de imagen y lo desmedido', async () => {
    const pg = await baseNueva();
    try {
      await aplicar(pg, await todasConLa066());
      const cuentaId = await crearCuenta(pg);
      const usuarioId = await crearUsuario(pg, cuentaId, 'Persona inventada');
      const poner = (foto: string) => pg.query(`UPDATE usuarios SET foto = $2 WHERE id = $1`, [usuarioId, foto]);

      await poner(FOTO_WEBP);
      await poner(FOTO_JPEG);
      await poner(FOTO_PNG);
      await assert.rejects(poner('hola'), /usuarios_foto_valida/);
      await assert.rejects(poner('data:image/gif;base64,R0lGODlh'), /usuarios_foto_valida/);
      await assert.rejects(poner('data:text/html;base64,PGI+'), /usuarios_foto_valida/);
      await assert.rejects(poner(`data:image/webp;base64,${'A'.repeat(280_000)}`), /usuarios_foto_valida/);
    } finally {
      await pg.close();
    }
  });
});

//************************************************//
//****  Casos de uso sobre una base            ****//
//************************************************//

let pg: PGlite;
let casos: CasosPerfil;
let identidad: CasosIdentidad;
let cuentaId: string;
let anaId: string;
let beaId: string;

const ana = () => contextoDe(cuentaId, anaId, 'user', 'Ana inventada');
const bea = () => contextoDe(cuentaId, beaId, 'user', 'Bea inventada');

async function fotoEnBase(usuarioId: string): Promise<string | null> {
  const fila = await pg.query<{ foto: string | null }>(`SELECT foto FROM usuarios WHERE id = $1`, [usuarioId]);
  return fila.rows[0]?.foto ?? null;
}

async function auditoriaDe(solicitudId: string) {
  return (
    await pg.query<{ accion: string; actor_id: string; recurso_id: string; antes: unknown; despues: unknown }>(
      `SELECT accion, actor_id, recurso_id, antes, despues FROM auditoria WHERE solicitud_id = $1`,
      [solicitudId],
    )
  ).rows;
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await todasConLa066());
  cuentaId = await crearCuenta(pg);
  anaId = await crearUsuario(pg, cuentaId, 'Ana inventada');
  beaId = await crearUsuario(pg, cuentaId, 'Bea inventada');
  const db = baseConTransaccion(pg);
  casos = new CasosPerfil(db as never, {} as never, cifradorTransparente as never, new Auditor(db as never));
  // `yo` solo lee: no usa el hasher, los tokens ni la MFA.
  identidad = new CasosIdentidad(db as never, {} as never, {} as never, new Auditor(db as never), {} as never);
});

after(async () => {
  await pg?.close();
});

describe('POST /api/perfil/foto: guardar', () => {
  it('guarda la foto, la devuelve en el perfil y la auditoría dice solo que cambió', async () => {
    const ctx = ana();
    const perfil = await casos.cambiarFoto(ctx, { foto: FOTO_WEBP });
    assert.equal(perfil.foto, FOTO_WEBP);
    assert.equal(perfil.id, anaId);
    assert.equal((await casos.obtener(ana())).foto, FOTO_WEBP);
    assert.equal(await fotoEnBase(anaId), FOTO_WEBP);

    const filas = await auditoriaDe(ctx.solicitudId);
    assert.equal(filas.length, 1);
    assert.equal(filas[0]!.accion, 'perfil_foto_cambiada');
    assert.equal(filas[0]!.actor_id, anaId);
    assert.equal(filas[0]!.recurso_id, anaId);
    assert.deepEqual(filas[0]!.antes, { tieneFoto: false });
    assert.deepEqual(filas[0]!.despues, { tieneFoto: true });
    assert.ok(!JSON.stringify(filas[0]).includes('base64'), 'la imagen no entra en la auditoría');
  });

  it('acepta JPEG y PNG, y cambiarla otra vez sustituye la anterior', async () => {
    assert.equal((await casos.cambiarFoto(ana(), { foto: FOTO_JPEG })).foto, FOTO_JPEG);
    const ctx = ana();
    assert.equal((await casos.cambiarFoto(ctx, { foto: FOTO_PNG })).foto, FOTO_PNG);
    assert.deepEqual((await auditoriaDe(ctx.solicitudId))[0]!.antes, { tieneFoto: true });
  });

  it('la sesión (/sesion/yo) devuelve la foto para pintar el avatar', async () => {
    await casos.cambiarFoto(ana(), { foto: FOTO_WEBP });
    const { usuario } = await identidad.yo(ana());
    assert.equal(usuario.foto, FOTO_WEBP);
    assert.equal((await identidad.yo(bea())).usuario.foto, null);
  });
});

describe('DELETE /api/perfil/foto: quitar', () => {
  it('la quita, el perfil y la sesión vuelven a null y la auditoría dice solo que se quitó', async () => {
    await casos.cambiarFoto(ana(), { foto: FOTO_WEBP });
    const ctx = ana();
    const perfil = await casos.quitarFoto(ctx);
    assert.equal(perfil.foto, null);
    assert.equal(await fotoEnBase(anaId), null);
    assert.equal((await identidad.yo(ana())).usuario.foto, null);

    const filas = await auditoriaDe(ctx.solicitudId);
    assert.equal(filas.length, 1);
    assert.equal(filas[0]!.accion, 'perfil_foto_quitada');
    assert.deepEqual(filas[0]!.antes, { tieneFoto: true });
    assert.deepEqual(filas[0]!.despues, { tieneFoto: false });
  });

  it('sin foto no hace nada ni deja auditoría', async () => {
    const ctx = ana();
    assert.equal((await casos.quitarFoto(ctx)).foto, null);
    assert.equal((await auditoriaDe(ctx.solicitudId)).length, 0);
  });
});

describe('POST /api/perfil/foto: validación (ErrorValidacion en «foto», nada se guarda)', () => {
  const invalidas: [string, unknown][] = [
    ['sin cuerpo', undefined],
    ['sin foto', {}],
    ['foto vacía', { foto: '' }],
    ['foto que no es texto', { foto: 123 }],
    ['GIF', { foto: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' }],
    ['SVG', { foto: `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}` }],
    ['HTML', { foto: `data:text/html;base64,${Buffer.from('<b>x</b>').toString('base64')}` }],
    ['una URL', { foto: 'https://ejemplo.invalid/foto.webp' }],
    ['sin base64', { foto: 'data:image/webp,RIFF' }],
    ['base64 con caracteres de más', { foto: 'data:image/webp;base64,UklG Rg==' }],
    ['base64 cortado', { foto: FOTO_WEBP.slice(0, -1) }],
    ['dice PNG y son bytes de JPEG', { foto: dataUrl('png', bytesDe('jpeg')) }],
    ['dice WEBP y no es una imagen', { foto: dataUrl('webp', Buffer.from('esto no es una imagen')) }],
  ];
  for (const [nombre, cuerpo] of invalidas) {
    it(nombre, async () => {
      await casos.quitarFoto(bea());
      await rechazaFoto(casos.cambiarFoto(bea(), cuerpo));
      assert.equal(await fotoEnBase(beaId), null);
    });
  }

  it('más de 200 KB decodificados → «pesa más de 200 KB»', async () => {
    const justo = dataUrl('webp', bytesDe('webp', FOTO_MAXIMO_BYTES - bytesDe('webp', 0).length));
    assert.equal((await casos.cambiarFoto(bea(), { foto: justo })).foto, justo, 'justo en el límite se acepta');
    await casos.quitarFoto(bea());

    const ctx = bea();
    const grande = dataUrl('webp', bytesDe('webp', FOTO_MAXIMO_BYTES));
    assert.match(await rechazaFoto(casos.cambiarFoto(ctx, { foto: grande })), /200 KB/);
    assert.match(await rechazaFoto(casos.cambiarFoto(bea(), { foto: `data:image/webp;base64,${'A'.repeat(2_000_000)}` })), /200 KB/);
    assert.equal(await fotoEnBase(beaId), null);
    assert.equal((await auditoriaDe(ctx.solicitudId)).length, 0, 'un intento rechazado no deja auditoría');
  });

  it('el mensaje de error no repite lo recibido', async () => {
    const mensaje = await rechazaFoto(casos.cambiarFoto(bea(), { foto: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' }));
    assert.ok(!mensaje.includes('R0lGOD'));
  });
});

describe('cada persona solo toca su propia foto', () => {
  it('poner o quitar la foto de una no cambia la de otra', async () => {
    await casos.quitarFoto(bea());
    await casos.cambiarFoto(ana(), { foto: FOTO_WEBP });

    // Bea quita «la foto»: es la suya (que no tiene), la de Ana sigue.
    await casos.quitarFoto(bea());
    assert.equal(await fotoEnBase(anaId), FOTO_WEBP);

    // Bea pone la suya: la de Ana no cambia.
    await casos.cambiarFoto(bea(), { foto: FOTO_PNG });
    assert.equal(await fotoEnBase(anaId), FOTO_WEBP);
    assert.equal(await fotoEnBase(beaId), FOTO_PNG);

    // El cuerpo no elige a quién: un id ajeno se ignora, manda el actor del contexto.
    await casos.cambiarFoto(bea(), { foto: FOTO_JPEG, id: anaId, usuarioId: anaId });
    assert.equal(await fotoEnBase(anaId), FOTO_WEBP);
    assert.equal(await fotoEnBase(beaId), FOTO_JPEG);
  });
});
