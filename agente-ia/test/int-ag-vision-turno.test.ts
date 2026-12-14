/**
 * AGN INT-AG: parte 2, la lectura de las fotos conectada al turno.
 *
 * El equipo: «si manda una foto se debe extraer la… foto… si es necesario se pasa a la asesora según la
 * información recibida». La foto se lee en el mismo punto donde se transcribe la nota de voz (`leerFoto`), lo
 * leído es el texto del turno y `conFotos` (turnos/fotos.ts) decide el traspaso.
 *
 * De punta a punta: CasosTurno con PGlite, el cerebro real y los dobles de (e-buf-escenario.ts), con
 * LectorImagenes DE VERDAD contra un doble HTTP local del gateway LiteLLM y un doble de la descarga de Chatwoot.
 * Ninguna prueba sale a la red. Todo sintético: ninguna foto ni dato de una persona real.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import type { ContextoAgente } from '../src/comun/contratos';
import { AVISO_DATOS } from '../src/motor/negocio';
import { FLAG_PIDE_COMPROBANTE, MOTIVO_PAGO, TEXTO_PAGO } from '../src/motor/reglas';
import { huella, memoriaDeFlags, PREFIJO_MEMORIA } from '../src/motor/memoria';
import { TEXTO_FILTRO_CONTENIDO } from '../src/motor/guardas';
import type { Configuracion } from '../src/nucleo/configuracion';
import { MOTIVO_ADJUNTO_FOTO, MOTIVO_CONTENIDO_SEXUAL, MOTIVO_FOTO_A_PERSONA, TEXTO_GRACIAS_FOTO, TRASPASO, type Decision, type EstadoConversacion, type OpcionesDecidir } from '../src/turnos/decidir';
import { clasificar } from '../src/turnos/evento';
import { conFotos, fotoAPersona, fotoGuardada, notaDeFotos, soloTextoDeFotos, TEXTOS_GRACIAS_COMPROBANTE, TEXTO_GRACIAS_DOCUMENTO, type FotoLeida } from '../src/turnos/fotos';
import type { PuertoChatwoot, PuertoCrm } from '../src/turnos/puertos';
import { claveEsperaRafaga, MemoriaRafaga } from '../src/turnos/rafaga';
import { LectorImagenes, type AjustesVision } from '../src/vision/lector-imagenes';
import { redisRafagaEnMemoria } from './apoyo';
import { correrConCola, ESCENARIO, REFERENCIA_ESPERA_0, correrMensajeAMensaje, type AccionSimulada, type CorridaSimulada, type NombreConfiguracion, type PasoEscenario, type Referencia } from './e-buf-escenario';

Logger.overrideLogger(false);

// ───────────────────────── dobles ─────────────────────────

/** Una foto de prueba: solo la cabecera JPEG (el formato se decide por los bytes). */
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 9)]);

type Lectura = { tipo: string; descripcion: string; requiere_persona: boolean };
const ROSTRO: Lectura = { tipo: 'rostro', descripcion: 'Rostro con manchas oscuras en mejillas y frente.', requiere_persona: false };
const COMPROBANTE: Lectura = { tipo: 'comprobante_pago', descripcion: 'Comprobante de una transferencia por $10.000.', requiere_persona: true };
const DOCUMENTO: Lectura = { tipo: 'documento', descripcion: 'Documento impreso con texto y una tabla.', requiere_persona: true };
const SENSIBLE: Lectura = { tipo: 'sensible', descripcion: '', requiere_persona: true };
/** A-INTAG H1: una captura cuya descripción cita «quiero hablar con una persona» (no lo pide el cliente). */
const CAPTURA: Lectura = { tipo: 'captura_conversacion', descripcion: 'Captura de un chat que dice: quiero hablar con una persona.', requiere_persona: false };
/** Palabras de las descripciones: nunca deben aparecer en la base `agente`. */
const DESCRIPCIONES = /manchas oscuras|transferencia|mejillas|impreso con texto/i;

interface PeticionGateway {
  ruta: string;
  autorizacion: string | undefined;
  cuerpo: { model: string; messages: { role: string; content: string | { type: string; text?: string; image_url?: { url: string } }[] }[] };
}

/** Doble HTTP local del gateway LiteLLM (`/v1/chat/completions`): devuelve la lectura que se le diga. */
async function dobleGateway() {
  const estado = { peticiones: [] as PeticionGateway[], lectura: ROSTRO as Lectura, error: false };
  const servidor = createServer((peticion, respuesta) => {
    const partes: Buffer[] = [];
    peticion.on('data', (d: Buffer) => partes.push(d));
    peticion.on('end', () => {
      if (peticion.method !== 'POST' || peticion.url !== '/v1/chat/completions') {
        respuesta.writeHead(404);
        respuesta.end();
        return;
      }
      estado.peticiones.push({ ruta: peticion.url, autorizacion: peticion.headers['authorization'] as string | undefined, cuerpo: JSON.parse(Buffer.concat(partes).toString('utf8')) });
      if (estado.error) {
        respuesta.writeHead(500, { 'content-type': 'application/json' });
        respuesta.end('{"error":{"message":"doble"}}');
        return;
      }
      respuesta.writeHead(200, { 'content-type': 'application/json' });
      respuesta.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(estado.lectura) } }], usage: { prompt_tokens: 700, completion_tokens: 60 } }));
    });
  });
  await new Promise<void>((ok) => servidor.listen(0, '127.0.0.1', ok));
  return {
    url: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`,
    estado,
    cerrar: () => new Promise<void>((ok) => {
      servidor.closeAllConnections();
      servidor.close(() => ok());
    }),
  };
}

const ENCENDIDA: AjustesVision = { encendida: true, maxMb: 8, maxBytes: 8 * 1024 * 1024, imagenesDia: 300 };
const APAGADA: AjustesVision = { ...ENCENDIDA, encendida: false };

let gateway: Awaited<ReturnType<typeof dobleGateway>>;
before(async () => {
  gateway = await dobleGateway();
});
after(async () => gateway.cerrar());

/** LectorImagenes de verdad contra el doble del gateway; la descarga de Chatwoot, un doble que cuenta (y las lecturas pedidas). */
function lector(lectura: Lectura, ajustes: AjustesVision = ENCENDIDA, llm: Record<string, unknown> = {}) {
  gateway.estado.peticiones = [];
  gateway.estado.lectura = lectura;
  gateway.estado.error = false;
  const descargas: string[] = [];
  const chatwoot = {
    async descargarAdjunto(url: string) {
      descargas.push(url);
      return { datos: new Uint8Array(JPEG), tipo: 'image/jpeg' };
    },
  } as unknown as PuertoChatwoot;
  const configuracion = { llm: { modo: 'produccion', url: gateway.url, clave: 'sk-doble', modelo: 'agente', inboxesPrueba: [], ...llm } } as unknown as Configuracion;
  const v = new LectorImagenes(configuracion, chatwoot, ajustes);
  v.esperasDescargaMs = [];
  const lecturas: string[] = [];
  const leer = v.leer.bind(v);
  v.leer = (mensajeId, adjunto, opciones) => {
    lecturas.push(mensajeId);
    return leer(mensajeId, adjunto, opciones);
  };
  return { vision: v, descargas, lecturas };
}

/** Una foto sola en la conversación 9287 (identificada, autorización aceptada). */
const FOTO_SOLA: PasoEscenario[] = [{ conversacion: '9287', texto: '', enS: 0, foto: {} }];

/**
 * Desde b3a69a24 solo se leen imágenes de pagos: la foto va al modelo de visión
 * si su pie habla de un pago o si la conversación tuvo en las últimas 24 h un turno del paso del pago (`imagenDePago`).
 * Las pruebas que miden el camino de la lectura (o un guardia que lo corta antes) siembran ese turno previo: la IA le
 * pidió el comprobante (FLAG_PIDE_COMPROBANTE). Sin pie, para no cambiar lo que miden («una foto sola»). Va con un id
 * de Chatwoot aparte, que `propias` deja fuera de las filas.
 */
const ID_PASO_DEL_PAGO = '60001';
const pasoDelPago = (conversacion = '9287'): AccionSimulada => ({
  enMs: Date.parse('2026-10-26T15:05:00Z'),
  hacer: async (m) => {
    await m.db.query(`INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado, flags) VALUES ($1, $2, $3, 'enviado', $4::jsonb)`, [
      randomUUID(),
      ID_PASO_DEL_PAGO,
      conversacion,
      JSON.stringify([FLAG_PIDE_COMPROBANTE]),
    ]);
  },
});
/** Las filas de `turnos` de la corrida, sin el turno sembrado del paso del pago. */
const propias = (r: CorridaSimulada) => r.filas.filter((f) => f.mensajeId !== ID_PASO_DEL_PAGO);
const ESPERA_25 = { rafaga: { esperaMs: 25_000, topeMs: 90_000 } };

const metodos = (r: CorridaSimulada) => r.m.llamadas.map((l) => l.metodo);
/** El resultado del turno que respondió (sin los trabajos que terminan sin hacer nada: agrupados o repetidos). */
const respondio = (r: CorridaSimulada) => r.turnos.map((t) => t.resultado).filter((x) => x.estado !== 'repetido' && x.estado !== 'omitido').at(-1);
const enviados = (r: CorridaSimulada) => r.m.llamadas.filter((l) => l.metodo === 'enviar').map((l) => String(l.args[0]));
const notas = (r: CorridaSimulada) => r.m.llamadas.filter((l) => l.metodo === 'nota').map((l) => String(l.args[0]));
const etiquetas = (r: CorridaSimulada) => r.m.llamadas.filter((l) => l.metodo === 'sumarEtiquetas').flatMap((l) => l.args[0] as string[]);
const contenidoUsuario = (p: PeticionGateway) => p.cuerpo.messages.find((m) => m.role === 'user')?.content;
/** La fila de `conversaciones` al terminar la corrida (del volcado de la base). */
const conversacion_ = (r: CorridaSimulada, id: string) => conversacion(r, id);
function conversacion(r: CorridaSimulada, id: string): Record<string, unknown> {
  const [, conversaciones] = JSON.parse(r.volcado) as [unknown[], Record<string, unknown>[]];
  const fila = conversaciones.find((c) => String(c['chatwoot_conversacion_id']) === id);
  assert.ok(fila, `conversación ${id}`);
  return fila;
}

// ───────────────────────── evento ─────────────────────────

describe('INT-AG · el webhook: una foto sola trae su imagen; el sticker, no (la foto con texto, sí)', () => {
  const entrante = (adjuntos: Record<string, unknown>[], cambios: Record<string, unknown> = {}) => ({
    event: 'message_created', id: 501, message_type: 'incoming', content: null, conversation: { id: 12, status: 'pending' }, sender: { id: 7, type: 'contact' }, attachments: adjuntos, ...cambios,
  });
  const foto = { id: 1, file_type: 'image', content_type: 'image/jpeg', file_size: 54_321, data_url: 'https://chat.publico.example/rails/active_storage/blobs/redirect/x/foto.jpg' };

  it('una foto sola: `imagen` con su URL, tipo y tamaño; el adjunto, como hoy', () => {
    const c = clasificar(entrante([foto]));
    assert.ok(c.tipo === 'turno');
    assert.deepEqual(c.trabajo.imagen, { url: foto.data_url, tipo: 'image/jpeg', bytes: 54_321 });
    assert.deepEqual(c.trabajo.adjunto, ['image']);
    assert.equal(c.trabajo.audio, undefined);
  });

  it('un sticker (WebP de WhatsApp, o `content_type` sticker): sin `imagen` y marcado `sticker`', () => {
    // Fase 2 (decisión del orquestador): el adjunto se marca `sticker` para que actúe la rama de.
    const webp = clasificar(entrante([{ ...foto, content_type: 'image/webp' }]));
    assert.ok(webp.tipo === 'turno' && webp.trabajo.imagen === undefined && webp.trabajo.adjunto?.join() === 'sticker');
    const marcado = clasificar(entrante([foto], { content_type: 'sticker' }));
    assert.ok(marcado.tipo === 'turno' && marcado.trabajo.imagen === undefined && marcado.trabajo.adjunto?.join() === 'sticker');
    // Una foto JPEG o PNG sigue siendo `image`.
    const png = clasificar(entrante([{ ...foto, content_type: 'image/png' }]));
    assert.ok(png.tipo === 'turno' && png.trabajo.adjunto?.join() === 'image' && png.trabajo.imagen);
  });

  it('con dos adjuntos o con un audio: sin `imagen`; con texto (el pie de la foto), con ella', () => {
    // «ya pagué, aquí está» + la foto del comprobante: el texto y la imagen (con la lectura apagada,
    // como hasta hoy: el turno solo ve el texto). Más en comprobantes-formatos.test.ts.
    const conTexto = clasificar(entrante([foto], { content: '¿Esto es normal?' }));
    assert.ok(conTexto.tipo === 'turno' && conTexto.trabajo.imagen?.url === foto.data_url && conTexto.trabajo.texto === '¿Esto es normal?');
    const dos = clasificar(entrante([foto, { ...foto, id: 2 }]));
    assert.ok(dos.tipo === 'turno' && dos.trabajo.imagen === undefined);
    const audio = clasificar(entrante([{ ...foto, file_type: 'audio', content_type: 'audio/ogg' }]));
    assert.ok(audio.tipo === 'turno' && audio.trabajo.imagen === undefined && audio.trabajo.audio);
  });
});

// ───────────────────────── conFotos (puro) ─────────────────────────

describe('INT-AG · conFotos: flags, traspaso y nota de la foto (puro)', () => {
  const actual: EstadoConversacion = { consentimiento: 'aceptado', identificada: true, insistenciasPrecio: 0, estado: 'bot' };
  const contexto: ContextoAgente = {
    cuentaId: 'c1',
    persona: { tipo: 'lead', id: '00000000-0000-0000-0000-0000000000f0', nombre: 'Persona Ejemplo', nueva: false },
    recurrente: false,
    ajustes: { tono: 'calido', costoAsesoriaCop: 300_000, textoIdentificacion: '' },
    servicios: [],
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
  };
  // Sin el cerebro (el texto tal cual) y con él (naturalizar exento: con la memoria de).
  const turno = { actual, contexto, opciones: {} as OpcionesDecidir };
  const conCerebro = { ...turno, opciones: { cerebro: true } as OpcionesDecidir };
  const respuesta = (cambios: Partial<Decision> = {}): Decision => ({
    respuesta: 'Texto del motor.', escalar: false, marca: false, motivo: null, flags: ['respaldo'], consentimiento: null, marcarReferente: false, siguiente: actual, ...cambios,
  });
  const foto = (cambios: Partial<FotoLeida> = {}): FotoLeida => ({ tipo: 'rostro', requierePersona: false, descripcion: 'Rostro con manchas.', ...cambios });

  it('sin fotos, la misma decisión; una foto que no pide persona: solo flags, sin la descripción', () => {
    const d = respuesta();
    assert.equal(conFotos(d, [], turno).decision, d);
    const r = conFotos(d, [foto(), foto({ tipo: 'cuerpo' })], turno);
    assert.deepEqual(r.decision.flags, ['respaldo', 'foto_leida', 'foto_rostro', 'foto_cuerpo']);
    assert.equal(r.decision.respuesta, 'Texto del motor.');
    assert.equal(r.nota, null);
    assert.ok(!r.decision.flags.some((f) => /manchas/i.test(f)));
  });

  it('pide persona: el agradecimiento (AGN, punto 9: «¡Gracias por el comprobante! 🌸…»), a contact center y la nota con la descripción; la insistencia en el precio no sube', () => {
    const d = respuesta({ marca: true, motivo: 'precio', flags: ['precio_bloqueado', 'agenda_en_curso'], siguiente: { ...actual, insistenciasPrecio: 1 } });
    const r = conFotos(d, [foto({ tipo: 'comprobante_pago', requierePersona: true, descripcion: 'Comprobante de una transferencia por $10.000.' })], turno);
    assert.ok(TEXTOS_GRACIAS_COMPROBANTE.includes(r.decision.respuesta ?? ''), r.decision.respuesta ?? '');
    assert.equal(r.decision.escalar, true);
    assert.equal(r.decision.marca, false);
    assert.equal(r.decision.motivo, MOTIVO_FOTO_A_PERSONA);
    assert.equal(r.decision.siguiente.estado, 'escalada');
    assert.equal(r.decision.siguiente.insistenciasPrecio, 0);
    assert.ok(!r.decision.flags.includes('agenda_en_curso'), 'no se le dijo nada de la agenda');
    assert.equal(r.nota, 'El cliente envió una foto (comprobante de pago): Comprobante de una transferencia por $10.000; revisarla.');
    assert.equal(TRASPASO.has(MOTIVO_FOTO_A_PERSONA), false, 'lo decide conFotos, no el motor (/interno/prompt no cambia)');
  });

  it('primer mensaje del hilo: el saludo de (sin «asistente virtual») y el aviso; contacto conocido, sin el aviso', () => {
    const nueva = { ...conCerebro, actual: { ...actual, identificada: false } };
    const r = conFotos(respuesta(), [foto({ requierePersona: true })], nueva);
    assert.ok(r.decision.respuesta!.includes(TEXTO_GRACIAS_FOTO) && r.decision.respuesta!.endsWith(AVISO_DATOS));
    // AGN (punto 7): sin saber el género, la bienvenida neutra.
    assert.match(r.decision.respuesta!, /Te damos la bienvenida a Negocio Ejemplo/);
    assert.doesNotMatch(r.decision.respuesta!, /asistente virtual/);
    assert.equal(r.decision.siguiente.identificada, true);
    const conocida = conFotos(respuesta(), [foto({ requierePersona: true })], { ...nueva, opciones: { cerebro: true, contactoConocido: true } as OpcionesDecidir });
    assert.ok(conocida.decision.respuesta!.includes(TEXTO_GRACIAS_FOTO) && !conocida.decision.respuesta!.includes(AVISO_DATOS));
  });

  it('con el cerebro, la memoria de es la del agradecimiento, no la de la respuesta del motor que no salió', () => {
    const motor = respuesta({ respuesta: 'Frase del motor que nunca sale.', flags: ['respaldo', `${PREFIJO_MEMORIA}m:3;o:-1;p:0;n:0;q:0;u:0;k:-1;h:aaa`] });
    const r = conFotos(motor, [foto({ tipo: 'documento', requierePersona: true })], { ...conCerebro, opciones: { cerebro: true, agenda: { servicio: null, dia: null, hora: null, nombre: false, enCurso: false, ofrecida: false, memoria: memoriaDeFlags([`${PREFIJO_MEMORIA}m:2;o:-1;p:0;n:0;q:0;u:0;k:-1;h:bbb`])! } } as OpcionesDecidir });
    const memorias = r.decision.flags.filter((f) => f.startsWith(PREFIJO_MEMORIA));
    assert.equal(memorias.length, 1);
    const m = memoriaDeFlags(memorias)!;
    assert.equal(m.m, 3, 'un mensaje más que la memoria de antes del turno');
    assert.ok(m.h.includes('bbb') && !m.h.includes('aaa'));
    // AGN (punto 9): un documento recibe su propio agradecimiento.
    // el traspaso es interno: el agradecimiento del documento ya no anuncia que pasa a una asesora.
    assert.ok(m.h.includes(huella('Lo recibí y lo estamos revisando.')), m.h.join());
  });

  it(' manda aunque la ráfaga traiga además un comprobante: nunca pasa a una persona', () => {
    const filtro = respuesta({ marca: true, motivo: MOTIVO_CONTENIDO_SEXUAL, flags: ['guarda_contenido_sexual'] });
    const r = conFotos(filtro, [foto({ tipo: 'sensible', requierePersona: true, descripcion: null }), foto({ tipo: 'comprobante_pago', requierePersona: true })], turno);
    assert.equal(r.decision.escalar, false);
    assert.equal(r.nota, null);
  });

  it('ya pasa a personas por otro motivo: manda ese traspaso, con la nota de la foto', () => {
    const urgencia = respuesta({ respuesta: 'Ve a urgencias.', escalar: true, motivo: 'urgencia_grave', flags: ['urgencia_grave'] });
    const r = conFotos(urgencia, [foto({ tipo: 'cuerpo', requierePersona: true, descripcion: 'Abdomen con una herida enrojecida.' })], turno);
    assert.equal(r.decision.motivo, 'urgencia_grave');
    assert.equal(r.decision.respuesta, 'Ve a urgencias.');
    assert.equal(r.nota, 'El cliente envió una foto (cuerpo): Abdomen con una herida enrojecida; revisarla.');
  });

  it('una marca especializada del motor queda como «también» en el traspaso', () => {
    const r = conFotos(respuesta({ marca: true, motivo: 'especializado', flags: ['escalado_tema_sensible'] }), [foto({ requierePersona: true })], turno);
    assert.ok(r.decision.flags.includes('tambien_tema_sensible'));
  });
});

// ───────────────────────── de punta a punta ─────────────────────────

describe('INT-AG · de punta a punta con el doble del gateway (AGENTE_VISION encendido)', () => {
  // Desde b3a69a24 solo se leen imágenes de pagos: cada prueba que mide la lectura, o un guardia que la corta antes,
  // corre con `pasoDelPago()` (la IA le pidió el comprobante); sin él, la foto ni se mandaría a leer.
  for (const nombre of ['produccion', 'defecto'] as NombreConfiguracion[]) {
    it(`${nombre} · foto leída: lo leído es el texto del turno; flags sin la descripción; nada en la base`, async () => {
      const { vision, descargas } = lector(ROSTRO);
      const r = await correrConCola(nombre, FOTO_SOLA, { vision, acciones: [pasoDelPago()] });
      assert.equal(gateway.estado.peticiones.length, 1);
      assert.equal(descargas.length, 1);
      const p = gateway.estado.peticiones[0]!;
      assert.equal(p.cuerpo.model, 'agente');
      assert.equal(p.autorizacion, 'Bearer sk-doble');
      const partes = contenidoUsuario(p) as { type: string; image_url?: { url: string } }[];
      assert.ok(partes.some((c) => c.type === 'image_url' && c.image_url?.url === `data:image/jpeg;base64,${JPEG.toString('base64')}`));
      assert.deepEqual(r.turnos.map((t) => t.resultado.estado), ['enviado']);
      assert.ok(propias(r)[0]!.flags.includes('foto_leida') && propias(r)[0]!.flags.includes('foto_rostro'));
      assert.ok(!propias(r)[0]!.flags.includes('adjunto_sin_texto'));
      assert.ok(!enviados(r).some((t) => t.includes(TEXTO_GRACIAS_FOTO)), 'leída: no el agradecimiento de una foto sin leer');
      assert.ok(!metodos(r).includes('abrir'));
      assert.ok(!DESCRIPCIONES.test(r.volcado), 'la descripción no va a la base');
      // Con el modelo (produccion), lo que redacta parte de lo leído.
      if (nombre === 'produccion') assert.match(String(r.m.peticiones[0]?.at(-1)?.content), /^\[El cliente envió una foto: Rostro con manchas oscuras en mejillas y frente\.\]$/);
    });

    it(`${nombre} · foto que pide persona (un documento): «¡Gracias! 🌸 Ya te comunico…», contact center y la nota con lo leído`, async () => {
      const { vision } = lector(DOCUMENTO);
      const r = await correrConCola(nombre, FOTO_SOLA, { vision, acciones: [pasoDelPago()] });
      assert.deepEqual(r.turnos.map((t) => t.resultado), [{ estado: 'escalado', motivo: MOTIVO_FOTO_A_PERSONA }]);
      // AGN (punto 9): como la asesora, se agradece el documento y se dice para qué la pasa.
      assert.deepEqual(enviados(r), [TEXTO_GRACIAS_DOCUMENTO]);
      assert.equal(notas(r).length, 1);
      assert.ok(notas(r)[0]!.endsWith('\nEl cliente envió una foto (documento): Documento impreso con texto y una tabla; revisarla.'));
      assert.ok(metodos(r).includes('abrir'));
      assert.deepEqual(r.m.llamadas.filter((l) => l.metodo === 'asignarEquipo').map((l) => l.args[0]), ['7']);
      assert.ok(etiquetas(r).includes('adjunto-sin-texto'));
      assert.equal(r.m.peticiones.length, 0, 'un traspaso no pasa por el modelo');
      assert.ok(!DESCRIPCIONES.test(r.volcado), 'ni la nota con la descripción va a la base (solo en memoria)');
      assert.equal(conversacion(r, '9287')['estado'], 'escalada');
    });

    it(`${nombre} · comprobante de pago solo: «¡Gracias por el comprobante! 🌸…», con la nota de la foto (y sin contar como pedir el precio)`, async () => {
      const { vision } = lector(COMPROBANTE);
      const r = await correrConCola(nombre, FOTO_SOLA, { vision, acciones: [pasoDelPago()] });
      // A-INTAG H1 y AGN (punto 9): solo la foto; el «comprobante» leído no es una petición de pago del cliente.
      assert.deepEqual(r.turnos.map((t) => t.resultado), [{ estado: 'escalado', motivo: MOTIVO_FOTO_A_PERSONA }]);
      assert.equal(enviados(r).length, 1);
      assert.ok(TEXTOS_GRACIAS_COMPROBANTE.includes(enviados(r)[0]!), enviados(r)[0]);
      assert.equal(notas(r).length, 1);
      assert.ok(notas(r)[0]!.endsWith('\nEl cliente envió una foto (comprobante de pago): Comprobante de una transferencia por $10.000; revisarla.'));
      assert.ok(propias(r)[0]!.flags.includes('foto_comprobante_pago'));
      assert.ok(!DESCRIPCIONES.test(r.volcado));
      assert.equal(conversacion(r, '9287')['insistencias_precio'], 0, 'el «$10.000» del comprobante no cuenta como pedir el precio');
    });

    it(`${nombre} · foto sensible:  (filtro, sin pasar a nadie), sin descripción`, async () => {
      const { vision } = lector(SENSIBLE);
      const r = await correrConCola(nombre, FOTO_SOLA, { vision, acciones: [pasoDelPago()] });
      assert.deepEqual(r.turnos.map((t) => t.resultado), [{ estado: 'enviado', motivo: MOTIVO_CONTENIDO_SEXUAL }]);
      assert.deepEqual(enviados(r), [TEXTO_FILTRO_CONTENIDO]);
      assert.ok(!metodos(r).includes('abrir') && !metodos(r).includes('asignarEquipo'), 'no pasa a una persona');
      assert.deepEqual(etiquetas(r), ['filtro-contenido']);
      assert.ok(propias(r)[0]!.flags.includes('foto_sensible') && propias(r)[0]!.flags.includes('guarda_contenido_sexual'));
      assert.ok(!notas(r).some((n) => n.includes('El cliente envió una foto')));
    });
  }

  it('primer mensaje del hilo (conversación nueva): el saludo de, «¡Gracias por la foto! 🌸» y el aviso de datos', async () => {
    const { vision } = lector(DOCUMENTO);
    // Desde b3a69a24 solo se leen imágenes de pagos; en el primer mensaje del hilo no hay un turno previo del pago, así
    // que la foto lleva un pie que habla del pago (lo que la regla exige para leerla).
    const r = await correrConCola('produccion', [{ conversacion: '9282', texto: 'te mando el soporte de pago', enS: 0, foto: {} }], { vision });
    assert.equal(gateway.estado.peticiones.length, 1, 'la foto se leyó');
    const [texto] = enviados(r);
    // AGN (puntos 8 y 9): el documento con su agradecimiento, que ya dice que la pasa: el saludo de una línea.
    assert.ok(texto!.includes(`\n\n${TEXTO_GRACIAS_DOCUMENTO}\n\n`) && texto!.endsWith(AVISO_DATOS), texto);
    // S3c: el saludo de una línea lleva la identificación de asistente virtual (deshace).
    assert.match(texto!, /^¡(?:Hola, )?[Bb]uen(?:os|as) (?:días|tardes|noches)! Soy el asistente virtual de Negocio Ejemplo\.\n\n/, texto);
    assert.doesNotMatch(texto!, /¿Cómo estás\?|[Bb]ienvenid/, texto);
  });

  it('ráfaga (espera 25 s): la foto entra en su orden y se responde una vez', async () => {
    const { vision } = lector(ROSTRO);
    const pasos: PasoEscenario[] = [
      { conversacion: '9287', texto: 'Hola', enS: 0 },
      { conversacion: '9287', texto: '', enS: 5, foto: {} },
      { conversacion: '9287', texto: '¿qué me recomiendan para esto?', enS: 10 },
    ];
    const r = await correrConCola('produccion', pasos, { vision, extra: ESPERA_25, acciones: [pasoDelPago()] });
    assert.equal(gateway.estado.peticiones.length, 1);
    assert.equal(enviados(r).length, 1);
    assert.deepEqual(propias(r).map((f) => f.estado), ['omitido', 'omitido', 'enviado']);
    const ultima = propias(r)[2]!;
    assert.ok(['foto_leida', 'foto_rostro', 'rafaga', 'rafaga_mensajes:3'].every((f) => ultima.flags.includes(f)), ultima.flags.join());
    assert.deepEqual(String(r.m.peticiones[0]?.at(-1)?.content).split(' \n'), ['Hola', '[El cliente envió una foto: Rostro con manchas oscuras en mejillas y frente.]', '¿qué me recomiendan para esto?']);
    assert.ok(!DESCRIPCIONES.test(r.volcado));
  });

  it('ráfaga (espera 25 s) con un documento: un solo traspaso con la nota de la foto', async () => {
    const { vision } = lector(DOCUMENTO);
    const pasos: PasoEscenario[] = [
      { conversacion: '9287', texto: 'Buenas tardes', enS: 0 },
      { conversacion: '9287', texto: '', enS: 5, foto: {} },
    ];
    const r = await correrConCola('defecto', pasos, { vision, extra: ESPERA_25, acciones: [pasoDelPago()] });
    // AGN (punto 9).
    assert.deepEqual(enviados(r), [TEXTO_GRACIAS_DOCUMENTO]);
    assert.equal(notas(r).length, 1);
    assert.ok(notas(r)[0]!.includes('El cliente envió una foto (documento)'));
    // El trabajo del saludo se despierta con la espera ya reprogramada por la foto y termina sin hacer nada (`repetido`).
    assert.deepEqual(respondio(r), { estado: 'escalado', motivo: MOTIVO_FOTO_A_PERSONA });
  });

  it('ráfaga: la lectura viaja en el Redis volátil del mensaje (y no se vuelve a pedir en un reintento)', async () => {
    const { vision, lecturas } = lector(COMPROBANTE);
    const redis = redisRafagaEnMemoria();
    const memoria = new MemoriaRafaga(redis.cliente, { warn: () => undefined });
    const guardados: string[] = [];
    const set = redis.cliente.set.bind(redis.cliente);
    redis.cliente.set = async (clave: string, valor: string, modo: 'EX', s: number) => {
      if (clave === claveEsperaRafaga('9287', '70002')) guardados.push(valor);
      return set(clave, valor, modo, s);
    };
    const pasos: PasoEscenario[] = [
      { conversacion: '9287', texto: 'Hola', enS: 0 },
      { conversacion: '9287', texto: '', enS: 1, foto: {} },
      { conversacion: '9287', texto: 'es el pago de la asesoría', enS: 6 },
    ];
    // El trabajo de la foto (70002) se procesa otra vez a los 8 s, con la ráfaga aún esperando el silencio.
    const r = await correrConCola('defecto', pasos, { vision, extra: ESPERA_25, memoriaRafaga: memoria, acciones: [pasoDelPago()], repetir: [{ mensajeId: '70002', enMs: Date.parse('2026-10-26T16:00:08Z') }] });
    assert.equal(r.turnos.filter((t) => t.mensajeId === '70002').length, 2, 'la foto se procesó dos veces');
    assert.equal(gateway.estado.peticiones.length, 1, 'un reintento no vuelve a pagar la lectura');
    assert.deepEqual(lecturas, ['70002'], 'el reintento la toma del Redis volátil (ni siquiera la pide al lector, que solo la recuerda en su proceso)');
    assert.ok(guardados.length >= 1 && guardados.every((v) => (JSON.parse(v) as { f?: { tipo?: string } }).f?.tipo === 'comprobante_pago'));
    assert.equal(enviados(r).length, 1);
  });

  it('el gateway falla (no se pudo leer): pasa a una persona como sin la lectura y, en el paso del pago, la nota dice que es el comprobante sin leer', async () => {
    const hoy = await correrConCola('produccion', FOTO_SOLA, { acciones: [pasoDelPago()] });
    const { vision } = lector(ROSTRO);
    gateway.estado.error = true;
    const r = await correrConCola('produccion', FOTO_SOLA, { vision, acciones: [pasoDelPago()] });
    assert.equal(gateway.estado.peticiones.length, 1);
    assert.deepEqual(r.turnos.map((t) => t.resultado), hoy.turnos.map((t) => t.resultado));
    // (sin bucles): no se le pide reenviarla; la nota del equipo dice que el comprobante no se pudo abrir.
    const notasR = r.m.llamadas.filter((l) => l.metodo === 'nota').map((l) => String(l.args[0])).join('\n');
    assert.match(notasR, /comprobante de pago\): no se pudo abrir; está en la conversación/);
    // una foto sin leer, «¡Gracias por la foto! 🌸» y a contact center (adjunto_foto).
    assert.ok(enviados(r).some((t) => t.includes(TEXTO_GRACIAS_FOTO)));
    assert.deepEqual(r.turnos.map((t) => t.resultado.motivo), [MOTIVO_ADJUNTO_FOTO]);
  });

  it('A-INTAG: con ia-apagada en el evento, la foto no se manda a leer (ni con la espera de la ráfaga)', async () => {
    for (const extra of [{}, ESPERA_25]) {
      const { vision, descargas } = lector(ROSTRO);
      const r = await correrConCola('produccion', [{ ...FOTO_SOLA[0]!, iaApagada: true }], { vision, extra, acciones: [pasoDelPago()] });
      assert.equal(gateway.estado.peticiones.length, 0);
      assert.equal(descargas.length, 0);
      assert.ok(!enviados(r).length);
    }
  });

  it('A-INTAG H2: con el corte del CRM activo (o si mirarlo falla), la foto no se manda a leer; el turno sigue como hoy', async () => {
    for (const opciones of [{ pausa: { global: true, cuenta: false, canal: false } }, { pausa: { global: false, cuenta: false, canal: true } }, { pausaFalla: true }]) {
      const { vision, descargas, lecturas } = lector(ROSTRO);
      const r = await correrConCola('produccion', FOTO_SOLA, { vision, ...opciones, acciones: [pasoDelPago()] });
      assert.equal(gateway.estado.peticiones.length, 0, JSON.stringify(opciones));
      assert.equal(descargas.length, 0, JSON.stringify(opciones));
      assert.deepEqual(lecturas, []);
      assert.ok(!r.filas.some((f) => f.flags.includes('foto_leida')), JSON.stringify(opciones));
    }
  });

  it('A-INTAG H2: con la autorización de datos rechazada o revocada, la foto no se manda a leer', async () => {
    // Rechazada antes de la foto (la conversación sigue del bot).
    const rechazo = lector(ROSTRO);
    await correrConCola('produccion', FOTO_SOLA, {
      vision: rechazo.vision,
      acciones: [pasoDelPago(), { enMs: Date.parse('2026-10-26T15:59:00Z'), hacer: async (m) => void (await m.db.query(`UPDATE conversaciones SET consentimiento = 'rechazado' WHERE chatwoot_conversacion_id = '9287'`)) }],
    });
    assert.equal(gateway.estado.peticiones.length + rechazo.descargas.length, 0);
    // «No acepto» en una conversación nueva, y «revoco» con la autorización aceptada; después, la foto.
    for (const [conversacion, texto] of [['9282', 'no acepto el servicio de mis datos'], ['9287', 'revoco la autorización de mis datos personales']] as const) {
      const { vision, descargas } = lector(ROSTRO);
      const r = await correrConCola('produccion', [{ conversacion, texto, enS: 0 }, { conversacion, texto: '', enS: 60, foto: {} }], { vision, acciones: [pasoDelPago(conversacion)] });
      assert.equal(conversacion_(r, conversacion)['consentimiento'], 'rechazado', texto);
      assert.equal(gateway.estado.peticiones.length, 0, texto);
      assert.equal(descargas.length, 0, texto);
    }
  });

  it('A-INTAG H1: una captura que cita «quiero hablar con una persona»: no responde al momento ni como una petición; el agradecimiento de la foto', async () => {
    for (const extra of [{}, ESPERA_25]) {
      const { vision } = lector(CAPTURA);
      const r = await correrConCola('produccion', FOTO_SOLA, { vision, extra, acciones: [pasoDelPago()] });
      assert.deepEqual(enviados(r), [TEXTO_GRACIAS_FOTO], JSON.stringify(extra));
      assert.deepEqual(r.turnos.at(-1)?.resultado, { estado: 'escalado', motivo: MOTIVO_FOTO_A_PERSONA });
      assert.ok(!propias(r).some((f) => f.flags.includes('rafaga_disparo:persona')), propias(r).map((f) => f.flags.join()).join(' | '));
    }
    assert.ok(soloTextoDeFotos('[El cliente envió una foto: x]'));
  });

  it('A-INTAG H1: «Hola» / [comprobante] / «listo» (sí escribió): el traspaso de pago de siempre', async () => {
    const { vision } = lector(COMPROBANTE);
    const pasos: PasoEscenario[] = [
      { conversacion: '9287', texto: 'Hola', enS: 0 },
      { conversacion: '9287', texto: '', enS: 3, foto: {} },
      { conversacion: '9287', texto: 'listo', enS: 6 },
    ];
    const r = await correrConCola('produccion', pasos, { vision, extra: ESPERA_25, acciones: [pasoDelPago()] });
    // IA28: el texto lo redacta el modelo; lo que se exige es el traspaso de pago.
    assert.equal(enviados(r).length, 1);
    assert.deepEqual(respondio(r), { estado: 'escalado', motivo: MOTIVO_PAGO });
  });

  it('una conversación que ya no es del bot: la foto no se manda a leer', async () => {
    const { vision, descargas } = lector(ROSTRO);
    const r = await correrConCola('produccion', FOTO_SOLA, {
      vision,
      acciones: [
        pasoDelPago(),
        {
          enMs: Date.parse('2026-10-26T15:59:00Z'),
          hacer: async (m) => {
            await m.db.query(`UPDATE conversaciones SET estado = 'escalada' WHERE chatwoot_conversacion_id = '9287'`);
          },
        },
      ],
    });
    assert.equal(gateway.estado.peticiones.length, 0);
    assert.equal(descargas.length, 0);
    assert.ok(!enviados(r).length);
  });

  // b3a69a24: solo se leen imágenes de pagos, nunca fotos de personas.
  it('b3a69a24 · una foto sin nada de un pago (sin pie, sin pago en 24 h): no se manda a leer; el turno, exactamente como sin la lectura', async () => {
    const hoy = await correrConCola('produccion', FOTO_SOLA);
    const { vision, descargas, lecturas } = lector(ROSTRO);
    const r = await correrConCola('produccion', FOTO_SOLA, { vision });
    assert.equal(gateway.estado.peticiones.length, 0);
    assert.equal(descargas.length, 0);
    assert.deepEqual(lecturas, []);
    assert.deepEqual(r.m.llamadas, hoy.m.llamadas);
    assert.deepEqual(r.turnos.map((t) => t.resultado), hoy.turnos.map((t) => t.resultado));
    // la foto sin leer la ve una persona: «¡Gracias por la foto! 🌸» y a contact center (adjunto_foto).
    assert.ok(enviados(r).some((t) => t.includes(TEXTO_GRACIAS_FOTO)));
    assert.deepEqual(r.turnos.map((t) => t.resultado.motivo), [MOTIVO_ADJUNTO_FOTO]);
    assert.ok(!r.filas.some((f) => f.flags.includes('foto_leida')));
  });

  it('b3a69a24 · un pie que no habla de un pago («¿Esto es normal?») o un pago de hace más de 24 h: la foto no se lee', async () => {
    const pie = lector(ROSTRO);
    await correrConCola('produccion', [{ ...FOTO_SOLA[0]!, texto: '¿Esto es normal?' }], { vision: pie.vision });
    assert.equal(gateway.estado.peticiones.length + pie.descargas.length + pie.lecturas.length, 0, 'pie sin pago');
    const viejo = lector(ROSTRO);
    const pagoViejo = pasoDelPago();
    await correrConCola('produccion', FOTO_SOLA, {
      vision: viejo.vision,
      acciones: [
        {
          enMs: pagoViejo.enMs,
          hacer: async (m, ahora) => {
            await pagoViejo.hacer(m, ahora);
            await m.db.query(`UPDATE turnos SET recibido_en = now() - interval '25 hours' WHERE chatwoot_mensaje_id = $1`, [ID_PASO_DEL_PAGO]);
          },
        },
      ],
    });
    assert.equal(gateway.estado.peticiones.length + viejo.descargas.length + viejo.lecturas.length, 0, 'el paso del pago de hace 25 h ya no cuenta');
  });

  it('b3a69a24 · con un pie que habla del pago («te envío el comprobante»), la foto se lee sin turno previo de pago', async () => {
    const { vision, lecturas } = lector(COMPROBANTE);
    const r = await correrConCola('defecto', [{ ...FOTO_SOLA[0]!, texto: 'te envío el comprobante' }], { vision });
    assert.equal(gateway.estado.peticiones.length, 1);
    assert.deepEqual(lecturas, ['70001']);
    assert.ok(r.filas[0]!.flags.includes('foto_comprobante_pago'), r.filas[0]!.flags.join());
  });
});

// ───────────────────────── apagado: lo de antes ─────────────────────────

describe('INT-AG · AGENTE_VISION apagado (el defecto): exactamente lo de antes de conectarla', () => {
  const casos: [string, PasoEscenario[], Record<string, unknown>][] = [
    ['una foto sola', FOTO_SOLA, {}],
    ['una foto en una conversación nueva', [{ conversacion: '9282', texto: '', enS: 0, foto: {} }], {}],
    ['una foto en una ráfaga (espera 25 s)', [{ conversacion: '9287', texto: 'Hola', enS: 0 }, { conversacion: '9287', texto: '', enS: 5, foto: {} }, { conversacion: '9287', texto: '¿y esto?', enS: 9 }], ESPERA_25],
  ];
  for (const [como, pasos, extra] of casos) {
    for (const nombre of ['produccion', 'defecto'] as NombreConfiguracion[]) {
      it(`${nombre} · ${como}: las mismas llamadas y resultados que sin la lectura; ni descarga ni gateway`, async () => {
        const sin = await correrConCola(nombre, pasos, { extra });
        const { vision, descargas, lecturas } = lector(COMPROBANTE, APAGADA);
        const con = await correrConCola(nombre, pasos, { extra, vision });
        assert.deepEqual(con.m.llamadas, sin.m.llamadas);
        assert.deepEqual(con.turnos.map((t) => t.resultado), sin.turnos.map((t) => t.resultado));
        assert.deepEqual(con.filas, sin.filas);
        assert.equal(gateway.estado.peticiones.length, 0);
        assert.equal(descargas.length, 0);
        assert.deepEqual(lecturas, [], 'el turno ni llama al lector');
      });
    }
  }


});

// ─────────────────────────: el interruptor «Leer fotos» del CRM ─────────────────────────

/**
 * el negocio puede apagar en el CRM («Voz y fotos» › «Leer fotos que envía la persona») la lectura de
 * fotos mientras firma los anexos. Apagado (y publicado), ninguna foto sale al modelo de visión: el turno es exactamente el
 * de AGENTE_VISION apagado (agradece, pasa la conversación a una persona con nota interna). Se lee en caliente: el agente
 * pregunta al CRM con el ETag antes de mandar la foto.
 */
describe('el interruptor «Leer fotos que envía la persona» del CRM', () => {
  /** El CRM doble publica `voz.leerFotos`; cada cambio es una versión y un ETag nuevos. Cuenta las lecturas. */
  const crmConFotos = (inicial: boolean | null) => {
    const estado = { leerFotos: inicial, version: 1, lecturas: 0 };
    const crmExtra = {
      configuracionIa: async (_e: string, etag: string | null) => {
        estado.lecturas += 1;
        const propio = `"v${estado.version}"`;
        if (etag === propio) return { estado: 304 as const };
        return { estado: 200 as const, cuerpo: { version: estado.version, estado: 'publicada', voz: { leerFotos: estado.leerFotos } }, etag: propio };
      },
    } as unknown as Partial<PuertoCrm>;
    return { estado, crmExtra };
  };

  for (const nombre of ['produccion', 'defecto'] as NombreConfiguracion[]) {
    it(`${nombre} · apagado en el CRM: ni descarga ni modelo de visión; el turno es el de la lectura apagada (agradece y pasa a una persona con nota)`, async () => {
      const sinLectura = await correrConCola(nombre, FOTO_SOLA, { acciones: [pasoDelPago()], crmExtra: crmConFotos(false).crmExtra });
      const crm = crmConFotos(false);
      const { vision, descargas, lecturas } = lector(COMPROBANTE);
      const r = await correrConCola(nombre, FOTO_SOLA, { vision, acciones: [pasoDelPago()], crmExtra: crm.crmExtra });
      assert.equal(gateway.estado.peticiones.length, 0, 'nada sale al modelo de visión');
      assert.equal(descargas.length, 0, 'ni se baja la foto');
      assert.deepEqual(lecturas, [], 'el turno ni llama al lector');
      assert.ok(crm.estado.lecturas >= 1, 'preguntó al CRM antes de decidir');
      assert.deepEqual(r.turnos.map((t) => t.resultado), [{ estado: 'escalado', motivo: MOTIVO_ADJUNTO_FOTO }]);
      assert.deepEqual(r.m.llamadas, sinLectura.m.llamadas, 'las mismas llamadas que sin la lectura de fotos');
      assert.ok(enviados(r)[0]!.includes(TEXTO_GRACIAS_FOTO));
      assert.ok(!enviados(r).some((t) => /te (paso|comunico)|una persona te|te (va|van) a (escribir|llamar|contactar)/i.test(t)), 'traspaso interno, sin anunciarlo ni prometer contacto');
      assert.equal(notas(r).length, 1, 'nota interna para el equipo');
      assert.ok(metodos(r).includes('abrir'));
      assert.ok(etiquetas(r).includes('adjunto-sin-texto'));
    });
  }

  it('prendido (o sin valor: por defecto, prendido): la foto se lee como hoy', async () => {
    for (const valor of [true, null]) {
      const { vision, descargas } = lector(ROSTRO);
      await correrConCola('defecto', FOTO_SOLA, { vision, acciones: [pasoDelPago()], crmExtra: crmConFotos(valor).crmExtra });
      assert.equal(gateway.estado.peticiones.length, 1, `leerFotos=${valor}`);
      assert.equal(descargas.length, 1);
    }
  });

  it('en caliente: el negocio lo apaga entre dos fotos y la segunda ya no sale al proveedor', async () => {
    const crm = crmConFotos(true);
    const { vision, descargas } = lector(ROSTRO);
    const apagar: AccionSimulada = {
      enMs: Date.parse('2026-10-26T16:00:30Z'),
      hacer: async () => {
        crm.estado.leerFotos = false;
        crm.estado.version += 1;
      },
    };
    const pasos: PasoEscenario[] = [
      { conversacion: '9287', texto: '', enS: 0, foto: {} },
      { conversacion: '9287', texto: '', enS: 60, foto: {} },
    ];
    const r = await correrConCola('defecto', pasos, { vision, acciones: [pasoDelPago(), apagar], crmExtra: crm.crmExtra });
    assert.equal(gateway.estado.peticiones.length, 1, 'solo la primera foto se leyó');
    assert.equal(descargas.length, 1);
    assert.deepEqual(r.turnos.map((t) => t.resultado.estado), ['enviado', 'escalado']);
    assert.equal(respondio(r)?.motivo, MOTIVO_ADJUNTO_FOTO);
  });
});
