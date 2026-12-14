/*
 * ─── Revisión de datos por el agente ─────────────────────────────────────────────────────────────────────
 *
 * Lo corre quien opera, DENTRO del contenedor del agente (usa su red, su puerto y su token de servicio):
 *
 *   node dist/agente-ia/src/operacion/revisar-datos-conversaciones.js                    # simula, últimos 14 días
 *   node dist/agente-ia/src/operacion/revisar-datos-conversaciones.js --dias 7
 *   node dist/agente-ia/src/operacion/revisar-datos-conversaciones.js --ids 5290,5304
 *   node dist/agente-ia/src/operacion/revisar-datos-conversaciones.js --aplicar          # escribe en las fichas
 *
 * Por cada conversación llama `POST /interno/revisar-datos` (`src/http/revisar-datos.ts`): el AGENTE (el modelo con
 * registrar_datos) lee lo que el cliente escribió y registra en su ficha lo que falta. NUNCA le escribe al cliente ni
 * toca etiquetas, asignación ni el estado de la IA. `--simular` (por defecto): el modelo propone y no se escribe nada.
 * Imprime solo el número de la conversación y los NOMBRES de los campos (nunca un valor). Una conversación cada
 * `--pausa` segundos (2,5 por defecto): no compite con los turnos en vivo ni gasta el tope diario de golpe.
 */

interface Opciones {
  aplicar: boolean;
  dias: number;
  ids: string[] | null;
  pausaMs: number;
  url: string;
  token: string;
}

/** Los argumentos de la línea de órdenes. Pura (salvo el entorno que recibe). */
export function leerOpciones(argv: readonly string[], entorno: Readonly<Record<string, string | undefined>>): Opciones {
  const valor = (nombre: string): string | null => {
    const i = argv.indexOf(nombre);
    return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1]! : null;
  };
  if (argv.includes('--aplicar') && argv.includes('--simular')) throw new Error('Usa --simular o --aplicar, no los dos.');
  const dias = Number(valor('--dias') ?? 14);
  if (!Number.isInteger(dias) || dias < 1 || dias > 60) throw new Error('--dias debe ser un entero de 1 a 60.');
  const ids = valor('--ids')?.split(',').map((x) => x.trim()).filter(Boolean) ?? null;
  if (ids && !ids.every((x) => /^[1-9]\d{0,9}$/.test(x))) throw new Error('--ids: números de conversación de Chatwoot separados por comas.');
  const pausa = Number(valor('--pausa') ?? 2.5);
  if (!Number.isFinite(pausa) || pausa < 1 || pausa > 60) throw new Error('--pausa: segundos entre conversaciones, de 1 a 60.');
  const token = (entorno['AGENTE_TOKEN_SERVICIO'] ?? '').trim();
  if (!token) throw new Error('Falta AGENTE_TOKEN_SERVICIO (córrelo dentro del contenedor del agente).');
  const url = (entorno['AGENTE_URL_LOCAL'] ?? `http://127.0.0.1:${entorno['PORT'] ?? 4100}`).replace(/\/+$/, '');
  return { aplicar: argv.includes('--aplicar'), dias, ids, pausaMs: Math.round(pausa * 1000), url, token };
}

async function pedir<T>(o: Opciones, ruta: string, cuerpo: unknown): Promise<T> {
  const r = await fetch(`${o.url}/${ruta}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${o.token}` }, body: JSON.stringify(cuerpo), signal: AbortSignal.timeout(120_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return (await r.json()) as T;
}

const esperar = (ms: number) => new Promise((listo) => setTimeout(listo, ms));

async function principal(): Promise<void> {
  const o = leerOpciones(process.argv.slice(2), process.env);
  const ids = o.ids ?? (await pedir<{ conversaciones: string[] }>(o, 'interno/revisar-datos/lista', { dias: o.dias })).conversaciones;
  console.log(`${o.aplicar ? 'APLICAR' : 'SIMULAR'}: ${ids.length} conversaciones${o.ids ? '' : ` (últimos ${o.dias} días)`}, una cada ${o.pausaMs / 1000} s.`);
  const cuenta = { conCampos: 0, sinCampos: 0, omitidas: 0, errores: 0, campos: {} as Record<string, number>, tokens: 0 };
  for (const [i, id] of ids.entries()) {
    if (i > 0) await esperar(o.pausaMs);
    try {
      const r = await pedir<{ motivo: string | null; campos: string[]; rechazados: string[]; tokens: number }>(o, 'interno/revisar-datos', { conversacion: id, aplicar: o.aplicar });
      cuenta.tokens += r.tokens;
      if (r.motivo) {
        cuenta.omitidas += 1;
        console.log(`${id}\tomitida: ${r.motivo}`);
        continue;
      }
      if (r.campos.length) cuenta.conCampos += 1;
      else cuenta.sinCampos += 1;
      for (const c of r.campos) cuenta.campos[c] = (cuenta.campos[c] ?? 0) + 1;
      console.log(`${id}\t${r.campos.length} campos${r.campos.length ? `: ${r.campos.join(', ')}` : ''}${r.rechazados.length ? `\t(no aceptados: ${r.rechazados.join(', ')})` : ''}`);
    } catch (error) {
      cuenta.errores += 1;
      console.log(`${id}\terror: ${String((error as Error)?.message ?? error).slice(0, 60)}`);
    }
  }
  console.log(`Total: ${cuenta.conCampos} con campos ${o.aplicar ? 'escritos' : 'propuestos'}, ${cuenta.sinCampos} sin nada que registrar, ${cuenta.omitidas} omitidas, ${cuenta.errores} con error; ${cuenta.tokens} tokens.`);
  console.log(`Por campo: ${Object.entries(cuenta.campos).map(([k, n]) => `${k}=${n}`).join(' · ') || 'ninguno'}`);
}

if (require.main === module) {
  principal().catch((error: unknown) => {
    console.error(String((error as Error)?.message ?? error));
    process.exit(1);
  });
}
