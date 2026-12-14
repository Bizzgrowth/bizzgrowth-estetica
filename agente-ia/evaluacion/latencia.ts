/**
 * (latencia): medición FUERA DE LÍNEA de lo que tarda el agente con IA en un turno, sin el modelo real y sin gastar
 * saldo. Corre el cerebro de verdad (`CerebroHerramientas`) con dobles que TARDAN como sus servicios:
 *  · el modelo: ESTIMACIÓN de un proveedor tipo DeepSeek por el gateway. Tiempo hasta el primer token = base + tokens de
 *    entrada NO cacheados × costo de prefill (+ un costo menor por los cacheados) + tokens de salida / velocidad de salida.
 *    La caché se modela por PREFIJO (como DeepSeek y OpenAI): los caracteres iniciales idénticos a una petición anterior
 *    del mismo proceso cuentan como cacheados. Tokens ≈ caracteres / 3,5;
 *  · el revisor: otra llamada al modelo con su material;
 *  · el CRM (agenda, catálogo) y el Redis: una espera fija por llamada.
 * Los parámetros van arriba (todos ESTIMACIÓN, sin medición en vivo): lo que se compara es la MISMA conversación con el
 * código de antes y el de ahora, con los mismos supuestos. La medición real por etapa la da el registro de tiempos de cada
 * turno en producción (`src/nucleo/tiempos.ts`).
 *
 * El modelo falso responde como lo haría el real según lo que ve: si su contexto ya trae la ficha o los horarios, contesta
 * sin herramienta; si no, los pide (una vuelta más). Las respuestas son sintéticas, sin datos de clientes reales.
 *
 *   npx tsx evaluacion/latencia.ts [--json]
 */
import { performance } from 'node:perf_hooks';
import { CerebroHerramientas, type MaterialRevisor, type PuertoRevisor, type VeredictoRevisor } from '../src/cerebro/cerebro';
import { MemoriaEstadoCerebro, MemoriaMensajesCerebro } from '../src/cerebro/estado';
import type { ContextoAgente, FranjaAgendaIa, PeticionApartarAgendaIa } from '../src/comun/contratos';
import type { Herramienta, MensajeModelo, OpcionesModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { MemoriaHistorial, type EntradaHistorial } from '../src/llm/historial';
import { redisEnMemoria } from '../test/apoyo';
import { readFileSync } from 'node:fs';
import { conCuandoAplica, leerConfiguracionIa, type ConfiguracionIaEfectiva } from '../src/nucleo/config-ia';
import { armarPrompt } from '../src/cerebro/instrucciones';

/**
 * la configuración publicada en el CRM con la que se arma el prompt (`CONFIG_IA_JSON`: la respuesta de `GET /ia`;
 * `CONFIG_IA_PROCS`: la de `ia/servicios`). Sin ellas, los valores por defecto.
 */
function configuracionDelEntorno(): ConfiguracionIaEfectiva | null {
  const ruta = process.env['CONFIG_IA_JSON'];
  if (!ruta) return null;
  const procs = process.env['CONFIG_IA_PROCS'];
  const config = leerConfiguracionIa(JSON.parse(readFileSync(ruta, 'utf8')));
  return { ...(procs ? conCuandoAplica(config, JSON.parse(readFileSync(procs, 'utf8'))) : config), origen: 'crm' };
}
const CONFIG_IA = configuracionDelEntorno();

/** Supuestos (ESTIMACIÓN). */
export const SUPUESTOS = {
  caracteresPorToken: 3.5,
  modeloBaseMs: 600,
  prefillMsPorTokenNoCacheado: 0.08,
  prefillMsPorTokenCacheado: 0.01,
  salidaTokensPorSegundo: 35,
  revisorInstruccionesTokens: 2_500,
  revisorSalidaTokens: 30,
  crmMs: { franjas: 250, apartar: 300, liberar: 150, confirmar: 400, catalogo: 200, indice: 150, negocio: 150, reglas: 150 },
  redisMs: 3,
  /**
   * (sandbox, MEDIDO en las trazas de las 10 conversaciones con 5fce483e): cada petición del cerebro tardó en
   * promedio 2.006 ms en la laptop. Lo de arriba ya da de 1,5 a 3,5 s por petición con el prompt de hoy, así que en los
   * escenarios del sandbox no se suma nada…
   */
  cargaSandboxMs: 0,
  /** …salvo en el turno del caso 2 que venció el plazo: 3 peticiones en 14.660 ms (≈ 4,9 s cada una; laptop cargada). */
  cargaCaso2Ms: 2_000,
} as const;

const espera = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const tokens = (caracteres: number) => Math.ceil(caracteres / SUPUESTOS.caracteresPorToken);

interface Registro {
  llamadasModelo: number;
  msModelo: number;
  llamadasRevisor: number;
  msRevisor: number;
  llamadasCrm: number;
  msCrm: number;
  tokensEntrada: number;
  tokensCacheados: number;
  tokensSalida: number;
}
const registroVacio = (): Registro => ({ llamadasModelo: 0, msModelo: 0, llamadasRevisor: 0, msRevisor: 0, llamadasCrm: 0, msCrm: 0, tokensEntrada: 0, tokensCacheados: 0, tokensSalida: 0 });

/** El prefijo común más largo con alguna petición anterior (la caché por prefijo del proveedor). */
class CachePrefijo {
  private readonly vistos: string[] = [];
  cacheados(texto: string): number {
    let mejor = 0;
    for (const v of this.vistos) {
      const n = Math.min(v.length, texto.length);
      let i = 0;
      while (i < n && v.charCodeAt(i) === texto.charCodeAt(i)) i++;
      if (i > mejor) mejor = i;
    }
    this.vistos.push(texto);
    if (this.vistos.length > 50) this.vistos.shift();
    // La caché de DeepSeek va por bloques de 64 tokens.
    return Math.floor(tokens(mejor) / 64) * 64;
  }
}

const serializar = (mensajes: readonly MensajeModelo[], herramientas: readonly Herramienta[]) => JSON.stringify(herramientas) + mensajes.map((m) => `${m.role}:${m.content ?? ''}${m.tool_calls ? JSON.stringify(m.tool_calls) : ''}`).join('\n');

let id = 0;
const llamar = (...ll: [string, Record<string, unknown>][]): MensajeModelo => ({ role: 'assistant', content: null, tool_calls: ll.map(([name, args]) => ({ id: `c${++id}`, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } })) });
const final = (texto: string, afirmaciones: { tipo: string; valor: string; fuente: string }[], extra: Record<string, unknown> = {}): MensajeModelo => ({
  role: 'assistant',
  content: JSON.stringify({ texto, afirmaciones, afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'informacion', ...extra }),
});

/** Lo que ve el modelo, en texto (los mensajes del sistema y los resultados de herramientas). */
const contexto = (mensajes: readonly MensajeModelo[]) => mensajes.filter((m) => m.role === 'system' || m.role === 'tool').map((m) => m.content ?? '').join('\n');
const usoHerramienta = (mensajes: readonly MensajeModelo[], nombre: string) => mensajes.some((m) => m.tool_calls?.some((t) => t.function.name === nombre));
/** ¿Trae el contexto los horarios ya consultados por el sistema (sin que el modelo llame a ver_horarios)? */
const traeHorarios = (mensajes: readonly MensajeModelo[]) => /HORARIOS DISPONIBLES/.test(contexto(mensajes));
/** ¿Trae el contexto la ficha del plan premium con la duración del efecto? */
const traeFichaPremium = (mensajes: readonly MensajeModelo[]) => /Plan premium botul[ií]nica[^\n]{0,400}(?:Cuánto dura|dura el resultado|meses)/i.test(contexto(mensajes));

/** El guion del modelo por escenario: decide según lo que ve (como el real). */
function decidir(escenario: string, mensajes: readonly MensajeModelo[]): MensajeModelo {
  switch (escenario) {
    case 'saludo':
      return final('¡Hola! Soy el asistente virtual del negocio 🌸 ¿En qué te puedo ayudar hoy?', []);
    case 'info_precio':
      if (!traeFichaPremium(mensajes) && !usoHerramienta(mensajes, 'buscar_servicio')) return llamar(['buscar_servicio', { consulta: 'plan premium' }]);
      return final(
        'El plan premium relaja los músculos de la expresión y su efecto dura en promedio de 4 a 6 meses. El valor exacto lo define el profesional en la asesoría, que cuesta $300.000 y se abona al servicio. ¿Te gustaría agendarla?',
        [
          { tipo: 'servicio', valor: 'efecto de 4 a 6 meses', fuente: usoHerramienta(mensajes, 'buscar_servicio') ? 'buscar_servicio' : 'ESTADO' },
          { tipo: 'precio', valor: 'asesoría $300.000', fuente: 'INSTRUCCIONES' },
        ],
        { tema: 'precio' },
      );
    case 'quiere_agendar':
      if (traeHorarios(mensajes) || usoHerramienta(mensajes, 'ver_horarios')) {
        return final(
          'Claro 🌸 Tengo estos espacios para tu asesoría: 1) mañana viernes 13 a las 9:00 a. m., 2) viernes 13 a las 3:00 p. m., 3) martes 17 a las 10:00 a. m. ¿Cuál te sirve?',
          [{ tipo: 'horario', valor: 'tres opciones', fuente: traeHorarios(mensajes) && !usoHerramienta(mensajes, 'ver_horarios') ? 'HORARIOS' : 'ver_horarios' }],
          { tema: 'agenda' },
        );
      }
      return llamar(['ver_horarios', { servicio: 'Plan premium' }]);
    case 'elige_y_datos':
      if (!usoHerramienta(mensajes, 'apartar_horario')) {
        return llamar(['registrar_datos', { nombres: 'Ana María', apellidos: 'Pérez Gómez', tipoDocumento: 'CC', numeroDocumento: '1032456789', edad: 34 }], ['apartar_horario', { opcion: 2 }]);
      }
      return final('¡Listo, Ana María! Te dejé apartado el viernes 13 a las 3:00 p. m. ¿Confirmamos?', [{ tipo: 'horario', valor: 'viernes 13 3:00 p. m.', fuente: 'apartar_horario' }], { tema: 'agenda', afirmaCupoApartado: true });
    case 'parqueadero_pagos':
      return final('Sí 🌸 Hay parqueaderos cerca del negocio y puedes pagar con tarjeta, efectivo o transferencia.', [{ tipo: 'negocio', valor: 'parqueadero y pagos', fuente: 'INSTRUCCIONES' }]);
    // ─── Sandbox (lunes festivo, 7 a. m.; casos 5, 2 y 10), con lo que hizo el modelo real ───
    case 'c5_hola':
      if (!traeHorarios(mensajes) && !usoHerramienta(mensajes, 'ver_horarios')) return llamar(['ver_horarios', {}]);
      return final(
        '¡Hola! Hoy lunes es festivo y no hay atención; los cupos más próximos son 1) mañana martes 17 de noviembre a las 9:00 a. m., 2) mañana martes 17 a las 12:00 p. m. y 3) el miércoles 18 a las 9:00 a. m. ¿Cuál te sirve y qué te gustaría valorar?',
        [{ tipo: 'horario', valor: 'tres opciones', fuente: usoHerramienta(mensajes, 'ver_horarios') ? 'ver_horarios' : 'HORARIOS' }],
        { tema: 'agenda', ofreceServicio: true, dias: [{ fecha: '2026-11-16', atiende: false }] },
      );
    case 'c5_noche':
      // Lo que respondió el modelo real (caso 5, #1010): repite la hora que ella pidió para decir que a esa hora no se atiende.
      return final(
        'Hoy no atendemos por el festivo, y el negocio atiende hasta las 6:00 p. m., así que a las 9:00 p. m. no hay atención. Te quedan mañana martes 17 a las 9:00 a. m., mañana martes 17 a las 12:00 p. m. o el miércoles 18 a las 9:00 a. m. ¿Alguno te sirve?',
        [{ tipo: 'horario', valor: 'atiende hasta 6:00 p. m.', fuente: 'INSTRUCCIONES' }, { tipo: 'horario', valor: 'cupos ofrecidos', fuente: 'ESTADO' }],
        { tema: 'agenda', ofreceServicio: true, dias: [{ fecha: '2026-11-16', atiende: false }] },
      );
    case 'c2_precio':
      if (!usoHerramienta(mensajes, 'buscar_servicio')) return llamar(['buscar_servicio', { consulta: 'plan premium' }], ['buscar_servicio', { consulta: 'servicio premium' }]);
      return final('El valor del plan premium y del servicio premium lo define el profesional en la asesoría, que cuesta $300.000 y se abona al servicio. ¿Te muestro los cupos?', [{ tipo: 'precio', valor: 'asesoría $300.000', fuente: 'INSTRUCCIONES' }], { tema: 'precio' });
    case 'c2_caro': {
      // Caso 2 (#1007): el modelo busca en el catálogo y responde; si llegó «no hay algo más económico?», responde a todo.
      const conNuevo = mensajes.some((m) => m.role === 'system' && /Mientras escribías, ella envió estos mensajes nuevos/.test(m.content ?? ''));
      if (!usoHerramienta(mensajes, 'buscar_servicio')) return llamar(['buscar_servicio', { consulta: 'servicio premium' }]);
      return final(
        conNuevo
          ? 'Te entiendo, es una inversión. El valor depende de la zona y la cantidad, y lo define el profesional en la asesoría, que cuesta $300.000 y se abona al servicio. ¿Te muestro los cupos?'
          : 'Te entiendo, es una inversión y vale la pena mirarlo con calma. ¿Qué te gustaría mejorar, para mirar qué opciones hay?',
        [{ tipo: 'precio', valor: 'asesoría $300.000', fuente: 'INSTRUCCIONES' }],
        { tema: 'precio' },
      );
    }
    case 'c10_cupos':
      if (!usoHerramienta(mensajes, 'ver_horarios')) return llamar(['ver_horarios', { servicio: 'Limpieza facial profunda' }]);
      return final('Estos son los cupos para tu asesoría: 1) mañana martes 17 a las 9:00 a. m., 2) mañana martes 17 a las 12:00 p. m. y 3) el miércoles 18 a las 9:00 a. m. ¿Cuál te sirve?', [{ tipo: 'horario', valor: 'tres opciones', fuente: 'ver_horarios' }], { tema: 'agenda', ofreceServicio: true });
    default:
      throw new Error(`escenario desconocido: ${escenario}`);
  }
}

/**
 * (MEDIDO con el modelo real, `evaluacion/latencia-real.ts`): con `json_object`, historial y la petición
 * terminando en el mensaje de ella, DeepSeek devolvía SOLO ESPACIOS (6 de 11 turnos; 5 de 5 al repetir el caso 5). Con un
 * aviso del sistema al final (`recordatorioFinal`), 0 de 11. Solo en los escenarios del sandbox (los medidos).
 */
const BLANCO: MensajeModelo = { role: 'assistant', content: ' '.repeat(300) };
function responderiaEnBlanco(mensajes: readonly MensajeModelo[], opciones: OpcionesModelo | undefined, mensaje: MensajeModelo): boolean {
  if ((opciones as { recordatorioFinal?: string } | undefined)?.recordatorioFinal || mensaje.tool_calls?.length) return false;
  return mensajes.at(-1)?.role === 'user' && mensajes.some((m) => m.role === 'assistant' && !m.tool_calls);
}

function modeloQueTarda(escenario: () => string, registro: () => Registro, cache: CachePrefijo, carga: () => { extraMs: number; blancos: boolean } = () => ({ extraMs: 0, blancos: false })): PuertoModelo {
  return {
    async completar(mensajes: MensajeModelo[], herramientas: Herramienta[], _plazo: AbortSignal, opciones?: OpcionesModelo): Promise<RespuestaModelo> {
      const aviso = (opciones as { recordatorioFinal?: string } | undefined)?.recordatorioFinal;
      const texto = serializar(aviso ? [...mensajes, { role: 'system', content: aviso }] : mensajes, herramientas);
      const entrada = tokens(texto.length);
      const cacheados = Math.min(entrada, cache.cacheados(texto));
      const decidido = decidir(escenario(), mensajes);
      const mensaje = carga().blancos && responderiaEnBlanco(mensajes, opciones, decidido) ? BLANCO : decidido;
      const salida = mensaje === BLANCO ? 100 : tokens((mensaje.content ?? '').length + JSON.stringify(mensaje.tool_calls ?? '').length);
      const ms = carga().extraMs + SUPUESTOS.modeloBaseMs + (entrada - cacheados) * SUPUESTOS.prefillMsPorTokenNoCacheado + cacheados * SUPUESTOS.prefillMsPorTokenCacheado + (salida / SUPUESTOS.salidaTokensPorSegundo) * 1000;
      const desde = performance.now();
      await espera(ms);
      const r = registro();
      r.llamadasModelo += 1;
      r.msModelo += performance.now() - desde;
      r.tokensEntrada += entrada;
      r.tokensCacheados += cacheados;
      r.tokensSalida += salida;
      return { mensaje, tokensEntrada: entrada, tokensSalida: salida, finishReason: mensaje.tool_calls ? 'tool_calls' : 'stop' };
    },
  };
}

function revisorQueTarda(registro: () => Registro): PuertoRevisor {
  return {
    async revisar(material: MaterialRevisor): Promise<VeredictoRevisor> {
      const entrada = tokens(JSON.stringify(material).length) + SUPUESTOS.revisorInstruccionesTokens;
      const ms = SUPUESTOS.modeloBaseMs + entrada * SUPUESTOS.prefillMsPorTokenNoCacheado + (SUPUESTOS.revisorSalidaTokens / SUPUESTOS.salidaTokensPorSegundo) * 1000;
      const desde = performance.now();
      await espera(ms);
      const r = registro();
      r.llamadasRevisor += 1;
      r.msRevisor += performance.now() - desde;
      return { ok: true, origen: 'modelo', uso: { llamadas: 1, tokensEntrada: entrada, tokensSalida: SUPUESTOS.revisorSalidaTokens } };
    },
  };
}

const FRANJAS: FranjaAgendaIa[] = [
  { inicio: '2026-11-13T09:00:00-05:00', fin: '2026-11-13T09:30:00-05:00', cupoLibre: 2 },
  { inicio: '2026-11-13T15:00:00-05:00', fin: '2026-11-13T15:30:00-05:00', cupoLibre: 2 },
  { inicio: '2026-11-17T10:00:00-05:00', fin: '2026-11-17T10:30:00-05:00', cupoLibre: 2 },
];

function crmQueTarda(registro: () => Registro, franjas: readonly FranjaAgendaIa[] = FRANJAS) {
  const conEspera = async <T>(ms: number, valor: T): Promise<T> => {
    const desde = performance.now();
    await espera(ms);
    const r = registro();
    r.llamadasCrm += 1;
    r.msCrm += performance.now() - desde;
    return valor;
  };
  let n = 0;
  return {
    agendaIaFranjas: (q: { desde?: string }) => conEspera(SUPUESTOS.crmMs.franjas, { activa: true, zona: 'America/Bogota' as const, motivo: null, franjas: franjas.filter((f) => !q.desde || f.inicio.startsWith(q.desde)) }),
    agendaIaApartar: (p: PeticionApartarAgendaIa) => conEspera(SUPUESTOS.crmMs.apartar, { ok: true as const, reservaId: `r-${++n}`, inicio: p.inicio, fin: p.inicio, estado: 'apartada' as const }),
    agendaIaLiberar: () => conEspera(SUPUESTOS.crmMs.liberar, { ok: true, estado: 'liberada' as const }),
    // El catálogo del CRM: una vuelta de red que hoy cae al respaldo local (respuesta fuera de contrato).
    agenteCatalogoBuscar: () => conEspera(SUPUESTOS.crmMs.catalogo, null),
    agenteCatalogoIndice: () => conEspera(SUPUESTOS.crmMs.indice, null),
    agenteNegocio: () => conEspera(SUPUESTOS.crmMs.negocio, null),
    agenteReglas: () => conEspera(SUPUESTOS.crmMs.reglas, null),
  };
}

/** El Redis en memoria con la espera de una vuelta de red. */
function redisQueTarda() {
  const r = redisEnMemoria();
  return new Proxy(r, {
    get(objetivo, prop, receptor) {
      const v = Reflect.get(objetivo, prop, receptor) as unknown;
      if (typeof v !== 'function') return v;
      return async (...args: unknown[]) => {
        await espera(SUPUESTOS.redisMs);
        return (v as (...a: unknown[]) => unknown).apply(objetivo, args);
      };
    },
  });
}

const CONTEXTO: ContextoAgente = {
  cuentaId: 'cuenta-medicion',
  persona: { tipo: 'lead', id: '00000000-0000-4000-8000-000000000009', nombre: null, nueva: true },
  recurrente: false,
  ajustes: { tono: 'calido', costoAsesoriaCop: 300_000, textoIdentificacion: '' },
  servicios: [],
  referente: null,
  pausa: { global: false, cuenta: false, canal: false },
};
/** Jueves, 10:00 a. m. de la ciudad del negocio. */
const AHORA = new Date('2026-11-12T15:00:00Z');

const CONVERSACION: { escenario: string; mensaje: string }[] = [
  { escenario: 'saludo', mensaje: 'Hola' },
  { escenario: 'info_precio', mensaje: '¿Cuánto vale el plan premium y cuánto dura el efecto?' },
  { escenario: 'parqueadero_pagos', mensaje: '¿Tienen parqueadero? ¿Puedo pagar con tarjeta?' },
  { escenario: 'quiere_agendar', mensaje: 'Me gustaría agendar la asesoría' },
  { escenario: 'elige_y_datos', mensaje: 'La 2. Soy Ana María Pérez Gómez, cc 1032456789, tengo 34' },
];

export interface MedidaTurno {
  escenario: string;
  ms: number;
  registro: Registro;
}

export async function medirConversacion(conRevisor = true): Promise<MedidaTurno[]> {
  const redis = redisQueTarda();
  const memoria = new MemoriaHistorial(redis, { warn: () => undefined });
  const cache = new CachePrefijo();
  let actual = '';
  let registro = registroVacio();
  const crm = crmQueTarda(() => registro);
  const historial: EntradaHistorial[] = [];
  const cerebro = new CerebroHerramientas({
    modelo: modeloQueTarda(() => actual, () => registro, cache),
    crm,
    estado: new MemoriaEstadoCerebro(redis),
    memoria,
    mensajes: new MemoriaMensajesCerebro(redis),
    seudonimiza: true,
    ...(conRevisor ? { revisor: revisorQueTarda(() => registro), revisorEncendido: true } : {}),
    log: { warn: () => undefined },
  });
  const salida: MedidaTurno[] = [];
  for (const paso of CONVERSACION) {
    actual = paso.escenario;
    registro = registroVacio();
    const desde = performance.now();
    const r = await cerebro.turno({ conversacionId: 'medicion-1', mensajes: [paso.mensaje], historial: [...historial], contexto: CONTEXTO, ahora: AHORA, iaConfirma: false, plazoMs: 60_000, configuracionIa: CONFIG_IA });
    const ms = performance.now() - desde;
    if (r) historial.push(...r.historial);
    salida.push({ escenario: paso.escenario, ms: Math.round(ms), registro: { ...registro, msModelo: Math.round(registro.msModelo), msRevisor: Math.round(registro.msRevisor), msCrm: Math.round(registro.msCrm) } });
  }
  return salida;
}

/** (sandbox): lunes festivo, 7:02 a. m. de la ciudad del negocio (la hora real de la grabación de los casos). */
const AHORA_SANDBOX = new Date('2026-11-16T12:02:00Z');
const FRANJAS_SANDBOX: FranjaAgendaIa[] = [
  { inicio: '2026-11-17T09:00:00-05:00', fin: '2026-11-17T09:30:00-05:00', cupoLibre: 2 },
  { inicio: '2026-11-17T12:00:00-05:00', fin: '2026-11-17T12:30:00-05:00', cupoLibre: 2 },
  { inicio: '2026-11-18T09:00:00-05:00', fin: '2026-11-18T09:30:00-05:00', cupoLibre: 2 },
];
interface PasoSandbox {
  escenario: string;
  mensajes: string[];
  /** Un mensaje que llega mientras el agente genera, a los `trasMs` del inicio del turno. */
  llegaTarde?: { texto: string; trasMs: number };
  /** Lo que tarda de más cada petición al modelo (la carga medida de la laptop). */
  cargaMs: number;
}
/** Las conversaciones de los turnos que fallaron en el sandbox (casos 5, 2 y 10), con el plazo real del turno (20 s). */
export const CONVERSACIONES_SANDBOX: PasoSandbox[][] = [
  [
    { escenario: 'c5_hola', mensajes: ['hola', 'quiero cita ya', 'hoy mismo'], cargaMs: SUPUESTOS.cargaSandboxMs },
    { escenario: 'c5_noche', mensajes: ['ay pero yo salgo tarde del trabajo', 'puedo ir hoy como a las 9 de la noche?'], cargaMs: SUPUESTOS.cargaSandboxMs },
  ],
  [
    { escenario: 'c2_precio', mensajes: ['hola', 'cuanto vale el plan premium', 'y el servicio premium'], cargaMs: SUPUESTOS.cargaSandboxMs },
    // Caso 2 (#1007): «no hay algo más económico?» llegó mientras el agente generaba (la candidata ya estaba lista).
    { escenario: 'c2_caro', mensajes: ['uy no, es muy caro'], llegaTarde: { texto: 'no hay algo mas economico?', trasMs: 8_000 }, cargaMs: SUPUESTOS.cargaCaso2Ms },
  ],
  [{ escenario: 'c10_cupos', mensajes: ['hola, quiero una asesoria para limpieza facial profunda'], cargaMs: SUPUESTOS.cargaSandboxMs }, { escenario: 'c10_cupos', mensajes: ['si muestrame los cupos'], cargaMs: SUPUESTOS.cargaSandboxMs }],
];

export interface MedidaSandbox extends MedidaTurno {
  /** El turno salió con el respaldo del código (y por qué), o `null`. */
  respaldo: string | null;
  texto: string;
}

export async function medirSandbox(conRevisor = true): Promise<MedidaSandbox[]> {
  const salida: MedidaSandbox[] = [];
  for (const [n, conversacion] of CONVERSACIONES_SANDBOX.entries()) {
    const redis = redisQueTarda();
    const memoria = new MemoriaHistorial(redis, { warn: () => undefined });
    const cache = new CachePrefijo();
    let paso = conversacion[0]!;
    let registro = registroVacio();
    const historial: EntradaHistorial[] = [];
    const cerebro = new CerebroHerramientas({
      modelo: modeloQueTarda(() => paso.escenario, () => registro, cache, () => ({ extraMs: paso.cargaMs, blancos: true })),
      crm: crmQueTarda(() => registro, FRANJAS_SANDBOX),
      estado: new MemoriaEstadoCerebro(redis),
      memoria,
      mensajes: new MemoriaMensajesCerebro(redis),
      seudonimiza: true,
      ...(conRevisor ? { revisor: revisorQueTarda(() => registro), revisorEncendido: true } : {}),
      log: { warn: () => undefined },
    });
    for (const [i, p] of conversacion.entries()) {
      paso = p;
      registro = registroVacio();
      const desde = performance.now();
      const tarde = p.llegaTarde;
      const r = await cerebro.turno({
        conversacionId: `sandbox-${n}`,
        mensajes: p.mensajes,
        historial: [...historial],
        contexto: CONTEXTO,
        ahora: AHORA_SANDBOX,
        iaConfirma: false,
        configuracionIa: CONFIG_IA,
        primerMensaje: i === 0,
        ...(tarde ? { mensajesNuevos: async () => (performance.now() - desde >= tarde.trasMs ? [{ id: `tarde-${n}-${i}`, texto: tarde.texto }] : []) } : {}),
      });
      const ms = performance.now() - desde;
      if (r) historial.push(...r.historial);
      salida.push({ escenario: p.escenario, ms: Math.round(ms), registro: { ...registro, msModelo: Math.round(registro.msModelo), msRevisor: Math.round(registro.msRevisor), msCrm: Math.round(registro.msCrm) }, respaldo: r?.traza.error ?? (r ? null : 'sin_resultado'), texto: r?.texto ?? '' });
    }
  }
  return salida;
}

/** La mediana y el percentil 90 (rango más cercano). Pura. */
export function medianaYP90(valores: readonly number[]): { mediana: number; p90: number } {
  const o = [...valores].sort((a, b) => a - b);
  if (!o.length) return { mediana: 0, p90: 0 };
  const mediana = o.length % 2 ? o[(o.length - 1) / 2]! : Math.round((o[o.length / 2 - 1]! + o[o.length / 2]!) / 2);
  return { mediana, p90: o[Math.min(o.length - 1, Math.ceil(0.9 * o.length) - 1)]! };
}

async function principal(): Promise<void> {
  // Una vuelta de calentamiento (carga de la base de conocimiento y de los módulos) que no cuenta.
  await medirConversacion();
  const medidas = await medirConversacion();
  const sandbox = await medirSandbox();
  if (process.argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify({ supuestos: SUPUESTOS, medidas, sandbox }, null, 2)}\n`);
    return;
  }
  const todos = [...medidas, ...sandbox];
  const ms = medianaYP90(todos.map((m) => m.ms));
  const llamadas = medianaYP90(todos.map((m) => m.registro.llamadasModelo + m.registro.llamadasRevisor));
  const filasSandbox = sandbox.map((m) =>
    [m.escenario.padEnd(18), String(m.ms).padStart(6), String(m.registro.llamadasModelo).padStart(3), String(m.registro.msModelo).padStart(6), String(m.registro.llamadasRevisor).padStart(3), String(m.registro.msRevisor).padStart(6), ` ${m.respaldo ?? '-'}`, ` «${m.texto.replace(/\s+/g, ' ').slice(0, 90)}»`].join(' '),
  );
  const filas = medidas.map((m) =>
    [m.escenario.padEnd(18), String(m.ms).padStart(6), String(m.registro.llamadasModelo).padStart(3), String(m.registro.msModelo).padStart(6), String(m.registro.llamadasRevisor).padStart(3), String(m.registro.msRevisor).padStart(6), String(m.registro.llamadasCrm).padStart(3), String(m.registro.msCrm).padStart(6), String(m.registro.tokensEntrada).padStart(7), String(m.registro.tokensCacheados).padStart(7), String(m.registro.tokensSalida).padStart(5)].join(' '),
  );
  const ordenados = medidas.map((m) => m.ms).sort((a, b) => a - b);
  const mediana = ordenados[Math.floor(ordenados.length / 2)];
  process.stdout.write(
    [
      'escenario              ms  nM  msMod  nR  msRev nCrm msCrm   tokIn  tokCac tokOut',
      ...filas,
      `mediana del turno del cerebro: ${mediana} ms (sin la espera de la ráfaga ni el contexto del CRM y el envío de casos-turno)`,
      `tokens de entrada de la conversación: ${medidas.reduce((n, m) => n + m.registro.tokensEntrada, 0)} (cacheados ${medidas.reduce((n, m) => n + m.registro.tokensCacheados, 0)})`,
      `prompt fijo (instrucciones): ${armarPrompt({ config: CONFIG_IA, costoAsesoriaCop: 300_000, iaConfirma: false }).texto.length} caracteres${CONFIG_IA ? ` (configuración del CRM, versión ${CONFIG_IA.version})` : ' (por defecto)'}`,
      '',
      'sandbox (plazo real de 20 s; carga medida de la laptop; blancos de DeepSeek medidos)',
      'escenario              ms  nM  msMod  nR  msRev  respaldo  texto',
      ...filasSandbox,
      `todos los turnos (${todos.length}): ms mediana ${ms.mediana} · p90 ${ms.p90} · llamadas al modelo por turno mediana ${llamadas.mediana} · p90 ${llamadas.p90} · total ${todos.reduce((n, m) => n + m.registro.llamadasModelo + m.registro.llamadasRevisor, 0)} · respaldos ${sandbox.filter((m) => m.respaldo).length}`,
    ].join('\n') + '\n',
  );
}

if (process.argv[1] && /latencia\.ts$/.test(process.argv[1])) {
  principal().then(() => process.exit(0), (error: unknown) => {
    process.stderr.write(`${String(error)}\n`);
    process.exit(1);
  });
}
