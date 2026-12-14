import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import { MensajeriaChatwoot } from '../src/integraciones/chatwoot';
import { ErrorProveedorSaturado, type MensajeEnviado, type MensajeSaliente, type ProveedorMensajeria } from '../src/integraciones/puertos';
import { CasosAutorizacionComercial } from '../src/modulos/supervision/campanas-autorizacion';
import { celdas, celularColombiano, leerLista, NOMBRE_SIN_NOMBRE, separadorDe } from '../src/modulos/supervision/campanas-lista';
import { CasosCampanas, PAUSA_POR_FALLOS } from '../src/modulos/supervision/casos-campanas';
import { CasosCampanasSegmentos } from '../src/modulos/supervision/casos-campanas-segmentos';
import { CasosEnvioCampanas } from '../src/modulos/supervision/casos-envio-campanas';
import {
  ENVIO_FRENADO,
  ESTADO_ENVIO_CAMPANAS,
  type EstadoEnvioCampanas,
  OPCIONES_ENVIO_CAMPANAS,
  type OpcionesEnvioCampanas,
  proveedoresEnvioCampanas,
} from '../src/modulos/supervision/envio-campanas';
import { TrabajoEnvioCampanas } from '../src/modulos/supervision/trabajo-envio-campanas';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorReglaNegocio, ErrorValidacion } from '../src/nucleo/errores-http';
import { autorizarComercial } from './apoyo-autorizacion';
import { baseConTransaccion, contextoDe } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * el público de una campaña desde una lista que sube la
 * negocio y el envío completo en segundo plano.
 *
 * Contra PostgreSQL (PGlite con todas las migraciones, 107 incluida) y el
 * código real de campañas. La mensajería es un doble que anota: nada sale a la
 * red. El cifrador marca lo que cifra para ver que el teléfono y el nombre de
 * los leads nuevos se guardan cifrados.
 */

Logger.overrideLogger(false);

let pg: PGlite;

/** Lunes, 10:00 en la zona del negocio: dentro de la ventana. */
const LUNES_10 = new Date('2026-10-26T15:00:00Z');
const MARTES_10 = new Date('2026-10-27T15:00:00Z');
/** Domingo: fuera de la ventana. */
const DOMINGO_10 = new Date('2026-10-25T15:00:00Z');
const BANDEJA_CAMPANAS = '6';
const ENCENDIDO = {
  CRM_ENVIO_CAMPANAS: 'encendido',
  CRM_ENVIO_CAMPANAS_BANDEJA: BANDEJA_CAMPANAS,
  CHATWOOT_URL: 'http://chatwoot.prueba',
  CHATWOOT_TOKEN: 'token-admin',
  CHATWOOT_CUENTA_ID: '1',
  CHATWOOT_TOKEN_ENVIO: 'token-envio',
};
const AUTORIZACION = 'autorizacion_novedades_v1';
const CUERPO_AUTORIZACION = 'Hola, ¿quieres recibir novedades del negocio por este medio? Puedes responder BAJA cuando quieras.';
const CUERPO_PROMO = 'Hola {{1}}, esta semana tenemos novedades en el negocio. ¿Te contamos?';

const cifrador = { cifrar: (t: string) => `cifrado(${t})`, descifrar: (t: string) => t.replace(/^cifrado\((.*)\)$/s, '$1') };
const sellador = { hash: (v: string) => `h-${v}` };

class MensajeriaFalsa implements ProveedorMensajeria {
  readonly nombre = 'chatwoot-prueba';
  readonly enviados: MensajeSaliente[] = [];
  fallar = false;
  /** las próximas N llamadas devuelven 429 (Chatwoot pide esperar). */
  saturadas = 0;
  async disponible(): Promise<boolean> {
    return true;
  }
  async enviar(mensaje: MensajeSaliente): Promise<MensajeEnviado> {
    if (this.saturadas > 0) {
      this.saturadas -= 1;
      throw new ErrorProveedorSaturado('Chatwoot pidió esperar (429).', 7_000);
    }
    if (this.fallar) throw new Error('Meta rechazó el mensaje para +573001112233');
    this.enviados.push(mensaje);
    const n = this.enviados.length;
    return { idExterno: String(7000 + n), estado: 'enviado', conversacionId: String(8000 + n) };
  }
}

function valorDe(proveedores: ReturnType<typeof proveedoresEnvioCampanas>, simbolo: symbol): unknown {
  const p = proveedores.find(x => typeof x === 'object' && x !== null && 'provide' in x && x.provide === simbolo) as { useValue?: unknown } | undefined;
  return p?.useValue;
}

/** Lo que registraría `app.module.ts` para ese entorno, con un reloj que la prueba mueve. */
function montar(entorno: NodeJS.ProcessEnv = ENCENDIDO, modoProceso: 'api' | 'worker' | 'todo' = 'api') {
  const reloj = { ahora: LUNES_10 };
  /** conversaciones de la línea esperando a la IA (el freno); `null`: sin lectura de Chatwoot. */
  const ia = { esperando: 0 as number | null };
  const proveedores = proveedoresEnvioCampanas(entorno);
  const estado = valorDe(proveedores, ESTADO_ENVIO_CAMPANAS) as EstadoEnvioCampanas;
  const registradas = valorDe(proveedores, OPCIONES_ENVIO_CAMPANAS) as OpcionesEnvioCampanas | undefined;
  const opciones = registradas ? { ...registradas, reloj: () => reloj.ahora, dormir: async () => undefined, esperandoIa: () => ia.esperando } : null;
  const db = baseConTransaccion(pg);
  const mensajeria = new MensajeriaFalsa();
  const campanas = new CasosCampanas(db as never, new Auditor(db as never), cifrador as never, mensajeria, opciones, null, null, estado, null);
  const crearTrabajo = () => new TrabajoEnvioCampanas(db as never, { modoProceso }, campanas);
  return {
    reloj,
    ia,
    mensajeria,
    campanas,
    trabajo: crearTrabajo(),
    crearTrabajo,
    segmentos: new CasosCampanasSegmentos(db as never, new Auditor(db as never), cifrador as never, null, null, sellador),
    envio: new CasosEnvioCampanas(db as never, new Auditor(db as never), mensajeria, estado, opciones),
    autorizacion: new CasosAutorizacionComercial(db as never, new Auditor(db as never), cifrador as never, null),
  };
}

interface Escenario {
  cuentaId: string;
  autor: string;
  aprobador: string;
}

async function escenario(): Promise<Escenario> {
  const cuentaId = randomUUID();
  const autor = randomUUID();
  const aprobador = randomUUID();
  await pg.query(`INSERT INTO cuentas (id, nombre) VALUES ($1, 'Negocio de prueba')`, [cuentaId]);
  for (const [id, nombre] of [[autor, 'Autora'], [aprobador, 'Aprobadora']] as const) {
    await pg.query(`INSERT INTO usuarios (id, nombre_completo, email, password_hash, rol, cuenta_id) VALUES ($1, $2, $3, 'x', 'user', $4)`, [
      id,
      nombre,
      `${id}@prueba.co`,
      cuentaId,
    ]);
  }
  return { cuentaId, autor, aprobador };
}

let numeros = 0;
/** Un celular nuevo (fuera del rango de la demo). */
function celular(): string {
  numeros += 1;
  return `+57304${String(numeros).padStart(7, '0')}`;
}

async function consentir(e: Escenario, tipo: 'lead' | 'cliente', id: string): Promise<void> {
  await pg.query(
    `INSERT INTO auditoria (id, cuenta_id, accion, recurso, recurso_id, despues, ocurrido_en)
     VALUES ($1, $2, 'consentimiento_datos_aceptado', $3, $4, '{"canal":"whatsapp"}'::jsonb, now() - interval '2 hours')`,
    [randomUUID(), e.cuentaId, tipo, id],
  );
}

/** Un cliente que ya está en el CRM, con consentimiento de datos (sin autorización comercial). */
async function clienteExistente(e: Escenario, nombre: string, telefono = celular()): Promise<{ id: string; telefono: string }> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO clientes (id, cuenta_id, nombres_cifrado, primer_apellido_cifrado, telefono_cifrado, telefono_hash) VALUES ($1, $2, $3, 'Pérez', $4, $5)`,
    [id, e.cuentaId, nombre, telefono, sellador.hash(telefono)],
  );
  await consentir(e, 'cliente', id);
  return { id, telefono };
}

/** Un lead que ya está en el CRM, con consentimiento de datos. */
async function leadExistente(e: Escenario, nombre: string, telefono = celular()): Promise<{ id: string; telefono: string }> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, utm_origen)
     VALUES ($1, $2, $3, $4, $5, 'whatsapp', 'nuevo', 'whatsapp')`,
    [id, e.cuentaId, nombre, telefono, sellador.hash(telefono)],
  );
  // Escribió hace días y ya le respondieron: no es «espera respuesta».
  await pg.query(`UPDATE leads SET creado_en = now() - interval '3 days' WHERE id = $1`, [id]);
  await consentir(e, 'lead', id);
  return { id, telefono };
}

/** La misma plantilla aprobada en dos bandejas (migración 103: única por bandeja, nombre e idioma). Devuelve la de `bandeja`. */
async function plantillaEnDosBandejas(e: Escenario, nombre: string, cuerpo: string, bandeja = BANDEJA_CAMPANAS): Promise<{ propia: string; otra: string }> {
  const ids: Record<string, string> = {};
  for (const b of ['4', '6']) {
    ids[b] = randomUUID();
    await pg.query(
      `INSERT INTO plantillas_whatsapp (id, cuenta_id, nombre, categoria, idioma, cuerpo, ejemplos, estado, meta_id, enviada_en, bandeja_origen)
       VALUES ($1, $2, $3, 'marketing', 'es', $4, '[]'::jsonb, 'aprobada', $5, now(), $6)`,
      [ids[b], e.cuentaId, nombre, cuerpo, `99000000000${b}${numeros}`, b],
    );
  }
  return { propia: ids[bandeja]!, otra: ids[bandeja === '6' ? '4' : '6']! };
}

/** Sube la lista, crea la campaña con la plantilla, la prepara y la aprueba otra persona. */
async function campanaDeLista(
  m: ReturnType<typeof montar>,
  e: Escenario,
  contenido: string,
  plantillaId: string,
  nombre = `Lista ${randomUUID().slice(0, 6)}`,
): Promise<{ campanaId: string; segmentoId: string }> {
  const { segmento } = await m.segmentos.guardarLista(contextoDe(e.cuentaId, e.autor), { nombre, contenido });
  const creada = await m.campanas.crear(contextoDe(e.cuentaId, e.autor), { nombre: `Campaña ${nombre}`, segmentoGuardadoId: segmento.id, mensaje: 'se reemplaza', plantillaId });
  await m.campanas.preparar(contextoDe(e.cuentaId, e.autor), creada.id);
  await m.campanas.aprobar(contextoDe(e.cuentaId, e.aprobador), creada.id, { aprobar: true });
  return { campanaId: creada.id, segmentoId: segmento.id };
}

async function enviosPorEstado(campanaId: string): Promise<Record<string, number>> {
  const r = await pg.query<{ estado: string; total: number }>(`SELECT estado, count(*)::int AS total FROM envios_campana WHERE campana_id = $1 GROUP BY estado`, [campanaId]);
  return Object.fromEntries(r.rows.map(f => [f.estado, f.total]));
}

async function motivosDe(campanaId: string, columna: 'lead_id' | 'cliente_id', id: string): Promise<{ estado: string; claves: string[] | null }> {
  const r = await pg.query<{ estado: string; motivos_codigos: string[] | null }>(
    `SELECT estado, motivos_codigos FROM envios_campana WHERE campana_id = $1 AND ${columna} = $2`,
    [campanaId, id],
  );
  return { estado: r.rows[0]!.estado, claves: r.rows[0]!.motivos_codigos };
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

// El trabajo recorre las campañas en marcha de todas las cuentas: cada prueba deja terminadas las suyas.
afterEach(async () => {
  await pg.query(`UPDATE campanas SET envio_automatico_terminado_en = now() WHERE envio_automatico_desde IS NOT NULL AND envio_automatico_terminado_en IS NULL`);
  // Las programadas también son de todas las cuentas: ninguna queda esperando su hora para la prueba siguiente.
  await pg.query(`UPDATE campanas SET programacion_resuelta_en = now() WHERE programada_para IS NOT NULL AND programacion_resuelta_en IS NULL`);
});

//*************************************************//
//****  Lectura del archivo (pura)             ****//
//*************************************************//

describe('lista · lectura del archivo', () => {
  it('separador, comillas de Excel y celdas', () => {
    assert.equal(separadorDe('telefono;nombre'), ';');
    assert.equal(separadorDe('3001234567,Ana'), ',');
    assert.equal(separadorDe('3001234567\tAna'), '\t');
    assert.equal(separadorDe('3001234567'), null);
    assert.equal(separadorDe('"Pérez, Ana";3001234567'), ';', 'la coma entre comillas no cuenta');
    assert.deepEqual(celdas('"Pérez; Ana";3001234567;"di ""hola"""', ';'), ['Pérez; Ana', '3001234567', 'di "hola"']);
  });

  it('celular colombiano: +57, 57, 10 cifras con 3; fuera fijos, otros países y notación científica', () => {
    for (const valor of ['3001234567', '+57 300 123 4567', '573001234567', '(300) 123-4567', "'3001234567", '3001234567.0', '0057 300 123 4567']) {
      assert.deepEqual(celularColombiano(valor), { e164: '+573001234567' }, valor);
    }
    for (const valor of ['6012345678', '+1 202 555 0101', '3.00123E+09', '300123456', '30012345678', 'Ana', '+57 601 2345678']) {
      assert.deepEqual(celularColombiano(valor), { motivo: 'no_es_celular_colombiano' }, valor);
    }
    assert.deepEqual(celularColombiano(''), { motivo: 'sin_telefono' });
  });

  it('con encabezado y BOM (Excel, «;»): columnas por su nombre, líneas inválidas y duplicadas por número de línea, sin teléfonos', () => {
    const lista = leerLista('﻿Nombre;Teléfono\r\nAna María;300 123 4567\r\nLuis;6012345678\r\n\r\nAna repetida;+573001234567\r\n"Pérez; Rosa";3011112222\r\n;\r\n');
    assert.equal(lista.conEncabezado, true);
    assert.equal(lista.separador, ';');
    assert.equal(lista.filas, 4, 'sin el encabezado ni las líneas vacías');
    assert.deepEqual(lista.validas, [
      { linea: 2, telefono: '+573001234567', nombre: 'Ana María' },
      { linea: 6, telefono: '+573011112222', nombre: 'Pérez; Rosa' },
    ]);
    assert.deepEqual(lista.invalidas, [{ linea: 3, motivo: 'no_es_celular_colombiano' }]);
    assert.deepEqual(lista.duplicadas, [5]);
  });

  it('sin encabezado («,»): la columna del teléfono es la que tiene teléfonos, aunque vaya segunda; el nombre es opcional', () => {
    const lista = leerLista('Ana,3001234567\nLuis,3007654321\n3009998877\n');
    assert.equal(lista.conEncabezado, false);
    assert.deepEqual(
      lista.validas.map(f => [f.linea, f.telefono, f.nombre]),
      [
        [1, '+573001234567', 'Ana'],
        [2, '+573007654321', 'Luis'],
        [3, '+573009998877', ''],
      ],
    );
  });

  it('una sola columna sin separador, y un encabezado sin columna de teléfono se rechaza', () => {
    assert.equal(leerLista('celular\n3001234567\n3001234568').validas.length, 2);
    assert.throws(() => leerLista('nombre;ciudad\nAna;Medellín'), (e: unknown) => e instanceof ErrorValidacion && /columna del teléfono/.test(e.message));
  });

  it('vacío, demasiado grande o más de 5.000 filas: 422', () => {
    assert.throws(() => leerLista(''), ErrorValidacion);
    assert.throws(() => leerLista('\n;\n'), ErrorValidacion);
    assert.throws(() => leerLista('x'.repeat(250_001)), ErrorValidacion);
    const filas = Array.from({ length: 5001 }, (_, i) => `30${String(i).padStart(8, '0')}`).join('\n');
    assert.throws(() => leerLista(filas), (e: unknown) => e instanceof ErrorValidacion && /demasiadas filas/.test(e.message));
    assert.equal(leerLista(filas.split('\n').slice(0, 5000).join('\n')).filas, 5000);
  });
});

//*************************************************//
//****  Cruce con el CRM y guardado            ****//
//*************************************************//

describe('lista · cruce con el CRM y guardado', () => {
  it('revisar no escribe nada; guardar cruza por telefono_hash, crea los que faltan (cifrados, origen otro) y no deja teléfonos en la auditoría', async () => {
    const m = montar();
    const e = await escenario();
    const cliente = await clienteExistente(e, 'Paula');
    const lead = await leadExistente(e, 'Lina');
    const nuevo = celular();
    const sinNombre = celular();
    const contenido = `telefono;nombre\n${cliente.telefono.slice(3)};Paula del archivo\n${lead.telefono};Lina\n${nuevo};Nora Nueva\n6012345678;Fijo\n${nuevo};Nora otra vez\n${sinNombre};\n`;

    const leadsAntes = (await pg.query(`SELECT 1 FROM leads WHERE cuenta_id = $1`, [e.cuentaId])).rows.length;
    const revision = await m.segmentos.revisarLista(contextoDe(e.cuentaId, e.autor), { contenido });
    assert.deepEqual(
      { ...revision, invalidas: { ...revision.invalidas, porMotivo: revision.invalidas.porMotivo.map(x => [x.motivo, x.total]) } },
      {
        filas: 6,
        conEncabezado: true,
        separador: ';',
        validas: 4,
        invalidas: { total: 1, porMotivo: [['no_es_celular_colombiano', 1]], lineas: [5] },
        duplicadas: { total: 1, lineas: [6] },
        existentes: { total: 2, clientes: 1, leads: 1 },
        nuevos: 2,
        creados: 0,
        sinNombre: 1,
        guardado: false,
      },
    );
    assert.equal((await pg.query(`SELECT 1 FROM leads WHERE cuenta_id = $1`, [e.cuentaId])).rows.length, leadsAntes, 'revisar no crea leads');
    assert.ok(!JSON.stringify(revision).includes(nuevo.slice(3)), 'la respuesta no lleva teléfonos');

    const { segmento, resumen } = await m.segmentos.guardarLista(contextoDe(e.cuentaId, e.autor), { nombre: 'Temporada Alta', contenido });
    assert.equal(resumen.creados, 2);
    assert.equal(resumen.guardado, true);
    assert.deepEqual(segmento.definicion, { modo: 'lista', lista: { filas: 6, validas: 4, invalidas: 1, duplicadas: 1, existentes: 2, nuevos: 2, creados: 2 } });

    const creados = (
      await pg.query<{ nombre_cifrado: string; telefono_cifrado: string; utm_origen: string; utm_campana: string; canal: string }>(
        `SELECT nombre_cifrado, telefono_cifrado, utm_origen, utm_campana, canal FROM leads WHERE cuenta_id = $1 AND telefono_hash = ANY($2::text[]) ORDER BY nombre_cifrado`,
        [e.cuentaId, [sellador.hash(nuevo), sellador.hash(sinNombre)]],
      )
    ).rows;
    assert.deepEqual(creados, [
      { nombre_cifrado: `cifrado(${NOMBRE_SIN_NOMBRE})`, telefono_cifrado: `cifrado(${sinNombre})`, utm_origen: 'otro', utm_campana: 'Lista: Temporada Alta', canal: 'local' },
      { nombre_cifrado: 'cifrado(Nora Nueva)', telefono_cifrado: `cifrado(${nuevo})`, utm_origen: 'otro', utm_campana: 'Lista: Temporada Alta', canal: 'local' },
    ]);
    // El cliente y el lead que ya estaban no cambian de nombre.
    assert.equal((await pg.query<{ n: string }>(`SELECT nombres_cifrado AS n FROM clientes WHERE id = $1`, [cliente.id])).rows[0]!.n, 'Paula');

    const personas = await pg.query<{ lead_id: string | null; cliente_id: string | null; linea: number }>(
      `SELECT lead_id, cliente_id, linea FROM segmentos_campana_personas WHERE segmento_id = $1 ORDER BY linea`,
      [segmento.id],
    );
    assert.deepEqual(personas.rows.map(p => p.linea), [2, 3, 4, 7]);
    assert.equal(personas.rows[0]!.cliente_id, cliente.id);
    assert.equal(personas.rows[1]!.lead_id, lead.id);

    const auditoria = await pg.query<{ despues: unknown }>(`SELECT despues FROM auditoria WHERE recurso_id = $1 AND accion = 'segmento_campana_lista_cargada'`, [segmento.id]);
    assert.equal(auditoria.rows.length, 1);
    const texto = JSON.stringify(auditoria.rows[0]!.despues);
    for (const tel of [cliente.telefono, lead.telefono, nuevo, sinNombre]) assert.ok(!texto.includes(tel.slice(3)), 'la auditoría no lleva teléfonos');
    assert.ok(!texto.includes('Nora'), 'ni nombres');

    // Mismo nombre otra vez: conflicto, y no se crea nada nuevo.
    await assert.rejects(m.segmentos.guardarLista(contextoDe(e.cuentaId, e.autor), { nombre: 'temporada alta', contenido: `${celular()}` }), /Ya hay un segmento/);
  });

  it('una lista no se guarda como definición suelta, y sin ningún número válido no se guarda', async () => {
    const m = montar();
    const e = await escenario();
    await assert.rejects(
      m.segmentos.guardarSegmento(contextoDe(e.cuentaId, e.autor), { nombre: 'Lista a mano', definicion: { modo: 'lista', lista: {} } }),
      (x: unknown) => x instanceof ErrorValidacion,
    );
    await assert.rejects(m.segmentos.guardarLista(contextoDe(e.cuentaId, e.autor), { nombre: 'Solo fijos', contenido: '6012345678\n6087654321' }), /ningún celular/);
  });

  it('las exclusiones van encima: la vista previa y la campaña de la lista excluyen igual que con cualquier público', async () => {
    const m = montar();
    const e = await escenario();
    const autorizada = await clienteExistente(e, 'Ana');
    await autorizarComercial(pg, e.cuentaId, 'cliente', autorizada.id);
    const sinAutorizacion = await clienteExistente(e, 'Bea');
    const conCita = await clienteExistente(e, 'Cata');
    await autorizarComercial(pg, e.cuentaId, 'cliente', conCita.id);
    const profesional = randomUUID();
    await pg.query(`INSERT INTO profesionales (id, cuenta_id, usuario_id, nombre_visible) VALUES ($1, $2, $3, 'Prof.')`, [profesional, e.cuentaId, e.aprobador]);
    await pg.query(
      `INSERT INTO citas (id, cuenta_id, cliente_id, profesional_id, tipo, motivo, inicio, fin, estado)
       VALUES ($1, $2, $3, $4, 'asesoria', 'Asesoría', now() + interval '2 days', now() + interval '2 days 30 minutes', 'confirmada_local')`,
      [randomUUID(), e.cuentaId, conCita.id, profesional],
    );
    const nuevo = celular();
    const { propia } = await plantillaEnDosBandejas(e, `promo_${numeros}`, CUERPO_PROMO);
    const { campanaId, segmentoId } = await campanaDeLista(m, e, [autorizada.telefono, sinAutorizacion.telefono, conCita.telefono, `${nuevo};Nueva`].join('\n'), propia);

    const vista = await m.segmentos.vistaPrevia(contextoDe(e.cuentaId, e.autor), { segmentoId });
    assert.equal(vista.total, 4);
    assert.equal(vista.destinatarios, 1);
    const porMotivo = Object.fromEntries(vista.porMotivo.map(x => [x.clave, x.total]));
    assert.equal(porMotivo.sinAutorizacionComercial, 2, 'Bea y la nueva');
    assert.equal(porMotivo.sinConsentimiento, 1, 'la nueva: estar en el archivo no es consentimiento');
    assert.equal(porMotivo.citaProxima, 1);

    assert.deepEqual(await enviosPorEstado(campanaId), { pendiente: 1, excluido: 3 });
    const lista = (await m.campanas.listar(contextoDe(e.cuentaId, e.autor))).items.find(c => c.id === campanaId)!;
    assert.equal(lista.destinatarios, 1);
    assert.equal(lista.excluidos, 3);
  });
});

//*************************************************//
//**** con la lista (pedir) y dos bandejas //
//*************************************************//

describe('la plantilla de autorización por la línea B con la lista, con el mismo nombre aprobado en dos bandejas', () => {
  it('pedir (decidido): va a toda la lista, también sin consentimiento de datos; fuera solo quien dijo Sí o No y quien pidió la baja; el «Sí, acepto» vale para la campaña siguiente', async () => {
    const m = montar();
    const e = await escenario();
    const sinDecision = await clienteExistente(e, 'Ana');
    const dijoSi = await leadExistente(e, 'Beto');
    await autorizarComercial(pg, e.cuentaId, 'lead', dijoSi.id);
    const dijoNo = await clienteExistente(e, 'Caro');
    await autorizarComercial(pg, e.cuentaId, 'cliente', dijoNo.id, { decision: 'rechazada' });
    const conBaja = await clienteExistente(e, 'Eva');
    await pg.query(
      `INSERT INTO bajas_campanas (id, cuenta_id, canal, telefono_hash, regla, conversacion_externa, mensaje_externo, escrito_en)
       VALUES ($1, $2, 'whatsapp', $3, 'palabra_baja', '9001', $4, now() - interval '1 day')`,
      [randomUUID(), e.cuentaId, sellador.hash(conBaja.telefono), randomUUID().slice(0, 30)],
    );
    // Sin consentimiento de datos registrado: un lead que ya estaba (escribió hace días) y uno nuevo de la lista.
    const sinConsentimiento = randomUUID();
    const telSinConsentimiento = celular();
    await pg.query(
      `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, utm_origen, creado_en)
       VALUES ($1, $2, 'Fabio', $3, $4, 'whatsapp', 'nuevo', 'whatsapp', now() - interval '3 days')`,
      [sinConsentimiento, e.cuentaId, telSinConsentimiento, sellador.hash(telSinConsentimiento)],
    );
    const nuevo = celular();
    const plantillas = await plantillaEnDosBandejas(e, AUTORIZACION, CUERPO_AUTORIZACION);

    // La de la otra bandeja (la línea A) no se puede usar: las campañas salen por la línea B.
    await assert.rejects(
      m.campanas.crear(contextoDe(e.cuentaId, e.autor), { nombre: 'Autorización por la línea A', segmento: 'no_asistio', mensaje: 'x', plantillaId: plantillas.otra }),
      (x: unknown) => x instanceof ErrorValidacion,
    );

    // Dora va dos veces en el archivo: cuenta una.
    const contenido = [
      'nombre;celular',
      `Ana;${sinDecision.telefono}`,
      `Beto;${dijoSi.telefono}`,
      `Caro;${dijoNo.telefono}`,
      `Dora;${nuevo}`,
      `Eva;${conBaja.telefono}`,
      `Fabio;${telSinConsentimiento}`,
      `Dora otra vez;${nuevo}`,
    ].join('\n');
    const { campanaId, segmentoId } = await campanaDeLista(m, e, contenido, plantillas.propia, 'Toda la base');
    const resumen = await m.segmentos.vistaPrevia(contextoDe(e.cuentaId, e.autor), { segmentoId });
    assert.equal(resumen.total, 6, 'la repetida cuenta una vez');
    assert.equal((await motivosDe(campanaId, 'cliente_id', sinDecision.id)).estado, 'pendiente', 'sin decisión: recibe la plantilla de autorización');
    assert.deepEqual(await motivosDe(campanaId, 'lead_id', dijoSi.id), { estado: 'excluido', claves: ['decisionComercial'] });
    assert.deepEqual(await motivosDe(campanaId, 'cliente_id', dijoNo.id), { estado: 'excluido', claves: ['decisionComercial'] });
    assert.deepEqual(await motivosDe(campanaId, 'cliente_id', conBaja.id), { estado: 'excluido', claves: ['noContactar'] });
    assert.equal((await motivosDe(campanaId, 'lead_id', sinConsentimiento)).estado, 'pendiente', 'sin consentimiento de datos: la autorización sí se le pide');
    const dora = (await pg.query<{ id: string }>(`SELECT id FROM leads WHERE cuenta_id = $1 AND telefono_hash = $2`, [e.cuentaId, sellador.hash(nuevo)])).rows[0]!;
    // Nueva de la lista: no tiene consentimiento ni «espera respuesta» (nunca escribió).
    assert.deepEqual(await motivosDe(campanaId, 'lead_id', dora.id), { estado: 'pendiente', claves: null });

    await m.campanas.iniciarEnvio(contextoDe(e.cuentaId, e.aprobador), campanaId);
    const vuelta = await m.trabajo.vuelta();
    assert.equal(vuelta.enviados, 3);
    assert.deepEqual(new Set(m.mensajeria.enviados.map(x => x.destinatario)), new Set([sinDecision.telefono, nuevo, telSinConsentimiento]));
    assert.ok(m.mensajeria.enviados.every(x => x.plantilla === AUTORIZACION && x.bandeja === BANDEJA_CAMPANAS), 'por la bandeja de la plantilla elegida (la línea B)');
    assert.equal(await estadoCampana(campanaId), 'enviada');

    // Ana toca «Sí, acepto» en esa plantilla: queda autorizada, y la campaña comercial siguiente le llega.
    const envio = (
      await pg.query<{ id_externo: string; conversacion_externa: string }>(
        `SELECT id_externo, conversacion_externa FROM envios_campana WHERE campana_id = $1 AND cliente_id = $2 AND estado = 'enviado'`,
        [campanaId, sinDecision.id],
      )
    ).rows[0]!;
    const registradas = await m.autorizacion.registrar(
      {
        conversacionId: Number(envio.conversacion_externa),
        bandejaId: Number(BANDEJA_CAMPANAS),
        identidadHash: sellador.hash(sinDecision.telefono),
        porTelefono: true,
        mensajes: [{ id: 555_001, en: Date.now(), texto: 'Sí, acepto', respondeA: Number(envio.id_externo), respondeAExterno: null }],
      },
      e.cuentaId,
    );
    assert.equal(registradas, 1);
    // Toda otra campaña sigue como antes: «Sí, acepto» y consentimiento de datos.
    const promo = await plantillaEnDosBandejas(e, `promo_${numeros}`, CUERPO_PROMO);
    const segunda = await campanaDeLista(m, e, contenido, promo.propia, 'Toda la base · promo');
    assert.equal((await motivosDe(segunda.campanaId, 'cliente_id', sinDecision.id)).estado, 'pendiente', 'ya autorizó: recibe la promoción');
    assert.equal((await motivosDe(segunda.campanaId, 'lead_id', dijoSi.id)).estado, 'pendiente', 'Beto ya había autorizado');
    assert.deepEqual(await motivosDe(segunda.campanaId, 'cliente_id', dijoNo.id), { estado: 'excluido', claves: ['sinAutorizacionComercial'] });
    const doraPromo = await motivosDe(segunda.campanaId, 'lead_id', dora.id);
    assert.equal(doraPromo.estado, 'excluido');
    assert.ok(doraPromo.claves?.includes('sinConsentimiento') && doraPromo.claves.includes('sinAutorizacionComercial'), String(doraPromo.claves));
    assert.ok((await motivosDe(segunda.campanaId, 'lead_id', sinConsentimiento)).claves?.includes('sinConsentimiento'));
  });
});

async function estadoCampana(id: string): Promise<string> {
  return (await pg.query<{ estado: string }>(`SELECT estado FROM campanas WHERE id = $1`, [id])).rows[0]!.estado;
}

/** N clientes con consentimiento y autorización comercial, como líneas de una lista. */
async function autorizados(e: Escenario, n: number): Promise<string[]> {
  const telefonos: string[] = [];
  for (let i = 0; i < n; i += 1) {
    const letras = `${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}`;
    const p = await clienteExistente(e, `Persona${letras}`);
    await autorizarComercial(pg, e.cuentaId, 'cliente', p.id);
    telefonos.push(p.telefono);
  }
  return telefonos;
}

//*************************************************//
//****  Envío en segundo plano                 ****//
//*************************************************//

describe('envío completo en segundo plano', () => {
  it('«Enviar» no manda nada en la petición; el trabajo manda todo, respeta el tope diario y sigue solo al día siguiente', async () => {
    const m = montar({ ...ENCENDIDO, CRM_ENVIO_CAMPANAS_TOPE_DIARIO: '2' });
    const e = await escenario();
    const { propia } = await plantillaEnDosBandejas(e, `promo_${numeros}`, CUERPO_PROMO);
    const { campanaId } = await campanaDeLista(m, e, (await autorizados(e, 3)).join('\n'), propia);

    // Solo quien tiene campana:enviar llega aquí (controlador); la aprobación ya la dio otra persona.
    const inicio = await m.campanas.iniciarEnvio(contextoDe(e.cuentaId, e.aprobador), campanaId);
    assert.deepEqual(inicio, { pendientes: 3, porMinuto: 1200, topeDiario: 2, espera: null });
    assert.equal(m.mensajeria.enviados.length, 0, 'la petición no envía');
    await assert.rejects(m.campanas.iniciarEnvio(contextoDe(e.cuentaId, e.aprobador), campanaId), /ya se está enviando/);

    await m.trabajo.vuelta();
    assert.equal(m.mensajeria.enviados.length, 2, 'tope de 2 por campaña y día');
    let detalle = await m.envio.detalle(contextoDe(e.cuentaId, e.autor), campanaId);
    assert.equal(detalle.enviados, 2);
    assert.equal(detalle.pendientes, 1);
    assert.match(detalle.automatico?.espera ?? '', /tope de mensajes de hoy/);
    assert.equal(detalle.automatico?.terminadoEn, null);

    await m.trabajo.vuelta();
    assert.equal(m.mensajeria.enviados.length, 2, 'el mismo día no pasa del tope');

    m.reloj.ahora = MARTES_10;
    await m.trabajo.vuelta();
    assert.equal(m.mensajeria.enviados.length, 3, 'al día siguiente sigue solo');
    detalle = await m.envio.detalle(contextoDe(e.cuentaId, e.autor), campanaId);
    assert.ok(detalle.automatico?.terminadoEn);
    assert.equal(detalle.pendientes, 0);
    assert.equal(await estadoCampana(campanaId), 'enviada');
    assert.equal(new Set(m.mensajeria.enviados.map(x => x.destinatario)).size, 3, 'nadie recibe dos veces');
    const auditadas = await pg.query<{ accion: string }>(`SELECT accion FROM auditoria WHERE recurso_id = $1 ORDER BY ocurrido_en, id`, [campanaId]);
    const acciones = auditadas.rows.map(a => a.accion);
    for (const a of ['campana_envio_automatico_iniciado', 'campana_envio_automatico_lote', 'campana_envio_automatico_en_espera', 'campana_envio_automatico_terminado']) {
      assert.ok(acciones.includes(a), a);
    }
  });

  it('pausar y reanudar: en pausa no sale nada; al reanudar sigue sola', async () => {
    const m = montar();
    const e = await escenario();
    const { propia } = await plantillaEnDosBandejas(e, `promo_${numeros}`, CUERPO_PROMO);
    const { campanaId } = await campanaDeLista(m, e, (await autorizados(e, 2)).join('\n'), propia);
    await m.campanas.iniciarEnvio(contextoDe(e.cuentaId, e.aprobador), campanaId);
    await m.envio.detener(contextoDe(e.cuentaId, e.aprobador), campanaId, {});
    await m.trabajo.vuelta();
    assert.equal(m.mensajeria.enviados.length, 0);
    await m.envio.reanudar(contextoDe(e.cuentaId, e.aprobador), campanaId);
    await m.trabajo.vuelta();
    assert.equal(m.mensajeria.enviados.length, 2);
  });

  it('fuera de la ventana queda en marcha y espera; el apagado de emergencia no deja salir nada', async () => {
    const m = montar();
    const e = await escenario();
    const { propia } = await plantillaEnDosBandejas(e, `promo_${numeros}`, CUERPO_PROMO);
    const { campanaId } = await campanaDeLista(m, e, (await autorizados(e, 1)).join('\n'), propia);
    m.reloj.ahora = DOMINGO_10;
    const inicio = await m.campanas.iniciarEnvio(contextoDe(e.cuentaId, e.aprobador), campanaId);
    assert.match(inicio.espera ?? '', /domingos/);
    await m.trabajo.vuelta();
    assert.equal(m.mensajeria.enviados.length, 0);
    assert.match((await m.envio.detalle(contextoDe(e.cuentaId, e.autor), campanaId)).automatico?.espera ?? '', /domingos/);

    m.reloj.ahora = LUNES_10;
    await pg.query(`INSERT INTO ajustes_cuenta (cuenta_id, texto_identificacion, bot_pausado) VALUES ($1, 'Asistente', true)`, [e.cuentaId]);
    await m.trabajo.vuelta();
    assert.equal(m.mensajeria.enviados.length, 0, 'con el corte de la cuenta no sale nada');
    assert.match((await m.envio.detalle(contextoDe(e.cuentaId, e.autor), campanaId)).automatico?.espera ?? '', /apagado de emergencia/);
    await pg.query(`UPDATE ajustes_cuenta SET bot_pausado = false WHERE cuenta_id = $1`, [e.cuentaId]);
    await m.trabajo.vuelta();
    assert.equal(m.mensajeria.enviados.length, 1);
  });

  it('con CRM_ENVIO_CAMPANAS apagado: el trabajo no se programa, «Enviar» se niega y nada sale; en el worker tampoco se programa', async () => {
    const apagado = montar({ ...ENCENDIDO, CRM_ENVIO_CAMPANAS: 'apagado' });
    assert.equal(apagado.trabajo.arrancar(), false);
    assert.equal((await apagado.trabajo.vuelta()).estado, 'apagado');
    const e = await escenario();
    const { propia } = await plantillaEnDosBandejas(e, `promo_${numeros}`, CUERPO_PROMO);
    const { campanaId } = await campanaDeLista(apagado, e, (await autorizados(e, 1)).join('\n'), propia);
    await assert.rejects(apagado.campanas.iniciarEnvio(contextoDe(e.cuentaId, e.aprobador), campanaId), (x: unknown) => x instanceof ErrorReglaNegocio && x.message === ENVIO_FRENADO);
    assert.equal(apagado.mensajeria.enviados.length, 0);
    const enWorker = montar(ENCENDIDO, 'worker');
    assert.equal(enWorker.trabajo.arrancar(), false, 'el worker no lee Chatwoot (bajas): no envía');
    const enApi = montar(ENCENDIDO, 'api');
    assert.equal(enApi.trabajo.arrancar(), true);
    enApi.trabajo.onModuleDestroy();
  });

  it('una campaña sin aprobar no se pone en marcha', async () => {
    const m = montar();
    const e = await escenario();
    const { propia } = await plantillaEnDosBandejas(e, `promo_${numeros}`, CUERPO_PROMO);
    const { segmento } = await m.segmentos.guardarLista(contextoDe(e.cuentaId, e.autor), { nombre: `L ${randomUUID().slice(0, 5)}`, contenido: (await autorizados(e, 1)).join('\n') });
    const creada = await m.campanas.crear(contextoDe(e.cuentaId, e.autor), { nombre: 'Sin aprobar', segmentoGuardadoId: segmento.id, mensaje: 'x', plantillaId: propia });
    await m.campanas.preparar(contextoDe(e.cuentaId, e.autor), creada.id);
    await assert.rejects(m.campanas.aprobar(contextoDe(e.cuentaId, e.autor), creada.id, { aprobar: true }), /escribiste tú/);
    await assert.rejects(m.campanas.iniciarEnvio(contextoDe(e.cuentaId, e.aprobador), creada.id), /no está aprobada/);
  });

  it('dos réplicas a la vez: cada persona recibe una sola vez y el tope se respeta', async () => {
    const m = montar({ ...ENCENDIDO, CRM_ENVIO_CAMPANAS_TOPE_DIARIO: '4' });
    const e = await escenario();
    const { propia } = await plantillaEnDosBandejas(e, `promo_${numeros}`, CUERPO_PROMO);
    const { campanaId } = await campanaDeLista(m, e, (await autorizados(e, 5)).join('\n'), propia);
    await m.campanas.iniciarEnvio(contextoDe(e.cuentaId, e.aprobador), campanaId);
    const otra = m.crearTrabajo();
    await Promise.all([m.trabajo.vuelta(), otra.vuelta()]);
    // El turno: si la segunda la encontró tomada, no la recorrió; si se cruzaron, la reserva no deja repetir.
    await Promise.all([m.trabajo.vuelta(), otra.vuelta()]);
    assert.equal(m.mensajeria.enviados.length, 4);
    assert.equal(new Set(m.mensajeria.enviados.map(x => x.destinatario)).size, 4);
    // Un turno que quedó tomado por un proceso que murió vence y otro sigue.
    await pg.query(`UPDATE campanas SET envio_automatico_tomado_por = 'muerto', envio_automatico_tomado_hasta = $2 WHERE id = $1`, [campanaId, new Date(Date.now() + 60_000)]);
    m.reloj.ahora = MARTES_10;
    assert.equal((await otra.vuelta()).campanas, 0, 'tomada por otro: no la toca');
    await pg.query(`UPDATE campanas SET envio_automatico_tomado_hasta = $2 WHERE id = $1`, [campanaId, new Date(Date.now() - 1_000)]);
    await otra.vuelta();
    assert.equal(m.mensajeria.enviados.length, 5);
  });

  it('varios fallos seguidos del proveedor: se pausa sola y lo dice (con 6 en curso, como mucho 3 más los que ya iban)', async () => {
    const m = montar({ ...ENCENDIDO, CRM_ENVIO_CAMPANAS_EN_PARALELO: '6' });
    const e = await escenario();
    const { propia } = await plantillaEnDosBandejas(e, `promo_${numeros}`, CUERPO_PROMO);
    const { campanaId } = await campanaDeLista(m, e, (await autorizados(e, 12)).join('\n'), propia);
    await m.campanas.iniciarEnvio(contextoDe(e.cuentaId, e.aprobador), campanaId);
    m.mensajeria.fallar = true;
    await m.trabajo.vuelta();
    const detalle = await m.envio.detalle(contextoDe(e.cuentaId, e.autor), campanaId);
    assert.ok(detalle.fallidos >= 3 && detalle.fallidos <= 3 + 6 - 1, `fallidos ${detalle.fallidos}`);
    assert.equal(detalle.pendientes, 12 - detalle.fallidos);
    assert.equal(detalle.detenida?.motivo, PAUSA_POR_FALLOS);
    const fallo = (await pg.query<{ motivo_fallo: string }>(`SELECT motivo_fallo FROM envios_campana WHERE campana_id = $1 AND estado = 'fallido' LIMIT 1`, [campanaId])).rows[0]!;
    assert.ok(!fallo.motivo_fallo.includes('3001112233'), 'el motivo del fallo no lleva el teléfono');
    m.mensajeria.fallar = false;
    await m.trabajo.vuelta();
    assert.equal(m.mensajeria.enviados.length, 0, 'en pausa no sigue hasta que una persona reanude');
  });

  it('los valores por defecto, sin topes chicos: 100.000 por día (máximo 1.000.000), 1.200 por minuto (máximo 6.000), 16 en curso (máximo 64) y freno de 150', () => {
    const m = montar();
    const estado = m.envio.estado();
    assert.deepEqual([estado.topeDiario, estado.porMinuto, estado.enParalelo, estado.frenoIa], [100_000, 1200, 16, 150]);
    const altos = montar({ ...ENCENDIDO, CRM_ENVIO_CAMPANAS_TOPE_DIARIO: '1000000', CRM_ENVIO_CAMPANAS_POR_MINUTO: '6000', CRM_ENVIO_CAMPANAS_EN_PARALELO: '64' });
    assert.equal(altos.envio.estado().estado, 'encendido');
    for (const [variable, valor] of [
      ['CRM_ENVIO_CAMPANAS_TOPE_DIARIO', '1000001'],
      ['CRM_ENVIO_CAMPANAS_POR_MINUTO', '6001'],
      ['CRM_ENVIO_CAMPANAS_EN_PARALELO', '65'],
      ['CRM_ENVIO_CAMPANAS_FRENO_IA', 'muchas'],
    ] as const) {
      const fuera = montar({ ...ENCENDIDO, [variable]: valor });
      assert.equal(fuera.envio.estado().estado, 'sin_configurar', variable);
      assert.equal(fuera.envio.estado().configurado, false, variable);
    }
  });

  it('freno de la IA: con más conversaciones esperando que el umbral no sale nada y lo dice; al bajar, sigue sola', async () => {
    const m = montar({ ...ENCENDIDO, CRM_ENVIO_CAMPANAS_FRENO_IA: '30' });
    const e = await escenario();
    const { propia } = await plantillaEnDosBandejas(e, `promo_${numeros}`, CUERPO_PROMO);
    const { campanaId } = await campanaDeLista(m, e, (await autorizados(e, 3)).join('\n'), propia);
    await m.campanas.iniciarEnvio(contextoDe(e.cuentaId, e.aprobador), campanaId);
    m.ia.esperando = 31;
    await m.trabajo.vuelta();
    assert.equal(m.mensajeria.enviados.length, 0);
    assert.match((await m.envio.detalle(contextoDe(e.cuentaId, e.autor), campanaId)).automatico?.espera ?? '', /esperan a la IA/);
    m.ia.esperando = 30;
    await m.trabajo.vuelta();
    assert.equal(m.mensajeria.enviados.length, 3, 'en el umbral ya no frena');
    // Sin lectura de Chatwoot no hay cifra: no frena (sin esa lectura el envío ya no sale por las bajas).
    m.ia.esperando = null;
  });

  it('429 de Chatwoot: nadie queda fallido, la campaña espera (Retry-After o 15 s, 30 s…) y sigue sola', async () => {
    const m = montar();
    const e = await escenario();
    const { propia } = await plantillaEnDosBandejas(e, `promo_${numeros}`, CUERPO_PROMO);
    const { campanaId } = await campanaDeLista(m, e, (await autorizados(e, 6)).join('\n'), propia);
    await m.campanas.iniciarEnvio(contextoDe(e.cuentaId, e.aprobador), campanaId);
    m.mensajeria.saturadas = 1;
    const ahora = Date.now();
    await m.trabajo.vuelta(() => new Date(ahora));
    let detalle = await m.envio.detalle(contextoDe(e.cuentaId, e.autor), campanaId);
    assert.equal(detalle.fallidos, 0, 'un 429 no es un fallo de la persona');
    assert.equal(detalle.enviados + detalle.pendientes, 6);
    assert.equal(detalle.enTransito, 0, 'lo del 429 vuelve a pendiente');
    assert.match(detalle.automatico?.espera ?? '', /Chatwoot pidió ir más despacio/);
    const antes = m.mensajeria.enviados.length;
    // Antes de que pase la espera (7 s del Retry-After, más que los 15 s de la primera vez no: se toma la mayor), no la toca.
    await m.trabajo.vuelta(() => new Date(ahora + 10_000));
    assert.equal(m.mensajeria.enviados.length, antes);
    await m.trabajo.vuelta(() => new Date(ahora + 16_000));
    detalle = await m.envio.detalle(contextoDe(e.cuentaId, e.autor), campanaId);
    assert.equal(detalle.enviados, 6);
    assert.equal(new Set(m.mensajeria.enviados.map(x => x.destinatario)).size, 6, 'nadie recibe dos veces');
  });

  it('el conector de Chatwoot convierte un 429 en «esperar», con su Retry-After, sin escribir nada', async () => {
    const fetchOriginal = globalThis.fetch;
    const llamadas: string[] = [];
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      llamadas.push(`${init?.method ?? 'GET'} ${String(url)}`);
      return new Response('{"error":"Retry later"}', { status: 429, headers: { 'Retry-After': '7' } });
    }) as typeof fetch;
    try {
      const chatwoot = new MensajeriaChatwoot({
        chatwoot: { url: 'http://chatwoot.prueba', token: 'admin', tokenEnvio: 'envio', cuentaId: '1', inboxId: '6', equipoRecepcionId: null },
      } as never);
      await assert.rejects(
        chatwoot.enviar({ destinatario: '+573001234567', texto: 'Hola', plantilla: 'promo', bandeja: '6', referencia: 'x', conversacion: 'como_esta' }),
        (error: unknown) => error instanceof ErrorProveedorSaturado && error.esperaMs === 7_000,
      );
      assert.ok(llamadas.every(l => l.startsWith('GET ')), 'no llegó a escribir nada');
    } finally {
      globalThis.fetch = fetchOriginal;
    }
  });

  it('con 8 en curso, a 600 por minuto, 200 personas salen todas, una vez cada una, sin pasar del tope', async () => {
    const m = montar({ ...ENCENDIDO, CRM_ENVIO_CAMPANAS_POR_MINUTO: '600', CRM_ENVIO_CAMPANAS_EN_PARALELO: '8', CRM_ENVIO_CAMPANAS_TOPE_DIARIO: '150' });
    const e = await escenario();
    const { propia } = await plantillaEnDosBandejas(e, `promo_${numeros}`, CUERPO_PROMO);
    const { campanaId } = await campanaDeLista(m, e, (await autorizados(e, 200)).join('\n'), propia);
    await m.campanas.iniciarEnvio(contextoDe(e.cuentaId, e.aprobador), campanaId);
    for (let i = 0; i < 5; i += 1) await m.trabajo.vuelta();
    assert.equal(m.mensajeria.enviados.length, 150, 'tope de 150 por día');
    m.reloj.ahora = MARTES_10;
    for (let i = 0; i < 5; i += 1) await m.trabajo.vuelta();
    assert.equal(m.mensajeria.enviados.length, 200);
    assert.equal(new Set(m.mensajeria.enviados.map(x => x.destinatario)).size, 200);
    assert.equal(await estadoCampana(campanaId), 'enviada');
  });
});

//*************************************************//
//****  Envío programado (170)                 ****//
//*************************************************//

/** La programación de una campaña tal como la ve la lista. */
async function programacionDe(m: ReturnType<typeof montar>, e: Escenario, campanaId: string) {
  return (await m.campanas.obtener(contextoDe(e.cuentaId, e.autor), campanaId)).programacion ?? null;
}

/** Lunes a las 11:00 del negocio, la hora que se programa en estas pruebas. */
const LUNES_11 = new Date('2026-10-26T16:00:00Z');

describe('Envío programado de una campaña', () => {
  it('programar, cambiar la fecha y cancelar antes de la hora; la hora se revisa (formato, pasado, horario de envío)', async () => {
    const m = montar();
    const e = await escenario();
    const { propia } = await plantillaEnDosBandejas(e, `promo_${numeros}`, CUERPO_PROMO);
    const { campanaId } = await campanaDeLista(m, e, (await autorizados(e, 1)).join('\n'), propia);
    const quien = contextoDe(e.cuentaId, e.aprobador);

    const invalida = async (cuerpo: unknown, patron: RegExp) =>
      assert.rejects(m.campanas.programar(quien, campanaId, cuerpo), (x: unknown) => x instanceof ErrorValidacion && patron.test(JSON.stringify(x.detalles)));
    await invalida({ fecha: '26/10/2026', hora: '11:00' }, /Elige el día/);
    await invalida({ fecha: '2026-02-30', hora: '11:00' }, /no existe/);
    await invalida({ fecha: '2026-10-26', hora: '09:00' }, /al menos 5 minutos/);
    await invalida({ fecha: '2026-10-25', hora: '11:00' }, /al menos 5 minutos/);
    await invalida({ fecha: '2026-11-01', hora: '11:00' }, /domingos/);
    await invalida({ fecha: '2026-10-27', hora: '20:00' }, /Fuera del horario de envío/);
    await invalida({ fecha: '2027-03-01', hora: '11:00' }, /60 días/);

    const programada = await m.campanas.programar(quien, campanaId, { fecha: '2026-10-26', hora: '11:00' });
    assert.deepEqual(programada.programacion, { para: LUNES_11.toISOString(), por: 'Aprobadora', estado: 'programada', motivo: null });
    const cambiada = await m.campanas.programar(quien, campanaId, { fecha: '2026-10-27', hora: '08:30' });
    assert.equal(cambiada.programacion?.para, new Date('2026-10-27T13:30:00Z').toISOString());
    await assert.rejects(m.campanas.archivar(quien, campanaId, true), /Cancela la programación/);

    const cancelada = await m.campanas.cancelarProgramacion(quien, campanaId);
    assert.equal(cancelada.programacion, null);
    assert.equal(cancelada.estado, 'aprobada', 'sigue aprobada, sin fecha');
    await assert.rejects(m.campanas.cancelarProgramacion(quien, campanaId), /no está programada/);
    const acciones = (await pg.query<{ accion: string }>(`SELECT accion FROM auditoria WHERE recurso_id = $1 ORDER BY ocurrido_en, id`, [campanaId])).rows.map(a => a.accion);
    for (const a of ['campana_programada', 'campana_programacion_cambiada', 'campana_programacion_cancelada']) assert.ok(acciones.includes(a), a);
    assert.equal(m.mensajeria.enviados.length, 0, 'programar no envía nada');
  });

  it('a su hora el trabajo la pone en marcha a nombre de quien la programó y sale con las reglas de siempre; antes, nada', async () => {
    const m = montar();
    const e = await escenario();
    const { propia } = await plantillaEnDosBandejas(e, `promo_${numeros}`, CUERPO_PROMO);
    const { campanaId } = await campanaDeLista(m, e, (await autorizados(e, 2)).join('\n'), propia);
    await m.campanas.programar(contextoDe(e.cuentaId, e.aprobador), campanaId, { fecha: '2026-10-26', hora: '11:00' });

    m.reloj.ahora = new Date(LUNES_11.getTime() - 60_000);
    await m.trabajo.vuelta();
    assert.equal(m.mensajeria.enviados.length, 0, 'un minuto antes no sale nada');
    assert.equal((await programacionDe(m, e, campanaId))?.estado, 'programada');

    m.reloj.ahora = new Date(LUNES_11.getTime() + 20_000);
    await m.trabajo.vuelta();
    assert.equal(m.mensajeria.enviados.length, 2, 'a su hora sale, en la misma vuelta');
    assert.equal((await programacionDe(m, e, campanaId))?.estado, 'en_marcha');
    const fila = (await pg.query<{ envio_automatico_por: string }>(`SELECT envio_automatico_por FROM campanas WHERE id = $1`, [campanaId])).rows[0]!;
    assert.equal(fila.envio_automatico_por, e.aprobador);
    assert.equal(await estadoCampana(campanaId), 'enviada');
    await m.trabajo.vuelta();
    assert.equal(m.mensajeria.enviados.length, 2, 'se toma una sola vez: nadie recibe dos veces');
  });

  it('si a su hora la IA está en pausa global o la plantilla ya no está aprobada, no sale y queda el motivo', async () => {
    const m = montar();
    const e = await escenario();
    const { propia } = await plantillaEnDosBandejas(e, `promo_${numeros}`, CUERPO_PROMO);
    const pausa = await campanaDeLista(m, e, (await autorizados(e, 1)).join('\n'), propia);
    const otra = await plantillaEnDosBandejas(e, `promo_${numeros}_b`, CUERPO_PROMO);
    const plantilla = await campanaDeLista(m, e, (await autorizados(e, 1)).join('\n'), otra.propia);
    for (const c of [pausa, plantilla]) await m.campanas.programar(contextoDe(e.cuentaId, e.aprobador), c.campanaId, { fecha: '2026-10-26', hora: '11:00' });

    await pg.query(`INSERT INTO ajustes_plataforma (id, bot_pausado_global) VALUES (1, true) ON CONFLICT (id) DO UPDATE SET bot_pausado_global = true`);
    try {
      // Meta retiró la plantilla de la segunda antes de su hora.
      await pg.query(`UPDATE plantillas_whatsapp SET estado = 'pausada' WHERE id = $1`, [otra.propia]);
      m.reloj.ahora = new Date(LUNES_11.getTime() + 20_000);
      await m.trabajo.vuelta();
    } finally {
      await pg.query(`UPDATE ajustes_plataforma SET bot_pausado_global = false WHERE id = 1`);
    }
    assert.equal(m.mensajeria.enviados.length, 0, 'no sale nada');
    const enPausa = await programacionDe(m, e, pausa.campanaId);
    assert.equal(enPausa?.estado, 'no_salio');
    assert.match(enPausa?.motivo ?? '', /^No salió a la hora programada\. .*apagado de emergencia de la plataforma/);
    const sinPlantilla = await programacionDe(m, e, plantilla.campanaId);
    assert.equal(sinPlantilla?.estado, 'no_salio');
    assert.match(sinPlantilla?.motivo ?? '', /no está aprobada por Meta/);
    const auditadas = await pg.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM auditoria WHERE accion = 'campana_programada_no_salio' AND recurso_id = ANY($1::uuid[])`,
      [[pausa.campanaId, plantilla.campanaId]],
    );
    assert.equal(auditadas.rows[0]?.total, 2);

    // Ya pasó su hora: levantar la pausa no la manda sola. Se puede programar de nuevo.
    await m.trabajo.vuelta();
    assert.equal(m.mensajeria.enviados.length, 0);
    const otraVez = await m.campanas.programar(contextoDe(e.cuentaId, e.aprobador), pausa.campanaId, { fecha: '2026-10-27', hora: '10:00' });
    assert.equal(otraVez.programacion?.estado, 'programada');
  });

  it('con el envío apagado la lista dice que no salió; encendido tarde, pasado el margen, tampoco sale', async () => {
    const e = await escenario();
    const encendido = montar();
    const { propia } = await plantillaEnDosBandejas(e, `promo_${numeros}`, CUERPO_PROMO);
    const { campanaId } = await campanaDeLista(encendido, e, (await autorizados(e, 1)).join('\n'), propia);
    await encendido.campanas.programar(contextoDe(e.cuentaId, e.aprobador), campanaId, { fecha: '2026-10-26', hora: '11:00' });

    // El CRM arranca con el envío apagado: el trabajo no corre y la lista ya dice que no va a salir.
    const apagado = montar({ ...ENCENDIDO, CRM_ENVIO_CAMPANAS: 'apagado' });
    assert.equal((await apagado.trabajo.vuelta()).estado, 'apagado');
    const vista = await programacionDe(apagado, e, campanaId);
    assert.equal(vista?.estado, 'no_salio');
    assert.match(vista?.motivo ?? '', /envío de campañas está apagado/);

    // Se enciende dos horas después: no sale a deshoras.
    encendido.reloj.ahora = new Date(LUNES_11.getTime() + 2 * 60 * 60_000);
    await encendido.trabajo.vuelta();
    assert.equal(encendido.mensajeria.enviados.length, 0);
    const tarde = await programacionDe(encendido, e, campanaId);
    assert.equal(tarde?.estado, 'no_salio');
    assert.match(tarde?.motivo ?? '', /no estaba funcionando/);
  });

  it('«Enviar campaña» a mano reemplaza la programación: no sale dos veces', async () => {
    const m = montar();
    const e = await escenario();
    const { propia } = await plantillaEnDosBandejas(e, `promo_${numeros}`, CUERPO_PROMO);
    const { campanaId } = await campanaDeLista(m, e, (await autorizados(e, 1)).join('\n'), propia);
    await m.campanas.programar(contextoDe(e.cuentaId, e.aprobador), campanaId, { fecha: '2026-10-26', hora: '11:00' });
    await m.campanas.iniciarEnvio(contextoDe(e.cuentaId, e.aprobador), campanaId);
    assert.equal(await programacionDe(m, e, campanaId), null);
    await m.trabajo.vuelta();
    m.reloj.ahora = new Date(LUNES_11.getTime() + 20_000);
    await m.trabajo.vuelta();
    assert.equal(m.mensajeria.enviados.length, 1);
  });
});

//*************************************************//
//****  Público «Con pendientes de su orden»   ****//
//*************************************************//

describe('Público «Con pendientes de su orden»', () => {
  it('entra quien tiene una orden emitida con algo sin hacer; no la anulada, la borrador ni la ya hecha', async () => {
    const m = montar();
    const e = await escenario();
    const servicio = randomUUID();
    await pg.query(
      `INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica) VALUES ($1, $2, $3, 'Plan', 'general', 'Plan')`,
      [servicio, e.cuentaId, `PLN${numeros}`],
    );
    const conOrden = async (nombre: string, estado: string, emitida: boolean, ejecutados: boolean[]): Promise<string> => {
      const cliente = await clienteExistente(e, nombre);
      const orden = randomUUID();
      await pg.query(`INSERT INTO ordenes_servicio (id, cuenta_id, cliente_id, estado, emitida_en) VALUES ($1, $2, $3, $4, $5)`, [
        orden,
        e.cuentaId,
        cliente.id,
        estado,
        emitida ? new Date() : null,
      ]);
      for (const hecho of ejecutados) {
        await pg.query(
          `INSERT INTO items_orden (id, orden_id, servicio_id, descripcion, precio_unitario_cop, ejecutado) VALUES ($1, $2, $3, 'Sesión', 100, $4)`,
          [randomUUID(), orden, servicio, hecho],
        );
      }
      return cliente.id;
    };
    const unaHecha = await conOrden('Ana', 'emitida', true, [true, false]);
    const nadaHecho = await conOrden('Bea', 'emitida', true, [false]);
    const todoHecho = await conOrden('Cami', 'ejecutada', true, [true, true]);
    const anulada = await conOrden('Dani', 'anulada', true, [false]);
    const borrador = await conOrden('Eli', 'borrador', false, [false]);

    const { propia } = await plantillaEnDosBandejas(e, `promo_${numeros}`, CUERPO_PROMO);
    const creada = await m.campanas.crear(contextoDe(e.cuentaId, e.autor), { nombre: 'Pendientes de su orden', segmento: 'parcial_con_saldo', mensaje: 'x', plantillaId: propia });
    await m.campanas.preparar(contextoDe(e.cuentaId, e.autor), creada.id);
    const publico = new Set(
      (await pg.query<{ cliente_id: string }>(`SELECT cliente_id FROM envios_campana WHERE campana_id = $1`, [creada.id])).rows.map(f => f.cliente_id),
    );
    assert.ok(publico.has(unaHecha) && publico.has(nadaHecho), 'con algo pendiente, se haya hecho algo o no');
    for (const fuera of [todoHecho, anulada, borrador]) assert.ok(!publico.has(fuera), fuera);
    assert.equal(publico.size, 2);
  });
});
