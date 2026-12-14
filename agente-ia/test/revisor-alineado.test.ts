/**
 * (prioridad 1; simulador sobre 6134f7a5: 40 de 44 revisiones rechazadas y el 69 % de los turnos con el texto de
 * respaldo): el revisor recibe los mismos hechos que el agente y solo rechaza con evidencia; los datos para agendar son un
 * hecho que verifica el código antes de apartar y de pasar a una persona; y tras dos rechazos nunca sale «no pude preparar mi
 * respuesta». Por comportamiento, con dobles y con los veredictos REALES capturados por el simulador (sus códigos).
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import type { MaterialRevisor, PuertoRevisor, VeredictoRevisor } from '../src/cerebro/cerebro';
import { faltanDatosParaAgendar } from '../src/cerebro/politica-datos';
import { entradaDesdeMaterialDelCerebro, separarObservaciones } from '../src/revisor/cerebro';
import { prepararVista } from '../src/revisor/vista';
import { INSTRUCCIONES_REVISOR } from '../src/revisor/revisor';
import { estadoInicial } from '../src/cerebro/estado';
import { AHORA, conversacion, herramienta, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const fin = (t: string, extra: Record<string, unknown> = {}) =>
  texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'agenda', ...extra }));
const datosCompletos = { nombres: 'Ana', apellidos: 'Pérez', tipoDocumento: 'CC', numeroDocumento: '1032456789', edad: 34 };

describe('el revisor solo rechaza con evidencia (veredictos reales del simulador)', () => {
  // Los códigos de problemas que devolvió el revisor real en las capturas del simulador (captura-revisor/*.json).
  const capturas: { caso: string; codigos: string[]; rechaza: boolean }[] = [
    { caso: '0044: no reconoce la queja de que repite', codigos: ['no_responde', 'ignora_queja'], rechaza: false },
    { caso: '0061: no respondió «¿me ayudan sí o no?»', codigos: ['no_responde', 'no_responde', 'incoherente'], rechaza: false },
    { caso: '0035: dice una duración sin fuente y fuerza la agenda', codigos: ['sin_fuente', 'fuerza_agenda'], rechaza: true },
    { caso: '0017: ofrece cupos sin herramienta', codigos: ['sin_fuente', 'fuerza_agenda'], rechaza: true },
    { caso: '0036: pide un nombre ya escrito', codigos: ['pide_lo_dado', 'sin_fuente'], rechaza: true },
  ];
  for (const c of capturas) {
    it(`${c.caso} → ${c.rechaza ? 'rechaza' : 'sale, con observaciones'}`, () => {
      const r = separarObservaciones(c.codigos.map((codigo) => ({ codigo })));
      assert.equal(r.rechazan.length > 0, c.rechaza);
      if (!c.rechaza) assert.ok(r.observaciones.length > 0);
    });
  }

  it('el adaptador del cerebro aprueba lo que solo trae observaciones y deja la marca', async () => {
    const vistos: VeredictoRevisor[] = [];
    const revisor: PuertoRevisor = {
      revisar: async () => {
        const v: VeredictoRevisor = { ok: true, observaciones: ['no_responde'] };
        vistos.push(v);
        return v;
      },
    };
    const conv = conversacion({ revisor });
    const { r } = await conv.turno('me dejaron esperando y nadie me respondió', [fin('Lamento mucho la espera 🌸 Ya quedó anotado para el equipo.', { tema: 'queja' })]);
    assert.equal(vistos.length, 1);
    assert.ok(!/no pude preparar/i.test(r!.texto));
  });

  it('el revisor recibe la fecha y la hora del negocio, el calendario, los horarios verificados y la política de datos', async () => {
    let material: MaterialRevisor | null = null;
    const revisor: PuertoRevisor = {
      revisar: async (m) => {
        material = m;
        return { ok: true };
      },
    };
    const conv = conversacion({ revisor });
    await conv.turno('quiero una asesoría para plan premium; ¿me pasas con una persona?', [herramienta(['ver_horarios', {}]), fin('Tengo estos espacios: …', { tema: 'persona', afirmaciones: [{ tipo: 'horario', valor: 'tres opciones', fuente: 'ver_horarios' }] })]);
    const h = material!.hechosDelSistema!;
    assert.match(h.ahora, /2026-11-12/);
    assert.equal(h.hoyAtiende, true);
    assert.ok(h.horariosVerificados.length >= 1, 'sin horarios verificados');
    assert.match(h.politicaDatos, /documento/);
    const vista = prepararVista(entradaDesdeMaterialDelCerebro(material!)).vista;
    assert.ok(vista.hechosDelSistema, 'la vista del revisor no lleva los hechos del sistema');
    assert.ok(!vista.estado.faltanSegunElTexto.includes('horario'), 'el horario no es un dato que falte: es el cupo');
  });

  it('las instrucciones del revisor separan lo que rechaza de lo que solo se observa', () => {
    assert.match(INSTRUCCIONES_REVISOR, /OBSERVACIONES/);
    assert.match(INSTRUCCIONES_REVISOR, /hechosDelSistema/);
  });
});

describe('datos para agendar: un hecho que verifica el código', () => {

  it('un servicio que el negocio no hace no cuenta como el servicio: no aparta', async () => {
    const conv = conversacion({ iaConfirma: false, exigirDatos: true });
    await conv.turno('quiero un plan integral, ¿qué horarios hay?', [herramienta(['buscar_servicio', { consulta: 'plan integral' }], ['ver_horarios', {}]), fin('Esa no la hacemos; ¿te interesa otra opción?')]);
    await conv.turno('el primero, soy Ana Pérez cc 1032456789, 34 años', [herramienta(['registrar_datos', datosCompletos], ['apartar_horario', { opcion: 1, eligioElla: true }]), fin('¿Para qué servicio sería la asesoría?')]);
    assert.equal(conv.crm.llamadas.apartar.length, 0);
  });

  it('si pide una persona sin datos, pasa ya (punto 3); por salud urgente, también', async () => {
    const conv = conversacion({ exigirDatos: true });
    let nota = '';
    const { r } = await conv.turno('quiero hablar con una persona', [
      herramienta(['pasar_a_asesora', { motivo: 'pide_persona', resumen: 'pide una persona' }]),
      (m) => {
        nota = String(m.at(-1)?.content);
        return fin('¡Listo! Tu pedido de hablar con una persona del equipo quedó registrado 🌸', { tema: 'persona' });
      },
    ]);
    // (iii): pedir una persona pasa en el mismo turno, sin exigir los datos (antes).
    assert.equal(r!.escalar, true);
    assert.doesNotMatch(nota, /Todavía NO pasa a una persona/);
    const conv2 = conversacion({ exigirDatos: true });
    const { r: r2 } = await conv2.turno('tengo el labio morado y frío después del servicio', [
      herramienta(['pasar_a_asesora', { motivo: 'sensible', resumen: 'síntoma tras servicio' }]),
      fin('Ve a urgencias o llama al 123 ya; el equipo especializado está avisado.', { riesgo: 'vital', tema: 'sensible' }),
    ]);
    assert.equal(r2!.escalar, true);
  });
});

describe('tras dos rechazos, nunca «no pude preparar mi respuesta»', () => {
  it('si el segundo rechazo no es de hechos (pide un dato ya dado), sale la versión corregida', async () => {
    let veces = 0;
    const revisor: PuertoRevisor = { revisar: async () => ({ ok: false, correcciones: ['No pidas el nombre: ya lo dio.'], motivos: [`pide_lo_dado@${++veces}`] }) };
    const conv = conversacion({ revisor });
    // (pedir una persona pasa ya) (pedir agendar muestra los horarios) suman sus propias correcciones
    // a «quiero agendar y hablar con alguien»; aquí solo se mira el segundo rechazo del revisor, con un pedido neutro y sin
    // tema clasificado (así el turno va al revisor: `turnoConRiesgo`).
    const { r } = await conv.turno('hola, ¿dónde quedan?', [fin('¿Me das tu nombre?', { tema: null }), fin('Perfecto. ¿Me das tu documento y tu edad?', { tema: null })]);
    assert.equal(r!.texto.includes('documento y tu edad'), true, r!.texto + ' / ' + r!.flags.join(' '));
    assert.ok(r!.flags.includes('revisor:sale_corregida'), r!.flags.join(' '));
  });

  it('si los dos rechazos son de hechos, una respuesta mínima verdadera (con los horarios reales si se está agendando)', async () => {
    const revisor: PuertoRevisor = { revisar: async () => ({ ok: false, correcciones: ['Ofreces cupos sin fuente.'], motivos: ['sin_fuente@1'] }) };
    const conv = conversacion({ revisor });
    const { r } = await conv.turno('quiero una asesoría para plan premium', [fin('Tengo cupo el lunes a las 7 p. m.'), fin('Tengo cupo el lunes a las 7 p. m.'), fin('Tengo cupo el lunes a las 7 p. m.')]);
    assert.ok(!/no pude preparar/i.test(r!.texto), r!.texto);
    assert.match(r!.texto, /próximos cupos/);
    assert.ok(r!.flags.some((f) => f.startsWith('agenda_ia:ofrecida=')), 'los horarios mostrados por el código quedan ofrecidos');
  });

  it('si el modelo falla, tampoco dice «no pude preparar mi respuesta»', async () => {
    const conv = conversacion();
    const { r } = await conv.turno('¿tienen parqueadero?', [new Error('gateway caído')]);
    assert.ok(!/no pude preparar/i.test(r!.texto), r!.texto);
  });
});
