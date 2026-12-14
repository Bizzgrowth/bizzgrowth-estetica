import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import { AppModule } from '../src/app.module';
import { MemoriaHistorial, type Historial } from '../src/llm/historial';
import { TEXTO_INFORMACION_NEGOCIO } from '../src/motor/negocio';
import type { BaseDatos } from '../src/nucleo/base-datos';
import { configuracionVoz, type Configuracion } from '../src/nucleo/configuracion';
import { PASO_VOZ_ENVIADA } from '../src/turnos/casos-turno';
import { TEXTO_GRACIAS_FOTO } from '../src/turnos/decidir'; // INT-AG: desde, AVISO_ADJUNTO ya no existe
import { BibliotecaAudios, comprobarAudio, leerManifiesto, sha256De, type AudioAprobado } from '../src/voz/biblioteca';
import { configuracionAudios } from '../src/voz/configuracion-audios';
import { FLAG_VOZ_REPITE, FLAG_VOZ_TOPE, notaDeVozDelTurno, PASO_VOZ_ENVIADA_TURNO, PREFIJO_AUDIO_BIBLIOTECA, Voz, type DatosNotaDelTurno } from '../src/voz/elevenlabs';
import {
  FLAG_NOTA_DE_VOZ,
  contenidoDe,
  flagDeExplicacion,
  huellasDeFlags,
  PREFIJO_EXPLICA,
  razonDeVoz,
  repiteExplicacion,
  repiteTexto,
  temaDeBiblioteca,
  TEMAS_BIBLIOTECA,
  VOZ_MIN_CARACTERES_CONTENIDO,
  type TurnoParaVoz,
} from '../src/voz/voz';
import { basePGlite, redisEnMemoria } from './apoyo';

/**
 * Notas de voz que suenan al negocio: la voz sintética solo con contenido, y la
 * biblioteca de audios aprobados de las asesoras (apagada por defecto).
 *
 * Todo con frases SINTÉTICAS (parecidas a las del agente, ninguna de un cliente) y con un audio sintético
 * que se arma aquí (cabeceras OGG/Opus, sin voz de nadie). PostgreSQL de verdad (PGlite); ni ElevenLabs ni
 * Chatwoot: la voz sintética es un doble que cuenta las llamadas.
 */

Logger.overrideLogger(false);

// ───────────────────────── audio sintético ─────────────────────────

function paginaOgg(granulo: bigint, tipo: number, carga: Buffer): Buffer {
  const cabecera = Buffer.alloc(27);
  cabecera.write('OggS', 0, 'latin1');
  cabecera[5] = tipo;
  cabecera.writeBigInt64LE(granulo, 6);
  cabecera.writeUInt32LE(4321, 14);
  cabecera[26] = 1;
  return Buffer.concat([cabecera, Buffer.from([carga.length]), carga]);
}

/** Un OGG/Opus de `segundos` con `canales` (sin voz: unos bytes de relleno distintos por `semilla`). */
function oggSintetico(segundos: number, canales = 1, semilla = 7): Buffer {
  const cabezaOpus = Buffer.alloc(19);
  cabezaOpus.write('OpusHead', 0, 'latin1');
  cabezaOpus[8] = 1;
  cabezaOpus[9] = canales;
  cabezaOpus.writeUInt32LE(48_000, 12);
  return Buffer.concat([
    paginaOgg(0n, 2, cabezaOpus),
    paginaOgg(0n, 0, Buffer.from('OpusTags\0\0\0\0\0\0\0\0', 'latin1')),
    paginaOgg(BigInt(Math.round(segundos * 48_000)), 4, Buffer.alloc(60, semilla)),
  ]);
}

// ───────────────────────── frases sintéticas ─────────────────────────

const PLAN_TOTAL =
  'El Plan total es un conjunto de servicios de plan integral que mejora líneas de expresión, demoras y luminosidad. ' +
  'Se trabaja con plan base, complementos y plan premium según lo que necesites, y lo define el profesional en tu asesoría. ¿Te ayudo a agendarla?';
const TOTALFACE_OTRA =
  'Te cuento un poco más: el Plan total combina varias técnicas para armonizar el rostro, con resultados naturales y progresivos. ' +
  'El profesional arma el plan en la asesoría según tu piel y lo que quieras mejorar.';
const ASESORIA =
  '¡Con gusto! El siguiente paso es tu asesoría: uno de nuestros profesionales revisa tu caso y diseña el plan ideal para ti. ' +
  'La asesoría tiene un costo de $300.000 y se abona al servicio. ¿Quieres que te ayude a agendarla?';
const MANCHAS =
  'Las manchas se tratan según su origen: el profesional revisa tu piel y define si conviene un plan de cuidado, plan mensual o cremas, porque cada caso es distinto. Lo vemos en tu asesoría con calma.';

const RELLENO = [
  '¿En qué te puedo ayudar?',
  '¡Gracias!\n\n¿Qué día y a qué hora te queda mejor?',
  'Con gusto 🌸 ¿Te ayudo a agendar tu asesoría o hay algo más que quieras saber?',
  '¡Hola de nuevo! Bienvenida nuevamente a Negocio Ejemplo 🌸\n\nCon gusto 🌸 ¿Te ayudo a agendar tu asesoría?',
  'Con muchísimo gusto 🌸 Te dejo la invitación abierta para cuando quieras agendar tu asesoría. ¡Que tengas un lindo día!',
  'Gracias 🌸 Para no darte información equivocada, dime en una frase qué servicio viste en el anuncio. Con eso te cuento cómo funciona.',
  'Con gusto te ayudo yo 🌸 Puedo darte toda la información de los servicios, el valor de la asesoría y ayudarte a agendarla. ¿Qué te gustaría saber?',
  '¿Quieres que te cuente cómo funciona el Plan total y qué incluye la asesoría con el profesional antes de agendar?',
  'En la asesoría el profesional revisa tu piel y define el manejo adecuado. ¿Quieres agendarla?',
];

/** D-A1 (EVAL-REV): la respuesta a una nota de voz del cliente (FLAG_NOTA_DE_VOZ), lo único que abre la voz. */
const turnoVoz = (respuesta: string, cambios: Partial<TurnoParaVoz> = {}): TurnoParaVoz => ({ respuesta, escalar: false, motivo: 'informacion_general', flags: [FLAG_NOTA_DE_VOZ], ...cambios });

describe('la voz sintética solo con contenido (razonDeVoz)', () => {
  it('nunca en preguntas cortas, saludos, despedidas ni relleno, aunque responda a una nota de voz o la pida', () => {
    for (const texto of RELLENO) {
      assert.equal(contenidoDe(texto).conVoz, false, texto);
      assert.equal(razonDeVoz(turnoVoz(texto)), null, texto);
      assert.equal(razonDeVoz(turnoVoz(texto), { forzar: true }), null, texto);
    }
  });

  it('sí cuando explica un servicio, la asesoría o cómo llegar, y pasa del umbral', () => {
    for (const texto of [PLAN_TOTAL, ASESORIA, TEXTO_INFORMACION_NEGOCIO, MANCHAS]) {
      const c = contenidoDe(texto);
      assert.ok(c.conVoz, texto);
      assert.ok(c.explicacion.length >= VOZ_MIN_CARACTERES_CONTENIDO);
      assert.doesNotMatch(c.explicacion, /\?|¡Con gusto|https?:/, 'sin preguntas, saludo ni enlaces');
      assert.equal(razonDeVoz(turnoVoz(texto)), 'audio_cliente', texto);
    }
  });

  it('D-A1: con contenido, solo si responde a una nota de voz del cliente o ella pidió un audio; si escribe, texto', () => {
    assert.equal(razonDeVoz(turnoVoz(PLAN_TOTAL, { flags: [] })), null, 'escribió: solo texto');
    assert.equal(razonDeVoz(turnoVoz(PLAN_TOTAL, { flags: [] }), { forzar: true }), 'pedido');
    assert.equal(razonDeVoz(turnoVoz(PLAN_TOTAL)), 'audio_cliente');
  });

  it('una explicación por debajo del umbral no lleva voz; lo que nunca lleva voz sigue sin llevarla', () => {
    const corta = 'El plan avanzado retira la grasa bajo el mentón con una técnica mínimamente invasiva.';
    assert.ok(contenidoDe(corta).explicacion.length < VOZ_MIN_CARACTERES_CONTENIDO);
    assert.equal(razonDeVoz(turnoVoz(corta)), null);
    assert.equal(razonDeVoz(turnoVoz(PLAN_TOTAL, { motivo: 'riesgo_vital' })), null);
    assert.equal(razonDeVoz(turnoVoz(PLAN_TOTAL, { flags: [FLAG_NOTA_DE_VOZ, 'guarda_precio'] })), null);
    assert.equal(razonDeVoz(turnoVoz(PLAN_TOTAL, { escalar: true })), null);
  });

  it('repiteTexto: lo ya enviado (también seudonimizado o con otro saludo) es repetición; otra explicación, no', () => {
    const enviado = `Claro, [NOMBRE] 🌸 ${ASESORIA}`;
    assert.equal(repiteTexto(`¡Hola! ${ASESORIA}`, [enviado]), true);
    assert.equal(repiteTexto(ASESORIA, ['¿En qué te puedo ayudar?', PLAN_TOTAL]), false);
    assert.equal(repiteTexto(TOTALFACE_OTRA, [PLAN_TOTAL]), false, 'otra explicación del mismo tema no es repetición');
    assert.equal(repiteTexto(PLAN_TOTAL, []), false);
  });

  // ─── ───

  it('el emoji hace de punto: la explicación seguida de «🌸 ¿pregunta?» o precedida de «Gracias por… 🌸» cuenta', () => {
    const conEmoji = 'El Plan total es un conjunto de servicios de plan integral que mejora líneas de expresión, demoras y luminosidad, y lo define el profesional en tu asesoría 🌸 ¿Te ayudo a agendarla?';
    assert.ok(contenidoDe(conEmoji).conVoz);
    assert.equal(temaDeBiblioteca(conEmoji), 'total-face');
    const gracias = 'Gracias por contarme 🌸 El plan avanzado retira la grasa acumulada bajo el mentón con microcánulas por incisiones muy pequeñas; la recuperación es corta y el profesional define en tu asesoría si eres candidata.';
    assert.ok(contenidoDe(gracias).conVoz);
    assert.equal(temaDeBiblioteca(gracias), 'plan avanzado');
    assert.doesNotMatch(contenidoDe(gracias).explicacion, /Gracias/);
  });

  it('«el profesional … en la asesoría» solo nombra la asesoría (no la explica): sin voz', () => {
    for (const t of [
      'No compartimos números personales del equipo médico. Por este chat te ayudamos con lo que necesites y el profesional resuelve tus dudas en la asesoría.',
      'el profesional te atiende en la asesoría del negocio, que puedes agendar por este chat cuando quieras, con mucho gusto y sin compromiso alguno.',
    ]) {
      assert.equal(contenidoDe(t).conVoz, false, t);
      assert.equal(temaDeBiblioteca(t), null, t);
    }
    assert.ok(contenidoDe('En la asesoría los profesionales definen el plan y revisan tu piel con calma; dura unos treinta minutos y la hace el profesional en el negocio.').conVoz, 'el plural sigue contando');
  });

  it('huellas de lo explicado: la misma explicación (con otro saludo o pregunta) se reconoce; otra, no', () => {
    const flag = flagDeExplicacion(TEXTO_INFORMACION_NEGOCIO);
    assert.match(flag ?? '', new RegExp(`^${PREFIJO_EXPLICA}[0-9a-f]{8}(\\.[0-9a-f]{8})*$`));
    const vistas = huellasDeFlags(['voz_enviada', flag!]);
    assert.equal(repiteExplicacion(`Con gusto te cuento.\n${TEXTO_INFORMACION_NEGOCIO}`, vistas), true);
    assert.equal(repiteExplicacion(ASESORIA, vistas), false);
    assert.equal(repiteExplicacion(`${TOTALFACE_OTRA}\n${TEXTO_INFORMACION_NEGOCIO}`, vistas), false, 'repetir solo una parte (40 %) no quita el audio: cuenta la proporción');
    assert.equal(repiteExplicacion(TEXTO_INFORMACION_NEGOCIO, new Set()), false);
    assert.equal(flagDeExplicacion('¿En qué te puedo ayudar?'), null, 'el servicio no deja huella');
    assert.equal(flagDeExplicacion(TEXTO_GRACIAS_FOTO), null, 'lo que no explica ningún tema (nunca lleva audio) tampoco');
    assert.doesNotMatch(flag!, /calle|125|lunes/i, 'solo huellas, nunca el texto');
  });
});

describe('configuración de la biblioteca', () => {
  it('AGENTE_AUDIOS_BIBLIOTECA: apagada por defecto; «encendido» la enciende; otro valor hace fallar el arranque', () => {
    assert.deepEqual(configuracionAudios({}), { biblioteca: false, manifiesto: null });
    assert.deepEqual(configuracionAudios({ AGENTE_AUDIOS_BIBLIOTECA: ' ', AGENTE_AUDIOS_MANIFIESTO: '/datos/audios/manifiesto.json' }), { biblioteca: false, manifiesto: '/datos/audios/manifiesto.json' });
    assert.deepEqual(configuracionAudios({ AGENTE_AUDIOS_BIBLIOTECA: 'Encendido', AGENTE_AUDIOS_MANIFIESTO: '/m.json' }), { biblioteca: true, manifiesto: '/m.json' });
    assert.throws(() => configuracionAudios({ AGENTE_AUDIOS_BIBLIOTECA: 'si' }), /AGENTE_AUDIOS_BIBLIOTECA/);
    // encendida sin manifiesto, el arranque falla.
    assert.throws(() => configuracionAudios({ AGENTE_AUDIOS_BIBLIOTECA: 'encendido' }), /necesita AGENTE_AUDIOS_MANIFIESTO/);
    assert.throws(() => configuracionAudios({ AGENTE_AUDIOS_BIBLIOTECA: 'encendido', AGENTE_AUDIOS_MANIFIESTO: '  ' }), /necesita AGENTE_AUDIOS_MANIFIESTO/);
  });
});

// ───────────────────────── manifiesto y archivos ─────────────────────────

let carpeta: string;
const AUDIO = oggSintetico(30);
const OTRO_AUDIO = oggSintetico(30, 1, 9);

function entrada(cambios: Record<string, unknown> = {}) {
  return {
    archivo: 'audios/total-face.ogg',
    sha256: sha256De(AUDIO),
    duracion_s: 30,
    texto: 'Audio sintético de prueba sobre el Plan total, sin nombres ni precios.',
    aprobado_por: 'Prueba automática',
    aprobado_en: '2026-10-26T10:00:00-05:00',
    ...cambios,
  };
}

function escribirManifiesto(temas: Record<string, unknown>): string {
  const ruta = join(carpeta, 'manifiesto.json');
  writeFileSync(ruta, JSON.stringify({ version: 1, temas }));
  return ruta;
}

before(() => {
  carpeta = mkdtempSync(join(tmpdir(), 'e-aud-'));
  writeFileSync(join(carpeta, 'total-face.ogg'), AUDIO);
});
after(() => rmSync(carpeta, { recursive: true, force: true }));
beforeEach(() => {
  rmSync(join(carpeta, 'audios'), { recursive: true, force: true });
  mkdirSync(join(carpeta, 'audios'));
  writeFileSync(join(carpeta, 'audios', 'total-face.ogg'), AUDIO);
});

describe('manifiesto (leerManifiesto)', () => {
  it('una entrada aprobada se acepta con la ruta dentro de la carpeta del manifiesto', () => {
    const { aprobados, avisos } = leerManifiesto({ version: 1, temas: { 'total-face': entrada() } }, carpeta);
    assert.deepEqual(avisos, []);
    assert.equal(aprobados.length, 1);
    assert.equal(aprobados[0]!.tema, 'total-face');
    assert.equal(aprobados[0]!.ruta, join(carpeta, 'audios', 'total-face.ogg'));
  });

  it('se ignora con un aviso: tema desconocido, sin aprobar, [EJEMPLO], fuera de la carpeta, sha o duración malos, texto con precio o día', () => {
    const casos: [string, Record<string, unknown>, RegExp][] = [
      ['plan-premium-gratis', entrada(), /no es un tema/],
      ['total-face', entrada({ aprobado_por: null }), /sin aprobar/],
      ['total-face', entrada({ aprobado_en: null }), /sin aprobar/],
      ['total-face', entrada({ aprobado_por: '[EJEMPLO] Nadie' }), /sin aprobar/],
      ['total-face', entrada({ aprobado_en: 'mañana' }), /no es una fecha/],
      ['total-face', entrada({ archivo: '../fuera.ogg' }), /sale de la carpeta/],
      ['total-face', entrada({ archivo: '/etc/passwd' }), /ruta absoluta/],
      ['total-face', entrada({ sha256: 'abc' }), /sha256/],
      ['total-face', entrada({ duracion_s: 600 }), /duracion_s/],
      ['total-face', entrada({ texto: 'La asesoría cuesta $300.000 esta semana.' }), /precio/],
      ['total-face', entrada({ texto: 'Te esperamos el sábado en el negocio.' }), /día/],
      ['total-face', entrada({ texto: 'Hola [NOMBRE], te cuento del Plan total.' }), /marca de dato/],
    ];
    for (const [tema, e, aviso] of casos) {
      const r = leerManifiesto({ version: 1, temas: { [tema]: e } }, carpeta);
      assert.equal(r.aprobados.length, 0, `${tema} ${JSON.stringify(e)}`);
      assert.match(r.avisos.join(' '), aviso);
    }
    assert.match(leerManifiesto([], carpeta).avisos[0]!, /version/);
    assert.match(leerManifiesto({ version: 1 }, carpeta).avisos[0]!, /temas/);
  });

  it('comprobarAudio: el archivo tiene que existir, ser OGG/Opus mono y tener el sha256 y la duración del manifiesto', async () => {
    const [aprobado] = leerManifiesto({ version: 1, temas: { 'total-face': entrada() } }, carpeta).aprobados as [AudioAprobado];
    assert.ok('datos' in (await comprobarAudio(aprobado)));
    assert.match(String((await comprobarAudio({ ...aprobado, ruta: join(carpeta, 'no-esta.ogg') }) as { motivo: string }).motivo), /no existe/);
    assert.match(String((await comprobarAudio({ ...aprobado, sha256: sha256De(OTRO_AUDIO) }) as { motivo: string }).motivo), /sha256/);
    const estereo = oggSintetico(30, 2);
    writeFileSync(join(carpeta, 'audios', 'estereo.ogg'), estereo);
    assert.match(String((await comprobarAudio({ ...aprobado, ruta: join(carpeta, 'audios', 'estereo.ogg'), sha256: sha256De(estereo) }) as { motivo: string }).motivo), /mono/);
    assert.match(String((await comprobarAudio({ ...aprobado, duracionS: 60 }) as { motivo: string }).motivo), /dura/);
  });
});

function configuracion(entorno: Record<string, string> = {}): Configuracion {
  return {
    voz: configuracionVoz({ AGENTE_VOZ: 'produccion', ELEVENLABS_API_KEY: 'clave-de-prueba', ELEVENLABS_VOICE_ID: 'voz-1', AGENTE_VOZ_CADA: '3', AGENTE_VOZ_PROBABILIDAD_AUDIO: '100', ...entorno }),
    audios: configuracionAudios(entorno),
  } as unknown as Configuracion;
}

describe('BibliotecaAudios', () => {
  it('apagada (por defecto): no lee el manifiesto y no tiene ningún tema', async () => {
    const b = new BibliotecaAudios(configuracion({ AGENTE_AUDIOS_MANIFIESTO: escribirManifiesto({ 'total-face': entrada() }) }));
    let lecturas = 0;
    b.leer = async () => {
      lecturas += 1;
      return Buffer.alloc(0);
    };
    await b.onModuleInit();
    assert.equal(b.encendida, false);
    assert.equal(lecturas, 0);
    assert.equal(b.tiene('total-face'), false);
    assert.equal(await b.audio('total-face'), null);
  });

  it('encendida: carga lo aprobado y comprobado; lo que falta o no cuadra se ignora y nunca se manda', async () => {
    const ruta = escribirManifiesto({
      'total-face': entrada(),
      asesoria: entrada({ archivo: 'audios/no-esta.ogg' }),
      'plan premium': entrada({ sha256: sha256De(OTRO_AUDIO) }),
      'plan avanzado': entrada({ aprobado_por: null }),
    });
    const b = new BibliotecaAudios(configuracion({ AGENTE_AUDIOS_BIBLIOTECA: 'encendido', AGENTE_AUDIOS_MANIFIESTO: ruta }));
    await b.onModuleInit();
    assert.deepEqual(b.temas(), ['total-face']);
    assert.ok((await b.audio('total-face'))?.equals(AUDIO));
    assert.equal(await b.audio('plan premium'), null);
    assert.equal(await b.audio('asesoria'), null);
  });

  it('un archivo cambiado después del arranque no sale y se retira de la biblioteca', async () => {
    const b = new BibliotecaAudios(configuracion({ AGENTE_AUDIOS_BIBLIOTECA: 'encendido', AGENTE_AUDIOS_MANIFIESTO: escribirManifiesto({ 'total-face': entrada() }) }));
    await b.onModuleInit();
    assert.ok(b.tiene('total-face'));
    writeFileSync(join(carpeta, 'audios', 'total-face.ogg'), OTRO_AUDIO);
    assert.equal(await b.audio('total-face'), null);
    assert.equal(b.tiene('total-face'), false);
  });

  it('un enlace simbólico que sale de la carpeta del manifiesto (archivo o carpeta intermedia) no se carga ni se manda', async () => {
    const fuera = mkdtempSync(join(tmpdir(), 'e-aud-fuera-'));
    try {
      writeFileSync(join(fuera, 'secreto.ogg'), AUDIO);
      symlinkSync(join(fuera, 'secreto.ogg'), join(carpeta, 'audios', 'enlace.ogg'));
      symlinkSync(fuera, join(carpeta, 'audios', 'dir-enlace'));
      writeFileSync(join(carpeta, 'audios', 'real.ogg'), AUDIO);
      symlinkSync(join(carpeta, 'audios', 'real.ogg'), join(carpeta, 'audios', 'enlace-dentro.ogg'));
      const ruta = escribirManifiesto({
        'total-face': entrada({ archivo: 'audios/enlace.ogg' }),
        'plan premium': entrada({ archivo: 'audios/dir-enlace/secreto.ogg' }),
        asesoria: entrada({ archivo: 'audios/enlace-dentro.ogg' }),
      });
      const b = new BibliotecaAudios(configuracion({ AGENTE_AUDIOS_BIBLIOTECA: 'encendido', AGENTE_AUDIOS_MANIFIESTO: ruta }));
      await b.onModuleInit();
      assert.deepEqual(b.temas(), ['asesoria'], 'un enlace que se queda dentro de la carpeta sí vale');
      assert.equal(await b.audio('total-face'), null);
      assert.equal(await b.audio('plan premium'), null);
      const [aprobado] = leerManifiesto({ version: 1, temas: { 'total-face': entrada({ archivo: 'audios/enlace.ogg' }) } }, carpeta).aprobados as [AudioAprobado];
      assert.match(String((await comprobarAudio(aprobado) as { motivo: string }).motivo), /sale de la carpeta del manifiesto \(enlace simbólico\)/);
      // Un audio que se cambia por un enlace después del arranque tampoco sale.
      const b2 = new BibliotecaAudios(configuracion({ AGENTE_AUDIOS_BIBLIOTECA: 'encendido', AGENTE_AUDIOS_MANIFIESTO: escribirManifiesto({ 'total-face': entrada() }) }));
      await b2.onModuleInit();
      assert.ok(b2.tiene('total-face'));
      rmSync(join(carpeta, 'audios', 'total-face.ogg'));
      symlinkSync(join(fuera, 'secreto.ogg'), join(carpeta, 'audios', 'total-face.ogg'));
      assert.equal(await b2.audio('total-face'), null);
    } finally {
      rmSync(fuera, { recursive: true, force: true });
    }
  });

  it('encendida con un manifiesto ilegible o que no existe: vacía, sin lanzar (sin manifiesto ya no arranca)', async () => {
    const sin = new BibliotecaAudios(configuracion({ AGENTE_AUDIOS_BIBLIOTECA: 'encendido', AGENTE_AUDIOS_MANIFIESTO: join(carpeta, 'no-existe.json') }));
    await sin.onModuleInit();
    assert.deepEqual(sin.temas(), []);
    const roto = join(carpeta, 'roto.json');
    writeFileSync(roto, '{no es json');
    const b = new BibliotecaAudios(configuracion({ AGENTE_AUDIOS_BIBLIOTECA: 'encendido', AGENTE_AUDIOS_MANIFIESTO: roto }));
    await b.onModuleInit();
    assert.deepEqual(b.temas(), []);
  });
});

// ───────────────────────── el audio del turno (Voz.notaDelTurno) ─────────────────────────

describe('el audio de cada turno (Voz.notaDelTurno)', () => {
  let base: Awaited<ReturnType<typeof basePGlite>>;
  let mensaje = 900;
  before(async () => {
    base = await basePGlite();
  });
  after(async () => {
    await base.pg.close();
  });

  async function conversacion(id: string, cambios: { consentimiento?: string } = {}) {
    await base.db.query(`INSERT INTO conversaciones (chatwoot_conversacion_id, consentimiento, identificada) VALUES ($1, $2, true)`, [
      id,
      cambios.consentimiento ?? 'aceptado',
    ]);
  }

  /** Un turno `decidido` (el que se está enviando). */
  async function turno(conversacionId: string): Promise<string> {
    const id = randomUUID();
    mensaje += 1;
    await base.db.query(`INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado, flags) VALUES ($1, $2, $3, 'decidido', '[]'::jsonb)`, [id, mensaje, conversacionId]);
    return id;
  }

  /** Lo que hace CasosTurno después de enviar: el turno queda enviado, y con `voz_enviada` si el audio salió. */
  async function enviado(turnoId: string, audio: Buffer | null) {
    mensaje += 1;
    await base.db.query(`UPDATE turnos SET estado = 'enviado', respuesta_chatwoot_id = $2, flags = flags || $3::jsonb WHERE id = $1`, [
      turnoId,
      mensaje,
      JSON.stringify(audio ? [PASO_VOZ_ENVIADA] : []),
    ]);
  }

  const flagsDe = async (turnoId: string) => ((await base.db.query(`SELECT flags FROM turnos WHERE id = $1`, [turnoId])).rows[0] as { flags: string[] }).flags;

  /** Las sentencias de cada transacción de la reserva, en orden (PGlite no intercala transacciones: se mira el candado). */
  const transacciones: string[][] = [];
  async function montar(entorno: Record<string, string>) {
    transacciones.length = 0;
    await base.db.query('DELETE FROM turnos');
    await base.db.query('DELETE FROM conversaciones');
    const c = configuracion({ AGENTE_AUDIOS_MANIFIESTO: escribirManifiesto({ 'total-face': entrada() }), ...entorno });
    const biblioteca = new BibliotecaAudios(c);
    await biblioteca.onModuleInit();
    const redis = redisEnMemoria();
    const historial = new MemoriaHistorial(redis, { warn: () => undefined }) as unknown as Historial;
    let lecturasHistorial = 0;
    const leer = historial.leer.bind(historial);
    historial.leer = async (id: string) => {
      lecturasHistorial += 1;
      return leer(id);
    };
    const espia = {
      ...base.db,
      transaccion: <T>(trabajo: (cliente: { query: typeof base.db.query }) => Promise<T>) =>
        base.db.transaccion((cliente) => {
          const sentencias: string[] = [];
          transacciones.push(sentencias);
          return trabajo({ query: (sql: string, params?: unknown[]) => (sentencias.push(sql.replace(/\s+/g, ' ').trim()), cliente.query(sql, params)) });
        }),
    };
    const voz = new Voz(espia as unknown as BaseDatos, c, historial, biblioteca);
    const tts: string[] = [];
    voz.sintetizar = async (texto: string) => {
      tts.push(texto);
      return Buffer.from('OggS-voz-sintetica');
    };
    return { voz, biblioteca, historial, tts, lecturas: () => lecturasHistorial };
  }

  const datos = (conversacionId: string, turnoId: string, respuesta: string, voz: string | null, cambios: Partial<DatosNotaDelTurno> = {}): DatosNotaDelTurno => ({
    conversacionId,
    turnoId,
    respuesta,
    voz,
    motivo: 'informacion_general',
    // D-A1 (EVAL-REV): el turno responde a una nota de voz del cliente (sin ella, ningún audio).
    flags: [FLAG_NOTA_DE_VOZ],
    ...cambios,
  });

  it('biblioteca encendida: la respuesta que explica el tema lleva ESE audio (aunque no le toque voz), y no la voz sintética', async () => {
    const { voz, tts } = await montar({ AGENTE_AUDIOS_BIBLIOTECA: 'encendido' });
    await conversacion('501');
    const t = await turno('501');
    const audio = await voz.notaDelTurno(datos('501', t, PLAN_TOTAL, 'texto para la voz sintética'));
    assert.ok(audio?.equals(AUDIO), 'el audio aprobado, byte a byte');
    assert.deepEqual(tts, [], 'un solo audio en el turno: sin voz sintética');
    assert.ok((await flagsDe(t)).includes(`${PREFIJO_AUDIO_BIBLIOTECA}total-face`));
  });

  it('como mucho una vez por tema y conversación; en otra conversación, otra vez', async () => {
    const { voz } = await montar({ AGENTE_AUDIOS_BIBLIOTECA: 'encendido' });
    await conversacion('502');
    await conversacion('503');
    const t1 = await turno('502');
    const a1 = await voz.notaDelTurno(datos('502', t1, PLAN_TOTAL, null));
    assert.ok(a1?.equals(AUDIO));
    await enviado(t1, a1);
    const t2 = await turno('502');
    assert.equal(await voz.notaDelTurno(datos('502', t2, TOTALFACE_OTRA, null)), null, 'el mismo tema no se repite');
    const t3 = await turno('503');
    assert.ok((await voz.notaDelTurno(datos('503', t3, PLAN_TOTAL, null)))?.equals(AUDIO));
  });

  it('dos turnos a la vez de la misma conversación: el audio sale en uno solo', async () => {
    const { voz } = await montar({ AGENTE_AUDIOS_BIBLIOTECA: 'encendido' });
    await conversacion('504');
    const [t1, t2] = [await turno('504'), await turno('504')];
    const r = await Promise.all([voz.notaDelTurno(datos('504', t1, PLAN_TOTAL, null)), voz.notaDelTurno(datos('504', t2, PLAN_TOTAL, null))]);
    assert.equal(r.filter((a) => a?.equals(AUDIO)).length, 1);
    // PGlite serializa las transacciones, así que se exige además el candado por conversación ANTES del
    // UPDATE en cada reserva (en PostgreSQL, con READ COMMITTED, sin él los dos UPDATE pasarían el NOT EXISTS).
    assert.equal(transacciones.length, 2);
    for (const sentencias of transacciones) {
      const candado = sentencias.findIndex((q) => /pg_advisory_xact_lock/.test(q));
      const reserva = sentencias.findIndex((q) => /^UPDATE turnos SET flags/.test(q) && /NOT EXISTS/.test(q));
      assert.ok(candado >= 0 && reserva > candado, JSON.stringify(sentencias));
    }
  });

  it('si el sha256 no cuadra, el audio no sale: la voz sintética si le tocaba, o nada', async () => {
    const { voz, tts, biblioteca } = await montar({ AGENTE_AUDIOS_BIBLIOTECA: 'encendido' });
    assert.ok(biblioteca.tiene('total-face'));
    writeFileSync(join(carpeta, 'audios', 'total-face.ogg'), OTRO_AUDIO);
    await conversacion('505');
    const t = await turno('505');
    const audio = await voz.notaDelTurno(datos('505', t, PLAN_TOTAL, 'texto para la voz sintética'));
    assert.ok(audio?.equals(Buffer.from('OggS-voz-sintetica')));
    assert.deepEqual(tts, ['texto para la voz sintética']);
    assert.ok(!(await flagsDe(t)).some((f) => f.startsWith(PREFIJO_AUDIO_BIBLIOTECA)));
    const t2 = await turno('505');
    assert.equal(await voz.notaDelTurno(datos('505', t2, PLAN_TOTAL, null)), null);
  });

  it('con la biblioteca apagada se comporta como hoy: sin voz en el turno, nada (ni lee el historial, solo la huella); con voz, la sintética', async () => {
    const { voz, tts, lecturas } = await montar({});
    await conversacion('506');
    const t = await turno('506');
    assert.equal(await voz.notaDelTurno(datos('506', t, PLAN_TOTAL, null)), null);
    assert.equal(lecturas(), 0, 'sin voz en el turno ni biblioteca no se lee el historial');
    assert.deepEqual(await flagsDe(t), [flagDeExplicacion(PLAN_TOTAL)], 'solo la huella de lo explicado');
    const audio = await voz.notaDelTurno(datos('506', t, PLAN_TOTAL, 'texto para la voz sintética'));
    assert.ok(audio?.equals(Buffer.from('OggS-voz-sintetica')));
    assert.deepEqual(tts, ['texto para la voz sintética']);
    assert.deepEqual(await flagsDe(t), [flagDeExplicacion(PLAN_TOTAL)], 'la huella no se duplica');
  });

  it('con la voz y la biblioteca apagadas: nada de nada (ni base, ni historial, ni huella)', async () => {
    const { voz, tts, lecturas } = await montar({ AGENTE_VOZ: 'apagado' });
    await conversacion('512');
    const t = await turno('512');
    assert.equal(voz.activa, false);
    assert.equal(await voz.notaDelTurno(datos('512', t, PLAN_TOTAL, null)), null);
    assert.equal(lecturas(), 0);
    assert.deepEqual(tts, []);
    assert.deepEqual(await flagsDe(t), []);
  });

  it('la respuesta del MOTOR repetida (no entra en el historial del modelo) lleva una sola nota de voz', async () => {
    const { voz, tts, lecturas } = await montar({ AGENTE_VOZ_CADA: '1' });
    await conversacion('513');
    const t1 = await turno('513');
    const a1 = await voz.notaDelTurno(datos('513', t1, TEXTO_INFORMACION_NEGOCIO, 'voz de la dirección'));
    assert.ok(a1?.equals(Buffer.from('OggS-voz-sintetica')));
    await enviado(t1, a1);
    const t2 = await turno('513');
    assert.equal(await voz.notaDelTurno(datos('513', t2, `Con gusto te cuento.\n${TEXTO_INFORMACION_NEGOCIO}`, 'voz de la dirección')), null);
    assert.deepEqual(tts, ['voz de la dirección'], 'una sola nota de voz');
    assert.ok((await flagsDe(t2)).includes(FLAG_VOZ_REPITE));
    assert.ok(lecturas() >= 1, 'el historial del modelo se mira, pero está vacío: lo que cuenta son las huellas');
  });

  it('si el historial (Redis volátil) no responde, se decide sin esperarlo, con las huellas de la base', { timeout: 5_000 }, async () => {
    const { voz, historial, tts } = await montar({ AGENTE_VOZ_CADA: '1' });
    voz.plazoHistorialMs = 20;
    historial.leer = () => new Promise(() => undefined);
    await conversacion('514');
    const t1 = await turno('514');
    await enviado(t1, await voz.notaDelTurno(datos('514', t1, TEXTO_INFORMACION_NEGOCIO, 'voz')));
    const t2 = await turno('514');
    assert.equal(await voz.notaDelTurno(datos('514', t2, TEXTO_INFORMACION_NEGOCIO, 'voz')), null);
    assert.deepEqual(tts, ['voz']);
  });

  it('nunca un audio que repite un texto ya enviado en la conversación (ni el de la biblioteca ni la voz sintética)', async () => {
    const { voz, tts, historial } = await montar({ AGENTE_AUDIOS_BIBLIOTECA: 'encendido' });
    await conversacion('507');
    await (historial as unknown as MemoriaHistorial).anotar('507', '1', [
      { rol: 'user', texto: 'info del plan total' },
      { rol: 'assistant', texto: `Claro, [NOMBRE] 🌸 ${PLAN_TOTAL}` },
    ]);
    const t = await turno('507');
    assert.equal(await voz.notaDelTurno(datos('507', t, PLAN_TOTAL, 'texto para la voz sintética')), null);
    assert.deepEqual(tts, []);
    assert.ok((await flagsDe(t)).includes(FLAG_VOZ_REPITE));
  });

  it('la cuenta sigue siendo el tope: tras un audio de la biblioteca, la voz sintética espera AGENTE_VOZ_CADA respuestas', async () => {
    const { voz, tts } = await montar({ AGENTE_AUDIOS_BIBLIOTECA: 'encendido' });
    await conversacion('511');
    const t1 = await turno('511');
    const a1 = await voz.notaDelTurno(datos('511', t1, PLAN_TOTAL, null));
    await enviado(t1, a1);
    const t2 = await turno('511');
    assert.equal(await voz.notaDelTurno(datos('511', t2, ASESORIA, 'voz de la asesoría')), null);
    assert.ok((await flagsDe(t2)).includes(FLAG_VOZ_TOPE));
    await enviado(t2, null);
    const t3 = await turno('511');
    await enviado(t3, null);
    const t4 = await turno('511');
    // otra explicación (la de la asesoría ya salió, en texto, en la 2.ª: repetirla no llevaría audio).
    assert.ok((await voz.notaDelTurno(datos('511', t4, MANCHAS, 'voz de las manchas')))?.equals(Buffer.from('OggS-voz-sintetica')));
    assert.deepEqual(tts, ['voz de las manchas']);
  });

  it('el punto de llamada (notaDeVozDelTurno): con un doble que solo sabe sintetizar, la voz sintética como antes', async () => {
    const llamadas: string[] = [];
    const doble = { sintetizar: async (t: string) => (llamadas.push(t), Buffer.from('OggS-doble')) };
    assert.ok((await notaDeVozDelTurno(doble, datos('1', 'x', PLAN_TOTAL, 'voz')))?.equals(Buffer.from('OggS-doble')));
    assert.equal(await notaDeVozDelTurno(doble, datos('1', 'x', PLAN_TOTAL, null)), null);
    assert.deepEqual(llamadas, ['voz']);
    // Con una Voz de verdad (sabe notaDelTurno), el punto de llamada la usa: la biblioteca y la regla de no repetir.
    const recibidos: DatosNotaDelTurno[] = [];
    const conNota = { ...doble, notaDelTurno: async (d: DatosNotaDelTurno) => (recibidos.push(d), Buffer.from('OggS-biblioteca')) };
    assert.ok((await notaDeVozDelTurno(conNota, datos('1', 'x', PLAN_TOTAL, null)))?.equals(Buffer.from('OggS-biblioteca')));
    assert.equal(recibidos.length, 1);
    assert.deepEqual(llamadas, ['voz'], 'sin pasar por la voz sintética');
    assert.equal(PASO_VOZ_ENVIADA_TURNO, PASO_VOZ_ENVIADA, 'el mismo paso que anota CasosTurno');
    assert.ok((Reflect.getMetadata('providers', AppModule) as unknown[]).includes(BibliotecaAudios), 'AppModule registra la biblioteca');
  });
});
