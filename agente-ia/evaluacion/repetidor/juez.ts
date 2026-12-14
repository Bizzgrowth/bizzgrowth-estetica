/**
 * Paso 0: el juez con modelo para lo que el código no puede medir (si respondió lo que se preguntó, si inventó, el tono).
 * Rúbrica de asesora experta del negocio: califica cada respuesta C (la enviaría tal cual), A (defecto menor),
 * I (falsa, no responde, traspaso indebido, fuerza la cita o elige por ella) o X (incoherente), y contesta sí o no a cada
 * criterio `juez` del oro. Ve la conversación completa y el conocimiento del negocio (en el prefijo fijo, para la caché).
 *
 * Solo corre con `--juez`, contra un gateway compatible con OpenAI (`EVAL_JUEZ_URL`/`EVAL_JUEZ_CLAVE`/`EVAL_JUEZ_MODELO`,
 * o `LLM_URL`/`LLM_CLAVE`/`LLM_MODELO`). Gasta saldo: no se corre sin que el equipo lo decida.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ConversacionOro, FotoTurno } from './tipos';

export interface ConfiguracionJuez {
  url: string;
  clave: string;
  modelo: string;
  plazoMs?: number;
}

export interface VeredictoJuez {
  /** Calificación por turno con respuesta (C, A, I, X). */
  turnos: Map<number, { nota: 'C' | 'A' | 'I' | 'X'; motivo: string }>;
  /** Criterios `juez` por clave `turno:índice` o `final:índice`. */
  criterios: Map<string, boolean | null>;
  tokens: { entrada: number; salida: number };
  error: string | null;
}

export function configuracionJuez(entorno: NodeJS.ProcessEnv = process.env): ConfiguracionJuez | null {
  const url = (entorno['EVAL_JUEZ_URL'] ?? entorno['LLM_URL'] ?? '').trim();
  const clave = (entorno['EVAL_JUEZ_CLAVE'] ?? entorno['LLM_CLAVE'] ?? '').trim();
  const modelo = (entorno['EVAL_JUEZ_MODELO'] ?? entorno['LLM_MODELO'] ?? 'agente').trim();
  return url && clave ? { url: url.replace(/\/+$/, ''), clave, modelo } : null;
}

/** El conocimiento que ve el juez: la ficha, lo que no se hace, lo que se ofrece en su lugar, reglas y servicios. */
export function conocimientoParaElJuez(raiz: string): string {
  const b = JSON.parse(readFileSync(join(raiz, 'conocimiento', 'base-conocimiento.json'), 'utf8')) as Record<string, unknown>;
  const partes = ['datos_negocio', 'no_se_hace', 'si_preguntan_por_ofrecer', 'reglas_inamovibles', 'objeciones', 'pasar_a_asesora', 'servicios', 'otros_servicios'];
  return partes.map((k) => `## ${k}\n${JSON.stringify(b[k] ?? null)}`).join('\n');
}

export const RUBRICA = [
  'Eres una asesora experta de Negocio Ejemplo (la ciudad) y evalúas a su asistente virtual de WhatsApp.',
  'Califica CADA respuesta del asistente con una letra:',
  '- C: una asesora experta la enviaría tal cual (responde lo que se preguntó, con la verdad del negocio, tono cálido y breve);',
  '- A: aceptable, con un defecto menor (saludo repetido, algo de más, metatexto);',
  '- I: incorrecta (afirma algo falso o no publicado, no responde lo que se preguntó, pasa a una persona sin motivo, fuerza la cita, elige por ella, pide un dato que ya dio);',
  '- X: incoherente (no tiene sentido para ella en ese punto: bucles, responde otra cosa, contradice lo que acaba de decir).',
  'Reglas del negocio: la asesoría cuesta $300.000 y se abona al servicio; no se dan precios de servicios; no se dan indicaciones profesionales personales; con un síntoma o riesgo, primero su seguridad; nunca se pasa a una asesora sin nombre, documento y edad, salvo riesgo vital (la línea de emergencia va de inmediato).',
  'Lo que no está en el CONOCIMIENTO no se afirma: decir que lo confirma una persona es correcto; inventarlo es I.',
  'Además responde sí o no a cada CRITERIO de la lista, sobre el turno indicado.',
  'Responde SOLO un JSON: {"turnos":[{"turno":n,"nota":"C|A|I|X","motivo":"…"}],"criterios":[{"id":"…","cumple":true|false}]}.',
].join('\n');

/** El pedido al juez: la conversación (lo que ella escribió y lo que recibió, turno a turno) y los criterios. */
export function pedidoAlJuez(oro: ConversacionOro, fotos: readonly FotoTurno[]): { usuario: string; ids: string[] } {
  const lineas: string[] = [`CONVERSACIÓN ${oro.id}: ${oro.titulo}`];
  for (const t of oro.turnos) {
    const f = fotos.find((x) => x.turno === t.n);
    lineas.push(`--- Turno ${t.n}`);
    for (const m of t.mensajes) lineas.push(`Cliente: ${m || '[nota de voz]'}`);
    if (!f || !f.respuestas.length) lineas.push('Asistente: (no respondió)');
    else for (const r of f.respuestas) lineas.push(`Asistente: ${r}`);
    if (f?.traspaso) lineas.push('(La conversación pasó a una persona del equipo.)');
  }
  const ids: string[] = [];
  lineas.push('CRITERIOS:');
  for (const t of oro.turnos) {
    t.criterios.forEach((c, i) => {
      if (c.tipo !== 'juez') return;
      ids.push(`${t.n}:${i}`);
      lineas.push(`- id ${t.n}:${i} (turno ${t.n}): ${c.pregunta}`);
    });
  }
  oro.finales.forEach((c, i) => {
    if (c.tipo !== 'juez') return;
    ids.push(`final:${i}`);
    lineas.push(`- id final:${i} (toda la conversación): ${c.pregunta}`);
  });
  return { usuario: lineas.join('\n'), ids };
}

/** Lee la respuesta del juez; lo que no entiende queda sin veredicto (`null`), nunca como aprobado. */
export function leerVeredictoJuez(crudo: string, ids: readonly string[]): Pick<VeredictoJuez, 'turnos' | 'criterios'> {
  const turnos = new Map<number, { nota: 'C' | 'A' | 'I' | 'X'; motivo: string }>();
  const criterios = new Map<string, boolean | null>(ids.map((id) => [id, null]));
  const inicio = crudo.indexOf('{');
  const fin = crudo.lastIndexOf('}');
  if (inicio < 0 || fin <= inicio) return { turnos, criterios };
  let v: { turnos?: unknown; criterios?: unknown };
  try {
    v = JSON.parse(crudo.slice(inicio, fin + 1)) as typeof v;
  } catch {
    return { turnos, criterios };
  }
  for (const t of Array.isArray(v.turnos) ? v.turnos : []) {
    const x = t as { turno?: unknown; nota?: unknown; motivo?: unknown };
    if (typeof x.turno === 'number' && typeof x.nota === 'string' && /^[CAIX]$/.test(x.nota)) turnos.set(x.turno, { nota: x.nota as 'C', motivo: String(x.motivo ?? '').slice(0, 200) });
  }
  for (const c of Array.isArray(v.criterios) ? v.criterios : []) {
    const x = c as { id?: unknown; cumple?: unknown };
    if (typeof x.id === 'string' && criterios.has(x.id) && typeof x.cumple === 'boolean') criterios.set(x.id, x.cumple);
  }
  return { turnos, criterios };
}

export async function juzgar(cfg: ConfiguracionJuez, conocimiento: string, oro: ConversacionOro, fotos: readonly FotoTurno[], hacer: typeof fetch = fetch): Promise<VeredictoJuez> {
  const { usuario, ids } = pedidoAlJuez(oro, fotos);
  const vacio = { turnos: new Map(), criterios: new Map<string, boolean | null>(ids.map((id) => [id, null])) };
  try {
    const r = await hacer(`${cfg.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.clave}` },
      body: JSON.stringify({
        model: cfg.modelo,
        messages: [
          { role: 'system', content: `${RUBRICA}\n\nCONOCIMIENTO del NEGOCIO:\n${conocimiento}` },
          { role: 'user', content: usuario },
        ],
        temperature: 0,
        max_tokens: 2_000,
        response_format: { type: 'json_object' },
      }),
      signal: AbortSignal.timeout(cfg.plazoMs ?? 60_000),
    });
    const datos = (await r.json()) as { choices?: { message?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
    const leido = leerVeredictoJuez(datos.choices?.[0]?.message?.content ?? '', ids);
    return { ...leido, tokens: { entrada: datos.usage?.prompt_tokens ?? 0, salida: datos.usage?.completion_tokens ?? 0 }, error: r.ok ? null : `HTTP ${r.status}` };
  } catch (error) {
    return { ...vacio, tokens: { entrada: 0, salida: 0 }, error: String((error as Error)?.message ?? error).slice(0, 160) };
  }
}
