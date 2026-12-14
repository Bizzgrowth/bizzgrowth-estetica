import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { CATALOGO_MODELOS, modelosOfrecidos, proveedorConHerramientas, type ModeloCatalogo } from '../src/modulos/agente/catalogo-modelos';
import { CasosAgente, sinNoAutorizados, type OperacionAgente, type ProveedorLlm } from '../src/modulos/agente/casos-agente';
import { CasosAgenteInterno } from '../src/modulos/interno/casos-agente-interno';
import { resumenModelo, sondaAgente, sondaPasarela, type DependenciasSondas } from '../src/modulos/supervision/sondas-integraciones';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

// 2.15 /: estas pruebas usan los cinco proveedores; en producción la lista de la configuración (CRM_PROVEEDORES_PERMITIDOS)
// es por defecto DeepSeek y ElevenLabs (lo prueba proveedores-listaPermitida.test.ts).
process.env['CRM_PROVEEDORES_PERMITIDOS'] = 'deepseek,elevenlabs,anthropic,openai,gemini';

/**
 * el modelo del agente en caliente desde el CRM, con respaldo y rotación.
 *  · la 115: columnas, siembra de los autorizados (DeepSeek y lo ya elegido) y sus CHECK;
 *  · el negocio (permiso del módulo IA) cambia autorización (dentro de la configuración), modo, pausa, modelo, porcentajes y espera;
 *  · solo se elige un proveedor con clave, autorizado y con herramientas; un modelo, solo del catálogo;
 *  · quitar la autorización lo saca de la lista en el mismo guardado; cada cambio queda en la auditoría con quién;
 *  · el agente recibe todo en `POST /api/interno/agente/contexto`;
 *  · Supervisión › Conexiones: el resumen del modelo en palabras del negocio.
 * Todo sobre PostgreSQL de verdad (PGlite). Datos inventados; ninguna clave.
 */

let pg: PGlite;
let casos: CasosAgente;
let interno: CasosAgenteInterno;
let cuentaId: string;
let plataformaId: string;
let adminNegocioId: string;

const plataforma = () => contextoDe(cuentaId, plataformaId, 'admin', 'Plataforma inventada');
const adminNegocio = () => contextoDe(cuentaId, adminNegocioId, 'user', 'Administradora de negocio inventada');

async function clavesPresentes(presentes: Partial<Record<ProveedorLlm, boolean>>): Promise<void> {
  await pg.query(`DELETE FROM claves_api_proveedores`);
  for (const [proveedor, presente] of Object.entries(presentes)) {
    await pg.query(`INSERT INTO claves_api_proveedores (proveedor, clave_presente, saldo_estado) VALUES ($1, $2, 'sin_api')`, [proveedor, presente]);
  }
}

async function reiniciar(): Promise<void> {
  await pg.query(
    `UPDATE configuracion_agente SET llm_proveedor = NULL, llm_respaldo = NULL, llm_modo = NULL, llm_pausa_min = NULL,
       llm_modelos = NULL, llm_autorizados = ARRAY['deepseek'] WHERE cuenta_id = $1`,
    [cuentaId],
  );
}

async function error<T extends Error>(promesa: Promise<unknown>, tipo: new (...a: never[]) => T): Promise<T> {
  try {
    await promesa;
  } catch (e) {
    assert.ok(e instanceof tipo, `se esperaba ${tipo.name} y llegó ${String(e)}`);
    return e as T;
  }
  assert.fail(`se esperaba ${tipo.name}`);
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  adminNegocioId = await crearUsuario(pg, cuentaId, 'Administradora de negocio inventada', ['ADMIN']);
  plataformaId = randomUUID();
  await pg.query(`INSERT INTO usuarios (id, nombre_completo, email, password_hash, rol, cuenta_id) VALUES ($1, 'Plataforma inventada', $2, 'x', 'admin', NULL)`, [
    plataformaId,
    `${plataformaId}@prueba.co`,
  ]);
  const db = baseConTransaccion(pg);
  casos = new CasosAgente(db as never, new Auditor(db as never));
  interno = new CasosAgenteInterno(db as never, cifradorTransparente as never, { hash: (t: string) => `h-${t}` } as never, new Auditor(db as never));
  await casos.obtener(adminNegocio());
});

after(async () => {
  await pg?.close();
});

//************************************************//
//****  La migración 115                       ****//
//************************************************//

describe('115 · autorizados, modo, pausa y modelos', () => {

});

//************************************************//
//****  Configuración desde el panel           ****//
//************************************************//

describe('Modelo y protección: autorización, modo, pausa y modelo', () => {
  beforeEach(async () => {
    await reiniciar();
    await clavesPresentes({ deepseek: true, anthropic: true, openai: true, gemini: false });
  });

  it('la lista solo ofrece proveedores con clave Y autorizados; cada uno con sus modelos (solo con herramientas)', async () => {
    const vista = await casos.obtener(plataforma());
    const porId = Object.fromEntries(vista.proveedoresModelo.map(p => [p.id, p]));
    assert.deepEqual(
      vista.proveedoresModelo.map(p => [p.id, p.conClave, p.autorizado, p.disponible]),
      [
        ['deepseek', true, true, true],
        ['anthropic', true, false, false],
        ['openai', true, false, false],
        ['gemini', false, false, false],
      ],
    );
    assert.deepEqual(porId['anthropic']!.modelos, [{ id: 'claude-haiku-5-5', nombre: 'Claude Haiku 5.5' }]);
    assert.ok(vista.proveedoresModelo.every(p => p.herramientas));
  });

  it('un proveedor con clave pero sin autorizar no se puede elegir; autorizado, sí', async () => {
    const e = await error(casos.guardar(plataforma(), { operacion: { llmRespaldo: ['anthropic'] } }), ErrorValidacion);
    assert.match(JSON.stringify(e.detalles), /no está marcado como autorizado por el negocio\./);
    const vista = await casos.guardar(plataforma(), { operacion: { llmAutorizados: ['deepseek', 'anthropic'], llmRespaldo: ['anthropic'], llmModo: 'rotar', llmPausaMin: 10 } });
    assert.deepEqual(vista.operacion.llmRespaldo, ['anthropic']);
    assert.equal(vista.operacion.llmModo, 'rotar');
    assert.equal(vista.operacion.llmPausaMin, 10);
    assert.equal(vista.proveedoresModelo.find(p => p.id === 'anthropic')!.disponible, true);
    // Autorizado pero sin clave: tampoco.
    const sinClave = await error(casos.guardar(plataforma(), { operacion: { llmAutorizados: ['deepseek', 'anthropic', 'gemini'], llmProveedor: 'gemini' } }), ErrorValidacion);
    assert.match(JSON.stringify(sinClave.detalles), /gemini no tiene clave en el servidor/);
  });

  it('el modelo de cada proveedor sale del catálogo; otro se rechaza y nada se guarda', async () => {
    await casos.guardar(plataforma(), { operacion: { llmAutorizados: ['deepseek', 'anthropic'], llmModelos: { anthropic: 'claude-haiku-5-5' } } });
    const e = await error(casos.guardar(plataforma(), { operacion: { llmModelos: { anthropic: 'claude-inventado-9' } } }), ErrorValidacion);
    assert.equal(e.detalles[0]?.campo, 'operacion.llmModelos.anthropic');
    assert.deepEqual((await casos.obtener(plataforma())).operacion.llmModelos, { anthropic: 'claude-haiku-5-5' });
    assert.equal((await casos.guardar(plataforma(), { operacion: { llmModelos: null } })).operacion.llmModelos, null);
  });

  it('rangos y valores: modo, pausa y autorizados raros dan un error por campo', async () => {
    const e = await error(casos.guardar(plataforma(), { operacion: { llmModo: 'azar', llmPausaMin: 0, llmAutorizados: ['mistral'] } }), ErrorValidacion);
    assert.deepEqual(e.detalles.map(d => d.campo).sort(), ['operacion.llmAutorizados', 'operacion.llmModo', 'operacion.llmPausaMin']);
  });

  it('quitar la autorización lo saca de la lista en el mismo guardado (sube el siguiente autorizado)', async () => {
    await casos.guardar(plataforma(), { operacion: { llmAutorizados: ['deepseek', 'anthropic', 'openai'], llmProveedor: 'anthropic', llmRespaldo: ['openai', 'deepseek'] } });
    const vista = await casos.guardar(plataforma(), { operacion: { llmAutorizados: ['deepseek', 'openai'] } });
    assert.equal(vista.operacion.llmProveedor, 'openai');
    assert.deepEqual(vista.operacion.llmRespaldo, ['deepseek']);
    // Sin ningún proveedor la IA no puede responder: la lista vacía se rechaza (para detenerla está el apagado de la IA).
    const e = await error(casos.guardar(plataforma(), { operacion: { llmAutorizados: [] } }), ErrorValidacion);
    assert.deepEqual(e.detalles.map(d => d.campo), ['operacion.llmAutorizados']);
  });

  it('el negocio lo maneja sola: el ADMIN del negocio cambia autorizados, modo, pausa, porcentajes y espera', async () => {
    const vista = await casos.guardar(adminNegocio(), {
      operacion: { llmAutorizados: ['deepseek', 'openai'], llmRespaldo: ['openai'], llmModo: 'porcentaje', llmPausaMin: 9, llmPesos: { deepseek: 70, openai: 30 }, llmEsperaSeg: 10 },
    });
    const op = vista.operacion;
    assert.deepEqual([op.llmAutorizados, op.llmRespaldo, op.llmModo, op.llmPausaMin, op.llmPesos, op.llmEsperaSeg], [['deepseek', 'openai'], ['openai'], 'porcentaje', 9, { deepseek: 70, openai: 30 }, 10]);
    // El modo de redacción sigue siendo solo de la plataforma.
    await error(casos.guardar(adminNegocio(), { operacion: { cerebro: 'herramientas' } }), ErrorProhibido);
    await casos.guardar(plataforma(), { operacion: { llmAutorizados: ['deepseek'], llmModo: null, llmPausaMin: null, llmPesos: null, llmEsperaSeg: null } });
  });

  it('porcentajes y espera: fuera de rango o todos en 0 dan un error por campo y no se guarda nada', async () => {
    const e = await error(
      casos.guardar(plataforma(), { operacion: { llmModo: 'porcentaje', llmPesos: { deepseek: 120, mistral: 5 }, llmEsperaSeg: 30 } }),
      ErrorValidacion,
    );
    assert.deepEqual(e.detalles.map(d => d.campo).sort(), ['operacion.llmEsperaSeg', 'operacion.llmPesos', 'operacion.llmPesos.deepseek']);
    const ceros = await error(casos.guardar(plataforma(), { operacion: { llmPesos: { deepseek: 0, openai: 0 } } }), ErrorValidacion);
    assert.match(ceros.detalles[0]?.mensaje ?? '', /más de 0 %/);
    const op = (await casos.obtener(plataforma())).operacion;
    assert.deepEqual([op.llmModo, op.llmPesos, op.llmEsperaSeg], [null, null, null]);
    // La base también lo impide (CHECK de la 181).
    await assert.rejects(pg.query(`UPDATE configuracion_agente SET llm_espera_seg = 60 WHERE cuenta_id = $1`, [cuentaId]));
    await assert.rejects(pg.query(`UPDATE configuracion_agente SET llm_modo = 'azar' WHERE cuenta_id = $1`, [cuentaId]));
  });

  it('cada cambio queda en la auditoría con quién lo hizo (y en el historial del agente)', async () => {
    const ctx = plataforma();
    await casos.guardar(ctx, { operacion: { llmAutorizados: ['deepseek', 'openai'], llmModo: 'rotar', llmPausaMin: 15, llmRespaldo: ['openai'] } });
    const fila = (await pg.query<{ actor_id: string; accion: string; antes: any; despues: any; ocurrido_en: Date }>(`SELECT * FROM auditoria WHERE solicitud_id = $1`, [ctx.solicitudId])).rows[0]!;
    assert.equal(fila.accion, 'agente_configurado');
    assert.equal(fila.actor_id, plataformaId);
    assert.ok(fila.ocurrido_en, 'con su fecha y hora');
    assert.deepEqual(fila.antes.campos, { 'operacion.llmRespaldo': null, 'operacion.llmModo': null, 'operacion.llmPausaMin': null, 'operacion.llmAutorizados': ['deepseek'] });
    assert.deepEqual(fila.despues.campos, { 'operacion.llmRespaldo': ['openai'], 'operacion.llmModo': 'rotar', 'operacion.llmPausaMin': 15, 'operacion.llmAutorizados': ['deepseek', 'openai'] });
    const ultimo = (await casos.historial(adminNegocio())).items[0]!;
    assert.equal(ultimo.cambiadoPor, 'Plataforma inventada');
  });

  it('el agente recibe la lista, el modo, la pausa, los modelos y los autorizados en el contexto de cada turno', async () => {
    await casos.guardar(plataforma(), { operacion: { llmAutorizados: ['deepseek', 'anthropic'], llmProveedor: 'anthropic', llmRespaldo: ['deepseek'], llmModo: 'rotar', llmPausaMin: 7, llmModelos: { anthropic: 'claude-haiku-5-5' } } });
    const r = await interno.contexto({ telefono: '+573001110077', chatwootConversacionId: '7701' });
    const op = r.operacion as OperacionAgente;
    assert.deepEqual(
      [op.llmProveedor, op.llmRespaldo, op.llmModo, op.llmPausaMin, op.llmModelos, op.llmAutorizados],
      ['anthropic', ['deepseek'], 'rotar', 7, { anthropic: 'claude-haiku-5-5' }, ['deepseek', 'anthropic']],
    );
    assert.doesNotMatch(JSON.stringify(op), /sk-|api_key|clave/i);
  });
});

describe('Catálogo de modelos y regla pura de autorización', () => {
  it('un modelo sin herramientas no se ofrece, y un proveedor sin ninguno con herramientas no está disponible', () => {
    const catalogo = { ...CATALOGO_MODELOS, gemini: [{ id: 'x-sin-herramientas', nombre: 'X', herramientas: false, fuente: 'prueba' } as ModeloCatalogo] };
    assert.deepEqual(modelosOfrecidos('gemini', catalogo), []);
    assert.equal(proveedorConHerramientas('gemini', catalogo), false);
    assert.ok((Object.keys(CATALOGO_MODELOS) as ProveedorLlm[]).every(p => proveedorConHerramientas(p)), 'hoy los cuatro tienen uno');
  });

  it('sinNoAutorizados: sin autorizados no queda nadie; con uno del respaldo, sube', () => {
    const base = { llmProveedor: 'openai', llmRespaldo: ['gemini', 'deepseek'], llmAutorizados: ['deepseek'] } as unknown as OperacionAgente;
    const r = sinNoAutorizados(base);
    assert.equal(r.llmProveedor, 'deepseek');
    assert.equal(r.llmRespaldo, null);
  });
});

//************************************************//
//****  Supervisión › Conexiones               ****//
//************************************************//

describe('Supervisión › Conexiones: el resumen del modelo de IA', () => {
  const salud = (modelo: Record<string, unknown>) => ({ estado: 'ok', modelo });

  it('en uso, último que respondió y lo de 24 h, con los nombres de los proveedores y un aviso claro', () => {
    const r = resumenModelo(
      salud({
        enUso: 'anthropic',
        modo: 'orden',
        lista: ['deepseek', 'anthropic'],
        ultimo: { proveedor: 'anthropic', en: '2026-11-21T15:00:00.000Z' },
        enPausa: [{ proveedor: 'deepseek', motivo: 'saldo', hasta: '2026-11-21T15:05:00.000Z' }],
        ultimas24h: { respaldos: 3, fallos: { saldo: 2 }, saldoAgotado: ['deepseek'], claveRechazada: [] },
      }),
    )!;
    assert.equal(r.enUso, 'Anthropic (Claude)');
    assert.equal(r.ultimo, 'Anthropic (Claude)');
    assert.deepEqual(r.fallaron, ['DeepSeek']);
    assert.deepEqual(r.enPausa, ['DeepSeek']);
    assert.equal(r.respaldos24h, 3);
    assert.equal(r.aviso, 'DeepSeek dejó de responder en las últimas 24 horas. Ya se avisó para revisarlo. 3 respuestas salieron con un proveedor de respaldo en las últimas 24 horas.');
    assert.doesNotMatch(JSON.stringify(r), /deepseek|anthropic|LLM_|_KEY/, 'sin códigos ni variables');
    // ni saldo, ni recargas, ni tokens, ni consumo hacia el panel.
    assert.doesNotMatch(JSON.stringify(r), /saldo|recarg|tokens?|consumo|gast/i);
  });

  it('todos caídos o ninguno autorizado: lo dice; sin novedades, sin aviso; un agente anterior no trae el bloque', () => {
    assert.equal(resumenModelo(salud({ enUso: null, lista: ['deepseek'], ultimas24h: {} }))!.aviso, 'Ningún proveedor responde ahora: las conversaciones pasan a una persona.');
    assert.match(resumenModelo(salud({ enUso: null, lista: [], ultimas24h: {} }))!.aviso!, /ningún proveedor autorizado y con clave/);
    assert.equal(resumenModelo(salud({ enUso: 'deepseek', lista: ['deepseek'], ultimas24h: { respaldos: 0 } }))!.aviso, null);
    assert.equal(resumenModelo({ estado: 'ok' }), null);
  });
});

describe('Supervisión › Conexiones: la fila «Modelo de IA» lee el agente una sola vez', () => {
  function dependencias(modelo: Record<string, unknown>): { dep: DependenciasSondas; rutas: string[] } {
    const rutas: string[] = [];
    const dep = {
      entorno: { AGENTE_IA_URL: 'http://agente-ia:4100', CRM_SONDA_LLM_URL: 'http://llm-gateway:4000' },
      configuracion: { agenteTokenServicio: 'x'.repeat(40), chatwoot: null },
      consultarBase: async () => undefined,
      tiempoMs: 1_000,
      fetch: async (url: string) => {
        rutas.push(new URL(url).pathname);
        return new Response(url.endsWith('/salud') ? JSON.stringify({ estado: 'ok', modelo }) : '"ok"', { status: 200 });
      },
    } as unknown as DependenciasSondas;
    return { dep, rutas };
  }

  it('con un proveedor en uso: «Funciona» con el resumen; con todos parados: «Falla» con el aviso', async () => {
    const bien = dependencias({ enUso: 'deepseek', lista: ['deepseek'], ultimo: { proveedor: 'deepseek', en: '2026-11-21T15:00:00.000Z' }, enPausa: [], ultimas24h: { respaldos: 0 } });
    const [agente, modelo] = await Promise.all([sondaAgente(bien.dep), sondaPasarela(bien.dep)]);
    assert.equal(agente.estado, 'ok');
    assert.equal(modelo.estado, 'ok');
    assert.equal(modelo.modelo?.enUso, 'DeepSeek');
    assert.deepEqual(bien.rutas.filter(r => r === '/salud').length, 1, 'la salud del agente se pide una vez');
    const mal = dependencias({ enUso: null, lista: ['deepseek'], enPausa: [{ proveedor: 'deepseek', motivo: 'saldo' }], ultimas24h: { saldoAgotado: ['deepseek'] } });
    const caido = await sondaPasarela(mal.dep);
    assert.equal(caido.estado, 'error');
    assert.match(caido.detalle, /Ningún proveedor responde ahora/);
    assert.match(caido.modelo!.aviso!, /DeepSeek dejó de responder en las últimas 24 horas/);
    assert.doesNotMatch(JSON.stringify([caido, await sondaPasarela(bien.dep)]), /saldo|recarg|tokens?|consumo|gast/i, '');
  });
});

describe('2.15 /: la lista de la configuración es el techo', () => {
  const conLista = async (lista: string | undefined, fn: () => Promise<void>): Promise<void> => {
    const antes = process.env['CRM_PROVEEDORES_PERMITIDOS'];
    if (lista === undefined) delete process.env['CRM_PROVEEDORES_PERMITIDOS'];
    else process.env['CRM_PROVEEDORES_PERMITIDOS'] = lista;
    try {
      await fn();
    } finally {
      process.env['CRM_PROVEEDORES_PERMITIDOS'] = antes;
    }
  };

  beforeEach(async () => {
    await reiniciar();
    await clavesPresentes({ anthropic: true, openai: true, gemini: true });
  });

  it('por defecto (DeepSeek y ElevenLabs) no se puede marcar Anthropic, OpenAI ni Gemini, con un texto claro', async () => {
    await conLista(undefined, async () => {
      const e = await error(casos.guardar(plataforma(), { operacion: { llmAutorizados: ['deepseek', 'anthropic', 'gemini'] } }), ErrorValidacion);
      const textos = e.detalles.filter(d => d.campo === 'operacion.llmAutorizados').map(d => d.mensaje);
      assert.deepEqual(textos, [
        'Anthropic (Claude) no está entre los servicios que el negocio autorizó para recibir datos de clientes. Para usarlo, la Dirección debe autorizarlo por escrito; con esa autorización lo habilitamos aquí.',
        'Google (Gemini) no está entre los servicios que el negocio autorizó para recibir datos de clientes. Para usarlo, la Dirección debe autorizarlo por escrito; con esa autorización lo habilitamos aquí.',
      ]);
      const vista = await casos.obtener(plataforma());
      const anthropic = vista.proveedoresModelo.find(p => p.id === 'anthropic')!;
      assert.deepEqual([anthropic.listaPermitida, anthropic.autorizado, anthropic.disponible], [false, false, false]);
      assert.match(anthropic.avisoListaPermitida ?? '', /no está entre los servicios que el negocio autorizó para recibir datos de clientes\./u);
      assert.equal(vista.proveedoresModelo.find(p => p.id === 'deepseek')!.listaPermitida, true);
    });
  });

  it('lo que ya estaba marcado en la base y la configuración no autoriza no le llega al agente', async () => {
    await pg.query(`UPDATE configuracion_agente SET llm_autorizados = ARRAY['deepseek', 'openai'] WHERE cuenta_id = $1`, [cuentaId]);
    await conLista(undefined, async () => {
      const r = await interno.contexto({ telefono: '+573001110078', chatwootConversacionId: '7702' });
      assert.deepEqual((r.operacion as OperacionAgente).llmAutorizados, ['deepseek']);
    });
    await conLista('deepseek,elevenlabs,openai', async () => {
      const r = await interno.contexto({ telefono: '+573001110078', chatwootConversacionId: '7702' });
      assert.deepEqual((r.operacion as OperacionAgente).llmAutorizados, ['deepseek', 'openai']);
    });
  });
});

describe('Supervisión no muestra topes, tokens, consumo ni saldo', () => {
  const salud = (extra: Record<string, unknown>) => ({ estado: 'ok', modelo: { enUso: 'deepseek', lista: ['deepseek'], modo: 'orden', ultimas24h: { respaldos: 0, ...extra } }, topes: { tokensDia: 20_000_000, tokensHoy: 17_000_000, tokensPct: 85 } });

  it('aunque el agente mande sus topes, el resumen no los trae ni avisa de ellos', () => {
    const r = resumenModelo(salud({}))!;
    assert.equal(r.aviso, null);
    assert.doesNotMatch(JSON.stringify(r), /tope|token|17000000|20000000/iu);
  });

  it('un proveedor sin saldo se avisa sin nombrar el saldo', () => {
    const r = resumenModelo(salud({ saldoAgotado: ['deepseek'] }))!;
    assert.match(r.aviso ?? '', /DeepSeek dejó de responder en las últimas 24 horas\. Ya se avisó para revisarlo\./u);
    assert.doesNotMatch(r.aviso ?? '', /saldo|recarg/iu);
  });
});
