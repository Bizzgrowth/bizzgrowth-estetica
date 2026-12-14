/**
 * (latencia): medición EN VIVO de lo que tarda un turno del agente con IA, con el modelo REAL (el gateway
 * LiteLLM local) y el CRM local SOLO PARA LEER. Corre el cerebro de verdad (`CerebroHerramientas`, con el revisor por tramos)
 * sobre conversaciones sintéticas que repiten los casos del sandbox en que venció el plazo (casos 2, 5 y 10).
 *
 * Lo que NO hace: no escribe nada en el CRM (apartar, liberar, confirmar, la ficha, beneficiarios, solicitudes… se simulan
 * en memoria; solo se leen la configuración del módulo IA, el catálogo, las reglas, los servicios y los horarios), no
 * toca Chatwoot ni el contenedor `agente-local`, y no guarda nada en el repositorio: la salida (con los textos sintéticos y lo
 * que respondió el modelo) va a `EVAL_SALIDA`, fuera del repo.
 *
 * Es gasto del modelo: exige `EVAL_LLM_CLAVE` (la del gateway) y `EVAL_CRM_TOKEN` (el token de servicio), que se leen del
 * entorno y nunca se imprimen.
 *
 *   EVAL_LLM_URL=http://localhost:4001 EVAL_LLM_CLAVE=… EVAL_CRM_URL=http://localhost:4000/api/interno/agente \
 *   EVAL_CRM_TOKEN=… EVAL_SALIDA=<ruta fuera del repo>.json [EVAL_ESCENARIOS=caso5,caso10] npx tsx evaluacion/latencia-real.ts
 */
import { writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { Logger } from '@nestjs/common';
import { CerebroHerramientas } from '../src/cerebro/cerebro';
import { MemoriaEstadoCerebro, MemoriaMensajesCerebro } from '../src/cerebro/estado';
import type { ContextoAgente } from '../src/comun/contratos';
import { CrmInterno } from '../src/integraciones/crm';
import { ModeloLiteLlm, type Herramienta, type MensajeModelo, type OpcionesModelo, type PuertoModelo, type RespuestaModelo } from '../src/llm/cliente';
import { MemoriaHistorial, type EntradaHistorial } from '../src/llm/historial';
import { ConfiguracionIaEnCaliente } from '../src/nucleo/config-ia';
import type { Configuracion } from '../src/nucleo/configuracion';
import { revisorParaElCerebro } from '../src/revisor/cerebro';
import { redisEnMemoria } from '../test/apoyo';

Logger.overrideLogger(['error']);

/** Un turno: los mensajes de la ráfaga y, si se quiere, uno que llega mientras el agente genera (a los `trasMs`). */
interface PasoReal {
  mensajes: string[];
  llegaTarde?: { texto: string; trasMs: number };
}
/** Conversaciones sintéticas (nombres y documentos inventados) con la forma de los casos del sandbox. */
export const ESCENARIOS_REALES: Record<string, PasoReal[]> = {
  // Caso 5 (#1010): «quiero cita ya» en festivo y «¿puedo ir hoy a las 9 de la noche?».
  caso5: [{ mensajes: ['hola', 'quiero cita ya', 'hoy mismo'] }, { mensajes: ['ay pero yo salgo tarde del trabajo', 'puedo ir hoy como a las 9 de la noche?'] }, { mensajes: ['y en la noche atienden?'] }],
  // Caso 10 (#1015): datos, corrección y «muéstrame los cupos» con un servicio que no es del catálogo.
  caso10: [
    { mensajes: ['hola buenos dias', 'mi nombre es paola andrea nieto', 'cedula 1020345678'] },
    { mensajes: ['tengo 34 años', 'quiero una asesoria para limpieza facial'] },
    { mensajes: ['uy perdon me equivoque', 'mi apellido es nieto cardenas', 'y la cedula es 1020345687 no 78'] },
    { mensajes: ['si muestrame los cupos'] },
    { mensajes: ['la limpieza facial profunda', 'y el primero que me mostraste'] },
  ],
  // Caso 2 (#1007): precios, «es muy caro» con un mensaje que llega mientras genera, y agenda el plan premium.
  caso2: [
    { mensajes: ['hola', 'cuanto vale el plan premium', 'y el servicio premium'] },
    { mensajes: ['uy no, es muy caro'], llegaTarde: { texto: 'no hay algo mas economico?', trasMs: 2_500 } },
    { mensajes: ['mmm bueno', 'pues si agendo el plan premium', 'mejor dicho solo la asesoria del plan premium'] },
  ],
};

interface LlamadaMedida {
  ms: number;
  cerrar: boolean;
  revisor: boolean;
  finish: string | null;
  herramientas: string[];
  tokensEntrada: number;
  tokensSalida: number;
  /** Lo que respondió el modelo (los textos son sintéticos), recortado. */
  contenido: string | null;
  error?: string;
}
export interface TurnoMedido {
  escenario: string;
  paso: number;
  ms: number;
  llamadasModelo: number;
  llamadasRevisor: number;
  msModelo: number;
  msRevisor: number;
  herramientas: { nombre: string; ms: number }[];
  respaldo: string | null;
  formato: string | null;
  verificacion: string[];
  texto: string;
  llamadas: LlamadaMedida[];
}

const requerida = (nombre: string): string => {
  const v = process.env[nombre]?.trim();
  if (!v) throw new Error(`Falta ${nombre} en el entorno.`);
  return v;
};

/** El modelo real, medido llamada por llamada. `revisor`: si la petición es del revisor (sin herramientas, otro sistema). */
function modeloMedido(real: PuertoModelo, registro: () => LlamadaMedida[]): PuertoModelo {
  return {
    async completar(mensajes: MensajeModelo[], herramientas: Herramienta[], plazo: AbortSignal, opciones?: OpcionesModelo): Promise<RespuestaModelo> {
      const desde = performance.now();
      const revisor = herramientas.length === 0;
      try {
        const r = await real.completar(mensajes, herramientas, plazo, opciones);
        registro().push({
          ms: Math.round(performance.now() - desde),
          cerrar: opciones?.cerrar === true,
          revisor,
          finish: r.finishReason ?? null,
          herramientas: (r.mensaje.tool_calls ?? []).map((t) => t.function.name),
          tokensEntrada: r.tokensEntrada,
          tokensSalida: r.tokensSalida,
          contenido: typeof r.mensaje.content === 'string' ? r.mensaje.content.slice(0, 1_500) : null,
        });
        return r;
      } catch (error) {
        registro().push({ ms: Math.round(performance.now() - desde), cerrar: opciones?.cerrar === true, revisor, finish: null, herramientas: [], tokensEntrada: 0, tokensSalida: 0, contenido: null, error: String(error).slice(0, 160) });
        throw error;
      }
    },
  };
}

/** Lo que se lee del CRM real; todo lo demás (escrituras) se simula en memoria. */
const LECTURAS = new Set(['agendaIaFranjas', 'agenteCatalogoBuscar', 'agenteCatalogoIndice', 'agenteNegocio', 'agenteReglas', 'configuracionIa', 'iaServicios', 'iaServicio', 'iaProfesionales', 'fichaIa']);
function crmSoloLectura(real: CrmInterno): CrmInterno {
  let n = 0;
  const simuladas: Record<string, (...a: never[]) => Promise<unknown>> = {
    agendaIaApartar: async (p: { inicio: string; fin?: string }) => ({ ok: true, reservaId: `medicion-${++n}`, inicio: p.inicio, fin: p.fin ?? p.inicio, estado: 'apartada' }),
    agendaIaLiberar: async () => ({ ok: true, estado: 'liberada' }),
    agendaIaConfirmar: async () => {
      throw new Error('simulado: sin confirmar en la medición');
    },
  };
  return new Proxy(real, {
    get(objetivo, prop, receptor) {
      const v = Reflect.get(objetivo, prop, receptor) as unknown;
      if (typeof prop !== 'string' || typeof v !== 'function') return v;
      if (LECTURAS.has(prop)) return (v as (...a: unknown[]) => unknown).bind(objetivo);
      if (prop in simuladas) return simuladas[prop];
      // Cualquier otra escritura: como un CRM sin esa ruta (el agente sigue con su respaldo).
      return async () => {
        throw new Error(`simulado: ${prop} no escribe en la medición`);
      };
    },
  });
}

const CONTEXTO: ContextoAgente = {
  cuentaId: 'cuenta-medicion',
  persona: { tipo: 'lead', id: '00000000-0000-4000-8000-00000000abcd', nombre: null, nueva: true },
  recurrente: false,
  ajustes: { tono: 'calido', costoAsesoriaCop: 300_000, textoIdentificacion: '' },
  servicios: [],
  referente: null,
  pausa: { global: false, cuenta: false, canal: false },
};

export async function medirEnVivo(): Promise<TurnoMedido[]> {
  const configuracion = {
    llm: { url: process.env['EVAL_LLM_URL'] ?? 'http://localhost:4001', clave: requerida('EVAL_LLM_CLAVE'), modelo: process.env['EVAL_LLM_MODELO'] ?? 'agente', proveedor: 'deepseek', respaldo: [] },
    crm: { url: process.env['EVAL_CRM_URL'] ?? 'http://localhost:4000/api/interno/agente', token: requerida('EVAL_CRM_TOKEN') },
  } as unknown as Configuracion;
  const crmReal = new CrmInterno(configuracion);
  const crm = crmSoloLectura(crmReal);
  const configIa = await new ConfiguracionIaEnCaliente(crmReal).vigente();
  let llamadas: LlamadaMedida[] = [];
  const modelo = modeloMedido(new ModeloLiteLlm(configuracion), () => llamadas);
  const elegidos = (process.env['EVAL_ESCENARIOS'] ?? Object.keys(ESCENARIOS_REALES).join(',')).split(',').map((s) => s.trim()).filter(Boolean);
  const salida: TurnoMedido[] = [];
  for (const escenario of elegidos) {
    const pasos = ESCENARIOS_REALES[escenario];
    if (!pasos) throw new Error(`escenario desconocido: ${escenario}`);
    const redis = redisEnMemoria();
    const memoria = new MemoriaHistorial(redis, { warn: () => undefined });
    const cerebro = new CerebroHerramientas({
      modelo,
      crm: crm as never,
      estado: new MemoriaEstadoCerebro(redis),
      memoria,
      mensajes: new MemoriaMensajesCerebro(redis),
      seudonimiza: true,
      revisor: revisorParaElCerebro(modelo, { ligero: true }),
      revisorEncendido: true,
      adelantarHorarios: true,
      log: { warn: () => undefined },
    });
    const historial: EntradaHistorial[] = [];
    const conversacionId = `medicion-${escenario}-${Date.now()}`;
    for (const [i, paso] of pasos.entries()) {
      llamadas = [];
      const desde = performance.now();
      const tarde = paso.llegaTarde;
      const r = await cerebro.turno({
        conversacionId,
        mensajes: paso.mensajes,
        historial: [...historial],
        contexto: CONTEXTO,
        idioma: 'es',
        iaConfirma: false,
        ahora: new Date(),
        configuracionIa: configIa,
        primerMensaje: i === 0,
        ...(tarde ? { mensajesNuevos: async () => (performance.now() - desde >= tarde.trasMs ? [{ id: `tarde-${i}`, texto: tarde.texto }] : []) } : {}),
      });
      const ms = Math.round(performance.now() - desde);
      if (r) historial.push(...r.historial);
      const flags = r?.flags ?? [];
      salida.push({
        escenario,
        paso: i + 1,
        ms,
        llamadasModelo: llamadas.filter((l) => !l.revisor).length,
        llamadasRevisor: llamadas.filter((l) => l.revisor).length,
        msModelo: llamadas.filter((l) => !l.revisor).reduce((n, l) => n + l.ms, 0),
        msRevisor: llamadas.filter((l) => l.revisor).reduce((n, l) => n + l.ms, 0),
        herramientas: (r?.traza.herramientas ?? []).map((h) => ({ nombre: h.nombre, ms: h.ms })),
        respaldo: r?.traza.error ?? (r ? null : 'sin_resultado'),
        formato: flags.find((f) => f.startsWith('cerebro:formato='))?.slice('cerebro:formato='.length) ?? null,
        verificacion: flags.filter((f) => f.startsWith('cerebro:verificacion=') || f.startsWith('revisor:')),
        texto: r?.texto ?? '',
        llamadas,
      });
      process.stderr.write(`${escenario} paso ${i + 1}: ${ms} ms, ${llamadas.length} llamadas${r?.traza.error ? `, RESPALDO ${r.traza.error}` : ''}\n`);
    }
  }
  return salida;
}

/** La mediana y el percentil 90 (por rango más cercano) de una lista de números. Pura. */
export function medianaYP90(valores: readonly number[]): { mediana: number; p90: number } {
  const o = [...valores].sort((a, b) => a - b);
  if (!o.length) return { mediana: 0, p90: 0 };
  const rango = (p: number) => o[Math.min(o.length - 1, Math.max(0, Math.ceil(p * o.length) - 1))]!;
  return { mediana: o.length % 2 ? o[(o.length - 1) / 2]! : Math.round((o[o.length / 2 - 1]! + o[o.length / 2]!) / 2), p90: rango(0.9) };
}

async function principal(): Promise<void> {
  const ruta = requerida('EVAL_SALIDA');
  const turnos = await medirEnVivo();
  const ms = medianaYP90(turnos.map((t) => t.ms));
  const llamadas = medianaYP90(turnos.map((t) => t.llamadasModelo + t.llamadasRevisor));
  const resumen = {
    turnos: turnos.length,
    respaldos: turnos.filter((t) => t.respaldo).length,
    msMediana: ms.mediana,
    msP90: ms.p90,
    llamadasMediana: llamadas.mediana,
    llamadasP90: llamadas.p90,
    llamadasTotal: turnos.reduce((n, t) => n + t.llamadasModelo + t.llamadasRevisor, 0),
  };
  writeFileSync(ruta, JSON.stringify({ resumen, turnos }, null, 2));
  process.stdout.write(
    [
      'escenario paso     ms  nM  msMod  nR  msRev  formato          respaldo',
      ...turnos.map((t) => [t.escenario.padEnd(9), String(t.paso).padStart(4), String(t.ms).padStart(6), String(t.llamadasModelo).padStart(3), String(t.msModelo).padStart(6), String(t.llamadasRevisor).padStart(3), String(t.msRevisor).padStart(6), ` ${(t.formato ?? '-').padEnd(16)}`, t.respaldo ?? '-'].join(' ')),
      JSON.stringify(resumen),
    ].join('\n') + '\n',
  );
}

if (process.argv[1] && /latencia-real\.ts$/.test(process.argv[1])) {
  principal()
    .then(() => process.exit(0))
    .catch((error: unknown) => {
      process.stderr.write(`${String(error)}\n`);
      process.exit(1);
    });
}
