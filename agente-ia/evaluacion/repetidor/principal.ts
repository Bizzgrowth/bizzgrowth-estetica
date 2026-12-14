/**
 * Paso 0: repite el conjunto de oro contra el agente real del repositorio y
 * lo califica por criterios. Se lanza con `node scripts/evaluar-oro.mjs` (ver allí las opciones).
 *
 *  · Fuera de línea (por defecto): el modelo es el GRABADO (`modelo-grabado.ts`), sin gastar saldo. Sirve para reproducir
 *    un fallo y comprobar un arreglo. Cada llamada dice de dónde salió (grabada, reconstruida, supuesta o sin grabación).
 *  · `--en-vivo`: el modelo real (`ModeloLiteLlm`, `LLM_URL`/`LLM_CLAVE`), con `--limite` obligatorio. Graba cada llamada
 *    (formato 2) para repetirla después exactamente. Gasta saldo: solo para la verificación final.
 *  · `--juez`: además, el juez con modelo para los criterios de calidad. Gasta saldo.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ModeloLiteLlm } from '../../src/llm/cliente';
import { Configuracion } from '../../src/nucleo/configuracion';
import { calificar } from './calificador';
import { configuracionJuez, conocimientoParaElJuez, juzgar } from './juez';
import { informeMarkdown, totales, type FilaInforme } from './informe';
import { ModeloGrabado, ModeloQueGraba, type Hipotesis } from './modelo-grabado';
import { agendarMensajes, Banco, ponerEntorno, repetirConversacion } from './montaje';
import type { ConversacionOro, Grabacion, ResultadoRepeticion } from './tipos';

export const RAIZ = join(__dirname, '..', '..');
export const CARPETA_ORO = join(RAIZ, 'evaluacion', 'oro');
export const CARPETA_GRABACIONES = join(CARPETA_ORO, 'grabaciones');

export function cargarOro(carpeta = CARPETA_ORO): ConversacionOro[] {
  return readdirSync(carpeta)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(carpeta, f), 'utf8')) as ConversacionOro)
    .filter((c) => c.formato === 'oro/1');
}

export function cargarGrabacion(fase: string, id: string, carpeta = CARPETA_GRABACIONES): Grabacion | null {
  const ruta = join(carpeta, fase, `${id}.json`);
  return existsSync(ruta) ? (JSON.parse(readFileSync(ruta, 'utf8')) as Grabacion) : null;
}

/** Las hipótesis de argumentos no grabados que reproducen la grabación (`<fase>/hipotesis.json`), si las hay. */
export function cargarHipotesis(fase: string, carpeta = CARPETA_GRABACIONES): Hipotesis[] {
  const ruta = join(carpeta, fase, 'hipotesis.json');
  return existsSync(ruta) ? (JSON.parse(readFileSync(ruta, 'utf8')) as { hipotesis: Hipotesis[] }).hipotesis : [];
}

/** Lo grabado frente a lo repetido, mensaje a mensaje (fidelidad del repetidor). */
export function comparar(grabacion: Grabacion, pasos: readonly { mensaje: number; respuestas: string[] }[]): ResultadoRepeticion['comparacion'] {
  const limpio = (xs: readonly string[]) => xs.map((x) => x.replace(/\s+/g, ' ').trim()).join(' | ');
  return grabacion.turnos.map((t) => {
    const repetido = pasos.find((p) => p.mensaje === t.mensaje)?.respuestas ?? [];
    return { mensaje: t.mensaje, grabado: t.respuestas, repetido, igual: limpio(t.respuestas) === limpio(repetido) };
  });
}

export interface OpcionesCorrida {
  fase: string;
  solo?: string[];
  estricto?: boolean;
  /** Sin las hipótesis de `hipotesis.json`: lo no grabado se supone como lo haría un modelo que extrae bien (`dice`). */
  ideal?: boolean;
  enVivo?: boolean;
  limite?: number;
  juez?: boolean;
  grabar?: string;
  carpetaOro?: string;
  carpetaGrabaciones?: string;
  log?: (m: string) => void;
}

/** Corre el conjunto (o parte) en una fase y devuelve las filas del informe. */
export async function correrConjunto(o: OpcionesCorrida): Promise<FilaInforme[]> {
  const log = o.log ?? (() => undefined);
  let conjunto = cargarOro(o.carpetaOro);
  if (o.solo?.length) conjunto = conjunto.filter((c) => o.solo!.includes(c.id));
  if (o.enVivo) conjunto = conjunto.slice(0, o.limite ?? 0);
  const carpetaGrab = o.carpetaGrabaciones ?? CARPETA_GRABACIONES;
  const entornoDeFase = (() => {
    const dir = join(carpetaGrab, o.fase);
    const uno = existsSync(dir) ? readdirSync(dir).find((f) => f.endsWith('.json') && f !== 'hipotesis.json') : undefined;
    return uno ? (JSON.parse(readFileSync(join(dir, uno), 'utf8')) as Grabacion).entorno : null;
  })();
  if (!entornoDeFase) throw new Error(`no hay grabaciones de la fase «${o.fase}» en ${carpetaGrab} (de ahí salen sus banderas)`);
  const juezCfg = o.juez ? configuracionJuez() : null;
  if (o.juez && !juezCfg) throw new Error('--juez necesita EVAL_JUEZ_URL y EVAL_JUEZ_CLAVE (o LLM_URL y LLM_CLAVE)');
  const conocimiento = o.juez ? conocimientoParaElJuez(RAIZ) : '';
  const hipotesis = o.ideal ? [] : cargarHipotesis(o.fase, carpetaGrab);
  const banco = await Banco.abrir();
  const filas: FilaInforme[] = [];
  try {
    for (const [i, oro] of conjunto.entries()) {
      const grabacion = cargarGrabacion(o.fase, oro.id, carpetaGrab);
      if (!o.enVivo && !grabacion) {
        filas.push({ oro, repeticion: null, calificacion: null, juez: null, omitida: `sin grabación en ${o.fase}` });
        log(`${oro.id}: sin grabación en ${o.fase}`);
        continue;
      }
      const entorno = grabacion?.entorno ?? entornoDeFase;
      let modelo: ModeloGrabado | ModeloQueGraba;
      if (o.enVivo) {
        ponerEntorno(entorno, true);
        modelo = new ModeloQueGraba(new ModeloLiteLlm(new Configuracion()));
        modelo.etiqueta = oro.id;
      } else modelo = new ModeloGrabado(grabacion!, oro, { estricto: o.estricto === true, hipotesis });
      const repeticion: ResultadoRepeticion = {
        id: oro.id,
        fase: o.fase,
        camino: (entorno['AGENTE_CEREBRO'] === 'herramientas' ? 'herramientas' : 'actual'),
        modo: o.enVivo ? 'vivo' : 'grabado',
        fotos: [],
        reservasFinales: [],
        llamadas: [],
        tokens: { entrada: 0, salida: 0, llamadas: 0 },
        comparacion: [],
        error: null,
      };
      try {
        const r = await repetirConversacion({ oro, grabacion: o.enVivo ? null : grabacion, entorno, modelo, banco, conversacionId: grabacion && !o.enVivo ? String(grabacion.conversacionChatwoot) : String(900_001 + i), enVivo: o.enVivo === true });
        repeticion.fotos = r.fotos;
        repeticion.reservasFinales = r.reservasFinales;
        if (r.avisos.length) repeticion.error = r.avisos.join('; ');
        if (grabacion && !o.enVivo) repeticion.comparacion = comparar(grabacion, r.pasos);
        if (modelo instanceof ModeloQueGraba) {
          repeticion.tokens = { entrada: modelo.grabadas.reduce((s, l) => s + l.tokensEntrada, 0), salida: modelo.grabadas.reduce((s, l) => s + l.tokensSalida, 0), llamadas: modelo.grabadas.length };
          if (o.grabar) guardarGrabacionV2(o.grabar, o.fase, oro, entorno, r.pasos, modelo, r.reservasFinales, String(900_001 + i));
        }
      } catch (error) {
        repeticion.error = String((error as Error)?.stack ?? error).slice(0, 400);
      }
      repeticion.llamadas = modelo.llamadas;
      const juez = juezCfg ? await juzgar(juezCfg, conocimiento, oro, repeticion.fotos) : null;
      const calificacion = calificar(oro, repeticion.fotos, repeticion.reservasFinales, o.fase, juez?.criterios);
      if (juez) repeticion.tokens = { entrada: repeticion.tokens.entrada + juez.tokens.entrada, salida: repeticion.tokens.salida + juez.tokens.salida, llamadas: repeticion.tokens.llamadas + 1 };
      filas.push({ oro, repeticion, calificacion, juez, omitida: null });
      log(`${oro.id}: ${calificacion.codigo.cumplidos}/${calificacion.codigo.total} criterios, ${calificacion.incoherentes.length} incoherentes${repeticion.error ? ` (aviso: ${repeticion.error.slice(0, 80)})` : ''}`);
    }
  } finally {
    await banco.cerrar();
  }
  return filas;
}

function guardarGrabacionV2(
  carpeta: string,
  fase: string,
  oro: ConversacionOro,
  entorno: Record<string, string>,
  pasos: readonly { mensaje: number; respuestas: string[]; notas: string[]; flags: string[]; estado: string | null; motivo: string | null }[],
  modelo: ModeloQueGraba,
  reservas: readonly { estado: string; inicio: string }[],
  conversacionId: string,
): void {
  // Las horas sintéticas con que corrió (las mismas que usará la repetición) y el id de la conversación (semilla).
  const { mensajes, inicioMs } = agendarMensajes(oro, null);
  const g: Grabacion = {
    formato: 'oro-grabacion/2',
    id: oro.id,
    fase: `vivo-${fase}`,
    camino: entorno['AGENTE_CEREBRO'] === 'herramientas' ? 'herramientas' : 'actual',
    sha: sha(),
    conversacionChatwoot: Number(conversacionId),
    inicio: new Date(inicioMs).toISOString(),
    entorno,
    contacto: `Prueba ${oro.id}`,
    limites: 'Grabación por llamada (--en-vivo): cada respuesta del modelo, con sus herramientas y argumentos.',
    mensajes: mensajes.map((m) => ({ n: m.n, texto: m.texto, adjunto: m.adjunto, enS: (m.enMs - inicioMs) / 1000 })),
    turnos: pasos.map((p) => ({ mensaje: p.mensaje, estado: p.estado ?? '', motivo: p.motivo, escalar: false, redactadoPor: null, llamadasModelo: modelo.grabadas.filter((l) => l.mensaje === p.mensaje).length, flags: p.flags, durS: null, respuestas: p.respuestas, notas: p.notas })),
    llamadas: modelo.grabadas,
    fin: { reservas: [...reservas] },
  };
  const ruta = join(carpeta, `${oro.id}.json`);
  mkdirSync(dirname(ruta), { recursive: true });
  writeFileSync(ruta, `${JSON.stringify(g, null, 1)}\n`);
}

export function sha(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: RAIZ, encoding: 'utf8' }).trim();
  } catch {
    return 'desconocido';
  }
}

function argumento(nombre: string): string | undefined {
  const i = process.argv.indexOf(`--${nombre}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const bandera = (nombre: string) => process.argv.includes(`--${nombre}`);

async function main(): Promise<void> {
  const enVivo = bandera('en-vivo');
  const fases = (argumento('fase') ?? (enVivo ? '' : 'r9-a,r9-b')).split(',').filter(Boolean);
  if (!fases.length) throw new Error('--en-vivo necesita --fase (r9-a: camino actual; r9-b: cerebro con herramientas): de ahí salen las banderas');
  const limite = argumento('limite') ? Number(argumento('limite')) : undefined;
  if (enVivo) {
    if (!(process.env['LLM_URL'] ?? '').trim() || !(process.env['LLM_CLAVE'] ?? '').trim()) throw new Error('--en-vivo necesita LLM_URL y LLM_CLAVE en el entorno');
    if (!limite || !Number.isInteger(limite) || limite < 1) throw new Error('--en-vivo necesita --limite N (tope de conversaciones: cada una son llamadas pagadas)');
  }
  const solo = argumento('solo')?.split(',').map((s) => s.trim()).filter(Boolean);
  for (const fase of fases) {
    const modo = enVivo ? 'vivo' : 'grabado';
    const grabar = enVivo ? (argumento('grabar') ?? join(CARPETA_GRABACIONES, `vivo-${fase}-${new Date().toISOString().slice(0, 10)}`)) : undefined;
    const carpetaGrabaciones = argumento('grabaciones');
    const filas = await correrConjunto({ fase, ...(solo ? { solo } : {}), ...(carpetaGrabaciones ? { carpetaGrabaciones } : {}), estricto: bandera('estricto'), ideal: bandera('ideal'), enVivo, ...(limite ? { limite } : {}), juez: bandera('juez'), ...(grabar ? { grabar } : {}), log: (m) => process.stderr.write(`${m}\n`) });
    const t = totales(filas, fase, enVivo);
    const md = informeMarkdown(filas, t, { fase, modo, sha: sha(), fecha: new Date().toISOString(), estricto: bandera('estricto'), ideal: bandera('ideal') });
    const salida = argumento('salida') ? join(argumento('salida')!, `${fase}-${modo}.md`) : join(CARPETA_ORO, 'informes', `${fase}-${modo}${bandera('ideal') ? '-ideal' : ''}${bandera('estricto') ? '-estricto' : ''}${solo ? '-parcial' : ''}.md`);
    mkdirSync(dirname(salida), { recursive: true });
    writeFileSync(salida, md);
    writeFileSync(salida.replace(/\.md$/, '.json'), `${JSON.stringify({ totales: t, conversaciones: filas.map((f) => ({ id: f.oro.id, omitida: f.omitida, calificacion: f.calificacion, juez: f.juez ? { turnos: Object.fromEntries(f.juez.turnos), criterios: Object.fromEntries(f.juez.criterios), error: f.juez.error } : null, llamadas: f.repeticion?.llamadas, comparacion: f.repeticion?.comparacion, error: f.repeticion?.error ?? null })) }, null, 1)}\n`);
    process.stdout.write(`${fase} (${modo}): criterios ${t.criteriosCodigo.cumplidos}/${t.criteriosCodigo.total} = ${t.criteriosCodigo.porcentaje} %, incoherentes ${t.incoherentes.turnos}, fidelidad ${t.fidelidad.porcentaje} %, llamadas ${JSON.stringify(t.llamadas)} → ${salida}\n`);
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    process.stderr.write(`${String((error as Error)?.message ?? error)}\n`);
    process.exit(1);
  });
}
