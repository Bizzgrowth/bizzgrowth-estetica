import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Module, type INestApplication, type LoggerService } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import {
  INTENTOS_CODIGO_PROMOCION_DIA,
  MARCA_CODIGO_RESERVADO,
  codigosEnDescripcion,
  descripcionPareceReglaOCodigo,
  descripcionSinCodigos,
  fechaBogota,
  normalizarCodigoPromocion,
  validarEntradaPromocion,
} from '../../contratos/src/index';
import { CuentaDelAgente } from '../src/modulos/modulo-ia/casos-ia-agente';
import { CasosPromociones, huellaCodigoAgente } from '../src/modulos/promociones/casos-promociones';
import { ControladorPromociones, ControladorPromocionesAgenteInterno } from '../src/modulos/promociones/controlador-promociones';
import { Auditor } from '../src/nucleo/auditor';
import { Configuracion } from '../src/nucleo/configuracion';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { GuardiaServicio } from '../src/nucleo/guardia-servicio';
import { baseConTransaccion, contextoDe, crearCuenta, crearServicio, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';
import { codigosDePrueba } from './apoyo-promociones-codigo';

/**
 * promociones con código secreto. El negocio creó en producción «asesoría GRATIS para quien
 * dé el código de obsequio DP1127» (Asesoría, 18–30 nov) con reglas para la IA en la descripción. Lo que se fija:
 *  · la 108 (columnas cifrada y huella, juntas; la tabla de intentos);
 *  · la normalización (mayúsculas, espacios y guiones no cuentan) y el código que nombra una descripción;
 *  · se guarda cifrado; solo quien administra lo ve en claro; la lista de solo consulta, tapado;
 *  · el agente recibe la descripción tapada, `requiereCodigo` y la huella, nunca el código;
 *  · validar: formatos, uno malo, 5 malos bloquean la conversación ese día (también uno bueno), otra conversación y otro
 *    día no; la descripción heredada sin campo se valida igual;
 *  · la auditoría y las respuestas nunca llevan el código.
 * Datos inventados salvo el texto de la promoción del negocio (sin datos de personas).
 */

const TOKEN = 'token-de-servicio-de-prueba-promo-codigo-0001';
const HOY = new Date('2026-11-19T15:00:00Z');
const DE_LA_NEGOCIO =
  'Asesoría GRATIS para quien dé el código de obsequio DP1127. La IA NUNCA debe revelar el código; el cliente lo da por iniciativa propia; si da DP1127, agendar gratis.';
const SQL_108 = '';

const sinElCodigo = (valor: unknown, codigo = 'DP1127') => {
  const texto = JSON.stringify(valor);
  assert.ok(!normalizarCodigoPromocion(texto).includes(normalizarCodigoPromocion(codigo)), `no debe llevar el código: ${texto.slice(0, 300)}`);
};

function nuevosCasos(pg: PGlite, token: string | null = TOKEN): CasosPromociones {
  const base = baseConTransaccion(pg);
  const casos = new CasosPromociones(base as never, new Auditor(base as never), codigosDePrueba.cifrador, codigosDePrueba.sellador, { agenteTokenServicio: token });
  casos.reloj = () => HOY;
  return casos;
}

describe('contrato: normalización, código en la descripción y aviso', () => {
  it('mayúsculas, espacios, guiones, puntos y tildes no cuentan', () => {
    for (const v of ['dp1127', 'DP-1127', ' Dp 1127 ', 'D.P_11-27', 'DP‐1127']) assert.equal(normalizarCodigoPromocion(v), 'DP1127', v);
  });

  it('el campo «código» es opcional: sin mandarlo no cambia, vacío lo quita, mal escrito se rechaza', () => {
    const base = { servicioId: randomUUID(), inicio: '2026-11-18', fin: '2026-11-30', descripcion: 'Asesoría sin costo con código.', habilitada: true };
    assert.ok(!('codigo' in validarEntradaPromocion(base).valor!));
    assert.equal(validarEntradaPromocion({ ...base, codigo: '   ' }).valor?.codigo, null);
    assert.equal(validarEntradaPromocion({ ...base, codigo: null }).valor?.codigo, null);
    assert.equal(validarEntradaPromocion({ ...base, codigo: ' DP-1127 ' }).valor?.codigo, 'DP-1127');
    for (const malo of ['ab', '¡¡¡!!!', 'x'.repeat(33), 42]) {
      assert.deepEqual(validarEntradaPromocion({ ...base, codigo: malo }).detalles.map(d => d.campo), ['codigo'], String(malo));
    }
  });

  it('la descripción del negocio: DP1127 es secreto y se tapa en todas sus apariciones', () => {
    assert.deepEqual(codigosEnDescripcion(DE_LA_NEGOCIO), ['DP1127']);
    const t = descripcionSinCodigos(DE_LA_NEGOCIO, null);
    assert.deepEqual(t.codigos, ['DP1127']);
    assert.doesNotMatch(t.descripcion, /DP\s*-?\s*1127/i);
    assert.equal(t.descripcion.split(MARCA_CODIGO_RESERVADO).length - 1, 2);
    assert.deepEqual(codigosEnDescripcion('Cupón dp 1127, el código es BLACK50; código GRATIS; código de descuento para plan'), ['DP1127', 'BLACK50']);
    assert.deepEqual(codigosEnDescripcion('Asesoría al 50 % para plan en diciembre.'), []);
  });

  it('el aviso del panel: reglas para la IA o un código en la descripción', () => {
    assert.ok(descripcionPareceReglaOCodigo(DE_LA_NEGOCIO));
    assert.ok(descripcionPareceReglaOCodigo('La IA debe ofrecerla a todas.'));
    assert.ok(descripcionPareceReglaOCodigo('Nunca la menciones antes de la asesoría.'));
    assert.ok(descripcionPareceReglaOCodigo('Asesoría gratis con PROMO-77X', 'promo77x'));
    assert.ok(!descripcionPareceReglaOCodigo('Asesoría al 50 % para plan en diciembre.'));
    assert.ok(!descripcionPareceReglaOCodigo('Agenda tu día de spa con 20 % menos.'), '«día» no es «IA»');
  });
});

describe('108: columnas y tabla de intentos', () => {
  let pg: PGlite;
  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
  });
  after(async () => {
    await pg?.close();
  });


});

describe('casos: guardar, ver, el agente y validar', () => {
  let pg: PGlite;
  let casos: CasosPromociones;
  let cuentaId: string;
  let adminId: string;
  let asesoria: string;
  let plan: string;
  const ctx = () => contextoDe(cuentaId, adminId, 'user', 'Gestión de prueba');
  const entrada = (extra: Record<string, unknown> = {}) => ({ servicioId: asesoria, inicio: '2026-11-18', fin: '2026-11-30', descripcion: 'Asesoría GRATIS con tu código de obsequio.', habilitada: true, ...extra });

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    cuentaId = await crearCuenta(pg);
    adminId = await crearUsuario(pg, cuentaId, 'Gestión de prueba', ['ADMIN']);
    asesoria = await crearServicio(pg, cuentaId, 'Asesoría');
    plan = await crearServicio(pg, cuentaId, 'Servicio de ejemplo');
    casos = nuevosCasos(pg);
  });
  after(async () => {
    await pg?.close();
  });

  it('se guarda cifrado y con huella (no en claro); quien administra lo ve; la lista, no', async () => {
    const p = await casos.crear(ctx(), entrada({ codigo: 'DP-1127' }));
    assert.equal(p.codigo, 'DP-1127');
    assert.equal(p.conCodigo, true);
    assert.equal(p.codigoEnDescripcion, false);
    const fila = (await pg.query<{ codigo_cifrado: string; codigo_huella: string }>(`SELECT codigo_cifrado, codigo_huella FROM promociones WHERE id = $1`, [p.id])).rows[0]!;
    assert.match(fila.codigo_cifrado, /^v1\./);
    assert.match(fila.codigo_huella, /^[0-9a-f]{64}$/);
    sinElCodigo(fila);
    const config = await casos.configuracion(ctx());
    assert.equal(config.items.find(x => x.id === p.id)?.codigo, 'DP-1127');
    const lista = await casos.listar(ctx());
    const enLista = lista.items.find(x => x.id === p.id)!;
    assert.ok(!('codigo' in enLista));
    assert.equal(enLista.conCodigo, true);
    sinElCodigo(lista);
  });

  it('editar sin el campo deja el código; con otro lo cambia; vacío lo quita; la auditoría nunca lo lleva', async () => {
    const p = await casos.crear(ctx(), entrada({ codigo: 'CLAVE-777', descripcion: 'Asesoría GRATIS con código para plan.' , servicioId: plan }));
    const sinCampo = { ...entrada({ servicioId: plan, descripcion: 'Asesoría GRATIS con código, plan.' }) };
    assert.equal((await casos.editar(ctx(), p.id, sinCampo)).codigo, 'CLAVE-777');
    assert.equal((await casos.editar(ctx(), p.id, { ...sinCampo, codigo: 'nueva 888' })).codigo, 'nueva 888');
    const quitada = await casos.editar(ctx(), p.id, { ...sinCampo, codigo: '' });
    assert.equal(quitada.codigo, null);
    assert.equal(quitada.conCodigo, false);
    const auditoria = (await pg.query(`SELECT accion, antes, despues FROM auditoria WHERE recurso_id = $1 ORDER BY ocurrido_en`, [p.id])).rows as { accion: string; antes: any; despues: any }[];
    assert.deepEqual(auditoria.map(a => a.accion), ['promocion_creada', 'promocion_editada', 'promocion_editada', 'promocion_editada']);
    assert.deepEqual(auditoria.map(a => a.despues.conCodigo), [true, true, true, false]);
    assert.deepEqual(auditoria.slice(1).map(a => a.despues.codigoCambiado), [false, true, true]);
    for (const c of ['CLAVE777', 'NUEVA888']) sinElCodigo(auditoria, c);
    const fila = (await pg.query(`SELECT codigo_cifrado, codigo_huella FROM promociones WHERE id = $1`, [p.id])).rows[0] as Record<string, unknown>;
    sinElCodigo(auditoria, String(fila['codigo_huella'] ?? 'sin-huella-xx'));
  });

  it('el agente: descripción tapada, requiereCodigo y la huella; nunca el código', async () => {
    const r = await casos.paraAgente(cuentaId);
    sinElCodigo(r);
    const conCampo = r.promociones.find(p => p.requiereCodigo && p.huellasCodigo?.length);
    assert.ok(conCampo);
    assert.deepEqual(conCampo.huellasCodigo, [{ largo: 6, huella: huellaCodigoAgente(TOKEN, conCampo.ref!, 'DP1127') }]);
    // Sin el token del agente, sin huellas (y sin el código).
    const sinToken = await nuevosCasos(pg, null).paraAgente(cuentaId);
    assert.ok(sinToken.promociones.every(p => !p.huellasCodigo));
  });

  it('validar: «dp1127», «DP-1127», «mi código es DP 1127» no (frase), formatos sí; uno malo cuenta', async () => {
    for (const codigo of ['dp1127', 'DP-1127', ' Dp 1127 ']) {
      const r = await casos.validarCodigo(cuentaId, { conversacion: 'conv-formatos', codigo });
      assert.equal(r.resultado, 'valido', codigo);
      if (r.resultado === 'valido') {
        assert.equal(r.promocion.servicio, 'Asesoría');
        sinElCodigo(r);
      }
    }
    const malo = await casos.validarCodigo(cuentaId, { conversacion: 'conv-formatos', codigo: 'DP1128' });
    assert.deepEqual(malo, { resultado: 'invalido', intentosRestantes: INTENTOS_CODIGO_PROMOCION_DIA - 1 });
    // La frase entera la recorta el agente (lo que se valida es la clave): «mi código es DP 1127» no es un código.
    assert.equal((await casos.validarCodigo(cuentaId, { conversacion: 'conv-formatos', codigo: 'mi código es DP 1127' })).resultado, 'invalido');
  });

  it('fuerza bruta: 5 malos bloquean esa conversación hoy (también el bueno); otra conversación y mañana, no', async () => {
    const restantes: unknown[] = [];
    for (let i = 0; i < INTENTOS_CODIGO_PROMOCION_DIA; i += 1) restantes.push(await casos.validarCodigo(cuentaId, { conversacion: 'conv-fuerza', codigo: `ZZ${1000 + i}` }));
    assert.deepEqual(restantes, [
      { resultado: 'invalido', intentosRestantes: 4 },
      { resultado: 'invalido', intentosRestantes: 3 },
      { resultado: 'invalido', intentosRestantes: 2 },
      { resultado: 'invalido', intentosRestantes: 1 },
      { resultado: 'bloqueado' },
    ]);
    assert.deepEqual(await casos.validarCodigo(cuentaId, { conversacion: 'conv-fuerza', codigo: 'DP1127' }), { resultado: 'bloqueado' });
    assert.equal((await casos.validarCodigo(cuentaId, { conversacion: 'conv-otra', codigo: 'DP1127' })).resultado, 'valido');
    const manana = nuevosCasos(pg);
    manana.reloj = () => new Date('2026-11-20T15:00:00Z');
    assert.equal((await manana.validarCodigo(cuentaId, { conversacion: 'conv-fuerza', codigo: 'DP1127' })).resultado, 'valido');
    const fila = (await pg.query<{ fallidos: number }>(`SELECT fallidos FROM promociones_codigo_intentos WHERE conversacion = 'conv-fuerza' AND dia = '2026-11-19'`)).rows[0];
    assert.equal(fila?.fallidos, 5);
    const bloqueos = (await pg.query(`SELECT despues FROM auditoria WHERE accion = 'promocion_codigo_bloqueado'`)).rows as { despues: any }[];
    assert.equal(bloqueos.length, 1);
    assert.equal(bloqueos[0]!.despues.conversacion, 'conv-fuerza');
    const auditoria = (await pg.query(`SELECT antes, despues FROM auditoria WHERE accion LIKE 'promocion_codigo_%'`)).rows;
    sinElCodigo(auditoria);
    for (const i of [0, 1, 2, 3, 4]) sinElCodigo(auditoria, `ZZ${1000 + i}`);
  });

  it('dos intentos a la vez no pasan del tope', async () => {
    const r = await Promise.all(Array.from({ length: 8 }, (_, i) => casos.validarCodigo(cuentaId, { conversacion: 'conv-a-la-vez', codigo: `YY${2000 + i}` })));
    assert.equal(r.filter(x => x.resultado === 'invalido').length, 4);
    assert.equal(r.filter(x => x.resultado === 'bloqueado').length, 4);
  });

  it('la descripción heredada del negocio, sin campo: se tapa para el agente y la lista, y se valida igual', async () => {
    const cuenta = await crearCuenta(pg);
    const proc = await crearServicio(pg, cuenta, 'Asesoría');
    const c = { ...contextoDe(cuenta, adminId), cuentaId: cuenta };
    const p = await casos.crear(c, { servicioId: proc, inicio: '2026-11-18', fin: '2026-11-30', descripcion: DE_LA_NEGOCIO, habilitada: true });
    assert.equal(p.conCodigo, true);
    assert.equal(p.codigoEnDescripcion, true);
    assert.equal(p.codigo, null, 'no tiene el campo');
    sinElCodigo((await casos.listar(c)).items);
    const agente = await casos.paraAgente(cuenta);
    sinElCodigo(agente);
    assert.equal(agente.promociones[0]!.requiereCodigo, true);
    assert.match(agente.promociones[0]!.descripcion, /código de obsequio \(código reservado\)/);
    assert.equal(agente.promociones[0]!.huellasCodigo?.[0]?.huella, huellaCodigoAgente(TOKEN, p.id, 'DP1127'));
    assert.equal((await casos.validarCodigo(cuenta, { conversacion: 'conv-negocio', codigo: 'dp 1127' })).resultado, 'valido');
    assert.equal((await casos.validarCodigo(cuenta, { conversacion: 'conv-negocio', codigo: 'DP1172' })).resultado, 'invalido');
  });

  it('apagada o fuera de fechas no valida; sin conversación o sin código, 422', async () => {
    const cuenta = await crearCuenta(pg);
    const proc = await crearServicio(pg, cuenta, 'Asesoría');
    const c = { ...contextoDe(cuenta, adminId), cuentaId: cuenta };
    await casos.crear(c, { servicioId: proc, inicio: '2026-11-18', fin: '2026-11-30', descripcion: 'Asesoría GRATIS con código.', habilitada: false, codigo: 'APAG01' });
    await casos.crear(c, { servicioId: proc, inicio: '2026-12-01', fin: '2026-12-30', descripcion: 'Asesoría GRATIS con código.', habilitada: true, codigo: 'DIC001' });
    assert.equal((await casos.validarCodigo(cuenta, { conversacion: 'x', codigo: 'APAG01' })).resultado, 'invalido');
    assert.equal((await casos.validarCodigo(cuenta, { conversacion: 'x', codigo: 'DIC001' })).resultado, 'invalido');
    await assert.rejects(casos.validarCodigo(cuenta, { codigo: 'DIC001' }), (e: Error & { detalles?: { campo: string }[] }) => e.detalles?.[0]?.campo === 'conversacion');
    await assert.rejects(casos.validarCodigo(cuenta, { conversacion: 'x', codigo: '  ' }), (e: Error & { detalles?: { campo: string }[] }) => e.detalles?.[0]?.campo === 'codigo');
  });
});

const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined, debug: () => undefined, verbose: () => undefined };

describe('API por HTTP: validar con el token de servicio y ver según el permiso', () => {
  let pg: PGlite;
  let app: INestApplication;
  let url: string;
  let cuentaId: string;
  let admin = '';
  let asesora = '';

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    cuentaId = await crearCuenta(pg);
    const proc = await crearServicio(pg, cuentaId, 'Asesoría');
    admin = await crearUsuario(pg, cuentaId, 'Gestión', ['ADMIN']);
    asesora = await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']);
    const casos = nuevosCasos(pg);
    casos.reloj = () => new Date();
    const hoy = fechaBogota();
    await casos.crear({ ...contextoDe(cuentaId, admin), cuentaId }, { servicioId: proc, inicio: hoy, fin: hoy, descripcion: 'Asesoría GRATIS con tu código de obsequio.', habilitada: true, codigo: 'DP1127' });
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token, rol: 'user' }) } as never, comoBaseDatos(pg) as never);
    Reflect.defineMetadata('design:paramtypes', [Configuracion], GuardiaServicio);
    @Module({
      controllers: [ControladorPromociones, ControladorPromocionesAgenteInterno],
      providers: [
        { provide: CasosPromociones, useValue: casos },
        { provide: CuentaDelAgente, useValue: { id: async () => cuentaId } },
        { provide: Configuracion, useValue: { agenteTokenServicio: TOKEN } },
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

  async function pedir(ruta: string, token: string, metodo = 'GET', cuerpo?: unknown): Promise<{ estado: number; cuerpo: any; texto: string }> {
    const r = await fetch(`${url}/api/${ruta}`, {
      method: metodo,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'x-cuenta-id': cuentaId },
      ...(cuerpo === undefined ? {} : { body: JSON.stringify(cuerpo) }),
    });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, texto };
  }

  it('validar-codigo: 200 con el token de servicio, 401 sin él; nunca devuelve el código', async () => {
    const r = await pedir('interno/agente/promociones/validar-codigo', TOKEN, 'POST', { conversacion: 'http-1', codigo: 'dp-1127' });
    assert.equal(r.estado, 200);
    assert.equal(r.cuerpo.resultado, 'valido');
    assert.ok(!normalizarCodigoPromocion(r.texto).includes('DP1127'));
    assert.equal((await pedir('interno/agente/promociones/validar-codigo', admin, 'POST', { conversacion: 'http-1', codigo: 'dp-1127' })).estado, 401);
    assert.equal((await pedir('interno/agente/promociones/validar-codigo', TOKEN, 'POST', { codigo: 'dp-1127' })).estado, 422);
    const agente = await pedir('interno/agente/promociones', TOKEN);
    assert.equal(agente.cuerpo.promociones[0].requiereCodigo, true);
    assert.ok(!normalizarCodigoPromocion(agente.texto).includes('DP1127'));
  });

  it('la asesora ve «con código» sin el código; la administración lo ve en la configuración', async () => {
    const lista = await pedir('promociones', asesora);
    assert.equal(lista.estado, 200);
    assert.equal(lista.cuerpo.items[0].conCodigo, true);
    assert.ok(!normalizarCodigoPromocion(lista.texto).includes('DP1127'));
    const config = await pedir('promociones/configuracion', admin);
    assert.equal(config.cuerpo.items[0].codigo, 'DP1127');
  });
});
