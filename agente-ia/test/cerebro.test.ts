import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import type { ContextoAgente } from '../src/comun/contratos';
import { cargarCerebro, opcionesPorDefecto, SIN_OPCION_POR_DEFECTO, type Cerebro } from '../src/conocimiento/cerebro';
import { CerebroAgente, indexarCerebro, type BaseIndexable } from '../src/conocimiento/cerebro-agente';
import { esBoton } from '../src/conocimiento/clasificar';
import type { Conocimiento } from '../src/conocimiento/conocimiento';
import { validarEsquema } from '../src/conocimiento/esquema-json';
import { planDeMaterial } from '../src/conocimiento/material';
import { afirmaLoNoConfirmado, bloqueCerebro, frasesProhibidas, RESPUESTA_NEUTRA, respuestaPorDefecto, textoModelo } from '../src/conocimiento/redaccion-cerebro';
import { consultaGenerica, recuperarPiezas, type Consultable, type EntradaRecuperacion } from '../src/conocimiento/recuperar';
import { AgenteLlm } from '../src/llm/agente-llm';
import type { MensajeModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { MemoriaHistorial, type Historial } from '../src/llm/historial';
import { verificarSalida } from '../src/llm/verificar-salida';
import { notaDeTemaSensible, TEXTO_IDENTIDAD, TEXTO_MAS_INFORMACION, TEXTO_OBJECION_PENSARLO, TEXTO_OBJECION_PRECIO, TEXTO_PASO_A_PERSONA, TEXTO_RIESGO_VITAL, TEXTO_TEMA_SENSIBLE_A_PERSONA, TEXTO_ALERTA_URGENCIAS, TEXTO_TENGO_DUDAS } from '../src/motor/reglas';
import type { BaseDatos } from '../src/nucleo/base-datos';
import type { Colas } from '../src/nucleo/colas';
import { configuracionCerebro, configuracionMaterial, type Configuracion } from '../src/nucleo/configuracion';
import { CasosTurno, type TrabajoTurno } from '../src/turnos/casos-turno';
import { decidir, presentacion, redactaElModeloEnModo, resaludo, SALUDO_ASESORAS, SALUDO_NEGOCIO, type EstadoConversacion } from '../src/turnos/decidir';
import { formatearMensaje } from '../src/turnos/formato';
import { relojNatural, saludoPrimerMensaje } from '../src/turnos/naturalidad';
import type { PuertoChatwoot, PuertoCrm } from '../src/turnos/puertos';
import { MemoriaRafaga } from '../src/turnos/rafaga';
import { basePGlite, CHATWOOT_DEL_BOT, redisEnMemoria, redisRafagaEnMemoria } from './apoyo';
import { fijarBase } from '../src/conocimiento/base-negocio';
import { relojAgenda } from '../src/motor/agenda-tiempo';

// el reloj del horario de atención, fijo en horario (lunes, 10:00 en la ciudad del negocio). Si no, el
// texto de un traspaso dependería de la hora a la que se corren las pruebas (fuera de horario dice cuándo escribe una persona).
const relojAgendaAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => new Date('2026-10-26T15:00:00Z');
});
after(() => {
  relojAgenda.ahora = relojAgendaAntes;
});

/**
 * el cerebro del negocio en el agente (decisión del
 * responsable del CRM: solo lo VIGENTE se afirma; lo CONTRADICTORIO, con su
 * opción por defecto; lo POR CONFIRMAR, nunca; lo DESEADO, no se usa). Contra
 * PostgreSQL de verdad (PGlite) con las migraciones del servicio y el cerebro
 * versionado de `conocimiento/cerebro/`; el modelo es un doble en proceso
 * (nunca DeepSeek) y Chatwoot y el CRM, dobles.
 */

Logger.overrideLogger(false);

const CARPETA = join(__dirname, '..', 'conocimiento', 'cerebro');
let base: Awaited<ReturnType<typeof basePGlite>>;
let servicio: CerebroAgente;
let cerebro: Cerebro;
const db = () => base.db as unknown as BaseDatos;
const sql = async <T = Record<string, unknown>>(texto: string, params: unknown[] = []) => (await base.db.query(texto, params)).rows as T[];

before(async () => {
  base = await basePGlite();
  servicio = new CerebroAgente(db(), { cerebro: 'encendido' } as Configuracion);
  await servicio.onApplicationBootstrap();
  const c = servicio.disponible();
  assert.ok(c, 'el cerebro versionado carga');
  cerebro = c;
});
after(async () => {
  await base.pg.close();
});

/** Una copia del cerebro en una carpeta temporal, modificada. */
function cerebroModificado(modificar: (carpeta: string) => void): string {
  const carpeta = mkdtempSync(join(tmpdir(), 'cerebro-'));
  cpSync(CARPETA, carpeta, { recursive: true });
  modificar(carpeta);
  return carpeta;
}
function editarJson(carpeta: string, archivo: string, cambio: (datos: unknown) => unknown): void {
  const ruta = join(carpeta, archivo);
  writeFileSync(ruta, JSON.stringify(cambio(JSON.parse(readFileSync(ruta, 'utf8')))));
}

const ASESORIA = 300_000;
function contexto(parcial: Partial<ContextoAgente> = {}): ContextoAgente {
  return {
    cuentaId: 'c1',
    persona: { tipo: 'lead', id: '00000000-0000-0000-0000-0000000000aa', nombre: 'Laura Pérez', nueva: false },
    recurrente: false,
    ajustes: { tono: 'calido', costoAsesoriaCop: ASESORIA, textoIdentificacion: '' },
    servicios: [],
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
    ...parcial,
  };
}

/** Doble del modelo: guarda lo que recibe y responde con `responder`. */
function modelo(responder: (mensajes: MensajeModelo[]) => string) {
  const sistemas: string[] = [];
  const puerto: PuertoModelo = {
    async completar(mensajes): Promise<RespuestaModelo> {
      sistemas.push(String(mensajes[0]?.content ?? ''));
      return { mensaje: { role: 'assistant', content: responder(mensajes) }, tokensEntrada: 100, tokensSalida: 20 };
    },
  };
  return { puerto, sistemas };
}

const SIN_WEB = { buscar: async () => [] } as unknown as Conocimiento;

function agente(m: PuertoModelo, opciones: { material?: Configuracion['material']; conCerebro?: CerebroAgente | null; conocimiento?: Conocimiento } = {}) {
  const configuracion = {
    crm: { panelUrl: null },
    chatwoot: { equipoEscaladoId: null, usuariosTecnicos: [] },
    llm: { modo: 'produccion', inboxesPrueba: [], url: 'http://x', clave: 'sk', modelo: 'agente', tokensDia: 10_000_000, turnosConversacion: 1000 },
    material: opciones.material ?? configuracionMaterial({}),
  } as unknown as Configuracion;
  const historial = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined }) as unknown as Historial;
  const conCerebro = opciones.conCerebro === undefined ? servicio : opciones.conCerebro ?? undefined;
  return { agente: new AgenteLlm(db(), configuracion, opciones.conocimiento ?? SIN_WEB, historial, m, conCerebro), configuracion };
}

let conversacion = 7000;
async function redactar(a: AgenteLlm, texto: string, parcial: Partial<ContextoAgente> = {}, previos: string[] = []) {
  conversacion += 1;
  return a.redactar({ conversacionId: String(conversacion), texto, contexto: contexto(parcial), respaldo: 'Texto del motor.', previos });
}

// ─── Carga y validación ─────────────────────────────────────────────────────

describe('cerebro: carga y validación contra el esquema', () => {

  it('indexar dos veces la misma versión no repite nada (idempotente por huella)', async () => {
    assert.equal(await indexarCerebro(base.db as unknown as BaseIndexable, cerebro), false);
  });

  it('un JSON roto, un valor fuera del esquema o un id citado que no existe: no valida (con el motivo)', () => {
    const roto = cerebroModificado((d) => writeFileSync(join(d, 'reglas.json'), '{ no es json'));
    const enum_ = cerebroModificado((d) => editarJson(d, 'reglas.json', (r) => (r as { estado: string }[]).map((x, i) => (i === 0 ? { ...x, estado: 'VIGENTISIMA' } : x))));
    const huerfano = cerebroModificado((d) => editarJson(d, 'preguntas.json', (p) => (p as { reglas: string[] }[]).map((x, i) => (i === 0 ? { ...x, reglas: ['RB-999'] } : x))));
    const campo = cerebroModificado((d) => editarJson(d, 'hechos.json', (h) => (h as Record<string, unknown>[]).map((x, i) => (i === 0 ? { ...x, inventado: true } : x))));
    try {
      for (const [carpeta, esperado] of [[roto, /reglas\.json/], [enum_, /enum/], [huerfano, /RB-999/], [campo, /no permitida/]] as const) {
        const c = cargarCerebro(carpeta);
        assert.equal(c.ok, false);
        assert.match(c.ok ? '' : c.errores.join(' | '), esperado);
      }
    } finally {
      for (const d of [roto, enum_, huerfano, campo]) rmSync(d, { recursive: true, force: true });
    }
  });

  it('una palabra del esquema que el validador no conoce es un error (falla cerrado, no se ignora)', () => {
    assert.match(validarEsquema('x', { type: 'string', format: 'email' })[0]?.mensaje ?? '', /no soportada/);
    assert.deepEqual(validarEsquema('x', { type: 'string', minLength: 1 }), []);
  });

  it('un cerebro inválido no tumba el arranque: el agente sigue sin cerebro, lo dice, vacía la tabla y redacta como antes', async () => {
    const carpeta = cerebroModificado((d) => editarJson(d, 'hechos.json', () => [{ id: 'H-1' }]));
    const otro = new CerebroAgente(db(), { cerebro: 'encendido' } as Configuracion);
    otro.carpeta = carpeta;
    try {
      await otro.onApplicationBootstrap();
      assert.equal(otro.disponible(), null);
      assert.deepEqual(otro.estado, { cargado: false, version: null, hash: null, motivo: 'no valida' });
      assert.equal(await otro.recuperar({ texto: 'hola' }), null);
      assert.deepEqual(await sql('SELECT clave FROM cerebro_pieza'), [], 'sin piezas viejas: nada del cerebro anterior');
      const m = modelo(() => 'El plan premium relaja los músculos de la expresión. ¿Quieres que te ayude a agendar tu asesoría?');
      const r = await redactar(agente(m.puerto, { conCerebro: otro }).agente, '¿qué es el plan premium?');
      assert.equal(r.redactadoPor, 'modelo');
      assert.doesNotMatch(m.sistemas[0] ?? '', /CEREBRO del NEGOCIO/);
      assert.ok(!r.flags.includes('cerebro'));
    } finally {
      rmSync(carpeta, { recursive: true, force: true });
      // Vuelve a cargar el bueno: misma huella que la última versión, pero la tabla quedó vacía → se reindexa.
      await servicio.cargar(CARPETA);
      assert.equal(Number((await sql<{ n: string }>('SELECT count(*)::text AS n FROM cerebro_pieza'))[0]?.n), cerebro.piezas.size);
    }
  });

  it('AGENTE_CEREBRO=apagado: sin cerebro; un valor raro hace fallar el arranque', async () => {
    const apagado = new CerebroAgente(db(), { cerebro: 'apagado' } as Configuracion);
    await apagado.onApplicationBootstrap();
    assert.equal(apagado.disponible(), null);
    assert.equal(configuracionCerebro({}), 'encendido');
    assert.throws(() => configuracionCerebro({ AGENTE_CEREBRO: 'si' }), /AGENTE_CEREBRO/);
    assert.deepEqual(configuracionMaterial({}), { documentos: false, imagenes: false, pdfTerminos: null, carpetaImagenes: null });
    assert.throws(() => configuracionMaterial({ AGENTE_MATERIAL: 'todo' }), /AGENTE_MATERIAL/);
  });
});

// ─── Recuperación ───────────────────────────────────────────────────────────

const recuperar = (entrada: EntradaRecuperacion) => recuperarPiezas(base.db as unknown as Consultable, cerebro, entrada);
const claves = async (entrada: EntradaRecuperacion) => (await recuperar(entrada)).piezas.map((p) => p.clave);

describe('cerebro: recuperación con contexto, botones y perfiles por estado', () => {
});

/**
 * (E8; medido en producción): «Hola, buenas tardes, quisiera
 * información», sin tratamiento, recuperaba PR-100 «Información de Plan premium
 * botulínica» (POR CONFIRMAR) y dejaba una nota y `escalado-agente`. Sin
 * tratamiento en el mensaje ni en la conversación, las palabras genéricas no
 * suben una pieza de un servicio concreto. Frases sintéticas.
 */
describe('cerebro: un mensaje sin tratamiento no recupera la pieza de un servicio por palabras genéricas (E8)', () => {
  const GENERICOS = [
    'Hola, buenas tardes, quisiera información',
    'quisiera información',
    'información',
    'Buenas noches, me gustaría saber más información por favor',
    'quiero saber el precio',
    'cuánto cuesta',
    'precio',
    'quisiera información de sus servicios',
  ];
  for (const texto of GENERICOS) {
    it(`«${texto}»: ninguna pieza de un servicio concreto entre las 5, y ninguna POR CONFIRMAR de un servicio entre las 2 primeras`, async () => {
      const r = await recuperar({ texto });
      assert.deepEqual([r.senales.tratamientos, r.senales.tratamientosContexto], [[], []], texto);
      const concretas = r.piezas.filter((p) => !p.tratamientos.includes('*'));
      assert.deepEqual(concretas.map((p) => p.clave), [], `${texto}: ${r.piezas.map((p) => `${p.clave}(${p.tratamientos.join('|')})`).join(', ')}`);
      assert.ok(!r.piezas.some((p) => p.clave === 'PR-100'), texto);
      const b = bloqueCerebro(r, cerebro, { costoAsesoriaCop: ASESORIA });
      assert.ok(!b.porConfirmar.some((p) => !(cerebro.piezas.get(p.clave)?.tratamientos ?? []).includes('*')), `${texto}: ${b.porConfirmar.map((p) => p.clave).join(',')}`);
    });
  }

  it('consultaGenerica: solo palabras genéricas; una palabra de otra cosa ya no lo es', () => {
    assert.equal(consultaGenerica('quisiera informacion'), true);
    assert.equal(consultaGenerica('quiero saber el precio'), true);
    assert.equal(consultaGenerica(''), false);
    assert.equal(consultaGenerica('quisiera informacion frente'), false);
    assert.equal(consultaGenerica('patas de gallo'), false);
  });

  it('de punta a punta: «Hola, buenas tardes, quisiera información» ya no deja marca POR CONFIRMAR ni nota para el equipo', async () => {
    const m = modelo(() => '¡Con gusto! Cuéntame qué tratamiento te interesa y te comparto la información.');
    const r = await redactar(agente(m.puerto).agente, 'Hola, buenas tardes, quisiera información');
    assert.equal(r.redactadoPor, 'modelo');
    assert.equal(r.marcar, false);
    assert.notEqual(r.motivo, 'por_confirmar');
    assert.ok(!r.flags.some((f) => f.startsWith('pc:')), r.flags.join(','));
    assert.ok(!r.flags.includes('cb:PR-100'), r.flags.join(','));
    assert.equal(r.nota ?? null, null);
  });
});

// ─── Redacción: VIGENTE, CONTRADICTORIA, POR CONFIRMAR ──────────────────────

describe('cerebro: lo POR CONFIRMAR nunca aparece afirmado', () => {

});

describe('cerebro: una contradicción da la opción por defecto', () => {
});

describe('cerebro: texto modelo de la asesora, saneado', () => {

  it('si el hecho del hueco pasa a POR CONFIRMAR, la frase con el hueco no se dice', () => {
    const carpeta = cerebroModificado((d) => editarJson(d, 'hechos.json', (h) => (h as { id: string; estado: string }[]).map((x) => (x.id === 'H-007' ? { ...x, estado: 'POR CONFIRMAR' } : x))));
    try {
      const c = cargarCerebro(carpeta);
      assert.ok(c.ok);
      assert.equal(textoModelo('La asesoría tiene un costo de $300.000, {abono_asesoria}. ¿Te ayudo a agendarla?', c.cerebro, { costoAsesoriaCop: ASESORIA }), '¿Te ayudo a agendarla?');
    } finally {
      rmSync(carpeta, { recursive: true, force: true });
    }
  });

  it('no pide datos personales, no promete enviar documentos ni enlaces, no se presenta con nombre', () => {
    const t = textoModelo('Hola, mi nombre es Ana 🌸 Te comparto el documento. Envíame tu nombre completo y número de documento. Mira https://x.com. Con gusto te ayudo.', cerebro, { costoAsesoriaCop: ASESORIA });
    assert.equal(t, 'Con gusto te ayudo.');
  });

  it('la verificación quita las claves del cerebro que cite el modelo («[RB-030]»)', () => {
    const v = verificarSalida('El valor depende de tu asesoría [RB-030]. ¿Te ayudo a agendarla?', [], ASESORIA);
    assert.equal(v.texto, 'El valor depende de tu asesoría. ¿Te ayudo a agendarla?');
  });
});

// ─── Motor: botones, objeciones, saludo por perfil, menor de edad ───────────

const ESTADO: EstadoConversacion = { consentimiento: 'pendiente', identificada: true, insistenciasPrecio: 0, estado: 'bot' };

describe('cerebro en el motor: «está caro», «lo pienso», «quiero hablar con una persona» y «tengo dudas» reciben respuesta', () => {
});

describe('cerebro en el motor: saludo por perfil (bienvenido/bienvenida) y de nuevo tras días', () => {

  it('quien vuelve tras días (con el cerebro): el saludo de vuelta delante (AGN «¡Buenas tardes! Qué gusto saludarte de nuevo», sin «bienvenida nuevamente»), sin repetir el aviso de datos; sin cerebro, nada', () => {
    const d = decidir('hola, sigo interesada', 'pending', ESTADO, contexto(), [], { cerebro: true, saludo: { vuelve: true } });
    assert.match(d.respuesta ?? '', /^¡Buen(os|as) (días|tardes|noches)(, Laura)?! Qué gusto saludarte de nuevo\./, d.respuesta ?? '');
    assert.doesNotMatch(d.respuesta ?? '', /nuevamente/);
    assert.match(resaludo({ asesoras: true }), /Qué gusto saludarte de nuevo/);
    assert.doesNotMatch(d.respuesta ?? '', /política de datos/);
    assert.doesNotMatch(decidir('hola, sigo interesada', 'pending', ESTADO, contexto(), [], { saludo: { vuelve: true } }).respuesta ?? '', /nuevamente/);
  });
});

// ─── Material: PDF de términos y política de retracto; fotos apagadas ───────

describe('cerebro: material (apagado por defecto; fotos hasta que H-036 sea VIGENTE)', () => {
  const encendido = (parcial: Partial<Configuracion['material']> = {}): Configuracion['material'] => ({ ...configuracionMaterial({ AGENTE_MATERIAL: 'documentos' }), ...parcial });
});

describe('cerebro: el material sale detrás de la respuesta (CasosTurno, de punta a punta)', () => {
  function montar(material: Configuracion['material'], opciones: { fallaArchivo?: boolean } = {}) {
    const enviados: string[] = [];
    const archivos: { nombre: string; tipo: string; texto: string; bytes: number }[] = [];
    const m = modelo(() => 'El Plan total combina varios tratamientos para mejorar el rostro. ¿Quieres que te ayude a agendar tu asesoría?');
    const { agente: a, configuracion } = agente(m.puerto, { material });
    const chatwoot: PuertoChatwoot = {
      async enviar(_c, t) {
        enviados.push(t);
        return String(9500 + enviados.length);
      },
      async enviarArchivo(_c, archivo, texto) {
        if (opciones.fallaArchivo) throw new Error('Chatwoot 500');
        archivos.push({ nombre: archivo.nombre, tipo: archivo.tipo, texto, bytes: archivo.datos.length });
        return '9600';
      },
      async nota() {},
      async abrir() {},
      async asignarEquipo() {},
      async sumarEtiquetas() {},
      async atributos() {},
      ...CHATWOOT_DEL_BOT,
    };
    const crm: PuertoCrm = {
      contexto: async () => contexto(),
      pausa: async () => contexto().pausa,
      registrarConsentimiento: async () => undefined,
      marcarReferente: async () => undefined,
      registrarPrimeraRespuesta: async () => undefined,
    };
    const rafaga = new MemoriaRafaga(redisRafagaEnMemoria().cliente, { warn: () => undefined });
    const casos = Object.assign(new CasosTurno(db(), {} as Colas, configuracion, chatwoot, crm, a, rafaga as never), { recomprobacionVitalMs: 0 });
    return { casos, enviados, archivos };
  }
  const trabajo = (mensajeId: string, conversacionId: string): TrabajoTurno => ({
    mensajeId, conversacionId, texto: 'quiero información del plan total', estadoChatwoot: 'pending', telefono: '+573001112233', contactoId: '7', nombre: 'Laura', inboxId: '4',
  });

  it('si el archivo no se puede enviar, la respuesta ya salió y el turno termina enviado (el PDF queda sin anotar)', async () => {
    const c = montar({ documentos: true, imagenes: false, pdfTerminos: '/no/existe/tyc.pdf', carpetaImagenes: null }, { fallaArchivo: true });
    await sql(`INSERT INTO conversaciones (chatwoot_conversacion_id, identificada) VALUES (8901, true)`);
    assert.equal((await c.casos.procesar(trabajo('89011', '8901'))).estado, 'enviado');
    const [fila] = await sql<{ flags: string[] }>('SELECT flags FROM turnos WHERE chatwoot_mensaje_id = 89011');
    assert.ok(!fila?.flags.includes('material:MAT-001'));
  });

  it('apagado por defecto: solo la respuesta', async () => {
    const c = montar(configuracionMaterial({}));
    await sql(`INSERT INTO conversaciones (chatwoot_conversacion_id, identificada) VALUES (8902, true)`);
    await c.casos.procesar(trabajo('89021', '8902'));
    assert.equal(c.enviados.length, 1);
    assert.deepEqual(c.archivos, []);
  });
});
