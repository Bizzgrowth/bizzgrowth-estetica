import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { METHOD_METADATA, PATH_METADATA, GUARDS_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import type { PGlite } from '@electric-sql/pglite';
import { CABECERA_CSV_PRECIOS, describirLimites } from '../../contratos/src/index';
import { CasosCuentas } from '../src/modulos/cuentas/casos-cuentas';
import { CasosAgenteInterno } from '../src/modulos/interno/casos-agente-interno';
import { CasosPrecios } from '../src/modulos/precios/casos-precios';
import { ControladorPreciosServicio } from '../src/modulos/precios/controlador-precios';
import {
  diaAnterior,
  elegirRegla,
  esFecha,
  estadoVigencia,
  hoyBogota,
  leerCsvPrecios,
  partirCsv,
  seSolapan,
  subtotal,
  validarRegla,
  type Regla,
} from '../src/modulos/precios/reglas-precio';
import { Auditor } from '../src/nucleo/auditor';
import { PERMISO, PUBLICO } from '../src/nucleo/decoradores';
import { ErrorConflicto, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearLead, crearCliente, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, diferencias, esquema, migracionesDelMigrador } from './apoyo-pglite';

/**
 * F-PRECIOS: reglas de precio por servicio, su historial, la
 * importación CSV y la garantía de (un precio de servicio nunca sale
 * por un canal automático). La cotización interna se retiró; sus
 * tablas (`cotizaciones`, `cotizacion_lineas`) siguen en la base, sin uso.
 */

let pg: PGlite;
const RAIZ = join(process.cwd(), '..');

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

function casos() {
  const db = baseConTransaccion(pg);
  const auditor = new Auditor(db as never);
  return { precios: new CasosPrecios(db as never, auditor) };
}

async function servicio(cuentaId: string, codigo: string, nombre: string, activo = true): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica, activo) VALUES ($1,$2,$3,$4,'general','Descripción pública',$5)`,
    [id, cuentaId, codigo, nombre, activo],
  );
  return id;
}

/** Una cuenta con una administradora (rol de plataforma admin: administra y ve precios). */
async function escenario() {
  const cuentaId = await crearCuenta(pg);
  const adminId = await crearUsuario(pg, cuentaId, 'Administradora');
  const admin = contextoDe(cuentaId, adminId, 'admin', 'Administradora');
  const lunar = await servicio(cuentaId, `LUN-${randomUUID().slice(0, 6)}`, 'Retiro de pieza');
  const plan = await servicio(cuentaId, `PLN-${randomUUID().slice(0, 6)}`, 'Plan');
  return { cuentaId, adminId, admin, lunar, plan };
}

const BASE = {
  cantidadDesde: null,
  cantidadHasta: null,
  zona: null,
  unidad: 'unidad',
  formaValor: 'total',
  vigenteDesde: '2026-01-01',
  vigenteHasta: null,
  nota: null,
};

function regla(parcial: Partial<Regla>): Regla {
  return {
    id: randomUUID(),
    tipo: 'por_cantidad',
    cantidadDesde: 1,
    cantidadHasta: 1,
    zona: null,
    unidad: 'unidad',
    valorCop: 1000,
    formaValor: 'total',
    vigenteDesde: '2026-01-01',
    vigenteHasta: null,
    version: 1,
    ...parcial,
  };
}

//************************************************//
//****  040                                   ****//
//************************************************//

describe('F-PRECIOS · la 040', () => {


  it('el valor es integer (sin coma flotante) y la base rechaza 0, negativos y más de mil millones', async () => {
    const tipo = await pg.query<{ t: string }>(
      `SELECT format_type(atttypid, atttypmod) AS t FROM pg_attribute WHERE attrelid = 'precios_servicio'::regclass AND attname = 'valor_cop'`,
    );
    assert.equal(tipo.rows[0]?.t, 'integer');
    const e = await escenario();
    for (const valor of [0, -5, 1_000_000_001]) {
      await assert.rejects(
        pg.query(
          `INSERT INTO precios_servicio (id, cuenta_id, servicio_id, tipo, cantidad_desde, cantidad_hasta, valor_cop, forma_valor, vigente_desde)
           VALUES ($1,$2,$3,'por_cantidad',1,1,$4,'total','2026-01-01')`,
          [randomUUID(), e.cuentaId, e.lunar, valor],
        ),
        /check constraint/i,
      );
    }
  });

  it('los límites tienen la forma de su tipo', async () => {
    const e = await escenario();
    const malos: [string, number | null, number | null, string | null][] = [
      ['por_cantidad', 1, 2, null],
      ['por_cantidad', 1, 1, 'Rostro'],
      ['por_rango', 5, 3, null],
      ['por_rango', 0, null, null],
      ['por_zona', 1, null, 'Rostro'],
      ['por_zona', null, null, '   '],
      ['otro', 1, 1, null],
    ];
    for (const [tipo, desde, hasta, zona] of malos) {
      await assert.rejects(
        pg.query(
          `INSERT INTO precios_servicio (id, cuenta_id, servicio_id, tipo, cantidad_desde, cantidad_hasta, zona, valor_cop, forma_valor, vigente_desde)
           VALUES ($1,$2,$3,$4,$5,$6,$7,1000,'total','2026-01-01')`,
          [randomUUID(), e.cuentaId, e.lunar, tipo, desde, hasta, zona],
        ),
        /check constraint/i,
        `${tipo} ${desde} ${hasta} ${zona}`,
      );
    }
  });

  it('el disparador rechaza solapes del mismo servicio (también por SQL directo) y una regla de otra cuenta', async () => {
    const e = await escenario();
    const insertar = (tipo: string, desde: number | null, hasta: number | null, zona: string | null, vDesde: string, vHasta: string | null, servicioId = e.lunar, cuentaId = e.cuentaId) =>
      pg.query(
        `INSERT INTO precios_servicio (id, cuenta_id, servicio_id, tipo, cantidad_desde, cantidad_hasta, zona, valor_cop, forma_valor, vigente_desde, vigente_hasta)
         VALUES ($1,$2,$3,$4,$5,$6,$7,1000,'total',$8,$9)`,
        [randomUUID(), cuentaId, servicioId, tipo, desde, hasta, zona, vDesde, vHasta],
      );
    await insertar('por_rango', 1, 3, null, '2026-01-01', '2026-06-30');
    await assert.rejects(insertar('por_cantidad', 2, 2, null, '2026-03-01', null), /precio_solapado/);
    await assert.rejects(insertar('por_rango', 3, null, null, '2026-06-30', null), /precio_solapado/);
    await insertar('por_rango', 4, null, null, '2026-01-01', null);
    await insertar('por_rango', 1, 3, null, '2026-07-01', null);
    await insertar('por_zona', null, null, 'Rostro completo', '2026-01-01', null);
    await assert.rejects(insertar('por_zona', null, null, '  rostro   COMPLETO ', '2026-05-01', null), /precio_solapado/);
    await insertar('por_zona', null, null, 'Lunar pequeño', '2026-01-01', null);
    // Otro servicio, la misma regla: no choca.
    await insertar('por_rango', 1, 3, null, '2026-01-01', null, e.plan);
    // La cuenta de la regla tiene que ser la del servicio.
    const otra = await crearCuenta(pg);
    await assert.rejects(insertar('por_cantidad', 9, 9, null, '2026-01-01', null, e.plan, otra), /precio_de_otra_cuenta/);
  });

  it('el historial lo escribe la base en cada versión, con antes y después, y no se puede editar', async () => {
    const e = await escenario();
    const id = randomUUID();
    await pg.query(
      `INSERT INTO precios_servicio (id, cuenta_id, servicio_id, tipo, cantidad_desde, cantidad_hasta, valor_cop, forma_valor, vigente_desde, origen, creado_por, actualizado_por)
       VALUES ($1,$2,$3,'por_cantidad',1,1,4321000,'total','2026-01-01','sql',$4,$4)`,
      [id, e.cuentaId, e.lunar, e.adminId],
    );
    await pg.query(`UPDATE precios_servicio SET valor_cop = 4400000, motivo_cambio = 'Ajuste', origen = 'panel' WHERE id = $1`, [id]);
    // Anular quién la creó (se eliminó el usuario) no es un cambio de la regla.
    await pg.query(`UPDATE precios_servicio SET creado_por = NULL WHERE id = $1`, [id]);
    const historial = await pg.query<{ version: number; operacion: string; antes: any; despues: any; origen: string; motivo: string | null; hecho_por_nombre: string | null }>(
      `SELECT version, operacion, antes, despues, origen, motivo, hecho_por_nombre FROM precios_servicio_historial WHERE precio_id = $1 ORDER BY version`,
      [id],
    );
    assert.equal(historial.rows.length, 2);
    assert.deepEqual(
      historial.rows.map(h => [h.version, h.operacion, h.antes?.valorCop ?? null, h.despues.valorCop, h.origen, h.motivo]),
      [
        [1, 'creado', null, 4321000, 'sql', null],
        [2, 'editado', 4321000, 4400000, 'panel', 'Ajuste'],
      ],
    );
    assert.equal(historial.rows[0]?.hecho_por_nombre, 'Administradora');
    await assert.rejects(pg.query(`UPDATE precios_servicio_historial SET motivo = 'otro' WHERE precio_id = $1`, [id]), /historial_precios_inmutable/);
    const version = await pg.query<{ version: number }>(`SELECT version FROM precios_servicio WHERE id = $1`, [id]);
    assert.equal(version.rows[0]?.version, 2);
  });

  it('un servicio [EJEMPLO] no se puede activar; la restricción es NOT VALID y no revisa filas viejas', async () => {
    const e = await escenario();
    await assert.rejects(servicio(e.cuentaId, 'EJEMPLO-X', '[EJEMPLO] X', true), /servicio_ejemplo_inactivo/);
    await assert.rejects(servicio(e.cuentaId, 'EJEMPLO-Y', 'Nombre sin marca', true), /servicio_ejemplo_inactivo/);
    const inactivo = await servicio(e.cuentaId, 'EJEMPLO-Z', '[EJEMPLO] Z', false);
    await assert.rejects(pg.query(`UPDATE servicios SET activo = true WHERE id = $1`, [inactivo]), /servicio_ejemplo_inactivo/);
    const definicion = await pg.query<{ d: string; validada: boolean }>(
      `SELECT pg_get_constraintdef(oid) AS d, convalidated AS validada FROM pg_constraint WHERE conname = 'servicio_ejemplo_inactivo'`,
    );
    assert.equal(definicion.rows[0]?.validada, false);
  });

  // La cotización interna se retiró, pero sus tablas siguen: las
  // filas que queden se siguen yendo con la cuenta o con el lead.
  it('borrar la cuenta se lleva reglas, historial y cotizaciones (CASCADE), y borrar un lead se lleva sus cotizaciones', async () => {
    const e = await escenario();
    const { precios } = casos();
    await precios.crear(e.admin, { ...BASE, servicioId: e.lunar, tipo: 'por_cantidad', cantidadDesde: 1, valorCop: 50000 });
    const lead = await crearLead(pg, e.cuentaId);
    const cliente = await crearCliente(pg, e.cuentaId);
    for (const [leadId, clienteId] of [[lead, null], [null, cliente]] as const) {
      await pg.query(
        `INSERT INTO cotizaciones (id, cuenta_id, lead_id, cliente_id, fecha_precios, total_cop, nota, creada_por, creada_por_nombre)
         VALUES ($1,$2,$3,$4,'2026-10-26',50000,NULL,$5,'Administradora')`,
        [randomUUID(), e.cuentaId, leadId, clienteId, e.adminId],
      );
    }
    await pg.query(`DELETE FROM leads WHERE id = $1`, [lead]);
    const quedan = await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM cotizaciones WHERE cuenta_id = $1`, [e.cuentaId]);
    assert.equal(quedan.rows[0]?.n, 1);

    const ownerId = await crearUsuario(pg, e.cuentaId, 'Dueña');
    const db = baseConTransaccion(pg);
    await new CasosCuentas(db as never, new Auditor(db as never)).eliminar(contextoDe(e.cuentaId, ownerId, 'owner'), e.cuentaId);
    for (const tabla of ['precios_servicio', 'precios_servicio_historial', 'cotizaciones']) {
      const filas = await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${tabla} WHERE cuenta_id = $1`, [e.cuentaId]);
      assert.equal(filas.rows[0]?.n, 0, tabla);
    }
  });
});

//************************************************//
//****  Reglas puras                          ****//
//************************************************//

describe('F-PRECIOS · reglas puras', () => {
  it('valida el valor: entero de verdad, sin decimales, sin texto ni puntos', () => {
    const base = { ...BASE, tipo: 'por_cantidad', cantidadDesde: 1 };
    assert.ok(validarRegla({ ...base, valorCop: 1500000 }).datos);
    for (const malo of [1500000.5, '1500000', '1.500.000', 0, -1, 1_000_000_001, Number.NaN, null]) {
      const r = validarRegla({ ...base, valorCop: malo });
      assert.equal(r.datos, null, String(malo));
      assert.ok(r.detalles.some(d => d.campo === 'valorCop'), String(malo));
    }
  });

  it('cada tipo exige sus límites; por cantidad copia la cantidad; la zona se normaliza; [EJEMPLO] está reservado', () => {
    const cantidad = validarRegla({ ...BASE, tipo: 'por_cantidad', cantidadDesde: 2, valorCop: 10 });
    assert.equal(cantidad.datos?.cantidadHasta, 2);
    assert.equal(validarRegla({ ...BASE, tipo: 'por_cantidad', cantidadDesde: 2, cantidadHasta: 3, valorCop: 10 }).datos, null);
    assert.equal(validarRegla({ ...BASE, tipo: 'por_rango', cantidadDesde: 4, cantidadHasta: 2, valorCop: 10 }).datos, null);
    assert.equal(validarRegla({ ...BASE, tipo: 'por_rango', cantidadDesde: 4, valorCop: 10 }).datos?.cantidadHasta, null);
    assert.equal(validarRegla({ ...BASE, tipo: 'por_rango', cantidadDesde: 1.5, valorCop: 10 }).datos, null);
    assert.equal(validarRegla({ ...BASE, tipo: 'por_zona', cantidadDesde: 1, zona: 'Rostro', valorCop: 10 }).datos, null);
    assert.equal(validarRegla({ ...BASE, tipo: 'por_zona', zona: '  Rostro   completo ', valorCop: 10 }).datos?.zona, 'Rostro completo');
    assert.equal(validarRegla({ ...BASE, tipo: 'por_zona', zona: 'Rostro [EJEMPLO]', valorCop: 10 }).datos, null);
    assert.equal(validarRegla({ ...BASE, tipo: 'por_cantidad', cantidadDesde: 1, zona: 'Rostro', valorCop: 10 }).datos, null);
    assert.equal(validarRegla({ ...BASE, tipo: 'por_cantidad', cantidadDesde: 1, valorCop: 10, nota: 'Precio [EJEMPLO]' }).datos, null);
    assert.equal(validarRegla({ ...BASE, tipo: 'por_cantidad', cantidadDesde: 1, valorCop: 10, formaValor: 'otra' }).datos, null);
    assert.equal(validarRegla({ ...BASE, tipo: 'por_cantidad', cantidadDesde: 1, valorCop: 10, vigenteDesde: '2026-02-30' }).datos, null);
    assert.equal(validarRegla({ ...BASE, tipo: 'por_cantidad', cantidadDesde: 1, valorCop: 10, vigenteHasta: '2025-12-31' }).datos, null);
    assert.equal(validarRegla({ ...BASE, tipo: 'por_cantidad', cantidadDesde: 1, valorCop: 10, unidad: '' }).datos?.unidad, 'unidad');
  });

  it('solapes: fechas y cantidades cerradas, rangos abiertos, zonas sin mayúsculas, tipos de distinta dimensión no chocan', () => {
    assert.equal(seSolapan(regla({ cantidadDesde: 1, cantidadHasta: 3, tipo: 'por_rango' }), regla({ cantidadDesde: 3, cantidadHasta: 3 })), true);
    assert.equal(seSolapan(regla({ cantidadDesde: 1, cantidadHasta: 3, tipo: 'por_rango' }), regla({ cantidadDesde: 4, cantidadHasta: 4 })), false);
    assert.equal(seSolapan(regla({ cantidadDesde: 4, cantidadHasta: null, tipo: 'por_rango' }), regla({ cantidadDesde: 900, cantidadHasta: 900 })), true);
    assert.equal(seSolapan(regla({ vigenteHasta: '2026-03-31' }), regla({ vigenteDesde: '2026-04-01' })), false);
    assert.equal(seSolapan(regla({ vigenteHasta: '2026-04-01' }), regla({ vigenteDesde: '2026-04-01' })), true);
    assert.equal(seSolapan(regla({ tipo: 'por_zona', cantidadDesde: null, cantidadHasta: null, zona: 'Rostro' }), regla({ tipo: 'por_zona', cantidadDesde: null, cantidadHasta: null, zona: ' rostro ' })), true);
    assert.equal(seSolapan(regla({ tipo: 'por_zona', cantidadDesde: null, cantidadHasta: null, zona: 'Rostro' }), regla({})), false);
  });

  it('elige la regla vigente que contiene la cantidad o la zona, y nunca extrapola', () => {
    const reglas = [
      regla({ id: 'una', cantidadDesde: 1, cantidadHasta: 1, valorCop: 1500 }),
      regla({ id: 'dos', cantidadDesde: 2, cantidadHasta: 2, valorCop: 2800 }),
      regla({ id: 'rango', tipo: 'por_rango', cantidadDesde: 5, cantidadHasta: null, valorCop: 1000, formaValor: 'por_unidad' }),
      regla({ id: 'futura', tipo: 'por_rango', cantidadDesde: 3, cantidadHasta: 4, valorCop: 9, vigenteDesde: '2099-01-01' }),
      regla({ id: 'zona', tipo: 'por_zona', cantidadDesde: null, cantidadHasta: null, zona: 'Rostro completo', valorCop: 700, formaValor: 'por_unidad' }),
    ];
    assert.equal(elegirRegla(reglas, '2026-10-26', 1, null).regla?.id, 'una');
    assert.equal(elegirRegla(reglas, '2026-10-26', 2, null).regla?.id, 'dos');
    assert.equal(elegirRegla(reglas, '2026-10-26', 7, null).regla?.id, 'rango');
    const tres = elegirRegla(reglas, '2026-10-26', 3, null);
    assert.equal(tres.regla, null);
    assert.match(tres.motivo ?? '', /No hay un precio vigente para 3/);
    assert.equal(elegirRegla(reglas, '2099-01-02', 3, null).regla?.id, 'futura');
    assert.equal(elegirRegla(reglas, '2026-10-26', 2, 'ROSTRO  completo').regla?.id, 'zona');
    assert.match(elegirRegla(reglas, '2026-10-26', 1, 'Espalda').motivo ?? '', /zona «Espalda»/);
    assert.match(elegirRegla([reglas[4]!], '2026-10-26', 1, null).motivo ?? '', /elige la zona/);
    assert.match(elegirRegla([], '2026-10-26', 1, null).motivo ?? '', /No hay precios vigentes/);
    assert.equal(subtotal(reglas[1]!, 2), 2800);
    assert.equal(subtotal(reglas[2]!, 7), 7000);
  });

  it('fechas: hoy es el del negocio, días que no existen no pasan, vigencia y día anterior', () => {
    assert.equal(hoyBogota(new Date('2026-10-27T03:00:00Z')), '2026-10-26');
    assert.equal(hoyBogota(new Date('2026-10-27T05:00:00Z')), '2026-10-27');
    assert.equal(esFecha('2026-02-29'), false);
    assert.equal(esFecha('2028-02-29'), true);
    assert.equal(esFecha('26-10-2026'), false);
    assert.equal(diaAnterior('2026-03-01'), '2026-02-28');
    assert.equal(estadoVigencia({ vigenteDesde: '2026-11-01', vigenteHasta: null }, '2026-10-26'), 'programada');
    assert.equal(estadoVigencia({ vigenteDesde: '2026-01-01', vigenteHasta: '2026-10-25' }, '2026-10-26'), 'vencida');
    assert.equal(estadoVigencia({ vigenteDesde: '2026-01-01', vigenteHasta: '2026-10-26' }, '2026-10-26'), 'vigente');
  });

  it('describe los límites para la persona', () => {
    assert.equal(describirLimites({ tipo: 'por_cantidad', cantidadDesde: 2, cantidadHasta: 2, zona: null, unidad: 'sesión' }), '2 sesiones');
    assert.equal(describirLimites({ tipo: 'por_rango', cantidadDesde: 3, cantidadHasta: 5, zona: null, unidad: 'unidad' }), 'de 3 a 5 unidades');
    assert.equal(describirLimites({ tipo: 'por_rango', cantidadDesde: 10, cantidadHasta: null, zona: null, unidad: 'ml' }), '10 ml o más');
    assert.equal(describirLimites({ tipo: 'por_zona', cantidadDesde: null, cantidadHasta: null, zona: 'Rostro', unidad: 'zona' }), 'Zona: Rostro');
  });
});

//************************************************//
//****  CSV                                   ****//
//************************************************//

const CABECERA = CABECERA_CSV_PRECIOS.join(',');

describe('F-PRECIOS · CSV con validación estricta', () => {
  it('lee coma o punto y coma, comillas, BOM y fin de línea de Windows', () => {
    const coma = leerCsvPrecios(`﻿${CABECERA}\r\nLUN,por_cantidad,1,,,,1500000,total,2026-01-01,,"Incluye control, y revisión"\r\n`);
    assert.deepEqual(coma.errores, []);
    assert.equal(coma.filas[0]?.datos.nota, 'Incluye control, y revisión');
    assert.equal(coma.filas[0]?.datos.cantidadHasta, 1);
    const puntoYComa = leerCsvPrecios(`${CABECERA_CSV_PRECIOS.join(';')}\nLUN;por_zona;;;Rostro completo;zona;800000;por_unidad;2026-01-01;2026-12-31;\n`);
    assert.deepEqual(puntoYComa.errores, []);
    assert.equal(puntoYComa.filas[0]?.datos.zona, 'Rostro completo');
    assert.equal(partirCsv('a;"b;c";d').filas[0]?.length, 3);
  });

  it('rechaza cabecera distinta, columnas de más o de menos, comillas abiertas y archivos que no son UTF-8', () => {
    assert.equal(leerCsvPrecios('codigo,tipo\nA,por_cantidad').errores[0]?.campo, 'cabecera');
    const columnas = leerCsvPrecios(`${CABECERA}\nLUN,por_cantidad,1,,,,1500000,total,2026-01-01,\n`);
    assert.match(columnas.errores[0]?.mensaje ?? '', /10 columnas; deben ser 11/);
    assert.equal(columnas.errores[0]?.linea, 2);
    assert.match(leerCsvPrecios(`${CABECERA}\nLUN,"abierta\n`).errores[0]?.mensaje ?? '', /comillas sin cerrar/);
    assert.match(leerCsvPrecios(`${CABECERA}\nLUN,por_cantidad,1,,,,15�0,total,2026-01-01,,\n`).errores[0]?.mensaje ?? '', /UTF-8/);
    assert.match(leerCsvPrecios(CABECERA).errores[0]?.mensaje ?? '', /No hay filas/);
    assert.match(leerCsvPrecios('').errores[0]?.mensaje ?? '', /Falta/);
    const muchas = `${CABECERA}\n${'LUN,por_cantidad,1,,,,1,total,2026-01-01,,\n'.repeat(1001)}`;
    assert.match(leerCsvPrecios(muchas).errores[0]?.mensaje ?? '', /máximo es 1000|pasa de/);
  });

  it('el valor va solo con dígitos: decimales, puntos, comas, signos, espacios y ceros a la izquierda son error, con su línea y columna', () => {
    for (const malo of ['1500000.5', '1.500.000', '"1,500,000"', '$1500000', ' 15 00', '01500000', '-1500000', '1e6']) {
      const leido = leerCsvPrecios(`${CABECERA}\nLUN,por_cantidad,1,,,,${malo},total,2026-01-01,,\n`);
      assert.equal(leido.filas.length, 0, malo);
      assert.ok(leido.errores.some(e => e.linea === 2 && e.campo === 'valor_cop'), `${malo}: ${JSON.stringify(leido.errores)}`);
    }
  });

  it('junta todos los errores del archivo, no solo el primero', () => {
    const leido = leerCsvPrecios(
      `${CABECERA}\nLUN,por_cantidad,1,,,,1000,total,2026-01-01,,\nLUN,por_otra,1,,,,1000,total,2026-01-01,,\nTOX,por_rango,3,2,,,1000,total,2026-13-01,,\n`,
    );
    assert.equal(leido.filas.length, 1);
    assert.deepEqual(
      leido.errores.map(e => `${e.linea}:${e.campo}`),
      ['3:tipo', '4:cantidad_hasta', '4:vigente_desde'],
    );
  });
});

//************************************************//
//****  CasosPrecios                          ****//
//************************************************//

describe('F-PRECIOS · reglas desde el panel', () => {
  it('crea, lista con su estado, y deja auditoría SIN el valor e historial CON el valor', async () => {
    const e = await escenario();
    const { precios } = casos();
    const creada = await precios.crear(e.admin, { ...BASE, servicioId: e.lunar, tipo: 'por_cantidad', cantidadDesde: 1, valorCop: 4321987 });
    assert.equal(creada.valorCop, 4321987);
    assert.equal(creada.version, 1);
    assert.equal(creada.estado, 'vigente');
    assert.equal(creada.creadoPor, 'Administradora');
    await precios.crear(e.admin, { ...BASE, servicioId: e.lunar, tipo: 'por_cantidad', cantidadDesde: 2, valorCop: 10, vigenteDesde: '2099-01-01' });
    await precios.crear(e.admin, { ...BASE, servicioId: e.plan, tipo: 'por_rango', cantidadDesde: 1, valorCop: 10, vigenteHasta: '2026-01-31' });
    const todas = await precios.listar(e.admin);
    assert.deepEqual(todas.items.map(p => `${p.servicioNombre}:${p.estado}`), ['Plan:vencida', 'Retiro de pieza:vigente', 'Retiro de pieza:programada']);
    assert.equal((await precios.listar(e.admin, e.plan, 'vencida')).items.length, 1);
    assert.equal((await precios.listar(e.admin, undefined, 'programada')).items.length, 1);
    await assert.rejects(precios.listar(e.admin, undefined, 'raro'), ErrorValidacion);

    const auditoria = await pg.query<{ despues: unknown }>(`SELECT despues FROM auditoria WHERE recurso = 'precio_servicio' AND recurso_id = $1`, [creada.id]);
    assert.equal(auditoria.rows.length, 1);
    assert.doesNotMatch(JSON.stringify(auditoria.rows), /4321987/);
    const historial = await precios.historial(e.admin, creada.id);
    assert.equal(historial.items[0]?.despues.valorCop, 4321987);
    assert.equal(historial.items[0]?.origen, 'panel');
  });

  it('rechaza un valor con decimales o como texto, un solape (diciendo con qué choca) y el servicio de otra cuenta', async () => {
    const e = await escenario();
    const { precios } = casos();
    for (const valorCop of [1500000.5, '1500000']) {
      await assert.rejects(precios.crear(e.admin, { ...BASE, servicioId: e.lunar, tipo: 'por_cantidad', cantidadDesde: 1, valorCop }), ErrorValidacion);
    }
    await precios.crear(e.admin, { ...BASE, servicioId: e.lunar, tipo: 'por_rango', cantidadDesde: 1, cantidadHasta: 5, valorCop: 100 });
    await assert.rejects(
      precios.crear(e.admin, { ...BASE, servicioId: e.lunar, tipo: 'por_cantidad', cantidadDesde: 3, valorCop: 100 }),
      (error: unknown) => error instanceof ErrorConflicto && /de 1 a 5 unidades/.test(error.detalles[0]?.mensaje ?? ''),
    );
    const otra = await escenario();
    await assert.rejects(precios.crear(e.admin, { ...BASE, servicioId: otra.lunar, tipo: 'por_cantidad', cantidadDesde: 1, valorCop: 1 }), ErrorNoEncontrado);
  });

  it('las rutas de precios son de quien administra «Servicios» (servicio:administrar): ver, crear, cambiar e importar', () => {
    for (const nombre of Object.getOwnPropertyNames(ControladorPreciosServicio.prototype).filter(n => n !== 'constructor')) {
      const manejador = (ControladorPreciosServicio.prototype as unknown as Record<string, object>)[nombre]!;
      assert.equal(Reflect.getMetadata(PERMISO, manejador), 'servicio:administrar', nombre);
    }
  });

  it('editar exige motivo, sube la versión, guarda antes y después y no acepta un cambio vacío', async () => {
    const e = await escenario();
    const { precios } = casos();
    const creada = await precios.crear(e.admin, { ...BASE, servicioId: e.lunar, tipo: 'por_zona', zona: 'Rostro', unidad: 'zona', formaValor: 'por_unidad', valorCop: 700000 });
    const cambio = { ...BASE, tipo: 'por_zona', zona: 'Rostro', unidad: 'zona', formaValor: 'por_unidad', valorCop: 750000 };
    await assert.rejects(precios.editar(e.admin, creada.id, cambio), (error: unknown) => error instanceof ErrorValidacion && error.detalles.some(d => d.campo === 'motivo'));
    await assert.rejects(precios.editar(e.admin, creada.id, { ...cambio, valorCop: 700000, motivo: 'Nada' }), /No cambiaste nada/);
    await assert.rejects(precios.editar(e.admin, creada.id, { ...cambio, motivo: 'Ajuste', servicioId: e.plan }), ErrorValidacion);
    const editada = await precios.editar(e.admin, creada.id, { ...cambio, motivo: 'Lista de noviembre' });
    assert.equal(editada.version, 2);
    assert.equal(editada.valorCop, 750000);
    const historial = await precios.historial(e.admin, creada.id);
    assert.deepEqual(
      historial.items.map(h => [h.version, h.antes?.valorCop ?? null, h.despues.valorCop, h.motivo, h.hechoPor]),
      [
        [2, 700000, 750000, 'Lista de noviembre', 'Administradora'],
        [1, null, 700000, null, 'Administradora'],
      ],
    );
    const auditoria = await pg.query<{ despues: unknown }>(`SELECT despues FROM auditoria WHERE accion = 'precio_servicio_editado' AND recurso_id = $1`, [creada.id]);
    assert.doesNotMatch(JSON.stringify(auditoria.rows), /750000|700000|Lista de noviembre/, 'ni el valor ni el motivo (texto libre) van a auditoria');
    await assert.rejects(precios.editar(e.admin, randomUUID(), { ...cambio, motivo: 'x x x' }), ErrorNoEncontrado);
    await assert.rejects(precios.historial(e.admin, 'no-es-uuid'), ErrorNoEncontrado);
  });

  it('nuevo valor desde una fecha: cierra la regla el día antes y abre otra igual, en una transacción', async () => {
    const e = await escenario();
    const { precios } = casos();
    const creada = await precios.crear(e.admin, { ...BASE, servicioId: e.lunar, tipo: 'por_rango', cantidadDesde: 1, valorCop: 100000, formaValor: 'por_unidad', nota: 'Incluye control' });
    await assert.rejects(precios.nuevoValor(e.admin, creada.id, { valorCop: 120000, desde: '2026-01-01', motivo: 'Subida' }), ErrorValidacion);
    await assert.rejects(precios.nuevoValor(e.admin, creada.id, { valorCop: 120000.5, desde: '2026-12-01', motivo: 'Subida' }), ErrorValidacion);
    const { cerrada, nueva } = await precios.nuevoValor(e.admin, creada.id, { valorCop: 120000, desde: '2026-12-01', motivo: 'Subida de diciembre' });
    assert.equal(cerrada.vigenteHasta, '2026-11-30');
    assert.equal(cerrada.version, 2);
    assert.deepEqual(
      [nueva.vigenteDesde, nueva.vigenteHasta, nueva.valorCop, nueva.tipo, nueva.cantidadDesde, nueva.cantidadHasta, nueva.formaValor, nueva.nota],
      ['2026-12-01', null, 120000, 'por_rango', 1, null, 'por_unidad', 'Incluye control'],
    );
  });

  it('importar CSV: simular no escribe; con un error no se escribe nada; sin errores, todo en una transacción con origen csv', async () => {
    const e = await escenario();
    const { precios } = casos();
    const codigos = await pg.query<{ id: string; codigo: string }>(`SELECT id, codigo FROM servicios WHERE id = ANY($1::uuid[])`, [[e.lunar, e.plan]]);
    const lunar = codigos.rows.find(c => c.id === e.lunar)!.codigo;
    const plan = codigos.rows.find(c => c.id === e.plan)!.codigo;
    await precios.crear(e.admin, { ...BASE, servicioId: e.plan, tipo: 'por_rango', cantidadDesde: 10, valorCop: 1 });
    const contar = async () => (await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM precios_servicio WHERE cuenta_id = $1`, [e.cuentaId])).rows[0]?.n;
    const conErrores = [
      CABECERA,
      `${lunar},por_cantidad,1,,,,1500000,total,2026-01-01,,`,
      `${lunar},por_cantidad,1,,,,1600000,total,2026-06-01,,`,
      `NOEXISTE,por_cantidad,1,,,,1000,total,2026-01-01,,`,
      `${plan},por_rango,5,12,,,1000,por_unidad,2026-01-01,,`,
      `${lunar},por_cantidad,2,,,,1.500.000,total,2026-01-01,,`,
    ].join('\n');
    const simulado = await precios.importarCsv(e.admin, { csv: conErrores, simular: true });
    assert.equal(simulado.simulado, true);
    assert.equal(simulado.filas, 5);
    assert.deepEqual(
      simulado.errores.map(x => `${x.linea}:${x.campo}`),
      ['3:fila', '4:codigo_servicio', '5:fila', '6:valor_cop'],
    );
    assert.match(simulado.errores[0]!.mensaje, /línea 2 del mismo archivo/);
    assert.match(simulado.errores[2]!.mensaje, /ya existe/);
    assert.equal(await contar(), 1);
    await assert.rejects(precios.importarCsv(e.admin, { csv: conErrores }), (error: unknown) => error instanceof ErrorValidacion && /4 error/.test(error.message));
    assert.equal(await contar(), 1, 'con errores no se escribe nada');
    await assert.rejects(precios.importarCsv(e.admin, { csv: conErrores, simular: 'si' }), ErrorValidacion);

    const bueno = [CABECERA, `${lunar},por_cantidad,1,,,,1500000,total,2026-01-01,,`, `${lunar},por_cantidad,2,2,,,2800000,total,2026-01-01,,Dos unidades`].join('\n');
    assert.deepEqual((await precios.importarCsv(e.admin, { csv: bueno, simular: true })).errores, []);
    assert.equal(await contar(), 1);
    const importado = await precios.importarCsv(e.admin, { csv: bueno });
    assert.deepEqual([importado.simulado, importado.filas, importado.creadas], [false, 2, 2]);
    assert.equal(await contar(), 3);
    const origen = await pg.query<{ origen: string; motivo_cambio: string }>(
      `SELECT origen, motivo_cambio FROM precios_servicio WHERE servicio_id = $1 ORDER BY cantidad_desde`,
      [e.lunar],
    );
    assert.deepEqual(origen.rows.map(f => f.origen), ['csv', 'csv']);
    assert.match(origen.rows[0]!.motivo_cambio, /Importación CSV \(línea 2\)/);
    const historial = await pg.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM precios_servicio_historial h JOIN precios_servicio p ON p.id = h.precio_id WHERE p.servicio_id = $1 AND h.origen = 'csv'`,
      [e.lunar],
    );
    assert.equal(historial.rows[0]?.n, 2);
    const auditoria = await pg.query<{ despues: unknown }>(`SELECT despues FROM auditoria WHERE accion = 'precios_importados_csv' AND cuenta_id = $1`, [e.cuentaId]);
    assert.doesNotMatch(JSON.stringify(auditoria.rows), /1500000|2800000/);
  });
});

//************************************************//
//****: nunca por un canal automático ****//
//************************************************//

function archivos(carpeta: string): string[] {
  const salida: string[] = [];
  for (const nombre of readdirSync(carpeta)) {
    if (nombre === 'node_modules' || nombre === 'dist') continue;
    const ruta = join(carpeta, nombre);
    if (statSync(ruta).isDirectory()) salida.push(...archivos(ruta));
    else if (/\.(ts|js|mjs|json|sql|md)$/.test(nombre)) salida.push(ruta);
  }
  return salida;
}

function rutas(controlador: Function): { ruta: string; permiso: string | undefined; publico: boolean; guardas: unknown }[] {
  const base = String(Reflect.getMetadata(PATH_METADATA, controlador));
  const prototipo = controlador.prototype as Record<string, unknown>;
  return Object.getOwnPropertyNames(prototipo)
    .filter(nombre => nombre !== 'constructor' && typeof prototipo[nombre] === 'function')
    .map(nombre => prototipo[nombre] as Function)
    .filter(manejador => Reflect.getMetadata(PATH_METADATA, manejador) !== undefined)
    .map(manejador => ({
      ruta: `${RequestMethod[Reflect.getMetadata(METHOD_METADATA, manejador) as RequestMethod]} /api/${base}/${String(Reflect.getMetadata(PATH_METADATA, manejador))}`.replace(/\/+$/, ''),
      permiso: Reflect.getMetadata(PERMISO, manejador) as string | undefined,
      publico: Reflect.getMetadata(PUBLICO, manejador) === true || Reflect.getMetadata(PUBLICO, controlador) === true,
      guardas: Reflect.getMetadata(GUARDS_METADATA, manejador) ?? Reflect.getMetadata(GUARDS_METADATA, controlador),
    }));
}

describe('F-PRECIOS · : los precios nunca salen por un canal automático (004_rbac.sql:114)', () => {
  it('el contexto que recibe el agente de IA no trae reglas, valores ni servicios de ejemplo', async () => {
    const sola = await baseNueva();
    try {
      await aplicar(sola, await migracionesDelMigrador());
      const cuentaId = randomUUID();
      await sola.query(`INSERT INTO cuentas (id, nombre) VALUES ($1, 'Única')`, [cuentaId]);
      await sola.query(`INSERT INTO ajustes_cuenta (cuenta_id, texto_identificacion, costo_asesoria_cop) VALUES ($1, 'Asistente', 0)`, [cuentaId]);
      const real = randomUUID();
      await sola.query(
        `INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica, activo) VALUES ($1,$2,'LUN','Retiro de pieza','general','Retiro de piezas.',true)`,
        [real, cuentaId],
      );
      const ejemplo = randomUUID();
      await sola.query(
        `INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica, activo) VALUES ($1,$2,'EJEMPLO-A','[EJEMPLO] A','ejemplo','[EJEMPLO]',false)`,
        [ejemplo, cuentaId],
      );
      for (const [servicioId, valor] of [[real, 7654321], [ejemplo, 1111]] as const) {
        await sola.query(
          `INSERT INTO precios_servicio (id, cuenta_id, servicio_id, tipo, cantidad_desde, cantidad_hasta, zona, valor_cop, forma_valor, vigente_desde)
           VALUES ($1,$2,$3,'por_zona',NULL,NULL,'Rostro completo',$4,'total','2026-01-01')`,
          [randomUUID(), cuentaId, servicioId, valor],
        );
      }
      const db = baseConTransaccion(sola);
      const agente = new CasosAgenteInterno(db as never, cifradorTransparente as never, { hash: (t: string) => `h-${t}` } as never, new Auditor(db as never));
      const contexto = await agente.contexto({ chatwootConversacionId: '1', telefono: '+573001234567', nombre: 'Prueba' });
      // Sin los identificadores (un UUID podría contener «1111» por azar).
      const texto = JSON.stringify(contexto).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>');
      assert.deepEqual(contexto.servicios.map(p => p.nombre), ['Retiro de pieza']);
      assert.doesNotMatch(texto, /7654321|1111|Rostro completo|EJEMPLO|por_zona|cotiz/i);
    } finally {
      await sola.close();
    }
  });

  it('ni el agente, ni las plantillas, ni las campañas, ni los webhooks, ni Chatwoot tocan las tablas o el módulo de precios', () => {
    // «cotización» como palabra sí aparece en el agente (intención «pendientes_cotizacion»): se buscan las tablas, el módulo y las rutas.
    const PROHIBIDO = /precios_servicio|cotizacion_lineas|\bcotizaciones\b|modulos\/precios|CasosPrecios|CasosCotizaciones|precios-servicio/i;
    const carpetas = [
      'agente-ia/src',
      'meta-simulador/src',
      'backend/src/modulos/interno',
      'backend/src/chatbot',
      'backend/src/modulos/plantillas-whatsapp',
      'backend/src/modulos/supervision',
      'backend/src/modulos/chatwoot-webhook',
      'backend/src/modulos/chatwoot-app',
      'backend/src/modulos/agente',
      'backend/src/modulos/prompt-agente',
      'backend/src/integraciones',
    ];
    const culpables: string[] = [];
    for (const carpeta of carpetas) {
      for (const archivo of archivos(join(RAIZ, carpeta))) {
        if (PROHIBIDO.test(readFileSync(archivo, 'utf8'))) culpables.push(relative(RAIZ, archivo));
      }
    }
    assert.deepEqual(culpables, []);
    // En todo el backend, solo el módulo de precios (y su registro) lee o escribe esas tablas.
    const fuera = archivos(join(RAIZ, 'backend/src'))
      .filter(archivo => /precios_servicio|cotizacion_lineas|FROM cotizaciones|INTO cotizaciones|modulos\/precios|CasosPrecios|CasosCotizaciones/.test(readFileSync(archivo, 'utf8')))
      .map(archivo => relative(RAIZ, archivo))
      // `relative` usa el separador del sistema («\» en Windows): las rutas de comparación se arman con `join`.
      .filter(archivo => !archivo.startsWith(join('backend', 'src', 'modulos', 'precios') + sep) && archivo !== join('backend', 'src', 'app.module.ts'))
      // «Anonimizar» (supresión de los datos de un cliente, hecha por una persona) cuenta sus cotizaciones para decir qué
      // se borra y las borra. No lee ninguna cifra: abajo se comprueba que solo las cuenta.
      .filter(archivo => archivo !== join('backend', 'src', 'modulos', 'crm', 'anonimizar-cliente.ts'));
    assert.deepEqual(fuera, []);
    const anonimizar = readFileSync(join(RAIZ, 'backend', 'src', 'modulos', 'crm', 'anonimizar-cliente.ts'), 'utf8');
    const usos = [...anonimizar.matchAll(/.{0,40}(precios_servicio|cotizacion_lineas|FROM cotizaciones|INTO cotizaciones|modulos\/precios|CasosPrecios|CasosCotizaciones)/g)].map(m => m[0].trim());
    assert.deepEqual(usos, ['(SELECT count(*)::int FROM cotizaciones'], 'anonimizar solo cuenta las cotizaciones (y las borra)');
  });

  it('cada ruta exige ver precios o administrarlos, con la sesión de una persona: ninguna es pública, interna ni webhook', () => {
    const todas = rutas(ControladorPreciosServicio);
    assert.equal(todas.length, 6);
    for (const r of todas) {
      assert.ok(r.permiso === 'servicio:ver-precio' || r.permiso === 'servicio:administrar', `${r.ruta}: ${r.permiso}`);
      assert.equal(r.publico, false, r.ruta);
      assert.equal(r.guardas, undefined, `${r.ruta} no usa la guardia de servicio (token del agente)`);
      assert.doesNotMatch(r.ruta, /\/api\/(interno|webhooks)\//);
    }
    const escriben = todas.filter(r => !r.ruta.startsWith('GET') && r.ruta.includes('precios-servicio')).map(r => r.permiso);
    assert.deepEqual([...new Set(escriben)], ['servicio:administrar']);
  });


});
