/**
 * AGN INT-AG, fase 2: los choques entre (una respuesta por ráfaga), (naturalidad) y 
 * (voz solo con contenido), y lo que se conserva de cada lado:
 * (a) la guarda de evalúa cada mensaje de la ráfaga por separado (U+2029), también con;
 * (b) un solo cierre por ráfaga: `ReglaCierre` mira solo el último mensaje de una ráfaga, y `ajustarARafaga`
 * usa el mismo cierre de con el cerebro; nunca se salta la exención de los textos de seguridad
 *      (de salud, menor de edad, autorización de datos);
 * (c) la memoria de (`agenda:nat=…`) sigue llegando por `agendaDeFlags` cuando la espera de la ráfaga está
 *      encendida.
 * Todo sintético: frases inventadas, ningún dato de una persona real.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import type { ContextoAgente } from '../src/comun/contratos';
import { contenidoSexualExplicito, TEXTO_FILTRO_CONTENIDO } from '../src/motor/guardas';
import { memoriaDeFlags, PREFIJO_MEMORIA } from '../src/motor/memoria';
import { FLAG_RECHAZO, TEXTO_CIERRE_RECHAZO, TEXTO_INCIDENCIA_TRAS_SERVICIO } from '../src/motor/reglas';
import { decidir, type EstadoConversacion, type OpcionesDecidir } from '../src/turnos/decidir';
import { correrConCola, correrMensajeAMensaje, type PasoEscenario } from './e-buf-escenario';

Logger.overrideLogger(false);

const S = ' \n';
const ESPERA_25 = { rafaga: { esperaMs: 25_000, topeMs: 90_000 } };

const contexto: ContextoAgente = {
  cuentaId: 'c1',
  persona: { tipo: 'lead', id: '00000000-0000-0000-0000-0000000000c0', nombre: 'Persona Ejemplo', nueva: false },
  recurrente: false,
  ajustes: { tono: 'calido', costoAsesoriaCop: 300_000, textoIdentificacion: '' },
  servicios: [],
  referente: null,
  pausa: { global: false, cuenta: false, canal: false },
};
const identificada: EstadoConversacion = { consentimiento: 'aceptado', identificada: true, insistenciasPrecio: 0, estado: 'bot' };

/** `decidir` de una ráfaga (la espera encendida), con el cerebro. */
function rafaga(mensajes: string[], actual: EstadoConversacion = identificada, opciones: OpcionesDecidir = {}) {
  return decidir(mensajes.join(S), 'pending', actual, contexto, [], { cerebro: true, ...opciones, rafaga: { mensajes: mensajes.length, ultimo: mensajes.at(-1)! } });
}
const cuenta = (flags: readonly string[], flag: string) => flags.filter((f) => f === flag).length;

describe('INT-AG · (a) por mensaje en la ráfaga con ', () => {
  it('el veto de OTRO mensaje («quiero agendar una asesoría») no anula el contenido sexual de este', () => {
    assert.equal(contenidoSexualExplicito(['mándame fotos desnuda', 'quiero agendar una asesoría'].join(S)), true);
    // En un solo mensaje, el veto sigue valiendo (lo de hoy).
    assert.equal(contenidoSexualExplicito('mándame fotos desnuda para la asesoría'), false);
  });

  it('la ráfaga se filtra con el texto neutro de, sin pasar a nadie y sin que lo toque (exento)', () => {
    const d = rafaga(['mándame fotos desnuda', 'quiero agendar una asesoría']);
    assert.equal(d.respuesta, TEXTO_FILTRO_CONTENIDO);
    assert.equal(d.escalar, false);
    assert.ok(d.flags.includes('guarda_contenido_sexual'));
    assert.ok(!d.flags.includes('despedida_rafaga'));
  });

  it('de punta a punta (espera 25 s): una respuesta, la del filtro, y ningún traspaso', async () => {
    const pasos: PasoEscenario[] = [
      { conversacion: '9287', texto: 'mándame fotos desnuda', enS: 0 },
      { conversacion: '9287', texto: 'quiero agendar una asesoría', enS: 6 },
    ];
    const r = await correrConCola('produccion', pasos, { extra: ESPERA_25 });
    const enviados = r.m.llamadas.filter((l) => l.metodo === 'enviar').map((l) => String(l.args[0]));
    assert.deepEqual(enviados, [TEXTO_FILTRO_CONTENIDO]);
    assert.ok(!r.m.llamadas.some((l) => l.metodo === 'abrir' || l.metodo === 'asignarEquipo'));
  });
});

describe('INT-AG · (b) un solo cierre por ráfaga, sin saltarse la exención de seguridad', () => {
  it('un «no gracias» anterior no cierra una ráfaga que sigue pidiendo algo', () => {
    const d = rafaga(['no gracias', 'bueno, mejor cuéntame del plan premium']);
    assert.notEqual(d.respuesta, TEXTO_CIERRE_RECHAZO);
    assert.ok(!d.flags.includes('despedida') && !d.flags.includes(FLAG_RECHAZO), d.flags.join());
  });

  it('sin ráfaga (un mensaje, la espera en 0), el cierre de tal cual', () => {
    const d = decidir('no gracias, buscaré otra opción', 'pending', identificada, contexto, [], { cerebro: true });
    assert.equal(d.respuesta, TEXTO_CIERRE_RECHAZO);
  });

  it('una ráfaga que termina despidiéndose: UN cierre (el de), sin oferta, con la memoria del rechazo', () => {
    const d = rafaga(['quiero info del plan premium', 'cuánto vale', 'gracias, buscaré otra opción']);
    assert.equal(d.respuesta, TEXTO_CIERRE_RECHAZO);
    assert.equal(cuenta(d.flags, 'despedida'), 1);
    assert.ok(d.flags.includes(FLAG_RECHAZO));
    const memoria = memoriaDeFlags(d.flags.filter((f) => f.startsWith(PREFIJO_MEMORIA)));
    assert.equal(memoria?.n, true, 'la memoria recuerda el «no»: no se le vuelve a ofrecer agendar');
  });

  it('una pregunta en un mensaje anterior no cambia el cierre del último: «no gracias» es un rechazo', () => {
    const d = rafaga(['¿cuánto vale el plan premium?', 'no gracias']);
    assert.equal(d.respuesta, TEXTO_CIERRE_RECHAZO);
    assert.ok(d.flags.includes('cierre_rechazo') && d.flags.includes(FLAG_RECHAZO), d.flags.join());
  });

  it('de salud + despedida al final: el texto de salud, entero (exento), sin cierre', () => {
    const d = rafaga(['me hice plan premium la semana pasada', 'tengo una mancha roja que me arde en la frente', 'gracias, buscaré otra opción']);
    assert.ok(d.flags.includes('escalado_tema_sensible'), d.flags.join());
    assert.ok(!d.flags.includes('despedida') && !d.flags.includes('despedida_rafaga'), d.flags.join());
    // (M-19): es una reacción tras un servicio hecho: el texto de salud de ese caso (pasa a una persona), entero.
    assert.equal(d.respuesta, TEXTO_INCIDENCIA_TRAS_SERVICIO, 'el texto de salud tal cual: naturalizar no lo recorta (exento)');
  });

  it('autorización pendiente + «no gracias, no autorizo»: se registra el rechazo de datos, sin cierre', () => {
    const d = rafaga(['hola', 'no gracias, no autorizo el servicio de mis datos'], { ...identificada, consentimiento: 'pendiente', identificada: false });
    assert.equal(d.consentimiento, 'rechazado');
    assert.ok(!d.flags.includes('despedida_rafaga') && !d.flags.includes('cierre_rechazo'), d.flags.join());
  });
});

describe('INT-AG · stickers (decisión del orquestador: el adjunto llega como `sticker`)', () => {
  it('un sticker y un texto en la misma ráfaga: se responde al texto, sin la marca de «archivo sin texto» para el equipo', async () => {
    const pasos: PasoEscenario[] = [
      { conversacion: '9287', texto: '', enS: 0, adjunto: ['sticker'] },
      { conversacion: '9287', texto: 'quiero info del servicio mensual', enS: 5 },
    ];
    const r = await correrConCola('defecto', pasos, { extra: ESPERA_25 });
    assert.equal(r.m.llamadas.filter((l) => l.metodo === 'enviar').length, 1);
    const respondido = r.filas.find((f) => f.estado === 'enviado');
    assert.ok(respondido, r.filas.map((f) => f.estado).join());
    assert.ok(!respondido.flags.includes('tambien_adjunto') && !respondido.flags.includes('adjunto_sticker'), respondido.flags.join());
    assert.ok(!r.m.llamadas.some((l) => l.metodo === 'sumarEtiquetas' && JSON.stringify(l.args).includes('adjunto-sin-texto')));
  });

  it('solo un sticker a mitad de conversación: nada que responder ', async () => {
    const r = await correrConCola('defecto', [{ conversacion: '9287', texto: '', enS: 0, adjunto: ['sticker'] }]);
    assert.equal(r.m.llamadas.filter((l) => l.metodo === 'enviar').length, 0);
    assert.deepEqual(r.turnos.map((t) => t.resultado), [{ estado: 'omitido', motivo: 'sticker' }]);
  });
});

describe('INT-AG · (c) la memoria de llega con la ráfaga', () => {
  /** Dos ráfagas que preguntan el valor de la asesoría: la segunda no lo repite entero (memoria `p`). */
  const pasos: PasoEscenario[] = [
    { conversacion: '9287', texto: 'hola', enS: 0 },
    { conversacion: '9287', texto: '¿cuánto vale la asesoría?', enS: 5 },
    { conversacion: '9287', texto: 'perdón', enS: 120 },
    { conversacion: '9287', texto: '¿cuánto vale la asesoría?', enS: 124 },
  ];
  const memorias = (flags: readonly string[]) => memoriaDeFlags(flags.filter((f) => f.startsWith(PREFIJO_MEMORIA)));


});
