import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { Module, type INestApplication, type LoggerService } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import { CLAVES_MOTIVO_EXCLUSION, FabricaRol, PERMISOS } from '../../contratos/src/index';
import { AppModule } from '../src/app.module';
import { normalizarTelefono } from '../src/modulos/crm/telefono-normalizado';
import { CasosAgenteInterno } from '../src/modulos/interno/casos-agente-interno';
import { calcularExclusiones, MOTIVO_YA_GESTIONADO, TEXTO_MOTIVO, textoDeMotivos } from '../src/modulos/supervision/campanas-exclusiones';
import { CasosCampanasSegmentos } from '../src/modulos/supervision/casos-campanas-segmentos';
import { CONTROLADORES_YA_GESTIONADO, PROVEEDORES_YA_GESTIONADO } from '../src/modulos/ya-gestionado';
import { CasosYaGestionado, registrarTrabajoYaGestionado } from '../src/modulos/ya-gestionado/casos-ya-gestionado';
import { ControladorYaGestionado } from '../src/modulos/ya-gestionado/controlador-ya-gestionado';
import {
  CRON_YA_GESTIONADO,
  csvExportacion,
  estadoInterruptorYaGestionado,
  exclusionYaGestionadoEncendida,
  filasExportacion,
  leerJustificacion,
  TRABAJO_YA_GESTIONADO,
} from '../src/modulos/ya-gestionado/reglas-ya-gestionado';
import { Auditor } from '../src/nucleo/auditor';
import { BaseDatos } from '../src/nucleo/base-datos';
import { Cifrador, SelladorBusqueda } from '../src/nucleo/cifrador';
import { PERMISO } from '../src/nucleo/decoradores';
import { ErrorConflicto, ErrorNoEncontrado, ErrorReglaNegocio, ErrorValidacion } from '../src/nucleo/errores-http';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, diferencias, esquema, migracionesDelMigrador } from './apoyo-pglite';

/**
 * E-P3X ·: lista de exclusión «ya gestionado»,
 * reversible y exportable con hash.
 *
 * Una prueba por escenario Gherkin (marcado automático, exportación, uso en
 * P5), más idempotencia, reversión con y sin justificación, la marca a mano,
 * que la exportación no lleva el dato en claro, que los hashes coinciden con
 * vectores calculados aparte (`shasum -a 256`), el interruptor, los permisos
 * (401/403) y la auditoría. PostgreSQL de verdad (PGlite con el migrador
 * real, que incluye la 046). Teléfonos, correos y nombres sintéticos.
 */

/**
 * Vectores calculados fuera del código con `printf '%s' … | shasum -a 256`
 * Los dos de Meta son los ejemplos de su página, descargada en
 *
 */
const VECTOR = {
  /** '573001234567' (celular sintético «300 123 4567»). */
  telefonoA: '173afe355201e7ed8e349c576f30ebd4be4314b65e1d87196ae5f75b21518172',
  /** '573009998877' (celular sintético «+57 300 999 8877»). */
  telefonoB: '4bc745edf0bcffed5f8c90e328461efe109c8457818f8a6f5f1e55960513a968',
  /** 'cliente.prueba@ejemplo.co' (correo sintético). */
  correoB: 'f7f0170f0b4f2867365b38c13a534bb98e57272a6bea276ec42b496d767f327c',
  /** Meta [D1]: '16505551212'. */
  metaTelefono: 'e323ec626319ca94ee8bff2e4c87cf613be6ea19919ed1364124e16807ab3176',
  /** Meta [D1]: 'cliente_prueba@ejemplo.test'. */
  metaCorreo: '04cdde6066aa04e02323f41c27bf9f30950158ecaabc7990cd771a69bf6f16bb',
  /** El archivo entero de la exportación A + B (cabecera, dos filas, CRLF). */
  archivoAB: '008ac5db3ef45b29a3399d1e695659ab7fcda53e2e8340a4de53a56215cd8fc2',
};

const ENCENDIDO = { CRM_EXCLUSION_YA_GESTIONADO: 'encendido' } as NodeJS.ProcessEnv;
const APAGADO = { CRM_EXCLUSION_YA_GESTIONADO: 'apagado' } as NodeJS.ProcessEnv;

const sellador = { hash: (valor: string) => createHmac('sha256', 'secreto-de-prueba').update(valor).digest('hex') };

let pg: PGlite;
/** La primera cuenta: la activa más antigua, la que usa el agente interno (`cuentaActiva`). */
let cuentaAgente: string;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaAgente = await crearCuenta(pg);
});

after(async () => {
  await pg.close();
});

function casos() {
  const db = baseConTransaccion(pg);
  return new CasosYaGestionado(db as never, cifradorTransparente as never, sellador as never, new Auditor(db as never));
}

interface Escenario {
  cuentaId: string;
  admin: string;
  supervisora: string;
  asesora: string;
  auditora: string;
}

async function escenario(cuentaId?: string): Promise<Escenario> {
  const id = cuentaId ?? (await crearCuenta(pg));
  return {
    cuentaId: id,
    admin: await crearUsuario(pg, id, '[EJEMPLO] Administradora', ['ADMIN']),
    supervisora: await crearUsuario(pg, id, '[EJEMPLO] Supervisora', ['SUPERVISOR']),
    asesora: await crearUsuario(pg, id, '[EJEMPLO] Asesora', ['ASESOR']),
    auditora: await crearUsuario(pg, id, '[EJEMPLO] Auditoría', ['AUDITORIA']),
  };
}

/** Lead sintético con su teléfono «cifrado» en claro (cifrador transparente) y el sello del normalizado. */
async function lead(
  cuentaId: string,
  datos: { nombre?: string; telefono?: string; primeraRespuestaEn?: string | null; esDemo?: boolean; clienteId?: string | null } = {},
): Promise<string> {
  const id = randomUUID();
  const telefono = datos.telefono ?? `+5730${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, cliente_id, primera_respuesta_en, es_demo)
     VALUES ($1, $2, $3, $4, $5, 'whatsapp', $6, $7, $8::timestamptz, $9)`,
    [
      id,
      cuentaId,
      datos.nombre ?? 'Marta Sintética',
      telefono,
      sellador.hash(normalizarTelefono(telefono) ?? telefono),
      datos.clienteId ? 'convertido' : 'nuevo',
      datos.clienteId ?? null,
      datos.primeraRespuestaEn ?? null,
      datos.esDemo ?? false,
    ],
  );
  return id;
}

async function cliente(cuentaId: string, datos: { nombres?: string; telefono?: string; email?: string | null; esDemo?: boolean } = {}): Promise<string> {
  const id = randomUUID();
  const telefono = datos.telefono ?? `+5731${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;
  await pg.query(
    `INSERT INTO clientes (id, cuenta_id, nombres_cifrado, primer_apellido_cifrado, telefono_cifrado, telefono_hash, email_cifrado, es_demo)
     VALUES ($1, $2, $3, 'Sintética', $4, $5, $6, $7)`,
    [id, cuentaId, datos.nombres ?? 'Lucía', telefono, sellador.hash(normalizarTelefono(telefono) ?? telefono), datos.email ?? null, datos.esDemo ?? false],
  );
  return id;
}

async function marcas(cuentaId: string) {
  return (
    await pg.query<{ id: string; lead_id: string | null; cliente_id: string | null; origen: string; evento: string; evento_en: Date; estado: string; justificacion_reversion: string | null }>(
      `SELECT id, lead_id, cliente_id, origen, evento, evento_en, estado, justificacion_reversion FROM exclusion_ya_gestionado WHERE cuenta_id = $1 ORDER BY creado_en, id`,
      [cuentaId],
    )
  ).rows;
}

async function auditorias(cuentaId: string, accion: string) {
  return (
    await pg.query<{ actor_id: string | null; recurso_id: string | null; antes: any; despues: any }>(
      `SELECT actor_id, recurso_id, antes, despues FROM auditoria WHERE cuenta_id = $1 AND accion = $2 ORDER BY ocurrido_en, id`,
      [cuentaId, accion],
    )
  ).rows;
}

//*************************************************//
//****  La 046                                  ****//
//*************************************************//

describe('E-P3X · la 046', () => {


  it('la base rechaza lo que no cuadra: manual sin justificación, revertida sin justificación, dos vigentes, automática de un cliente', async () => {
    const e = await escenario();
    const l = await lead(e.cuentaId);
    const p = await cliente(e.cuentaId);
    const insertar = (columnas: string, valores: unknown[]) =>
      pg.query(`INSERT INTO exclusion_ya_gestionado (id, cuenta_id, ${columnas}) VALUES (${[randomUUID(), e.cuentaId, ...valores].map((_, i) => `$${i + 1}`).join(', ')})`, [
        randomUUID(),
        e.cuentaId,
        ...valores,
      ]);
    await assert.rejects(insertar('lead_id, origen, evento, evento_en, estado', [l, 'manual', 'marca_manual', new Date().toISOString(), 'vigente']), /exclusion_ya_gestionado_origen/);
    await assert.rejects(
      insertar('lead_id, origen, evento, evento_en, estado, justificacion, revertida_en', [l, 'manual', 'marca_manual', new Date().toISOString(), 'revertida', 'Prueba válida', new Date().toISOString()]),
      /exclusion_ya_gestionado_reversion/,
    );
    await assert.rejects(insertar('cliente_id, origen, evento, evento_en, estado', [p, 'automatico', 'primera_respuesta', new Date().toISOString(), 'vigente']), /exclusion_ya_gestionado_origen/);
    await insertar('lead_id, origen, evento, evento_en, estado', [l, 'automatico', 'primera_respuesta', new Date().toISOString(), 'vigente']);
    await assert.rejects(
      insertar('lead_id, origen, evento, evento_en, estado, justificacion', [l, 'manual', 'marca_manual', new Date().toISOString(), 'vigente', 'Otra vez la misma']),
      /exclusion_ya_gestionado_vigente_lead/,
    );
  });
});

//*************************************************//
//****  Reglas puras                            ****//
//*************************************************//

describe('E-P3X · reglas', () => {
  it('interruptor: solo «encendido» actúa; vacío o «apagado», apagado; otro valor (también «devolver»), desconocido', () => {
    assert.equal(estadoInterruptorYaGestionado({}), 'apagado');
    assert.equal(estadoInterruptorYaGestionado(APAGADO), 'apagado');
    assert.equal(estadoInterruptorYaGestionado({ CRM_EXCLUSION_YA_GESTIONADO: ' Encendido ' }), 'encendido');
    assert.equal(estadoInterruptorYaGestionado({ CRM_EXCLUSION_YA_GESTIONADO: 'devolver' }), 'desconocido');
    assert.equal(estadoInterruptorYaGestionado({ CRM_EXCLUSION_YA_GESTIONADO: 'si' }), 'desconocido');
    assert.equal(exclusionYaGestionadoEncendida({ CRM_EXCLUSION_YA_GESTIONADO: 'si' }), false);
    assert.equal(exclusionYaGestionadoEncendida(ENCENDIDO), true);
  });

  it('justificación: de 5 a 300 caracteres sin contar los espacios de los lados', () => {
    assert.throws(() => leerJustificacion({}, 'revertir'), ErrorValidacion);
    assert.throws(() => leerJustificacion({ justificacion: '   abcd   ' }, 'revertir'), ErrorValidacion);
    assert.throws(() => leerJustificacion({ justificacion: 'x'.repeat(301) }, 'marcar'), ErrorValidacion);
    assert.throws(() => leerJustificacion({ justificacion: 12345 }, 'marcar'), ErrorValidacion);
    assert.equal(leerJustificacion({ justificacion: '  Se marcó por error  ' }, 'revertir'), 'Se marcó por error');
  });

  it('los hashes coinciden con vectores calculados aparte: los ejemplos de Meta [D1] y los sintéticos de Colombia', () => {
    const { filas } = filasExportacion([
      { telefono: '+1 (650) 555-1212', correo: ' cliente_prueba@ejemplo.test ' },
      { telefono: '300 123 4567', correo: null },
      { telefono: '+57 300 999 8877', correo: 'Cliente.Prueba@Ejemplo.CO' },
    ]);
    assert.deepEqual(filas, [
      [VECTOR.metaTelefono, VECTOR.metaCorreo],
      [VECTOR.telefonoA, null],
      [VECTOR.telefonoB, VECTOR.correoB],
    ]);
  });

  it('las filas: sin identificador no sale; una fila idéntica sale una vez; el CSV es ASCII, sin BOM, con CRLF', () => {
    const r = filasExportacion([
      { telefono: '300 123 4567', correo: null },
      { telefono: 'no es un teléfono', correo: 'tampoco' },
      { telefono: '+573001234567', correo: null },
      { telefono: null, correo: null },
    ]);
    assert.equal(r.filas.length, 1);
    assert.equal(r.sinIdentificador, 2);
    assert.equal(r.repetidas, 1);
    const csv = csvExportacion(r.filas);
    assert.equal(csv, `telefono_sha256,correo_sha256\r\n${VECTOR.telefonoA},\r\n`);
    assert.match(csv, /^[\x20-\x7e\r\n]*$/, 'solo ASCII imprimible');
  });
});

//*************************************************//
//****  Escenario 1: marcado automático         ****//
//*************************************************//

describe('E-P3X · escenario «marcado automático»', () => {
  it('Dado un contacto cuya conversación respondió una persona del equipo, cuando el CRM lo registra, entra en la lista con la fecha del evento y es reversible con justificación auditada', async () => {
    const e = await escenario(cuentaAgente);
    const l = await lead(e.cuentaId, { nombre: 'Rosa Sintética' });
    // El camino real de: la respuesta de una persona en Chatwoot que el agente lleva al CRM.
    const db = baseConTransaccion(pg);
    const agente = new CasosAgenteInterno(db as never, cifradorTransparente as never, sellador as never, new Auditor(db as never));
    const respondidoEn = '2026-10-26T15:04:05.000Z';
    assert.deepEqual(await agente.registrarPrimeraRespuesta(l, { respondidoEn, chatwootConversacionId: '901', chatwootMensajeId: '9001' }), { registrada: true });

    const resultado = await casos().marcarAutomaticos(e.cuentaId, ENCENDIDO);
    assert.deepEqual(resultado, { estado: 'hecha', marcadas: 1 });
    const [marca] = await marcas(e.cuentaId);
    assert.equal(marca!.lead_id, l);
    assert.equal(marca!.origen, 'automatico');
    assert.equal(marca!.evento, 'primera_respuesta');
    assert.equal(marca!.estado, 'vigente');
    assert.equal(new Date(marca!.evento_en).toISOString(), respondidoEn, 'con la fecha del evento');
    const auditoria = await auditorias(e.cuentaId, 'exclusion_ya_gestionado_automatica');
    assert.equal(auditoria.length, 1);
    assert.deepEqual(auditoria[0]!.despues.leads, [l]);
    assert.equal(auditoria[0]!.actor_id, null);

    // «Y la inclusión es reversible manualmente con justificación auditada».
    const vista = await casos().revertir(contextoDe(e.cuentaId, e.supervisora), marca!.id, { justificacion: 'Se respondió por error a otro número' });
    assert.equal(vista.estado, 'revertida');
    assert.equal(vista.revertida?.justificacion, 'Se respondió por error a otro número');
    assert.equal(vista.revertida?.por, '[EJEMPLO] Supervisora');
    const [reversion] = await auditorias(e.cuentaId, 'exclusion_ya_gestionado_revertida');
    assert.equal(reversion!.actor_id, e.supervisora);
    assert.equal(reversion!.recurso_id, marca!.id);
    assert.deepEqual(reversion!.antes, {
      estado: 'vigente',
      origen: 'automatico',
      evento: 'primera_respuesta',
      eventoEn: respondidoEn,
      tipo: 'lead',
      personaId: l,
      justificacion: null,
    });
    assert.deepEqual(reversion!.despues, { estado: 'revertida', justificacion: 'Se respondió por error a otro número' });
  });

  it('idempotente: repetir la vuelta, o dos a la vez, no duplica la marca ni la auditoría', async () => {
    const e = await escenario();
    const a = await lead(e.cuentaId, { primeraRespuestaEn: '2026-10-20T14:00:00Z' });
    const b = await lead(e.cuentaId, { primeraRespuestaEn: '2026-10-21T14:00:00Z' });
    const [r1, r2] = await Promise.all([casos().marcarAutomaticos(e.cuentaId, ENCENDIDO), casos().marcarAutomaticos(e.cuentaId, ENCENDIDO)]);
    assert.equal(r1.marcadas + r2.marcadas, 2);
    assert.deepEqual(await casos().marcarAutomaticos(e.cuentaId, ENCENDIDO), { estado: 'hecha', marcadas: 0 });
    const filas = await marcas(e.cuentaId);
    assert.deepEqual(filas.map(f => f.lead_id).sort(), [a, b].sort());
    const auditadas = (await auditorias(e.cuentaId, 'exclusion_ya_gestionado_automatica')).flatMap(x => x.despues.leads as string[]);
    assert.deepEqual(auditadas.sort(), [a, b].sort(), 'cada lead se audita una vez');
  });

  it('una reversión se respeta: la vuelta siguiente no vuelve a meter el mismo evento; una marca a mano posterior es una inclusión nueva', async () => {
    const e = await escenario();
    const l = await lead(e.cuentaId, { primeraRespuestaEn: '2026-10-22T14:00:00Z' });
    await casos().marcarAutomaticos(e.cuentaId, ENCENDIDO);
    const [marca] = await marcas(e.cuentaId);
    await casos().revertir(contextoDe(e.cuentaId, e.admin), marca!.id, { justificacion: 'La persona pidió volver a recibir información' });
    assert.deepEqual(await casos().marcarAutomaticos(e.cuentaId, ENCENDIDO), { estado: 'hecha', marcadas: 0 });
    const nueva = await casos().marcar(contextoDe(e.cuentaId, e.admin), { tipo: 'lead', id: l, justificacion: 'La atendí otra vez por teléfono' });
    assert.equal(nueva.origen, 'manual');
    assert.deepEqual((await marcas(e.cuentaId)).map(f => [f.origen, f.estado]), [['automatico', 'revertida'], ['manual', 'vigente']]);
  });

  it('solo lo que gestionó una persona: sin primera respuesta (solo la IA), de demostración o de otra cuenta, no entra', async () => {
    const e = await escenario();
    const otra = await escenario();
    await lead(e.cuentaId, { primeraRespuestaEn: null });
    await lead(e.cuentaId, { primeraRespuestaEn: '2026-10-22T14:00:00Z', esDemo: true });
    await lead(otra.cuentaId, { primeraRespuestaEn: '2026-10-22T14:00:00Z' });
    assert.deepEqual(await casos().marcarAutomaticos(e.cuentaId, ENCENDIDO), { estado: 'hecha', marcadas: 0 });
    assert.equal((await marcas(e.cuentaId)).length, 0);
  });

  it('interruptor apagado (o mal escrito): no se marca nada, ni en una cuenta ni en la vuelta del trabajo', async () => {
    const e = await escenario();
    await lead(e.cuentaId, { primeraRespuestaEn: '2026-10-22T14:00:00Z' });
    assert.deepEqual(await casos().marcarAutomaticos(e.cuentaId, APAGADO), { estado: 'apagado', marcadas: 0 });
    assert.deepEqual(await casos().marcarAutomaticos(e.cuentaId, {}), { estado: 'apagado', marcadas: 0 });
    assert.deepEqual(await casos().marcarAutomaticos(e.cuentaId, { CRM_EXCLUSION_YA_GESTIONADO: 'sí' }), { estado: 'desconocido', marcadas: 0 });
    assert.deepEqual(await casos().vuelta(APAGADO), { estado: 'apagado', marcadas: 0, cuentas: 0, fallidas: 0 });
    assert.equal((await marcas(e.cuentaId)).length, 0);
    assert.equal((await auditorias(e.cuentaId, 'exclusion_ya_gestionado_automatica')).length, 0);
  });

  it('la vuelta encendida recorre las cuentas y marca en cada una', async () => {
    const e = await escenario();
    await lead(e.cuentaId, { primeraRespuestaEn: '2026-10-23T14:00:00Z' });
    const r = await casos().vuelta(ENCENDIDO);
    assert.equal(r.estado, 'hecha');
    assert.equal(r.fallidas, 0);
    assert.ok(r.cuentas >= 2);
    assert.equal((await marcas(e.cuentaId)).length, 1);
  });

  it('el trabajo: el manejador se registra siempre; la programación (cada 5 min), solo encendido', () => {
    const registrados: string[] = [];
    const programados: string[] = [];
    const avisos: string[] = [];
    const colas = {
      registrar: (tipo: string) => void registrados.push(tipo),
      programar: async (cola: string, tipo: string, cron: string) => void programados.push(`${cola}|${tipo}|${cron}`),
    };
    const log = { log: () => undefined, warn: (m: string) => void avisos.push(m) };
    registrarTrabajoYaGestionado(colas as never, { vuelta: async () => ({}) } as never, log, APAGADO);
    registrarTrabajoYaGestionado(colas as never, { vuelta: async () => ({}) } as never, log, { CRM_EXCLUSION_YA_GESTIONADO: 'quizá' });
    assert.deepEqual(programados, []);
    assert.equal(avisos.length, 1);
    registrarTrabajoYaGestionado(colas as never, { vuelta: async () => ({}) } as never, log, ENCENDIDO);
    assert.deepEqual(registrados, [TRABAJO_YA_GESTIONADO, TRABAJO_YA_GESTIONADO, TRABAJO_YA_GESTIONADO]);
    assert.deepEqual(programados, [`scheduled|${TRABAJO_YA_GESTIONADO}|${CRON_YA_GESTIONADO}`]);
    assert.equal(CRON_YA_GESTIONADO, '*/5 * * * *');
  });
});

//*************************************************//
//****  Marca a mano y reversión                ****//
//*************************************************//

describe('E-P3X · marca a mano y reversión', () => {
  it('marcar a mano exige justificación, existe la persona en la cuenta y no duplica; queda auditada con antes y después', async () => {
    const e = await escenario();
    const otra = await escenario();
    const p = await cliente(e.cuentaId, { nombres: 'Lucía Fernanda' });
    const ajeno = await lead(otra.cuentaId);
    const ctx = contextoDe(e.cuentaId, e.admin);
    await assert.rejects(casos().marcar(ctx, { tipo: 'otro' as never, id: p, justificacion: 'Una justificación' }), ErrorValidacion);
    await assert.rejects(casos().marcar(ctx, { tipo: 'cliente', id: p }), ErrorValidacion);
    await assert.rejects(casos().marcar(ctx, { tipo: 'lead', id: ajeno, justificacion: 'Una justificación' }), ErrorNoEncontrado);
    assert.equal((await marcas(e.cuentaId)).length, 0);

    const marca = await casos().marcar (ctx, { tipo: 'cliente', id: p, justificacion: ' Llamada: ya agendó ' });
    assert.equal(marca.tipo, 'cliente');
    assert.equal(marca.personaId, p);
    assert.equal(marca.nombre, 'Lucía', 'solo el primer nombre');
    assert.equal(marca.origen, 'manual');
    assert.equal(marca.evento, 'marca_manual');
    assert.equal(marca.justificacion, 'Llamada: ya agendó');
    assert.equal(marca.marcadaPor, '[EJEMPLO] Administradora');
    await assert.rejects(casos().marcar(ctx, { tipo: 'cliente', id: p, justificacion: 'Doble clic en el panel' }), ErrorConflicto);
    assert.equal((await marcas(e.cuentaId)).length, 1, 'marcar dos veces no duplica');

    const [registro] = await auditorias(e.cuentaId, 'exclusion_ya_gestionado_marcada');
    assert.equal(registro!.actor_id, e.admin);
    assert.deepEqual(registro!.antes, { estado: null });
    assert.equal(registro!.despues.justificacion, 'Llamada: ya agendó');
    assert.equal(registro!.despues.estado, 'vigente');
  });

  it('revertir sin justificación (o corta) no cambia nada; con justificación, sí, y una sola vez; lo ajeno o inexistente es 404', async () => {
    const e = await escenario();
    const otra = await escenario();
    const l = await lead(e.cuentaId);
    const marca = await casos().marcar(contextoDe(e.cuentaId, e.admin), { tipo: 'lead', id: l, justificacion: 'Atendida por WhatsApp' });
    const ctx = contextoDe(e.cuentaId, e.supervisora);
    await assert.rejects(casos().revertir(ctx, marca.id, {}), ErrorValidacion);
    await assert.rejects(casos().revertir(ctx, marca.id, { justificacion: 'no' }), ErrorValidacion);
    assert.equal((await marcas(e.cuentaId))[0]!.estado, 'vigente', 'sin justificación no se revierte');
    assert.equal((await auditorias(e.cuentaId, 'exclusion_ya_gestionado_revertida')).length, 0);

    await assert.rejects(casos().revertir(contextoDe(otra.cuentaId, otra.admin), marca.id, { justificacion: 'Desde otra cuenta' }), ErrorNoEncontrado);
    await assert.rejects(casos().revertir(ctx, randomUUID(), { justificacion: 'No existe esta' }), ErrorNoEncontrado);
    await assert.rejects(casos().revertir(ctx, 'no-es-un-id', { justificacion: 'No existe esta' }), ErrorNoEncontrado);

    const revertida = await casos().revertir(ctx, marca.id, { justificacion: 'Se marcó a la persona equivocada' });
    assert.equal(revertida.estado, 'revertida');
    await assert.rejects(casos().revertir(ctx, marca.id, { justificacion: 'Otra vez la misma' }), ErrorReglaNegocio);
    const [fila] = await marcas(e.cuentaId);
    assert.equal(fila!.justificacion_reversion, 'Se marcó a la persona equivocada', 'la segunda no pisa la justificación');
    assert.equal((await auditorias(e.cuentaId, 'exclusion_ya_gestionado_revertida')).length, 1);
  });

  it('buscar a quién marcar por teléfono: leads y clientes de la cuenta con ese número, sin el número en la respuesta', async () => {
    const e = await escenario();
    const l = await lead(e.cuentaId, { telefono: '+573005556677', nombre: 'Paula Sintética' });
    const p = await cliente(e.cuentaId, { telefono: '300 555 6677', nombres: 'Paula Andrea' });
    await cliente(e.cuentaId, { telefono: '+573005556600' });
    await casos().marcar(contextoDe(e.cuentaId, e.admin), { tipo: 'lead', id: l, justificacion: 'Atendida por WhatsApp' });
    const r = await casos().candidatos(contextoDe(e.cuentaId, e.admin), { telefono: '(300) 555-6677' });
    assert.deepEqual(
      r.items.map(c => [c.tipo, c.id, c.nombre, c.vigente]),
      [
        ['lead', l, 'Paula', true],
        ['cliente', p, 'Paula', false],
      ],
    );
    assert.ok(!JSON.stringify(r).includes('5556677'));
    await assert.rejects(casos().candidatos(contextoDe(e.cuentaId, e.admin), { telefono: 'hola' }), ErrorValidacion);
  });

  it('la lista: filtros por estado, origen y tipo, conteos, página siguiente y el interruptor', async () => {
    const e = await escenario();
    const ctx = contextoDe(e.cuentaId, e.asesora);
    const l1 = await lead(e.cuentaId, { primeraRespuestaEn: '2026-10-20T14:00:00Z' });
    const l2 = await lead(e.cuentaId);
    const p1 = await cliente(e.cuentaId);
    await casos().marcarAutomaticos(e.cuentaId, ENCENDIDO);
    const manual = await casos().marcar(contextoDe(e.cuentaId, e.admin), { tipo: 'lead', id: l2, justificacion: 'Atendida por teléfono' });
    await casos().marcar(contextoDe(e.cuentaId, e.admin), { tipo: 'cliente', id: p1, justificacion: 'Atendida en la sede' });
    await casos().revertir(contextoDe(e.cuentaId, e.admin), manual.id, { justificacion: 'Era otra persona' });

    const todo = await casos().listar(ctx, {}, APAGADO);
    assert.equal(todo.interruptor, 'apagado');
    assert.equal(todo.variable, 'CRM_EXCLUSION_YA_GESTIONADO');
    assert.deepEqual([todo.vigentes, todo.revertidas, todo.items.length], [2, 1, 3]);
    assert.equal((await casos().listar(ctx, {}, ENCENDIDO)).interruptor, 'encendido');
    assert.deepEqual((await casos().listar(ctx, { estado: 'vigente' })).items.map(m => m.personaId).sort(), [l1, p1].sort());
    assert.deepEqual((await casos().listar(ctx, { origen: 'automatico' })).items.map(m => m.personaId), [l1]);
    assert.deepEqual((await casos().listar(ctx, { tipo: 'cliente' })).items.map(m => m.personaId), [p1]);
    await assert.rejects(casos().listar(ctx, { estado: 'todas' }), ErrorValidacion);

    const primera = await casos().listar(ctx, { limite: '2' });
    assert.equal(primera.items.length, 2);
    assert.ok(primera.siguienteCursor);
    const segunda = await casos().listar(ctx, { limite: '2', cursor: primera.siguienteCursor });
    assert.equal(segunda.items.length, 1);
    assert.equal(segunda.siguienteCursor, null);
    assert.equal(new Set([...primera.items, ...segunda.items].map(m => m.id)).size, 3);
  });
});

//*************************************************//
//****  Escenario 2: exportación                ****//
//*************************************************//

describe('E-P3X · escenario «exportación»', () => {
  it('Dada una lista vigente, cuando marketing la exporta, obtiene un archivo con hashes (teléfono E.164, correo) y la exportación queda registrada (quién, cuándo, qué lista)', async () => {
    const e = await escenario();
    const a = await lead(e.cuentaId, { telefono: '300 123 4567' });
    const b = await cliente(e.cuentaId, { telefono: '+57 300 999 8877', email: ' Cliente.Prueba@Ejemplo.CO ' });
    const fuera = await lead(e.cuentaId, { telefono: '+573001110000' });
    const demo = await lead(e.cuentaId, { telefono: '+573001110001', esDemo: true });
    const sinNumero = await lead(e.cuentaId, { telefono: '12' });
    const admin = contextoDe(e.cuentaId, e.admin);
    await casos().marcar(admin, { tipo: 'lead', id: a, justificacion: 'Atendida por WhatsApp' });
    await casos().marcar(admin, { tipo: 'cliente', id: b, justificacion: 'Atendida en la sede' });
    const revertir = await casos().marcar(admin, { tipo: 'lead', id: fuera, justificacion: 'Atendida por error' });
    await casos().revertir(admin, revertir.id, { justificacion: 'No era ella, sale de la lista' });
    await casos().marcar(admin, { tipo: 'lead', id: demo, justificacion: 'Persona de demostración' });
    await casos().marcar(admin, { tipo: 'lead', id: sinNumero, justificacion: 'Número incompleto' });

    const ctx = contextoDe(e.cuentaId, e.supervisora);
    const archivo = await casos().exportar(ctx, ENCENDIDO);
    assert.equal(archivo.contenido, `telefono_sha256,correo_sha256\r\n${VECTOR.telefonoA},\r\n${VECTOR.telefonoB},${VECTOR.correoB}\r\n`);
    assert.equal(archivo.sha256, VECTOR.archivoAB, 'el SHA-256 del archivo coincide con el calculado aparte');
    assert.equal(archivo.filas, 2);
    assert.equal(archivo.omitidas, 2, 'la de demostración y la que no tiene un número que se pueda normalizar');
    assert.equal(archivo.bytes, Buffer.byteLength(archivo.contenido, 'utf8'));
    assert.match(archivo.nombre, /^exclusion-ya-gestionado-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.csv$/);
    assert.deepEqual(archivo.esquema.map(c => c.campo), ['telefono_sha256', 'correo_sha256']);

    const [registro] = (
      await pg.query<{ id: string; lista: string; filas: number; omitidas: number; sha256: string; exportado_por: string; exportado_en: Date }>(
        `SELECT id, lista, filas, omitidas, sha256, exportado_por, exportado_en FROM exclusion_exportaciones WHERE cuenta_id = $1`,
        [e.cuentaId],
      )
    ).rows;
    assert.equal(registro!.id, archivo.exportacionId);
    assert.equal(registro!.lista, 'ya_gestionado');
    assert.equal(registro!.filas, 2);
    assert.equal(registro!.sha256, archivo.sha256);
    assert.equal(registro!.exportado_por, e.supervisora);
    assert.equal(new Date(registro!.exportado_en).toISOString(), archivo.generadoEn);

    const [auditada] = await auditorias(e.cuentaId, 'exclusion_exportada');
    assert.equal(auditada!.actor_id, e.supervisora);
    assert.equal(auditada!.recurso_id, archivo.exportacionId);
    assert.equal(auditada!.despues.sha256, archivo.sha256);
    assert.equal(auditada!.despues.lista, 'ya_gestionado');
    assert.equal(auditada!.despues.filas, 2);

    // Y la lista muestra la exportación.
    const vista = await casos().listar(ctx);
    assert.deepEqual(vista.exportaciones.map(x => [x.id, x.filas, x.sha256, x.por]), [[archivo.exportacionId, 2, archivo.sha256, '[EJEMPLO] Supervisora']]);
  });

  it('el archivo, la respuesta, el registro y la auditoría no llevan nunca el teléfono ni el correo en claro', async () => {
    const e = await escenario();
    const a = await lead(e.cuentaId, { telefono: '300 123 4567', nombre: 'Clara Sintética' });
    const b = await cliente(e.cuentaId, { telefono: '+57 300 999 8877', email: 'Cliente.Prueba@Ejemplo.CO', nombres: 'Lucía' });
    const admin = contextoDe(e.cuentaId, e.admin);
    await casos().marcar(admin, { tipo: 'lead', id: a, justificacion: 'Atendida por WhatsApp' });
    await casos().marcar(admin, { tipo: 'cliente', id: b, justificacion: 'Atendida en la sede' });
    const archivo = await casos().exportar(admin, APAGADO);
    const registro = (await pg.query(`SELECT * FROM exclusion_exportaciones WHERE cuenta_id = $1`, [e.cuentaId])).rows;
    const auditoria = await auditorias(e.cuentaId, 'exclusion_exportada');
    const todo = JSON.stringify({ archivo, registro, auditoria });
    for (const enClaro of ['3001234567', '573001234567', '3009998877', '573009998877', 'cliente.prueba', 'Cliente.Prueba', 'ejemplo.co', '@', 'Clara', 'Lucía', a, b]) {
      assert.ok(!todo.includes(enClaro), `no aparece «${enClaro}»`);
    }
    assert.ok(archivo.avisos.some(aviso => aviso.includes('El marcado automático está apagado')), 'apagado: lo avisa, pero exporta');
    assert.equal(archivo.filas, 2);
  });
});

//*************************************************//
//****  Escenario 3: uso en P5                  ****//
//*************************************************//

describe('E-P3X · escenario «uso en P5»', () => {
  it('el motivo existe en el contrato y tiene su texto', () => {
    assert.ok((CLAVES_MOTIVO_EXCLUSION as readonly string[]).includes('yaGestionado'));
    assert.equal(TEXTO_MOTIVO.yaGestionado, MOTIVO_YA_GESTIONADO);
    assert.ok(textoDeMotivos(['yaGestionado']).includes('ya gestionado'));
  });

  it('Dada una campaña, cuando se evalúa su audiencia, quien está vigente queda fuera con el motivo «yaGestionado» (encendido); apagado, nada cambia', async () => {
    const e = await escenario();
    const vigente = await lead(e.cuentaId, { primeraRespuestaEn: '2026-10-20T14:00:00Z' });
    const revertido = await lead(e.cuentaId);
    const libre = await lead(e.cuentaId);
    const p = await cliente(e.cuentaId);
    const convertido = await lead(e.cuentaId, { clienteId: p });
    await casos().marcarAutomaticos(e.cuentaId, ENCENDIDO);
    const admin = contextoDe(e.cuentaId, e.admin);
    const marca = await casos().marcar(admin, { tipo: 'lead', id: revertido, justificacion: 'Atendida por teléfono' });
    await casos().revertir(admin, marca.id, { justificacion: 'Vuelve a la audiencia por decisión de marketing' });
    await casos().marcar(admin, { tipo: 'cliente', id: p, justificacion: 'Atendida en la sede' });

    const personas = [vigente, revertido, libre, convertido].map(id => ({ tipo: 'lead' as const, id })).concat([{ tipo: 'cliente' as const, id: p }]);
    const encendido = await calcularExclusiones(pg as never, e.cuentaId, personas, [], ENCENDIDO);
    const con = (tipo: string, id: string, m: Map<string, string[]>) => (m.get(`${tipo}:${id}`) ?? []).includes('yaGestionado');
    assert.equal(con('lead', vigente, encendido), true);
    assert.equal(con('cliente', p, encendido), true);
    assert.equal(con('lead', revertido, encendido), false, 'revertida: vuelve a la audiencia');
    assert.equal(con('lead', libre, encendido), false);
    assert.equal(con('lead', convertido, encendido), false, 'no se hereda del cliente (sale por «ya es cliente»)');
    assert.ok(encendido.get(`lead:${convertido}`)?.includes('cliente'));

    const apagado = await calcularExclusiones(pg as never, e.cuentaId, personas, [], APAGADO);
    for (const [, claves] of apagado) assert.ok(!claves.includes('yaGestionado'), 'apagado: ninguna audiencia cambia');
    const sinVariable = await calcularExclusiones(pg as never, e.cuentaId, personas, [], {});
    assert.deepEqual([...sinVariable.entries()], [...apagado.entries()]);
  });

  it('la vista previa de un segmento lo cuenta por motivo con el interruptor encendido, y no con él apagado', async () => {
    const e = await escenario();
    const ids = [await lead(e.cuentaId, { primeraRespuestaEn: '2026-10-20T14:00:00Z' }), await lead(e.cuentaId)];
    await casos().marcarAutomaticos(e.cuentaId, ENCENDIDO);
    const db = baseConTransaccion(pg);
    const segmentos = new CasosCampanasSegmentos(db as never, new Auditor(db as never), cifradorTransparente as never, null, {
      disponible: () => false,
      conversaciones: () => [],
    });
    const ctx = contextoDe(e.cuentaId, e.admin);
    const anterior = process.env.CRM_EXCLUSION_YA_GESTIONADO;
    try {
      process.env.CRM_EXCLUSION_YA_GESTIONADO = 'encendido';
      const con = await segmentos.vistaPrevia(ctx, { definicion: { modo: 'manual', leadIds: ids } });
      const motivo = con.porMotivo.find(m => m.clave === 'yaGestionado');
      assert.deepEqual([motivo?.total, motivo?.motivo], [1, MOTIVO_YA_GESTIONADO]);
      process.env.CRM_EXCLUSION_YA_GESTIONADO = 'apagado';
      const sin = await segmentos.vistaPrevia(ctx, { definicion: { modo: 'manual', leadIds: ids } });
      assert.equal(sin.porMotivo.find(m => m.clave === 'yaGestionado'), undefined);
    } finally {
      if (anterior === undefined) delete process.env.CRM_EXCLUSION_YA_GESTIONADO;
      else process.env.CRM_EXCLUSION_YA_GESTIONADO = anterior;
    }
  });
});

//*************************************************//
//****  Registro, permisos y HTTP               ****//
//*************************************************//

describe('E-P3X · registro y permisos', () => {
  it('AppModule monta el controlador y los proveedores; cada ruta pide un permiso de campañas del catálogo', () => {
    const controladores = (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AppModule) ?? []) as unknown[];
    const proveedores = (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AppModule) ?? []) as unknown[];
    for (const c of CONTROLADORES_YA_GESTIONADO) assert.ok(controladores.includes(c));
    for (const p of PROVEEDORES_YA_GESTIONADO) assert.ok(proveedores.includes(p));
    const permisos = Object.fromEntries(
      Object.getOwnPropertyNames(ControladorYaGestionado.prototype)
        .filter(n => n !== 'constructor')
        .map(n => [n, Reflect.getMetadata(PERMISO, (ControladorYaGestionado.prototype as any)[n])]),
    );
    assert.deepEqual(permisos, {
      listar: 'campana:leer',
      candidatos: 'campana:leer',
      marcar: 'campana:administrar',
      revertir: 'campana:administrar',
      exportar: 'campana:leer',
    });
    for (const permiso of Object.values(permisos)) assert.ok((PERMISOS as readonly string[]).includes(permiso));
    assert.ok(!FabricaRol.desde('user').puede('campana:leer'), 'el rol de plataforma user no trae Campañas');
  });

  it('.env.example trae el interruptor, apagado', () => {
    const texto = readFileSync(join(process.cwd(), '..', '.env.example'), 'utf8');
    assert.match(texto, /^CRM_EXCLUSION_YA_GESTIONADO=apagado$/m);
  });
});

describe('E-P3X · por HTTP con la guardia de permisos', () => {
  let app: INestApplication;
  let base: string;
  let e: Escenario;
  let leadId: string;
  const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined, debug: () => undefined, verbose: () => undefined };

  before(async () => {
    e = await escenario();
    leadId = await lead(e.cuentaId, { telefono: '+573004443322' });
    const db = baseConTransaccion(pg);
    const auditor = new Auditor(db as never);
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token, rol: 'user' }) } as never, comoBaseDatos(pg) as never);
    @Module({
      controllers: CONTROLADORES_YA_GESTIONADO,
      providers: [
        CasosYaGestionado,
        { provide: BaseDatos, useValue: db },
        { provide: Cifrador, useValue: cifradorTransparente },
        { provide: SelladorBusqueda, useValue: sellador },
        { provide: Auditor, useValue: auditor },
        { provide: APP_GUARD, useValue: guardia },
      ],
    })
    class ModuloPrueba {}
    app = await NestFactory.create(ModuloPrueba, { logger: silencio });
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new FiltroErrores());
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });

  after(async () => {
    await app?.close();
  });

  async function pedir(metodo: 'GET' | 'POST', ruta: string, usuario: string | null, cuerpo?: unknown) {
    const cabeceras: Record<string, string> = { 'Content-Type': 'application/json' };
    if (usuario) cabeceras['Authorization'] = `Bearer ${usuario}`;
    const r = await fetch(`${base}/api/exclusiones/ya-gestionado${ruta}`, { method: metodo, headers: cabeceras, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
    const texto = await r.text();
    return { estado: r.status, json: (texto ? JSON.parse(texto) : {}) as any };
  }

  it('sin sesión 401; asesora (111) y auditoría ven y buscan, pero no marcan ni revierten', async () => {
    assert.equal((await pedir('GET', '', null)).estado, 401);
    assert.equal((await pedir('POST', '/exportar', null)).estado, 401);
    // (111): el asesor comercial ve Campañas, sin cambiar nada.
    assert.equal((await pedir('GET', '', e.asesora)).estado, 200);
    assert.equal((await pedir('GET', '/candidatos?telefono=3004443322', e.asesora)).estado, 200);
    // Campañas, «R». Exportar es un POST que solo consulta (`@SoloLee`) y queda registrado.
    assert.equal((await pedir('GET', '', e.auditora)).estado, 200);
    assert.equal((await pedir('GET', '/candidatos?telefono=3004443322', e.auditora)).estado, 200);
    assert.equal((await pedir('POST', '/exportar', e.auditora)).estado, 200);
    for (const usuario of [e.asesora, e.auditora]) {
      assert.equal((await pedir('POST', '/marcar', usuario, { tipo: 'lead', id: leadId, justificacion: 'Intento sin permiso' })).estado, 403);
      assert.equal((await pedir('POST', `/${randomUUID()}/revertir`, usuario, { justificacion: 'Intento sin permiso' })).estado, 403);
    }
    assert.equal((await marcas(e.cuentaId)).length, 0, 'un 403 no deja nada escrito');
    // Solo la exportación de auditoría, registrada con quién la pidió; la limpia para la prueba siguiente.
    const exportaciones = await pg.query<{ exportado_por: string }>(`SELECT exportado_por FROM exclusion_exportaciones WHERE cuenta_id = $1`, [e.cuentaId]);
    assert.deepEqual(exportaciones.rows.map(f => f.exportado_por), [e.auditora]);
    await pg.query(`DELETE FROM exclusion_exportaciones WHERE cuenta_id = $1`, [e.cuentaId]);
  });

  it('la supervisora busca, marca y exporta; la administradora revierte; sin justificación es 422', async () => {
    const candidatos = await pedir('GET', '/candidatos?telefono=300%20444%203322', e.supervisora);
    assert.equal(candidatos.estado, 200);
    assert.deepEqual(candidatos.json.items.map((c: any) => c.id), [leadId]);
    assert.equal((await pedir('POST', '/marcar', e.supervisora, { tipo: 'lead', id: leadId })).estado, 422);
    const marcada = await pedir('POST', '/marcar', e.supervisora, { tipo: 'lead', id: leadId, justificacion: 'Atendida por teléfono hoy' });
    assert.equal(marcada.estado, 201);
    assert.equal((await pedir('POST', '/marcar', e.supervisora, { tipo: 'lead', id: leadId, justificacion: 'Otra vez' })).estado, 409);
    const archivo = await pedir('POST', '/exportar', e.supervisora);
    assert.equal(archivo.estado, 200);
    assert.match(archivo.json.sha256, /^[0-9a-f]{64}$/);
    assert.equal(archivo.json.filas, 1);
    assert.equal((await pedir('POST', `/${marcada.json.id}/revertir`, e.admin, {})).estado, 422);
    const revertida = await pedir('POST', `/${marcada.json.id}/revertir`, e.admin, { justificacion: 'Decisión de marketing' });
    assert.equal(revertida.estado, 200);
    assert.equal(revertida.json.estado, 'revertida');
    assert.equal((await pedir('GET', '?estado=nada', e.admin)).estado, 422);
  });
});
