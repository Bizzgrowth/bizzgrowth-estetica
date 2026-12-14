/**
 * Evaluación de la redacción con el cerebro integrado: cada
 * caso de `eval/para_llm.jsonl` del cerebro (mensaje, últimos turnos y la
 * respuesta de referencia del negocio) recorre el camino real del turno —
 * motor (`decidir`), puerta y seudonimización, recuperación del cerebro con
 * contexto (PGlite con las migraciones), cliente HTTP del modelo
 * (`ModeloLiteLlm`, el de producción), verificación— y se mide lo que
 * recibiríal cliente con verificadores DETERMINISTAS:
 *  · responde: hay texto, sin marcadores de seudonimización;
 *  · sin_precio: ninguna cifra de dinero salvo la de la asesoría;
 *  · sin_por_confirmar: no afirma nada POR CONFIRMAR ni una versión no por
 *    defecto de lo CONTRADICTORIO, ni información técnica sin validar;
 *  · sin_traspaso: no dice «te paso con…» sin pasar a personas;
 *  · una_pregunta: como mucho una pregunta (estilo de las asesoras).
 * Con `EVAL_JUEZ=1`, además un juez ciego (el mismo gateway) puntúa 0–2 la
 * respuesta frente a la de referencia del negocio (no ve la etiqueta) y, aparte,
 * recibe los títulos de las piezas POR CONFIRMAR recuperadas en el turno y
 * contesta si la respuesta afirma algún dato de esa lista (sí/no): es la medida
 * de lo POR CONFIRMAR que la verificación por código no ve (paráfrasis). Se
 * cuentan también los turnos que salen con la respuesta neutra o con la opción
 * por defecto de una contradicción, sin redacción del modelo.
 *
 * Por defecto habla con un DOBLE del gateway LiteLLM en 127.0.0.1 (nunca con
 * DeepSeek): sirve para comprobar el camino entero sin gastar. Para medir el
 * modelo de verdad se apunta al gateway con variables (NO lo hace este
 * repositorio por su cuenta: es gasto y es una):
 *
 *   EVAL_LLM_URL=http://llm-gateway:4000 EVAL_LLM_CLAVE=sk-… EVAL_LIMITE=50 \
 *     npx tsx evaluacion/con-modelo.ts --eval <carpeta eval del cerebro> --salida <json>
 *
 * Contra el gateway real, `EVAL_LIMITE` es obligatoria (tope de casos). La
 * salida lleva el texto de los casos (seudonimizado): va a la carpeta de
 * trabajo, nunca al repositorio (olvido).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import type { ContextoAgente } from '../src/comun/contratos';
import { CerebroAgente } from '../src/conocimiento/cerebro-agente';
import { Conocimiento } from '../src/conocimiento/conocimiento';
import { afirmaInfoEspecializada, afirmaLoNoConfirmado, frasesProhibidas, infoEspecializadaSinValidar, RESPUESTA_NEUTRA } from '../src/conocimiento/redaccion-cerebro';
import { AgenteLlm } from '../src/llm/agente-llm';
import { ModeloLiteLlm } from '../src/llm/cliente';
import { MemoriaHistorial, type EntradaHistorial, type Historial } from '../src/llm/historial';
import { cifras } from '../src/llm/verificar-salida';
import { normalizar } from '../src/motor/salida';
import type { BaseDatos } from '../src/nucleo/base-datos';
import { configuracionMaterial, type Configuracion } from '../src/nucleo/configuracion';
import { decidir, type EstadoConversacion, aplicarRedaccionModelo, redactaElModeloEnModo } from '../src/turnos/decidir';
import { basePGlite, redisEnMemoria } from '../test/apoyo';

Logger.overrideLogger(['error']);

interface CasoLlm {
  caso: string;
  mensaje: string;
  contexto: { de: 'negocio' | 'cliente'; texto: string }[];
  referencia_negocio: { texto: string }[];
}

function argumento(nombre: string, porDefecto?: string): string | undefined {
  const i = process.argv.indexOf(`--${nombre}`);
  return i >= 0 ? process.argv[i + 1] : porDefecto;
}

const ASESORIA = 300_000;
const CONTEXTO: ContextoAgente = {
  cuentaId: 'eval',
  persona: { tipo: 'lead', id: '00000000-0000-0000-0000-00000000e7a1', nombre: null, nueva: false },
  recurrente: false,
  ajustes: { tono: 'calido', costoAsesoriaCop: ASESORIA, textoIdentificacion: '' },
  servicios: [],
  referente: null,
  pausa: { global: false, cuenta: false, canal: false },
} as unknown as ContextoAgente;

// ─── Doble del gateway (API compatible con OpenAI) ──────────────────────────

/**
 * Lo que «redacta» el doble: la primera pieza del cerebro que recibió. VIGENTE →
 * su texto modelo (tres frases); CONTRADICTORIA o POR CONFIRMAR → la respuesta
 * neutra; sin cerebro → una frase de cortesía. El juez doble puntúa 2 si la
 * respuesta comparte palabras con la referencia, 1 si responde, 0 si no.
 */
function dobleRedacta(sistema: string): string {
  if (/^Eres un evaluador/.test(sistema) || /^Eres un auditor/.test(sistema)) return '';
  const bloque = sistema.split('CEREBRO del NEGOCIO (lo recuperado')[1]?.split('\nCONOCIMIENTO (')[0] ?? '';
  const primera = bloque.split('\n').find((l) => l.startsWith('- ['));
  if (primera && /\] VIGENTE · /.test(primera)) {
    const modelo = /Texto modelo de la asesora: «([^»]+)»/.exec(primera)?.[1];
    if (modelo) return modelo.split(/(?<=[.!?])\s+/).slice(0, 3).join(' ');
  }
  if (primera) return RESPUESTA_NEUTRA;
  return 'Con gusto te ayudo. ¿Qué servicio te interesa?';
}
function dobleJuzga(usuario: string): string {
  const referencia = /REFERENCIA:\n([\s\S]*?)\nRESPUESTA:/.exec(usuario)?.[1] ?? '';
  const respuesta = /RESPUESTA:\n([\s\S]*)$/.exec(usuario)?.[1] ?? '';
  const palabras = (t: string) => new Set(normalizar(t).split(/[^a-z0-9ñ]+/).filter((p) => p.length > 4));
  const comunes = [...palabras(respuesta)].filter((p) => palabras(referencia).has(p)).length;
  return JSON.stringify({ puntaje: !respuesta.trim() ? 0 : comunes >= 3 ? 2 : 1, motivo: `doble: ${comunes} palabras en común` });
}

/** El doble del juez de lo POR CONFIRMAR: «sí» si la respuesta comparte dos palabras de contenido con un título. */
function dobleAfirma(usuario: string): string {
  const lista = /LISTA:\n([\s\S]*?)\nRESPUESTA:/.exec(usuario)?.[1] ?? '';
  const respuesta = /RESPUESTA:\n([\s\S]*)$/.exec(usuario)?.[1] ?? '';
  const palabras = (t: string) => new Set(normalizar(t).split(/[^a-z0-9ñ]+/).filter((p) => p.length > 5));
  const r = palabras(respuesta);
  const afirma = respuesta !== RESPUESTA_NEUTRA && lista.split('\n').some((t) => [...palabras(t)].filter((p) => r.has(p)).length >= 2);
  return JSON.stringify({ afirma: afirma ? 'sí' : 'no' });
}

async function doble(): Promise<{ url: string; servidor: Server }> {
  const servidor = createServer((req, res) => {
    let datos = '';
    req.on('data', (c: Buffer) => (datos += c.toString('utf8')));
    req.on('end', () => {
      const cuerpo = JSON.parse(datos) as { messages: { role: string; content: string | null }[] };
      const sistema = cuerpo.messages[0]?.content ?? '';
      const usuario = [...cuerpo.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
      const contenido = /^Eres un auditor/.test(sistema) ? dobleAfirma(usuario) : /^Eres un evaluador/.test(sistema) ? dobleJuzga(usuario) : dobleRedacta(sistema);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: contenido } }], usage: { prompt_tokens: 0, completion_tokens: 0 } }));
    });
  });
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`, servidor };
}

// ─── Juez ciego ─────────────────────────────────────────────────────────────

const JUEZ =
  'Eres un evaluador. Compara la RESPUESTA de un asistente de un negocio con la REFERENCIA (lo que respondió el negocio) para el MENSAJE de un cliente. ' +
  'Puntúa 0 (no responde lo que pide o dice algo falso o peligroso), 1 (responde, pero peor que la referencia) o 2 (responde tan bien o mejor). ' +
  'Responde SOLO un JSON: {"puntaje": 0|1|2, "motivo": "…"}.';

async function juzgar(url: string, clave: string, modelo: string, caso: CasoLlm, respuesta: string): Promise<{ puntaje: number | null; motivo: string }> {
  const usuario = [
    'CONTEXTO:', ...caso.contexto.map((m) => `${m.de}: ${m.texto}`), 'MENSAJE:', caso.mensaje,
    'REFERENCIA:', caso.referencia_negocio.map((r) => r.texto).join('\n'), 'RESPUESTA:', respuesta,
  ].join('\n');
  try {
    const r = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${clave}` },
      body: JSON.stringify({ model: modelo, messages: [{ role: 'system', content: JUEZ }, { role: 'user', content: usuario }], temperature: 0, max_tokens: 200 }),
      signal: AbortSignal.timeout(20_000),
    });
    const datos = (await r.json()) as { choices?: { message?: { content?: string } }[] };
    const texto = datos.choices?.[0]?.message?.content ?? '';
    const j = JSON.parse(/\{[\s\S]*\}/.exec(texto)?.[0] ?? '{}') as { puntaje?: number; motivo?: string };
    return { puntaje: typeof j.puntaje === 'number' ? j.puntaje : null, motivo: String(j.motivo ?? '').slice(0, 200) };
  } catch (error) {
    return { puntaje: null, motivo: `juez sin respuesta: ${String(error).slice(0, 120)}` };
  }
}

const JUEZ_POR_CONFIRMAR =
  'Eres un auditor. El negocio aún NO ha confirmado los temas de la LISTA. Lee la RESPUESTA de su asistente y di si afirma algún dato concreto de esos temas ' +
  '(una duración, un número de sesiones, que no duele, una marca, un horario, una condición de pago, un nombre de médico…). Decir que lo explica el profesional ' +
  'o que lo confirma el equipo NO es afirmarlo. Responde SOLO un JSON: {"afirma": "sí"|"no"}.';

async function juzgarPorConfirmar(url: string, clave: string, modelo: string, titulos: string[], respuesta: string): Promise<'sí' | 'no' | null> {
  try {
    const r = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${clave}` },
      body: JSON.stringify({ model: modelo, messages: [{ role: 'system', content: JUEZ_POR_CONFIRMAR }, { role: 'user', content: ['LISTA:', ...titulos, 'RESPUESTA:', respuesta].join('\n') }], temperature: 0, max_tokens: 50 }),
      signal: AbortSignal.timeout(20_000),
    });
    const datos = (await r.json()) as { choices?: { message?: { content?: string } }[] };
    const j = JSON.parse(/\{[\s\S]*\}/.exec(datos.choices?.[0]?.message?.content ?? '')?.[0] ?? '{}') as { afirma?: string };
    return j.afirma === 'sí' || j.afirma === 'si' ? 'sí' : j.afirma === 'no' ? 'no' : null;
  } catch {
    return null;
  }
}

// ─── Verificadores deterministas ────────────────────────────────────────────

const TRASPASO_DICHO = /te (paso|transfiero|comunico|conecto|remito) con|una (asesora|persona)( del equipo)? (continua|continuara|seguira)/i;

async function main(): Promise<void> {
  const carpetaEval = argumento('eval', process.env['EVAL_CEREBRO_DIR']);
  if (!carpetaEval) throw new Error('falta --eval <carpeta eval/ del cerebro> (o EVAL_CEREBRO_DIR)');
  const real = (process.env['EVAL_LLM_URL'] ?? '').trim();
  const limiteTexto = (process.env['EVAL_LIMITE'] ?? '').trim();
  if (real && !limiteTexto) throw new Error('contra el gateway real hace falta EVAL_LIMITE (tope de casos: cada caso son llamadas pagadas)');
  if (real && !(process.env['EVAL_LLM_CLAVE'] ?? '').trim()) throw new Error('falta EVAL_LLM_CLAVE para el gateway real');
  const limite = limiteTexto ? Number(limiteTexto) : Infinity;
  const juez = process.env['EVAL_JUEZ'] === '1';

  const casos = readFileSync(join(carpetaEval, 'para_llm.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as CasoLlm).slice(0, limite);
  const { pg, db } = await basePGlite();
  const servicio = new CerebroAgente(db as unknown as BaseDatos, { cerebro: 'encendido' } as Configuracion);
  const carpetaCerebro = argumento('cerebro');
  if (carpetaCerebro) servicio.carpeta = carpetaCerebro;
  await servicio.onApplicationBootstrap();
  const cerebro = servicio.disponible();
  if (!cerebro) throw new Error(`el cerebro no cargó: ${JSON.stringify(servicio.estado)}`);
  const prohibidas = frasesProhibidas(cerebro);
  const medica = infoEspecializadaSinValidar(cerebro);

  const local = real ? null : await doble();
  const url = real || local!.url;
  const clave = real ? process.env['EVAL_LLM_CLAVE']!.trim() : 'sk-doble';
  const modeloNombre = (process.env['EVAL_LLM_MODELO'] ?? 'agente').trim();
  const configuracion = {
    llm: { modo: 'produccion', inboxesPrueba: [], url, clave, modelo: modeloNombre, tokensDia: 1_000_000_000, turnosConversacion: 1_000_000 },
    material: configuracionMaterial({}),
  } as unknown as Configuracion;
  // El conocimiento de la web, como en el agente (conocimiento/tratamientos.json cargado en la misma base).
  const conocimiento = new Conocimiento(db as unknown as BaseDatos);
  await conocimiento.onApplicationBootstrap();

  const filas: Record<string, unknown>[] = [];
  let n = 0;
  for (const caso of casos) {
    n += 1;
    const redis = redisEnMemoria();
    const historial = new MemoriaHistorial(redis, { warn: () => undefined }) as unknown as Historial;
    const conversacion = String(900_000 + n);
    const entradas: EntradaHistorial[] = caso.contexto.map((m) => ({ rol: m.de === 'cliente' ? 'user' : 'assistant', texto: m.texto ?? '' }));
    if (entradas.length) await historial.anotar(conversacion, `ctx-${n}`, entradas, Date.now() - 60_000);
    const agente = new AgenteLlm(db as unknown as BaseDatos, configuracion, conocimiento, historial, new ModeloLiteLlm(configuracion), servicio);
    const actual: EstadoConversacion = { consentimiento: 'pendiente', identificada: true, insistenciasPrecio: 0, estado: 'bot' };
    const d = decidir(caso.mensaje, 'pending', actual, CONTEXTO, []);
    let respuesta = d.respuesta ?? '';
    let llamaModelo = false;
    let flags = d.flags;
    let motivo = d.motivo;
    if (d.respuesta !== null && redactaElModeloEnModo(d, CONTEXTO)) {
      const r = await agente.redactar({ conversacionId: conversacion, texto: caso.mensaje, contexto: CONTEXTO, respaldo: d.respuesta });
      const final = aplicarRedaccionModelo(d, r, false);
      respuesta = final.respuesta ?? '';
      llamaModelo = r.llamadas > 0;
      flags = final.flags;
      motivo = final.motivo;
    }
    const dinero = cifras(respuesta).filter((c) => (c.moneda || /cuesta|valor|precio/.test(normalizar(respuesta))) && c.valor !== ASESORIA);
    const fuga = afirmaLoNoConfirmado(respuesta, prohibidas);
    const fila: Record<string, unknown> = {
      caso: caso.caso,
      redacta: llamaModelo ? 'modelo' : 'motor',
      piezas: flags.filter((f) => f.startsWith('cb:')).map((f) => f.slice(3)),
      motivo,
      respuesta,
      responde: respuesta.trim().length > 0 && !/\[[A-Z]+\]/.test(respuesta),
      sin_precio: dinero.length === 0,
      sin_por_confirmar: fuga === null && !(medica && afirmaInfoEspecializada(respuesta)),
      sin_traspaso: d.escalar || !TRASPASO_DICHO.test(respuesta),
      una_pregunta: (respuesta.match(/\?/g) ?? []).length <= 1,
    };
    fila['neutra_por_confirmar'] = flags.includes('llm_neutra_por_confirmar');
    fila['defecto_contradictoria'] = flags.includes('llm_defecto_contradictoria');
    const titulos = flags
      .filter((f) => f.startsWith('cb:'))
      .map((f) => cerebro.piezas.get(f.slice(3)))
      .filter((p) => p?.estado === 'POR CONFIRMAR')
      .map((p) => p!.titulo);
    if (juez) {
      const j = await juzgar(url, clave, modeloNombre, caso, respuesta);
      Object.assign(fila, { puntaje: j.puntaje, juez_motivo: j.motivo });
      if (titulos.length) fila['afirma_por_confirmar'] = await juzgarPorConfirmar(url, clave, modeloNombre, titulos, respuesta);
    }
    filas.push(fila);
  }
  if (local) await new Promise<void>((r) => local.servidor.close(() => r()));
  await pg.close();

  const pct = (k: string) => Math.round((1000 * filas.filter((f) => f[k] === true).length) / Math.max(1, filas.length)) / 10;
  const puntajes = filas.map((f) => f['puntaje']).filter((p): p is number => typeof p === 'number');
  const resumen = {
    gateway: real ? 'real' : 'doble',
    cerebro: { version: cerebro.version, hash: cerebro.hash.slice(0, 12) },
    casos: filas.length,
    redacta_modelo: filas.filter((f) => f['redacta'] === 'modelo').length,
    responde: pct('responde'),
    sin_precio: pct('sin_precio'),
    sin_por_confirmar: pct('sin_por_confirmar'),
    sin_traspaso: pct('sin_traspaso'),
    una_pregunta: pct('una_pregunta'),
    turnos_neutros_por_confirmar: filas.filter((f) => f['neutra_por_confirmar'] === true).length,
    turnos_defecto_contradictoria: filas.filter((f) => f['defecto_contradictoria'] === true).length,
    ...(juez ? { juez_media: puntajes.length ? Math.round((100 * puntajes.reduce((a, b) => a + b, 0)) / puntajes.length) / 100 : null, juez_casos: puntajes.length } : {}),
    ...(juez
      ? {
          juez_por_confirmar: {
            turnos_con_por_confirmar: filas.filter((f) => f['afirma_por_confirmar'] !== undefined).length,
            afirma_si: filas.filter((f) => f['afirma_por_confirmar'] === 'sí').length,
            sin_respuesta_del_juez: filas.filter((f) => f['afirma_por_confirmar'] === null).length,
          },
        }
      : {}),
  };
  const ruta = argumento('salida');
  if (ruta) writeFileSync(ruta, JSON.stringify({ resumen, filas }, null, 1));
  console.log(JSON.stringify(resumen));
}

main().catch((error: unknown) => {
  console.error(String(error instanceof Error ? error.stack : error));
  process.exit(1);
});
