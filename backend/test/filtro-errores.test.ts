import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { Body, Controller, Delete, Get, Module, PayloadTooLargeException, Post } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { cabecerasSegurasApi } from '../src/nucleo/cabeceras-api';
import { ErrorValidacion } from '../src/nucleo/errores-http';
import { FiltroErrores } from '../src/nucleo/filtro-errores';

/**
 * El filtro de errores y las cabeceras de la API, montados como en `src/main.ts`: lector JSON de 300 KB, cabeceras
 * de seguridad antes que él y el filtro global. Un cuerpo demasiado grande da 413 y un JSON mal formado 400 (no 500),
 * sin traza en el log; un fallo de verdad sigue dando 500 con traza.
 */

class ControladorPrueba {
  eco(cuerpo: { texto?: string }) {
    return { largo: cuerpo.texto?.length ?? 0 };
  }

  grande(): never {
    throw new PayloadTooLargeException();
  }

  validacion(): never {
    throw new ErrorValidacion('Revisa los datos.', [{ campo: 'nombre', mensaje: 'Obligatorio.' }]);
  }

  roto(): never {
    throw new Error('fallo interno de prueba');
  }

  /** Lo que lanza `pg` cuando un borrado choca con una llave foránea (23503), con la llave y la tabla que lo impiden. */
  llaveForanea(): never {
    throw Object.assign(new Error('update or delete on table "clientes" violates foreign key constraint'), {
      code: '23503',
      constraint: 'pagos_cliente_id_fkey',
      table: 'pagos',
    });
  }

  llaveForaneaLeyendo(): never {
    return this.llaveForanea();
  }
}

// Las pruebas no se compilan con decoradores experimentales: se aplican a mano, como lo haría TypeScript.
const metodo = (nombre: keyof ControladorPrueba) => Object.getOwnPropertyDescriptor(ControladorPrueba.prototype, nombre)!;
Post('eco')(ControladorPrueba.prototype, 'eco', metodo('eco'));
Body()(ControladorPrueba.prototype, 'eco', 0);
Get('grande')(ControladorPrueba.prototype, 'grande', metodo('grande'));
Get('validacion')(ControladorPrueba.prototype, 'validacion', metodo('validacion'));
Get('roto')(ControladorPrueba.prototype, 'roto', metodo('roto'));
Delete('llave')(ControladorPrueba.prototype, 'llaveForanea', metodo('llaveForanea'));
Get('llave')(ControladorPrueba.prototype, 'llaveForaneaLeyendo', metodo('llaveForaneaLeyendo'));
Controller('prueba')(ControladorPrueba);

class ModuloPrueba {}
Module({ controllers: [ControladorPrueba] })(ModuloPrueba);

let app: NestExpressApplication;
let base = '';
let registros: string[] = [];
const consolaError = console.error;

before(async () => {
  app = await NestFactory.create<NestExpressApplication>(ModuloPrueba, { logger: false, rawBody: true });
  cabecerasSegurasApi(app);
  app.useBodyParser('json', { limit: '300kb' });
  app.setGlobalPrefix('api');
  app.useGlobalFilters(new FiltroErrores());
  await app.listen(0, '127.0.0.1');
  base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  console.error = (...partes: unknown[]) => {
    registros.push(partes.map(String).join(' '));
  };
});

after(async () => {
  console.error = consolaError;
  await app?.close();
});

beforeEach(() => {
  registros = [];
});

async function enviar(ruta: string, cuerpo?: string, metodoHttp?: string) {
  const r = await fetch(`${base}/api/${ruta}`, {
    method: metodoHttp ?? (cuerpo === undefined ? 'GET' : 'POST'),
    headers: cuerpo === undefined ? {} : { 'Content-Type': 'application/json' },
    body: cuerpo,
  });
  return { estado: r.status, cabeceras: r.headers, json: (await r.json()) as { codigo: string; mensaje: string; detalles: unknown[]; solicitudId: string } };
}

describe('filtro de errores: errores del lector del cuerpo', () => {
  it('un cuerpo por encima de 300 KB da 413 con un mensaje claro, no 500, y no deja traza en el log', async () => {
    const r = await enviar('prueba/eco', JSON.stringify({ texto: 'x'.repeat(2_000_000) }));
    assert.equal(r.estado, 413);
    assert.equal(r.json.codigo, 'solicitud_invalida');
    assert.match(r.json.mensaje, /demasiado grande/u);
    assert.deepEqual(r.json.detalles, []);
    assert.equal(typeof r.json.solicitudId, 'string');
    assert.deepEqual(registros, []);
  });

  it('un JSON mal formado da 400, no 500, sin filtrar el error del parser', async () => {
    const r = await enviar('prueba/eco', '{"texto": "sin cerrar');
    assert.equal(r.estado, 400);
    assert.equal(r.json.codigo, 'solicitud_invalida');
    assert.equal(r.json.mensaje, 'No pudimos procesar la solicitud.');
    assert.doesNotMatch(JSON.stringify(r.json), /Unexpected|JSON at position|SyntaxError/u);
    assert.deepEqual(registros, []);
  });

  it('un cuerpo dentro del límite pasa', async () => {
    const r = await enviar('prueba/eco', JSON.stringify({ texto: 'x'.repeat(200_000) }));
    assert.equal(r.estado, 201);
    assert.deepEqual(r.json, { largo: 200_000 });
  });
});

describe('filtro de errores: lo que ya hacía', () => {
  it('un PayloadTooLargeException de Nest también da 413 con el mismo mensaje', async () => {
    const r = await enviar('prueba/grande');
    assert.equal(r.estado, 413);
    assert.match(r.json.mensaje, /demasiado grande/u);
  });

  it('una ruta que no existe da 404', async () => {
    const r = await enviar('prueba/no-existe');
    assert.equal(r.estado, 404);
    assert.equal(r.json.codigo, 'no_encontrado');
  });

  it('un error de la aplicación conserva su código, mensaje y detalles', async () => {
    const r = await enviar('prueba/validacion');
    assert.equal(r.estado, 422);
    assert.equal(r.json.codigo, 'validacion');
    assert.deepEqual(r.json.detalles, [{ campo: 'nombre', mensaje: 'Obligatorio.' }]);
  });

  it('un fallo de verdad sigue dando 500 genérico y deja la traza en el log', async () => {
    const r = await enviar('prueba/roto');
    assert.equal(r.estado, 500);
    assert.equal(r.json.codigo, 'error_interno');
    assert.doesNotMatch(r.json.mensaje, /fallo interno de prueba/u);
    assert.equal(registros.length, 1);
    assert.match(registros[0]!, /fallo interno de prueba/u);
  });
});

describe('filtro de errores: borrados que chocan con una llave foránea ()', () => {
  it('un DELETE que choca con una llave foránea da 409 con un mensaje claro, no 500, y el log dice qué llave fue', async () => {
    const r = await enviar('prueba/llave', undefined, 'DELETE');
    assert.equal(r.estado, 409);
    assert.equal(r.json.codigo, 'conflicto');
    assert.match(r.json.mensaje, /^No se puede borrar porque tiene otros registros ligados/u);
    assert.doesNotMatch(r.json.mensaje, /foreign key|pagos_cliente_id_fkey/u, 'no delata la base');
    assert.equal(registros.length, 1);
    assert.match(registros[0]!, /borrado_con_dependencias.*pagos_cliente_id_fkey.*pagos/u);
  });

  it('fuera de un DELETE, la misma falla sigue siendo un 500 con traza', async () => {
    const r = await enviar('prueba/llave');
    assert.equal(r.estado, 500);
    assert.equal(r.json.codigo, 'error_interno');
  });
});

describe('cabeceras de la API', () => {
  it('sin X-Powered-By y con nosniff en las respuestas, también en los errores del lector del cuerpo', async () => {
    for (const r of [await enviar('prueba/eco', '{}'), await enviar('prueba/eco', '{mal'), await enviar('prueba/roto')]) {
      assert.equal(r.cabeceras.get('x-powered-by'), null);
      assert.equal(r.cabeceras.get('x-content-type-options'), 'nosniff');
      assert.equal(r.cabeceras.get('strict-transport-security'), null, 'HSTS la pone el borde, no la API');
    }
  });
});
