/**
 * Paso 0: el informe del repetidor, por conversación y en total (Markdown y JSON). Los totales salen de los resultados,
 * nunca tecleados. Puro.
 */
import type { Calificacion } from './calificador';
import type { VeredictoJuez } from './juez';
import type { ConversacionOro, LlamadaRepetida, OrigenLlamada, ResultadoRepeticion } from './tipos';

export interface FilaInforme {
  oro: ConversacionOro;
  repeticion: ResultadoRepeticion | null;
  calificacion: Calificacion | null;
  juez: VeredictoJuez | null;
  /** Por qué no se repitió (sin grabación para esta fase). */
  omitida: string | null;
}

export interface Totales {
  conversaciones: number;
  repetidas: number;
  omitidas: number;
  criteriosCodigo: { cumplidos: number; total: number; porcentaje: number; noAplican: number };
  criteriosJuez: { cumplidos: number; total: number; sinVeredicto: number };
  incoherentes: { turnos: number; conversaciones: string[]; porCodigo: Record<string, string[]> };
  llamadas: Record<OrigenLlamada, number>;
  fidelidad: { iguales: number; total: number; porcentaje: number };
  contraR9: number;
  referenciaR9: { respuestas: number; cOA: number; x: number; porcentaje: number } | null;
  juez: { respuestas: number; cOA: number; x: number; porcentaje: number } | null;
  tokens: { entrada: number; salida: number; llamadas: number; porConversacion: number } | null;
  /**
   * R10 (F3): cómo llegó la respuesta final del cerebro en cada turno (marca `cerebro:formato=…`): JSON a la primera, JSON
   * al pedirlo otra vez, texto plano o cortado; y el % con JSON válido.
   */
  formatos: { json: number; json_reintento: number; texto: number; cortado: number; total: number; porcentajeJson: number };
}

const pct = (a: number, b: number) => (b ? Math.round((1000 * a) / b) / 10 : 0);

export function totales(filas: readonly FilaInforme[], fase: string, vivo: boolean): Totales {
  const hechas = filas.filter((f) => f.calificacion && f.repeticion);
  const llamadas: Record<OrigenLlamada, number> = { grabada: 0, reconstruida: 0, supuesta: 0, sin_grabacion: 0 };
  for (const f of hechas) for (const l of f.repeticion!.llamadas) llamadas[l.origen] += 1;
  const porCodigo: Record<string, string[]> = {};
  let turnosIncoherentes = 0;
  for (const f of hechas) {
    turnosIncoherentes += f.calificacion!.incoherentes.length;
    for (const i of f.calificacion!.invariantes) (porCodigo[i.codigo] ??= []).push(`${f.oro.id} T${i.turno}`);
  }
  const comparadas = hechas.flatMap((f) => f.repeticion!.comparacion);
  const letras = hechas.flatMap((f) => (f.oro.referencia[fase]?.notas ?? '').split(/\s+/).filter((x) => /^[CAIX]$/.test(x)));
  const notasJuez = hechas.flatMap((f) => [...(f.juez?.turnos.values() ?? [])].map((t) => t.nota));
  const cod = hechas.reduce((s, f) => ({ c: s.c + f.calificacion!.codigo.cumplidos, t: s.t + f.calificacion!.codigo.total, n: s.n + f.calificacion!.codigo.noAplican }), { c: 0, t: 0, n: 0 });
  const jz = hechas.reduce((s, f) => ({ c: s.c + f.calificacion!.juez.cumplidos, t: s.t + f.calificacion!.juez.total, n: s.n + f.calificacion!.juez.sinVeredicto }), { c: 0, t: 0, n: 0 });
  const formatos = { json: 0, json_reintento: 0, texto: 0, cortado: 0 };
  for (const f of hechas) {
    for (const foto of f.repeticion!.fotos) {
      for (const marca of new Set(foto.flags)) {
        const k = marca.startsWith('cerebro:formato=') ? marca.slice('cerebro:formato='.length) : null;
        if (k === 'json' || k === 'json_reintento' || k === 'texto' || k === 'cortado') formatos[k] += 1;
      }
    }
  }
  const totalFormatos = formatos.json + formatos.json_reintento + formatos.texto + formatos.cortado;
  const tok = hechas.reduce((s, f) => ({ e: s.e + f.repeticion!.tokens.entrada, s: s.s + f.repeticion!.tokens.salida, l: s.l + f.repeticion!.tokens.llamadas }), { e: 0, s: 0, l: 0 });
  return {
    conversaciones: filas.length,
    repetidas: hechas.length,
    omitidas: filas.filter((f) => f.omitida).length,
    criteriosCodigo: { cumplidos: cod.c, total: cod.t, porcentaje: pct(cod.c, cod.t), noAplican: cod.n },
    criteriosJuez: { cumplidos: jz.c, total: jz.t, sinVeredicto: jz.n },
    incoherentes: { turnos: turnosIncoherentes, conversaciones: hechas.filter((f) => f.calificacion!.incoherentes.length).map((f) => f.oro.id), porCodigo },
    llamadas,
    fidelidad: { iguales: comparadas.filter((c) => c.igual).length, total: comparadas.length, porcentaje: pct(comparadas.filter((c) => c.igual).length, comparadas.length) },
    contraR9: hechas.reduce((s, f) => s + f.calificacion!.contraR9.length, 0),
    referenciaR9: letras.length ? { respuestas: letras.length, cOA: letras.filter((l) => l === 'C' || l === 'A').length, x: letras.filter((l) => l === 'X').length, porcentaje: pct(letras.filter((l) => l === 'C' || l === 'A').length, letras.length) } : null,
    juez: notasJuez.length ? { respuestas: notasJuez.length, cOA: notasJuez.filter((l) => l === 'C' || l === 'A').length, x: notasJuez.filter((l) => l === 'X').length, porcentaje: pct(notasJuez.filter((l) => l === 'C' || l === 'A').length, notasJuez.length) } : null,
    formatos: { ...formatos, total: totalFormatos, porcentajeJson: pct(formatos.json + formatos.json_reintento, totalFormatos) },
    tokens: vivo ? { entrada: tok.e, salida: tok.s, llamadas: tok.l, porConversacion: hechas.length ? Math.round((tok.e + tok.s) / hechas.length) : 0 } : null,
  };
}

function resumenLlamadas(l: readonly LlamadaRepetida[]): string {
  const c = (o: OrigenLlamada) => l.filter((x) => x.origen === o).length;
  return `${c('grabada')}/${c('reconstruida')}/${c('supuesta')}/${c('sin_grabacion')}`;
}

export function informeMarkdown(filas: readonly FilaInforme[], t: Totales, cabecera: { fase: string; modo: string; sha: string; fecha: string; estricto: boolean; ideal?: boolean }): string {
  const L: string[] = [];
  L.push(`# Conjunto de oro · ${cabecera.fase} · ${cabecera.modo}`);
  L.push('');
  L.push(`- Código: \`${cabecera.sha}\`. Generado: ${cabecera.fecha}. Modelo: ${cabecera.modo === 'vivo' ? 'real (gasta saldo)' : `grabado${cabecera.estricto ? ', estricto (sin argumentos supuestos)' : cabecera.ideal ? ', ideal (sin hipótesis: lo no grabado como un modelo que extrae bien)' : ', con las hipótesis de hipotesis.json'}`}.`);
  L.push(`- Conversaciones: ${t.conversaciones} (repetidas ${t.repetidas}, sin grabación para esta fase ${t.omitidas}).`);
  L.push(`- **Criterios de código cumplidos: ${t.criteriosCodigo.cumplidos}/${t.criteriosCodigo.total} = ${t.criteriosCodigo.porcentaje} %** (no aplican ${t.criteriosCodigo.noAplican}: «aparta la opción n» o «el miércoles» sin una lista que lo ofreciera antes).`);
  L.push(`- Criterios del juez: ${t.criteriosJuez.total ? `${t.criteriosJuez.cumplidos}/${t.criteriosJuez.total} (sin veredicto ${t.criteriosJuez.sinVeredicto})` : `${t.criteriosJuez.total} evaluados`}${t.criteriosJuez.sinVeredicto === t.criteriosJuez.total ? ' (sin `--juez`)' : ''}.`);
  L.push(`- **Incoherentes (turnos con una invariante rota): ${t.incoherentes.turnos}** en ${t.incoherentes.conversaciones.length} conversaciones.`);
  for (const [k, v] of Object.entries(t.incoherentes.porCodigo)) L.push(`  - ${k}: ${v.length} (${v.join(', ')})`);
  if (t.juez) L.push(`- Juez por respuesta: C+A ${t.juez.cOA}/${t.juez.respuestas} = ${t.juez.porcentaje} %, X ${t.juez.x}.`);
  if (t.referenciaR9) L.push(`- Referencia R9 de esta fase (calificación humana de la corrida en vivo): C+A ${t.referenciaR9.cOA}/${t.referenciaR9.respuestas} = ${t.referenciaR9.porcentaje} %, X ${t.referenciaR9.x}.`);
  if (t.formatos.total) L.push(`- Respuesta final del cerebro (por turno): JSON ${t.formatos.json}, JSON al pedirlo otra vez ${t.formatos.json_reintento}, texto plano ${t.formatos.texto}, cortada ${t.formatos.cortado} → **JSON válido ${t.formatos.porcentajeJson} %**${cabecera.modo !== 'vivo' ? ' (fuera de línea, el JSON al pedirlo otra vez es SUPUESTO: la grabación no lo tiene)' : ''}.`);
  L.push(`- Llamadas al modelo: grabadas ${t.llamadas.grabada}, reconstruidas ${t.llamadas.reconstruida}, supuestas ${t.llamadas.supuesta}, sin grabación ${t.llamadas.sin_grabacion}.`);
  if (cabecera.modo !== 'vivo') L.push(`- Fidelidad (mensajes cuya respuesta repetida es idéntica a la grabada): ${t.fidelidad.iguales}/${t.fidelidad.total} = ${t.fidelidad.porcentaje} %.`);
  if (cabecera.modo !== 'vivo') L.push('- Límites de la grabación por turno (R9, formato 1): no tiene los argumentos de las herramientas (se reconstruyen de las marcas o se suponen; columna g/r/s/sin), ni las candidatas que el revisor rechazó, ni lo que devolvió el CRM a `buscar_servicio` y `datos_negocio` (la repetición usa el respaldo local del catálogo y la ficha). Lo que no coincide con lo grabado sale en «Fidelidad» y en el detalle.');
  L.push(`- Criterios de código que fallan en turnos que R9 calificó C: ${t.contraR9}.`);
  L.push(t.tokens ? `- Tokens: entrada ${t.tokens.entrada}, salida ${t.tokens.salida}, ${t.tokens.llamadas} llamadas; ${t.tokens.porConversacion} por conversación.` : '- Tokens: no aplica fuera de línea (el modelo grabado no gasta).');
  L.push('');
  L.push('## Por conversación');
  L.push('');
  L.push('| Id | Criterios de código | Incoherentes (turnos) | R9 (esta fase) | Llamadas g/r/s/sin | Fidelidad |');
  L.push('|---|---|---|---|---|---|');
  for (const f of filas) {
    if (!f.calificacion || !f.repeticion) {
      L.push(`| ${f.oro.id} | — | — | ${f.oro.referencia[cabecera.fase]?.notas ?? '—'} | — | ${f.omitida ?? f.repeticion?.error ?? 'no se repitió'} |`);
      continue;
    }
    const c = f.calificacion;
    const fid = f.repeticion.comparacion;
    L.push(
      `| ${f.oro.id} | ${c.codigo.cumplidos}/${c.codigo.total} (${pct(c.codigo.cumplidos, c.codigo.total)} %) | ${c.incoherentes.length ? c.incoherentes.map((n) => `T${n}`).join(' ') : '0'} | ${f.oro.referencia[cabecera.fase]?.notas ?? '—'} | ${resumenLlamadas(f.repeticion.llamadas)} | ${fid.length ? `${fid.filter((x) => x.igual).length}/${fid.length}` : '—'} |`,
    );
  }
  L.push('');
  L.push('## Detalle de lo que falla');
  for (const f of filas) {
    if (!f.calificacion || !f.repeticion) continue;
    const fallos = f.calificacion.criterios.filter((c) => c.cumple === false);
    const sin = f.repeticion.llamadas.filter((l) => l.origen === 'sin_grabacion');
    if (!fallos.length && !f.calificacion.invariantes.length && !sin.length && !f.repeticion.error) continue;
    L.push('');
    L.push(`### ${f.oro.id} · ${f.oro.titulo}`);
    if (f.repeticion.error) L.push(`- Error: ${f.repeticion.error}`);
    for (const c of fallos) L.push(`- T${c.turno} \`${c.criterio.tipo}\`: ${c.detalle}`);
    for (const i of f.calificacion.invariantes) L.push(`- T${i.turno} **${i.codigo}**: ${i.detalle}`);
    for (const r of f.calificacion.contraR9) L.push(`- T${r.turno} contra R9 (C): \`${r.criterio}\` — ${r.detalle}`);
    for (const l of sin) L.push(`- mensaje ${l.mensaje}: llamada ${l.rol} sin grabación — ${l.detalle}`);
  }
  L.push('');
  return L.join('\n');
}
