import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import type { ContextoAgente } from '../src/comun/contratos';
import type { Conocimiento } from '../src/conocimiento/conocimiento';
import { AgenteLlm } from '../src/llm/agente-llm';
import type { PuertoModelo } from '../src/llm/cliente';
import { MemoriaHistorial, type Historial } from '../src/llm/historial';
import type { BaseDatos } from '../src/nucleo/base-datos';
import type { Colas } from '../src/nucleo/colas';
import { configuracionVoz, type Configuracion } from '../src/nucleo/configuracion';
import { CasosTurno, PASO_VOZ_ENVIADA, type TrabajoTurno } from '../src/turnos/casos-turno';
import type { PuertoChatwoot, PuertoCrm } from '../src/turnos/puertos';
import { MemoriaRafaga } from '../src/turnos/rafaga';
import { BibliotecaAudios, sha256De } from '../src/voz/biblioteca';
import { configuracionAudios } from '../src/voz/configuracion-audios';
import { FLAG_VOZ_REPITE, PREFIJO_AUDIO_BIBLIOTECA, Voz } from '../src/voz/elevenlabs';
import { basePGlite, CHATWOOT_DEL_BOT, redisEnMemoria, redisRafagaEnMemoria, ecoDeLaGuia } from './apoyo';

/**
 * INTEGRACIÓN (solo con el cambio del punto de llamada de casos-turno.ts: casos-turno-e-aud.patch).
 * Un turno de punta a punta con CasosTurno: el audio aprobado de la biblioteca sale como nota de voz cuando la
 * respuesta explica su tema, una vez por conversación; no sale si repite un texto ya enviado ni si el sha256 no
 * cuadra; apagada, como hoy. Frases y audio sintéticos; PGlite; Chatwoot, CRM y modelo, dobles.
 */
Logger.overrideLogger(false);

function paginaOgg(granulo: bigint, tipo: number, carga: Buffer): Buffer {
  const c = Buffer.alloc(27);
  c.write('OggS', 0, 'latin1');
  c[5] = tipo;
  c.writeBigInt64LE(granulo, 6);
  c[26] = 1;
  return Buffer.concat([c, Buffer.from([carga.length]), carga]);
}
function oggSintetico(segundos: number, semilla = 7): Buffer {
  const h = Buffer.alloc(19);
  h.write('OpusHead', 0, 'latin1');
  h[8] = 1;
  h[9] = 1;
  h.writeUInt32LE(48_000, 12);
  return Buffer.concat([paginaOgg(0n, 2, h), paginaOgg(0n, 0, Buffer.from('OpusTags\0\0\0\0\0\0\0\0', 'latin1')), paginaOgg(BigInt(segundos * 48_000), 4, Buffer.alloc(60, semilla))]);
}

const AUDIO = oggSintetico(30);
const PLAN_TOTAL =
  'El Plan total es un conjunto de servicios de plan integral que mejora líneas de expresión, demoras y luminosidad. ' +
  'Se trabaja con plan base, complementos y plan premium según lo que necesites, y lo define el profesional en tu asesoría.';
const TOTALFACE_OTRA =
  'Te cuento un poco más: el Plan total combina varias técnicas para armonizar el rostro, con resultados naturales y progresivos. El profesional arma el plan en la asesoría según tu piel.';

let carpeta: string;
let base: Awaited<ReturnType<typeof basePGlite>>;
before(async () => {
  carpeta = mkdtempSync(join(tmpdir(), 'e-aud-int-'));
  base = await basePGlite();
});
after(async () => {
  rmSync(carpeta, { recursive: true, force: true });
  await base.pg.close();
});

function contexto(): ContextoAgente {
  return {
    cuentaId: 'c1',
    persona: { tipo: 'lead', id: '00000000-0000-0000-0000-00000000e0d0', nombre: 'Persona Prueba', nueva: false },
    recurrente: false,
    ajustes: { tono: 'calido', costoAsesoriaCop: 300_000, textoIdentificacion: '' },
    servicios: [],
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
  };
}

async function montar(entorno: Record<string, string>, respuestas: string[], llm: 'produccion' | 'apagado' = 'produccion') {
  await base.db.query('DELETE FROM turnos');
  await base.db.query('DELETE FROM conversaciones');
  mkdirSync(join(carpeta, 'audios'), { recursive: true });
  writeFileSync(join(carpeta, 'audios', 'total-face.ogg'), AUDIO);
  const manifiesto = join(carpeta, 'manifiesto.json');
  writeFileSync(
    manifiesto,
    JSON.stringify({ version: 1, temas: { 'total-face': { archivo: 'audios/total-face.ogg', sha256: sha256De(AUDIO), duracion_s: 30, texto: 'Audio sintético de prueba sobre el Plan total.', aprobado_por: 'Prueba automática', aprobado_en: '2026-10-26T10:00:00-05:00' } } }),
  );
  const configuracion = {
    crm: { panelUrl: null },
    chatwoot: { equipoEscaladoId: null, usuariosTecnicos: [], tokenLectura: null },
    llm: { modo: llm, inboxesPrueba: [], url: 'http://x', clave: 'sk', modelo: 'agente', tokensDia: 1_000_000, turnosConversacion: 50 },
    voz: configuracionVoz({ AGENTE_VOZ: 'produccion', ELEVENLABS_API_KEY: 'k', ELEVENLABS_VOICE_ID: 'v', AGENTE_VOZ_CADA: entorno['AGENTE_VOZ_CADA'] ?? '3', AGENTE_VOZ_PROBABILIDAD_AUDIO: '100' }),
    audios: configuracionAudios({ AGENTE_AUDIOS_MANIFIESTO: manifiesto, ...entorno }),
  } as unknown as Configuracion;
  const db = base.db as unknown as BaseDatos;
  const notas: { conversacion: string; audio: Buffer }[] = [];
  const textos: { conversacion: string; texto: string }[] = [];
  let n = 70_000;
  const chatwoot: PuertoChatwoot = {
    ...CHATWOOT_DEL_BOT,
    async enviar(conversacion, texto) {
      textos.push({ conversacion, texto });
      return String((n += 1));
    },
    async enviarNotaDeVoz(conversacion, audio) {
      notas.push({ conversacion, audio: Buffer.from(audio) });
      return String((n += 1));
    },
    async nota() {},
    async abrir() {},
    async asignarEquipo() {},
    async sumarEtiquetas() {},
    async atributos() {},
  } as PuertoChatwoot;
  const crm: PuertoCrm = {
    contexto: async () => contexto(),
    pausa: async () => contexto().pausa,
    registrarConsentimiento: async () => undefined,
    marcarReferente: async () => undefined,
    registrarPrimeraRespuesta: async () => undefined,
  };
  let i = 0;
  const modelo: PuertoModelo = {
    async completar(m) {
      return { mensaje: { role: 'assistant', content: respuestas[Math.min(i++, respuestas.length - 1)] || ecoDeLaGuia(m) }, tokensEntrada: 10, tokensSalida: 10 };
    },
  };
  const historial = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined }) as unknown as Historial;
  const agente = new AgenteLlm(db, configuracion, { buscar: async () => [] } as unknown as Conocimiento, historial, modelo);
  const biblioteca = new BibliotecaAudios(configuracion);
  await biblioteca.onModuleInit();
  const voz = new Voz(db, configuracion, historial, biblioteca);
  const tts: string[] = [];
  voz.sintetizar = async (t: string) => (tts.push(t), Buffer.from('OggS-sintetica'));
  const rafaga = new MemoriaRafaga(redisRafagaEnMemoria().cliente, { warn: () => undefined });
  const casos = new CasosTurno(db, { registrar: () => undefined, encolar: async () => undefined } as unknown as Colas, configuracion, chatwoot, crm, agente, rafaga as never, voz);
  casos.recomprobacionVitalMs = 0;
  return { casos, notas, textos, tts, chatwoot };
}

let mensaje = 990_000;
async function conversacion(id: string) {
  await base.db.query(`INSERT INTO conversaciones (chatwoot_conversacion_id, consentimiento, identificada) VALUES ($1, 'aceptado', true) ON CONFLICT DO NOTHING`, [id]);
}
const trabajo = (conversacionId: string, texto: string, cambios: Partial<TrabajoTurno> = {}): TrabajoTurno => ({
  mensajeId: String((mensaje += 1)), conversacionId, texto, estadoChatwoot: 'pending', telefono: '+570000000000', contactoId: '7', nombre: 'Persona Prueba', inboxId: '3', creadoEn: new Date().toISOString(),
  ...cambios,
});
/** D-A1 (EVAL-REV): una nota de voz del cliente ya transcrita; sin ella (o sin pedirlo), ningún audio. */
const deVoz = (conversacionId: string, texto: string): TrabajoTurno => trabajo(conversacionId, texto, { transcrito: true });
const flags = async (mensajeId: string) => ((await base.db.query(`SELECT flags FROM turnos WHERE chatwoot_mensaje_id = $1`, [mensajeId])).rows[0] as { flags: string[] }).flags;

describe('integración con CasosTurno (con el punto de llamada cambiado)', () => {
  it('biblioteca encendida: el audio aprobado sale tras el texto que explica su tema; no se repite; otra conversación lo recibe', async () => {
    const { casos, notas, textos, tts } = await montar({ AGENTE_AUDIOS_BIBLIOTECA: 'encendido' }, [PLAN_TOTAL, TOTALFACE_OTRA, PLAN_TOTAL, PLAN_TOTAL]);
    await conversacion('801');
    await conversacion('802');
    const t1 = deVoz('801', 'quiero info del plan total');
    assert.equal((await casos.procesar(t1)).estado, 'enviado');
    assert.equal(notas.length, 1, 'la 1.ª respuesta (sin voz sintética por la cuenta) lleva el audio aprobado');
    assert.ok(notas[0]!.audio.equals(AUDIO));
    // pasaba aquí por accidente: `textoParaVoz` se comía «conjunto de servicios» y la frase salía
    // por escrito. arregló la voz, y el texto ya no salía: la comparación era con la voz sintética, que no se envía. El
    // aprobado explica el tema, no dice la respuesta: la respuesta sale entera por escrito y el audio detrás (rama
    // no-repetir-verde, `esAudioDeBiblioteca`).
    assert.equal(textos.length, 1, 'con el audio aprobado, la respuesta entera por escrito');
    assert.match(textos[0]?.texto ?? '', /El Plan total es un conjunto de servicios[\s\S]*lo define el profesional en tu asesoría/);
    assert.ok((await flags(t1.mensajeId)).includes(`${PREFIJO_AUDIO_BIBLIOTECA}total-face`));
    assert.ok((await flags(t1.mensajeId)).includes(PASO_VOZ_ENVIADA));
    const t2 = deVoz('801', 'y cuánto dura?');
    assert.equal((await casos.procesar(t2)).estado, 'enviado');
    assert.equal(notas.length, 1, 'el mismo tema no se repite en la conversación');
    const t3 = deVoz('801', 'otra vez, qué es el plan total?');
    assert.equal((await casos.procesar(t3)).estado, 'enviado');
    assert.equal(notas.length, 1, 'la 3.ª repite un texto ya enviado: ni audio aprobado ni voz sintética');
    assert.deepEqual(tts, []);
    assert.ok((await flags(t3.mensajeId)).includes(FLAG_VOZ_REPITE));
    const t4 = deVoz('802', 'info del plan total');
    assert.equal((await casos.procesar(t4)).estado, 'enviado');
    assert.equal(notas.length, 2);
    assert.equal(notas[1]!.conversacion, '802');
    assert.ok(notas[1]!.audio.equals(AUDIO));
  });

  it('si el sha256 no cuadra, el audio no se manda', async () => {
    const { casos, notas } = await montar({ AGENTE_AUDIOS_BIBLIOTECA: 'encendido' }, [PLAN_TOTAL]);
    writeFileSync(join(carpeta, 'audios', 'total-face.ogg'), oggSintetico(30, 9));
    await conversacion('803');
    assert.equal((await casos.procesar(trabajo('803', 'info del plan total'))).estado, 'enviado');
    assert.deepEqual(notas, []);
  });

  it('con la biblioteca apagada: a lo escrito, sin audio; la voz sintética en la 3.ª, una nota de voz que explica algo (D-A1)', async () => {
    const { casos, notas, tts } = await montar({}, [PLAN_TOTAL, TOTALFACE_OTRA, 'El plan avanzado retira la grasa bajo el mentón con microcánulas por incisiones pequeñas; la recuperación es corta y el profesional define en la asesoría si eres candidata.']);
    await conversacion('804');
    for (const t of [trabajo('804', 'info del plan total'), trabajo('804', 'cuánto dura?'), deVoz('804', 'y el plan avanzado?')]) assert.equal((await casos.procesar(t)).estado, 'enviado');
    assert.equal(notas.length, 1);
    assert.ok(notas[0]!.audio.equals(Buffer.from('OggS-sintetica')));
    assert.equal(tts.length, 1);
    assert.match(tts[0]!, /plan avanzado/i);
  });

  it('biblioteca encendida y un turno que pasa a personas: ni el audio aprobado ni la voz (el punto de llamada exige !escalar)', async () => {
    const { casos, notas, textos } = await montar({ AGENTE_AUDIOS_BIBLIOTECA: 'encendido' }, [PLAN_TOTAL]);
    await conversacion('806');
    // Un turno ya decidido que pasa a personas con una respuesta que explica el Plan total (lo retoma un reintento).
    const t = trabajo('806', 'info del plan total y quiero hablar con alguien');
    await base.db.query(
      `INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado, motivo, escalar, respuesta_pendiente, flags)
       VALUES (gen_random_uuid(), $1, '806', 'decidido', 'pide_humano', true, $2, '[]'::jsonb)`,
      [t.mensajeId, PLAN_TOTAL],
    );
    const r = await casos.procesar(t);
    assert.equal(r.estado, 'escalado');
    assert.match(textos[0]?.texto ?? '', /Plan total/, 'la respuesta sale');
    assert.deepEqual(notas, [], 'sin audio al pasar a personas');
    assert.ok(!(await flags(t.mensajeId)).some((f) => f.startsWith(PREFIJO_AUDIO_BIBLIOTECA)));
  });
});
