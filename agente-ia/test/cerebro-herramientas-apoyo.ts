/**
 * Apoyo de las pruebas del cerebro con herramientas (AGENTE_CEREBRO=herramientas, `src/cerebro/`): un modelo falso que
 * sigue un guion (llama herramientas o escribe), un CRM falso de la Agenda de la IA y una conversación de varios turnos
 * con el Redis en memoria. Todo sintético: ninguna llamada al modelo real ni dato de un cliente real.
 */
import type { ContextoAgente, FranjaAgendaIa, PeticionApartarAgendaIa, PeticionConfirmarAgendaIa } from '../src/comun/contratos';
import { CerebroHerramientas, type EntradaCerebro, type PuertoRevisor, type ResultadoCerebro } from '../src/cerebro/cerebro';
import { MemoriaEstadoCerebro, MemoriaMensajesCerebro } from '../src/cerebro/estado';
import { AVISO_JSON_CORTADO, AVISO_SOLO_JSON } from '../src/cerebro/afirmaciones';
import type { Herramienta, MensajeModelo, OpcionesModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { MemoriaHistorial, type EntradaHistorial } from '../src/llm/historial';
import { redisEnMemoria, validarSecuencia } from './apoyo';
import { conocimientoSembrado } from './apoyo-crm-sembrado';
import type { CacheConocimientoCrm } from '../src/cerebro/cache-conocimiento';

/** Jueves, 10:00 a. m. de la ciudad del negocio. */
export const AHORA = new Date('2026-11-12T15:00:00Z');

export const FRANJAS: FranjaAgendaIa[] = [
  { inicio: '2026-11-12T14:00:00-05:00', fin: '2026-11-12T14:30:00-05:00', cupoLibre: 2 },
  { inicio: '2026-11-13T09:00:00-05:00', fin: '2026-11-13T09:30:00-05:00', cupoLibre: 2 },
  { inicio: '2026-11-13T15:00:00-05:00', fin: '2026-11-13T15:30:00-05:00', cupoLibre: 2 },
  { inicio: '2026-11-17T10:00:00-05:00', fin: '2026-11-17T10:30:00-05:00', cupoLibre: 2 },
];

export const CONTEXTO: ContextoAgente = {
  cuentaId: 'cuenta-prueba',
  persona: { tipo: 'lead', id: '00000000-0000-4000-8000-000000000001', nombre: null, nueva: true },
  recurrente: false,
  ajustes: { tono: 'calido', costoAsesoriaCop: 300_000, textoIdentificacion: '' },
  servicios: [{ nombre: 'Plan premium', descripcionPublica: '', precioReferenciaCop: 450_000 }],
  referente: null,
  pausa: { global: false, cuenta: false, canal: false },
};

export interface VistaModelo {
  mensajes: MensajeModelo[];
  herramientas: Herramienta[];
  opciones: OpcionesModelo | undefined;
}
export type Paso = RespuestaModelo | ((mensajes: MensajeModelo[], opciones?: OpcionesModelo) => RespuestaModelo) | Error;

let idLlamada = 0;
/** El modelo llama a una o varias herramientas. */
export function herramienta(...llamadas: [string, Record<string, unknown>][]): RespuestaModelo {
  return {
    mensaje: { role: 'assistant', content: null, tool_calls: llamadas.map(([name, args]) => ({ id: `call_${++idLlamada}`, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } })) },
    tokensEntrada: 100,
    tokensSalida: 10,
    finishReason: 'tool_calls',
  };
}
/** El modelo escribe. */
export function texto(contenido: string, finishReason = 'stop'): RespuestaModelo {
  return { mensaje: { role: 'assistant', content: contenido }, tokensEntrada: 100, tokensSalida: 20, finishReason };
}

/**
 * R10 (F3): qué hace el modelo falso cuando el cerebro le pide «solo el JSON» (su respuesta no lo era o se cortó):
 *  · `repite` (por defecto): lo de un modelo que no cumple: repite lo mismo (el texto plano otra vez, o cortado otra vez),
 *    sin gastar un paso del guion. Así las pruebas escritas con respuestas en texto plano siguen probando lo suyo;
 *  · `guion`: la respuesta es el siguiente paso del guion (las pruebas del reintento, test/json-en-cada-llamada.test.ts).
 */
export type ReintentoJson = 'repite' | 'guion';
const esReintentoJson = (mensajes: readonly MensajeModelo[]) => {
  const u = mensajes.at(-1);
  return u?.role === 'system' && (u.content === AVISO_SOLO_JSON || u.content === AVISO_JSON_CORTADO);
};

/** Un modelo falso que sigue el guion (una respuesta por petición) y guarda lo que vio en cada una. */
export function modeloGuion(pasos: Paso[], reintento: ReintentoJson = 'repite'): PuertoModelo & { vistas: VistaModelo[]; quedan: () => number } {
  const cola = [...pasos];
  const vistas: VistaModelo[] = [];
  let ultima: RespuestaModelo | null = null;
  return {
    vistas,
    quedan: () => cola.length,
    async completar(mensajes, herramientas, _plazo, opciones) {
      validarSecuencia(mensajes);
      if (reintento === 'repite' && ultima && esReintentoJson(mensajes)) return { ...ultima, mensaje: { ...ultima.mensaje } };
      vistas.push({ mensajes: JSON.parse(JSON.stringify(mensajes)) as MensajeModelo[], herramientas, opciones });
      const p = cola.shift();
      if (!p) throw new Error('guion agotado');
      if (p instanceof Error) throw p;
      ultima = typeof p === 'function' ? p(mensajes, opciones) : p;
      return ultima;
    },
  };
}

/** El CRM falso: la Agenda de la IA y (opcional) el catálogo. `caido`: todo lanza. */
export function crmFalso(opciones: { caido?: boolean; confirmar?: 'ok' | 'error'; abonoCop?: number } = {}) {
  const llamadas = { franjas: 0, apartar: [] as PeticionApartarAgendaIa[], liberar: [] as string[], confirmar: [] as PeticionConfirmarAgendaIa[] };
  let n = 0;
  const inicios = new Map<string, string>();
  return {
    llamadas,
    async agendaIaFranjas(q: { desde?: string }) {
      llamadas.franjas += 1;
      if (opciones.caido) throw new Error('crm caído');
      return { activa: true, zona: 'America/Bogota' as const, motivo: null, franjas: FRANJAS.filter((f) => !q.desde || f.inicio.startsWith(q.desde)) };
    },
    async agendaIaApartar(p: PeticionApartarAgendaIa) {
      llamadas.apartar.push(p);
      if (opciones.caido) throw new Error('crm caído');
      const reservaId = `reserva-${++n}`;
      inicios.set(reservaId, p.inicio);
      // La regla del abono del negocio: la cita pide un abono antes de confirmarse.
      return { ok: true as const, reservaId, inicio: p.inicio, fin: p.inicio, estado: 'apartada' as const, ...(opciones.abonoCop ? { abono: { montoCop: opciones.abonoCop, dias: 2 } } : {}) };
    },
    async agendaIaLiberar(p: { reservaId: string }) {
      llamadas.liberar.push(p.reservaId);
      return { ok: true, estado: 'liberada' as const };
    },
    async agendaIaConfirmar(p: PeticionConfirmarAgendaIa) {
      llamadas.confirmar.push(p);
      if (opciones.caido || opciones.confirmar === 'error') throw new Error('crm caído');
      const inicio = inicios.get(p.reservaId) ?? FRANJAS[0]!.inicio;
      return { ok: true as const, reservaId: p.reservaId, inicio, fin: inicio, estado: 'confirmada' as const };
    },
    // el conocimiento del negocio llega SIEMPRE por el CRM (sembrado como la carga real); caído, todo lanza.
    ...(opciones.caido ? conocimientoCaido() : conocimientoSembrado()),
  };
}

/** Las rutas de conocimiento de un CRM que no responde. */
export function conocimientoCaido() {
  const caido = async (): Promise<never> => {
    throw new Error('crm caído');
  };
  return { agenteCatalogoBuscar: caido, agenteCatalogoIndice: caido, agenteNegocio: caido, agenteNegocioCategoria: caido, agenteReglas: caido };
}

/** Una conversación de varios turnos sobre el mismo Redis en memoria: el historial lo lleva la prueba, como casos-turno. */
/**
 * (Datos para agendar): en producción el código exige los datos obligatorios
 * antes de apartar y de pasar a una persona (`exigirDatos`, por defecto encendido en el cerebro). Las conversaciones de las
 * pruebas anteriores a esa decisión prueban otras cosas (el resumen, la confirmación, la menor, el CRM caído) con flujos que
 * apartaban antes de los datos: por eso este apoyo lo apaga salvo que la prueba lo pida (`exigirDatos: true`). La política
 * se prueba en test/revisor-alineado.test.ts y test/cerebro-herramientas-traspaso.test.ts.
 */
export function conversacion(opciones: { crm?: ReturnType<typeof crmFalso>; revisor?: PuertoRevisor; iaConfirma?: boolean; idioma?: 'es' | 'en'; seudonimiza?: boolean; reintentoJson?: ReintentoJson; exigirDatos?: boolean; cacheConocimiento?: CacheConocimientoCrm } = {}) {
  const redis = redisEnMemoria();
  const memoria = new MemoriaHistorial(redis, { warn: () => undefined });
  const crm = opciones.crm ?? crmFalso();
  const historial: EntradaHistorial[] = [];
  const avisos: string[] = [];
  return {
    redis,
    memoria,
    crm,
    historial,
    avisos,
    /** Un turno: los mensajes del cliente y el guion del modelo para este turno. */
    async turno(mensajes: string | string[], pasos: Paso[], extra: Partial<EntradaCerebro> = {}): Promise<{ r: ResultadoCerebro | null; modelo: ReturnType<typeof modeloGuion> }> {
      const modelo = modeloGuion(pasos, opciones.reintentoJson);
      // R6 (H3): con la memoria de lo que escribió en turnos anteriores (en claro, para el anclaje), como en producción.
      const cerebro = new CerebroHerramientas({ modelo, crm, estado: new MemoriaEstadoCerebro(redis), memoria, mensajes: new MemoriaMensajesCerebro(redis), exigirDatos: opciones.exigirDatos === true, ...(opciones.seudonimiza ? { seudonimiza: true } : {}), ...(opciones.revisor ? { revisor: opciones.revisor } : {}), ...(opciones.cacheConocimiento ? { cacheConocimiento: opciones.cacheConocimiento } : {}), log: { warn: () => undefined } });
      const r = await cerebro.turno({
        conversacionId: '4242',
        mensajes: Array.isArray(mensajes) ? mensajes : [mensajes],
        historial: [...historial],
        contexto: CONTEXTO,
        ahora: AHORA,
        iaConfirma: opciones.iaConfirma ?? true,
        ...(opciones.idioma ? { idioma: opciones.idioma } : {}),
        ...extra,
      });
      if (r) historial.push(...r.historial);
      return { r, modelo };
    },
    /** Todo lo guardado en el Redis en memoria (estado, datos), como texto. */
    guardado(): string {
      return JSON.stringify([...redis.datos.entries()].map(([k, v]) => [k, [...v.entries()]]));
    },
  };
}

/**
 * R6 (H1): un modelo REVISOR falso pero realista. Como el modelo real en la prueba en vivo (auditoria-r4/verificador-r6.md,
 * arnes/revisor-real.mts), se fía de lo que el sistema le dice que falta (`estado.faltanSegunElTexto`): rechaza si la
 * candidata pide el «sí» o confirma con algo faltante (confirma_incompleta), si pide un dato que no falta (pide_lo_dado), o
 * si con la cita apartada no pide lo que falta (no_responde); y si ella preguntó el precio y la candidata no da ningún
 * valor (no_responde). Si no, aprueba. Guarda cada vista que recibió (lo que sale hacia el modelo, ya tapado).
 */
export function modeloRevisorRealista(): PuertoModelo & { veces: number; vistas: { faltanSegunElTexto: string[]; candidata: string; tramoActual: { n: number; texto: string }[] }[]; rechazos: string[][] } {
  const pide: Record<string, RegExp> = {
    nombre: /\bnombre\b/,
    apellido: /\bapellidos?\b|\bnombre completo\b/,
    documento: /\bdocumento\b|\bcedula\b/,
    edad: /\bedad\b|\banos tienes\b/,
    servicio: /\bservicio\b|\bpara que (?:es|seria) la asesoria\b/,
  };
  const plano = (t: string) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const m = {
    veces: 0,
    vistas: [] as { faltanSegunElTexto: string[]; candidata: string; tramoActual: { n: number; texto: string }[] }[],
    rechazos: [] as string[][],
    async completar(mensajes: MensajeModelo[]): Promise<RespuestaModelo> {
      m.veces += 1;
      const vista = JSON.parse(String(mensajes[1]?.content)) as { candidata: string; tramoActual: { n: number; texto: string }[]; estado: { cita: string; faltanSegunElTexto: string[] } };
      m.vistas.push({ faltanSegunElTexto: vista.estado.faltanSegunElTexto, candidata: vista.candidata, tramoActual: vista.tramoActual });
      const c = plano(vista.candidata);
      const faltan = vista.estado.faltanSegunElTexto;
      const problemas: { codigo: string; mensaje: number | null; detalle: string }[] = [];
      if (/la dejo agendada|confirmas (?:la|tu) (?:cita|asesoria)|responde si/.test(c) && faltan.length) problemas.push({ codigo: 'confirma_incompleta', mensaje: null, detalle: `faltan ${faltan.join(', ')}` });
      for (const [k, rx] of Object.entries(pide)) {
        if (!faltan.includes(k) && rx.test(c) && /\?|me (?:compartes|das|falta)|necesito/.test(c) && !(k === 'nombre' && faltan.includes('apellido'))) problemas.push({ codigo: 'pide_lo_dado', mensaje: null, detalle: `pide ${k}` });
      }
      if (['apartada', 'esperando_confirmacion'].includes(vista.estado.cita)) {
        const sinPedir = faltan.filter((k) => k !== 'horario' && pide[k] && !pide[k]!.test(c));
        if (sinPedir.length) problemas.push({ codigo: 'no_responde', mensaje: null, detalle: `no pide ${sinPedir.join(', ')}` });
      }
      const precio = vista.tramoActual.find((t) => /cuanto (?:cuesta|vale)|\bprecio\b|\bvalor\b/.test(plano(t.texto)));
      if (precio && !/\$|\d{3}\.\d{3}/.test(vista.candidata)) problemas.push({ codigo: 'no_responde', mensaje: precio.n, detalle: 'preguntó el precio' });
      const r = problemas.length ? { ok: false, problemas, correcciones: problemas.map((p) => `${p.codigo}: ${p.detalle}`) } : { ok: true };
      if (problemas.length) m.rechazos.push(problemas.map((p) => p.codigo));
      return { mensaje: { role: 'assistant', content: JSON.stringify(r) }, tokensEntrada: 900, tokensSalida: 40, finishReason: 'stop' };
    },
  };
  return m;
}

/** El resultado de la herramienta `nombre` en lo que vio el modelo después de llamarla. */
export function resultadoDe(vistas: readonly VistaModelo[], nombre: string): Record<string, unknown> | null {
  for (const v of vistas) {
    const llamadas = v.mensajes.flatMap((m) => m.tool_calls ?? []);
    const id = llamadas.find((l) => l.function.name === nombre)?.id;
    const r = id ? v.mensajes.find((m) => m.role === 'tool' && m.tool_call_id === id) : null;
    if (r?.content) return JSON.parse(r.content) as Record<string, unknown>;
  }
  return null;
}
