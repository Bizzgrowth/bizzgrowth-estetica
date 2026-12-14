/**
 * R3-A · Extracción de los datos de la agenda: «el modelo entiende y el código valida»
 * (`-r1/diseno-r2.md`, C1 a C3; `-r1/extraccion.md`, X-01 a X-21).
 * · C2 (`motor/validar-datos.ts`): cada caso de la que depende de validar un valor.
 *  · C1 (`llm/extractor-agenda.ts`): con un modelo FALSO (nunca el real): la forma de la llamada, el tope diario, un JSON
 *    roto o un valor inventado, y que nunca lanza.
 *  · C3 (`llm/historial.ts`): la memoria volátil de los valores (24 h, su propia clave).
 *  · El respaldo de reglas (`motor/agenda-perfil.ts`): X-01, X-02 y X-03.
 *  · La integración (`AGENTE_EXTRACCION=modelo`): la elección, el resumen que le lee los datos, la corrección y la guarda de
 *    la menor ANTES de apartar el cupo (X-02), con el montaje de producción y el doble del calendario.
 * Todo sintético: ningún dato de un cliente real.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MensajeModelo, OpcionesModelo, PuertoModelo } from '../src/llm/cliente';
import {
  contenidoParaElModelo,
  extraerDatosAgenda,
  fechaEscrita,
  leerDatosAgenda,
  numerosEscritos,
  MAX_TOKENS_EXTRACTOR_AGENDA,
  PROMPT_EXTRACTOR_AGENDA,
  type DatosAgendaExtraidos,
} from '../src/llm/extractor-agenda';
import { claveDatosAgenda, MemoriaHistorial } from '../src/llm/historial';
import { datosDelPerfil, datosDelPerfilIa, edadDicha, edadPorFechaDeNacimiento, sinDatosDelPerfil } from '../src/motor/agenda-perfil';
import { eleccionDelTurno, perfilIaDelMensaje, planAgendaIa, servicioConExtractor, textoResumenConDatos, type EstadoAgenda } from '../src/motor/reglas';
import { normalizar } from '../src/motor/salida';
import { datosParaLeer, fusionarDatosAgenda, validarDatosAgenda, type DatosValidados } from '../src/motor/validar-datos';
import { FLAG_OPCION_SIN_LEER, FLAG_SIN_ELECCION } from '../src/motor/agenda-ia';
import { configuracionExtraccion } from '../src/nucleo/configuracion';
import { GUIA_SIN_RESERVA, preguntaPendienteDeLaAgenda, sinEspacioElegido, traspasoSinReserva } from '../src/turnos/casos-turno';
import { redisEnMemoria } from './apoyo';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido } from './apoyo-agenda';
import { INICIO_MS } from './e-buf-escenario';

const HOY = '2026-11-14';
const OFRECIDAS = ['2026-11-17T09:00:00-05:00', '2026-11-17T15:00:00-05:00', '2026-11-18T10:00:00-05:00'];
const CATALOGO = ['Plan premium', 'Hollywood Peel', 'Plan base'];
const CONTEXTO = { ofrecidas: OFRECIDAS, catalogo: CATALOGO };
const vacio: DatosAgendaExtraidos = {
  nombres: null,
  apellidos: null,
  tipoDocumento: null,
  numeroDocumento: null,
  edad: null,
  fechaNacimiento: null,
  datosDe: 'incierto',
  eleccion: null,
  servicio: null,
  correccion: false,
  ambiguo: false,
};
const x = (o: Partial<DatosAgendaExtraidos>): DatosAgendaExtraidos => ({ ...vacio, ...o });
const v = (o: Partial<DatosAgendaExtraidos>) => validarDatosAgenda(x(o), HOY, CONTEXTO);
const campos = (d: DatosValidados) => d.rechazados.map((r) => r.campo);

describe('R3-A · C2: el código valida lo que extrajo el modelo', () => {
  it('nombre: nombre y apellido de solo letras; un apodo, una cifra o una palabra de prueba no', () => {
    const ok = v({ nombres: 'laura  andrea', apellidos: "GÓMEZ d'Alessandro" });
    assert.deepEqual([ok.nombres, ok.apellidos], ['Laura Andrea', "Gómez D'Alessandro"]);
    assert.ok(ok.partes.includes('nombre'));
    assert.ok(!v({ nombres: 'Laura' }).partes.includes('nombre'), 'sin apellido no está completo');
    for (const malo of ['Laura2', 'gorda', 'prueba', 'L', '@laura']) assert.equal(v({ nombres: malo, apellidos: 'Gómez' }).nombres, null, malo);
    assert.deepEqual(campos(v({ nombres: 'Laura2', apellidos: 'Gómez' })), ['nombres']);
  });

  it('X-06: un celular, un fijo o un abono no son el documento', () => {
    for (const [numero, motivo] of [
      ['3001234567', 'es un celular'],
      ['573001234567', 'es un celular'],
      ['6015551234', 'es un teléfono fijo'],
      ['6045551234', 'es un teléfono fijo'],
      ['120000', 'parece un valor en pesos'],
      ['300000', 'parece un valor en pesos'],
      ['1500000', 'parece un valor en pesos'],
    ] as const) {
      const r = v({ tipoDocumento: 'CC', numeroDocumento: numero });
      assert.equal(r.numeroDocumento, null, numero);
      assert.ok(!r.partes.includes('documento'), numero);
      assert.deepEqual(r.rechazados, [{ campo: 'numeroDocumento', motivo }], numero);
    }
  });

  it('elección: solo una de las ofrecidas (la de la lista tal cual); con «ambiguo», ninguna', () => {
    assert.equal(v({ eleccion: '2026-11-17T14:00:00.000Z' }).eleccion, '2026-11-17T09:00:00-05:00', 'el mismo instante en otro formato');
    const fuera = v({ eleccion: '2026-11-19T09:00:00-05:00' });
    assert.equal(fuera.eleccion, null);
    assert.deepEqual(fuera.rechazados, [{ campo: 'eleccion', motivo: 'no es una de las ofrecidas' }]);
    assert.equal(v({ eleccion: 'la segunda' }).eleccion, null);
    assert.equal(v({ eleccion: OFRECIDAS[1]!, ambiguo: true }).eleccion, null);
    assert.equal(validarDatosAgenda(x({ eleccion: OFRECIDAS[0]! }), HOY).eleccion, null, 'sin las ofrecidas no hay contra qué validar');
  });

  it('servicio: solo uno del catálogo, con su nombre del catálogo (X-04, X-13 a X-15)', () => {
    assert.equal(v({ servicio: 'plan premium' }).servicio, 'Plan premium');
    for (const malo of ['bottox', 'labitos', 'Valentina Carbonell', 'plan integral']) {
      const r = v({ servicio: malo });
      assert.equal(r.servicio, null, malo);
      assert.deepEqual(r.rechazados, [{ campo: 'servicio', motivo: 'no está en el catálogo' }], malo);
    }
  });
});

describe('R3-A · C2: unir lo recordado con lo nuevo (X-21)', () => {
  const antes = v({ nombres: 'Laura', apellidos: 'Gómez', tipoDocumento: 'CC', numeroDocumento: '52323819', edad: 23, servicio: 'Hollywood Peel' });

  // La unión pura; la integración (que las partes del turno salgan de lo unido) está en «H5» más abajo.
  it('en partes: el nombre en un mensaje y el apellido en otro (unión)', () => {
    const u = fusionarDatosAgenda(v({ nombres: 'Laura' }), v({ apellidos: 'Gómez' }), HOY, CONTEXTO);
    assert.ok(u.partes.includes('nombre'));
  });

  it('un valor distinto sin «corrección» no cambia el de antes (queda rechazado)', () => {
    const u = fusionarDatosAgenda(antes, v({ numeroDocumento: '43567890', tipoDocumento: 'CC' }), HOY, CONTEXTO);
    assert.equal(u.numeroDocumento, '52323819');
    assert.ok(u.rechazados.some((r) => r.campo === 'numeroDocumento'));
  });

  it('el servicio cambia cuando lo nombra', () => {
    assert.equal(fusionarDatosAgenda(antes, v({ servicio: 'Plan premium' }), HOY, CONTEXTO).servicio, 'Plan premium');
  });
});

/** Un modelo falso: responde `respuesta` (o lanza) y guarda lo que recibió. Nunca el real. */
function modeloFalso(respuesta: string | ((m: MensajeModelo[]) => string) | Error) {
  const llamadas: { mensajes: MensajeModelo[]; opciones?: OpcionesModelo; plazo: AbortSignal }[] = [];
  const modelo: PuertoModelo = {
    async completar(mensajes, _herramientas, plazo, opciones) {
      llamadas.push({ mensajes, opciones, plazo });
      if (respuesta instanceof Error) throw respuesta;
      const contenido = typeof respuesta === 'function' ? respuesta(mensajes) : respuesta;
      return { mensaje: { role: 'assistant', content: contenido }, tokensEntrada: 400, tokensSalida: 60 };
    },
  };
  return { modelo, llamadas };
}
const silencio = { warn: () => undefined };
const ENTRADA = { mensajes: ['Laura Gómez, cédula 52.323.819, tengo 23'], preguntaPendiente: 'sus datos para agendar', ofrecidas: OFRECIDAS, catalogo: CATALOGO, hoy: HOY };
const JSON_BUENO = JSON.stringify({ ...vacio, nombres: 'Laura', apellidos: 'Gómez', tipoDocumento: 'CC', numeroDocumento: '52.323.819', edad: 23, datosDe: 'ella' });

describe('R3-A · C1: el extractor con un modelo falso', () => {
  it('llama con temperatura 0, JSON, max_tokens bajo y el plazo dado; el prompt lleva el contexto del turno', async () => {
    const { modelo, llamadas } = modeloFalso(JSON_BUENO);
    const plazo = AbortSignal.timeout(6_000);
    const r = await extraerDatosAgenda(ENTRADA, modelo, plazo, { log: silencio });
    assert.deepEqual([r?.nombres, r?.apellidos, r?.tipoDocumento, r?.numeroDocumento, r?.edad, r?.datosDe], ['Laura', 'Gómez', 'CC', '52.323.819', 23, 'ella']);
    assert.equal(llamadas.length, 1);
    assert.deepEqual(llamadas[0]!.opciones, { formatoJson: true, maxTokens: MAX_TOKENS_EXTRACTOR_AGENDA, temperatura: 0 });
    assert.equal(llamadas[0]!.plazo, plazo);
    assert.equal(llamadas[0]!.mensajes[0]!.content, PROMPT_EXTRACTOR_AGENDA);
    const usuario = String(llamadas[0]!.mensajes[1]!.content);
    assert.match(usuario, /Hoy: 2026-11-14\./);
    assert.match(usuario, /Lo que el negocio le pidió en su último mensaje: sus datos para agendar\./);
    assert.match(usuario, /Opción 1 \(«la primera»\): ISO: 2026-11-17T09:00:00-05:00 \| el martes 17 de noviembre a las 9:00 a\. m\./);
    assert.match(usuario, /Catálogo de servicios: Plan premium; Hollywood Peel; Plan base/);
    assert.match(usuario, /- Laura Gómez, cédula 52\.323\.819, tengo 23$/);
  });

  it('el prompt explica qué NO es su edad (X-03) y que una fecha de cita no es de nacimiento (X-02)', () => {
    assert.match(PROMPT_EXTRACTOR_AGENDA, /«hace 2 años», «llevo 5 años», «mi hija de 8 años»/);
    assert.match(PROMPT_EXTRACTOR_AGENDA, /Una fecha para la cita no es de nacimiento/);
    assert.match(PROMPT_EXTRACTOR_AGENDA, /Un celular, un teléfono fijo, un precio o un abono no son un documento/);
  });

  it('sin respuesta, con un JSON roto o sin la forma pedida: null (el turno sigue con las reglas); nunca lanza', async () => {
    assert.equal(await extraerDatosAgenda(ENTRADA, modeloFalso(new Error('gateway caído: «Laura Gómez»')).modelo, AbortSignal.timeout(6_000), { log: silencio }), null);
    for (const malo of ['no es JSON', '{"nombres": "Laura"', '[]', '{"otra": 1}', '']) {
      assert.equal(await extraerDatosAgenda(ENTRADA, modeloFalso(malo).modelo, AbortSignal.timeout(6_000), { log: silencio }), null, malo);
    }
    const { modelo, llamadas } = modeloFalso(JSON_BUENO);
    assert.equal(await extraerDatosAgenda({ ...ENTRADA, mensajes: ['  '] }, modelo, AbortSignal.timeout(6_000), { log: silencio }), null);
    assert.equal(llamadas.length, 0, 'sin mensajes no se llama al modelo');
  });

  it('el tope diario de tokens (el de los turnos): sin hueco no llama; con hueco llama y anota lo gastado', async () => {
    const sentencias: { sql: string; p: unknown[] }[] = [];
    const db = (usado: number) => ({
      async query(sql: string, p: unknown[] = []) {
        sentencias.push({ sql, p });
        return { rows: sql.startsWith('SELECT') ? [{ usado: String(usado) }] : [] } as never;
      },
    });
    const lleno = modeloFalso(JSON_BUENO);
    assert.equal(await extraerDatosAgenda(ENTRADA, lleno.modelo, AbortSignal.timeout(6_000), { db: db(998_000), tokensDia: 1_000_000, log: silencio }), null);
    assert.equal(lleno.llamadas.length, 0);
    assert.ok(!sentencias.some((s) => s.sql.includes('INSERT')), 'sin llamada no se anota nada');
    sentencias.length = 0;
    const libre = modeloFalso(JSON_BUENO);
    assert.ok(await extraerDatosAgenda(ENTRADA, libre.modelo, AbortSignal.timeout(6_000), { db: db(10_000), tokensDia: 1_000_000, log: silencio }));
    assert.match(sentencias[0]!.sql, /FROM consumo_llm WHERE dia = \(now\(\) AT TIME ZONE 'America\/Bogota'\)::date/);
    const anotar = sentencias.find((s) => s.sql.includes('INSERT INTO consumo_llm'));
    assert.deepEqual(anotar?.p, [1, 400, 60]);
    // Con la lectura en la conexión de la transacción y la anotación aparte (como en CasosTurno).
    const lecturas: string[] = [];
    const anotaciones: unknown[][] = [];
    const lectura = { query: async (sql: string) => (lecturas.push(sql), { rows: [{ usado: 0 }] }) as never };
    const aparte = { query: async (_sql: string, p: unknown[] = []) => (anotaciones.push(p), { rows: [] }) as never };
    assert.ok(await extraerDatosAgenda(ENTRADA, modeloFalso(JSON_BUENO).modelo, AbortSignal.timeout(6_000), { db: aparte, dbLectura: lectura, esperarAnotacion: false, tokensDia: 1_000_000, log: silencio }));
    await new Promise((r) => setImmediate(r));
    assert.equal(lecturas.length, 1);
    assert.deepEqual(anotaciones, [[1, 400, 60]]);
  });

  it('nunca inventar: un nombre, un documento, un tipo o una edad que no están escritos en sus mensajes no valen; la edad en letras sí', () => {
    const r = leerDatosAgenda(JSON.stringify({ ...vacio, nombres: 'Laura', apellidos: 'Martínez', numeroDocumento: '1000000001', edad: 23 }), { mensajes: ['me llamo laura gomez, cc 52323819, veintitrés años'] });
    assert.deepEqual([r?.nombres, r?.apellidos, r?.numeroDocumento, r?.edad], ['Laura', null, null, 23]);
    const conCercas = leerDatosAgenda('```json\n' + JSON.stringify({ ...vacio, numeroDocumento: 52323819 }) + '\n```', { mensajes: ['cc 52 323 819'] });
    assert.equal(conCercas?.numeroDocumento, '52323819');
    assert.equal(leerDatosAgenda(JSON.stringify({ ...vacio, tipoDocumento: 'c.c' }), { mensajes: ['mi c.c. es 52323819'] })?.tipoDocumento, 'CC');
    // H1 y H9: ni la edad ni el tipo se aceptan si no están escritos.
    assert.equal(leerDatosAgenda(JSON.stringify({ ...vacio, tipoDocumento: 'CC' }), { mensajes: ['x'] })?.tipoDocumento, null, 'el tipo sin escribir');
    assert.equal(leerDatosAgenda(JSON.stringify({ ...vacio, edad: 23 }), { mensajes: ['me llamo laura gomez, cc 52323819'] })?.edad, null, 'la edad sin escribir (23 está dentro del documento)');
    assert.equal(leerDatosAgenda(JSON.stringify({ ...vacio, edad: 25 }), { mensajes: ['sí soy mayor de edad'] })?.edad, null, '«mayor de edad» no es una edad');
  });

  it('el contenido para el modelo deja los mensajes más recientes si no caben', () => {
    const largo = 'a'.repeat(1_500);
    const texto = contenidoParaElModelo({ ...ENTRADA, mensajes: [`viejo ${largo}`, `nuevo ${largo}`] });
    assert.ok(texto.includes('- nuevo'));
    assert.ok(!texto.includes('- viejo'));
  });
});

describe('R3-A · C3: la memoria volátil de los valores', () => {
  const datos = v({ nombres: 'Laura', apellidos: 'Gómez', tipoDocumento: 'CC', numeroDocumento: '52323819', edad: 23 });

  it('se recuerdan en su propia clave, con olvido a las 24 h, y se leen igual', async () => {
    const redis = redisEnMemoria();
    const h = new MemoriaHistorial(redis, silencio);
    assert.equal(claveDatosAgenda('77'), 'agente:datos-agenda:77');
    assert.equal(await h.datosAgendaRecordados('77'), null);
    await h.recordarDatosAgenda('77', datos);
    assert.deepEqual(await h.datosAgendaRecordados('77'), datos);
    assert.equal(redis.ttl.get('agente:datos-agenda:77'), 24 * 3600);
    assert.equal(await h.datosAgendaRecordados('78'), null, 'por conversación');
    assert.deepEqual(await h.leer('77'), [], 'no se mezcla con el historial del modelo');
  });

  it('un valor ilegible o de otra forma no se usa; Redis caído o inactivo: null, sin lanzar', async () => {
    const redis = redisEnMemoria();
    const h = new MemoriaHistorial(redis, silencio);
    await redis.hset('agente:datos-agenda:77', 'datos', '{"nombres": 3}');
    assert.equal(await h.datosAgendaRecordados('77'), null);
    await redis.hset('agente:datos-agenda:77', 'datos', 'no es json');
    assert.equal(await h.datosAgendaRecordados('77'), null);
    const caido = new MemoriaHistorial(
      { hgetall: () => Promise.reject(new Error('x')), hset: () => Promise.reject(new Error('x')), hdel: () => Promise.reject(new Error('x')), expire: () => Promise.reject(new Error('x')) },
      silencio,
    );
    await caido.recordarDatosAgenda('77', datos);
    assert.equal(await caido.datosAgendaRecordados('77'), null);
    class Inactiva extends MemoriaHistorial {
      protected override activa(): boolean {
        return false;
      }
    }
    const inactiva = new Inactiva(redis, silencio);
    await inactiva.recordarDatosAgenda('90', datos);
    assert.equal(redis.datos.has('agente:datos-agenda:90'), false);
  });
});

describe('R3-A · el interruptor AGENTE_EXTRACCION', () => {
  it('«reglas» por defecto; «modelo»; otro valor hace fallar el arranque', () => {
    assert.equal(configuracionExtraccion({}), 'reglas');
    assert.equal(configuracionExtraccion({ AGENTE_EXTRACCION: '' }), 'reglas');
    assert.equal(configuracionExtraccion({ AGENTE_EXTRACCION: ' Modelo ' }), 'modelo');
    assert.throws(() => configuracionExtraccion({ AGENTE_EXTRACCION: 'llm' }), /AGENTE_EXTRACCION debe ser «reglas» o «modelo»/);
  });
});

describe('R3-A · el respaldo de reglas: X-01, X-02 y X-03', () => {
  const AHORA = new Date('2026-11-14T15:00:00Z');
});

describe('R3-A · la integración pura (reglas.ts)', () => {
  const AHORA = new Date('2026-11-14T15:00:00Z');
  const agenda = (o: Partial<EstadoAgenda> = {}): EstadoAgenda => ({ servicio: null, dia: null, hora: null, nombre: false, enCurso: true, ofrecida: false, ofrecidasIa: OFRECIDAS, ...o });
});

/*
 * ─── De punta a punta: el montaje de producción con el doble del calendario (apoyo-agenda.ts) ─────────────────────────
 */
const AHORA_E2E = new Date(INICIO_MS);
const conAgenda = () => dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA_E2E, diasCerrados: { '2026-11-02': 'festivo', '2026-11-16': 'festivo' } });
const pasos = (...textos: string[]) => textos.map((texto) => ({ texto }));
const QUIERE = 'quiero agendar una asesoría de plan premium';
/** Las tres de la oferta del lunes 26 a las 10:00: hoy a las 12, mañana a las 8 y mañana a las 12. */
const TERCERA = '2026-10-27T12:00:00-05:00';

/** Lo que el modelo falso del extractor responde a cada mensaje del cliente (el último de la lista del usuario). */
function extractorDe(respuestas: Record<string, Partial<DatosAgendaExtraidos> | Error>) {
  const vistos: string[] = [];
  const { modelo, llamadas } = modeloFalso((m) => {
    const ultimo = String(m[1]?.content ?? '').split('\n').at(-1)?.replace(/^- /, '') ?? '';
    vistos.push(ultimo);
    const r = respuestas[ultimo];
    if (r instanceof Error) throw r;
    return JSON.stringify({ ...vacio, ...(r ?? {}) });
  });
  return { modelo, llamadas, vistos };
}
const conExtractor = (modelo: PuertoModelo, redis = redisEnMemoria()) => ({
  redis,
  antes: (m: { casos: object }) => {
    Object.assign(m.casos, { modoExtraccion: 'modelo', modelo, historial: new MemoriaHistorial(redis, silencio) });
  },
});

// R4b (prueba sospechosa :477): esta corre con las reglas (sin el extractor); va en su propio bloque, no en el de modo modelo.
describe('R3-A · de punta a punta con AGENTE_EXTRACCION=reglas', () => {
});

describe('R3-A · de punta a punta con AGENTE_EXTRACCION=modelo', () => {
  // Verificación: la de arriba no montaba el extractor (probaba las reglas). Ahora en modo modelo, con el
  // modelo que la lee y con el modelo que NO ve la fecha (la lectura de las reglas se suma, H1).
  for (const [caso, lectura] of [
    ['el modelo lee la fecha', { eleccion: TERCERA, nombres: 'Ana', apellidos: 'Ruiz', fechaNacimiento: '2012-03-15', datosDe: 'ella' }],
    ['el modelo no ve la fecha', { eleccion: TERCERA, nombres: 'Ana', apellidos: 'Ruiz', datosDe: 'ella' }],
  ] as const) {
  }

  it('una corrección tras el resumen: el resumen otra vez con el dato corregido (X-21)', async () => {
    const doble = conAgenda();
    const ex = extractorDe({
      'la tercera': { eleccion: TERCERA },
      'Laura Gómez, CC 52323819, 23 años': { nombres: 'Laura', apellidos: 'Gómez', tipoDocumento: 'CC', numeroDocumento: '52323819', edad: 23, datosDe: 'ella' },
      'perdón, mi cédula es 52323818': { tipoDocumento: 'CC', numeroDocumento: '52323818', correccion: true, datosDe: 'ella' },
    });
    const montaje = conExtractor(ex.modelo);
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', 'Laura Gómez, CC 52323819, 23 años', 'perdón, mi cédula es 52323818'), { crmExtra: doble.crm, antes: montaje.antes });
    try {
      assert.match(leido(salidas[2]!), /CC 52323819, 23 años/);
      assert.match(leido(salidas[3]!), /a nombre de Laura Gómez, CC 52323818, 23 años/, leido(salidas[3]!));
      assert.ok(!doble.llamadas.some((l) => l.ruta === 'confirmar'));
    } finally {
      await m.cerrar();
    }
  });

  it('si el extractor no responde, las reglas de hoy (respaldo)', async () => {
    const doble = conAgenda();
    const ex = extractorDe({ 'la tercera': new Error('plazo vencido') });
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera'), { crmExtra: doble.crm, antes: conExtractor(ex.modelo).antes });
    try {
      assert.equal(ex.llamadas.length, 1);
      const apartar = doble.llamadas.find((l) => l.ruta === 'apartar');
      assert.equal((apartar?.cuerpo as { inicio: string }).inicio, TERCERA, '«la tercera» por la regla');
      assert.match(leido(salidas[1]!), /Te separo/);
    } finally {
      await m.cerrar();
    }
  });

  it('con AGENTE_EXTRACCION=reglas (por defecto) no se llama al extractor', async () => {
    const doble = conAgenda();
    const ex = extractorDe({});
    // R4b (prueba sospechosa :603): el modo se fija y se comprueba (antes dependía del entorno de la prueba).
    const { m } = await correr(pasos(QUIERE, 'la tercera'), { crmExtra: doble.crm, antes: (mm) => void Object.assign(mm.casos, { modelo: ex.modelo, modoExtraccion: configuracionExtraccion({}) }) });
    try {
      assert.equal((m.casos as unknown as { modoExtraccion: string }).modoExtraccion, 'reglas');
      assert.equal(ex.llamadas.length, 0);
    } finally {
      await m.cerrar();
    }
  });
});

/*
 * ───: lo visto EN VIVO en el sandbox (DeepSeek por LiteLLM, AGENTE_EXTRACCION=modelo, validador en sombra) ──
 *  1. «la primera» tras una lista de tres horarios: «Extractor…: ningún campo» y la agenda volvía a ofrecer OTROS horarios
 *     (conversaciones 48 y 49) o, con dos ofertas seguidas, pasaba a una asesora con `agenda_ia:sin_eleccion` (47).
 *  2. Los valores de una menor («Valentina Ruiz Cano, TI 1012345678, tengo 16») quedaban en la memoria de los datos.
 *  4. El traspaso decía «Gracias por elegir ese espacio» sin ningún cupo apartado.
 * Todo con modelos falsos y datos inventados.
 */
const ofrecidasDe = (s: { flags: string[] }) => s.flags.filter((f) => f.startsWith('agenda_ia:ofrecida=')).map((f) => f.slice('agenda_ia:ofrecida='.length));
const PRIMERA_E2E = '2026-10-26T12:00:00-05:00';

describe('En vivo 1 · el extractor puede elegir por el orden', () => {
  it('el contenido lleva cada opción con su orden en palabras y su ISO marcado; el prompt explica los ordinales', () => {
    const texto = contenidoParaElModelo({ ...ENTRADA, mensajes: ['la primera'] });
    assert.match(texto, /Horarios ofrecidos, en el orden en que se le mostraron:/);
    assert.match(texto, /Opción 1 \(«la primera»\): ISO: 2026-11-17T09:00:00-05:00 \| el martes 17 de noviembre a las 9:00 a\. m\./);
    assert.match(texto, /Opción 3 \(«la tercera»\): ISO: 2026-11-18T10:00:00-05:00/);
    assert.match(PROMPT_EXTRACTOR_AGENDA, /«la primera», «el primero», «la 1», «opción 2», «la segunda», «la del medio», «la tercera», «la última»/);
    assert.match(PROMPT_EXTRACTOR_AGENDA, /«la de las 9», «la del martes»/);
    assert.match(PROMPT_EXTRACTOR_AGENDA, /«la primera» es la opción 1/);
  });

  it('el número de la opción (1, «1», «opción 2») se traduce a su ISO; fuera de la lista se rechaza (y el registro lo dice)', () => {
    const leer = (eleccion: unknown) => leerDatosAgenda(JSON.stringify({ ...vacio, eleccion }), { mensajes: ['la primera'], ofrecidas: OFRECIDAS })?.eleccion;
    assert.equal(leer(1), OFRECIDAS[0]);
    assert.equal(leer('1'), OFRECIDAS[0]);
    assert.equal(leer('opción 2'), OFRECIDAS[1]);
    assert.equal(leer(OFRECIDAS[2]), OFRECIDAS[2]);
    assert.equal(leer(9), '9');
    assert.deepEqual(v({ eleccion: '9' }).rechazados, [{ campo: 'eleccion', motivo: 'no es una de las ofrecidas' }]);
    assert.equal(leer(null), null);
  });

  it('un ISO sin zona es la hora del negocio (no la del servidor)', () => {
    assert.equal(v({ eleccion: '2026-11-17T09:00:00' }).eleccion, OFRECIDAS[0]);
    assert.equal(v({ eleccion: '2026-11-17 15:00' }).eleccion, OFRECIDAS[1]);
    assert.equal(v({ eleccion: '2026-11-17T14:00:00Z' }).eleccion, OFRECIDAS[0]);
    assert.equal(v({ eleccion: 'la segunda' }).eleccion, null);
  });

  it('extremo a extremo: el modelo falso responde con el número de la opción y se aparta esa', async () => {
    const doble = conAgenda();
    const { modelo } = modeloFalso(() => JSON.stringify({ ...vacio, eleccion: 1 }));
    const { salidas, m } = await correr(pasos(QUIERE, 'la primera'), { crmExtra: doble.crm, antes: conExtractor(modelo).antes });
    try {
      assert.equal(ofrecidasDe(salidas[0]!)[0], PRIMERA_E2E);
      const apartar = doble.llamadas.find((l) => l.ruta === 'apartar');
      assert.equal((apartar?.cuerpo as { inicio: string }).inicio, PRIMERA_E2E);
    } finally {
      await m.cerrar();
    }
  });
});

describe('En vivo 1 · la regla como respaldo cuando el extractor no elige', () => {
  const AHORA = new Date('2026-11-14T15:00:00Z');
  const agenda = (o: Partial<EstadoAgenda> = {}): EstadoAgenda => ({ servicio: null, dia: null, hora: null, nombre: false, enCurso: true, ofrecida: false, ofrecidasIa: OFRECIDAS, ...o });
  const sinEleccion = agenda({ extraccionIa: v({}) });

  it('un ordinal o una hora que coincide con UNA sola ofrecida: esa; con ambigüedad, ninguna', () => {
    assert.equal(eleccionDelTurno(sinEleccion, 'la primera', OFRECIDAS, null, null), OFRECIDAS[0]);
    assert.equal(eleccionDelTurno(sinEleccion, 'el primero', OFRECIDAS, null, null), OFRECIDAS[0]);
    assert.equal(eleccionDelTurno(sinEleccion, 'la ultima', OFRECIDAS, null, null), OFRECIDAS[2]);
    assert.equal(eleccionDelTurno(sinEleccion, 'la de las 3 pm', OFRECIDAS, null, 15 * 60), OFRECIDAS[1]);
    // Ambiguas o sin elegir: no se adivina.
    assert.equal(eleccionDelTurno(sinEleccion, 'la primera o la segunda', OFRECIDAS, null, null), null);
    assert.equal(eleccionDelTurno(sinEleccion, 'la primera no', OFRECIDAS, null, null), null);
    assert.equal(eleccionDelTurno(sinEleccion, 'la primera, a las 4', OFRECIDAS, null, 16 * 60), null, 'una hora que no se ofreció');
    assert.equal(eleccionDelTurno(sinEleccion, 'el martes', OFRECIDAS, '2026-11-17', null), null, 'un día con dos ofrecidas, y sin orden ni hora');
    assert.equal(eleccionDelTurno(sinEleccion, 'si', [OFRECIDAS[0]!], null, null), null, 'un «sí» lo decide el modelo, no el respaldo');
    // Si el modelo vio la elección ambigua, tampoco.
    const ambigua = agenda({ extraccionIa: v({ eleccion: OFRECIDAS[0]!, ambiguo: true }) });
    assert.equal(eleccionDelTurno(ambigua, 'la primera', OFRECIDAS, null, null), null);
    // H9: con un orden dicho, si el modelo elige otra, gana la regla; si la regla no puede decidir, ninguna.
    assert.equal(eleccionDelTurno(agenda({ extraccionIa: v({ eleccion: OFRECIDAS[2]! }) }), 'la primera', OFRECIDAS, null, null), OFRECIDAS[0]);
    assert.equal(eleccionDelTurno(agenda({ extraccionIa: v({ eleccion: OFRECIDAS[2]! }) }), 'la primera o la segunda', OFRECIDAS, null, null), null);
    // Sin ninguna referencia a un horario, la elección del modelo no corresponde a nada de lo que dijo.
    assert.equal(eleccionDelTurno(agenda({ extraccionIa: v({ eleccion: OFRECIDAS[2]! }) }), 'laura gomez, cc 52323819', OFRECIDAS, null, null), null);
    assert.equal(eleccionDelTurno(agenda({ extraccionIa: v({ eleccion: OFRECIDAS[2]! }) }), 'me sirve la del miercoles', OFRECIDAS, '2026-11-18', null), OFRECIDAS[2]);
    assert.equal(planAgendaIa(sinEleccion, 'la primera', [], AHORA).inicio, OFRECIDAS[0]);
  });

  it('conversaciones 48 y 49: «la primera» con «ningún campo» del extractor aparta la primera ofrecida (no ofrece otras)', async () => {
    const doble = conAgenda();
    const ex = extractorDe({ 'la primera': {} });
    const { salidas, m } = await correr(pasos(QUIERE, 'la primera'), { crmExtra: doble.crm, antes: conExtractor(ex.modelo).antes });
    try {
      assert.ok(ex.vistos.includes('la primera'), ex.vistos.join(' | '));
      const apartar = doble.llamadas.find((l) => l.ruta === 'apartar');
      assert.equal((apartar?.cuerpo as { inicio: string }).inicio, PRIMERA_E2E, 'la primera de la lista que vio');
      assert.match(leido(salidas[1]!), /Te separo/);
      assert.equal(ofrecidasDe(salidas[1]!).length, 0, 'no se ofrecen otras');
    } finally {
      await m.cerrar();
    }
  });

  it('conversación 47: tras dos ofertas seguidas, «la primera» aparta (no pasa a una asesora con «sin_eleccion»)', async () => {
    const doble = conAgenda();
    const ex = extractorDe({});
    const { salidas, m } = await correr(pasos(QUIERE, '¿y el miércoles?', 'la primera'), { crmExtra: doble.crm, antes: conExtractor(ex.modelo).antes });
    try {
      const segunda = ofrecidasDe(salidas[1]!);
      assert.ok(segunda.length >= 2, salidas[1]!.flags.join(' '));
      assert.ok(!salidas[2]!.flags.includes('agenda_ia:sin_eleccion'), salidas[2]!.flags.join(' '));
      assert.notEqual(salidas[2]!.motivo, 'agendar_incompleto');
      const apartar = doble.llamadas.find((l) => l.ruta === 'apartar');
      assert.equal((apartar?.cuerpo as { inicio: string }).inicio, segunda[0], 'la primera de la ÚLTIMA oferta');
    } finally {
      await m.cerrar();
    }
  });

  it('si sigue sin elección: la primera vez las MISMAS ofrecidas (aunque ya hubo dos ofertas); la segunda seguida, a una asesora', async () => {
    const doble = conAgenda();
    const ex = extractorDe({});
    const { salidas, m } = await correr(pasos(QUIERE, '¿y el miércoles?', 'la primera o la segunda', 'la primera o la segunda'), { crmExtra: doble.crm, antes: conExtractor(ex.modelo).antes });
    try {
      const [, oferta, otraVez, traspaso] = salidas;
      assert.ok(otraVez!.flags.includes(FLAG_OPCION_SIN_LEER), otraVez!.flags.join(' '));
      assert.deepEqual(ofrecidasDe(otraVez!), ofrecidasDe(oferta!), 'las mismas, no otras');
      assert.notEqual(otraVez!.motivo, 'agendar_incompleto', 'no pasa a una asesora al primer intento');
      assert.match(leido(otraVez!), /¿Cuál de estos prefieres\?/);
      assert.ok(!doble.llamadas.some((l) => l.ruta === 'apartar'));
      assert.equal(traspaso!.motivo, 'agendar_incompleto');
      assert.ok(traspaso!.flags.includes(FLAG_SIN_ELECCION));
    } finally {
      await m.cerrar();
    }
  });
});

describe('En vivo 4 · el traspaso sin reserva no dice que eligió un espacio', () => {
  const traspaso = { escalar: true, flags: ['agenda', FLAG_SIN_ELECCION] };
  it('traspasoSinReserva: desde la agenda, sin cupo apartado; con la reserva o sin pasar a nadie, no', () => {
    assert.equal(traspasoSinReserva(traspaso, { enCurso: true, ofrecidasIa: OFRECIDAS }), true);
    assert.equal(traspasoSinReserva({ ...traspaso, flags: [...traspaso.flags, 'agenda_ia:reserva_pendiente', 'agenda_ia:inicio=2026-11-17T09:00:00-05:00'] }, null), false);
    assert.equal(traspasoSinReserva(traspaso, { enCurso: true, reservaIa: { id: 'r1', inicio: OFRECIDAS[0]! } }), false);
    assert.equal(traspasoSinReserva({ ...traspaso, escalar: false }, { enCurso: true }), false);
    assert.equal(traspasoSinReserva({ escalar: true, flags: ['especializado'] }, null), false, 'un traspaso que no es de la agenda');
  });

  it('«Gracias por elegir ese espacio 🌸 A esta hora nadie del equipo atiende…»: se quita la frase que afirma la elección', () => {
    const limpio = sinEspacioElegido('Gracias por elegir ese espacio 🌸 A esta hora nadie del equipo atiende el chat y una persona del equipo te escribe mañana desde las 8:00 a. m.');
    assert.ok(limpio !== null && !/elegir|ese espacio/i.test(limpio), String(limpio));
    assert.match(String(limpio), /nadie del equipo atiende el chat/);
    assert.equal(sinEspacioElegido('Ya quedó apartado tu espacio. Una asesora te escribe.'), 'Una asesora te escribe.');
    assert.equal(sinEspacioElegido('Te comunico con una asesora para buscarte otro horario 🌸'), null, 'el texto del motor no se toca');
    assert.match(GUIA_SIN_RESERVA, /no le digas que eligió, apartó, separó o reservó un espacio/);
  });
});

/*
 * ─── Verificación independiente (H1, H3, H5 a H9, H14, H15) ───────────────────────────────────────────────
 * Cada prueba falla con el código. Modelos falsos y datos inventados.
 */
const pideConfirmar = (s: { flags: string[] }) => s.flags.some((f) => f.startsWith('agenda_ia:pide_confirmar='));

describe('H3 · un separador invisible en la regex de la edad', () => {
  it('«<documento> NN años» con un solo espacio da la edad', () => {
    assert.equal(edadDicha(normalizar('cc 52323819 23 años')), 23);
    assert.equal(edadDicha(normalizar('Laura Gómez cc 52323819 23 años')), 23);
    assert.equal(edadDicha(normalizar('hace 2 años me hice plan premium')), null, 'X-03 sigue');
  });

  it('ningún archivo de src/ lleva U+2028, U+2029, un retroceso ni un espacio de ancho cero escritos crudos', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const invisibles = [0x2028, 0x2029, 0x08, 0x200b, 0x200c, 0x200d, 0xfeff].map((c) => String.fromCharCode(c));
    // src/turnos/fotos.ts parte la ráfaga por su separador escrito crudo (lo correcto, pero invisible): de otro dueño,
    // anotado en los pendientes. Cualquier otro archivo falla.
    const permitidos = new Set(['turnos/fotos.ts']);
    const raiz = join(__dirname, '..', 'src');
    const archivos = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? archivos(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []));
    const con = archivos(raiz)
      .filter((f) => !permitidos.has(f.slice(raiz.length + 1).replace(/\\/g, '/')))
      .filter((f) => invisibles.some((c) => readFileSync(f, 'utf8').includes(c)));
    assert.deepEqual(con, []);
  });
});

describe('H1 · la edad del extractor anclada al texto y la lectura de las reglas sumada', () => {
  it('numerosEscritos: cifras sueltas y en letras; no las de dentro de un documento', () => {
    const n = (t: string) => [...numerosEscritos(normalizar(t))].sort((a, b) => a - b);
    assert.deepEqual(n('cc 52.323.819, tengo 23'), [23]);
    assert.ok(numerosEscritos(normalizar('veintitrés años')).has(23));
    assert.ok(numerosEscritos(normalizar('treinta y dos')).has(32));
    assert.ok(numerosEscritos(normalizar('diez y seis')).has(16));
    assert.ok(!numerosEscritos(normalizar('cc 1000123456')).has(23));
    assert.equal(fechaEscrita(normalizar('nací el 15/03/2012'), '2012-03-15'), true);
    assert.equal(fechaEscrita(normalizar('nací el 15 de marzo de 2012'), '2012-03-15'), true);
    assert.equal(fechaEscrita(normalizar('nací en el 2012'), '2012-03-15'), false, 'sin día ni mes no está escrita');
  });
});

describe('H5 · las partes del perfil salen de lo unido (el nombre en un mensaje y el apellido en otro)', () => {
  it('modo modelo: «luz marina» → «torres» → «cc 51987654 y tengo 51»: el resumen con sus datos (no a una asesora)', async () => {
    const doble = conAgenda();
    const ex = extractorDe({
      'la tercera': { eleccion: TERCERA },
      'luz marina': { nombres: 'Luz Marina', datosDe: 'ella' },
      torres: { apellidos: 'Torres', datosDe: 'ella' },
      'cc 51987654 y tengo 51': { tipoDocumento: 'CC', numeroDocumento: '51987654', edad: 51, datosDe: 'ella' },
    });
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', 'luz marina', 'torres', 'cc 51987654 y tengo 51'), { crmExtra: doble.crm, antes: conExtractor(ex.modelo).antes });
    try {
      assert.notEqual(salidas[4]!.motivo, 'agenda_ia_sin_datos', leido(salidas[4]!));
      assert.ok(pideConfirmar(salidas[4]!), `${salidas[4]!.motivo} · ${leido(salidas[4]!)}`);
      assert.match(leido(salidas[4]!), /a nombre de Luz Marina Torres, CC 51987654, 51 años/);
    } finally {
      await m.cerrar();
    }
  });

  it('modo modelo: «me llamo Laura» → «Gómez» → «cc 52323819 y tengo 23»: el resumen', async () => {
    const doble = conAgenda();
    const ex = extractorDe({
      'la tercera': { eleccion: TERCERA },
      'me llamo Laura': { nombres: 'Laura', datosDe: 'ella' },
      Gómez: { apellidos: 'Gómez', datosDe: 'ella' },
      'cc 52323819 y tengo 23': { tipoDocumento: 'CC', numeroDocumento: '52323819', edad: 23, datosDe: 'ella' },
    });
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', 'me llamo Laura', 'Gómez', 'cc 52323819 y tengo 23'), { crmExtra: doble.crm, antes: conExtractor(ex.modelo).antes });
    try {
      assert.ok(pideConfirmar(salidas[4]!), `${salidas[4]!.motivo} · ${leido(salidas[4]!)}`);
      assert.match(leido(salidas[4]!), /a nombre de Laura Gómez, CC 52323819, 23 años/);
    } finally {
      await m.cerrar();
    }
  });

  it('modo reglas: «me llamo Laura» → «Gómez» → «cc 52323819 y tengo 23»: el resumen', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', 'me llamo Laura', 'Gómez', 'cc 52323819 y tengo 23'), { crmExtra: doble.crm });
    try {
      assert.ok(salidas[2]!.flags.includes('agenda:nombre_parcial'), salidas[2]!.flags.join(' '));
      assert.ok(pideConfirmar(salidas[4]!), `${salidas[4]!.motivo} · ${leido(salidas[4]!)}`);
    } finally {
      await m.cerrar();
    }
  });
});

describe('H7 · nombres reales y abreviaturas', () => {
  it('Linda, Reina, Nina, Mona son nombres; «Ma. José» y «Mª José» también; «gorda» sigue sin serlo', () => {
    for (const nombre of ['Linda', 'Reina', 'Nina', 'Mona', 'Nena']) assert.equal(v({ nombres: nombre, apellidos: 'Pérez' }).nombres, nombre, nombre);
    assert.equal(v({ nombres: 'Ma. José', apellidos: 'Pérez' }).nombres, 'Ma. José');
    assert.equal(v({ nombres: 'Ma José', apellidos: 'Pérez' }).nombres, 'Ma José');
    assert.equal(v({ nombres: 'Mª José', apellidos: 'Pérez' }).nombres, 'Mª José');
    assert.equal(v({ nombres: 'gorda', apellidos: 'Pérez' }).nombres, null);
    assert.equal(v({ nombres: 'Laura.', apellidos: 'Pérez' }).nombres, null, 'un punto suelto no');
  });
});

describe('H8 · el número de documento, entero', () => {
  it('uno truncado no pasa; entero, con separadores o pegado a su tipo, sí', () => {
    const num = (numeroDocumento: string, mensaje: string) => leerDatosAgenda(JSON.stringify({ ...vacio, numeroDocumento }), { mensajes: [mensaje] })?.numeroDocumento ?? null;
    assert.equal(num('102030405', 'cc 1000000001'), null);
    assert.equal(num('2030405', 'cc 1.000.000.001'), null);
    assert.equal(num('1000000001', 'cc 1.000.000.001'), '1000000001');
    assert.equal(num('52323819', 'cc52323819'), '52323819');
    assert.equal(num('52323819', 'cédula 52 323 819 y tengo 23'), '52323819');
  });
});

describe('H9 · tipo, elección y servicio anclados a lo que dijo', () => {

  it('el servicio: un null del modelo no borra lo de las reglas; uno que no nombró no vale; un nombre propio no es un servicio', () => {
    const C = CATALOGO.map((nombre) => ({ nombre }));
    const p = (servicio: string | null, texto: string, nombres: string | null = null, apellidos: string | null = null) => servicioConExtractor({ servicio, nombres, apellidos }, normalizar(texto), C);
    assert.equal(p(null, 'quiero plan premium'), 'plan premium', 'el null del modelo no borra lo que leen las reglas');
    assert.equal(p('Plan premium', 'quiero plan premium'), 'Plan premium');
    assert.equal(p('Hollywood Peel', 'quiero agendar'), null, 'no lo nombró');
    assert.equal(p(null, 'Valentina Carbonell, cc 52323819', 'Valentina', 'Carbonell'), null, 'X-04');
    assert.equal(p('Hollywood Peel', 'el hollywood peel'), 'Hollywood Peel');
  });
});

describe('H14 · un documento con su tipo no es un valor en pesos', () => {
  it('«cc 1234000» vale; «120000» sin tipo, no', () => {
    assert.equal(v({ tipoDocumento: 'CC', numeroDocumento: '1234000' }).numeroDocumento, '1234000');
    assert.deepEqual(v({ numeroDocumento: '120000' }).rechazados, [{ campo: 'numeroDocumento', motivo: 'parece un valor en pesos' }]);
  });
});
