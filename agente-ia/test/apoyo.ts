import type { MensajeModelo } from '../src/llm/cliente';
import type { ClienteHistorial } from '../src/llm/historial';
import type { ClienteRafaga } from '../src/turnos/rafaga';

/** Auxiliares de las pruebas (no es un archivo de pruebas: no registra ninguna). */

/**
 * Lo que el doble de Chatwoot responde por defecto a la relectura (H3: la
 * conversación sigue en `pending`, sin asignar y sin respuesta de una
 * persona) y a la lectura de mensajes (H2: sin token de lectura, `null`).
 */
export const CHATWOOT_DEL_BOT = {
  conversacion: async () => ({ estado: 'pending', asignada: null, recientes: [] }),
  leerMensajes: async () => null,
};

/**
 * Lo que la API rechazaría: sin sistema al principio, una herramienta sin su
 * llamada, llamadas sin responder, contenido que no es texto, o terminar en
 * algo que no sea el usuario o una herramienta.
 */
export function validarSecuencia(mensajes: MensajeModelo[]): void {
  if (mensajes[0]?.role !== 'system') throw new Error('secuencia: falta el mensaje del sistema al principio');
  let pendientes = new Set<string>();
  for (const m of mensajes.slice(1)) {
    if (pendientes.size > 0) {
      if (m.role !== 'tool' || !m.tool_call_id || !pendientes.has(m.tool_call_id)) throw new Error('secuencia: llamada a herramienta sin respuesta');
      pendientes.delete(m.tool_call_id);
      continue;
    }
    if (m.role === 'tool') throw new Error(`secuencia: «${m.role}» fuera de lugar`);
    // : la corrección y la regeneración van como mensaje de SISTEMA después de la respuesta del
    // modelo (la API compatible con OpenAI lo admite en cualquier punto que no esté entre una llamada y su respuesta).
    if (m.role === 'system' && typeof m.content !== 'string') throw new Error('secuencia: sistema sin texto');
    if (m.role === 'assistant' && m.tool_calls?.length) pendientes = new Set(m.tool_calls.map((l) => l.id));
    else if (typeof m.content !== 'string') throw new Error('secuencia: contenido que no es texto');
  }
  if (pendientes.size > 0) throw new Error('secuencia: faltan respuestas de herramienta');
  const ultimo = mensajes.at(-1)?.role;
  if (ultimo !== 'user' && ultimo !== 'tool' && !(ultimo === 'system' && mensajes.length > 1)) throw new Error(`secuencia: termina en «${ultimo}»`);
}

/** Cliente de Redis en memoria para el historial (sin Redis local). */
export function redisEnMemoria(): ClienteHistorial & { datos: Map<string, Map<string, string>>; ttl: Map<string, number> } {
  const datos = new Map<string, Map<string, string>>();
  const ttl = new Map<string, number>();
  return {
    datos,
    ttl,
    async hgetall(k) {
      return Object.fromEntries(datos.get(k) ?? []);
    },
    async hset(k, campo, valor) {
      if (!datos.has(k)) datos.set(k, new Map());
      datos.get(k)?.set(campo, valor);
      return 1;
    },
    async hdel(k, ...campos) {
      for (const c of campos) datos.get(k)?.delete(c);
      return campos.length;
    },
    async expire(k, segundos) {
      ttl.set(k, segundos);
      return 1;
    },
  };
}


/**
 * Redis en memoria para la ráfaga, con caducidad de verdad sobre
 * un reloj que la prueba puede adelantar. `fallar`: cada llamada lanza (Redis
 * caído); `colgar`: ninguna responde nunca.
 */
export function redisRafagaEnMemoria(opciones: { fallar?: boolean; colgar?: boolean } = {}) {
  let ahora = Date.now();
  const valores = new Map<string, { valor: string; caduca: number | null }>();
  const listas = new Map<string, { lista: string[]; caduca: number | null }>();
  const vivo = <T extends { caduca: number | null }>(mapa: Map<string, T>, k: string): T | undefined => {
    const e = mapa.get(k);
    if (e && e.caduca !== null && e.caduca <= ahora) mapa.delete(k);
    return mapa.get(k);
  };
  const llamada = <T>(f: () => T): Promise<T> => {
    if (opciones.colgar) return new Promise<T>(() => undefined);
    if (opciones.fallar) return Promise.reject(new Error('Redis: connect ECONNREFUSED'));
    return Promise.resolve(f());
  };
  const cliente: ClienteRafaga = {
    set: (k, v, _modo, segundos) => llamada(() => valores.set(k, { valor: v, caduca: ahora + segundos * 1000 })),
    mget: (...ks) => llamada(() => ks.map((k) => vivo(valores, k)?.valor ?? null)),
    del: (...ks) => llamada(() => ks.forEach((k) => valores.delete(k))),
    lrem: (k, _n, v) => llamada(() => {
      const e = vivo(listas, k);
      if (e) e.lista = e.lista.filter((x) => x !== v);
    }),
    rpush: (k, ...vs) => llamada(() => {
      const e = vivo(listas, k) ?? { lista: [], caduca: null };
      e.lista.push(...vs);
      listas.set(k, e);
    }),
    lrange: (k, i, f) => llamada(() => {
      const l = vivo(listas, k)?.lista ?? [];
      return l.slice(i < 0 ? Math.max(0, l.length + i) : i, f < 0 ? l.length + f + 1 : f + 1);
    }),
    ltrim: (k, i, f) => llamada(() => {
      const e = vivo(listas, k);
      if (e) e.lista = e.lista.slice(i < 0 ? Math.max(0, e.lista.length + i) : i, f < 0 ? e.lista.length + f + 1 : f + 1);
    }),
    expire: (k, segundos) => llamada(() => {
      const e = vivo(listas, k) ?? vivo(valores, k);
      if (e) e.caduca = ahora + segundos * 1000;
    }),
  };
  return {
    cliente,
    /** Adelanta el reloj de la caducidad. */
    pasar(ms: number) {
      ahora += ms;
    },
    /** Todo lo que hay guardado y sin caducar (para comprobar qué se guarda). */
    contenido(): Record<string, string | string[]> {
      const todo: Record<string, string | string[]> = {};
      for (const k of [...valores.keys()]) {
        const e = vivo(valores, k);
        if (e) todo[k] = e.valor;
      }
      for (const k of [...listas.keys()]) {
        const e = vivo(listas, k);
        if (e) todo[k] = [...e.lista];
      }
      return todo;
    },
  };
}

/**
 * PostgreSQL de verdad, en proceso (PGlite, solo para pruebas): con las
 * migraciones reales aplicadas por el Migrador del servicio. Devuelve un
 * doble de BaseDatos (query, transaccion, pool) y si hay una transacción
 * abierta en cada momento.
 */
export async function basePGlite() {
  const { PGlite } = await import('@electric-sql/pglite');
  const { unaccent } = await import('@electric-sql/pglite/contrib/unaccent');
  const { Migrador } = await import('../src/nucleo/migrador');
  const pg = await PGlite.create({ extensions: { unaccent } });
  let abierta = false;
  type Resultado = { rows: unknown[]; affectedRows?: number };
  const adaptar = (r: Resultado) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  // Sin parámetros puede ser un archivo con varias sentencias (las migraciones): exec.
  const consultar = async (sql: string, params: unknown[] = []) =>
    params.length ? adaptar(await pg.query(sql, params)) : adaptar(((await pg.exec(sql)).at(-1) ?? { rows: [] }) as Resultado);
  const db = {
    abierta: () => abierta,
    query: consultar,
    async transaccion<T>(trabajo: (cliente: { query: typeof consultar }) => Promise<T>): Promise<T> {
      return pg.transaction(async (tx) => {
        abierta = true;
        try {
          return await trabajo({ query: async (sql: string, params: unknown[] = []) => adaptar(await tx.query(sql, params)) });
        } finally {
          abierta = false;
        }
      });
    },
    pool: { connect: async () => ({ query: consultar, release: () => undefined }) },
  };
  await new Migrador(db as unknown as ConstructorParameters<typeof Migrador>[0]).onModuleInit();
  return { pg, db };
}



/**
 * IA28 (un solo modo: el modelo redacta siempre): respuesta de un doble del modelo que repite la referencia del motor
 * que trae la GUÍA DEL TURNO (o una frase neutra si no hay). Para las pruebas de punta a punta que miran decisiones,
 * traspasos, etiquetas, voz o ráfaga, no la calidad del texto (eso se mide con el modelo real en la bandeja 5).
 */
export function ecoDeLaGuia(mensajes: readonly { role: string; content?: string | null }[]): string {
  const sistema = mensajes.find((m) => m.role === 'system')?.content ?? '';
  const ref = /Referencia aprobada por el negocio para este turno[^«]*«([\s\S]*?)»\s*$/m.exec(sistema)?.[1];
  return ref?.trim() || 'Con gusto te cuento. ¿Te ayudo a agendar tu asesoría?';
}
