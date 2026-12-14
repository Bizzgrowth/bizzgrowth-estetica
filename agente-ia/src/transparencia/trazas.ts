/**
 *: la traza de cada turno del agente, para «Qué hizo el agente».
 *
 * Qué guarda (la forma es `TrazaTurno` de `contratos/src/modulo-ia.ts`):
 *  · lo que recibió el modelo, seudonimizado con los mismos marcadores que vio él ([DOC_1], [TEL_1]…; nombres tapados);
 *  · las herramientas llamadas, con sus argumentos y un resumen de su resultado, seudonimizados (los de registrar_datos
 *    ya llegan tapados);
 *  · las piezas de conocimiento que tuvo delante (sus ids);
 *  · la decisión (respondió, apartó, pasó a una persona y por qué, nota, silencio, pausa);
 *  · el veredicto del revisor;
 *  · el modelo: llamadas y tokens, y cada modelo que respondió de verdad (alias del gateway y `model` que devolvió;
 * `anotarModeloDelTurno`);
 * la versión, el estado y el origen de la configuración del módulo IA con que se atendió;
 *  · el tiempo por etapa (el mismo cronómetro de la latencia, `src/nucleo/tiempos.ts`).
 * Sin datos personales en claro. Retención: `AGENTE_TRAZAS_DIAS` (1 a 30, por defecto 30); el propio agente borra lo
 * vencido al escribir y al leer. Las trazas de «Probar» no van a la base: viven en su sesión.
 *
 * Puro salvo `AlmacenTrazas` (la base del agente).
 */
import type { ModeloUsadoTraza, TrazaTurno } from '../comun/contratos';
import { cronometroDelTurno, type MedidaEtapa } from '../nucleo/tiempos';
import { cifrarCarga, descifrarCarga } from '../nucleo/cifrado-cola';

export const TRAZAS_DIAS_POR_DEFECTO = 30;
export const TRAZAS_DIAS_MAX = 30;
/** Lo que se guarda de un resultado de herramienta (el contrato pide un resumen de ≤ 500). */
export const LARGO_RESULTADO_TRAZA = 500;
export const LARGO_TEXTO_TRAZA = 2_000;

/** `AGENTE_TRAZAS_DIAS`: un entero de 1 a 30; vacío, 30; otro valor, 30 y un aviso. Pura salvo `avisar`. */
export function diasDeTrazas(entorno: Readonly<Record<string, string | undefined>>, avisar: (t: string) => void = () => undefined): number {
  const crudo = (entorno['AGENTE_TRAZAS_DIAS'] ?? '').trim();
  if (!crudo) return TRAZAS_DIAS_POR_DEFECTO;
  const n = /^\d{1,2}$/.test(crudo) ? Number(crudo) : Number.NaN;
  if (Number.isInteger(n) && n >= 1 && n <= TRAZAS_DIAS_MAX) return n;
  avisar(`AGENTE_TRAZAS_DIAS debe ser un entero de 1 a ${TRAZAS_DIAS_MAX}: se usan ${TRAZAS_DIAS_POR_DEFECTO}.`);
  return TRAZAS_DIAS_POR_DEFECTO;
}

type NombreEtapa = TrazaTurno['etapas'][number]['nombre'];

/** Las etapas del cronómetro en los nombres del contrato (las herramientas, sumadas; lo demás, «otra»). Pura. */
export function etapasDeTraza(resumen: Record<string, MedidaEtapa>): TrazaTurno['etapas'] {
  const suma = new Map<NombreEtapa, number>();
  const sumar = (n: NombreEtapa, ms: number) => suma.set(n, (suma.get(n) ?? 0) + ms);
  for (const [etapa, m] of Object.entries(resumen)) {
    if (etapa === 'contexto_crm') sumar('contexto_crm', m.ms);
    else if (etapa === 'conocimiento' || etapa === 'horarios_adelantados') sumar('conocimiento', m.ms);
    else if (etapa === 'modelo') sumar('modelo', m.ms);
    else if (etapa.startsWith('herramienta:')) sumar('herramientas', m.ms);
    else if (etapa === 'revisor') sumar('revisor', m.ms);
    else if (etapa === 'envio') sumar('envio', m.ms);
    // `decidir` incluye el contexto del CRM: se resta para no contarlo dos veces; lo que queda son las guardas del motor.
    else if (etapa === 'decidir') sumar('guardas', Math.max(0, m.ms - (resumen['contexto_crm']?.ms ?? 0)));
    else sumar('otra', m.ms);
  }
  return [...suma.entries()].map(([nombre, ms]) => ({ nombre, ms }));
}

/** Lo que el turno decidió, para la traza. Pura. */
export function decisionDeTraza(t: { escalar: boolean; marcar?: boolean; motivo: string | null; respuesta: string | null; flags: readonly string[]; estado?: string }): TrazaTurno['decision'] {
  const motivo = (t.motivo ?? '').slice(0, 120);
  if (t.motivo === 'pausa' || t.flags.includes('abuso:pausa') || t.flags.includes('abuso:silencio')) return { tipo: 'pausado', motivo: motivo || 'pausa' };
  if (t.escalar) return { tipo: 'paso_a_persona', motivo };
  if (t.respuesta === null || t.estado === 'omitido') return { tipo: 'silencio', motivo };
  if (t.flags.some((f) => f.startsWith('agenda_ia:reserva=')) && t.flags.includes('agenda_ia:apartada')) return { tipo: 'aparto_cupo', motivo };
  if (t.marcar || t.flags.includes('marca') || t.flags.includes('cerebro:nota_equipo')) return { tipo: 'nota_al_equipo', motivo };
  return { tipo: 'respondio', motivo };
}

/** Un texto JSON de argumentos como objeto (si no lo es, `{ texto }`), ya seudonimizado por quien llama. Pura. */
export function argumentosDeTraza(crudo: string): Record<string, unknown> {
  try {
    const v = JSON.parse(crudo) as unknown;
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    // No era JSON (p. ej. «[datos tapados]»).
  }
  return { texto: crudo.slice(0, 300) };
}

/** ¿Falló la herramienta? Un hecho de su resultado (el JSON que devolvió el código), no del lenguaje. Pura. */
export function herramientaOk(resultado: string): boolean {
  try {
    const v = JSON.parse(resultado) as Record<string, unknown>;
    return !(v && typeof v === 'object' && (typeof v['error'] === 'string' || v['ok'] === false || v['disponible'] === false));
  } catch {
    return true;
  }
}

/** La nota del turno con los modelos que respondieron. */
const NOTA_MODELOS = 'modelos';
const MAX_MODELOS_TRAZA = 6;

/**
 * (DEF-M2-07): anota en el turno en curso un modelo que respondió (lo llama el cliente del modelo con cada respuesta
 * buena): proveedor, el alias que se pidió al gateway y el `model` que el gateway devolvió. Fuera de un turno no hace nada.
 * Nunca lanza.
 */
export function anotarModeloDelTurno(m: { proveedor: string; alias: string; id: string | null }): void {
  const notas = cronometroDelTurno()?.notas;
  if (!notas) return;
  const lista = (notas[NOTA_MODELOS] as ModeloUsadoTraza[] | undefined) ?? [];
  const id = m.id ? m.id.slice(0, 120) : null;
  const igual = lista.find((x) => x.proveedor === m.proveedor && x.alias === m.alias && x.id === id);
  if (igual) igual.llamadas += 1;
  else if (lista.length < MAX_MODELOS_TRAZA) lista.push({ proveedor: m.proveedor.slice(0, 40), alias: m.alias.slice(0, 120), id, llamadas: 1 });
  notas[NOTA_MODELOS] = lista;
}

/** Los modelos anotados en las notas de un turno. Pura. */
export function modelosDelTurno(notas: Record<string, unknown>): ModeloUsadoTraza[] {
  const v = notas[NOTA_MODELOS];
  return Array.isArray(v) ? (v as ModeloUsadoTraza[]).map((x) => ({ ...x })) : [];
}

/**
 * la parte `modelo` de la traza. La del cerebro (sus llamadas y tokens, con el revisor) con los modelos que de verdad
 * respondieron; el proveedor, el del primero que respondió (con el respaldo, el que atendió). Sin el cerebro (el camino de
 * antes), los modelos anotados. Sin ninguno, `null`. Pura.
 */
export function modeloDeTraza(delCerebro: TrazaTurno['modelo'] | null | undefined, usados: readonly ModeloUsadoTraza[]): TrazaTurno['modelo'] {
  if (!usados.length) return delCerebro ?? null;
  const base = delCerebro ?? { proveedor: usados[0]!.proveedor, llamadas: usados.reduce((n, u) => n + u.llamadas, 0), tokensEntrada: 0, tokensSalida: 0 };
  return { ...base, proveedor: usados[0]!.proveedor, usados: usados.map((u) => ({ ...u })) };
}

/** Lo que el cerebro aporta a la traza de su turno (ya seudonimizado). */
export type DatosTrazaCerebro = Pick<TrazaTurno, 'herramientas' | 'conocimiento' | 'servicio' | 'ficha' | 'revisor' | 'modelo'> & {
  recibido: string;
  respuesta: string | null;
  error: string | null;
};

/** Arma la traza de un turno. Pura. */
export function construirTraza(p: {
  turnoId: string;
  conversacionId: string;
  inicio: Date;
  duracionMs: number;
  etapas: Record<string, MedidaEtapa>;
  configuracion: TrazaTurno['configuracion'];
  recibido: { texto: string; adjuntos: readonly string[]; rafaga: number };
  decision: TrazaTurno['decision'];
  cerebro: DatosTrazaCerebro | null;
  respuesta: string | null;
  prueba?: boolean;
  error?: string | null;
  /** los modelos que respondieron en el turno (`modelosDelTurno`). */
  modelos?: readonly ModeloUsadoTraza[];
}): TrazaTurno {
  const c = p.cerebro;
  return {
    turnoId: p.turnoId,
    conversacionId: p.conversacionId,
    inicio: p.inicio.toISOString(),
    duracionMs: Math.max(0, Math.round(p.duracionMs)),
    ...(p.prueba ? { prueba: true } : {}),
    configuracion: p.configuracion,
    recibido: { texto: (c?.recibido ?? p.recibido.texto).slice(0, LARGO_TEXTO_TRAZA), adjuntos: [...p.recibido.adjuntos], rafaga: p.recibido.rafaga },
    etapas: etapasDeTraza(p.etapas),
    herramientas: c?.herramientas ?? [],
    conocimiento: c?.conocimiento ?? [],
    servicio: c?.servicio ?? null,
    ficha: c?.ficha ?? null,
    decision: p.decision,
    revisor: c?.revisor ?? null,
    respuesta: (c?.respuesta ?? p.respuesta)?.slice(0, LARGO_TEXTO_TRAZA) ?? null,
    modelo: modeloDeTraza(c?.modelo, p.modelos ?? []),
    error: (p.error ?? c?.error ?? null)?.slice(0, 200) ?? null,
  };
}

/** Lo que el almacén necesita de la base (`BaseDatos`). */
export interface BaseTrazas {
  query<T extends Record<string, unknown> = Record<string, unknown>>(sql: string, valores?: unknown[]): Promise<{ rows: T[] }>;
}

/**
 * La base de las trazas, con su retención. Nunca lanza al guardar (la traza no tumba un turno).
 *
 * Privacidad: el contenido va CIFRADO en la base (AES-256-GCM con la clave del agente, `AGENTE_CLAVE_COLA`, la misma de la
 * cola; `cifrarCarga`): en PostgreSQL solo quedan en claro el id del turno, la conversación y la hora. Así se mantiene que
 * lo que escribió el cliente no queda legible en ninguna tabla. Sin clave, no se guardan trazas.
 */
export class AlmacenTrazas {
  /** Cada cuánto se borra lo vencido al guardar (no en cada turno). */
  private ultimaPurga = 0;
  private avisadoSinClave = false;
  ahora: () => number = () => Date.now();

  constructor(
    private readonly db: BaseTrazas,
    readonly dias: number = TRAZAS_DIAS_POR_DEFECTO,
    private readonly log: { warn(m: string): void } = { warn: () => undefined },
    private readonly clave: Buffer | null = null,
  ) {}

  async guardar(traza: TrazaTurno): Promise<void> {
    if (!this.clave) {
      if (!this.avisadoSinClave) this.log.warn('Sin AGENTE_CLAVE_COLA: las trazas de los turnos no se guardan (irían en claro).');
      this.avisadoSinClave = true;
      return;
    }
    try {
      await this.db.query(
        `INSERT INTO trazas_turno (turno_id, conversacion_id, inicio, traza) VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (turno_id) DO UPDATE SET traza = EXCLUDED.traza, inicio = EXCLUDED.inicio`,
        [traza.turnoId, traza.conversacionId, traza.inicio, JSON.stringify(cifrarCarga(TIPO_SOBRE_TRAZA, { traza }, this.clave))],
      );
      if (this.ahora() - this.ultimaPurga > 60 * 60_000) await this.purgar();
    } catch (error) {
      this.log.warn(`No se pudo guardar la traza del turno: ${String(error).slice(0, 120)}`);
    }
  }

  async purgar(): Promise<number> {
    this.ultimaPurga = this.ahora();
    const r = await this.db.query(`DELETE FROM trazas_turno WHERE inicio < now() - make_interval(days => $1::int)`, [this.dias]);
    return (r as { rowCount?: number }).rowCount ?? 0;
  }

  /** Las de una conversación, de la más nueva a la más vieja; `antesDe` (un turnoId) pagina. */
  async listar(conversacionId: string, limite: number, antesDe: string | null): Promise<{ turnos: TrazaTurno[]; siguiente: string | null }> {
    const tope = Math.min(Math.max(1, Math.trunc(limite) || 50), 200);
    const filas = await this.db.query<{ turno_id: string; traza: unknown }>(
      `SELECT turno_id, traza FROM trazas_turno
        WHERE conversacion_id = $1 AND inicio >= now() - make_interval(days => $2::int)
          AND ($3::text IS NULL OR inicio < (SELECT inicio FROM trazas_turno WHERE turno_id = $3))
        ORDER BY inicio DESC LIMIT $4`,
      [conversacionId, this.dias, antesDe, tope + 1],
    );
    const turnos = filas.rows.slice(0, tope).map((f) => this.abrir(f.traza)).filter((t): t is TrazaTurno => t !== null);
    return { turnos, siguiente: filas.rows.length > tope ? (turnos.at(-1)?.turnoId ?? null) : null };
  }

  async leer(turnoId: string): Promise<TrazaTurno | null> {
    const f = await this.db.query<{ traza: unknown }>(`SELECT traza FROM trazas_turno WHERE turno_id = $1 AND inicio >= now() - make_interval(days => $2::int)`, [turnoId, this.dias]);
    return f.rows[0] ? this.abrir(f.rows[0].traza) : null;
  }

  private abrir(v: unknown): TrazaTurno | null {
    if (!this.clave) return null;
    try {
      const o = typeof v === 'string' ? (JSON.parse(v) as unknown) : v;
      return leerTraza(descifrarCarga(TIPO_SOBRE_TRAZA, o, this.clave)['traza']);
    } catch {
      return null;
    }
  }
}

/** El dato autenticado del sobre de una traza (un sobre de la cola no se abre como traza). */
const TIPO_SOBRE_TRAZA = 'traza-turno';

function leerTraza(v: unknown): TrazaTurno | null {
  const o = typeof v === 'string' ? (JSON.parse(v) as unknown) : v;
  return o && typeof o === 'object' && typeof (o as TrazaTurno).turnoId === 'string' ? (o as TrazaTurno) : null;
}
