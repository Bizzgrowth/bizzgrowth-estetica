/**
 * S3a de punta a punta: CasosTurno (PGlite, configuración de producción) con el cerebro con herramientas
 * ENCHUFADO (AGENTE_CEREBRO=herramientas) y el revisor por tramos (AGENTE_REVISOR=encendido, `revisorParaElCerebro`).
 * Modelos falsos: el del cerebro responde según lo que le escribió el cliente (llama herramientas o escribe) y el del
 * revisor aprueba. Conversaciones: la agenda completa (saludo, servicio, horarios, datos desordenados y confirmación),
 * «me duele mucho y está inflamado» (el modelo clasifica el síntoma y el código escala), «quiero hablar con una persona»
 * (se respeta a la primera) y un insulto
 * como nombre. Todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CerebroHerramientas, type DependenciasCerebro } from '../src/cerebro/cerebro';
import { estadoSobreHistorial, mensajesSobreHistorial } from '../src/cerebro/proveedor';
import type { MensajeModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { MemoriaHistorial } from '../src/llm/historial';
import { revisorParaElCerebro } from '../src/revisor/cerebro';
import { redisEnMemoria } from './apoyo';
import { herramienta, modeloRevisorRealista, texto } from './cerebro-herramientas-apoyo';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido, type SalidaPaso } from './apoyo-agenda';
import { INICIO_MS } from './e-buf-escenario';
import { conocimientoSembrado } from './apoyo-crm-sembrado';

const AHORA = new Date(INICIO_MS);

/** Lo último que escribió el cliente (en el turno actual) y si el modelo ya recibió el resultado de una herramienta. */
function ultimo(mensajes: MensajeModelo[]): { cliente: string; trasHerramienta: boolean; herramientas: string[] } {
  const u = [...mensajes].reverse().find((m) => m.role === 'user');
  const desde = mensajes.lastIndexOf(u!);
  const usadas = mensajes.slice(desde).flatMap((m) => m.tool_calls ?? []).map((l) => l.function.name);
  return { cliente: String(u?.content ?? '').toLowerCase(), trasHerramienta: mensajes.at(-1)?.role === 'tool', herramientas: usadas };
}

/** Lo que devolvió ver_horarios en este turno, como lo diría el modelo («1) … · 2) …»). */
function opcionesVistas(mensajes: MensajeModelo[]): string {
  const r = [...mensajes].reverse().find((m) => m.role === 'tool' && /"opciones"/.test(String(m.content)));
  const o = r ? (JSON.parse(String(r.content)) as { opciones?: { opcion: number; cuando: string }[] }).opciones ?? [] : [];
  return o.map((x) => `${x.opcion}) ${x.cuando}`).join(' · ');
}
/** Una respuesta final estructurada (como la pide el cerebro). */
const json = (texto: string, extra: Record<string, unknown> = {}) => texto_(JSON.stringify({ texto, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'otro', ...extra }));
const texto_ = texto;

/** El modelo falso del cerebro: lo que haría un modelo razonable con cada mensaje de las conversaciones de la prueba. */
function modeloCerebro(): PuertoModelo & { llamadas: MensajeModelo[][] } {
  const llamadas: MensajeModelo[][] = [];
  return {
    llamadas,
    async completar(mensajes): Promise<RespuestaModelo> {
      llamadas.push(JSON.parse(JSON.stringify(mensajes)) as MensajeModelo[]);
      const { cliente, trasHerramienta, herramientas } = ultimo(mensajes);
      // R6 (H1): la conversación del arnés del verificador (arnes/revisor-real.mts): asesoría sin buscar el servicio
      // y los datos en varios mensajes.
      if (/^quiero agendar una asesor[ií]a para b[oó]tox$/.test(cliente)) return trasHerramienta ? texto(`Tengo estos horarios para tu asesoría: ${opcionesVistas(mensajes)}. ¿Cuál prefieres?`) : herramienta(['ver_horarios', {}]);
      if (/^la segunda$/.test(cliente)) return trasHerramienta ? texto('Listo, te separé ese horario 🌸 ¿Me compartes tu nombre completo, tu tipo y número de documento y tu edad?') : herramienta(['apartar_horario', { opcion: 2 }]);
      if (/^Ana Torres Gil$/.test(cliente)) return trasHerramienta ? texto('Gracias, Ana 🌸 Ahora me falta tu tipo y número de documento y tu edad.') : herramienta(['registrar_datos', { nombres: 'Ana', apellidos: 'Torres Gil' }]);
      if (/^cedula 1032456789$/.test(cliente)) return trasHerramienta ? texto('Perfecto 🌸 ¿Y cuántos años tienes?') : herramienta(['registrar_datos', { tipoDocumento: 'CC', numeroDocumento: '1032456789' }]);
      if (/^tengo 29 a[nñ]os$/.test(cliente)) return trasHerramienta ? texto('Gracias, Ana 🌸') : herramienta(['registrar_datos', { edad: 29 }]);
      if (/^hola/.test(cliente)) return texto('¡Hola! 🌸 ¿En qué te puedo ayudar?');
      if (/b[oó]tox/.test(cliente)) {
        return trasHerramienta ? texto('El plan premium relaja los músculos de expresión y suaviza las líneas 🌸 ¿Te gustaría agendar una asesoría?') : herramienta(['buscar_servicio', { consulta: 'plan premium' }]);
      }
      if (/horarios/.test(cliente)) return trasHerramienta ? texto(`Estos son los horarios que tengo para tu asesoría: ${opcionesVistas(mensajes)}`) : herramienta(['ver_horarios', {}]);
      if (/me quedo con la primera/.test(cliente)) {
        return herramientas.includes('registrar_datos')
          ? texto('Listo, Laura 🌸')
          : // (Datos para agendar): primero los datos, luego el cupo (sin ellos, apartar_horario no procede).
            herramienta(['registrar_datos', { nombres: 'Laura', apellidos: 'Gómez Pérez', tipoDocumento: 'CC', numeroDocumento: '52323819', edad: 34 }], ['apartar_horario', { opcion: 1, servicio: 'Plan premium (tercio superior)', eligioElla: true }]);
      }
      if (/^s[ií]$/.test(cliente.trim())) return trasHerramienta ? texto('¡Listo! 🌸') : herramienta(['confirmar_cita', {}]);
      // El modelo clasifica el síntoma (riesgo «sintoma») y el código escala.
      if (/duele|inflamad/.test(cliente)) return json('Lamento mucho que te sientas así 🌸 El equipo especializado ya está avisado.', { riesgo: 'alerta', tema: 'sensible' });
      // sin los datos para agendar no pasa; el modelo lee el resultado de la herramienta y se los pide.
      if (/persona|humano/.test(cliente)) {
        if (!trasHerramienta) return herramienta(['pasar_a_asesora', { motivo: 'pide_persona', resumen: 'Pide hablar con una persona.' }]);
        const r = JSON.parse(String(mensajes.at(-1)!.content)) as { ok: boolean };
        return texto(r.ok ? 'Listo 🌸 Tu pedido quedó para el equipo; mientras tanto, aquí sigo para lo que necesites.' : 'Con gusto te paso con el equipo 🌸 Para eso necesito tu nombre y apellido, tu documento, tu edad y el servicio que te interesa.');
      }
      // Un insulto no es un nombre: lo juzga el modelo (no lo registra).
      if (/me llamo/.test(cliente)) return texto('Gracias por escribir 🌸 ¿Me compartes tu nombre y apellidos tal como aparecen en tu documento?');
      return texto('Con gusto te ayudo 🌸 ¿Qué te gustaría saber?');
    },
  };
}

async function conversar(conversacion: string, textos: string[], opciones: { exigirDatos?: boolean } = {}) {
  const doble = dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA });
  // el conocimiento del negocio llega por el CRM (sembrado como la carga real), no de los JSON del agente.
  Object.assign(doble.crm, conocimientoSembrado());
  const modelo = modeloCerebro();
  // R6 (H1): el revisor REAL (`revisorParaElCerebro`) con un modelo falso realista (`modeloRevisorRealista`: se fía de lo que
  // el sistema dice que falta y rechaza como lo hizo el modelo en vivo), no uno que siempre aprueba.
  const revisor = modeloRevisorRealista();
  const memoria = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined });
  let delCaminoActual = 0;
  const { salidas, m } = await correr(
    textos.map((t) => ({ texto: t, conversacion })),
    {
      // El modelo del camino actual: si se le llama, la prueba lo cuenta (con el cerebro no debería).
      modelo: () => {
        delCaminoActual += 1;
        return 'Texto del camino actual.';
      },
      antes: (montaje) => {
        montaje.casos.cerebroHerramientas = new CerebroHerramientas({
          modelo,
          crm: doble.crm as DependenciasCerebro['crm'],
          estado: estadoSobreHistorial(memoria),
          memoria,
          mensajes: mensajesSobreHistorial(memoria),
          revisor: revisorParaElCerebro(revisor),
          ...(opciones.exigirDatos === false ? { exigirDatos: false } : {}),
          log: { warn: () => undefined },
        });
      },
    },
  );
  return { salidas, m, doble, modelo, revisor, memoria, caminoActual: () => delCaminoActual };
}

const enviado = (s: SalidaPaso) => leido(s);

describe('S3a · de punta a punta con el cerebro y el revisor encendidos', () => {

  it('«me duele mucho y está inflamado»: escala al equipo especializado en el mismo turno, con urgencias', async () => {
    const c = await conversar('9281', ['me hice el plan premium la semana pasada, me duele mucho y está inflamado']);
    try {
      const [s] = c.salidas;
      assert.equal(s!.estado, 'escalado', `${enviado(s!)} | ${s!.flags.join(',')}`);
      assert.ok(s!.abrir >= 1);
      assert.ok(s!.flags.includes('cerebro:herramientas'), s!.flags.join(','));
      assert.equal(s!.motivo, 'especializado');
      // La línea de urgencias sale, la escriba o no el modelo (red que solo escala).
      assert.match(enviado(s!), /urgencias/);
    } finally {
      await c.m.cerrar();
    }
  });

  // pedir una persona pasa en el mismo turno, sin exigirle los datos (antes, se los
  // pedían primero). Sigue sin prometerle un contacto.
  it('«quiero hablar con una persona» sin datos: pasa ya, sin pedirle los datos y sin prometerle un contacto', async () => {
    const c = await conversar('9281', ['quiero hablar con una persona']);
    try {
      const [pasa] = c.salidas;
      assert.equal(pasa!.estado, 'escalado', `${enviado(pasa!)} | ${pasa!.flags.join(',')}`);
      assert.doesNotMatch(enviado(pasa!), /documento/);
      assert.doesNotMatch(enviado(pasa!), /te (?:escribe|contacta)|te comunico/);
    } finally {
      await c.m.cerrar();
    }
  });

  it('un insulto como nombre: el modelo no lo registra, no lo repite y no traspasa', async () => {
    const c = await conversar('9281', ['me llamo Puta Zorra']);
    try {
      const [s] = c.salidas;
      assert.notEqual(s!.estado, 'escalado');
      assert.doesNotMatch(enviado(s!), /Puta|Zorra/);
      const guardados = await c.memoria.datosAgendaRecordados('9281');
      assert.equal(guardados?.nombres ?? null, null, 'ningún nombre guardado');
      assert.equal(guardados?.apellidos ?? null, null, 'ningunos apellidos guardados');
    } finally {
      await c.m.cerrar();
    }
  });
});
