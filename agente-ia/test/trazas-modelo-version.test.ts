/**
 *: la traza cifrada de cada turno (`trazas_turno`, sql/014) guarda
 * el modelo que respondió y la versión de la configuración publicada del módulo IA del CRM con la que se atendió.
 *
 * Antes de: `configuracion` solo se anotaba en el turno tras el traspaso por horario (en los demás salía la versión 0
 * por defecto, aunque el cerebro usara la 7), y `modelo` solo decía el proveedor configurado, no el modelo que respondió (ni
 * el del respaldo cuando el principal fallaba).
 *
 * Camino real: CasosTurno (PGlite, montaje de producción) → cerebro con herramientas → cliente del gateway `ModeloLiteLlm`
 * contra un `fetch` falso → `AlmacenTrazas` (cifrada) → lectura. Todo sintético.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { CerebroHerramientas, type DependenciasCerebro } from '../src/cerebro/cerebro';
import { estadoSobreHistorial, mensajesSobreHistorial } from '../src/cerebro/proveedor';
import type { ContextoAgente, TrazaTurno } from '../src/comun/contratos';
import { ModeloLiteLlm } from '../src/llm/cliente';
import { MemoriaHistorial } from '../src/llm/historial';
import { ConfiguracionIaEnCaliente } from '../src/nucleo/config-ia';
import type { Configuracion } from '../src/nucleo/configuracion';
import { conCronometro, Cronometro } from '../src/nucleo/tiempos';
import { AlmacenTrazas, anotarModeloDelTurno, modeloDeTraza, modelosDelTurno } from '../src/transparencia/trazas';
import { redisEnMemoria } from './apoyo';
import { conocimientoSembrado } from './apoyo-crm-sembrado';
import { dobleAgendaIa, franjasDeLaSemana } from './apoyo-agenda';
import { INICIO_MS, montar } from './e-buf-escenario';

const fetchOriginal = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = fetchOriginal;
});

const RESPUESTA_JSON = JSON.stringify({ texto: 'Con gusto te ayudo 🌸 ¿Qué te gustaría saber?', afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'informacion', abuso: 'ninguno' });

/** El gateway falso: responde con el `model` que diga cada alias; un alias en `caidos` responde 503. */
function gatewayFalso(modelos: Record<string, string>, caidos: string[] = []): { pedidos: string[] } {
  const pedidos: string[] = [];
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const alias = String((JSON.parse(String(init?.body)) as { model: string }).model);
    pedidos.push(alias);
    if (caidos.includes(alias)) return new Response('no disponible', { status: 503 });
    return new Response(JSON.stringify({ model: modelos[alias] ?? null, choices: [{ message: { role: 'assistant', content: RESPUESTA_JSON }, finish_reason: 'stop' }], usage: { prompt_tokens: 50, completion_tokens: 9 } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  return { pedidos };
}

/** La configuración publicada, versión `version`. */
const publicada = (version: number) => ({
  version,
  estado: 'publicada',
  actualizadoEn: null,
  comportamiento: { tono: 'calido', identidad: 'Eres el asistente virtual del negocio.', asesorar: null, agendar: null, nuncaHacer: null },
  horarios: { zonaHoraria: 'America/Bogota', laboral: [], festivos: [], festivosConocidosHasta: null, rafagaEsperaS: null, atencionAgente: null },
  asesoria: { precioCop: null, condiciones: null, mediosPago: null, estado: 'vigente' },
  voz: { transcripcion: null, proveedorTranscripcion: null, proveedorVoz: null },
  datosPersonales: { plazoRespuestaDiasHabiles: null },
  datosParaAgendar: { campos: [], sinDatosEnRiesgoVital: true, sinDatosEnUrgenciaGrave: true },
  herramientas: { servicios: [], reglasActivas: 0, conocimientoVigente: 0, catalogoActivos: 0, profesionales: 0 },
});

function contexto(version: number, pausa = false): ContextoAgente {
  return {
    cuentaId: 'c1',
    persona: { tipo: 'lead', id: '00000000-0000-0000-0000-00000000ebaa', nombre: 'Persona Ejemplo', nueva: false },
    recurrente: false,
    ajustes: { tono: 'calido', costoAsesoriaCop: 300_000, textoIdentificacion: '' },
    servicios: [{ nombre: 'Plan premium', descripcionPublica: 'El plan premium relaja los músculos de la expresión.', precioReferenciaCop: 1_000_000 }],
    referente: null,
    pausa: { global: false, cuenta: pausa, canal: false },
    ia: { version, actualizadoEn: null },
  } as ContextoAgente;
}

/** Espera la traza (se guarda sin esperar al final del turno). */
async function trazasDe(almacen: AlmacenTrazas, conversacion: string, n: number): Promise<TrazaTurno[]> {
  for (let i = 0; i < 100; i++) {
    const { turnos } = await almacen.listar(conversacion, 10, null);
    if (turnos.length >= n) return turnos;
    await new Promise((r) => setTimeout(r, 20));
  }
  return (await almacen.listar(conversacion, 10, null)).turnos;
}

describe('la traza del turno guarda el modelo y la versión de la configuración', () => {
  it('el cliente del gateway anota el modelo que respondió; con el respaldo, el que atendió', async () => {
    const llm = { url: 'http://llm-gateway:4000', clave: 'sk-prueba', modelo: 'agente', proveedor: 'deepseek', respaldo: ['anthropic'] };
    const cliente = new ModeloLiteLlm({ llm } as unknown as Configuracion);
    // Sin respaldo: DeepSeek responde.
    gatewayFalso({ agente: 'deepseek/deepseek-chat' });
    const c1 = new Cronometro();
    await conCronometro(c1, () => cliente.completar([{ role: 'user', content: 'x' }], [], new AbortController().signal));
    await conCronometro(c1, () => cliente.completar([{ role: 'user', content: 'y' }], [], new AbortController().signal));
    assert.deepEqual(modelosDelTurno(c1.notas), [{ proveedor: 'deepseek', alias: 'agente', id: 'deepseek/deepseek-chat', llamadas: 2 }]);
    // El principal cae: responde el respaldo, y la traza dice ese.
    const { pedidos } = gatewayFalso({ 'agente-anthropic': 'anthropic/claude-sonnet' }, ['agente']);
    const c2 = new Cronometro();
    await conCronometro(c2, () => cliente.completar([{ role: 'user', content: 'x' }], [], new AbortController().signal));
    assert.deepEqual(pedidos, ['agente', 'agente-anthropic']);
    assert.deepEqual(modelosDelTurno(c2.notas), [{ proveedor: 'anthropic', alias: 'agente-anthropic', id: 'anthropic/claude-sonnet', llamadas: 1 }]);
    // Fuera de un turno no anota nada ni lanza.
    anotarModeloDelTurno({ proveedor: 'deepseek', alias: 'agente', id: null });
  });

  it('modeloDeTraza: lo del cerebro con los modelos usados; sin cerebro, los anotados; sin ninguno, null', () => {
    const usados = [{ proveedor: 'anthropic', alias: 'agente-anthropic', id: 'anthropic/claude-sonnet', llamadas: 2 }];
    assert.deepEqual(modeloDeTraza({ proveedor: 'deepseek', llamadas: 2, tokensEntrada: 100, tokensSalida: 20 }, usados), {
      proveedor: 'anthropic',
      llamadas: 2,
      tokensEntrada: 100,
      tokensSalida: 20,
      usados,
    });
    assert.deepEqual(modeloDeTraza(null, usados), { proveedor: 'anthropic', llamadas: 2, tokensEntrada: 0, tokensSalida: 0, usados });
    assert.equal(modeloDeTraza(null, []), null);
  });

  it('de punta a punta: la traza cifrada del turno guarda el modelo del gateway y la versión publicada que usó el cerebro', async () => {
    const corte = { activo: false };
    const m = await montar('produccion', {
      crmExtra: {
        contexto: async () => contexto(7, corte.activo),
        pausa: async () => ({ global: false, cuenta: corte.activo, canal: false }),
      },
    });
    try {
      gatewayFalso({ agente: 'deepseek/deepseek-chat' });
      const casos = m.casos as unknown as { configIa: ConfiguracionIaEnCaliente; trazas: AlmacenTrazas };
      casos.configIa = new ConfiguracionIaEnCaliente({
        configuracionIa: async (_estado: 'publicada' | 'borrador', etag: string | null) => (etag === '"v7"' ? { estado: 304 as const } : { estado: 200 as const, cuerpo: publicada(7), etag: '"v7"' }),
      });
      const almacen = new AlmacenTrazas(m.db as unknown as ConstructorParameters<typeof AlmacenTrazas>[0], 30, undefined, Buffer.alloc(32, 7));
      casos.trazas = almacen;
      // Sin la purga horaria al guardar: una consulta en vuelo al cerrar PGlite deja el proceso colgado si la prueba falla.
      almacen.ahora = () => 0;
      const doble = dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => new Date(INICIO_MS) });
      Object.assign(doble.crm, conocimientoSembrado());
      const memoria = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined });
      const llm = { url: 'http://llm-gateway:4000', clave: 'sk-prueba', modelo: 'agente', proveedor: 'deepseek', respaldo: [] };
      m.casos.cerebroHerramientas = new CerebroHerramientas({
        modelo: new ModeloLiteLlm({ llm } as unknown as Configuracion),
        crm: doble.crm as DependenciasCerebro['crm'],
        estado: estadoSobreHistorial(memoria),
        memoria,
        mensajes: mensajesSobreHistorial(memoria),
        log: { warn: () => undefined },
      });

      const t1 = m.trabajo({ conversacion: '9281', texto: 'hola, una pregunta', enS: 60 }, '81001');
      await m.rafaga.anotar(t1.conversacionId, t1.mensajeId, t1.texto, Date.parse(t1.creadoEn ?? ''));
      await m.casos.procesar(t1);
      const [traza] = await trazasDe(almacen, '9281', 1);
      assert.ok(traza, 'se guardó la traza');
      assert.deepEqual(traza.configuracion, { version: 7, estado: 'publicada', origen: 'crm' });
      assert.ok(traza.modelo, 'la traza tiene el modelo');
      assert.equal(traza.modelo.proveedor, 'deepseek');
      assert.ok((traza.modelo.llamadas ?? 0) >= 1);
      assert.deepEqual(
        traza.modelo.usados?.map((u) => [u.proveedor, u.alias, u.id]),
        [['deepseek', 'agente', 'deepseek/deepseek-chat']],
      );
      assert.equal(traza.modelo.usados?.[0]?.llamadas, traza.modelo.llamadas, 'cada llamada del cerebro (sin revisor) quedó anotada');
      // En la base, cifrada: ni el alias ni el modelo se leen en claro.
      const crudo = JSON.stringify((await (m.db as unknown as { query: (s: string) => Promise<{ rows: unknown[] }> }).query('SELECT * FROM trazas_turno')).rows);
      assert.ok(!crudo.includes('deepseek'), 'la traza quedó en claro en la base');

      // Un turno sin el modelo (con el corte del CRM activo): la versión vigente igual, sin modelo.
      corte.activo = true;
      const t2 = m.trabajo({ conversacion: '9283', texto: 'hola, otra pregunta', enS: 120 }, '81002');
      await m.rafaga.anotar(t2.conversacionId, t2.mensajeId, t2.texto, Date.parse(t2.creadoEn ?? ''));
      await m.casos.procesar(t2);
      const [pausado] = await trazasDe(almacen, '9283', 1);
      assert.ok(pausado, 'se guardó la traza del turno en pausa');
      assert.equal(pausado.decision.tipo, 'pausado');
      assert.deepEqual(pausado.configuracion, { version: 7, estado: 'publicada', origen: 'crm' });
      assert.equal(pausado.modelo, null);
    } finally {
      await m.cerrar();
    }
  });
});
