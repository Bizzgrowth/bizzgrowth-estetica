/**
 * , cableado en casos-turno.ts: lo que el validador y la salida ya esperaban y nadie rellenaba.
 *  · `citaConfirmada` y `estadoValidador` de `PeticionRedaccion` con el estado REAL de la agenda (F-03, C4);
 *  · `agendaPideDatos` para el antispam (F-10): un dato repetido que la agenda pidió no es ruido;
 * el nombre y los apellidos validados para `historialConLoEnviado`: está en d226-privacidad-resumen;
 *  · la memoria `agenda:nat=…` con un solo horizonte (F-06): el del historial del modelo, 24 h.
 * Todo sintético: ningún dato de un cliente real.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MensajeModelo, RespuestaModelo } from '../src/llm/cliente';
import { estadoCitaDe, estadoParaValidar, type PeticionRedaccion } from '../src/llm/agente-llm';
import { decidirSpam, huella, PREFIJO_HUELLA } from '../src/turnos/antispam';
import { agendaDeTurnos, agendaPideAlgo, estadoRealDeLaAgenda, HORAS_MEMORIA_CONVERSACION } from '../src/turnos/casos-turno';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido } from './apoyo-agenda';
import { INICIO_MS } from './e-buf-escenario';

const AHORA = new Date(INICIO_MS);
const conAgenda = () => dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA, diasCerrados: { '2026-11-02': 'festivo', '2026-11-16': 'festivo' } });
const pasos = (...textos: string[]) => textos.map((texto) => ({ texto }));
const QUIERE = 'quiero agendar una asesoría de plan premium';
const DATOS = 'Laura Gómez Pérez, CC 52323819, tengo 34 años';

describe('el estado REAL de la agenda para la guarda de la cita y el validador (F-03, C4)', () => {
  it('estadoRealDeLaAgenda (pura)', () => {
    assert.deepEqual(estadoRealDeLaAgenda({ motivo: 'agenda_ia_confirmada', flags: [] }, null, false), { citaConfirmada: true, estadoValidador: { agenda: 'confirmada' } });
    assert.deepEqual(estadoRealDeLaAgenda({ motivo: null, flags: [] }, null, true), { citaConfirmada: true, estadoValidador: { agenda: 'confirmada' } }, 'la última agenda terminó confirmada');
    assert.deepEqual(estadoRealDeLaAgenda({ motivo: null, flags: [] }, { enCurso: true, reservaIa: null }, true), {}, 'otra agenda en curso: lo deduce redactar');
    assert.deepEqual(estadoRealDeLaAgenda({ motivo: 'agenda_ia_sin_datos', flags: [] }, null, false), { estadoValidador: { agenda: 'apartada_para_asesora' } });
    assert.deepEqual(estadoRealDeLaAgenda({ motivo: null, flags: ['agenda_ia:pide_confirmar=r-1'] }, null, false), { estadoValidador: { agenda: 'esperando_confirmacion' } });
    assert.deepEqual(estadoRealDeLaAgenda({ motivo: null, flags: ['agenda_ia:ofrecida=2026-10-27T12:00:00-05:00'] }, null, false), { estadoValidador: { agenda: 'ofreciendo' } });
    assert.deepEqual(estadoRealDeLaAgenda({ motivo: null, flags: ['agenda_ia:pide_datos'] }, null, false), { estadoValidador: { agenda: 'pidiendo_datos' } });
    assert.deepEqual(estadoRealDeLaAgenda({ motivo: null, flags: ['precio_bloqueado'] }, null, false), {});
    // Lo que llega a redactar manda sobre lo deducido del texto del motor.
    const pet = { respaldo: 'Con gusto te cuento.', agenda: null, ...estadoRealDeLaAgenda({ motivo: null, flags: [] }, null, true) } as Pick<PeticionRedaccion, 'citaConfirmada' | 'respaldo' | 'agenda' | 'estadoValidador'>;
    assert.equal(estadoCitaDe(pet), 'confirmada');
    assert.equal(estadoParaValidar({ ...pet, ofertaAgendaIa: undefined, agendaIaConfirma: true, traspaso: false }, false).agenda, 'confirmada');
  });

  it('de punta a punta: con la cita ya confirmada por la IA, el modelo puede decirlo (no sale «No puedo confirmar la cita por aquí»)', async () => {
    const doble = conAgenda();
    const DICE = 'Sí 🌸 Tu asesoría quedó confirmada para mañana a las 12:00 p. m. Te esperamos.';
    const peticiones: MensajeModelo[][] = [];
    const modeloCompleto = (m: MensajeModelo[]): RespuestaModelo => {
      peticiones.push(m);
      return { mensaje: { role: 'assistant', content: DICE }, tokensEntrada: 1, tokensSalida: 1 };
    };
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS, 'sí'), { crmExtra: doble.crm, modeloCompleto });
    try {
      assert.equal(salidas[3]!.motivo, 'agenda_ia_confirmada', leido(salidas[3]!));
      await m.casos.devolverAlBot('9281', true);
      const t = m.trabajo({ conversacion: '9281', texto: '¿entonces mi cita quedó confirmada?', enS: 900 } as never, '79301');
      await m.rafaga.anotar(t.conversacionId, t.mensajeId, t.texto, Date.parse(t.creadoEn ?? '') || Date.now());
      const antes = m.llamadas.length;
      const antesModelo = peticiones.length;
      await m.casos.procesar(t);
      const enviado = m.llamadas.slice(antes).filter((l) => l.metodo === 'enviar').map((l) => String(l.args[0])).join('\n');
      assert.ok(peticiones.length > antesModelo, 'redactó el modelo');
      assert.doesNotMatch(enviado, /No puedo confirmar la cita por aquí/, enviado);
      assert.match(enviado, /quedó confirmada/, enviado);
    } finally {
      await m.cerrar();
    }
  });
});

describe('el antispam sabe que la agenda está pidiendo algo (F-10)', () => {
  const marca = (t: string) => `${PREFIJO_HUELLA}${huella(t)}`;
  it('agendaPideAlgo (pura): por los turnos decididos, aunque el último respondido fuera del modelo', () => {
    const pide = { estado: 'enviado', flags: ['agenda', 'agenda_en_curso', 'agenda_ia:apartada', 'agenda_ia:reserva=r-1', 'agenda_ia:inicio=2026-10-27T12:00:00-05:00', 'agenda_ia:pide_datos', 'agenda_pregunta:perfil'] };
    const modelo = { estado: 'enviado', flags: ['llm'] };
    assert.equal(agendaPideAlgo([modelo, pide]), true);
    assert.equal(agendaPideAlgo([{ estado: 'omitido', flags: ['agenda_en_curso', 'agenda_pregunta:perfil'] }]), false, 'los omitidos no cuentan');
    assert.equal(agendaPideAlgo([modelo]), false);
    assert.equal(agendaPideAlgo([{ estado: 'enviado', flags: ['agenda', 'agenda_completa', 'agenda_ia:confirmada'] }, pide]), false, 'la agenda ya terminó');
  });
  it('con la agenda pidiendo datos, el mismo mensaje tres veces no se calla; sin ella, solo si no tiene contenido', () => {
    const repetido = (texto: string) => [
      { estado: 'enviado', flags: [marca(texto), 'llm'], haceMin: 1 },
      { estado: 'enviado', flags: [marca(texto), 'llm'], haceMin: 2 },
    ];
    // R4 (H10): un dato (una edad) nunca se calla por repetirse; un saludo solo, sí, salvo que la agenda pida algo.
    assert.equal(decidirSpam('tengo 34 años', null, repetido('tengo 34 años')).omitir, null, 'una edad no es ruido');
    assert.notEqual(decidirSpam('hola', null, repetido('hola')).omitir, null, 'sin saber de la agenda: ruido');
    assert.equal(decidirSpam('hola', null, repetido('hola'), { agendaPideDatos: true }).omitir, null);
  });
});

describe('la memoria `agenda:nat=…` con un solo horizonte (F-06)', () => {
  it('HORAS_MEMORIA_CONVERSACION es el olvido del historial del modelo (24 h)', () => {
    assert.equal(HORAS_MEMORIA_CONVERSACION, 24);
  });
  it('agendaDeTurnos (pura): con `memoriaDe`, la memoria sale solo de esos turnos (los de las últimas 24 h)', () => {
    const vieja = 'agenda:nat=m:3;o:2;p:1;n:0;q:1;u:0;k:-1;h:abc';
    const nueva = 'agenda:nat=m:5;o:4;p:0;n:0;q:1;u:0;k:-1;h:def';
    const filas = [{ flags: ['llm'] }, { flags: [vieja, 'agenda:servicio=plan premium'] }];
    assert.equal(agendaDeTurnos(filas)?.memoria?.p, true, 'sin horizonte: la de 72 h, como antes');
    const sinRecientes = agendaDeTurnos(filas, undefined, { memoriaDe: [] });
    assert.equal(sinRecientes?.memoria ?? null, null, 'nada en 24 h: sin memoria (el modelo tampoco lo ve en su historial)');
    assert.equal(sinRecientes?.servicio, 'plan premium', 'lo demás de la agenda sigue con su horizonte');
    assert.equal(agendaDeTurnos([{ flags: [nueva] }, ...filas], undefined, { memoriaDe: [{ flags: [nueva] }] })?.memoria?.m, 5);
  });
});
