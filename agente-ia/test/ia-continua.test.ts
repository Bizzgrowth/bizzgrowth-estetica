/**
 * «La IA continúa»: el botón de la caja de respuesta de Chatwoot que hace que la IA retome la
 * conversación y responda ya lo que el cliente espera (`src/turnos/ia-continua.ts`, `src/http/ia-continua.ts`).
 *
 * Cada regla tiene una prueba que falla si se quita: qué cuenta como «sin responder», el orden etiqueta → pending,
 * que la asignación no se toca, la traza (nota con quién y cuándo), el candado del doble clic, la llave del turno (la
 * misma que «Que siga la IA»), que el turno pasa por las reglas de siempre, y que un mensaje que la IA ya atiende no
 * se responde dos veces (también en `razonParaNoRetomar`, casos-turno.ts).
 *
 * Todo sintético: ni nombres ni teléfonos reales («Persona», «Asesora [EJEMPLO]», +570000000000).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ControladorIaContinua, validarPeticionIaContinua } from '../src/http/ia-continua';
import { GuardiaServicioAgente } from '../src/http/prompt-interno';
import type { TrabajoTurno } from '../src/turnos/casos-turno';
import { clasificar, trabajoDeRetoma } from '../src/turnos/evento';
import type { MensajeHistorial } from '../src/turnos/historial-chatwoot';
import {
  CANDADO_IA_CONTINUA_MS,
  decidirIaContinua,
  ESTADOS_EN_CURSO,
  IaContinua,
  notaIaContinua,
  TEXTOS_IA_CONTINUA,
  type DevolverAlBot,
} from '../src/turnos/ia-continua';
import type { PuertoChatwoot } from '../src/turnos/puertos';
import { basePGlite } from './apoyo';
import { montar, type Montaje } from './e-buf-escenario';

const AHORA = Date.parse('2026-10-31T15:00:00Z');
const QUIEN = { chatwootUsuarioId: 7, nombre: 'Asesora [EJEMPLO]' };

function mensaje(id: number, tipo: 0 | 1 | 2 | 3, texto: string, o: Partial<MensajeHistorial> = {}): MensajeHistorial {
  return { id, tipo, privado: false, texto, creadoEnMs: AHORA - 600_000 + id, remitenteTipo: tipo === 0 ? 'contact' : 'user', remitenteId: tipo === 0 ? '77' : '5', estado: 'sent', adjuntos: [], ...o };
}
const sinTurnos = { propio: null, retoma: null };

describe('«La IA continúa» · qué hay sin responder (decidirIaContinua, pura)', () => {
  it('U-2: si el turno que lo retoma sigue en curso (p. ej., el webhook «Que siga la IA»), dice «en curso», no «ya retomado»', () => {
    const msgs = [mensaje(10, 1, 'Hola'), mensaje(11, 0, '¿cuánto dura la asesoría?')];
    assert.equal(decidirIaContinua(msgs, { propio: null, retoma: 'redactando' }, AHORA).resultado, 'en_curso');
    assert.equal(decidirIaContinua(msgs, { propio: null, retoma: 'omitido' }, AHORA).resultado, 'ya_retomado');
  });

  it('lo último es del cliente con texto: responde ese mensaje', () => {
    const d = decidirIaContinua([mensaje(10, 1, 'Hola, ¿en qué te ayudo?'), mensaje(11, 0, '¿cuánto dura la asesoría?')], sinTurnos, AHORA);
    assert.equal(d.resultado, 'respondera');
    assert.equal(d.mensaje?.id, 11);
  });

  it('lo último es del negocio (asesora, bot o plantilla): solo se reactiva', () => {
    assert.equal(decidirIaContinua([mensaje(10, 0, 'hola'), mensaje(11, 1, 'Hola 🌸')], sinTurnos, AHORA).resultado, 'sin_pendientes');
    assert.equal(decidirIaContinua([mensaje(10, 0, 'hola'), mensaje(11, 3, 'plantilla')], sinTurnos, AHORA).resultado, 'sin_pendientes');
    assert.equal(decidirIaContinua([], sinTurnos, AHORA).resultado, 'sin_pendientes');
  });

  it('una nota privada, una actividad o un saliente que WhatsApp rechazó NO son respuesta (lección M7 de una instalación real)', () => {
    const base = [mensaje(10, 0, '¿tienen parqueadero?')];
    assert.equal(decidirIaContinua([...base, mensaje(11, 1, 'nota interna', { privado: true })], sinTurnos, AHORA).mensaje?.id, 10);
    assert.equal(decidirIaContinua([...base, mensaje(12, 2, 'Asignada a Asesora')], sinTurnos, AHORA).mensaje?.id, 10);
    assert.equal(decidirIaContinua([...base, mensaje(13, 1, 'Sí, claro', { estado: 'failed' })], sinTurnos, AHORA).mensaje?.id, 10);
  });

  it('un adjunto sin texto no se retoma; con más de 24 h, tampoco (ventana de WhatsApp)', () => {
    assert.equal(decidirIaContinua([mensaje(10, 0, '', { adjuntos: ['audio'] })], sinTurnos, AHORA).resultado, 'sin_texto');
    assert.equal(decidirIaContinua([mensaje(10, 0, 'hola', { creadoEnMs: AHORA - 25 * 3_600_000 })], sinTurnos, AHORA).resultado, 'ventana_cerrada');
  });

  it('si la IA ya atiende ese mensaje (su turno en curso o respondido) no se pide otra respuesta; omitido o escalado sí', () => {
    const ultimo = [mensaje(10, 0, 'hola')];
    for (const estado of ESTADOS_EN_CURSO) assert.equal(decidirIaContinua(ultimo, { propio: estado, retoma: null }, AHORA).resultado, 'en_curso', estado);
    for (const estado of ['omitido', 'escalado', 'fallido']) assert.equal(decidirIaContinua(ultimo, { propio: estado, retoma: null }, AHORA).resultado, 'respondera', estado);
  });

  it('un mensaje ya retomado (por el botón o por «Que siga la IA») no se retoma otra vez', () => {
    assert.equal(decidirIaContinua([mensaje(10, 0, 'hola')], { propio: 'omitido', retoma: 'omitido' }, AHORA).resultado, 'ya_retomado');
  });

  it('la nota dice quién y cuándo (hora del negocio), y qué pasó', () => {
    const nota = notaIaContinua(QUIEN, new Date(AHORA), 'respondera');
    assert.match(nota, /lo pulsó Asesora \[EJEMPLO\] \(usuario 7 de Chatwoot\)/);
    assert.match(nota, /10:00/); // 15:00 UTC = 10:00 en la ciudad del negocio
    assert.ok(nota.endsWith(TEXTOS_IA_CONTINUA.respondera));
  });
});

describe('«La IA continúa» · la ruta interna', () => {
  it('va detrás del token de servicio (GuardiaServicioAgente)', () => {
    const guardias = Reflect.getMetadata(GUARDS_METADATA, ControladorIaContinua) as unknown[];
    assert.ok(guardias.includes(GuardiaServicioAgente));
  });

  it('valida el cuerpo: conversación solo dígitos, id de Chatwoot positivo, nombre en una línea', () => {
    assert.throws(() => validarPeticionIaContinua({ conversacion: '12/../1', quien: { chatwootUsuarioId: 7 } }));
    assert.throws(() => validarPeticionIaContinua({ conversacion: '12', quien: { chatwootUsuarioId: 0 } }));
    assert.throws(() => validarPeticionIaContinua({ conversacion: '12' }));
    assert.deepEqual(validarPeticionIaContinua({ conversacion: 12, quien: { chatwootUsuarioId: 7, nombre: 'Ana\n[EJEMPLO]' } }), {
      conversacion: '12',
      quien: { chatwootUsuarioId: 7, nombre: 'Ana [EJEMPLO]' },
    });
  });
});

/** Un Chatwoot doble para el botón: la conversación, sus etiquetas, su estado y lo que se escribe, en orden. */
function chatwootDoble(o: { estado?: string; etiquetas?: string[]; mensajes?: MensajeHistorial[] | null; quedaEn?: string } = {}) {
  const c = { estado: o.estado ?? 'open', etiquetas: [...(o.etiquetas ?? ['ia-apagada', 'caliente'])] };
  const llamadas: { metodo: string; args: unknown[] }[] = [];
  const anotar = (metodo: string, ...args: unknown[]) => llamadas.push({ metodo, args });
  const mensajes = o.mensajes === undefined ? [mensaje(8001, 0, '¿y cuánto dura la asesoría?')] : o.mensajes;
  const puerto: PuertoChatwoot = {
    enviar: async () => {
      anotar('enviar');
      return '1';
    },
    nota: async (_c, texto) => void anotar('nota', texto),
    abrir: async () => void anotar('abrir'),
    asignarEquipo: async () => void anotar('asignarEquipo'),
    sumarEtiquetas: async () => void anotar('sumarEtiquetas'),
    atributos: async () => void anotar('atributos'),
    conversacion: async () => ({ estado: c.estado, asignada: null, recientes: [] }),
    leerMensajes: async () => {
      anotar('leerMensajes');
      return mensajes;
    },
    conversacionCruda: async () => {
      anotar('conversacionCruda');
      return {
        id: 9283,
        status: c.estado,
        labels: [...c.etiquetas],
        inbox_id: 3,
        meta: { sender: { id: 77, name: 'Persona', phone_number: '+570000000000' }, assignee: { id: 5 }, assignee_type: 'User' },
        messages: [{ id: 8001, message_type: 0, private: false, content: '¿y cuánto dura la asesoría?', created_at: Math.floor((AHORA - 600_000) / 1000), sender: { type: 'contact', id: 77 } }],
      };
    },
    pasarAPendiente: async () => {
      anotar('pasarAPendiente', [...c.etiquetas]);
      c.estado = o.quedaEn ?? 'pending';
    },
    quitarEtiqueta: async (_c, e) => {
      anotar('quitarEtiqueta', e);
      c.etiquetas = c.etiquetas.filter((x) => x !== e);
    },
  };
  return { puerto, llamadas, c };
}

async function montarBoton(o: Parameters<typeof chatwootDoble>[0] = {}, procesar?: (t: TrabajoTurno) => Promise<unknown>) {
  const base = await basePGlite();
  const cw = chatwootDoble(o);
  const encolados: { tipo: string; datos: TrabajoTurno; llave: string }[] = [];
  const devueltas: [string, boolean][] = [];
  const colas = {
    encolar: async (tipo: string, datos: Record<string, unknown>, llave: string) => {
      encolados.push({ tipo, datos: datos as unknown as TrabajoTurno, llave });
      if (procesar) await procesar(datos as unknown as TrabajoTurno);
    },
  };
  const turnos: DevolverAlBot = { devolverAlBot: async (id: string, resuelta?: boolean) => void devueltas.push([id, resuelta ?? false]) };
  await base.db.query(`INSERT INTO conversaciones (chatwoot_conversacion_id) VALUES ('9283')`);
  const ia = new IaContinua(cw.puerto, base.db as never, colas as never, turnos as never);
  let reloj = AHORA;
  ia.ahoraMs = () => reloj;
  return { ia, cw, encolados, devueltas, base, avanzar: (ms: number) => void (reloj += ms), cerrar: () => base.pg.close() };
}

describe('«La IA continúa» · lo que hace en Chatwoot y en la cola', () => {
  it('quita «ia-apagada» ANTES de pasar a pending, la deja en pending, la devuelve al bot y encola el turno que retoma', async () => {
    const m = await montarBoton();
    try {
      const r = await m.ia.continuar('9283', QUIEN);
      assert.equal(r.resultado, 'respondera');
      const metodos = m.cw.llamadas.map((l) => l.metodo);
      assert.ok(metodos.indexOf('quitarEtiqueta') < metodos.indexOf('pasarAPendiente'), metodos.join(' → '));
      assert.deepEqual(m.cw.llamadas.find((l) => l.metodo === 'pasarAPendiente')!.args[0], ['caliente'], 'al cambiar el estado ya no tiene ia-apagada');
      assert.equal(m.cw.c.estado, 'pending');
      assert.deepEqual(m.cw.c.etiquetas, ['caliente'], 'las demás etiquetas se quedan');
      assert.deepEqual(m.devueltas, [['9283', false]], 'la base del agente la da por del bot, sin mover la hora de la ráfaga');
      assert.equal(m.encolados.length, 1);
      assert.equal(m.encolados[0]!.tipo, 'turno');
      assert.equal(m.encolados[0]!.llave, 'turno--8001', 'la llave es la del mensaje: la misma que «Que siga la IA»');
    } finally {
      await m.cerrar();
    }
  });

  it('el turno es el MISMO que encola «Que siga la IA» para ese mensaje (un solo camino de reglas)', async () => {
    const m = await montarBoton();
    try {
      await m.ia.continuar('9283', QUIEN);
      const delWebhook = (
        clasificar({
          event: 'conversation_status_changed',
          id: 9283,
          status: 'pending',
          inbox_id: 3,
          labels: ['caliente'],
          meta: { sender: { id: 77, name: 'Persona', phone_number: '+570000000000' }, assignee: { id: 5 }, assignee_type: 'User' },
          changed_attributes: [{ status: { previous_value: 'open', current_value: 'pending' } }],
          messages: [{ id: 8001, message_type: 0, private: false, content: '¿y cuánto dura la asesoría?', created_at: Math.floor((AHORA - 600_000 + 8001) / 1000) }],
        }) as { retomar: TrabajoTurno }
      ).retomar;
      const delBoton = m.encolados[0]!.datos;
      assert.deepEqual({ ...delBoton, creadoEn: null }, { ...delWebhook, creadoEn: null });
      assert.equal(delBoton.asignadoAlLlegar, '5', 'la asignación de ahora: la relectura no la toma por una persona nueva');
      assert.equal(delBoton.iaApagada, undefined);
    } finally {
      await m.cerrar();
    }
  });

  it('no toca la asignación ni el equipo (la conversación sigue asignada a quien la tenía)', async () => {
    const m = await montarBoton();
    try {
      await m.ia.continuar('9283', QUIEN);
      assert.ok(!m.cw.llamadas.some((l) => ['asignarEquipo', 'abrir', 'enviar'].includes(l.metodo)), m.cw.llamadas.map((l) => l.metodo).join(', '));
    } finally {
      await m.cerrar();
    }
  });

  it('deja la traza: una nota privada con quién lo pulsó, cuándo y qué pasó', async () => {
    const m = await montarBoton();
    try {
      await m.ia.continuar('9283', QUIEN);
      const notas = m.cw.llamadas.filter((l) => l.metodo === 'nota');
      assert.equal(notas.length, 1);
      assert.equal(notas[0]!.args[0], notaIaContinua(QUIEN, new Date(AHORA), 'respondera'));
    } finally {
      await m.cerrar();
    }
  });

  it('doble clic: el segundo no escribe otra nota ni encola; pasado el candado, el mismo mensaje no se retoma otra vez', async () => {
    const m = await montarBoton();
    try {
      const [a, b] = await Promise.all([m.ia.continuar('9283', QUIEN), m.ia.continuar('9283', { chatwootUsuarioId: 8, nombre: 'Otra [EJEMPLO]' })]);
      assert.deepEqual([a.resultado, b.resultado].sort(), ['repetido', 'respondera']);
      assert.equal(m.encolados.length, 1);
      assert.equal(m.cw.llamadas.filter((l) => l.metodo === 'nota').length, 1);
      // Pasado el candado, el turno que retoma ya existe en la base: no se encola otro.
      await m.base.db.query(`INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado) VALUES (gen_random_uuid(), -8001, '9283', 'enviado')`);
      m.avanzar(CANDADO_IA_CONTINUA_MS + 1);
      const c = await m.ia.continuar('9283', QUIEN);
      assert.equal(c.resultado, 'ya_retomado');
      assert.equal(m.encolados.length, 1);
    } finally {
      await m.cerrar();
    }
  });

  it('si lo último no es del cliente, solo reactiva: pending y sin etiqueta, pero no encola nada', async () => {
    const m = await montarBoton({ mensajes: [mensaje(8001, 0, 'hola'), mensaje(8002, 1, 'Hola, te escribe la asesora')] });
    try {
      const r = await m.ia.continuar('9283', QUIEN);
      assert.equal(r.resultado, 'sin_pendientes');
      assert.equal(m.cw.c.estado, 'pending');
      assert.ok(!m.cw.c.etiquetas.includes('ia-apagada'));
      assert.equal(m.encolados.length, 0);
    } finally {
      await m.cerrar();
    }
  });

  it('si el mensaje ya tiene su propio turno en curso, no encola otro', async () => {
    const m = await montarBoton({ estado: 'pending', etiquetas: [] });
    try {
      await m.base.db.query(`INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado) VALUES (gen_random_uuid(), 8001, '9283', 'redactando')`);
      const r = await m.ia.continuar('9283', QUIEN);
      assert.equal(r.resultado, 'en_curso');
      assert.equal(m.encolados.length, 0);
      assert.ok(!m.cw.llamadas.some((l) => l.metodo === 'pasarAPendiente'), 'ya estaba en pending: no se cambia');
    } finally {
      await m.cerrar();
    }
  });

  it('si Chatwoot no la deja en pending, se detiene sin encolar ni dejar nota, y se puede volver a pulsar', async () => {
    const m = await montarBoton({ quedaEn: 'open' });
    try {
      await assert.rejects(m.ia.continuar('9283', QUIEN), /no en «pending»/);
      assert.equal(m.encolados.length, 0);
      assert.equal(m.cw.llamadas.filter((l) => l.metodo === 'nota').length, 0);
      assert.deepEqual(m.devueltas, []);
      await assert.rejects(m.ia.continuar('9283', QUIEN), /no en «pending»/, 'sin candado tras un fallo');
    } finally {
      await m.cerrar();
    }
  });

  it('sin token de lectura (leerMensajes null) decide con lo que trae la conversación', async () => {
    const m = await montarBoton({ mensajes: null });
    try {
      const r = await m.ia.continuar('9283', QUIEN);
      assert.equal(r.resultado, 'respondera');
      assert.equal(m.encolados[0]!.llave, 'turno--8001');
    } finally {
      await m.cerrar();
    }
  });
});

describe('«La IA continúa» · con el agente de verdad (CasosTurno): una sola respuesta y con las reglas de siempre', () => {
  const enviados = (t: Montaje) => t.llamadas.filter((l) => l.metodo === 'enviar').map((l) => String(l.args[0]));
  const conLectura = { chatwoot: { equipoEscaladoId: '7', usuariosTecnicos: [], tokenLectura: 'lectura-de-prueba' } };

  it('el botón responde una vez; la vuelta al bot que dispara (llave igual) no responde otra', async () => {
    const t = await montar('produccion', { extra: conLectura, modelo: () => 'La asesoría dura unos 30 minutos 🌸' });
    try {
      const resultados: unknown[] = [];
      const m = await montarBoton({}, async (trabajo) => void resultados.push(await t.casos.procesar({ ...trabajo, creadoEn: new Date(Date.now() - 600_000).toISOString() })));
      try {
        const r = await m.ia.continuar('9283', QUIEN);
        assert.equal(r.resultado, 'respondera');
        assert.equal(enviados(t).length, 1);
        // El aviso conversation_status_changed llega después con el mismo mensaje: misma llave, nada más.
        const otra = await t.casos.procesar({ ...m.encolados[0]!.datos, creadoEn: new Date(Date.now() - 600_000).toISOString() });
        assert.equal(otra.estado, 'repetido');
        assert.equal(enviados(t).length, 1);
      } finally {
        await m.cerrar();
      }
    } finally {
      await t.cerrar();
    }
  });

  it('si el turno del propio mensaje ya respondió, el que lo retoma no responde otra vez (razonParaNoRetomar)', async () => {
    const t = await montar('produccion', { extra: conLectura });
    try {
      await t.casos.procesar(t.trabajo({ conversacion: '9283', texto: '¿y cuánto dura la asesoría?', enS: 0 }, '8001'));
      assert.equal(enviados(t).length, 1);
      const retoma = trabajoDeRetoma({
        conversacionId: '9283',
        mensaje: { id: 8001, texto: '¿y cuánto dura la asesoría?', creadoEn: new Date(Date.now() - 600_000).toISOString() },
        inboxId: 3,
        meta: { sender: { id: 77, name: 'Persona', phone_number: '+570000000000' } },
        iaApagada: false,
      });
      const r = await t.casos.procesar(retoma);
      assert.equal(r.estado, 'omitido');
      assert.equal(r.motivo, 'que_siga_la_ia_ya_en_curso');
      assert.equal(enviados(t).length, 1, 'nunca dos respuestas al mismo mensaje');
    } finally {
      await t.cerrar();
    }
  });
});
