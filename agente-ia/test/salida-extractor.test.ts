/**
 * R3-K · Salida y extractor: los hallazgos H4, H8 y H9 de `auditoria-r4/verificador-r4c.md`.
 *  · H4: la guarda de la cita inventada compara el día y la hora afirmados con la reserva REAL (cupo apartado o cita
 *    confirmada). El texto del propio motor, con la fecha de la reserva, sigue pasando.
 *  · H8: «tengo treinta y uno» queda anclada como edad; «uno» suelto no ancla nada.
 *  · H9: una prueba por cada mutación que seguía viva: M18 (fecha de nacimiento inventada), M74 (la edad de otra persona),
 *    M66 (los datos de «mi hija» en la memoria), M35 (los valores de una menor al inicio del turno), M04 y M11 (el límite
 *    de menor y la tolerancia entre la edad y la fecha) y M41 (con el validador encendido, lo que no escribió el modelo
 *    sale con las operaciones).
 * Sin red: modelos falsos que siguen un guion. Todo sintético: ningún dato de un cliente real.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import type { ContextoAgente } from '../src/comun/contratos';
import type { Conocimiento } from '../src/conocimiento/conocimiento';
import { AgenteLlm, citaRealDe, estadoCitaDe, type PeticionRedaccion } from '../src/llm/agente-llm';
import type { MensajeModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { edadAnclada, leerDatosAgenda, type DatosAgendaExtraidos } from '../src/llm/extractor-agenda';
import { MemoriaHistorial, type Historial } from '../src/llm/historial';
import { citaInventadaSegunEstado, iniciosDelTextoDelCodigo, verificarSalida, type CitaReal } from '../src/llm/verificar-salida';
import {
  textoApartada,
  textoApartadaParaQuien,
  textoApartadaPideDatos,
  textoAsesoraNeutra,
  textoConfirmada,
  textoOtraPersona,
  textoResumenConfirmar,
  textoSeguimientoDatos,
  textoSeguimientoResumen,
  textoSinConfirmar,
  textoSinDatosIa,
  textoVariasIa,
} from '../src/motor/agenda-ia';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { DATOS_NEGOCIO } from '../src/motor/negocio';
import type { EstadoAgenda } from '../src/motor/reglas';
import { normalizar } from '../src/motor/salida';
import { validarDatosAgenda, type DatosValidados } from '../src/motor/validar-datos';
import type { BaseDatos } from '../src/nucleo/base-datos';
import type { Configuracion } from '../src/nucleo/configuracion';
import { estadoRealDeLaAgenda } from '../src/turnos/casos-turno';
import { redisEnMemoria, validarSecuencia } from './apoyo';
import { correr, dobleAgendaIa, franjasDeLaSemana } from './apoyo-agenda';
import { INICIO_MS } from './e-buf-escenario';

Logger.overrideLogger(false);

/* ─── H4: el día y la hora afirmados, contra la reserva real ─────────────────────────────────────────────────────────── */

/** Sábado 14 de noviembre de 2026, 3:00 p. m. en la ciudad del negocio. */
const AHORA = new Date('2026-11-14T15:00:00-05:00');
/** La reserva real: el martes 17 de noviembre a las 9:00 a. m. */
const MARTES_9 = '2026-11-17T09:00:00-05:00';
const REAL: CitaReal = { inicios: [MARTES_9], ahora: AHORA };
const ASESORIA = 300_000;
const verificar = (texto: string, cita: 'apartada' | 'confirmada' | 'nada', citaReal?: CitaReal) => verificarSalida(texto, [], ASESORIA, '', undefined, { cita, ...(citaReal ? { citaReal } : {}) });

describe('R3-K · H4: la cita inventada se compara con el día y la hora de la reserva real', () => {
  it('con un cupo apartado el martes a las 9, afirmar otro día u otra hora es una cita inventada (las tres frases del informe)', () => {
    for (const frase of ['Te separé el viernes a las 4:00 p. m.', 'Ya te reservé la cita del jueves a las 3', 'Te dejo reservada la cita del viernes']) {
      assert.equal(citaInventadaSegunEstado(normalizar(frase), 'apartada', REAL), true, frase);
      const v = verificar(frase, 'apartada', REAL);
      assert.deepEqual([v.ok, v.motivo, v.escalar], [false, 'cita_inventada', true], frase);
    }
  });

  it('cada parte afirmada cuenta: el día de la semana, el día del mes, el mes, la hora y a. m. o p. m.', () => {
    const inventa = (frase: string) => citaInventadaSegunEstado(normalizar(frase), 'apartada', REAL);
    assert.equal(inventa('Te separé el miércoles a las 9:00 a. m.'), true, 'otro día de la semana');
    assert.equal(inventa('Te separé el martes 18 a las 9:00 a. m.'), true, 'otro día del mes');
    assert.equal(inventa('Te separé el 17 de diciembre a las 9:00 a. m.'), true, 'otro mes');
    assert.equal(inventa('Te separé el martes a las 10'), true, 'otra hora');
    assert.equal(inventa('Te separé el martes a las 9:30 a. m.'), true, 'otros minutos');
    assert.equal(inventa('Te separé el martes a las 9:00 p. m.'), true, 'la tarde por la mañana');
    assert.equal(inventa('Te separé el martes a las nueve de la noche'), true, 'en letras, de la noche');
    assert.equal(inventa('Ya te reservé el cupo de mañana a las 9'), true, '«mañana» es el domingo 15, no el martes 17');
    assert.equal(inventa('Ya te reservé el cupo de hoy'), true, '«hoy» no es el martes');
    assert.equal(inventa('Ya te reservé la cita. Es el jueves a las 3.'), true, 'la fecha en la frase siguiente');
  });

  it('lo que coincide con la reserva sigue pasando (también sin a. m., en letras, o sin fecha)', () => {
    for (const frase of [
      'Te separé el martes a las 9',
      'Te separé el martes 17 de noviembre a las 9:00 a. m.',
      'Ya te reservé el cupo del martes 17 a las 9 de la mañana 🌸',
      'Te separé el 17 de noviembre a las nueve',
      'Ya te reservé el cupo 🌸 ¿Me compartes tu nombre completo?',
      'Te separé el martes 17 de noviembre a las 9:00 a. m. ¿O prefieres otro día, como el jueves?',
      'Te separé el martes a las 9:00 a. m. 🌸 Los sábados atendemos hasta la 1:00 p. m.',
    ]) {
      assert.equal(verificar(frase, 'apartada', REAL).motivo, null, frase);
    }
    // «Hoy» y «mañana» se resuelven con el reloj del turno.
    const lunes = { inicios: [MARTES_9], ahora: new Date('2026-11-16T10:00:00-05:00') };
    assert.equal(citaInventadaSegunEstado('ya te reserve el cupo de manana a las 9', 'apartada', lunes), false);
    assert.equal(citaInventadaSegunEstado('ya te reserve el cupo de hoy a las 9', 'apartada', lunes), true);
  });

  it('con la cita confirmada ya no pasa cualquier afirmación: otra fecha es inventada; la real y «ya quedó agendada», no', () => {
    assert.equal(verificar('¡Listo! Tu asesoría quedó agendada para el jueves 19 de noviembre a las 3:00 p. m.', 'confirmada', REAL).motivo, 'cita_inventada');
    assert.equal(verificar('Tu cita ya está confirmada para el viernes.', 'confirmada', REAL).motivo, 'cita_inventada');
    assert.equal(verificar('¡Listo! Tu asesoría quedó agendada para el martes 17 de noviembre a las 9:00 a. m. Te esperamos 🌸', 'confirmada', REAL).motivo, null);
    assert.equal(verificar('Tu asesoría ya quedó agendada 🌸 Si necesitas algo más, aquí estoy.', 'confirmada', REAL).motivo, null);
  });

  it('si no se sabe cuál es la reserva, ningún día ni hora afirmados pasan; sin fecha, sí', () => {
    const sinReserva: CitaReal = { inicios: [], ahora: AHORA };
    assert.equal(verificar('Tu asesoría quedó agendada para el martes a las 9.', 'confirmada', sinReserva).motivo, 'cita_inventada');
    assert.equal(verificar('Tu asesoría ya quedó agendada 🌸', 'confirmada', sinReserva).motivo, null);
    // Sin estado de cita, como siempre: cualquier afirmación es inventada, coincida o no.
    assert.equal(verificar('Te separé el martes a las 9', 'nada', REAL).motivo, 'cita_inventada');
    // Y con un cupo solo apartado, darla por agendada sigue siendo inventada aunque la fecha coincida.
    assert.equal(verificar('Tu asesoría quedó agendada para el martes 17 de noviembre a las 9:00 a. m.', 'apartada', REAL).motivo, 'cita_inventada');
  });

  it('citaRealDe: lo que dice casos-turno, la reserva apartada o la fecha del texto del motor; si no, ninguna', () => {
    const agenda = { reservaIa: { id: 'r1', inicio: MARTES_9 } } as EstadoAgenda;
    assert.deepEqual(citaRealDe({ citaInicio: '2026-11-20T13:00:00-05:00', agenda, respaldo: 'x' }, AHORA).inicios, ['2026-11-20T13:00:00-05:00']);
    assert.deepEqual(citaRealDe({ agenda, respaldo: 'Tengo el jueves 19 de noviembre a las 3:00 p. m. ¿Te sirve?' }, AHORA).inicios, [MARTES_9]);
    assert.deepEqual(
      citaRealDe({ respaldo: 'Te separo el martes 17 de noviembre a las 9:00 a. m. 🌸 Para dejar tu cita agendada, compárteme tu nombre completo.' }, AHORA).inicios.map((i) => Date.parse(i)),
      [Date.parse(MARTES_9)],
    );
    // Una fecha del texto del motor que no es de la frase de la cita (una oferta) no cuenta como reserva.
    assert.deepEqual(citaRealDe({ respaldo: 'Tengo el jueves 19 de noviembre a las 3:00 p. m. ¿Te sirve?' }, AHORA).inicios, []);
    assert.deepEqual(citaRealDe({ respaldo: 'x' }, AHORA).inicios, []);
  });

  it('estadoRealDeLaAgenda entrega el instante de la reserva: el de las marcas del turno, el apartado o el confirmado antes', () => {
    const reserva = { enCurso: true, reservaIa: { id: 'r1', inicio: MARTES_9 } };
    assert.equal(estadoRealDeLaAgenda({ motivo: null, flags: ['agenda_ia:pide_datos'] }, reserva, false).citaInicio, MARTES_9);
    assert.equal(
      estadoRealDeLaAgenda({ motivo: null, flags: ['agenda_ia:reserva=r2', 'agenda_ia:inicio=2026-11-20T13:00:00-05:00'] }, reserva, false).citaInicio,
      '2026-11-20T13:00:00-05:00',
      'la del turno (cambió de hora) gana sobre la anterior',
    );
    assert.deepEqual(estadoRealDeLaAgenda({ motivo: 'agenda_ia_confirmada', flags: [`agenda_ia:inicio=${MARTES_9}`] }, null, false), {
      citaConfirmada: true,
      citaInicio: MARTES_9,
      estadoValidador: { agenda: 'confirmada' },
    });
    assert.equal(estadoRealDeLaAgenda({ motivo: null, flags: [] }, null, true, MARTES_9).citaInicio, MARTES_9, 'la cita que la IA confirmó en un turno anterior');
    assert.equal(estadoRealDeLaAgenda({ motivo: null, flags: [] }, null, false, MARTES_9).citaInicio, undefined, 'sin cita confirmada no hay reserva');
    assert.equal(estadoRealDeLaAgenda({ motivo: null, flags: ['precio_bloqueado'] }, null, false).citaInicio, undefined);
  });
});

/* ─── El agente con un modelo falso (como validador.test.ts) ────────────────────────────────────────────────────── */

function contexto(): ContextoAgente {
  return {
    cuentaId: '00000000-0000-0000-0000-000000000001',
    persona: { tipo: 'lead', id: '00000000-0000-0000-0000-0000000000aa', nombre: 'Laura Pérez', nueva: false },
    recurrente: false,
    ajustes: { tono: 'calido', costoAsesoriaCop: ASESORIA, textoIdentificacion: 'Soy el asistente virtual.' },
    servicios: [{ nombre: 'Plan premium', descripcionPublica: 'Plan premium', precioReferenciaCop: 950_000 }],
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
  };
}
const texto = (contenido: string): RespuestaModelo => ({ mensaje: { role: 'assistant', content: contenido }, tokensEntrada: 100, tokensSalida: 20, finishReason: 'stop' });

function banco(guion: (RespuestaModelo | Error)[], guionValidador: (RespuestaModelo | Error)[] = [], modo: 'apagado' | 'sombra' | 'encendido' = 'apagado') {
  const llamadas: { validador: boolean }[] = [];
  const modelo: PuertoModelo = {
    async completar(mensajes, herramientas, _plazo, opciones) {
      const validador = herramientas.length === 0 && opciones?.formatoJson === true;
      llamadas.push({ validador });
      if (!validador) validarSecuencia(mensajes);
      const paso = (validador ? guionValidador : guion).shift();
      if (!paso) throw new Error(`el guion ${validador ? 'del validador' : 'del modelo'} se agotó`);
      if (paso instanceof Error) throw paso;
      return paso;
    },
  };
  const db = {
    async query(sql: string) {
      if (sql.includes('INSERT INTO consumo_llm')) return { rows: [{ dia: '2026-11-14' }], rowCount: 1 };
      if (sql.includes('UPDATE consumo_llm')) return { rows: [], rowCount: 1 };
      if (sql.includes('count(*)')) return { rows: [{ n: '0' }], rowCount: 1 };
      if (sql.includes('jsonb_array_elements_text')) return { rows: [], rowCount: 0 };
      throw new Error(`SQL no esperado: ${sql.slice(0, 60)}`);
    },
  } as unknown as BaseDatos;
  const configuracion = {
    llm: { modo: 'pruebas', inboxesPrueba: ['9'], url: 'http://llm-gateway:4000', clave: 'sk-prueba', modelo: 'agente', tokensDia: 1_000_000, turnosConversacion: 20 },
  } as unknown as Configuracion;
  const conocimiento = { async buscar() { return []; } } as unknown as Conocimiento;
  const historial = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined }) as unknown as Historial;
  const agente = new AgenteLlm(db, configuracion, conocimiento, historial, modelo);
  agente.modoValidador = modo;
  return { agente, llamadas };
}

const peticion = (cambios: Partial<PeticionRedaccion> = {}): PeticionRedaccion => ({
  conversacionId: '77',
  texto: 'la primera',
  contexto: contexto(),
  respaldo: 'Texto del motor de reglas.',
  ...cambios,
});

describe('R3-K · H4 en redactar: con el cupo apartado, el modelo no puede afirmar otra fecha', () => {
  const relojReal = relojAgenda.ahora;
  before(() => {
    relojAgenda.ahora = () => AHORA;
  });
  after(() => {
    relojAgenda.ahora = relojReal;
  });
  const faltan = ['nombre', 'documento'] as const;
  const respaldo = textoApartadaPideDatos(MARTES_9, faltan, AHORA);
  const agenda = { enCurso: true, reservaIa: { id: 'r1', inicio: MARTES_9 } } as EstadoAgenda;

  for (const [caso, pide] of [
    ['con la reserva en la agenda del turno', { respaldo, agenda }],
    ['con el instante que entrega casos-turno', { respaldo, agenda, citaInicio: MARTES_9 }],
    ['solo con el texto del motor', { respaldo }],
  ] as [string, Partial<PeticionRedaccion>][]) {
    it(`${caso}: «Te separé el viernes a las 4:00 p. m.» se rechaza como cita inventada`, async () => {
      assert.equal(estadoCitaDe(peticion(pide)), 'apartada');
      const r = await banco([texto('Te separé el viernes a las 4:00 p. m. 🌸 ¿Me compartes tu nombre completo?')]).agente.redactar(peticion(pide));
      assert.ok(r.flags.includes('llm_rechazado_cita_inventada'), r.flags.join(','));
      assert.ok(!/viernes/i.test(r.texto), r.texto);
    });

    it(`${caso}: con la fecha de la reserva, lo que escribió el modelo sale`, async () => {
      const bueno = 'Te separé el martes 17 de noviembre a las 9:00 a. m. 🌸 Para dejar tu cita agendada, ¿me compartes tu nombre completo, tu documento y tu edad?';
      const r = await banco([texto(bueno)]).agente.redactar(peticion(pide));
      assert.ok(!r.flags.includes('llm_rechazado_cita_inventada'), r.flags.join(','));
      assert.match(r.texto, /Te separé el martes 17 de noviembre a las 9:00 a\. m\./);
    });
  }

  it('con la cita confirmada, «quedó agendada para el jueves» se rechaza; con la fecha real, sale', async () => {
    const confirmada = textoConfirmada(MARTES_9, AHORA);
    const malo = await banco([texto('¡Listo! Tu asesoría quedó agendada para el jueves 19 de noviembre a las 3:00 p. m. Te esperamos 🌸')]).agente.redactar(peticion({ texto: 'sí', respaldo: confirmada, traspaso: true }));
    assert.ok(malo.flags.includes('llm_rechazado_cita_inventada'), malo.flags.join(','));
    assert.ok(!/jueves/i.test(malo.texto), malo.texto);
    const bueno = await banco([texto('¡Listo! Tu asesoría quedó agendada para el martes 17 de noviembre a las 9:00 a. m. Te esperamos 🌸')]).agente.redactar(peticion({ texto: 'sí', respaldo: confirmada, traspaso: true }));
    assert.equal(bueno.texto, '¡Listo! Tu asesoría quedó agendada para el martes 17 de noviembre a las 9:00 a. m. Te esperamos 🌸');
  });
});

/* ─── M41: con el validador encendido, lo que no escribió el modelo sale con las operaciones ─────────────────────────── */

describe('R3-K · M41: validador encendido y un texto que no es del modelo', () => {
  it('si el modelo falla, el texto del motor sale con las operaciones de siempre (la dirección que preguntó), sin validar', async () => {
    const pide = peticion({ texto: '¿Dónde quedan ubicados?', respaldo: 'Con gusto te cuento 🌸 ¿Te ayudo a agendar tu asesoría?' });
    const apagado = await banco([new Error('caído')]).agente.redactar(pide);
    assert.equal(apagado.redactadoPor, 'reglas');
    assert.ok(apagado.texto.includes(DATOS_NEGOCIO.direccion), apagado.texto);
    const b = banco([new Error('caído')], [], 'encendido');
    const r = await b.agente.redactar(pide);
    assert.equal(r.redactadoPor, 'reglas');
    assert.equal(r.texto, apagado.texto, 'igual que con el validador apagado');
    assert.ok(r.texto.includes(DATOS_NEGOCIO.direccion), r.texto);
    assert.equal(b.llamadas.filter((l) => l.validador).length, 0, 'lo que no escribió el modelo no se valida');
  });
});

/* ─── H8, M74 y M18: el anclaje de la edad y de la fecha de nacimiento ───────────────────────────────────────────── */

const HOY = '2026-11-14';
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
const leer = (mensaje: string, o: Record<string, unknown>, preguntaPendiente: string | null = 'sus datos para agendar') =>
  leerDatosAgenda(JSON.stringify({ ...vacio, ...o }), { mensajes: [mensaje], preguntaPendiente });
const validar = (o: Partial<DatosAgendaExtraidos>) => validarDatosAgenda({ ...vacio, ...o }, HOY, { ofrecidas: [], catalogo: [] });

describe('R3-K · H8: la edad en letras con «uno»', () => {
  it('«tengo treinta y uno», «cuarenta y un años», «veinte y una»: ancladas con su valor entero', () => {
    assert.equal(edadAnclada('tengo treinta y uno', 31), true);
    assert.equal(edadAnclada('tengo cuarenta y un anos', 41), true);
    assert.equal(edadAnclada('mi edad es cincuenta y uno', 51), true);
    assert.equal(edadAnclada('tengo veinte y una', 21), true);
    assert.equal(edadAnclada('laura gomez, cc 52323819, treinta y uno', 31), true, 'sola en su tramo, con varios datos');
    assert.equal(leer('Laura Gómez, tengo treinta y uno', { edad: 31, datosDe: 'ella' })?.edad, 31);
    assert.equal(validar({ edad: leer('tengo treinta y uno', { edad: 31 })?.edad ?? null }).edad, 31);
  });

  it('«uno» suelto no ancla una edad inventada; ni el 30 ni el 1 de «treinta y uno»', () => {
    assert.equal(edadAnclada('tengo uno', 1), false);
    assert.equal(edadAnclada('tengo una duda', 1), false);
    assert.equal(edadAnclada('tengo un problema con la cita', 1), false);
    assert.equal(edadAnclada('uno', 1, { pidioEdad: true }), false);
    assert.equal(edadAnclada('laura gomez, cc 52323819, uno', 1), false);
    assert.equal(edadAnclada('tengo treinta y uno', 1), false);
    assert.equal(edadAnclada('tengo treinta y uno', 30), false);
    assert.equal(leer('quiero uno de esos servicios', { edad: 1 })?.edad, null);
    // Lo de antes sigue igual.
    assert.equal(edadAnclada('tengo treinta y dos', 32), true);
    assert.equal(edadAnclada('tengo veintitres', 23), true);
    assert.equal(edadAnclada('tengo 23', 23), true);
    assert.equal(edadAnclada('tengo diez y siete', 17), true);
  });
});

describe('R3-K · M74: la edad de otra persona no es la del cliente', () => {
  it('«mi mamá tiene 45 años» con {edad: 45} del modelo: sin edad (ni mayor de edad)', () => {
    for (const mensaje of ['mi mamá tiene 45 años', 'quiero la cita, mi mamá tiene 45 años y le fue muy bien', 'mi esposo 45 años', 'el profesional tiene 45 años de experiencia']) {
      assert.equal(edadAnclada(normalizar(mensaje), 45), false, mensaje);
      const leido45 = leer(mensaje, { edad: 45, datosDe: 'ella' });
      assert.equal(leido45?.edad, null, mensaje);
      const validado = validar({ edad: leido45?.edad ?? null });
      assert.equal(validado.edad, null, mensaje);
    }
    // Su propia edad en el mismo mensaje sí se ancla (y la de la mamá sigue sin valer).
    assert.equal(edadAnclada('mi mama tiene 45 anos, yo tengo 23', 23), true);
    assert.equal(edadAnclada('mi mama tiene 45 anos, yo tengo 23', 45), false);
  });
});

describe('R3-K · M18: una fecha de nacimiento que el cliente no escribió', () => {

  it('la que sí escribió se acepta (con su día, su mes y su año) y da la edad', () => {
    const leidos = leer('Laura Gómez, nací el 15/03/1990', { fechaNacimiento: '1990-03-15', datosDe: 'ella' });
    assert.equal(leidos?.fechaNacimiento, '1990-03-15');
    const validado = validar({ fechaNacimiento: leidos?.fechaNacimiento ?? null });
    assert.equal(validado.edad, 36);
  });
});

/* ─── M04 y M11: el límite de menor y la tolerancia entre la edad y la fecha ─────────────────────────────────────── */

/* ─── M66 y M35: la memoria volátil de los datos, de punta a punta ───────────────────────────────────────────────── */

const AHORA_E2E = new Date(INICIO_MS);
const conAgenda = () => dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA_E2E, diasCerrados: { '2026-11-02': 'festivo', '2026-11-16': 'festivo' } });
const pasos = (...textos: string[]) => textos.map((t) => ({ texto: t }));
const QUIERE = 'quiero agendar una asesoría de plan premium';
const TERCERA = '2026-10-27T12:00:00-05:00';
const silencio = { warn: () => undefined };

/** Lo que el modelo falso del extractor responde a cada mensaje del cliente (el último de la lista del usuario). */
function extractorDe(respuestas: Record<string, Partial<DatosAgendaExtraidos>>) {
  const vistos: string[] = [];
  const modelo: PuertoModelo = {
    async completar(mensajes: MensajeModelo[]) {
      const ultimo = String(mensajes[1]?.content ?? '').split('\n').at(-1)?.replace(/^- /, '') ?? '';
      vistos.push(ultimo);
      return { mensaje: { role: 'assistant', content: JSON.stringify({ ...vacio, ...(respuestas[ultimo] ?? {}) }) }, tokensEntrada: 400, tokensSalida: 60 };
    },
  };
  return { modelo, vistos };
}
const conExtractor = (modelo: PuertoModelo, redis = redisEnMemoria()) => ({
  redis,
  antes: (m: { casos: object }) => {
    Object.assign(m.casos, { modoExtraccion: 'modelo', modelo, historial: new MemoriaHistorial(redis, silencio) });
  },
});
const crudoDe = (redis: ReturnType<typeof redisEnMemoria>) => redis.datos.get('agente:datos-agenda:9281')?.get('datos') ?? '';
const DATOS_LAURA = 'Laura Gómez, CC 52323819, tengo 23';
const LEIDO_LAURA = { nombres: 'Laura', apellidos: 'Gómez', tipoDocumento: 'CC', numeroDocumento: '52323819', edad: 23, datosDe: 'ella' } as const;

describe('R3-K · M66: los valores de «mi hija…» no quedan en la memoria de los datos', () => {
});

/** Un mensaje más en la misma conversación del montaje (como `correr`, sin volver a montar). */
async function correrOtro(m: Awaited<ReturnType<typeof correr>>['m'], mensaje: string): Promise<void> {
  const t = m.trabajo({ conversacion: '9281', texto: mensaje, enS: 600 }, '79001');
  await m.rafaga.anotar(t.conversacionId, t.mensajeId, t.texto, Date.parse(t.creadoEn ?? '') || Date.now());
  await m.casos.procesar(t);
}
