/**
 * el selector del proveedor del modelo, con respaldo automático, rotación y circuito.
 *
 * La lista (qué proveedores, en qué orden, «en orden» o «rotar», los minutos de pausa y el modelo de cada uno) la decide el
 * CRM y llega en cada turno en el bloque `operacion` de `POST /api/interno/agente/contexto` (src/nucleo/operacion.ts). Aquí
 * solo se decide, con ella, a quién se llama primero en cada intento y qué se hace cuando uno falla:
 *
 *  · **Qué cuenta como falla** (`clasificarFallo`): sin respuesta (red), tiempo agotado (408, 504 o el corte de la conexión
 *    por tiempo), error del proveedor (5xx), límite de uso (429), **falta de saldo o crédito** (402 o el texto del error:
 *    `insufficient_balance`, `insufficient_quota`, «credit balance», «exceeded your current quota», «billing», «payment
 *    required») y clave inválida (401 o 403). El saldo se mira ANTES que el 429: OpenAI responde 429 con
 *    `insufficient_quota` cuando se acaba el crédito. LiteLLM v1.104.2 pasa el código y el texto del proveedor a la
 *    respuesta: un 402 de un proveedor compatible con OpenAI (DeepSeek) cae en el `APIError` genérico con su código
 *    (litellm/litellm_core_utils/exception_mapping_utils.py:506-513, rama `else` del mapeo de OpenAI).
 *    Lo demás (otro 4xx, una respuesta sin mensaje) es `otro`: pasa al siguiente en el mismo turno, pero no pausa.
 *  · **Circuito**: el proveedor que falla con uno de los motivos que pausan queda en pausa `pausaMin` minutos (CRM; 5 por
 *    defecto). En pausa no se le llama; al vencer vuelve a probarse (si falla otra vez, otra pausa). Si TODOS los de la
 *    lista están en pausa, los que pararon por algo pasajero (red, tiempo, 5xx, 429) se prueban igual como último
 *    recurso, del que vence antes al que vence después: una sola falla de red con un único proveedor no deja el negocio
 *    sin asistente cinco minutos. Los que pararon por saldo o clave no: eso no se arregla solo en minutos.
 *  · **Modo**: `orden` siempre empieza por el primero de la lista; `rotar` reparte los TURNOS (no las llamadas) entre los
 *    de la lista, uno cada vez, con el mismo respaldo si el elegido falla.
 *  · **Un turno, un camino**: el turno recuerda su giro, el proveedor que le respondió y los que le fallaron. Las llamadas
 *    siguientes del mismo turno (el ciclo de herramientas, el revisor) empiezan por el que respondió y no vuelven a
 *    probar el que falló. Nunca se llama a dos proveedores a la vez: una llamada que falla no dejó respuesta, así que el
 *    respaldo no puede duplicar un mensaje.
 *
 * Lo que se ve fuera (`/salud`, bloque `modelo`, que lee Supervisión › Conexiones del CRM): el proveedor en uso, el último
 * que respondió y, de las últimas 24 h, los respaldos y los fallos por motivo (incluido el saldo agotado). Los eventos se
 * guardan en la base del agente (`eventos_modelo`, sql/017) para que un reinicio no borre las últimas 24 h. Sin datos de
 * clientes: proveedor, motivo y hora.
 *
 * Puro salvo `EstadoProveedores` (reloj y almacén).
 */
import type { Proveedor } from './proveedores';

export type MotivoFallo = 'red' | 'tiempo' | 'servidor' | 'limite' | 'saldo' | 'clave' | 'otro';
export const MOTIVOS_FALLO: readonly MotivoFallo[] = ['red', 'tiempo', 'servidor', 'limite', 'saldo', 'clave', 'otro'];

/** Los motivos que dejan al proveedor en pausa. */
export const MOTIVOS_QUE_PAUSAN: ReadonlySet<MotivoFallo> = new Set<MotivoFallo>(['red', 'tiempo', 'servidor', 'limite', 'saldo', 'clave']);
/** Los que pueden arreglarse solos en minutos: si todos están en pausa, estos se prueban igual como último recurso. */
export const MOTIVOS_PASAJEROS: ReadonlySet<MotivoFallo> = new Set<MotivoFallo>(['red', 'tiempo', 'servidor', 'limite']);

/**
 * `orden`: siempre el primero; `rotar`: un turno cada uno; `porcentaje`: cada turno nuevo va a uno según su porcentaje
 * (`pesos`, migración 181 del CRM), repartido de forma pareja (no al azar: con 70/30, de cada 10 turnos 7 y 3).
 */
export type ModoLista = 'orden' | 'rotar' | 'porcentaje';
export const MODOS_LISTA: readonly ModoLista[] = ['orden', 'rotar', 'porcentaje'];

/** Porcentaje de cada proveedor en el modo `porcentaje`. Sin pesos, partes iguales; un proveedor sin peso, 0 (solo respaldo). */
export type PesosProveedores = Partial<Record<Proveedor, number>>;

/** Segundos que se espera a un proveedor antes de pasar al siguiente, si el CRM no dice otro, y su rango (CHECK de la 181). */
export const ESPERA_SEG_POR_DEFECTO = 12;
export const ESPERA_SEG_RANGO = [5, 18] as const;

/**
 * Reparto parejo por pesos (el «round robin ponderado suave»): cada vez suma a cada uno su peso, elige al que más lleva y
 * le resta el total. Con 70/30 da A,B,A,A,B,A,A,B,A,A…: 7 y 3 de cada 10, sin rachas largas. Devuelve el índice elegido en
 * `lista`, o 0 si nadie tiene peso. Muta `acumulado`. Pura salvo eso.
 */
export function elegirPorPeso(lista: readonly Proveedor[], pesos: PesosProveedores | null | undefined, acumulado: Map<Proveedor, number>): number {
  const peso = (p: Proveedor) => (pesos ? Math.max(0, pesos[p] ?? 0) : 1);
  const total = lista.reduce((s, p) => s + peso(p), 0);
  if (total <= 0) return 0;
  let mejor = -1;
  for (const [i, p] of lista.entries()) {
    const v = (acumulado.get(p) ?? 0) + peso(p);
    acumulado.set(p, v);
    if (peso(p) > 0 && (mejor < 0 || v > (acumulado.get(lista[mejor]!) ?? 0))) mejor = i;
  }
  const elegido = lista[mejor]!;
  acumulado.set(elegido, (acumulado.get(elegido) ?? 0) - total);
  return mejor;
}

/** Minutos de pausa si el CRM no dice otra cosa, y su rango (el mismo CHECK de la migración 115 del CRM). */
export const PAUSA_MIN_POR_DEFECTO = 5;
export const PAUSA_MIN_RANGO = [1, 120] as const;

/**
 * Textos de falta de saldo o crédito en el error del proveedor. Solo frases que un proveedor escribe (en inglés, con guion
 * bajo o espacio) y que no aparecen en lo que escribe un cliente: el error de validación de un proveedor puede repetir
 * la petición, y «crédito» suelto podría venir de ella.
 */
const TEXTO_SALDO = /insufficient[_ ](?:balance|quota|credits?|funds)|credit balance|exceeded your current quota|payment[_ ]required|billing[_ ](?:hard[_ ]limit|not[_ ]active)|out of credits/i;

/** Clasifica una falla. `estado` es el código HTTP (si hubo respuesta); `texto`, el cuerpo del error; `error`, lo que lanzó `fetch`. Pura. */
export function clasificarFallo(f: { estado?: number | null; texto?: string | null; error?: unknown; sinMensaje?: boolean }): MotivoFallo {
  if (f.error !== undefined && (f.estado === undefined || f.estado === null)) {
    const nombre = (f.error as { name?: unknown } | null)?.name;
    return nombre === 'TimeoutError' || nombre === 'AbortError' ? 'tiempo' : 'red';
  }
  const estado = f.estado ?? 0;
  if (estado === 402 || TEXTO_SALDO.test(f.texto ?? '')) return 'saldo';
  if (estado === 401 || estado === 403) return 'clave';
  if (estado === 429) return 'limite';
  if (estado === 408 || estado === 504 || estado === 524) return 'tiempo';
  if (estado >= 500) return 'servidor';
  return 'otro';
}

/** Una pausa del circuito: hasta cuándo (ms) y por qué. */
export interface Pausa {
  hasta: number;
  motivo: MotivoFallo;
}

/**
 * El orden de un intento: la lista, girada `giro` puestos si el modo es `rotar`; primero los que no están en pausa y al
 * final, como último recurso, los pausados por algo pasajero (del que vence antes al que vence después). Pura.
 */
export function ordenDeIntento(p: { cadena: readonly Proveedor[]; modo: ModoLista; giro: number; pausas: ReadonlyMap<Proveedor, Pausa>; ahora: number }): Proveedor[] {
  const lista = [...new Set(p.cadena)];
  const n = lista.length;
  if (!n) return [];
  const k = p.modo === 'orden' ? 0 : ((p.giro % n) + n) % n;
  const girada = [...lista.slice(k), ...lista.slice(0, k)];
  const pausa = (x: Proveedor) => {
    const q = p.pausas.get(x);
    return q && q.hasta > p.ahora ? q : null;
  };
  const libres = girada.filter((x) => !pausa(x));
  const ultimoRecurso = girada.filter((x) => {
    const q = pausa(x);
    return q !== null && MOTIVOS_PASAJEROS.has(q.motivo);
  });
  ultimoRecurso.sort((a, b) => pausa(a)!.hasta - pausa(b)!.hasta);
  return [...libres, ...ultimoRecurso];
}

/** Un evento del modelo que se cuenta en las últimas 24 h. `respondio` solo guarda la hora del último de cada proveedor. */
export interface EventoModelo {
  en: number;
  proveedor: Proveedor;
  tipo: 'fallo' | 'respaldo' | 'respondio';
  motivo: MotivoFallo | null;
}

/** Dónde se guardan los eventos (la base del agente). Nunca lanza. */
export interface AlmacenEventosModelo {
  guardar(evento: EventoModelo): Promise<void>;
  /** Los de las últimas `horas` (para rehidratar tras un reinicio). */
  leer(horas: number): Promise<EventoModelo[]>;
}

/** La base del agente (`eventos_modelo`, sql/017). Nunca lanza: sin base, todo queda en memoria. */
export class AlmacenEventosModeloPg implements AlmacenEventosModelo {
  private ultimaPurga = 0;
  constructor(private readonly db: { query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> }) {}

  async guardar(e: EventoModelo): Promise<void> {
    try {
      await this.db.query('INSERT INTO eventos_modelo (en, proveedor, tipo, motivo) VALUES ($1, $2, $3, $4)', [new Date(e.en).toISOString(), e.proveedor, e.tipo, e.motivo]);
      if (e.en - this.ultimaPurga > 60 * 60_000) {
        this.ultimaPurga = e.en;
        await this.db.query(`DELETE FROM eventos_modelo WHERE en < now() - interval '2 days'`);
      }
    } catch {
      // Sin base, el evento queda solo en memoria.
    }
  }

  async leer(horas: number): Promise<EventoModelo[]> {
    try {
      const r = await this.db.query(`SELECT en, proveedor, tipo, motivo FROM eventos_modelo WHERE en >= now() - make_interval(hours => $1::int) ORDER BY en`, [horas]);
      return r.rows.map((f) => ({ en: new Date(f['en'] as string).getTime(), proveedor: f['proveedor'] as Proveedor, tipo: f['tipo'] as EventoModelo['tipo'], motivo: (f['motivo'] as MotivoFallo | null) ?? null }));
    } catch {
      return [];
    }
  }
}

/** Lo que recuerda un turno: su giro, quién le respondió y quiénes le fallaron. */
interface EstadoTurno {
  giro: number;
  preferido: Proveedor | null;
  fallados: Set<Proveedor>;
}

/** Lo que se muestra en `/salud` (bloque `modelo`). Sin claves ni datos de clientes. */
export interface VistaModelo {
  /** El primero que se llamaría ahora (con la lista vigente y las pausas), o `null` si todos están parados. */
  enUso: Proveedor | null;
  /**
   * El principal (el primero de la lista; con «porcentaje», el de mayor porcentaje) falló (saldo, clave, tiempo…) y no ha
   * vuelto a responder: la IA responde con otro. El monitoreo del servidor avisa a «Avisos de la plataforma» y otra vez
   * cuando el principal responde de nuevo (no cuando solo vence su pausa).
   */
  respaldoActivo: boolean;
  modo: ModoLista;
  lista: Proveedor[];
  ultimo: { proveedor: Proveedor; en: string } | null;
  enPausa: { proveedor: Proveedor; motivo: MotivoFallo; hasta: string }[];
  ultimas24h: { respaldos: number; fallos: Record<MotivoFallo, number>; saldoAgotado: Proveedor[]; claveRechazada: Proveedor[] };
}

const HORAS_VENTANA = 24;
const MAX_EVENTOS = 5_000;
/** Un «respondió» por proveedor a la base como mucho cada tanto (la hora del último, para después de un reinicio). */
const RESPONDIO_CADA_MS = 60_000;

/**
 * El estado compartido del proceso: las pausas del circuito, el contador de la rotación, los turnos en curso y los
 * eventos de las últimas 24 h. Uno por proceso en producción (el agente es un solo contenedor); las pruebas crean el suyo.
 */
export class EstadoProveedores {
  ahora: () => number = () => Date.now();
  private readonly pausas = new Map<Proveedor, Pausa>();
  private giro = 0;
  /** El reparto por porcentaje (`elegirPorPeso`): lo que lleva acumulado cada proveedor, y la lista con que se acumuló. */
  private readonly acumulado = new Map<Proveedor, number>();
  private listaAcumulada = '';
  /** La última vez que cada proveedor respondió y la última que falló (para saber si el principal sigue fuera). */
  private readonly ultimoOk = new Map<Proveedor, number>();
  private readonly ultimoFallo = new Map<Proveedor, number>();
  /** Esperas agotadas seguidas de cada proveedor: una sola no lo pausa (puede ser una respuesta larga), dos sí. */
  private readonly tardanzas = new Map<Proveedor, number>();
  private readonly turnos = new WeakMap<object, EstadoTurno>();
  private eventos: EventoModelo[] = [];
  private ultimo: { proveedor: Proveedor; en: number } | null = null;
  private readonly respondioGuardado = new Map<Proveedor, number>();
  private ultimaLista: { lista: Proveedor[]; modo: ModoLista } | null = null;
  private cargado: Promise<void> | null = null;

  constructor(private readonly almacen: AlmacenEventosModelo | null = null) {}

  /** Rehidrata las últimas 24 h desde la base (una vez). Nunca lanza. */
  cargar(): Promise<void> {
    if (!this.cargado) {
      this.cargado = (async () => {
        if (!this.almacen) return;
        const leidos = await this.almacen.leer(HORAS_VENTANA).catch(() => [] as EventoModelo[]);
        this.eventos = [...leidos.filter((e) => e.tipo !== 'respondio'), ...this.eventos].slice(-MAX_EVENTOS);
        for (const e of leidos) {
          if (e.tipo !== 'fallo' && (!this.ultimo || e.en > this.ultimo.en)) this.ultimo = { proveedor: e.proveedor, en: e.en };
          const mapa = e.tipo === 'fallo' ? this.ultimoFallo : this.ultimoOk;
          if (e.en > (mapa.get(e.proveedor) ?? 0)) mapa.set(e.proveedor, e.en);
        }
      })();
    }
    return this.cargado;
  }

  /**
   * El orden en que se prueba en esta llamada. `turno` es el objeto del turno en curso (el de la operación efectiva) o
   * `null` fuera de un turno: dentro, la primera llamada fija el giro y las siguientes empiezan por el que respondió y
   * dejan al final los que fallaron en el turno.
   */
  ordenPara(turno: object | null, cadena: readonly Proveedor[], modo: ModoLista, pesos?: PesosProveedores | null): Proveedor[] {
    this.ultimaLista = { lista: [...cadena], modo };
    let estado = turno ? this.turnos.get(turno) : undefined;
    if (!estado) {
      const lista = [...new Set(cadena)];
      // Con otra lista (o otros porcentajes), lo acumulado ya no vale: se empieza de cero.
      const clave = JSON.stringify([lista, pesos ?? null]);
      if (clave !== this.listaAcumulada) {
        this.acumulado.clear();
        this.listaAcumulada = clave;
      }
      const giro = modo === 'rotar' ? this.giro++ : modo === 'porcentaje' ? elegirPorPeso(lista, pesos, this.acumulado) : 0;
      estado = { giro, preferido: null, fallados: new Set() };
      if (turno) this.turnos.set(turno, estado);
    }
    const base = ordenDeIntento({ cadena, modo, giro: estado.giro, pausas: this.pausas, ahora: this.ahora() });
    const preferido = estado.preferido && base.includes(estado.preferido) ? [estado.preferido] : [];
    const resto = base.filter((p) => !preferido.includes(p));
    return [...preferido, ...resto.filter((p) => !estado.fallados.has(p)), ...resto.filter((p) => estado.fallados.has(p))];
  }

  /**
   * ¿Puede relevar ahora a otro? No está en pausa y no falló ya en este turno. Solo entonces se corta la espera al que va
   * antes: si el siguiente no puede responder, el de ahora tiene todo el plazo del turno.
   */
  puedeRelevar(turno: object | null, proveedor: Proveedor): boolean {
    const pausa = this.pausas.get(proveedor);
    if (pausa && pausa.hasta > this.ahora()) return false;
    return !(turno && this.turnos.get(turno)?.fallados.has(proveedor));
  }

  /**
   * Un proveedor falló: queda en pausa si el motivo pausa, y el evento cuenta en las 24 h. `tardo`: se le cortó la espera
   * del CRM (no un error suyo): la primera vez solo pasa al siguiente en este turno; la segunda seguida, también lo pausa.
   */
  fallo(turno: object | null, proveedor: Proveedor, motivo: MotivoFallo, pausaMin: number, tardo = false): void {
    const ahora = this.ahora();
    const estado = turno ? this.turnos.get(turno) : undefined;
    if (estado) {
      estado.fallados.add(proveedor);
      if (estado.preferido === proveedor) estado.preferido = null;
    }
    const seguidas = tardo ? (this.tardanzas.get(proveedor) ?? 0) + 1 : 0;
    if (tardo) this.tardanzas.set(proveedor, seguidas);
    if (MOTIVOS_QUE_PAUSAN.has(motivo) && (!tardo || seguidas >= 2)) this.pausas.set(proveedor, { hasta: ahora + Math.max(1, pausaMin) * 60_000, motivo });
    this.ultimoFallo.set(proveedor, ahora);
    this.anotar({ en: ahora, proveedor, tipo: 'fallo', motivo });
  }

  /** Un proveedor respondió. `respaldo`: no era el primero del intento (otro había fallado antes en esta llamada). */
  respondio(turno: object | null, proveedor: Proveedor, respaldo: boolean): void {
    const ahora = this.ahora();
    const estado = turno ? this.turnos.get(turno) : undefined;
    if (estado) estado.preferido = proveedor;
    // Respondió: la pausa (si era el último recurso) se levanta.
    this.pausas.delete(proveedor);
    this.tardanzas.delete(proveedor);
    this.ultimoOk.set(proveedor, ahora);
    this.ultimo = { proveedor, en: ahora };
    if (respaldo) this.anotar({ en: ahora, proveedor, tipo: 'respaldo', motivo: null });
    else if (ahora - (this.respondioGuardado.get(proveedor) ?? 0) >= RESPONDIO_CADA_MS) {
      this.respondioGuardado.set(proveedor, ahora);
      void this.almacen?.guardar({ en: ahora, proveedor, tipo: 'respondio', motivo: null });
    }
  }

  /** Lo que se muestra en `/salud`. `vigente` es la lista que vale ahora (si nunca hubo un turno, la del entorno con el último bloque del CRM). */
  vista(vigente?: { lista: readonly Proveedor[]; modo: ModoLista; pesos?: PesosProveedores | null } | null): VistaModelo {
    const ahora = this.ahora();
    const desde = ahora - HORAS_VENTANA * 3_600_000;
    this.eventos = this.eventos.filter((e) => e.en >= desde);
    const fallos = Object.fromEntries(MOTIVOS_FALLO.map((m) => [m, 0])) as Record<MotivoFallo, number>;
    const saldo = new Set<Proveedor>();
    const clave = new Set<Proveedor>();
    let respaldos = 0;
    for (const e of this.eventos) {
      if (e.tipo === 'respaldo') respaldos += 1;
      else if (e.tipo === 'fallo' && e.motivo) {
        fallos[e.motivo] += 1;
        if (e.motivo === 'saldo') saldo.add(e.proveedor);
        if (e.motivo === 'clave') clave.add(e.proveedor);
      }
    }
    const lista = vigente ? { lista: [...vigente.lista], modo: vigente.modo } : (this.ultimaLista ?? { lista: [], modo: 'orden' as ModoLista });
    const enPausa = [...this.pausas.entries()].filter(([, p]) => p.hasta > ahora).map(([proveedor, p]) => ({ proveedor, motivo: p.motivo, hasta: new Date(p.hasta).toISOString() }));
    const orden = ordenDeIntento({ cadena: lista.lista, modo: 'orden', giro: 0, pausas: this.pausas, ahora });
    const libre = orden.find((p) => !enPausa.some((x) => x.proveedor === p));
    // El principal: el primero de la lista; con «porcentaje», el de mayor porcentaje (el que lleva más tráfico).
    const pesos = vigente?.pesos ?? null;
    const primero =
      lista.modo === 'porcentaje' && pesos
        ? [...lista.lista].sort((a, b) => (pesos[b] ?? 0) - (pesos[a] ?? 0))[0]
        : lista.lista[0];
    // Fuera hasta que vuelva a responder: su último fallo (de las últimas 24 h) es posterior a su última respuesta. Que
    // venza la pausa o se reinicie el proceso no cuenta como «se recuperó».
    const falloPrincipal = primero ? (this.ultimoFallo.get(primero) ?? 0) : 0;
    const respaldoActivo = primero !== undefined && falloPrincipal >= desde && falloPrincipal > (this.ultimoOk.get(primero) ?? 0);
    return {
      enUso: libre ?? orden[0] ?? null,
      respaldoActivo,
      modo: lista.modo,
      lista: lista.lista,
      ultimo: this.ultimo ? { proveedor: this.ultimo.proveedor, en: new Date(this.ultimo.en).toISOString() } : null,
      enPausa,
      ultimas24h: { respaldos, fallos, saldoAgotado: [...saldo], claveRechazada: [...clave] },
    };
  }

  private anotar(e: EventoModelo): void {
    this.eventos.push(e);
    if (this.eventos.length > MAX_EVENTOS) this.eventos.splice(0, this.eventos.length - MAX_EVENTOS);
    void this.almacen?.guardar(e);
  }
}
