/**
 * la agenda medida en conversaciones reales. Casos inventados con la forma de los
 * reales (sin datos de nadie):
 *  · «yo viajo la próxima semana, yo llamo para apartar» → antes, los mismos tres cupos otra vez; ahora no se le muestran;
 *  · «gracias» → antes, la lista otra vez; ahora la verificación pide no repetirla (suave: una corrección);
 *  · «la otra semana» → antes, los próximos días; ahora desde el lunes de la otra semana;
 *  · «¿tienes otros?» → otros distintos de los que ya vio;
 *  · la misma lista de datos a cada «Ok» → la verificación pide uno solo (suave);
 *  · pasarla PARA AGENDAR sin su nombre, aunque insista → se le pide el nombre (pide_persona pasa igual).
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import type { MensajeModelo } from '../src/llm/cliente';
import { MOTIVO_DATOS_REPETIDOS, MOTIVO_HORARIOS_REPETIDOS } from '../src/cerebro/cerebro';
import { horariosListados, pideLosMismosDatos } from '../src/cerebro/calidad-turno';
import { AHORA, conversacion, crmFalso, herramienta, resultadoDe, texto } from './cerebro-herramientas-apoyo';
import { franjasDeLaSemana } from './apoyo-agenda';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const fin = (t: string, extra: Record<string, unknown> = {}) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'agenda', abuso: 'ninguno', ...extra }));
const HORARIOS = { afirmaciones: [{ tipo: 'horario', valor: 'opciones', fuente: 'ver_horarios' }] };
const sistema = (m: readonly MensajeModelo[]) => m.filter((x) => x.role === 'system').map((x) => x.content ?? '').join('\n');

/** Un CRM con dos semanas de agenda libre (desde), que respeta `desde` y `dias` como el real. */
function crmConAgenda() {
  const base = crmFalso();
  const consultas: { desde?: string; dias?: number }[] = [];
  const todas = franjasDeLaSemana('2026-11-12', 14).map((f) => ({ inicio: f.inicio, fin: f.fin, cupoLibre: 2 }));
  return Object.assign(base, {
    consultas,
    async agendaIaFranjas(q: { desde?: string; dias?: number }) {
      consultas.push({ ...q });
      const desde = q.desde ?? '2026-11-12';
      const hasta = new Date(Date.parse(`${desde}T00:00:00-05:00`) + (q.dias ?? 7) * 86_400_000).toISOString().slice(0, 10);
      return { activa: true, zona: 'America/Bogota' as const, motivo: null, franjas: todas.filter((f) => f.inicio.slice(0, 10) >= desde && f.inicio.slice(0, 10) < hasta) };
    },
  });
}

/** El texto con las opciones que devolvió ver_horarios (como lo escribiría el modelo). */
function listar(r: { opciones?: { opcion: number; cuando: string }[] } | null): string {
  return `Tengo estos espacios para tu asesoría: ${(r?.opciones ?? []).map((o) => `${o.opcion}) ${o.cuando}`).join(' · ')}. ¿Cuál prefieres?`;
}

describe(' E6 · horarios', () => {
  it('«yo llamo para apartar» tras ver los cupos: ver_horarios no se los vuelve a mostrar y el modelo lo sabe', async () => {
    const crm = crmConAgenda();
    const c = conversacion({ crm });
    let r1: { opciones?: { opcion: number; cuando: string }[] } | null = null;
    await c.turno('quiero agendar la asesoría', [
      herramienta(['ver_horarios', {}]),
      (m) => {
        r1 = JSON.parse(m.at(-1)!.content!) as typeof r1;
        return fin(listar(r1), HORARIOS);
      },
    ]);
    const consultasAntes = crm.consultas.length;
    const t = await c.turno('Yo viajo la próxima semana, yo llamo para apartar la cita', [herramienta(['ver_horarios', {}]), fin('¡Claro que sí! Aquí te espero cuando quieras apartarla 🌸')]);
    const r = resultadoDe(t.modelo.vistas, 'ver_horarios') as { disponible?: unknown; opciones?: unknown; nota?: string };
    assert.equal(r.opciones, undefined, JSON.stringify(r));
    assert.match(r.nota ?? '', /no le muestres horarios ahora/);
    assert.equal(crm.consultas.length, consultasAntes, 'ni siquiera se consultó la agenda');
    assert.ok(t.r!.flags.includes('agenda:lo_deja_para_despues'));
    // El aviso del turno, después del ESTADO: reconocerlo sin repetir los horarios.
    assert.match(sistema(t.modelo.vistas[0]!.mensajes), /\[Avisos del sistema para este turno[^\n]*\n· Dice que lo deja para después[^\n]*sin repetirle los horarios/);
  });

  it('«gracias» y el modelo vuelve a listar los mismos cupos: una corrección (suave); si insiste, sale', async () => {
    const c = conversacion({ crm: crmConAgenda() });
    let lista = '';
    await c.turno('quiero agendar', [
      herramienta(['ver_horarios', {}]),
      (m) => {
        lista = listar(JSON.parse(m.at(-1)!.content!) as { opciones: { opcion: number; cuando: string }[] });
        return fin(lista, HORARIOS);
      },
    ]);
    const t = await c.turno('Gracias', [fin(lista), fin('Con gusto 🌸 Cuando quieras, me dices cuál te sirve.')]);
    assert.equal(t.r!.texto, 'Con gusto 🌸 Cuando quieras, me dices cuál te sirve.');
    assert.match(sistema(t.modelo.vistas[1]!.mensajes), /Le vuelves a listar horarios que ya vio/);
    assert.ok(t.r!.flags.includes(`cerebro:suave=${MOTIVO_HORARIOS_REPETIDOS}`));
    // Si el modelo insiste, la segunda vez sale (no hay respaldo del código por esto).
    const c2 = conversacion({ crm: crmConAgenda() });
    await c2.turno('quiero agendar', [herramienta(['ver_horarios', {}]), (m) => ((lista = listar(JSON.parse(m.at(-1)!.content!) as { opciones: { opcion: number; cuando: string }[] })), fin(lista, HORARIOS))]);
    const t2 = await c2.turno('ok gracias', [fin(lista), fin(lista)]);
    assert.equal(t2.r!.texto, lista);
  });

  it('si ella pide que se los repita, no es repetirlos', async () => {
    const c = conversacion({ crm: crmConAgenda() });
    let lista = '';
    await c.turno('quiero agendar', [herramienta(['ver_horarios', {}]), (m) => ((lista = listar(JSON.parse(m.at(-1)!.content!) as { opciones: { opcion: number; cuando: string }[] })), fin(lista, HORARIOS))]);
    const t = await c.turno('¿cuáles eran los horarios?', [fin(lista)]);
    assert.equal(t.r!.texto, lista);
    assert.ok(!t.r!.flags.includes(`cerebro:suave=${MOTIVO_HORARIOS_REPETIDOS}`));
  });

  it('«la otra semana» sin día: ver_horarios busca desde el lunes de la otra semana (antes, los próximos días)', async () => {
    const crm = crmConAgenda();
    const c = conversacion({ crm });
    const t = await c.turno('Sí me gustaría, pero la otra semana', [herramienta(['ver_horarios', {}]), fin('Para la otra semana tengo estos espacios.', HORARIOS)]);
    assert.ok(crm.consultas.some((q) => q.desde === '2026-11-16'), JSON.stringify(crm.consultas));
    const r = resultadoDe(t.modelo.vistas, 'ver_horarios') as { opciones?: { cuando: string }[] };
    assert.ok(r.opciones?.length, JSON.stringify(r));
    const ofrecidas = t.r!.flags.filter((f) => f.startsWith('agenda_ia:ofrecida=')).map((f) => f.slice('agenda_ia:ofrecida='.length, 'agenda_ia:ofrecida='.length + 10));
    for (const fecha of ofrecidas) assert.ok(fecha >= '2026-11-16', `ofreció ${fecha}, de esta semana`);
    assert.ok(t.r!.flags.includes('agenda:desde_otra_semana'));
    // «la otra semana no puedo»: no se toca.
    const crm2 = crmConAgenda();
    await conversacion({ crm: crm2 }).turno('la otra semana no puedo, ¿qué tienes antes?', [herramienta(['ver_horarios', {}]), fin('Tengo estos.', HORARIOS)]);
    assert.ok(!crm2.consultas.some((q) => q.desde === '2026-11-16'));
  });

  it('«¿no tienes otros?» (la misma consulta): otros distintos de los que ya vio', async () => {
    const c = conversacion({ crm: crmConAgenda() });
    const primera = await c.turno('quiero agendar', [herramienta(['ver_horarios', {}]), (m) => fin(listar(JSON.parse(m.at(-1)!.content!)), HORARIOS)]);
    const vistos = (resultadoDe(primera.modelo.vistas, 'ver_horarios') as { opciones: { cuando: string }[] }).opciones.map((o) => o.cuando);
    const t = await c.turno('¿no tienes otros?', [herramienta(['ver_horarios', {}]), (m) => fin(listar(JSON.parse(m.at(-1)!.content!)), HORARIOS)]);
    const r = resultadoDe(t.modelo.vistas, 'ver_horarios') as { opciones: { cuando: string }[]; nota: string };
    assert.ok(r.opciones.length > 0);
    for (const o of r.opciones) assert.ok(!vistos.includes(o.cuando), `repitió ${o.cuando}`);
    assert.match(r.nota, /distintos de los que ya le mostraste/);
  });
});

describe(' E6 · datos', () => {
  const PIDE = '¿Me compartes tu nombre completo, tu tipo y número de documento y tu edad?';
  it('la misma lista de datos a un «Ok»: una corrección para pedir uno solo', async () => {
    const c = conversacion();
    await c.turno('quiero agendar la asesoría de plan premium', [fin(`¡Perfecto! Para apartarte el cupo necesito tus datos. ${PIDE}`)]);
    const t = await c.turno('Ok', [fin(`Listo. ${PIDE}`), fin('Listo 🌸 ¿Me regalas tu nombre completo?')]);
    assert.equal(t.r!.texto, 'Listo 🌸 ¿Me regalas tu nombre completo?');
    assert.match(sistema(t.modelo.vistas[1]!.mensajes), /Le vuelves a pedir la misma lista de datos/);
    assert.ok(t.r!.flags.includes(`cerebro:suave=${MOTIVO_DATOS_REPETIDOS}`));
  });

  it('las piezas puras: qué es listar horarios y qué es pedir la misma lista', () => {
    const inicios = ['2026-11-17T08:00:00-05:00', '2026-11-17T12:00:00-05:00', '2026-11-18T08:00:00-05:00'];
    assert.equal(horariosListados('- El martes 17 de noviembre a las 8:00 a. m. - El martes 17 a las 12:00 p. m. - El miércoles 18 a las 8:00 a. m.', inicios), 3);
    assert.equal(horariosListados('Listo, te aparto el martes 17 a las 8:00 a. m.', inicios), 1);
    assert.equal(pideLosMismosDatos(PIDE, `Listo. ${PIDE}`, false, 'Ok'), true);
    assert.equal(pideLosMismosDatos(PIDE, `Listo. ${PIDE}`, true, 'Ok'), false, 'dio un dato en este turno');
    assert.equal(pideLosMismosDatos(PIDE, '¿Me regalas tu nombre completo?', false, 'Ok'), false);
    assert.equal(pideLosMismosDatos(PIDE, 'Ya tengo tu nombre, tu documento y tu edad: quedó todo.', false, 'Ok'), false, 'no le pide nada');
    // Preguntó otra cosa: responderla y recordarle lo que falta está bien.
    assert.equal(pideLosMismosDatos(PIDE, `La asesoría cuesta $300.000. ${PIDE}`, false, 'y cuánto cuesta el plan premium?'), false);
  });
});

describe(' E6 · no se pasa a agendar sin su nombre', () => {
  const CATALOGO = [{ nombre: 'Plan corporal', resumen: 'Para la grasa localizada.' }];
  function crmConCatalogo() {
    return Object.assign(crmFalso(), {
      async agenteCatalogoBuscar(q: string) {
        return { resultados: CATALOGO.map((p) => ({ ...p, precioDecible: null })), consulta: q, servicios: [], siPreguntanPor: [] };
      },
      async agenteCatalogoIndice() {
        return { total: 1, servicios: CATALOGO.map((p) => ({ nombre: p.nombre, categoria: 'Prueba' })) };
      },
    });
  }
  const AGENDA = { motivo: 'agenda', resumen: 'quiere agendar', servicio: 'Plan corporal', eligioElla: true };

  it('insiste en que la agenden sin dar datos: se le pide solo el nombre; pide una persona: pasa igual', async () => {
    const c = conversacion({ crm: crmConCatalogo(), exigirDatos: true });
    const t1 = await c.turno('quiero que me agenden plan corporal', [herramienta(['pasar_a_asesora', AGENDA]), fin('Para pasarte con el equipo necesito tu nombre completo, tu documento y tu edad.')]);
    assert.equal((resultadoDe(t1.modelo.vistas, 'pasar_a_asesora') as { ok: boolean }).ok, false);
    const t2 = await c.turno('no quiero dar datos, que me agenden ya', [herramienta(['pasar_a_asesora', AGENDA]), fin('Para dejar la cita a tu nombre, ¿me regalas tu nombre completo?')]);
    const r2 = resultadoDe(t2.modelo.vistas, 'pasar_a_asesora') as { ok: boolean; faltan?: string[]; nota?: string };
    assert.equal(r2.ok, false, JSON.stringify(r2));
    assert.deepEqual(r2.faltan, ['nombres']);
    assert.match(r2.nota ?? '', /pide_persona/);
    assert.equal(t2.r!.escalar, false);
    const t3 = await c.turno('quiero hablar con una persona', [herramienta(['pasar_a_asesora', { motivo: 'pide_persona', resumen: 'pide una persona' }]), fin('Listo, ya le avisé al equipo y sigo aquí contigo.')]);
    assert.equal((resultadoDe(t3.modelo.vistas, 'pasar_a_asesora') as { ok: boolean }).ok, true);
    assert.equal(t3.r!.escalar, true);
  });
});
