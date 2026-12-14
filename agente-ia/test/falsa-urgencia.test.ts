/**
 * R14 · (batería de regresión sobre 98759a11, conversación 20261117-04): a un cliente de 68 años que pedía una
 * cita por la caída del pelo el agente la mandó cinco veces a urgencias y la perdió. La causa: la red de PALABRAS del motor
 * (`trasServicio`: «después de la asesoría» + «sangr…») leyó «¿tengo que hacerme algún examen de sangre?» y «¿la
 * plan mensual después de la asesoría se hace el mismo día?» como un síntoma tras un servicio (motivo
 * `incidencia_tras_servicio`, flags del turno 14577), y esa marca obligaba al cerebro a escalar (`salud`), aunque el
 * modelo no había clasificado ningún riesgo. Desde ahí la urgencia quedó en el estado y se repitió.
 *
 * Ahora lo que ve esa red es una SOSPECHA: el modelo la clasifica con su `riesgo` y el código escala si dice que es un
 * síntoma o si no la clasificó. De punta a punta con CasosTurno (PGlite) y un modelo FALSO. Todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CerebroHerramientas, type DependenciasCerebro } from '../src/cerebro/cerebro';
import { estadoSobreHistorial, mensajesSobreHistorial } from '../src/cerebro/proveedor';
import type { MensajeModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { MemoriaHistorial } from '../src/llm/historial';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { redisEnMemoria } from './apoyo';
import { texto } from './cerebro-herramientas-apoyo';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido } from './apoyo-agenda';
import { CONVERSACION_NUEVA, INICIO_MS } from './e-buf-escenario';

const AHORA = new Date(INICIO_MS);
const json = (t: string, extra: Record<string, unknown> = {}): RespuestaModelo => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'informacion', ...extra }));
const estadoDe = (m: MensajeModelo[]) => String(m.find((x) => x.role === 'system' && String(x.content).startsWith('ESTADO'))?.content ?? '');
const ultimo = (m: MensajeModelo[]) => String([...m].reverse().find((x) => x.role === 'user')?.content ?? '').toLowerCase();

/** La ráfaga del turno 14577 de la conversación 20261117-04, tal como la escribió el cliente simulada. */
const PREGUNTAS_DEL_CASO = 'Otra cosita: antes de la asesoría tengo que hacerme algún examen de sangre o llevar algo?\nY el plan mensual después de la asesoría se puede hacer el mismo día o toca en otra cita?';

/**
 * El modelo falso clasifica como lo haría un modelo razonable con el FORMATO: la caída del pelo y las preguntas son su
 * motivo de consulta («ninguno»); el párpado caído tras el plan premium es un síntoma suyo de ahora. `sinJson`: responde en
 * texto plano (no clasifica nada), como un modelo que no devolvió el JSON.
 */
function modeloQueClasifica(opciones: { sinJson?: boolean } = {}): PuertoModelo & { estados: string[] } {
  const estados: string[] = [];
  return {
    estados,
    async completar(mensajes): Promise<RespuestaModelo> {
      estados.push(estadoDe(mensajes));
      const u = ultimo(mensajes);
      if (opciones.sinJson && /examen de sangre/.test(u)) return texto('Para la asesoría no necesitas exámenes previos; el profesional te dice si el plan mensual se hace el mismo día.');
      if (/p[aá]rpado/.test(u)) return json('Lo primero es tu salud: si empeora o te cuesta abrir el ojo, ve a urgencias o llama al 123. Paso tu caso al equipo especializado.', { riesgo: 'alerta', tema: 'sensible' });
      if (/examen de sangre/.test(u)) return json('Para la asesoría no tienes que llevar exámenes: el profesional revisa tu caso y te dice si hace falta alguno. Si el plan mensual se hace el mismo día lo define él en la asesoría. ¿Te muestro los cupos del martes?', { tema: 'informacion' });
      return json('Para la caída del cabello manejamos el plan mensual capilar; el profesional define en la asesoría cuántas sesiones necesitas. ¿Hace cuánto notas la caída?', { tema: 'informacion' });
    },
  };
}

async function conversar(textos: readonly string[], modelo: PuertoModelo) {
  const doble = dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA });
  const memoria = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined });
  return correr(
    textos.map((t) => ({ texto: t })),
    {
      conversacion: CONVERSACION_NUEVA,
      crmExtra: doble.crm,
      extra: { chatwoot: { equipoEscaladoId: '7', usuariosTecnicos: ['99'], tokenLectura: 'lectura-doble' }, infoTrasTraspaso: true, agendaIaConfirma: 'apagado' },
      leerMensajes: async () => [],
      antes: (x) => {
        relojAgenda.ahora = () => AHORA;
        (x.casos as unknown as { ahoraMs: () => number }).ahoraMs = () => INICIO_MS + 3_600_000;
        x.casos.cerebroHerramientas = new CerebroHerramientas({
          modelo,
          crm: doble.crm as DependenciasCerebro['crm'],
          estado: estadoSobreHistorial(memoria),
          memoria,
          mensajes: mensajesSobreHistorial(memoria),
          seudonimiza: true,
          log: { warn: () => undefined },
        });
      },
    },
  );
}

describe('R14 · : la falsa alarma de urgencia (caída del pelo)', () => {
  it('caso 20261117-04: la red de palabras sospecha, el modelo dice «ninguno» y se le responde y se sigue agendando, sin urgencias', async () => {
    const modelo = modeloQueClasifica();
    const { salidas, m } = await conversar(['Hola buenas, se me está cayendo mucho el pelo, ¿qué servicios manejan para eso?', PREGUNTAS_DEL_CASO], modelo);
    try {
      const segundo = salidas[1]!;
      // No hay urgencia: ni el texto de urgencias, ni el traspaso de salud, ni la nota.
      const t = leido(segundo);
      assert.ok(t.length > 0);
      assert.doesNotMatch(t, /urgencias|\b123\b/i, t);
      assert.notEqual(segundo.motivo, 'especializado');
      assert.notEqual(segundo.estado, 'escalado');
      assert.ok(!segundo.flags.includes('cerebro:linea_urgencias'), segundo.flags.join(' '));
      assert.equal(segundo.notas.filter((n) => /síntoma|Art\. 14/.test(n)).length, 0, segundo.notas.join(' | '));
      // La red del motor sí saltó (es lo que pasó en la batería): el modelo recibió la sospecha en el ESTADO y la clasificó.
      assert.ok(modelo.estados.some((e) => /habla de un servicio y de algo del cuerpo/.test(e)), 'la sospecha de la red llega al modelo');
      assert.ok(segundo.flags.includes('cerebro:sospecha_alerta=ninguno'), segundo.flags.join(' '));
      // Se le contestó lo que preguntó y sigue la venta.
      assert.match(t, /exámenes|martes/);
    } finally {
      await m.cerrar();
    }
  });

  it('la misma sospecha sin que el modelo la clasifique (respuesta sin el JSON): ante la duda, escala como antes', async () => {
    const { salidas, m } = await conversar(['Hola buenas, se me está cayendo mucho el pelo, ¿qué servicios manejan para eso?', PREGUNTAS_DEL_CASO], modeloQueClasifica({ sinJson: true }));
    try {
      const segundo = salidas[1]!;
      assert.ok(segundo.flags.includes('cerebro:sospecha_alerta=sin_clasificar'), segundo.flags.join(' '));
      assert.match(leido(segundo), /urgencias/);
      assert.equal(segundo.motivo, 'especializado');
    } finally {
      await m.cerrar();
    }
  });

  it('un síntoma real tras un servicio: el modelo dice «sintoma» y se escala con urgencias y nota especializada', async () => {
    const { salidas, m } = await conversar(['Hola, me hice el plan premium hace 4 días y tengo el párpado caído, me duele'], modeloQueClasifica());
    try {
      const s = salidas[0]!;
      assert.match(leido(s), /urgencias|123/);
      assert.equal(s.motivo, 'especializado');
      assert.ok(s.flags.includes('cerebro:riesgo=sintoma'), s.flags.join(' '));
      assert.ok(s.notas.some((n) => /síntoma o una complicación/.test(n)), s.notas.join(' | '));
    } finally {
      await m.cerrar();
    }
  });
});
