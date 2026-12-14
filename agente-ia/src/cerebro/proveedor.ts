/*
 * ─── S3a · El cerebro con herramientas como proveedor de Nest ──────────────────────────────────────────
 *
 * Solo existe con `AGENTE_CEREBRO=herramientas`; con cualquier otro valor la fábrica devuelve `null` y `CasosTurno` sigue
 * el camino actual sin cambios. Con `AGENTE_REVISOR=encendido`, el revisor por tramos (`revisorParaElCerebro`, S2b) revisa
 * cada candidata del cerebro (hasta 2 correcciones y luego la respuesta que sigue, nunca un traspaso por un error).
 * Dependencias: el modelo (PUERTO_MODELO), el CRM (la Agenda de la IA y el catálogo, PUERTO_CRM) y el historial (Redis sin
 * persistencia: los valores de los datos y el estado del cerebro, sin valores personales).
 */
import type { PuertoModelo } from '../llm/cliente';
import type { ClienteHistorial, MemoriaHistorial } from '../llm/historial';
import { configuracionRevisor } from '../llm/validador';
import type { BaseDatos } from '../nucleo/base-datos';
import { revisorParaElCerebro } from '../revisor/cerebro';
import type { CacheConocimientoCrm } from './cache-conocimiento';
import { CerebroHerramientas, type DependenciasCerebro } from './cerebro';
import { ModeloConTopeDiario } from './consumo-modelo';
import { modoCerebro } from './enganche';
import { seudonimizaEncendido } from './seudonimiza';
import { MemoriaEstadoCerebro, MemoriaMensajesCerebro, estadoInicial, type MensajeAnterior, type PuertoEstadoCerebro, type PuertoMensajesCerebro } from './estado';

/** El estado del cerebro sobre el Redis volátil del historial; sin él (inactivo), cada turno empieza de cero. */
export function estadoSobreHistorial(historial: Pick<MemoriaHistorial, 'clienteVolatil'>): PuertoEstadoCerebro {
  const memoria = () => {
    const cliente: ClienteHistorial | null = historial.clienteVolatil();
    return cliente ? new MemoriaEstadoCerebro(cliente) : null;
  };
  return {
    async leer(conversacionId) {
      return (await memoria()?.leer(conversacionId)) ?? estadoInicial();
    },
    async guardar(conversacionId, estado) {
      await memoria()?.guardar(conversacionId, estado);
    },
  };
}

/** R6 (H3): lo que ella escribió en turnos anteriores, en claro, sobre el Redis volátil del historial; sin él, nada. */
export function mensajesSobreHistorial(historial: Pick<MemoriaHistorial, 'clienteVolatil'>): PuertoMensajesCerebro {
  const memoria = () => {
    const cliente: ClienteHistorial | null = historial.clienteVolatil();
    return cliente ? new MemoriaMensajesCerebro(cliente) : null;
  };
  return {
    async leer(conversacionId): Promise<MensajeAnterior[]> {
      return (await memoria()?.leer(conversacionId)) ?? [];
    },
    async recordar(conversacionId, nuevos) {
      await memoria()?.recordar(conversacionId, nuevos);
    },
    async olvidar(conversacionId) {
      await memoria()?.olvidar(conversacionId);
    },
  };
}

/**
 * (gasto medido en vivo: ~81 mil tokens en 7 turnos): `AGENTE_REVISOR_LIGERO` (encendido por defecto | apagado).
 * Encendido, un turno sencillo que las comprobaciones de código del revisor aprueban no llama al modelo revisor
 * (`revisionSencilla`). R7 (H-R7-6: 46 mil tokens y 17,5 llamadas por conversación, el revisor ≈ 35 % de los tokens):
 * encendido por defecto; `apagado` vuelve a revisar todo con el modelo. Un valor raro hace fallar el arranque, como los
 * demás interruptores. Pura.
 */
export function revisorLigero(entorno: Readonly<Record<string, string | undefined>>): boolean {
  const v = (entorno['AGENTE_REVISOR_LIGERO'] ?? '').trim().toLowerCase();
  if (v === 'apagado') return false;
  if (!v || v === 'encendido') return true;
  throw new Error(`AGENTE_REVISOR_LIGERO inválido: «${v.slice(0, 20)}» (encendido | apagado)`);
}

/**
 * Fase T: los turnos de una conversación con el modelo en 24 h, contados igual que `AgenteLlm.turnosConModelo` (el tope
 * `LLM_TURNOS_CONVERSACION` del camino actual), para que el cerebro respete el mismo tope.
 */
export async function turnosConModelo(db: Pick<BaseDatos, 'query'>, conversacionId: string): Promise<number> {
  const fila = await db.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM turnos WHERE chatwoot_conversacion_id = $1 AND llamadas_modelo > 0 AND recibido_en > now() - interval '24 hours'`,
    [conversacionId],
  );
  return Number(fila.rows[0]?.n ?? 0);
}

/**
 * El cerebro con herramientas (con el revisor si `AGENTE_REVISOR=encendido`). Un valor raro de `AGENTE_REVISOR` hace fallar
 * el arranque, como los demás interruptores.
 * R6 (H5): con `consumo` (la base y `LLM_TOKENS_DIA`), cada petición del cerebro y del revisor aparta y anota sus tokens en
 * `consumo_llm`, el mismo tope diario que los turnos (`ModeloConTopeDiario`). Fase T: con `consumo.turnosConversacion`
 * (`LLM_TURNOS_CONVERSACION`), también el tope de turnos con el modelo por conversación, como el camino actual.
 *
 * Fase T (operación): el panel del CRM puede encender el cerebro y el revisor por turno. Por eso:
 *  · sin `AGENTE_CEREBRO=herramientas`, con `siempre` el cerebro se crea igual, marcado `apagadoPorEntorno` (CasosTurno
 *    sigue el camino actual salvo que el CRM diga `herramientas`); sin `siempre`, `null` como antes;
 *  · el revisor se crea siempre que hay cerebro; `revisorEncendido` dice si se usa cuando el CRM no dice nada.
 * Con el cerebro apagado por el entorno, un valor raro de los interruptores del cerebro no hace fallar el arranque: se
 * avisa y se usa su valor por defecto (antes ni se leían).
 */
export function crearCerebroHerramientas(
  entorno: Readonly<Record<string, string | undefined>>,
  deps: {
    modelo: PuertoModelo;
    crm: DependenciasCerebro['crm'];
    historial: MemoriaHistorial;
    consumo?: { db: Pick<BaseDatos, 'query'>; tokensDia: number; turnosConversacion?: number };
    log?: { warn(m: string): void };
    /** la caché del conocimiento del CRM (la última respuesta buena), compartida con `/salud` y «Probar». */
    cacheConocimiento?: CacheConocimientoCrm;
  },
  opciones: { siempre?: boolean } = {},
): CerebroHerramientas | null {
  const encendido = modoCerebro(entorno) === 'herramientas';
  if (!encendido && !opciones.siempre) return null;
  /** Encendido: un valor raro hace fallar el arranque (R6, H8). Apagado: se avisa y vale el por defecto. */
  const leer = <T>(f: () => T, porDefecto: T, nombre: string, estricto = encendido): T => {
    if (estricto) return f();
    try {
      return f();
    } catch {
      deps.log?.warn(`${nombre} no es válido; con el cerebro con herramientas apagado se usa su valor por defecto.`);
      return porDefecto;
    }
  };
  const seudonimiza = leer(() => seudonimizaEncendido(entorno), false, 'AGENTE_CEREBRO_SEUDONIMIZA');
  const modelo = deps.consumo ? new ModeloConTopeDiario(deps.modelo, deps.consumo.db, deps.consumo.tokensDia, deps.log ? { log: deps.log } : {}) : deps.modelo;
  const revisorEncendido = leer(() => configuracionRevisor(entorno).modo === 'encendido', false, 'AGENTE_REVISOR');
  // `AGENTE_REVISOR_LIGERO` solo se exigía con el revisor encendido; así sigue.
  const revisor = revisorParaElCerebro(modelo, { ligero: leer(() => revisorLigero(entorno), true, 'AGENTE_REVISOR_LIGERO', encendido && revisorEncendido) });
  const consumo = deps.consumo;
  const maximo = consumo?.turnosConversacion;
  return new CerebroHerramientas({
    modelo,
    crm: deps.crm,
    estado: estadoSobreHistorial(deps.historial),
    memoria: deps.historial,
    mensajes: mensajesSobreHistorial(deps.historial),
    ...(seudonimiza ? { seudonimiza } : {}),
    revisor,
    revisorEncendido,
    ...(encendido ? {} : { apagadoPorEntorno: true }),
    ...(consumo && maximo !== undefined ? { topeTurnos: { maximo, contar: (conversacionId: string) => turnosConModelo(consumo.db, conversacionId) } } : {}),
    ...(deps.log ? { log: deps.log } : {}),
    ...(deps.cacheConocimiento ? { cacheConocimiento: deps.cacheConocimiento } : {}),
  });
}
