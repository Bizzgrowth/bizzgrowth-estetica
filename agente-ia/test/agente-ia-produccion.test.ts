/**
 * El agente con IA en producción: `AGENTE_CEREBRO=herramientas` con las banderas de
 * producción (la IA aparta y la asesora confirma, continuidad tras el traspaso encendida, seudonimización y revisor). De
 * punta a punta con CasosTurno (PGlite) y modelos FALSOS que hacen lo que haría el modelo: las pruebas miden COMPORTAMIENTO
 * (respondió, pasó, se agendó, salió el 123, calló cuando una asesora tomó el control), nunca frases del cliente como
 * mecanismo.
 * punto 7: pide una persona → con sus datos para agendar se respeta
 *    (nota) y, mientras ninguna asesora tome el control, la IA la sigue atendiendo (informa y agenda con sus herramientas);
 *  · punto 5: riesgo vital → el 123 y la Línea 106 al instante (red del motor) y, en cada mensaje siguiente, la IA la
 *    acompaña (sin volver a la venta) sin repetir la nota; si una asesora toma el control, calla;
 * : solo cupos hábiles (ni domingos ni festivos), aunque la agenda del CRM traiga otro.
 * Todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CerebroHerramientas, type DependenciasCerebro } from '../src/cerebro/cerebro';
import { estadoSobreHistorial, mensajesSobreHistorial } from '../src/cerebro/proveedor';
import type { MensajeModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { MemoriaHistorial } from '../src/llm/historial';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { redisEnMemoria } from './apoyo';
import { AHORA as AHORA_CEREBRO, conversacion, crmFalso, herramienta, texto } from './cerebro-herramientas-apoyo';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido } from './apoyo-agenda';
import { INICIO_MS, type Montaje } from './e-buf-escenario';
import { conocimientoSembrado } from './apoyo-crm-sembrado';

const AHORA = new Date(INICIO_MS);
/** pide una persona con sus datos para agendar (sin ellos no se pasa: test/cerebro-herramientas-traspaso.test.ts). */
const PIDE_PERSONA = 'soy Laura Gómez, cc 52323819, 30 años, me interesa el plan premium; quiero hablar con una persona';
const json = (t: string, extra: Record<string, unknown> = {}): RespuestaModelo => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'informacion', ...extra }));
const estadoDe = (m: MensajeModelo[]) => String(m.find((x) => x.role === 'system' && String(x.content).startsWith('ESTADO'))?.content ?? '');
const ultimo = (m: MensajeModelo[]) => String([...m].reverse().find((x) => x.role === 'user')?.content ?? '').toLowerCase();

/** El modelo falso: lo que haría un modelo razonable con el ESTADO y el mensaje (la prueba no decide por el cliente). */
function modeloAgente(): PuertoModelo & { estados: string[] } {
  const estados: string[] = [];
  return {
    estados,
    async completar(mensajes): Promise<RespuestaModelo> {
      const e = estadoDe(mensajes);
      estados.push(e);
      const u = ultimo(mensajes);
      const tras = mensajes.at(-1)?.role === 'tool';
      // Crisis en curso: acompaña (riesgo «crisis»), sin vender.
      if (/^crisis: /m.test(e)) return json('Aquí sigo contigo 🤍 Si estás en peligro, llama al 123 o a la Línea 106. ¿Hay alguien cerca que te pueda acompañar?', { riesgo: 'crisis', tema: 'otro' });
      // con sus datos para agendar (los dio en el mismo mensaje), los registra, fija el servicio y la pasa.
      if (/persona/.test(u))
        return tras
          ? json('Listo 🌸 Tu pedido quedó para el equipo. Mientras tanto, aquí sigo para lo que necesites.', { tema: 'persona' })
          : herramienta(
              ['registrar_datos', { nombres: 'Laura', apellidos: 'Gómez', tipoDocumento: 'CC', numeroDocumento: '[DOC_1]', edad: 30 }],
              ['buscar_servicio', { consulta: 'plan premium' }],
              ['pasar_a_asesora', { motivo: 'pide_persona', resumen: 'Pide hablar con una persona.' }],
            );
      if (/cu[aá]nto/.test(u)) return json('La asesoría cuesta $300.000 y se abona al servicio 🌸', { tema: 'precio', afirmaciones: [{ tipo: 'precio', valor: '$300.000', fuente: 'INSTRUCCIONES' }] });
      if (/agendar/.test(u)) {
        if (!tras) return herramienta(['ver_horarios', {}]);
        const r = JSON.parse(String(mensajes.at(-1)!.content)) as { opciones?: { opcion: number; cuando: string }[] };
        return json(`Tengo estos espacios: ${(r.opciones ?? []).map((o) => `${o.opcion}) ${o.cuando}`).join(' · ')}. ¿Cuál prefieres?`, { tema: 'agenda', afirmaciones: [{ tipo: 'horario', valor: 'opciones', fuente: 'ver_horarios' }] });
      }
      return json('Con gusto te ayudo 🌸');
    },
  };
}

async function conversar(textos: readonly string[], opciones: { asesoraTomaElControl?: (m: Montaje) => boolean } = {}) {
  const doble = dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA });
  // el conocimiento del negocio llega por el CRM (sembrado como la carga real), no de los JSON del agente.
  Object.assign(doble.crm, conocimientoSembrado());
  const modelo = modeloAgente();
  const memoria = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined });
  let mm: Montaje | null = null;
  const releer = () => ({
    estado: mm?.llamadas.some((l) => l.metodo === 'abrir') ? 'open' : 'pending',
    asignada: mm && opciones.asesoraTomaElControl?.(mm) ? { tipo: 'User', id: '5' } : null,
    recientes: [],
  });
  const { salidas, m } = await correr(
    textos.map((t, i) => ({ texto: t, ...(i > 0 ? { estadoChatwoot: 'open' as const } : {}) })),
    {
      crmExtra: doble.crm,
      extra: { chatwoot: { equipoEscaladoId: '7', usuariosTecnicos: ['99'], tokenLectura: 'lectura-doble' }, infoTrasTraspaso: true, agendaIaConfirma: 'apagado' },
      leerMensajes: async () => [],
      releer: releer as never,
      antes: (x) => {
        mm = x;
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
  return { salidas, m, modelo };
}

describe('agente con IA · punto 7: pedir una persona se respeta y la IA sigue atendiendo mientras nadie tome el control', () => {
  it('pasa con la nota; después responde una pregunta y ofrece cupos con sus herramientas, sin reabrir el traspaso', async () => {
    const c = await conversar([PIDE_PERSONA, '¿cuánto cuesta la asesoría?', 'quiero agendar']);
    try {
      const [pide, precio, agenda] = c.salidas;
      assert.equal(pide!.estado, 'escalado', `${leido(pide!)} | ${pide!.flags.join(',')}`);
      assert.equal(pide!.motivo, 'pide_humano');
      assert.ok(pide!.notas.some((n) => /Pide hablar con una persona/.test(n)), `notas: ${JSON.stringify(pide!.notas)} | ${pide!.flags.join(',')}`);
      // Tras el traspaso: el agente con IA (no el silencio ni un acuse fijo).
      assert.ok(precio!.flags.includes('cerebro:tras_traspaso'), precio!.flags.join(','));
      assert.match(leido(precio!), /\$300\.000/);
      assert.ok(agenda!.flags.includes('cerebro:herramienta=ver_horarios'), agenda!.flags.join(','));
      assert.ok(agenda!.flags.some((f) => f.startsWith('agenda_ia:ofrecida=')), agenda!.flags.join(','));
      assert.match(leido(agenda!), /a\. m\.|p\. m\./);
      // El ESTADO le dijo al modelo que hay una nota para el equipo y que él sigue atendiendo.
      assert.ok(c.modelo.estados.some((e) => /^nota al equipo: /m.test(e)));
    } finally {
      await c.m.cerrar();
    }
  });

  it('si una asesora toma el control (se asigna), la IA calla', async () => {
    // Tras el traspaso, una asesora se asigna la conversación (una de las señales de «tomó el control» del panel).
    const c = await conversar([PIDE_PERSONA, '¿cuánto cuesta la asesoría?'], { asesoraTomaElControl: (m) => m.llamadas.some((l) => l.metodo === 'abrir') });
    try {
      const [pide, despues] = c.salidas;
      assert.equal(pide!.estado, 'escalado');
      assert.equal(despues!.enviado.length, 0, `${despues!.estado} ${despues!.motivo} | ${despues!.flags.join(',')}`);
      assert.ok(!despues!.flags.includes('cerebro:tras_traspaso'), despues!.flags.join(','));
    } finally {
      await c.m.cerrar();
    }
  });
});

describe('agente con IA · punto 5: riesgo vital', () => {
  it('el 123 y la Línea 106 al instante, nota URGENTE; en el mensaje siguiente la IA la acompaña, sin volver a la venta ni repetir la nota', async () => {
    const c = await conversar(['me quiero morir', 'no sé qué hacer, todo me sale mal']);
    try {
      const [vital, sigue] = c.salidas;
      assert.equal(vital!.motivo, 'riesgo_vital');
      assert.match(leido(vital!), /123/);
      assert.match(leido(vital!), /Línea 106/);
      assert.ok(vital!.notas.length >= 1);
      // Acompañamiento: responde (nunca silencio), con el 123 y la 106, y el ESTADO le dijo que hay una crisis.
      assert.ok(sigue!.enviado.length >= 1, `${sigue!.estado} ${sigue!.motivo} | ${sigue!.flags.join(',')}`);
      assert.match(leido(sigue!), /123/);
      assert.ok(sigue!.flags.includes('cerebro:tras_traspaso'), sigue!.flags.join(','));
      assert.ok(c.modelo.estados.some((e) => /^crisis: /m.test(e)));
      assert.ok(!sigue!.flags.some((f) => f.startsWith('agenda_ia:ofrecida=')), 'sin venta');
      assert.equal(sigue!.notas.length, 0, 'la nota URGENTE no se repite en cada mensaje');
    } finally {
      await c.m.cerrar();
    }
  });
});

describe('agente con IA · regla 2: solo cupos hábiles', () => {
  it('un domingo «para hoy»: el negocio no atiende ese día y ofrece los primeros cupos hábiles, aunque el CRM traiga uno del domingo', async () => {
    const DOMINGO = new Date('2026-11-15T14:00:00Z');
    const crm = crmFalso();
    const franjas = [
      { inicio: '2026-11-15T10:00:00-05:00', fin: '2026-11-15T10:30:00-05:00', cupoLibre: 2 },
      { inicio: '2026-11-16T09:00:00-05:00', fin: '2026-11-16T09:30:00-05:00', cupoLibre: 2 },
      { inicio: '2026-11-17T09:00:00-05:00', fin: '2026-11-17T09:30:00-05:00', cupoLibre: 2 },
      { inicio: '2026-11-18T15:00:00-05:00', fin: '2026-11-18T15:30:00-05:00', cupoLibre: 2 },
    ];
    Object.assign(crm, { agendaIaFranjas: async (q: { desde?: string }) => ({ activa: true, zona: 'America/Bogota' as const, motivo: null, franjas: franjas.filter((f) => !q.desde || f.inicio.startsWith(q.desde)) }) });
    const c = conversacion({ crm, iaConfirma: false });
    const antes = relojAgenda.ahora;
    relojAgenda.ahora = () => DOMINGO;
    try {
      const t = await c.turno('¿tienen cita para hoy?', [herramienta(['ver_horarios', { dia: '2026-11-15' }]), texto('Hoy domingo no atendemos 🌸 Te ofrezco el martes.')], { ahora: DOMINGO, primerMensaje: false });
      const r = JSON.parse(String(t.modelo.vistas.flatMap((v) => v.mensajes).find((m) => m.role === 'tool')!.content)) as { opciones: { cuando: string }[]; nota: string };
      assert.match(r.nota, /no atiende[\s\S]*domingo/);
      // Ni el domingo ni el lunes festivo: el primer cupo hábil es el martes.
      assert.ok(r.opciones.length > 0 && r.opciones.every((o) => !/domingo|lunes/.test(o.cuando)), JSON.stringify(r.opciones));
      assert.ok(!t.r!.flags.some((f) => f.includes('2026-11-15') || f.includes('2026-11-16')), t.r!.flags.join(','));
    } finally {
      relojAgenda.ahora = antes;
    }
    void AHORA_CEREBRO;
  });
});
