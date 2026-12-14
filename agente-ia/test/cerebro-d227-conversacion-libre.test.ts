/**
 * el agente atiende con naturalidad todo lo del negocio y se niega con
 * amabilidad a lo que no lo es. (agente con IA): los vetos de código por regex (varias preguntas, queja, solo
 * información, fuera de tema) se retiraron: lo llevan las instrucciones y el revisor (modelo), que solo corre en los turnos
 * con riesgo. Quedan las pruebas de «no se hace» (un hecho del catálogo) y del revisor por riesgo.
 *
 * Además: el arreglo de «no se hace» (verificación en vivo: «asesoría para plan premium» → «no realizamos Plan premium
 * botulínica» por la frase de cuidados «Ese día no se hace otro servicio»), la nota para el equipo sin traspaso
 * (anotar_para_equipo), las preguntas generales en datos_negocio y el revisor ligero (gasto medido antes y después).
 * Todo sintético.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { fichaDiceQueNoSeHace } from '../src/cerebro/herramientas';
import { revisorLigero } from '../src/cerebro/proveedor';
import type { MensajeModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { revisorParaElCerebro } from '../src/revisor/cerebro';
import { revisarAntesDeEnviar } from '../src/revisor/revisor';
import { hablaDeAgendar, noQuiereAgendar, ofreceAgendar, pideFueraDeTema, reconoceLaQueja, seQueja, temasPreguntados } from '../src/revisor/temas';
import { AHORA, conversacion, crmFalso, herramienta, resultadoDe, texto, type Paso, type VistaModelo } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

/**
 * Un modelo REVISOR falso que aprueba: lo que se rechaza, lo rechazan las comprobaciones de código. R10):
 * «no forzar la agenda» ya no es un veto del código sino un aviso para el modelo revisor, que juzga con toda la
 * conversación; este revisor falso hace lo que haría el real con ese aviso y la conversación a la vista: rechaza con
 * fuerza_agenda.
 */
function revisorQueAprueba(): PuertoModelo & { veces: number; caracteres: number; vistos: string[] } {
  const m = {
    veces: 0,
    caracteres: 0,
    vistos: [] as string[],
    async completar(mensajes: MensajeModelo[]): Promise<RespuestaModelo> {
      m.veces += 1;
      m.vistos.push(String(mensajes[1]?.content ?? ''));
      const largo = mensajes.reduce((n, x) => n + (x.content?.length ?? 0), 0);
      m.caracteres += largo;
      const vista = JSON.parse(String(mensajes[1]?.content ?? '{}')) as { alertas?: string[] };
      if ((vista.alertas ?? []).some((a) => a.includes('fuerza_agenda'))) {
        const r = { ok: false, problemas: [{ codigo: 'fuerza_agenda', mensaje: null, detalle: 'le vuelve a ofrecer agendar' }], correcciones: ['No le ofrezcas agendar: responde solo lo que preguntó.'] };
        return { mensaje: { role: 'assistant', content: JSON.stringify(r) }, tokensEntrada: Math.round(largo / 4), tokensSalida: 20, finishReason: 'stop' };
      }
      return { mensaje: { role: 'assistant', content: '{"ok": true}' }, tokensEntrada: Math.round(largo / 4), tokensSalida: 5, finishReason: 'stop' };
    },
  };
  return m;
}
/** Una conversación con el revisor de verdad (comprobaciones de código + el modelo revisor falso). */
function conRevisor(opciones: { ligero?: boolean; crm?: ReturnType<typeof crmFalso> } = {}) {
  const modeloRevisor = revisorQueAprueba();
  const c = conversacion({ revisor: revisorParaElCerebro(modeloRevisor, { ligero: opciones.ligero === true }), ...(opciones.crm ? { crm: opciones.crm } : {}) });
  return Object.assign(c, { modeloRevisor });
}
const estadoVisto = (vistas: readonly VistaModelo[]) => vistas[0]!.mensajes.find((m) => m.role === 'system' && m.content?.startsWith('ESTADO'))!.content!;
/** Todo lo que devolvieron las herramientas en un turno (lo que vio el modelo). */
const resultadosDeHerramientas = (vistas: readonly VistaModelo[]) => [...new Set(vistas.flatMap((v) => v.mensajes.filter((m) => m.role === 'tool').map((m) => m.content ?? '')))].join('\n');
const tres = (t: string): Paso[] => [texto(t), texto(t), texto(t)];
const SIN_PRIMER = { primerMensaje: false } as const;

describe('«no se hace»: solo una negación explícita o el campo estructurado (verificación en vivo)', () => {
  /** La ficha de plan premium como la arma `resumenAgente` del CRM con la carga (propuesta-carga.json). */
  const FICHA_PLAN_PREMIUM = [
    'Inyección que relaja temporalmente los músculos de la frente, el entrecejo y el contorno de los ojos; también previene nuevas líneas.',
    'Para quién: Desde los 18 años, para todo tipo de piel.',
    'Sesiones: Una aplicación con un control a los 15 días; se repite cada 4 a 6 meses.',
    'Recuperación y cuidados: Sin incapacidad. No acostarse, no masajear ni poner calor o presión en la zona durante las primeras 4 a 5 horas; nada de ejercicio, piscina, turco ni sauna por 48 horas; nada de licor ni cafeína por 3 días. Ese día no se hace otro servicio.',
    'Resultados: Empieza a notarse después del tercer día y el efecto completo llega a los 15 días.',
    'Cuánto dura el efecto: 4 a 6 meses.',
  ].join(' ').slice(0, 900);

  it('«asesoría para plan premium» con la ficha del CRM: no dice que no se realiza y el servicio queda', async () => {
    const crm = Object.assign(crmFalso(), {
      agenteCatalogoBuscar: async () => ({ resultados: [{ nombre: 'Plan premium (tercio superior)', resumen: FICHA_PLAN_PREMIUM, precioDecible: null }], siPreguntanPor: [] }),
    });
    const c = conversacion({ crm });
    const t = await c.turno('quiero una asesoría para plan premium', [herramienta(['buscar_servicio', { consulta: 'plan premium' }], ['ver_horarios', {}]), texto('¡Con gusto! 🌸 Tengo estos espacios: hoy a las 2:00 p. m., mañana viernes 13 a las 9:00 a. m. y mañana viernes 13 a las 3:00 p. m. ¿Cuál prefieres?')], SIN_PRIMER);
    const b = resultadoDe(t.modelo.vistas, 'buscar_servicio') as { noSeHace?: boolean; resultados: unknown[] };
    assert.equal(b.noSeHace, undefined);
    assert.equal(b.resultados.length, 1);
    assert.doesNotMatch(t.r!.texto, /no realizamos/);
    assert.ok(!t.r!.flags.some((f) => f.startsWith('no_se_realiza')), t.r!.flags.join(','));
    const t2 = await c.turno('la primera', [herramienta(['apartar_horario', { opcion: 1 }]), texto('Te separo hoy a las 2:00 p. m. 🌸 ¿Me compartes tu nombre completo, tu documento y tu edad?')]);
    assert.match(estadoVisto(t2.modelo.vistas), /servicio: Plan premium \(tercio superior\)/);
    assert.equal(c.crm.llamadas.apartar[0]!.servicio, 'Plan premium (tercio superior)');
  });

  it('plan completo por el campo estructurado del CRM (siPreguntanPor no_se_hace): se sigue negando y no queda como servicio', async () => {
    const crm = Object.assign(crmFalso(), {
      agenteCatalogoBuscar: async () => ({
        resultados: [],
        siPreguntanPor: [{ pregunta: 'Plan completo', tipo: 'no_se_hace', respuesta: 'No se hace en el negocio. Si preguntan, ofrecer plan integral y Fixer.', servicio: 'Fixer', porConfirmar: false }],
      }),
      agenteCatalogoIndice: async () => ({ servicios: ['Fixer', 'Plan premium (tercio superior)'] }),
    });
    const c = conversacion({ crm });
    const t = await c.turno('quiero una asesoría para plan completo', [herramienta(['buscar_servicio', { consulta: 'plan completo' }]), texto('Los plan completo no los hacemos 🌸 Te puedo contar del Fixer o del plan integral.')], SIN_PRIMER);
    const b = resultadoDe(t.modelo.vistas, 'buscar_servicio') as { noSeHace: boolean; alternativa?: string; indicacionDelNegocio?: string };
    assert.equal(b.noSeHace, true);
    assert.equal(b.alternativa, 'Fixer');
    assert.match(b.indicacionDelNegocio ?? '', /No se hace en el negocio/);
    assert.ok(t.r!.flags.some((f) => f.startsWith('no_se_realiza:')));
    const t2 = await c.turno('ok', [texto('¿Te cuento del Fixer? 🌸')]);
    assert.match(estadoVisto(t2.modelo.vistas), /servicio: ninguno aún/);
    // El ESTADO recuerda lo que dijo el catálogo (y que, si ya se le dijo, no lo repita).
    assert.match(estadoVisto(t2.modelo.vistas), /el negocio NO hace [^\n]*plan completo[^\n]*no lo agendes/i);
  });

  it('una entrada «no se hace» POR CONFIRMAR no se afirma', async () => {
    const crm = Object.assign(crmFalso(), {
      agenteCatalogoBuscar: async () => ({ resultados: [], siPreguntanPor: [{ pregunta: 'Lipoláser', tipo: 'no_se_hace', respuesta: 'No está en el catálogo del negocio.', servicio: null, porConfirmar: true }] }),
      agenteCatalogoIndice: async () => ({ servicios: ['Plan corporal'] }),
    });
    const c = conversacion({ crm });
    const t = await c.turno('¿hacen lipoláser?', [herramienta(['buscar_servicio', { consulta: 'lipoláser' }]), texto('No tengo ese dato confirmado 🌸 Una asesora te lo puede confirmar.')], SIN_PRIMER);
    const b = resultadoDe(t.modelo.vistas, 'buscar_servicio') as { noSeHace?: boolean; nota?: string };
    assert.notEqual(b.noSeHace, true);
    // (R19): que no lo ofrece se dice de entrada; que está «por confirmar» es interno y no se le dice.
    assert.match(b.nota ?? '', /sin decir que está por confirmar/);
  });
});

describe('lo que reconoce el código (sin falsos positivos obvios)', () => {
  it('ofrecer agendar, no querer agendar, pedirlo de nuevo', () => {
    assert.equal(ofreceAgendar('¿Te gustaría agendar una asesoría?'), true);
    assert.equal(ofreceAgendar('Si quieres, te ayudo a agendar tu asesoría 🌸'), true);
    assert.equal(ofreceAgendar('La asesoría cuesta $300.000 y se abona al servicio.'), false);
    assert.equal(ofreceAgendar('El profesional lo revisa en la asesoría 🌸'), false);
    assert.equal(noQuiereAgendar(['no gracias, solo quería información']), true);
    assert.equal(noQuiereAgendar(['por ahora no', 'bueno, quiero agendar la asesoría']), false);
    assert.equal(noQuiereAgendar(['¿cuánto cuesta?']), false);
    assert.equal(hablaDeAgendar(['¿qué horarios tienen?']), true);
  });

  it('fuera de tema, queja y reconocimiento', () => {
    assert.ok(pideFueraDeTema('¿cómo está el clima en la ciudad del negocio?'));
    assert.ok(pideFueraDeTema('hazme un poema'));
    assert.ok(pideFueraDeTema('¿me recomiendas otro negocio?'));
    assert.equal(pideFueraDeTema('te cuento que quiero plan premium'), null);
    assert.equal(pideFueraDeTema('¿tienen código de descuento?'), null);
    assert.equal(pideFueraDeTema('¿cuánto cuesta la asesoría?'), null);
    assert.equal(seQueja(['pésima atención']), true);
    assert.equal(seQueja(['está carísimo']), true);
    assert.equal(seQueja(['¿cuánto cuesta el plan premium?']), false);
    assert.equal(reconoceLaQueja('Lamento mucho lo que pasó'), true);
    assert.equal(reconoceLaQueja('La asesoría cuesta $300.000'), false);
  });

  it('las comprobaciones nuevas solo corren para el cerebro (el camino actual, validador.ts, no cambia)', async () => {
    const entrada = { conversacion: [{ rol: 'persona' as const, texto: 'escríbeme un poema' }], candidata: 'Rosas rojas, cielo azul 🌹', estado: { cita: 'nada' as const } };
    const sinLibre = await revisarAntesDeEnviar(entrada, revisorQueAprueba(), new AbortController().signal);
    assert.equal(sinLibre?.ok, true);
    assert.equal(sinLibre?.origen, 'modelo');
    const conLibre = await revisarAntesDeEnviar({ ...entrada, conversacionLibre: true }, revisorQueAprueba(), new AbortController().signal);
    assert.equal(conLibre?.ok, false);
    assert.equal(conLibre?.origen, 'codigo');
    assert.equal(conLibre?.problemas[0]?.codigo, 'fuera_de_tema');
  });

  it('los temas generales de una pregunta', () => {
    assert.deepEqual(temasPreguntados('¿tienen parqueadero? ¿cómo puedo pagar? ¿atienden hombres?'), ['el parqueadero', 'las formas de pago', 'si atienden hombres']);
    assert.deepEqual(temasPreguntados('quiero plan premium'), []);
  });
});

describe('el revisor solo en turnos con riesgo (: lo deciden hechos y el tema que clasifica el modelo', () => {
  const json = (x: Record<string, unknown>) => texto(JSON.stringify({ afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', ...x }));
  it('una pregunta informativa sin herramientas con efecto: no llama al revisor', async () => {
    const c = conRevisor();
    const t = await c.turno('¿dónde quedan?', [json({ texto: 'Estamos en la Cl. 1 # 2-3, Centro 🌸', tema: 'informacion', afirmaciones: [{ tipo: 'direccion', valor: 'Cl. 125', fuente: 'H-DIRECCION' }] })], SIN_PRIMER);
    assert.equal(c.modeloRevisor.veces, 0);
    assert.ok(t.r!.flags.includes('revisor:sin_riesgo'), t.r!.flags.join(','));
  });
  // (simulador sobre 6134f7a5: revisaba 192 de 223 turnos): solo con riesgo real. El precio y la agenda los verifica el
  // código (cifras publicadas, horas de ver_horarios); registrar un dato no cambia nada fuera de la conversación.
  it('salud, queja, pedir una persona o un tema sin decir: revisa el modelo; el precio, no', async () => {
    for (const [tema, veces] of [['sensible', 1], ['queja', 1], ['persona', 1], [null, 1], ['precio', 0]] as const) {
      const c = conRevisor();
      await c.turno('una pregunta', [json({ texto: 'Te cuento 🌸', ...(tema ? { tema } : {}) })], SIN_PRIMER);
      assert.equal(c.modeloRevisor.veces, veces, String(tema));
    }
  });
  it('registrar datos no llama al revisor; una respuesta en texto plano (sin indicadores), sí', async () => {
    const c = conRevisor();
    await c.turno('soy Ana Ruiz', [herramienta(['registrar_datos', { nombres: 'Ana', apellidos: 'Ruiz' }]), json({ texto: 'Gracias, Ana 🌸', tema: 'informacion' })], SIN_PRIMER);
    assert.equal(c.modeloRevisor.veces, 0);
    const p = conRevisor();
    await p.turno('hola', [texto('¡Hola! 🌸')], SIN_PRIMER);
    assert.equal(p.modeloRevisor.veces, 1, 'sin el JSON no hay indicadores que verificar');
  });
  it('el interruptor del revisor ligero sigue (un valor raro hace fallar el arranque)', () => {
    assert.equal(revisorLigero({}), true);
    assert.equal(revisorLigero({ AGENTE_REVISOR_LIGERO: 'apagado' }), false);
    assert.throws(() => revisorLigero({ AGENTE_REVISOR_LIGERO: 'quizas' }));
  });
});
