/**
 * R11c · Q5 (verificación en vivo R11c, NG4, conv. 596): tras el traspaso a una persona, fuera de horario,
 * «es urgente, que me escriban ya» (sin nada del cuerpo) quedaba en silencio hasta el martes., opción C (decidida por
 * el equipo): una respuesta al momento, UNA vez por traspaso, con cuándo le escribe una persona y
 * «¿Me cuentas qué pasa?», con la nota y la etiqueta `pidio-urgente` (pidio-urgente.test.ts). Sin reasignar.
 * Nunca si una asesora ya tomó el control; en horario, como siempre. Todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { FLAG_URGENTE_TRAS_TRASPASO, pideAtencionUrgente, riesgoTrasTraspaso } from '../src/turnos/acuse-traspaso';
import { correr, leido, type SalidaPaso } from './apoyo-agenda';
import type { Montaje } from './e-buf-escenario';

/** Domingo, 9:00 a. m. de la ciudad del negocio: la próxima atención por chat es el martes (lunes festivo). */
const DOMINGO = new Date('2026-11-15T14:00:00Z');
const PRIMERO = 'quiero hablar con una asesora';
const URGENTE = 'es urgente, que me escriban ya';
// opción C (decidida por el equipo): cuándo escribe una persona y «¿Me cuentas qué pasa?».
// el traspaso es interno: sin cuándo atiende el equipo; queda «¿Me cuentas qué pasa?».
const RESPUESTA = /^¿Me cuentas qué pasa\?/;

describe('R11c · Q5: pide atención urgente sin nada del cuerpo', () => {
  it('pideAtencionUrgente lo reconoce (con faltas y sin tildes)', () => {
    for (const t of [URGENTE, 'es urgente', 'urgente!!', 'necesito que me escriban ya', 'porfa respondanme lo antes posible', 'q me escriban urgente', 'necesito que me contesten ya mismo', 'es urgentisimo', 'necesito que me atiendan con urgencia']) {
      assert.equal(pideAtencionUrgente(t), true, t);
      assert.equal(riesgoTrasTraspaso(t), null, t);
    }
  });

  it('«es una emergencia» lo toma antes F3 como urgencia (urgencias o 123), no este texto', () => {
    assert.equal(riesgoTrasTraspaso('es una emergencia, necesito hablar con alguien'), 'urgencia');
  });

  it('negativo: lo que no pide urgencia', () => {
    for (const t of ['ok gracias', '¿dónde quedan?', 'cuanto vale la asesoria', 'ya les escribo luego', 'no es urgente, cuando puedan', 'no hay afán', '¿el servicio de plan avanzado duele?']) {
      assert.equal(pideAtencionUrgente(t), false, t);
    }
  });
});

describe('R11c · Q5 en la conversación: tras el traspaso, fuera de horario', () => {
  const LECTURA = { chatwoot: { equipoEscaladoId: '7', usuariosTecnicos: ['99'], tokenLectura: 'lectura-doble' } };
  type Opciones = NonNullable<Parameters<typeof correr>[1]>;
  const opciones = (o: { extra?: Record<string, unknown>; despues?: Record<string, unknown>; enHorario?: boolean } = {}): Opciones => {
    let mm: Montaje | null = null;
    const releer = () =>
      mm?.llamadas.some((l) => l.metodo === 'abrir') ? { estado: 'open', asignada: null, recientes: [], ...(o.despues ?? {}) } : { estado: 'pending', asignada: null, recientes: [] };
    return {
      extra: { ...LECTURA, ...(o.extra ?? {}) },
      leerMensajes: async () => [],
      releer: releer as never,
      antes: async (x: Montaje) => {
        mm = x;
        if (!o.enHorario) relojAgenda.ahora = () => DOMINGO;
      },
    };
  };
  const pasos = async (textos: readonly string[], o: Parameters<typeof opciones>[0] = {}): Promise<SalidaPaso[]> => {
    const { salidas, m } = await correr([{ texto: PRIMERO }, ...textos.map((texto) => ({ texto, estadoChatwoot: 'open' as const }))], opciones(o));
    try {
      assert.equal(salidas[0]!.estado, 'escalado', salidas[0]!.flags.join(','));
      return salidas.slice(1);
    } finally {
      await m.cerrar();
    }
  };

  for (const info of [false, true]) {
    it(`NG4 (continuidad ${info ? 'encendida' : 'apagada'}): responde al momento qué pasa (sin cuándo escribe una persona), sin urgencias;  (C): la nota`, async () => {
      const [s] = await pasos([URGENTE], { extra: { infoTrasTraspaso: info } });
      assert.match(leido(s!), RESPUESTA, `${leido(s!)} | ${s!.flags.join(',')}`);
      assert.doesNotMatch(leido(s!), /acude a urgencias/);
      assert.ok(s!.flags.includes(FLAG_URGENTE_TRAS_TRASPASO), s!.flags.join(','));
      assert.deepEqual([s!.notas.length, s!.equipo.length, s!.abrir], [1, 0, 0]);
      assert.match(s!.notas[0]!, /pidió atención urgente fuera de horario/);
    });
  }

  it('una sola vez por traspaso: el segundo «es urgente» ya no se responde', async () => {
    const [a, b, c] = await pasos([URGENTE, 'es urgente por favor', 'necesito que me escriban ya']);
    assert.match(leido(a!), RESPUESTA);
    assert.equal(leido(b!), '');
    assert.equal(leido(c!), '');
  });

  it('un síntoma después sigue recibiendo su línea (F3)', async () => {
    const [a, b] = await pasos([URGENTE, 'me arde mucho la cara desde el plan de cuidado']);
    assert.match(leido(a!), RESPUESTA);
    assert.match(leido(b!), /acude a urgencias/);
  });

  it('negativo: una asesora ya le escribió: calla', async () => {
    const escribio = { recientes: [{ id: '80000', saliente: true, privado: false, remitenteTipo: 'user', remitenteId: '5' }] };
    const [s] = await pasos([URGENTE], { despues: escribio });
    assert.equal(leido(s!), '');
  });

  it('negativo: en horario, nada nuevo (una persona responde pronto)', async () => {
    const [s] = await pasos([URGENTE], { enHorario: true });
    assert.doesNotMatch(leido(s!), /¿Me cuentas qué pasa\?/);
  });

  it('negativo: una pregunta o una cortesía tras el traspaso no recibe este texto', async () => {
    const [a, b] = await pasos(['ok gracias', '¿el servicio de plan avanzado duele?']);
    assert.doesNotMatch(leido(a!), /¿Me cuentas qué pasa\?/);
    assert.doesNotMatch(leido(b!), /¿Me cuentas qué pasa\?/);
  });
});
