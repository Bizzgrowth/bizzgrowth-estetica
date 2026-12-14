import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Almacen, CLIENTES_FIJAS } from '../src/almacen';
import { configuracion, sinRegistro } from './apoyo';

describe('almacén: persistencia y olvido', () => {
  it('guarda en estado.json y lo recupera al reiniciar', () => {
    const conf = configuracion();
    const a = new Almacen(conf, undefined, sinRegistro);
    a.cargar();
    a.cambiar((e) => e.mensajes.push({ wamid: 'wamid.1', telefono: '573909990101', direccion: 'entrante', creado: new Date().toISOString(), tipo: 'texto', texto: 'hola' }));
    a.guardarYa();
    const b = new Almacen(conf, undefined, sinRegistro);
    b.cargar();
    assert.equal(b.mensaje('wamid.1')?.texto, 'hola');
    assert.equal(b.instantanea().clientes.filter((p) => p.fija).length, CLIENTES_FIJAS.length, 'las fijas no se duplican');
  });

  it('solo existen las cinco clientes fijas, con su nombre fijo, aunque el archivo traiga otras', () => {
    const conf = configuracion();
    writeFileSync(join(conf.datosDir, 'estado.json'), JSON.stringify({
      version: 3,
      clientes: [{ telefono: '573909990150', nombre: 'Otra', creado: '2026-10-01T00:00:00Z' }, { telefono: '573909990101', nombre: 'Cambiado', creado: '2026-10-01T00:00:00Z' }],
      mensajes: [], medios: [], trazas: [],
    }));
    const a = new Almacen(conf, undefined, sinRegistro);
    a.cargar();
    assert.deepEqual(a.instantanea().clientes.map((p) => [p.telefono, p.nombre]), CLIENTES_FIJAS.map((p) => [p.telefono, p.nombre]));
    assert.equal(a.cliente('573909990101')?.creado, '2026-10-01T00:00:00Z');
    assert.ok(CLIENTES_FIJAS.every((p) => p.nombre.endsWith('(SIMULADOR)')));
    assert.equal(CLIENTES_FIJAS.length, 5);
  });

  it('archivo corrupto: se aparta y se arranca vacío (no se cae)', () => {
    const conf = configuracion();
    writeFileSync(join(conf.datosDir, 'estado.json'), '{ esto no es json');
    const lineas: string[] = [];
    const a = new Almacen(conf, () => new Date('2026-10-10T12:00:00Z'), (l) => lineas.push(l));
    a.cargar();
    assert.equal(a.instantanea().mensajes.length, 0);
    assert.ok(readdirSync(conf.datosDir).some((f) => f.startsWith('estado.json.corrupto-')));
    assert.ok(lineas.some((l) => l.includes('ilegible')));
    assert.doesNotThrow(() => JSON.parse(readFileSync(join(conf.datosDir, 'estado.json'), 'utf8')));
  });

  it('TTL: borra mensajes, medios (con su archivo) y trazas viejos; los clientes quedan', () => {
    let ahora = new Date('2026-10-10T00:00:00Z');
    const conf = configuracion({ TTL_HORAS: '72' });
    const a = new Almacen(conf, () => ahora, sinRegistro);
    a.cargar();
    const viejo = '2026-10-06T00:00:00Z';
    const reciente = '2026-10-09T23:00:00Z';
    writeFileSync(join(a.dirMedia, '991'), 'x');
    a.cambiar((e) => {
      e.mensajes.push({ wamid: 'w.viejo', telefono: '573909990102', direccion: 'entrante', creado: viejo, tipo: 'texto' });
      e.mensajes.push({ wamid: 'w.nuevo', telefono: '573909990101', direccion: 'entrante', creado: reciente, tipo: 'texto' });
      e.medios.push({ id: '991', mime: 'image/jpeg', sha256: '', tamano: 1, nombre: 'x', ruta: 'media/991', creado: viejo });
      e.trazas.push({ en: viejo, tipo: 'sistema' });
    });
    ahora = new Date('2026-10-10T00:00:00Z');
    a.purgar();
    const e = a.instantanea();
    assert.deepEqual(e.mensajes.map((m) => m.wamid), ['w.nuevo']);
    assert.equal(e.medios.length, 0);
    assert.ok(!existsSync(join(a.dirMedia, '991')), 'el archivo del medio caducado se borra');
    assert.equal(e.trazas.length, 0);
    assert.equal(e.clientes.filter((p) => p.fija).length, CLIENTES_FIJAS.length);
  });

  it('borrar todo deja solo los clientes fijas', () => {
    const a = new Almacen(configuracion(), undefined, sinRegistro);
    a.cargar();
    a.cambiar((e) => e.mensajes.push({ wamid: 'w', telefono: '573909990101', direccion: 'entrante', creado: new Date().toISOString(), tipo: 'texto' }));
    a.borrarTodo();
    assert.equal(a.instantanea().mensajes.length, 0);
    assert.equal(a.instantanea().clientes.length, CLIENTES_FIJAS.length);
  });

  it('la versión sube con cada cambio (la página sondea por versión)', () => {
    const a = new Almacen(configuracion(), undefined, sinRegistro);
    a.cargar();
    const v = a.version;
    a.cambiar(() => undefined);
    assert.equal(a.version, v + 1);
  });
});
