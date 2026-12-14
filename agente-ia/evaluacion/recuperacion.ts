/**
 * Evaluación de la recuperación del cerebro, con la búsqueda
 * REAL del agente: PostgreSQL en proceso (PGlite) con las migraciones del
 * servicio, `cerebro_pieza` indexada por `indexarCerebro` y las consultas de
 * src/conocimiento/recuperar.ts. Nada de esto entra en la imagen.
 *
 * Los casos (1.290 de conversaciones apartadas, `conv % 10 == 0`) NO están en
 * el repositorio: se leen de la carpeta `eval/` del cerebro (olvido el
 * ). Las etiquetas salen de `etiquetas.jsonl` y se comprueba su
 * sha256 contra `etiquetas.sha256` antes de medir.
 *
 *   npx tsx evaluacion/recuperacion.ts --eval <carpeta eval del cerebro> [--cerebro <carpeta>] [--salida <json>]
 *
 * Acierto (las reglas de `eval/evaluar.py` del cerebro, fijadas antes de medir):
 *  · intención: la principal del caso está en las intenciones de la pieza;
 *  · tratamiento: caso «ninguno» → vale; si no, la pieza lo lista o lista la
 *    raíz de su familia. Laxo: «*» también vale. ESTRICTO: «*» no vale si el
 *    caso tiene un servicio concreto;
 *  · perfil: «general» → vale; si no, la pieza lo lista;
 *  · éxito@5: alguna de las 5 piezas cumple las tres.
 *
 * Tres medidas: `fijos` (las 5 piezas que más casos cubren, elegidas con los
 * propios casos, SIN buscar: la línea base que hay que superar), `antes` (la
 * búsqueda por texto con el mensaje, como `evaluar.py`) y `despues` (la
 * recuperación integrada: contexto, botones, intención, perfil y momento).
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cargarCerebro, type Cerebro, type Pieza } from '../src/conocimiento/cerebro';
import { indexarCerebro, type BaseIndexable } from '../src/conocimiento/cerebro-agente';
import { CONSULTA_CEREBRO, raizDeFamilia, recuperarPiezas, type Consultable, type TurnoAnterior } from '../src/conocimiento/recuperar';
import { normalizar } from '../src/motor/salida';
import { basePGlite } from '../test/apoyo';

interface Etiqueta {
  id: string;
  intencion: string;
  tratamiento: string;
  perfil_clave: string;
  momento: string;
}
interface Caso {
  id: string;
  t: string;
  texto: string;
  contexto: { t: string; de: 'negocio' | 'cliente'; texto: string }[];
}

function argumento(nombre: string, porDefecto?: string): string | undefined {
  const i = process.argv.indexOf(`--${nombre}`);
  return i >= 0 ? process.argv[i + 1] : porDefecto;
}

const K = 5;

/** ¿Cubre la pieza el caso? (las reglas de evaluar.py). */
export function cubre(p: Pieza, e: Etiqueta, cerebro: Cerebro, estricto: boolean): boolean {
  if (!p.intenciones.includes(e.intencion)) return false;
  if (e.tratamiento !== 'ninguno') {
    const raiz = raizDeFamilia(cerebro, e.tratamiento);
    let ok = p.tratamientos.includes(e.tratamiento) || (raiz !== null && p.tratamientos.includes(raiz));
    if (!ok && !estricto) ok = p.tratamientos.includes('*');
    if (!ok) return false;
  }
  if (e.perfil_clave !== 'general' && !p.perfiles.includes(e.perfil_clave)) return false;
  return true;
}

const conTexto = (texto: string) => texto.replace(/\[[A-Z]+\]/g, ' ').trim().length > 0;
const ms = (t: string) => Date.parse(`${t.replace(' ', 'T')}Z`);

/**
 * El caso como lo vería el agente: el mensaje, los últimos 8 turnos (el agente
 * lee 4 turnos de su historial más lo de Chatwoot), las horas sin actividad y
 * el perfil por estado (menor de edad: el agente lo guarda en la conversación
 * la primera vez que lo detecta, así que aquí se mira toda la conversación).
 */
function entradaDe(c: Caso) {
  const anteriores: TurnoAnterior[] = c.contexto.slice(-8).map((m) => ({ rol: m.de === 'cliente' ? 'cliente' : 'negocio', texto: m.texto ?? '' }));
  const ultimo = c.contexto.at(-1);
  const inactivaHoras = ultimo ? (ms(c.t) - ms(ultimo.t)) / 3_600_000 : null;
  return { texto: c.texto, anteriores, inactivaHoras: Number.isFinite(inactivaHoras) ? inactivaHoras : null };
}

function porcentaje(a: number, b: number): number {
  return b ? Math.round((1000 * a) / b) / 10 : 0;
}

interface Fila {
  id: string;
  con: boolean;
  lax: boolean;
  estricto: boolean;
  e: Etiqueta;
  top: string[];
}

function resumen(filas: Fila[]) {
  const con = filas.filter((f) => f.con);
  const desglose = (clave: keyof Etiqueta) => {
    const g = new Map<string, { casos: number; lax: number; estricto: number }>();
    for (const f of con) {
      const v = String(f.e[clave]);
      const x = g.get(v) ?? { casos: 0, lax: 0, estricto: 0 };
      x.casos += 1;
      x.lax += Number(f.lax);
      x.estricto += Number(f.estricto);
      g.set(v, x);
    }
    return Object.fromEntries(
      [...g.entries()].sort((a, b) => b[1].casos - a[1].casos).map(([k, x]) => [k, { casos: x.casos, exito: porcentaje(x.lax, x.casos), exito_estricto: porcentaje(x.estricto, x.casos) }]),
    );
  };
  return {
    casos: filas.length,
    casos_con_texto: con.length,
    exito_at5_con_texto: porcentaje(con.filter((f) => f.lax).length, con.length),
    exito_at5_estricto_con_texto: porcentaje(con.filter((f) => f.estricto).length, con.length),
    exito_at5_sobre_todos: porcentaje(filas.filter((f) => f.lax).length, filas.length),
    exito_at5_estricto_sobre_todos: porcentaje(filas.filter((f) => f.estricto).length, filas.length),
    por_intencion: desglose('intencion'),
    por_momento: desglose('momento'),
    por_perfil: desglose('perfil_clave'),
  };
}

/** Las 5 piezas que más casos con texto cubren, elegidas con los propios casos (codicioso). Sin buscar. */
function fijos(cerebro: Cerebro, casos: { e: Etiqueta; con: boolean }[], estricto: boolean): string[] {
  const piezas = [...cerebro.piezas.values()];
  const pendientes = new Set(casos.map((_, i) => i).filter((i) => casos[i]?.con));
  const elegidas: string[] = [];
  for (let n = 0; n < K; n++) {
    let mejor: { p: Pieza; cubiertos: number[] } | null = null;
    for (const p of piezas) {
      if (elegidas.includes(p.clave)) continue;
      const cubiertos = [...pendientes].filter((i) => cubre(p, casos[i]!.e, cerebro, estricto));
      if (!mejor || cubiertos.length > mejor.cubiertos.length || (cubiertos.length === mejor.cubiertos.length && p.clave < mejor.p.clave)) mejor = { p, cubiertos };
    }
    if (!mejor) break;
    elegidas.push(mejor.p.clave);
    for (const i of mejor.cubiertos) pendientes.delete(i);
  }
  return elegidas;
}

async function main(): Promise<void> {
  const carpetaEval = argumento('eval', process.env['EVAL_CEREBRO_DIR']);
  if (!carpetaEval) throw new Error('falta --eval <carpeta eval/ del cerebro> (o EVAL_CEREBRO_DIR)');
  const carpetaCerebro = argumento('cerebro', join(__dirname, '..', 'conocimiento', 'cerebro'))!;
  const crudoEtiquetas = readFileSync(join(carpetaEval, 'etiquetas.jsonl'));
  const esperado = readFileSync(join(carpetaEval, 'etiquetas.sha256'), 'utf8').trim().split(/\s+/)[0];
  const huella = createHash('sha256').update(crudoEtiquetas).digest('hex');
  if (huella !== esperado) throw new Error(`etiquetas.jsonl alterado: sha256 ${huella} ≠ ${esperado}`);
  const etiquetas = new Map(crudoEtiquetas.toString('utf8').split('\n').filter(Boolean).map((l) => {
    const e = JSON.parse(l) as Etiqueta;
    return [e.id, e] as const;
  }));
  const casos = readFileSync(join(carpetaEval, 'casos.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Caso);

  const carga = cargarCerebro(carpetaCerebro);
  if (!carga.ok) throw new Error(`el cerebro no valida: ${carga.errores.join(' | ')}`);
  const cerebro = carga.cerebro;
  const { pg, db } = await basePGlite();
  await indexarCerebro(db as unknown as BaseIndexable, cerebro);
  const consultable = db as unknown as Consultable;

  const etiquetados = casos.map((c) => {
    const e = etiquetas.get(c.id);
    if (!e) throw new Error(`caso sin etiqueta: ${c.id}`);
    return { c, e, con: conTexto(c.texto) };
  });

  // Línea base: 5 fijos (sin buscar), elegidos con los propios casos para cada criterio.
  const fijosLax = fijos(cerebro, etiquetados, false);
  const fijosEstricto = fijos(cerebro, etiquetados, true);
  const filasFijas = (claves: string[]): Fila[] =>
    etiquetados.map(({ c, e, con }) => {
      const top = claves.map((k) => cerebro.piezas.get(k)!).filter(Boolean);
      return { id: c.id, con, lax: con && top.some((p) => cubre(p, e, cerebro, false)), estricto: con && top.some((p) => cubre(p, e, cerebro, true)), e, top: claves };
    });

  // Antes: búsqueda por texto con el mensaje solo (como evaluar.py, con el PostgreSQL de verdad).
  const antes: Fila[] = [];
  for (const { c, e, con } of etiquetados) {
    const consulta = c.texto.replace(/\[[A-Z]+\]/g, ' ');
    const filas = con ? (await consultable.query<{ clave: string }>(CONSULTA_CEREBRO, [consulta, K])).rows : [];
    const top = filas.map((f) => cerebro.piezas.get(f.clave)!).filter(Boolean);
    antes.push({ id: c.id, con, lax: top.some((p) => cubre(p, e, cerebro, false)), estricto: top.some((p) => cubre(p, e, cerebro, true)), e, top: top.map((p) => p.clave) });
  }

  // Después: la recuperación integrada del agente.
  const despues: Fila[] = [];
  for (const { c, e, con } of etiquetados) {
    const { piezas } = con ? await recuperarPiezas(consultable, cerebro, entradaDe(c), K) : { piezas: [] as Pieza[] };
    despues.push({ id: c.id, con, lax: piezas.some((p) => cubre(p, e, cerebro, false)), estricto: piezas.some((p) => cubre(p, e, cerebro, true)), e, top: piezas.map((p) => p.clave) });
  }
  await pg.close();

  const salida = {
    cerebro: { version: cerebro.version, hash: cerebro.hash.slice(0, 12), piezas: cerebro.piezas.size },
    etiquetas_sha256: huella,
    k: K,
    fijos: { piezas_lax: fijosLax, piezas_estricto: fijosEstricto, lax: resumen(filasFijas(fijosLax)), estricto: resumen(filasFijas(fijosEstricto)) },
    antes: resumen(antes),
    despues: resumen(despues),
    // Para leer los fallos sin el texto del cliente: id del caso, etiqueta y lo recuperado.
    fallos_despues_estricto: despues.filter((f) => f.con && !f.estricto).map((f) => ({ id: f.id, e: f.e, top: f.top })),
  };
  const ruta = argumento('salida');
  if (ruta) writeFileSync(ruta, JSON.stringify(salida, null, 1));
  const linea = (nombre: string, r: ReturnType<typeof resumen>) =>
    `${nombre.padEnd(10)} laxo ${r.exito_at5_con_texto}%  estricto ${r.exito_at5_estricto_con_texto}%  (sobre los ${r.casos}: ${r.exito_at5_sobre_todos}% / ${r.exito_at5_estricto_sobre_todos}%)`;
  console.log(`cerebro ${salida.cerebro.version} ${salida.cerebro.hash} · ${salida.cerebro.piezas} piezas · casos ${casos.length} (con texto ${salida.antes.casos_con_texto})`);
  console.log(`fijos      laxo ${salida.fijos.lax.exito_at5_con_texto}%  estricto ${salida.fijos.estricto.exito_at5_estricto_con_texto}%  (sobre los ${casos.length}: ${salida.fijos.lax.exito_at5_sobre_todos}% / ${salida.fijos.estricto.exito_at5_estricto_sobre_todos}%)`);
  console.log(linea('antes', salida.antes));
  console.log(linea('despues', salida.despues));
}

main().catch((error: unknown) => {
  console.error(String(error instanceof Error ? error.stack : error));
  process.exit(1);
});
