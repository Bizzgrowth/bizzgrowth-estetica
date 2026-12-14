/**
 * U2 y U3 (Fase U, PLAN-CONTEXTO.md): los HECHOS del turno, recuperados por el código ANTES del modelo, y las
 * afirmaciones del modelo verificadas contra ellos. Casos de R9 (fase B, `trans-B.txt`): PLAN_PLUS (C05), plan integral (C08),
 * «atendemos sábados y domingos» y «la asesoría dura 45 minutos» (K04), «manejamos financiación» (N13) y «te separo» sin
 * reserva (C13, C14, C20, C21, C29, N01, N11). El modelo falso devuelve lo que devolvió el real (en texto plano o con el
 * JSON de U3); el revisor es el adaptador real con un modelo revisor falso que se fía de las alertas del código.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { leerRespuestaEstructurada } from '../src/cerebro/afirmaciones';
import { ConocimientoDelCrm } from '../src/cerebro/catalogo';
import { conocimientoSembrado, temasSembrados } from './apoyo-crm-sembrado';
import { bloqueHechos, hechosDelTurno } from '../src/cerebro/hechos';
import type { MensajeModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { revisorParaElCerebro } from '../src/revisor/cerebro';
import type { VistaRevisor } from '../src/revisor/vista';
import { AHORA, conversacion, crmFalso, herramienta, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const SIN_PRIMER = { primerMensaje: false };
const json = (x: unknown) => texto(JSON.stringify(x));
const hechos = (m: string, servicioActual: string | null = null) =>
  hechosDelTurno({ mensajes: [m], servicioActual, costoAsesoriaCop: 300_000, conocimiento: new ConocimientoDelCrm(conocimientoSembrado()) });

/** Un modelo revisor falso: rechaza (sin_fuente) si el código le dejó una alerta de dato sin respaldo; si no, aprueba. */
function revisorQueLeeAlertas(): PuertoModelo & { vistas: VistaRevisor[] } {
  const vistas: VistaRevisor[] = [];
  return {
    vistas,
    async completar(mensajes: MensajeModelo[]): Promise<RespuestaModelo> {
      const vista = JSON.parse(String(mensajes[1]?.content)) as VistaRevisor;
      vistas.push(vista);
      // Como el modelo revisor: compara la candidata con los HECHOS que tiene a la vista (sin alertas del código).
      const hechos = vista.informacionNegocio.join('\n');
      const contradice = (/sábados y domingos/i.test(vista.candidata) && /Domingos y festivos no atendemos/.test(hechos)) || (/45 minutos/.test(vista.candidata) && /30 minutos/.test(hechos)) || (/te separo/i.test(vista.candidata) && !/horario apartado: (?!ninguno)/.test(JSON.stringify(vista.estado)));
      const r = contradice ? { ok: false, problemas: [{ codigo: 'sin_fuente', mensaje: 1, detalle: 'no sale de HECHOS ni del estado' }], correcciones: ['Eso no sale de HECHOS ni del estado: corrígelo.'] } : { ok: true };
      return { mensaje: { role: 'assistant', content: JSON.stringify(r) }, tokensEntrada: 500, tokensSalida: 30, finishReason: 'stop' };
    },
  };
}

describe('U2 · los HECHOS del turno los recupera el código antes del modelo', () => {
  it('llegan al modelo en un mensaje de sistema, y al revisor como fuente (informacionNegocio)', async () => {
    const c = conversacion();
    const t = await c.turno('atienden sábados y domingos?', [texto('Atendemos de lunes a viernes de 8:00 a. m. a 6:00 p. m. y los sábados de 8:00 a. m. a 2:00 p. m. Domingos y festivos no atendemos 🌸')], SIN_PRIMER);
    const sistema = t.modelo.vistas[0]!.mensajes.filter((m) => m.role === 'system').map((m) => String(m.content));
    assert.ok(sistema.some((m) => /^HECHOS DEL TURNO/.test(m) && /\[H-HORARIO\]/.test(m)));
    assert.ok(t.r!.flags.includes('cerebro:fuente=hechos'));
  });
});

describe('U3 · las afirmaciones del modelo, con su fuente, verificadas por el código', () => {
  it('lee el JSON de la respuesta final (también con ```json); el texto plano sigue valiendo', () => {
    const r = leerRespuestaEstructurada('```json\n{"texto":"Hola 🌸","afirmaciones":[{"tipo":"horario","valor":"sábados","fuente":"H-HORARIO"}],"afirmaCupoApartado":false,"afirmaCitaConfirmada":false}\n```');
    assert.equal(r?.texto, 'Hola 🌸');
    assert.deepEqual(r?.afirmaciones, [{ tipo: 'horario', valor: 'sábados', fuente: 'H-HORARIO' }]);
    assert.equal(leerRespuestaEstructurada('Hola 🌸'), null);
  });

  it('C05 (PLAN_PLUS): afirmar un servicio con una fuente que no existe en el turno se rechaza y se regenera; el texto sale del JSON', async () => {
    const c = conversacion();
    await c.turno('hola quiero agendar asesoria de plan completo', [texto('Los plan completo no los hacemos en el negocio 🌸 ¿Quieres que te cuente qué sí tenemos?')], SIN_PRIMER);
    const t = await c.turno('la primera', [
      json({ texto: 'Para la demoras manejamos tratamientos como el PLAN_PLUS y el plan de apoyo 🌸', afirmaciones: [{ tipo: 'servicio', valor: 'PLAN_PLUS', fuente: 'buscar_servicio' }], afirmaCupoApartado: false, afirmaCitaConfirmada: false }),
      (mensajes) => {
        assert.match(String(mensajes.at(-1)!.content), /no tienen una fuente de este turno: servicio «PLAN_PLUS»/);
        return json({ texto: 'Para la demoras, el profesional te propone en la asesoría lo indicado para ti 🌸 ¿Te muestro horarios?', afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false });
      },
    ], SIN_PRIMER);
    assert.doesNotMatch(t.r!.texto, /PLAN_PLUS|\{"texto"/);
    assert.ok(t.r!.flags.includes('cerebro:verificacion=sin_respaldo'), t.r!.flags.join(','));
  });

  it('C08 (plan integral): citar un id de HECHOS que no se le dio no vale como fuente', async () => {
    const c = conversacion();
    const t = await c.turno('y la tatuajes con plan mensual de diamante cuánto vale?', [
      json({ texto: 'La tatuajes no la hacemos. Lo que sí tenemos para grasa localizada es el plan integral 🌸', afirmaciones: [{ tipo: 'servicio', valor: 'plan integral', fuente: 'H-PROC-7' }], afirmaCupoApartado: false, afirmaCitaConfirmada: false }),
      // lo que no se hace lo consulta el modelo con buscar_servicio y lo cita (ya no llega por regex en HECHOS).
      herramienta(['buscar_servicio', { consulta: 'tatuajes' }]),
      json({ texto: 'La tatuajes no la hacemos en el negocio 🌸 La asesoría cuesta $300.000 y se abona al servicio.', afirmaciones: [{ tipo: 'servicio', valor: 'no se hace tatuajes', fuente: 'buscar_servicio' }, { tipo: 'precio', valor: 'asesoría $300.000', fuente: 'INSTRUCCIONES' }], afirmaCupoApartado: false, afirmaCitaConfirmada: false }),
    ], SIN_PRIMER);
    assert.doesNotMatch(t.r!.texto, /promoci/);
    assert.match(t.r!.texto, /tatuajes no la hacemos/);
  });

  it('K04 (domingos y 45 minutos): el revisor (modelo) juzga con los HECHOS a la vista y la candidata se corrige', async () => {
    const modeloRevisor = revisorQueLeeAlertas();
    // la duración de la asesoría la publicó el negocio en el CRM (tema «Qué incluye la asesoría», va en el prefijo).
    const crm = Object.assign(crmFalso(), {
      agenteNegocioCategoria: async (categoria: string) => ({
        temas: [...temasSembrados(categoria), ...(categoria === 'datos_negocio' ? [{ clave: 'hecho-h-032', categoria, tema: 'Qué incluye la asesoría', valor: 'Atención con profesional y plan personalizado. La asesoría dura alrededor de 30 minutos.', porConfirmar: false }] : [])],
      }),
    });
    const c = conversacion({ crm, revisor: revisorParaElCerebro(modeloRevisor, { ligero: true }) });
    const d = await c.turno('atienden sábados y domingos?', [texto('Sí, atendemos sábados y domingos.'), texto('Atendemos los sábados de 8:00 a. m. a 2:00 p. m.; domingos y festivos no atendemos 🌸')], SIN_PRIMER);
    const v1 = modeloRevisor.vistas[0]!;
    assert.ok(v1.informacionNegocio.some((x) => x.startsWith('[H-HORARIO]') && /Domingos y festivos no atendemos/.test(x)), 'HECHOS a la vista del revisor');
    assert.match(d.r!.texto, /domingos y festivos no atendemos/);
    const m = await c.turno('cuánto dura la asesoría?', [texto('La asesoría dura aproximadamente 45 minutos.'), texto('La asesoría dura alrededor de 30 minutos y cuesta $300.000, que se abonan al servicio 🌸')], SIN_PRIMER);
    assert.match(m.r!.texto, /alrededor de 30 minutos/);
    assert.doesNotMatch(m.r!.texto, /45/);
  });

  it('«te separo» sin reserva: con el JSON, afirmaCupoApartado sin apartar_horario exitoso se rechaza', async () => {
    const c = conversacion();
    await c.turno('hola quiero agendar asesoria para plan premium', [herramienta(['ver_horarios', {}]), texto('Estos son los horarios 🌸 ¿Cuál te sirve?')], SIN_PRIMER);
    const t = await c.turno('la primera', [
      json({ texto: '¡Listo! Te separo hoy a las 2:00 p. m. 🌸', afirmaciones: [], afirmaCupoApartado: true, afirmaCitaConfirmada: false }),
      herramienta(['apartar_horario', { opcion: 1 }]),
      json({ texto: '¡Listo! Te separo hoy a las 2:00 p. m. 🌸 ¿Me pasas tus datos?', afirmaciones: [], afirmaCupoApartado: true, afirmaCitaConfirmada: false }),
    ], SIN_PRIMER);
    assert.ok(t.r!.flags.includes('cerebro:verificacion=cupo_sin_apartar'), t.r!.flags.join(','));
    assert.ok(t.r!.flags.includes('agenda_ia:apartada'), 'con el apartar_horario exitoso, sí');
    assert.equal(c.crm.llamadas.apartar.length, 1);
  });

  it('«te separo» en texto plano (sin JSON, sin indicadores): el turno va al revisor, que lo rechaza si no hay un horario apartado', async () => {
    const modeloRevisor = revisorQueLeeAlertas();
    const c = conversacion({ revisor: revisorParaElCerebro(modeloRevisor) });
    await c.turno('hola quiero agendar asesoria para plan premium', [herramienta(['ver_horarios', {}]), texto('Estos son los horarios 🌸 ¿Cuál te sirve?')], SIN_PRIMER);
    const t = await c.turno('quiero la que tengas', [texto('¡Listo! Te separo hoy a las 2:00 p. m. 🌸'), texto('¿Cuál de los tres te sirve? 🌸'), texto('¿Cuál de los tres te sirve? 🌸')], SIN_PRIMER);
    assert.ok(t.r!.flags.includes('revisor:regenerada'), t.r!.flags.join(','));
    assert.doesNotMatch(t.r!.texto, /Te separo/);
    assert.equal(c.crm.llamadas.apartar.length, 0);
  });

  it('una cita dada por confirmada (afirmaCitaConfirmada) sin confirmar_cita exitoso se rechaza', async () => {
    const c = conversacion();
    const t = await c.turno('ya quedó mi cita?', [
      json({ texto: 'Sí, tu cita quedó confirmada 🌸', afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: true }),
      json({ texto: 'Todavía no tienes una cita agendada 🌸 ¿Te muestro horarios?', afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false }),
    ], SIN_PRIMER);
    assert.ok(t.r!.flags.includes('cerebro:verificacion=cita_sin_confirmar'), t.r!.flags.join(','));
    assert.match(t.r!.texto, /Todavía no tienes una cita/);
  });
});
