import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { Module, type INestApplication, type LoggerService } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { CasosAgente, type OperacionAgente } from '../src/modulos/agente/casos-agente';
import { ControladorAgente } from '../src/modulos/http/controladores';
import { CasosAgenteInterno } from '../src/modulos/interno/casos-agente-interno';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, diferencias, esquema, migracionesDelMigrador, type Migracion } from './apoyo-pglite';

// 2.15 /: estas pruebas usan los cinco proveedores; en producción la lista de la configuración (CRM_PROVEEDORES_PERMITIDOS)
// es por defecto DeepSeek y ElevenLabs (lo prueba proveedores-listaPermitida.test.ts).
process.env['CRM_PROVEEDORES_PERMITIDOS'] = 'deepseek,elevenlabs,anthropic,openai,gemini';

/**
 * Configuración del agente desde el panel: la 065, el bloque `operacion` y
 * `proveedoresConClave` de `GET/PATCH /api/agente-ia`, el permiso de plataforma para proveedor, respaldo e
 * interruptores, la regla «sin clave no se elige», el bloque `operacion` de `POST /api/interno/agente/contexto` y la
 * auditoría con el historial. Todo sobre PostgreSQL de verdad (PGlite). Datos inventados; ninguna clave.
 */

const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined, debug: () => undefined, verbose: () => undefined };

/** La 065 tal como está en la carpeta; si ya está en el migrador, la del migrador. */
const SQL_065: Migracion = { version: '065', sql: '' };

/** Las migraciones del migrador más la 065 si aún no está registrada (aplicarla dos veces no cambia nada). */
async function todasConLa065(): Promise<Migracion[]> {
  const lista = await migracionesDelMigrador();
  return lista.some(m => m.version === '065') ? lista : [...lista, SQL_065];
}

const NULO: OperacionAgente = {
  llmProveedor: null,
  llmRespaldo: null,
  abuso: {
    proteccion: null,
    mensajesConversacion: null,
    mensajesContacto: null,
    llamadasConversacionDia: null,
    llamadasContactoDia: null,
    intentos: null,
    pausaMin: null,
  },
  cerebro: null,
  revisor: null,
  // La 069: siempre un objeto, con los dos campos en null.
  trasTraspaso: { responde: null, senales: null },
  // La 115: modo, pausa y modelos en null («lo del agente») y los autorizados de la configuración sembrados con DeepSeek.
  llmModo: null,
  llmPausaMin: null,
  llmModelos: null,
  // Las pruebas de antes de la 115 no tratan la autorización: `limpiarOperacion` deja los cuatro autorizados.
  llmAutorizados: ['deepseek', 'anthropic', 'openai', 'gemini'],
  // La 181: porcentajes y espera en null («lo del agente»).
  llmPesos: null,
  llmEsperaSeg: null,
};

//************************************************//
//****  La migración                          ****//
//************************************************//

describe('065 · columnas de operación del agente y CHECK de claves', () => {
  it('base existente: conserva las filas, las columnas nacen en NULL y aplicarla dos veces = una', async () => {
    const pg = await baseNueva();
    try {
      const previas = (await migracionesDelMigrador()).filter(m => m.version < '065');
      await aplicar(pg, previas);
      const cuentaId = await crearCuenta(pg);
      await pg.query(
        `INSERT INTO configuracion_agente (cuenta_id, texto_identificacion, tono) VALUES ($1, 'Soy el asistente virtual inventado.', 'formal')`,
        [cuentaId],
      );
      await pg.query(
        `INSERT INTO claves_api_proveedores (proveedor, clave_presente, huella_actual, saldo_estado) VALUES ('deepseek', true, 'ab12', 'sin_api')`,
      );
      const antes = await esquema(pg);

      await aplicar(pg, [SQL_065]);
      const despues = await esquema(pg);
      assert.deepEqual(
        diferencias(antes, despues).filter(l => l.includes('solo en la primera') && !/proveedor_check/.test(l)),
        [],
        'solo se rehacen los dos CHECK de proveedor de la 037',
      );
      const fila = await pg.query<Record<string, unknown>>(`SELECT * FROM configuracion_agente WHERE cuenta_id = $1`, [cuentaId]);
      assert.equal(fila.rows[0]!.tono, 'formal');
      for (const columna of [
        'llm_proveedor',
        'llm_respaldo',
        'abuso_proteccion',
        'abuso_mensajes_conversacion',
        'abuso_mensajes_contacto',
        'abuso_llamadas_conversacion_dia',
        'abuso_llamadas_contacto_dia',
        'abuso_intentos',
        'abuso_pausa_min',
        'agente_cerebro',
        'agente_revisor',
      ]) {
        assert.ok(columna in fila.rows[0]!, `falta ${columna}`);
        assert.equal(fila.rows[0]![columna], null, `${columna} nace en NULL`);
      }
      const clave = await pg.query(`SELECT proveedor FROM claves_api_proveedores`);
      assert.deepEqual(clave.rows, [{ proveedor: 'deepseek' }]);

      await aplicar(pg, [SQL_065]);
      assert.deepEqual(diferencias(despues, await esquema(pg)), [], 'dos veces = una');
    } finally {
      await pg.close();
    }
  });

  it('base nueva: tipos de las columnas y sin DEFAULT (NULL = lo del servidor)', async () => {
    const pg = await baseNueva();
    try {
      await aplicar(pg, await todasConLa065());
      const columnas = (await esquema(pg)).columnas.filter(c => /^configuracion_agente\.(llm_|abuso_|agente_)/.test(c));
      assert.deepEqual(columnas, [
        'configuracion_agente.abuso_intentos integer',
        'configuracion_agente.abuso_llamadas_contacto_dia integer',
        'configuracion_agente.abuso_llamadas_conversacion_dia integer',
        'configuracion_agente.abuso_mensajes_contacto integer',
        'configuracion_agente.abuso_mensajes_conversacion integer',
        'configuracion_agente.abuso_pausa_min integer',
        'configuracion_agente.abuso_proteccion boolean',
        'configuracion_agente.agente_cerebro character varying(12)',
        'configuracion_agente.agente_revisor character varying(12)',
        // Las dos de la 069 (continuidad tras el traspaso), que comparten el prefijo.
        'configuracion_agente.agente_tras_traspaso_responde boolean',
        'configuracion_agente.agente_tras_traspaso_senales text[]',
        // Las cuatro de la 115, que comparten el prefijo.
        // Única con DEFAULT, a propósito: vacía sería «ninguno autorizado» y el agente dejaría de responder.
        "configuracion_agente.llm_autorizados text[] NOT NULL DEFAULT ARRAY['deepseek'::text]",
        // La 181: la espera a cada proveedor y los porcentajes.
        'configuracion_agente.llm_espera_seg integer',
        'configuracion_agente.llm_modelos jsonb',
        'configuracion_agente.llm_modo character varying(10)',
        'configuracion_agente.llm_pausa_min integer',
        'configuracion_agente.llm_pesos jsonb',
        'configuracion_agente.llm_proveedor character varying(12)',
        'configuracion_agente.llm_respaldo text[]',
      ]);
      const sql = SQL_065.sql.replace(/--[^\n]*/g, '');
      assert.doesNotMatch(sql, /^\s*(UPDATE|DELETE|INSERT|TRUNCATE)\b|\bDROP\s+(TABLE|COLUMN)\b/im, 'no reescribe datos ni quita columnas');
    } finally {
      await pg.close();
    }
  });

  it('los CHECK rechazan proveedor, respaldo, límites e interruptores fuera de regla', async () => {
    const pg = await baseNueva();
    try {
      await aplicar(pg, await todasConLa065());
      const cuentaId = await crearCuenta(pg);
      await pg.query(`INSERT INTO configuracion_agente (cuenta_id, texto_identificacion) VALUES ($1, 'Soy el asistente virtual inventado.')`, [cuentaId]);
      const poner = (asignacion: string) => pg.query(`UPDATE configuracion_agente SET ${asignacion} WHERE cuenta_id = $1`, [cuentaId]);

      for (const valido of [
        `llm_proveedor = 'anthropic', llm_respaldo = ARRAY['deepseek','openai','gemini']`,
        `llm_proveedor = NULL, llm_respaldo = ARRAY['deepseek']`,
        `abuso_mensajes_conversacion = 1, abuso_mensajes_contacto = 500, abuso_llamadas_conversacion_dia = 2000, abuso_llamadas_contacto_dia = 1, abuso_intentos = 20, abuso_pausa_min = 1440`,
        `agente_cerebro = 'herramientas', agente_revisor = 'encendido'`,
        `abuso_proteccion = false`,
      ]) {
        await poner(valido);
      }
      for (const invalido of [
        `llm_proveedor = 'mistral'`,
        `llm_proveedor = 'gemini', llm_respaldo = ARRAY['gemini']`,
        `llm_proveedor = NULL, llm_respaldo = ARRAY['openai','openai']`,
        `llm_respaldo = ARRAY['mistral']`,
        `llm_respaldo = ARRAY[]::text[]`,
        `llm_respaldo = ARRAY[NULL]::text[]`,
        `abuso_mensajes_conversacion = 0`,
        `abuso_mensajes_contacto = 501`,
        `abuso_llamadas_conversacion_dia = 2001`,
        `abuso_llamadas_contacto_dia = 0`,
        `abuso_intentos = 21`,
        `abuso_pausa_min = 1441`,
        `agente_cerebro = 'encendido'`,
        `agente_revisor = 'herramientas'`,
      ]) {
        await assert.rejects(poner(invalido), /violates check constraint/, invalido);
      }
    } finally {
      await pg.close();
    }
  });

  it('las tablas de claves admiten anthropic, openai y gemini, y siguen rechazando lo demás', async () => {
    const pg = await baseNueva();
    try {
      await aplicar(pg, await todasConLa065());
      const llave = 'a'.repeat(64);
      for (const proveedor of ['deepseek', 'elevenlabs', 'anthropic', 'openai', 'gemini']) {
        await pg.query(`INSERT INTO claves_api_proveedores (proveedor, clave_presente, saldo_estado) VALUES ($1, false, 'sin_clave')`, [proveedor]);
        await pg.query(
          `INSERT INTO claves_api_solicitudes (id, proveedor, cifrado, llave_huella, huella) VALUES ($1, $2, 'QUJD', $3, 'ab12')`,
          [randomUUID(), proveedor, llave],
        );
      }
      await assert.rejects(pg.query(`INSERT INTO claves_api_proveedores (proveedor, clave_presente, saldo_estado) VALUES ('mistral', false, 'sin_clave')`), /check constraint/);
      await assert.rejects(
        pg.query(`INSERT INTO claves_api_solicitudes (id, proveedor, cifrado, llave_huella, huella) VALUES ($1, 'mistral', 'QUJD', $2, 'ab12')`, [randomUUID(), llave]),
        /check constraint/,
      );
    } finally {
      await pg.close();
    }
  });
});

//************************************************//
//****  Casos de uso sobre una base            ****//
//************************************************//

let pg: PGlite;
let casos: CasosAgente;
let interno: CasosAgenteInterno;
let cuentaId: string;
let plataformaId: string;
let adminNegocioId: string;
let supervisorId: string;

const plataforma = () => contextoDe(cuentaId, plataformaId, 'admin', 'Plataforma inventada');
const adminNegocio = () => contextoDe(cuentaId, adminNegocioId, 'user', 'Administradora de negocio inventada');

/** Lo que el aplicador habría escrito tras su última corrida (sin claves: solo si están). */
async function clavesPresentes(presentes: Record<string, boolean>): Promise<void> {
  await pg.query(`DELETE FROM claves_api_proveedores`);
  for (const [proveedor, presente] of Object.entries(presentes)) {
    await pg.query(
      `INSERT INTO claves_api_proveedores (proveedor, clave_presente, huella_actual, saldo_estado) VALUES ($1, $2, $3, $4)`,
      [proveedor, presente, presente ? 'zz99' : null, presente ? 'sin_api' : 'sin_clave'],
    );
  }
}

/** Vuelve la operación a «todo del servidor» directamente en la base. */
async function limpiarOperacion(): Promise<void> {
  await pg.query(
    `UPDATE configuracion_agente SET llm_proveedor = NULL, llm_respaldo = NULL, abuso_proteccion = NULL,
       abuso_mensajes_conversacion = NULL, abuso_mensajes_contacto = NULL, abuso_llamadas_conversacion_dia = NULL,
       abuso_llamadas_contacto_dia = NULL, abuso_intentos = NULL, abuso_pausa_min = NULL, agente_cerebro = NULL,
       agente_revisor = NULL, llm_modo = NULL, llm_pausa_min = NULL, llm_modelos = NULL, llm_pesos = NULL, llm_espera_seg = NULL,
       agente_tras_traspaso_responde = NULL, agente_tras_traspaso_senales = NULL,
       llm_autorizados = ARRAY['deepseek', 'anthropic', 'openai', 'gemini'] WHERE cuenta_id = $1`,
    [cuentaId],
  );
}

async function rechazaCon<T extends Error>(promesa: Promise<unknown>, tipo: new (...args: never[]) => T, campo?: string): Promise<T> {
  let atrapado: unknown;
  try {
    await promesa;
  } catch (error) {
    atrapado = error;
  }
  assert.ok(atrapado instanceof tipo, `se esperaba ${tipo.name} y llegó ${String(atrapado)}`);
  if (campo !== undefined) {
    const detalles = (atrapado as unknown as ErrorValidacion).detalles.map(d => d.campo);
    assert.ok(detalles.includes(campo), `${campo} no está en ${JSON.stringify(detalles)}`);
  }
  return atrapado as T;
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await todasConLa065());
  cuentaId = await crearCuenta(pg);
  adminNegocioId = await crearUsuario(pg, cuentaId, 'Administradora de negocio inventada', ['ADMIN']);
  supervisorId = await crearUsuario(pg, cuentaId, 'Supervisora inventada', ['SUPERVISOR']);
  plataformaId = randomUUID();
  await pg.query(
    `INSERT INTO usuarios (id, nombre_completo, email, password_hash, rol, cuenta_id) VALUES ($1, 'Plataforma inventada', $2, 'x', 'admin', NULL)`,
    [plataformaId, `${plataformaId}@prueba.co`],
  );
  const db = baseConTransaccion(pg);
  casos = new CasosAgente(db as never, new Auditor(db as never));
  interno = new CasosAgenteInterno(db as never, cifradorTransparente as never, { hash: (t: string) => `h-${t}` } as never, new Auditor(db as never));
  // La fila de configuración, con un texto de identificación que pasa la validación de siempre: el de
  // `crearCuenta` es demasiado corto para un PATCH completo.
  await casos.obtener(adminNegocio());
  await pg.query(`UPDATE configuracion_agente SET texto_identificacion = 'Soy el asistente virtual inventado del negocio.' WHERE cuenta_id = $1`, [cuentaId]);
});

after(async () => {
  await pg?.close();
});

describe('GET /api/agente-ia: operacion y proveedoresConClave', () => {
  beforeEach(async () => {
    await limpiarOperacion();
    await clavesPresentes({});
  });

  it('sin configurar: todo null y la configuración de siempre intacta', async () => {
    const vista = await casos.obtener(adminNegocio());
    assert.deepEqual(vista.operacion, NULO);
    assert.deepEqual(vista.proveedoresConClave, ['deepseek'], 'DeepSeek siempre cuenta como disponible');
    assert.equal(typeof vista.guardasFijas, 'string');
    assert.equal(vista.configuracion.tono, 'calido');
  });

  it('proveedoresConClave sale de clave_presente, solo con proveedores de modelo y en orden fijo', async () => {
    await clavesPresentes({ gemini: true, anthropic: true, openai: false, elevenlabs: true, deepseek: false });
    const vista = await casos.obtener(adminNegocio());
    assert.deepEqual(vista.proveedoresConClave, ['deepseek', 'anthropic', 'gemini']);
  });
});

describe('PATCH /api/agente-ia: operacion válida', () => {
  beforeEach(async () => {
    await limpiarOperacion();
    await clavesPresentes({ anthropic: true, openai: true, gemini: true });
  });

  it('cada campo se guarda y se lee igual; lo que no viene se conserva y null vuelve al servidor', async () => {
    const completa: OperacionAgente = {
      llmProveedor: 'anthropic',
      llmRespaldo: ['deepseek', 'openai'],
      abuso: {
        proteccion: true,
        mensajesConversacion: 30,
        mensajesContacto: 40,
        llamadasConversacionDia: 150,
        llamadasContactoDia: 200,
        intentos: 3,
        pausaMin: 30,
      },
      cerebro: 'herramientas',
      revisor: 'encendido',
      trasTraspaso: { responde: true, senales: ['escribe', 'asigna'] },
      // La 115.
      llmModo: 'rotar',
      llmPausaMin: 10,
      llmModelos: { anthropic: 'claude-haiku-5-5' },
      llmAutorizados: ['deepseek', 'anthropic', 'openai', 'gemini'],
      // La 181.
      llmPesos: { anthropic: 60, deepseek: 30, openai: 10 },
      llmEsperaSeg: 9,
    };
    const vista = await casos.guardar(plataforma(), { operacion: completa });
    assert.deepEqual(vista.operacion, completa);
    assert.deepEqual((await casos.obtener(plataforma())).operacion, completa);

    // Parcial: solo un límite. El resto queda.
    const parcial = await casos.guardar(adminNegocio(), { operacion: { abuso: { intentos: 5 } } });
    assert.deepEqual(parcial.operacion, { ...completa, abuso: { ...completa.abuso, intentos: 5 } });

    // Límites en los bordes.
    const bordes = { mensajesConversacion: 1, mensajesContacto: 500, llamadasConversacionDia: 2000, llamadasContactoDia: 1, intentos: 20, pausaMin: 1440 };
    assert.deepEqual((await casos.guardar(adminNegocio(), { operacion: { abuso: bordes } })).operacion.abuso, { proteccion: true, ...bordes });

    // Respaldo vacío = null.
    assert.equal((await casos.guardar(plataforma(), { operacion: { llmRespaldo: [] } })).operacion.llmRespaldo, null);

    // Restablecer: todo null.
    const restablecida = await casos.guardar(plataforma(), {
      operacion: { llmProveedor: null, llmRespaldo: null, abuso: { ...NULO.abuso }, cerebro: null, revisor: null, trasTraspaso: null, llmModo: null, llmPausaMin: null, llmModelos: null, llmPesos: null, llmEsperaSeg: null },
    });
    assert.deepEqual(restablecida.operacion, NULO);
  });

  it('cada interruptor y cada proveedor admite todos sus valores', async () => {
    for (const cerebro of ['apagado', 'herramientas', null] as const) {
      assert.equal((await casos.guardar(plataforma(), { operacion: { cerebro } })).operacion.cerebro, cerebro);
    }
    for (const revisor of ['apagado', 'encendido', null] as const) {
      assert.equal((await casos.guardar(plataforma(), { operacion: { revisor } })).operacion.revisor, revisor);
    }
    for (const proteccion of [true, false, null]) {
      assert.equal((await casos.guardar(adminNegocio(), { operacion: { abuso: { proteccion } } })).operacion.abuso.proteccion, proteccion);
    }
    for (const llmProveedor of ['deepseek', 'anthropic', 'openai', 'gemini', null] as const) {
      assert.equal((await casos.guardar(plataforma(), { operacion: { llmProveedor } })).operacion.llmProveedor, llmProveedor);
    }
  });

  it('el cuerpo de siempre sin operacion sigue funcionando y no toca la operación', async () => {
    await casos.guardar(plataforma(), { operacion: { llmProveedor: 'openai', abuso: { pausaMin: 45 } } });
    const vista = await casos.obtener(adminNegocio());
    const cuerpo = { ...vista.configuracion, tono: 'formal' };
    const guardada = await casos.guardar(adminNegocio(), cuerpo);
    assert.equal(guardada.configuracion.tono, 'formal');
    assert.equal(guardada.operacion.llmProveedor, 'openai');
    assert.equal(guardada.operacion.abuso.pausaMin, 45);

    // Los dos a la vez.
    const ambos = await casos.guardar(adminNegocio(), { ...vista.configuracion, tono: 'cercano', operacion: { abuso: { pausaMin: 60 } } });
    assert.equal(ambos.configuracion.tono, 'cercano');
    assert.equal(ambos.operacion.abuso.pausaMin, 60);
  });
});

describe('PATCH /api/agente-ia: operacion inválida (mensaje claro por campo, nada se guarda)', () => {
  beforeEach(async () => {
    await limpiarOperacion();
    await clavesPresentes({ anthropic: true, openai: true, gemini: true });
  });

  const casosInvalidos: [string, unknown, string][] = [
    ['operacion no es objeto', 'anthropic', 'operacion'],
    ['operacion null', null, 'operacion'],
    ['proveedor desconocido', { llmProveedor: 'mistral' }, 'operacion.llmProveedor'],
    ['proveedor con mayúsculas', { llmProveedor: 'DeepSeek' }, 'operacion.llmProveedor'],
    ['respaldo no es lista', { llmRespaldo: 'openai' }, 'operacion.llmRespaldo'],
    ['respaldo con desconocido', { llmRespaldo: ['openai', 'mistral'] }, 'operacion.llmRespaldo'],
    ['respaldo con repetidos', { llmRespaldo: ['openai', 'openai'] }, 'operacion.llmRespaldo'],
    ['respaldo con más de 3 (la base admite 3)', { llmRespaldo: ['deepseek', 'anthropic', 'openai', 'gemini'] }, 'operacion.llmRespaldo'],
    ['respaldo con el principal', { llmProveedor: 'gemini', llmRespaldo: ['openai', 'gemini'] }, 'operacion.llmRespaldo'],
    ['abuso no es objeto', { abuso: 5 }, 'operacion.abuso'],
    ['protección no booleana', { abuso: { proteccion: 'si' } }, 'operacion.abuso.proteccion'],
    ['cerebro desconocido', { cerebro: 'encendido' }, 'operacion.cerebro'],
    ['revisor desconocido', { revisor: 'herramientas' }, 'operacion.revisor'],
  ];
  const rangos: [string, number, number][] = [
    ['mensajesConversacion', 1, 500],
    ['mensajesContacto', 1, 500],
    ['llamadasConversacionDia', 1, 2000],
    ['llamadasContactoDia', 1, 2000],
    ['intentos', 1, 20],
    ['pausaMin', 1, 1440],
  ];
  for (const [limite, min, max] of rangos) {
    for (const valor of [min - 1, max + 1, 2.5, '30', true]) {
      casosInvalidos.push([`${limite} = ${JSON.stringify(valor)}`, { abuso: { [limite]: valor } }, `operacion.abuso.${limite}`]);
    }
  }

  for (const [nombre, operacion, campo] of casosInvalidos) {
    it(`${nombre} → validación en ${campo}`, async () => {
      const antes = await casos.obtener(plataforma());
      const error = await rechazaCon(casos.guardar(plataforma(), { operacion }), ErrorValidacion, campo);
      assert.ok(error.detalles.every(d => d.mensaje.length > 10), 'cada detalle dice qué hacer');
      assert.deepEqual((await casos.obtener(plataforma())).operacion, antes.operacion, 'no se guardó nada');
    });
  }

  it('cambiar solo el principal a uno que ya está en el respaldo también es error', async () => {
    await casos.guardar(plataforma(), { operacion: { llmRespaldo: ['openai'] } });
    await rechazaCon(casos.guardar(plataforma(), { operacion: { llmProveedor: 'openai' } }), ErrorValidacion, 'operacion.llmRespaldo');
  });

  it('junta todos los errores en una sola respuesta', async () => {
    const error = await rechazaCon(
      casos.guardar(plataforma(), { operacion: { llmProveedor: 'x', cerebro: 'x', abuso: { intentos: 0, pausaMin: 0 } } }),
      ErrorValidacion,
    );
    assert.deepEqual(error.detalles.map(d => d.campo).sort(), [
      'operacion.abuso.intentos',
      'operacion.abuso.pausaMin',
      'operacion.cerebro',
      'operacion.llmProveedor',
    ]);
  });
});

describe('PATCH /api/agente-ia: permiso de plataforma', () => {
  beforeEach(async () => {
    await limpiarOperacion();
    await clavesPresentes({ anthropic: true, openai: true });
  });

  // Los servicios del modelo (principal, respaldo, reparto) son del negocio; el modo de redacción, el revisor y lo de
  // tras el traspaso, solo de la plataforma.
  for (const [campo, valor] of [
    ['cerebro', 'herramientas'],
    ['revisor', 'encendido'],
  ] as const) {
    it(`un rol de negocio (ADMIN o SUPERVISOR) no cambia ${campo}`, async () => {
      for (const contexto of [adminNegocio(), contextoDe(cuentaId, supervisorId, 'user', 'Supervisora inventada')]) {
        await rechazaCon(casos.guardar(contexto, { operacion: { [campo]: valor } }), ErrorProhibido);
      }
      assert.deepEqual((await casos.obtener(plataforma())).operacion, NULO, 'no se guardó nada');
      // Tampoco colado junto a un límite permitido: no se guarda nada a medias.
      await rechazaCon(casos.guardar(adminNegocio(), { operacion: { [campo]: valor, abuso: { intentos: 4 } } }), ErrorProhibido);
      assert.deepEqual((await casos.obtener(plataforma())).operacion, NULO);
    });
  }

  it('un rol de negocio (ADMIN o SUPERVISOR) sí elige el principal y el respaldo', async () => {
    for (const contexto of [adminNegocio(), contextoDe(cuentaId, supervisorId, 'user', 'Supervisora inventada')]) {
      const vista = await casos.guardar(contexto, { operacion: { llmProveedor: 'anthropic', llmRespaldo: ['openai'] } });
      assert.equal(vista.operacion.llmProveedor, 'anthropic');
      assert.deepEqual(vista.operacion.llmRespaldo, ['openai']);
      await limpiarOperacion();
    }
  });

  it('un rol de negocio sí cambia los límites de abuso (solo { operacion: { abuso } }) sin tocar lo de la plataforma', async () => {
    await casos.guardar(plataforma(), { operacion: { llmProveedor: 'anthropic', llmRespaldo: ['deepseek'], cerebro: 'herramientas', revisor: 'apagado' } });
    const vista = await casos.guardar(adminNegocio(), { operacion: { abuso: { proteccion: true, mensajesConversacion: 25, pausaMin: null } } });
    assert.equal(vista.operacion.abuso.mensajesConversacion, 25);
    assert.equal(vista.operacion.abuso.proteccion, true);
    assert.equal(vista.operacion.abuso.pausaMin, null);
    assert.equal(vista.operacion.llmProveedor, 'anthropic');
    assert.deepEqual(vista.operacion.llmRespaldo, ['deepseek']);
    assert.equal(vista.operacion.cerebro, 'herramientas');
    assert.equal(vista.operacion.revisor, 'apagado');
    // Una clave de plataforma presente da 403 aunque traiga el mismo valor o null.
    const actual = vista.operacion;
    await rechazaCon(casos.guardar(adminNegocio(), { operacion: { ...actual, abuso: { intentos: 4 } } }), ErrorProhibido);
    await rechazaCon(casos.guardar(adminNegocio(), { operacion: { cerebro: null } }), ErrorProhibido);
    await limpiarOperacion();
    await rechazaCon(casos.guardar(adminNegocio(), { operacion: { revisor: null } }), ErrorProhibido, undefined);
  });

  it('un rol de negocio con una clave de plataforma inválida recibe 403, no la validación', async () => {
    await rechazaCon(casos.guardar(adminNegocio(), { operacion: { revisor: 'mistral' } }), ErrorProhibido);
  });

  it('owner también es perfil de plataforma', async () => {
    const owner = contextoDe(cuentaId, plataformaId, 'owner', 'Plataforma inventada');
    assert.equal((await casos.guardar(owner, { operacion: { revisor: 'encendido' } })).operacion.revisor, 'encendido');
  });
});

describe('PATCH /api/agente-ia: no se elige un proveedor sin clave', () => {
  beforeEach(async () => {
    await limpiarOperacion();
    await clavesPresentes({ anthropic: true, openai: false });
  });

  it('principal o respaldo sin clave → validación; DeepSeek siempre se puede', async () => {
    await rechazaCon(casos.guardar(plataforma(), { operacion: { llmProveedor: 'openai' } }), ErrorValidacion, 'operacion.llmProveedor');
    await rechazaCon(casos.guardar(plataforma(), { operacion: { llmProveedor: 'gemini' } }), ErrorValidacion, 'operacion.llmProveedor');
    await rechazaCon(casos.guardar(plataforma(), { operacion: { llmRespaldo: ['anthropic', 'gemini'] } }), ErrorValidacion, 'operacion.llmRespaldo');
    assert.deepEqual((await casos.obtener(plataforma())).operacion, NULO);

    await clavesPresentes({});
    const vista = await casos.guardar(plataforma(), { operacion: { llmProveedor: 'deepseek' } });
    assert.equal(vista.operacion.llmProveedor, 'deepseek');
  });

  it('si la clave se retira después, se puede seguir guardando lo demás y quitar o reordenar el respaldo', async () => {
    await clavesPresentes({ anthropic: true, openai: true, gemini: true });
    await casos.guardar(plataforma(), { operacion: { llmProveedor: 'anthropic', llmRespaldo: ['openai', 'gemini'] } });
    await clavesPresentes({});
    assert.equal((await casos.guardar(adminNegocio(), { operacion: { abuso: { intentos: 2 } } })).operacion.abuso.intentos, 2);
    assert.deepEqual((await casos.guardar(plataforma(), { operacion: { llmRespaldo: ['gemini', 'openai'] } })).operacion.llmRespaldo, ['gemini', 'openai']);
    assert.deepEqual((await casos.guardar(plataforma(), { operacion: { llmRespaldo: ['gemini'] } })).operacion.llmRespaldo, ['gemini']);
    // Pero no volver a añadir uno sin clave.
    await rechazaCon(casos.guardar(plataforma(), { operacion: { llmRespaldo: ['gemini', 'openai'] } }), ErrorValidacion, 'operacion.llmRespaldo');
  });
});

describe('auditoría e historial', () => {
  beforeEach(async () => {
    await limpiarOperacion();
    await clavesPresentes({ anthropic: true });
  });

  it('registra quién cambió cada campo, con el valor anterior y el nuevo', async () => {
    await casos.guardar(plataforma(), { operacion: { abuso: { intentos: 3 } } });
    const ctx = plataforma();
    await casos.guardar(ctx, { operacion: { llmProveedor: 'anthropic', cerebro: 'herramientas', abuso: { intentos: 7 } } });

    const auditoria = await pg.query<{ actor_id: string; accion: string; antes: any; despues: any }>(
      `SELECT actor_id, accion, antes, despues FROM auditoria WHERE solicitud_id = $1`,
      [ctx.solicitudId],
    );
    assert.equal(auditoria.rows.length, 1);
    const fila = auditoria.rows[0]!;
    assert.equal(fila.accion, 'agente_configurado');
    assert.equal(fila.actor_id, plataformaId);
    assert.deepEqual(fila.antes.campos, { 'operacion.llmProveedor': null, 'operacion.abuso.intentos': 3, 'operacion.cerebro': null });
    assert.deepEqual(fila.despues.campos, { 'operacion.llmProveedor': 'anthropic', 'operacion.abuso.intentos': 7, 'operacion.cerebro': 'herramientas' });

    const { items } = await casos.historial(adminNegocio());
    const ultimo = items[0]!;
    assert.equal(ultimo.cambiadoPor, 'Plataforma inventada');
    assert.deepEqual(ultimo.cambios, [
      { campo: 'operacion.llmProveedor', antes: null, despues: 'anthropic' },
      { campo: 'operacion.abuso.intentos', antes: 3, despues: 7 },
      { campo: 'operacion.cerebro', antes: null, despues: 'herramientas' },
    ]);
    assert.equal(typeof ultimo.tono, 'string', 'el historial conserva sus campos de siempre');
  });

  it('también los campos de siempre (tono) y quién fue, si es un rol de negocio', async () => {
    const vista = await casos.obtener(adminNegocio());
    const ctx = adminNegocio();
    const tonoNuevo = vista.configuracion.tono === 'formal' ? 'cercano' : 'formal';
    await casos.guardar(ctx, { ...vista.configuracion, tono: tonoNuevo });
    const { items } = await casos.historial(adminNegocio());
    assert.equal(items[0]!.cambiadoPor, 'Administradora de negocio inventada');
    assert.deepEqual(items[0]!.cambios, [{ campo: 'tono', antes: vista.configuracion.tono, despues: tonoNuevo }]);
    const auditoria = await pg.query<{ actor_id: string; despues: any }>(`SELECT actor_id, despues FROM auditoria WHERE solicitud_id = $1`, [ctx.solicitudId]);
    assert.equal(auditoria.rows[0]!.actor_id, adminNegocioId);
    assert.deepEqual(auditoria.rows[0]!.despues.campos, { tono: tonoNuevo });
  });

  it('un intento rechazado no deja auditoría ni versión', async () => {
    const antes = (await casos.historial(plataforma())).items.length;
    const ctx = adminNegocio();
    await rechazaCon(casos.guardar(ctx, { operacion: { revisor: 'encendido' } }), ErrorProhibido);
    assert.equal((await casos.historial(plataforma())).items.length, antes);
    const auditoria = await pg.query(`SELECT 1 FROM auditoria WHERE solicitud_id = $1`, [ctx.solicitudId]);
    assert.equal(auditoria.rows.length, 0);
  });
});

describe('POST /api/interno/agente/contexto: bloque operacion', () => {
  beforeEach(async () => {
    await limpiarOperacion();
    await clavesPresentes({ anthropic: true, openai: true });
  });

  const pedir = () => interno.contexto({ telefono: '+573001110065', chatwootContactoId: '6500', nombre: 'Prueba [EJEMPLO]', chatwootConversacionId: '6501' });

  it('sin configurar: operacion completa con null en cada campo (ninguno se omite)', async () => {
    const respuesta = await pedir();
    // : `operacion` es idéntico al de  y `actualizadoEn` va al lado, en la raíz.
    assert.deepEqual(respuesta.operacion, NULO);
    assert.match(String(respuesta.actualizadoEn), /^\d{4}-\d{2}-\d{2}T/);
    const json = JSON.parse(JSON.stringify(respuesta));
    assert.deepEqual(Object.keys(json.operacion).sort(), ['abuso', 'cerebro', 'llmAutorizados', 'llmEsperaSeg', 'llmModelos', 'llmModo', 'llmPausaMin', 'llmPesos', 'llmProveedor', 'llmRespaldo', 'revisor', 'trasTraspaso']);
    // MODULO-IA : la marca de la configuración publicada va en la raíz (versión 0 si nunca se publicó).
    assert.deepEqual({ ...json.ia, huella: undefined }, { version: 0, actualizadoEn: null, huella: undefined });
    // con la huella de lo que el agente lee de la agenda (margen, caducidad, horario, festivos del negocio).
    assert.match(String(json.ia.huella), /^[0-9a-f]{16}$/);
    assert.ok('actualizadoEn' in json, 'falta actualizadoEn en la raíz');
    assert.deepEqual(Object.keys(json.operacion.abuso).sort(), [
      'intentos',
      'llamadasContactoDia',
      'llamadasConversacionDia',
      'mensajesContacto',
      'mensajesConversacion',
      'pausaMin',
      'proteccion',
    ]);
    // Lo de siempre sigue ahí.
    for (const campo of ['cuentaId', 'persona', 'recurrente', 'ajustes', 'servicios', 'referente', 'pausa']) {
      assert.ok(campo in json, `falta ${campo}`);
    }
  });

  it('configurada: los valores del panel, respaldo vacío como null, sin claves', async () => {
    await casos.guardar(plataforma(), {
      operacion: { llmProveedor: 'openai', llmRespaldo: ['anthropic', 'deepseek'], cerebro: 'apagado', revisor: 'encendido', abuso: { proteccion: true, pausaMin: 90 } },
    });
    const respuesta = await pedir();
    assert.deepEqual(respuesta.operacion.llmRespaldo, ['anthropic', 'deepseek']);
    assert.equal(respuesta.operacion.llmProveedor, 'openai');
    assert.equal(respuesta.operacion.cerebro, 'apagado');
    assert.equal(respuesta.operacion.revisor, 'encendido');
    assert.deepEqual(respuesta.operacion.abuso, { ...NULO.abuso, proteccion: true, pausaMin: 90 });
    const fila = await pg.query<{ actualizado_en: Date }>(`SELECT actualizado_en FROM configuracion_agente WHERE cuenta_id = $1`, [cuentaId]);
    assert.equal(respuesta.actualizadoEn, fila.rows[0]!.actualizado_en.toISOString());

    await casos.guardar(plataforma(), { operacion: { llmRespaldo: [] } });
    assert.equal((await pedir()).operacion.llmRespaldo, null);

    const texto = JSON.stringify((await pedir()).operacion);
    assert.doesNotMatch(texto, /sk-|clave|huella|zz99|telefono|nombre/i);
  });

  it('sin fila de configuración: todo null y actualizadoEn null', async () => {
    const otra = await baseNueva();
    try {
      await aplicar(otra, await todasConLa065());
      await crearCuenta(otra);
      const db = baseConTransaccion(otra);
      const solo = new CasosAgenteInterno(db as never, cifradorTransparente as never, { hash: (t: string) => `h-${t}` } as never, new Auditor(db as never));
      const respuesta = await solo.contexto({ telefono: '+573001110066', chatwootConversacionId: '6502' });
      // Sin fila, lo de la 115: DeepSeek es el único autorizado.
      assert.deepEqual(respuesta.operacion, { ...NULO, llmAutorizados: ['deepseek'] });
      assert.equal(respuesta.actualizadoEn, null);
    } finally {
      await otra.close();
    }
  });
});

//************************************************//
//****  Por HTTP, con la guardia real          ****//
//************************************************//

describe('PATCH /api/agente-ia por HTTP: permisos y códigos', () => {
  let app: INestApplication;
  let url: string;

  before(async () => {
    const db = baseConTransaccion(pg);
    const roles = new Map<string, string>([
      [plataformaId, 'admin'],
      [adminNegocioId, 'user'],
      [supervisorId, 'user'],
    ]);
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token, rol: roles.get(token) ?? 'user' }) } as never, comoBaseDatos(pg) as never);
    // Bajo tsx no se emiten los tipos de los constructores (ver agenda-ia-http.test.ts).
    Reflect.defineMetadata('design:paramtypes', [CasosAgente], ControladorAgente);
    @Module({
      controllers: [ControladorAgente],
      providers: [{ provide: CasosAgente, useValue: new CasosAgente(db as never, new Auditor(db as never)) }, { provide: APP_GUARD, useValue: guardia }],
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
  });

  beforeEach(async () => {
    await limpiarOperacion();
    await clavesPresentes({ anthropic: true });
  });

  async function pedir(metodo: 'GET' | 'PATCH', usuario: string, cuerpo?: unknown) {
    const cabeceras: Record<string, string> = { 'Content-Type': 'application/json', Authorization: `Bearer ${usuario}` };
    if (usuario === plataformaId) cabeceras['x-cuenta-id'] = cuentaId;
    const r = await fetch(`${url}/api/agente-ia`, { method: metodo, headers: cabeceras, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
    const texto = await r.text();
    return { estado: r.status, json: (texto ? JSON.parse(texto) : {}) as any };
  }

  it('GET trae operacion y proveedoresConClave', async () => {
    const r = await pedir('GET', supervisorId);
    assert.equal(r.estado, 200);
    assert.deepEqual(r.json.operacion, NULO);
    assert.deepEqual(r.json.proveedoresConClave, ['deepseek', 'anthropic']);
  });

  it('SUPERVISOR (ia:gestionar) cambia los límites y el proveedor, pero no el modo de redacción; la plataforma sí', async () => {
    const soloAbuso = await pedir('PATCH', supervisorId, { operacion: { abuso: { mensajesContacto: 41 } } });
    assert.equal(soloAbuso.estado, 200);
    // La respuesta del PATCH es la misma vista que el GET.
    assert.deepEqual(Object.keys(soloAbuso.json).sort(), ['configuracion', 'guardasFijas', 'operacion', 'proveedoresConClave', 'proveedoresModelo']);
    assert.deepEqual(soloAbuso.json, (await pedir('GET', supervisorId)).json);
    assert.equal((await pedir('PATCH', supervisorId, { operacion: { revisor: null } })).estado, 403);
    assert.equal((await pedir('PATCH', supervisorId, { operacion: { llmProveedor: 'anthropic' } })).estado, 200);
    const prohibido = await pedir('PATCH', supervisorId, { operacion: { cerebro: 'apagado' } });
    assert.equal(prohibido.estado, 403);
    assert.equal(prohibido.json.codigo, 'prohibido');
    assert.equal((await pedir('PATCH', adminNegocioId, { operacion: { cerebro: 'herramientas' } })).estado, 403);
    const ok = await pedir('PATCH', plataformaId, { operacion: { llmProveedor: 'anthropic', cerebro: 'herramientas' } });
    assert.equal(ok.estado, 200);
    assert.equal(ok.json.operacion.llmProveedor, 'anthropic');
    assert.equal(ok.json.operacion.abuso.mensajesContacto, 41);
  });

  it('un valor fuera de regla o un proveedor sin clave da error de validación con el campo', async () => {
    const fuera = await pedir('PATCH', supervisorId, { operacion: { abuso: { pausaMin: 0 } } });
    assert.equal(fuera.estado, 422);
    assert.match(JSON.stringify(fuera.json), /operacion\.abuso\.pausaMin/);
    const sinClave = await pedir('PATCH', plataformaId, { operacion: { llmProveedor: 'gemini' } });
    assert.equal(sinClave.estado, 422);
    assert.match(JSON.stringify(sinClave.json), /no tiene clave/);
  });
});
