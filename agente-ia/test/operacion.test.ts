/**
 * Fase T (operación): la configuración del agente desde el panel del CRM (bloque `operacion` de
 * `POST /api/interno/agente/contexto`). Comprueba:
 *  · la lectura tolerante del bloque (ausente, nulo, inválido) y que los avisos no llevan el valor recibido;
 *  · la prioridad CRM > entorno > defecto, y que el respaldo nunca incluye al principal;
 *  · el cliente del modelo con la configuración del turno: un proveedor sin clave en el gateway cae al respaldo o a
 *    DeepSeek; fuera de un turno, el entorno; dos turnos a la vez no se mezclan;
 *  · los textos de abuso en inglés;
 *  · el tope de turnos y el revisor por turno del cerebro con herramientas.
 * Todo inventado: ninguna clave real ni dato de un cliente.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import { ABUSO_POR_DEFECTO, TEXTOS_ABUSO, TEXTOS_ABUSO_EN, textoAbuso } from '../src/abuso';
import { CerebroHerramientas } from '../src/cerebro/cerebro';
import { crearCerebroHerramientas } from '../src/cerebro/proveedor';
import { MemoriaEstadoCerebro, MemoriaMensajesCerebro } from '../src/cerebro/estado';
import { ControladorSalud } from '../src/http/controladores';
import { CrmInterno } from '../src/integraciones/crm';
import type { BaseDatos } from '../src/nucleo/base-datos';
import type { Colas } from '../src/nucleo/colas';
import { Historial } from '../src/llm/historial';
import { Rafaga } from '../src/turnos/rafaga';
import { ModeloLiteLlm, type MensajeModelo } from '../src/llm/cliente';
import { MemoriaHistorial } from '../src/llm/historial';
import { configuracionProveedores } from '../src/llm/proveedores';
import type { Configuracion } from '../src/nucleo/configuracion';
import { baseOperacion, conOperacion, estadoOperacion, leerOperacionCrm, operacionDelTurno, operacionEfectiva } from '../src/nucleo/operacion';
import type { PuertoRevisor } from '../src/cerebro/cerebro';
import { traducirAlIngles } from '../src/turnos/ingles';
import { redisEnMemoria } from './apoyo';
import { AHORA, CONTEXTO, crmFalso, modeloGuion, texto } from './cerebro-herramientas-apoyo';

Logger.overrideLogger(false);

const fetchOriginal = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = fetchOriginal;
});

/** Un bloque completo y válido (valores inventados). */
function bloque(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    llmProveedor: 'anthropic',
    llmRespaldo: ['openai'],
    abuso: { proteccion: true, mensajesConversacion: 12, mensajesContacto: 15, llamadasConversacionDia: 90, llamadasContactoDia: 120, intentos: 4, pausaMin: 45 },
    cerebro: 'herramientas',
    revisor: 'encendido',
    ...extra,
  };
}

const crmDe = (respuesta: unknown, avisos: string[] = []) => leerOperacionCrm(respuesta, (a) => avisos.push(a));

describe('Operación · lectura del bloque del CRM', () => {
  it('ausente (CRM anterior), nulo o respuesta rara: null, sin avisos', () => {
    const avisos: string[] = [];
    assert.equal(crmDe({ cuentaId: 'c1' }, avisos), null);
    assert.equal(crmDe({ cuentaId: 'c1', operacion: null, actualizadoEn: null }, avisos), null);
    assert.equal(crmDe(null, avisos), null);
    assert.equal(crmDe('texto', avisos), null);
    assert.deepEqual(avisos, []);
  });

  it('completo y válido: se lee tal cual, con actualizadoEn', () => {
    const op = crmDe({ operacion: bloque(), actualizadoEn: '2026-11-14T10:00:00.000Z' });
    assert.deepEqual(op, {
      llmProveedor: 'anthropic',
      llmRespaldo: ['openai'],
      abuso: { proteccion: true, mensajesConversacion: 12, mensajesContacto: 15, llamadasConversacionDia: 90, llamadasContactoDia: 120, intentos: 4, pausaMin: 45 },
      cerebro: 'herramientas',
      revisor: 'encendido',
      // Auditoría de diseño (filas 1-2): el bloque nuevo, sin decir en este bloque: manda el entorno.
      trasTraspaso: { responde: null, senales: null },
      // un bloque sin la lista nueva (un CRM anterior): todo en null, como antes.
      llmModo: null,
      llmPausaMin: null,
      llmModelos: null,
      llmAutorizados: null,
      actualizadoEn: '2026-11-14T10:00:00.000Z',
    });
  });

  it('todo en null: cada campo en null (manda el entorno)', () => {
    const op = crmDe({
      operacion: { llmProveedor: null, llmRespaldo: null, abuso: { proteccion: null, mensajesConversacion: null, mensajesContacto: null, llamadasConversacionDia: null, llamadasContactoDia: null, intentos: null, pausaMin: null }, cerebro: null, revisor: null },
      actualizadoEn: null,
    });
    assert.ok(op);
    assert.equal(op.llmProveedor, null);
    assert.equal(op.llmRespaldo, null);
    assert.ok(Object.values(op.abuso).every((v) => v === null));
    assert.equal(op.cerebro, null);
    assert.equal(op.revisor, null);
  });

  it('inválidos o desconocidos: se ignoran con un aviso que nunca lleva el valor recibido', () => {
    const avisos: string[] = [];
    const raro = 'sk-INVENTADA-no-es-clave-123';
    const op = crmDe(
      {
        operacion: {
          llmProveedor: raro,
          llmRespaldo: ['openai', raro, 'openai', 'gemini'],
          abuso: { proteccion: 'si', mensajesConversacion: 0, mensajesContacto: 501, llamadasConversacionDia: 2.5, llamadasContactoDia: '200', intentos: 21, pausaMin: 1440 },
          cerebro: raro,
          revisor: true,
        },
        actualizadoEn: raro,
      },
      avisos,
    );
    assert.ok(op);
    assert.equal(op.llmProveedor, null);
    assert.deepEqual(op.llmRespaldo, ['openai', 'gemini'], 'sin el desconocido ni el repetido');
    assert.deepEqual(op.abuso, { proteccion: null, mensajesConversacion: null, mensajesContacto: null, llamadasConversacionDia: null, llamadasContactoDia: null, intentos: null, pausaMin: 1440 });
    assert.equal(op.cerebro, null);
    assert.equal(op.revisor, null);
    assert.equal(op.actualizadoEn, null);
    assert.equal(avisos.length, 11, avisos.join('\n'));
    assert.ok(!avisos.join('\n').includes('INVENTADA'), 'los avisos no repiten el valor');
  });

  it('bloque que no es objeto, respaldo vacío o que no es lista', () => {
    const avisos: string[] = [];
    assert.equal(crmDe({ operacion: ['anthropic'] }, avisos), null);
    assert.equal(crmDe({ operacion: { llmRespaldo: [] } })?.llmRespaldo, null, 'vacío = null');
    assert.equal(crmDe({ operacion: { llmRespaldo: 'openai' } }, avisos)?.llmRespaldo, null);
    assert.equal(avisos.length, 2);
  });
});

describe('Operación · prioridad CRM > entorno > defecto', () => {
  const entorno = { LLM_PROVEEDOR: 'openai', LLM_RESPALDO: 'gemini', ABUSO_INTENTOS: '5', ABUSO_VENTANA_MIN: '20', AGENTE_REVISOR: 'encendido' };

  it('sin nada (ni entorno ni CRM): los valores por defecto, con su origen', () => {
    const e = operacionEfectiva(null, baseOperacion({}));
    assert.equal(e.proveedor, 'deepseek');
    assert.deepEqual(e.respaldo, []);
    assert.deepEqual(e.cadena, ['deepseek']);
    assert.deepEqual(e.abuso, { ...ABUSO_POR_DEFECTO });
    assert.equal(e.cerebro, 'actual');
    assert.equal(e.revisor, 'apagado');
    assert.deepEqual(e.origen, { proveedor: 'defecto', respaldo: 'defecto', abuso: 'defecto', cerebro: 'defecto', revisor: 'defecto' });
  });

  it('con entorno y sin CRM (o con el bloque en null): el entorno', () => {
    const p = configuracionProveedores(entorno);
    for (const crm of [null, crmDe({ operacion: { llmProveedor: null } })]) {
      const e = operacionEfectiva(crm, baseOperacion(entorno, { proveedor: p.proveedor, respaldo: p.respaldo }));
      assert.equal(e.proveedor, 'openai');
      assert.deepEqual(e.cadena, ['openai', 'gemini'], 'sin DeepSeek añadido: nada vino del CRM');
      assert.equal(e.abuso.intentos, 5);
      assert.equal(e.abuso.ventanaMin, 20);
      assert.equal(e.revisor, 'encendido');
      assert.equal(e.origen.proveedor, 'entorno');
      assert.equal(e.origen.abuso, 'entorno');
    }
  });

  it('el CRM manda campo a campo sobre el entorno; lo que el CRM no fija sigue del entorno o por defecto', () => {
    const p = configuracionProveedores(entorno);
    const crm = crmDe({ operacion: { llmProveedor: 'anthropic', abuso: { intentos: 2, pausaMin: 10 }, cerebro: 'herramientas', revisor: 'apagado' } });
    const e = operacionEfectiva(crm, baseOperacion(entorno, { proveedor: p.proveedor, respaldo: p.respaldo }));
    assert.equal(e.proveedor, 'anthropic');
    assert.deepEqual(e.respaldo, ['gemini'], 'el respaldo del entorno');
    assert.deepEqual(e.cadena, ['anthropic', 'gemini', 'deepseek'], 'DeepSeek cierra la cadena elegida en el panel');
    assert.equal(e.abuso.intentos, 2, 'CRM');
    assert.equal(e.abuso.pausaMin, 10, 'CRM');
    assert.equal(e.abuso.ventanaMin, 20, 'entorno');
    assert.equal(e.abuso.mensajesConversacion, ABUSO_POR_DEFECTO.mensajesConversacion, 'defecto');
    assert.equal(e.abuso.activo, true);
    assert.deepEqual(e.abusoDelCrm, ['intentos', 'pausaMin']);
    assert.equal(e.cerebro, 'herramientas');
    assert.equal(e.revisor, 'apagado', 'el CRM apaga lo que el entorno enciende');
    assert.deepEqual(e.origen, { proveedor: 'crm', respaldo: 'entorno', abuso: 'crm', cerebro: 'crm', revisor: 'crm' });
  });

  it('el CRM puede apagar la protección contra el abuso y volver al camino actual', () => {
    const crm = crmDe({ operacion: { abuso: { proteccion: false }, cerebro: 'apagado' } });
    const e = operacionEfectiva(crm, baseOperacion({ AGENTE_CEREBRO: 'herramientas' }));
    assert.equal(e.abuso.activo, false);
    assert.equal(e.cerebro, 'actual');
  });

  it('el respaldo nunca incluye al principal: el del CRM ni el del entorno', () => {
    const delCrm = operacionEfectiva(crmDe({ operacion: { llmProveedor: 'openai', llmRespaldo: ['openai', 'anthropic'] } }), baseOperacion({}));
    assert.deepEqual(delCrm.respaldo, ['anthropic']);
    assert.deepEqual(delCrm.cadena, ['openai', 'anthropic', 'deepseek']);
    const delEntorno = operacionEfectiva(crmDe({ operacion: { llmProveedor: 'gemini' } }), baseOperacion({}, { respaldo: ['gemini', 'deepseek'] }));
    assert.deepEqual(delEntorno.respaldo, ['deepseek']);
    assert.deepEqual(delEntorno.cadena, ['gemini', 'deepseek'], 'DeepSeek ya está: no se repite');
    const respaldoConDeepseek = operacionEfectiva(crmDe({ operacion: { llmRespaldo: ['deepseek', 'openai'] } }), baseOperacion({}));
    assert.deepEqual(respaldoConDeepseek.respaldo, ['openai'], 'el principal por defecto (DeepSeek) sale del respaldo del CRM');
  });

  it('el estado que se muestra (salud y prompt) no lleva claves y dice el origen', () => {
    const entornoConClave = { ...entorno, LLM_CLAVE: 'sk-INVENTADA-clave', ANTHROPIC_API_KEY: 'sk-INVENTADA-anthropic' };
    const ultima = { operacion: crmDe({ operacion: bloque() }), vistoEn: '2026-11-14T10:00:00.000Z' };
    const vista = estadoOperacion(entornoConClave, configuracionProveedores(entornoConClave), ultima);
    const texto = JSON.stringify(vista);
    assert.ok(!texto.includes('INVENTADA'), texto);
    assert.equal(vista['llmProveedor'], 'anthropic');
    assert.deepEqual((vista['abuso'] as Record<string, unknown>)['intentos'], 4);
    assert.deepEqual(vista['crm'], { vistoEn: '2026-11-14T10:00:00.000Z', bloque: true });
    const sinCrm = estadoOperacion(entorno, configuracionProveedores(entorno), null);
    assert.equal(sinCrm['llmProveedor'], 'openai');
    assert.equal(sinCrm['crm'], null);
  });
});

//*****************************************************************//
//****  El cliente del modelo con la configuración del turno     ****//
//*****************************************************************//

type Cuerpo = Record<string, unknown>;
function fetchFalso(responder: (cuerpo: Cuerpo) => Response | Error): Cuerpo[] {
  const cuerpos: Cuerpo[] = [];
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const cuerpo = JSON.parse(String(init?.body)) as Cuerpo;
    cuerpos.push(cuerpo);
    const r = responder(cuerpo);
    if (r instanceof Error) throw r;
    return r;
  }) as typeof fetch;
  return cuerpos;
}
const ok = (contenido: string) =>
  new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: contenido }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200 });
/** Lo que responde LiteLLM cuando el alias existe pero el proveedor no tiene clave (inventado). */
const sinClave = () => new Response('{"error":{"message":"AuthenticationError: missing api key"}}', { status: 401 });

function configuracion(entorno: Record<string, string> = {}): Configuracion {
  return { llm: { url: 'http://llm-gateway.invalid:4000', clave: 'sk-INVENTADA-gateway', temperatura: 0.3, ...configuracionProveedores(entorno) } } as unknown as Configuracion;
}
const MENSAJES: MensajeModelo[] = [{ role: 'user', content: '¿Qué es el plan premium?' }];
const efectiva = (op: Record<string, unknown>, entorno: Record<string, string> = {}) => {
  const p = configuracionProveedores(entorno);
  return operacionEfectiva(crmDe({ operacion: op }), baseOperacion(entorno, { proveedor: p.proveedor, respaldo: p.respaldo }));
};

describe('Operación · el modelo del turno (ModeloLiteLlm)', () => {
  it('el proveedor del CRM sin clave en el gateway cae a su respaldo', async () => {
    const cuerpos = fetchFalso((c) => (c['model'] === 'agente-anthropic' ? sinClave() : ok(`desde ${String(c['model'])}`)));
    const r = await conOperacion(efectiva({ llmProveedor: 'anthropic', llmRespaldo: ['openai'] }), () =>
      new ModeloLiteLlm(configuracion()).completar(MENSAJES, [], new AbortController().signal),
    );
    assert.equal(r.mensaje.content, 'desde agente-openai');
    assert.deepEqual(cuerpos.map((c) => c['model']), ['agente-anthropic', 'agente-openai']);
  });

  it('sin respaldo (ni en el CRM ni en el entorno), cae a DeepSeek: nunca se queda sin el modelo', async () => {
    const cuerpos = fetchFalso((c) => (c['model'] === 'agente-gemini' ? sinClave() : ok('desde DeepSeek')));
    const r = await conOperacion(efectiva({ llmProveedor: 'gemini' }), () => new ModeloLiteLlm(configuracion()).completar(MENSAJES, [], new AbortController().signal));
    assert.equal(r.mensaje.content, 'desde DeepSeek');
    assert.deepEqual(cuerpos.map((c) => c['model']), ['agente-gemini', 'agente']);
    assert.deepEqual(cuerpos[1]!['thinking'], { type: 'disabled' }, 'DeepSeek con sus parámetros de siempre');
  });

  it('el respaldo del CRM que también falla sigue hasta DeepSeek', async () => {
    const cuerpos = fetchFalso((c) => (c['model'] === 'agente' ? ok('desde DeepSeek') : sinClave()));
    const r = await conOperacion(efectiva({ llmProveedor: 'openai', llmRespaldo: ['openai', 'anthropic'] }), () =>
      new ModeloLiteLlm(configuracion()).completar(MENSAJES, [], new AbortController().signal),
    );
    assert.equal(r.mensaje.content, 'desde DeepSeek');
    assert.deepEqual(cuerpos.map((c) => c['model']), ['agente-openai', 'agente-anthropic', 'agente'], 'el principal no se repite como respaldo');
  });

  it('fuera de un turno (o sin bloque del CRM): la cadena del entorno, como antes', async () => {
    const cuerpos = fetchFalso(() => sinClave());
    await assert.rejects(new ModeloLiteLlm(configuracion({ LLM_PROVEEDOR: 'openai' })).completar(MENSAJES, [], new AbortController().signal), /respondió 401/);
    assert.deepEqual(cuerpos.map((c) => c['model']), ['agente-openai'], 'sin DeepSeek añadido: nada vino del CRM');
    assert.equal(operacionDelTurno(), null);
  });

  it('dos turnos a la vez con configuraciones distintas no se mezclan (no hay un global compartido)', async () => {
    const vistos: string[] = [];
    const lento = async (op: ReturnType<typeof efectiva>, espera: number) =>
      conOperacion(op, async () => {
        await new Promise((r) => setTimeout(r, espera));
        vistos.push(operacionDelTurno()!.proveedor);
        return operacionDelTurno()!.proveedor;
      });
    const [a, b] = await Promise.all([lento(efectiva({ llmProveedor: 'anthropic' }), 20), lento(efectiva({ llmProveedor: 'gemini' }), 5)]);
    assert.equal(a, 'anthropic');
    assert.equal(b, 'gemini');
    assert.deepEqual(vistos, ['gemini', 'anthropic']);
  });
});

//*****************************************************************//
//****  CrmInterno.contexto                                      ****//
//*****************************************************************//

describe('Operación · CrmInterno lee y valida el bloque', () => {
  const config = { crm: { url: 'http://crm.invalid/api/interno/agente', token: 'token-INVENTADO-de-servicio-0123456789abcdef' } } as unknown as Configuracion;
  const contextoBase = { ...CONTEXTO };

  it('valida el bloque, quita lo crudo y avisa una sola vez por valor inválido; un CRM anterior da operacion null', async () => {
    let respuesta: Record<string, unknown> = { ...contextoBase, operacion: bloque({ llmProveedor: 'otro', revisor: 'quizas' }), actualizadoEn: '2026-11-14T10:00:00.000Z' };
    globalThis.fetch = (async () => new Response(JSON.stringify(respuesta), { status: 200 })) as typeof fetch;
    const crm = new CrmInterno(config);
    const avisos: string[] = [];
    (crm as unknown as { log: { warn(m: string): void } }).log = { warn: (m) => void avisos.push(m) };
    const peticion = { telefono: '+570000000000', chatwootContactoId: '1', nombre: null, chatwootConversacionId: '2' };
    const c1 = await crm.contexto(peticion);
    await crm.contexto(peticion);
    assert.equal(c1.operacion?.llmProveedor, null);
    assert.equal(c1.operacion?.revisor, null);
    assert.deepEqual(c1.operacion?.llmRespaldo, ['openai']);
    assert.equal(c1.operacion?.actualizadoEn, '2026-11-14T10:00:00.000Z');
    assert.equal('actualizadoEn' in c1, false, 'lo crudo no sigue');
    assert.equal(c1.persona.id, CONTEXTO.persona.id, 'lo de siempre no cambia');
    assert.equal(avisos.length, 2, avisos.join('\n'));
    assert.ok(!avisos.join().includes('quizas') && !avisos.join().includes('otro'));
    assert.equal(crm.ultimaOperacion?.operacion?.llmRespaldo?.[0], 'openai');

    respuesta = { ...contextoBase };
    const viejo = await crm.contexto(peticion);
    assert.equal(viejo.operacion, null);
    assert.equal(crm.ultimaOperacion?.operacion, null);
  });
});

describe('Operación · /salud muestra la operación efectiva (sin claves)', () => {
  it('con el último bloque del CRM: proveedor, respaldo y abuso efectivos; sin la configuración, no la muestra', async () => {
    const configuracion = { redisUrl: 'redis://127.0.0.1:1', redisVolatilUrl: null, llm: { proveedor: 'deepseek', respaldo: [], clave: 'sk-INVENTADA-gateway' }, voz: { caracteresDia: 10_000 } } as unknown as Configuracion; // : /salud lee el tope diario de voz
    const rafaga = new Rafaga(configuracion);
    const historial = new Historial(configuracion);
    try {
      const db = { query: async () => ({ rows: [{}], rowCount: 1 }) } as unknown as BaseDatos;
      const colas = { viva: async () => true } as unknown as Colas;
      const crm = { ultimaOperacion: { operacion: crmDe({ operacion: bloque() }), vistoEn: '2026-11-14T10:00:00.000Z' } };
      const r = (await new ControladorSalud(db, colas, rafaga, historial, undefined, configuracion, crm).salud()) as Record<string, unknown>;
      assert.equal(r['estado'], 'ok');
      const op = r['operacion'] as { llmProveedor: string; cadena: string[]; abuso: Record<string, unknown>; revisor: string };
      assert.equal(op.llmProveedor, 'anthropic');
      assert.deepEqual(op.cadena, ['anthropic', 'openai', 'deepseek']);
      assert.equal(op.abuso['mensajesConversacion'], 12);
      assert.equal(op.revisor, 'encendido');
      assert.ok(!JSON.stringify(r).includes('INVENTADA'));
      const sin = (await new ControladorSalud(db, colas, rafaga, historial).salud()) as Record<string, unknown>;
      assert.equal('operacion' in sin, false);
    } finally {
      await rafaga.onModuleDestroy();
      await historial.onModuleDestroy();
    }
  });
});

//*****************************************************************//
//****  Abuso en inglés                                          ****//
//*****************************************************************//

describe('Operación · textos de abuso en inglés', () => {
  it('cada texto tiene su versión en inglés y la traducción del agente la usa entera', () => {
    for (const k of Object.keys(TEXTOS_ABUSO) as (keyof typeof TEXTOS_ABUSO)[]) {
      assert.ok(TEXTOS_ABUSO_EN[k] && TEXTOS_ABUSO_EN[k] !== TEXTOS_ABUSO[k], k);
      assert.equal(textoAbuso(k, 'en'), TEXTOS_ABUSO_EN[k]);
      assert.equal(textoAbuso(k), TEXTOS_ABUSO[k]);
      assert.deepEqual(traducirAlIngles(TEXTOS_ABUSO[k]), { texto: TEXTOS_ABUSO_EN[k], completo: true }, k);
      assert.doesNotMatch(TEXTOS_ABUSO_EN[k], /manipul|abuse|spam|prompt/i, `${k}: no acusa ni explica`);
    }
  });
});

//*****************************************************************//
//****  Cerebro con herramientas: tope de turnos y revisor       ****//
//*****************************************************************//

function cerebroCon(extra: Partial<ConstructorParameters<typeof CerebroHerramientas>[0]>, pasos = [texto('Con gusto te ayudo 🌸 ¿Qué te gustaría saber?')]) {
  const redis = redisEnMemoria();
  const memoria = new MemoriaHistorial(redis, { warn: () => undefined });
  const modelo = modeloGuion(pasos);
  const avisos: string[] = [];
  const cerebro = new CerebroHerramientas({
    modelo,
    crm: crmFalso(),
    estado: new MemoriaEstadoCerebro(redis),
    memoria,
    mensajes: new MemoriaMensajesCerebro(redis),
    log: { warn: (m) => void avisos.push(m) },
    ...extra,
  });
  return { cerebro, modelo, avisos };
}
const entrada = { conversacionId: '4242', mensajes: ['hola'], historial: [], contexto: CONTEXTO, ahora: AHORA };

describe('Operación · cerebro con herramientas', () => {
  it('LLM_TURNOS_CONVERSACION: al llegar al tope no llama al modelo y devuelve null (responde el camino actual, que aplica el mismo tope)', async () => {
    const pedidos: string[] = [];
    const lleno = cerebroCon({ topeTurnos: { maximo: 3, contar: async (id) => (pedidos.push(id), 3) } });
    assert.equal(await lleno.cerebro.turno(entrada), null);
    assert.equal(lleno.modelo.vistas.length, 0, 'ni una llamada al modelo');
    assert.deepEqual(pedidos, ['4242']);
    assert.match(lleno.avisos.join('\n'), /tope de 3 turnos/);

    const debajo = cerebroCon({ topeTurnos: { maximo: 3, contar: async () => 2 } });
    assert.ok(await debajo.cerebro.turno(entrada), 'por debajo del tope responde');
    assert.equal(debajo.modelo.vistas.length, 1);

    const falla = cerebroCon({ topeTurnos: { maximo: 3, contar: async () => Promise.reject(new Error('base caída')) } });
    assert.ok(await falla.cerebro.turno(entrada), 'si no se puede contar, no corta');
  });

  it('la fábrica cablea el tope con LLM_TURNOS_CONVERSACION y crea el cerebro apagado por el entorno solo con `siempre`', async () => {
    const consultas: unknown[][] = [];
    const db = { query: async (_sql: string, p?: unknown[]) => (consultas.push(p ?? []), { rows: [{ n: '20' }] }) };
    const historial = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined });
    const modelo = modeloGuion([]);
    const deps = { modelo, crm: crmFalso(), historial, consumo: { db: db as never, tokensDia: 1_000_000, turnosConversacion: 20 }, log: { warn: () => undefined } };
    assert.equal(crearCerebroHerramientas({}, deps), null, 'sin `siempre`, como antes');
    const reserva = crearCerebroHerramientas({ AGENTE_REVISOR: 'raro' }, deps, { siempre: true });
    assert.ok(reserva);
    assert.equal(reserva.apagadoPorEntorno, true);
    assert.throws(() => crearCerebroHerramientas({ AGENTE_CEREBRO: 'herramientas', AGENTE_REVISOR: 'raro' }, deps), /AGENTE_REVISOR/, 'encendido, un valor raro sigue fallando');
    const encendido = crearCerebroHerramientas({ AGENTE_CEREBRO: 'herramientas' }, deps)!;
    assert.equal(encendido.apagadoPorEntorno, false);
    assert.equal(await encendido.turno({ ...entrada, conversacionId: '777' }), null, 'en el tope (20 de 20)');
    assert.deepEqual(consultas, [['777']]);
    assert.equal(modelo.vistas.length, 0);
  });

  it('el revisor por turno: el CRM lo apaga o lo enciende sobre el entorno', async () => {
    const revisor = (): PuertoRevisor & { veces: number } => {
      const r = {
        veces: 0,
        async revisar() {
          r.veces += 1;
          return { ok: true as const, origen: 'codigo' as const };
        },
      };
      return r;
    };
    const casos: [boolean | undefined, boolean | undefined, number][] = [
      [undefined, undefined, 1], // como antes: con revisor, se usa
      [true, undefined, 1],
      [false, undefined, 0], // AGENTE_REVISOR apagado
      [false, true, 1], // el CRM lo enciende
      [true, false, 0], // el CRM lo apaga
    ];
    for (const [encendidoEntorno, delCrm, esperado] of casos) {
      const r = revisor();
      const { cerebro } = cerebroCon({ revisor: r, ...(encendidoEntorno === undefined ? {} : { revisorEncendido: encendidoEntorno }) });
      await cerebro.turno({ ...entrada, ...(delCrm === undefined ? {} : { revisor: delCrm }) });
      assert.equal(r.veces, esperado, `entorno=${encendidoEntorno} crm=${delCrm}`);
    }
  });
});
