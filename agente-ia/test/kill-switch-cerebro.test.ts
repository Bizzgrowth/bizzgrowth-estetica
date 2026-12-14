/**
 * (actas M2 y M3, defectos DEF-M2-09, DEF-M3-05 y AM-02): el cerebro con herramientas
 * (AGENTE_CEREBRO=herramientas, el de producción) respeta el apagado de emergencia (kill switch) del CRM.
 *
 * Lo que exige el contrato: suspensión en ≤ 60 s en las colas de mensajería,
 * < 5 min como tope, **sin ejecución de acciones pendientes**, reversible. Del lado del agente eso es:
 *  1. con el corte activo (global, de cuenta o de canal), el agente no responde, no llama al modelo ni a ninguna
 *     herramienta y deja la conversación a las personas (`pausa`);
 *  2. un turno que ya estaba en curso cuando se activó el corte no envía nada después: ni lo que redactó el modelo, ni la
 *     respuesta de respaldo del motor si el cerebro falló, y no ejecuta herramientas que cambian algo (apartar un cupo);
 *  3. al levantarlo, vuelve a responder.
 *
 * Montaje de producción (CasosTurno con PGlite, e-buf-escenario.ts) con el cerebro enchufado y modelos falsos. El corte
 * vive en un CRM doble que la prueba (o el propio modelo falso, «mientras redacta») cambia. Todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CerebroHerramientas, type DependenciasCerebro } from '../src/cerebro/cerebro';
import { estadoSobreHistorial, mensajesSobreHistorial } from '../src/cerebro/proveedor';
import type { ContextoAgente } from '../src/comun/contratos';
import type { MensajeModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { MemoriaHistorial } from '../src/llm/historial';
import { redisEnMemoria } from './apoyo';
import { conocimientoSembrado } from './apoyo-crm-sembrado';
import { herramienta, texto } from './cerebro-herramientas-apoyo';
import { dobleAgendaIa, franjasDeLaSemana } from './apoyo-agenda';
import { INICIO_MS, montar, type Montaje } from './e-buf-escenario';

type Pausa = ContextoAgente['pausa'];
const SIN_CORTE: Pausa = { global: false, cuenta: false, canal: false };
const AHORA = new Date(INICIO_MS);

/** El contexto del CRM del montaje de producción, con el corte que diga la prueba en este instante. */
function contexto(pausa: Pausa): ContextoAgente {
  return {
    cuentaId: 'c1',
    persona: { tipo: 'lead', id: '00000000-0000-0000-0000-00000000ebaa', nombre: 'Persona Ejemplo', nueva: false },
    recurrente: false,
    ajustes: { tono: 'calido', costoAsesoriaCop: 300_000, textoIdentificacion: '' },
    servicios: [{ nombre: 'Plan premium', descripcionPublica: 'El plan premium relaja los músculos de la expresión.', precioReferenciaCop: 1_000_000 }],
    referente: null,
    pausa: { ...pausa },
  };
}

/** Lo que el modelo falso hace con lo último que escribió el cliente; `alLlamar` corre ANTES de responder (el corte «mientras redacta»). */
type Guion = (cliente: string, trasHerramienta: boolean, mensajes: MensajeModelo[]) => RespuestaModelo | Error;

interface Corrida {
  m: Montaje;
  corte: { pausa: Pausa; consultas: number };
  llamadasModelo: () => number;
  doble: ReturnType<typeof dobleAgendaIa>;
  caminoActual: () => number;
  /** Un mensaje del cliente: lo que salió hacia ella y cómo quedó el turno. */
  paso: (conversacion: string, texto: string) => Promise<{ enviado: string[]; voz: number; estado: string | null; motivo: string | null; flags: string[] }>;
}

async function montarConCorte(guion: Guion): Promise<Corrida> {
  const corte = { pausa: { ...SIN_CORTE }, consultas: 0 };
  const doble = dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA });
  Object.assign(doble.crm, conocimientoSembrado());
  let llamadas = 0;
  const modelo: PuertoModelo = {
    async completar(mensajes): Promise<RespuestaModelo> {
      llamadas += 1;
      const u = [...mensajes].reverse().find((x) => x.role === 'user');
      const r = guion(String(u?.content ?? '').toLowerCase(), mensajes.at(-1)?.role === 'tool', mensajes);
      if (r instanceof Error) throw r;
      return r;
    },
  };
  let delCaminoActual = 0;
  const m = await montar('produccion', {
    // El modelo del camino de antes (sin el cerebro): si se le llama, la prueba lo cuenta.
    modelo: () => {
      delCaminoActual += 1;
      return 'Texto del camino de antes.';
    },
    crmExtra: {
      contexto: async () => {
        corte.consultas += 1;
        return contexto(corte.pausa);
      },
      pausa: async () => {
        corte.consultas += 1;
        return { ...corte.pausa };
      },
    },
  });
  const memoria = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined });
  m.casos.cerebroHerramientas = new CerebroHerramientas({
    modelo,
    crm: doble.crm as DependenciasCerebro['crm'],
    estado: estadoSobreHistorial(memoria),
    memoria,
    mensajes: mensajesSobreHistorial(memoria),
    log: { warn: () => undefined },
  });
  let id = 80_000;
  let enS = 0;
  const paso: Corrida['paso'] = async (conversacion, textoCliente) => {
    enS += 60;
    const antes = m.llamadas.length;
    const t = m.trabajo({ conversacion, texto: textoCliente, enS }, String((id += 1)));
    await m.rafaga.anotar(t.conversacionId, t.mensajeId, t.texto, Date.parse(t.creadoEn ?? '') || Date.now());
    await m.casos.procesar(t);
    const fila = (
      await (m.db as unknown as { query: (s: string, p?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> }).query(`SELECT flags, motivo, estado FROM turnos WHERE chatwoot_mensaje_id = $1`, [
        t.mensajeId,
      ])
    ).rows[0];
    const nuevas = m.llamadas.slice(antes).filter((l) => l.conversacion === conversacion);
    return {
      enviado: nuevas.filter((l) => l.metodo === 'enviar').map((l) => String(l.args[0])),
      voz: nuevas.filter((l) => l.metodo === 'enviarNotaDeVoz').length,
      estado: (fila?.['estado'] as string | null) ?? null,
      motivo: (fila?.['motivo'] as string | null) ?? null,
      flags: ((fila?.['flags'] as string[] | null) ?? []).map(String),
    };
  };
  return { m, corte, llamadasModelo: () => llamadas, doble, caminoActual: () => delCaminoActual, paso };
}

const RESPUESTA = 'El plan premium relaja los músculos de expresión 🌸 ¿Te gustaría agendar una asesoría?';
/** Un modelo razonable: busca el servicio y responde; ofrece horarios. */
const guionNormal: Guion = (cliente, trasHerramienta, mensajes) => {
  if (/horarios/.test(cliente)) {
    if (!trasHerramienta) return herramienta(['ver_horarios', {}]);
    const r = [...mensajes].reverse().find((x) => x.role === 'tool' && /"opciones"/.test(String(x.content)));
    const o = r ? ((JSON.parse(String(r.content)) as { opciones?: { opcion: number; cuando: string }[] }).opciones ?? []) : [];
    return texto(`Tengo estos horarios: ${o.map((x) => `${x.opcion}) ${x.cuando}`).join(' · ')}. ¿Cuál prefieres?`);
  }
  return trasHerramienta ? texto(RESPUESTA) : herramienta(['buscar_servicio', { consulta: 'plan premium' }]);
};

describe('el cerebro con herramientas respeta el apagado de emergencia del CRM', () => {
  for (const alcance of ['global', 'cuenta', 'canal'] as const) {
    it(`con el corte ${alcance} activo: no responde, no llama al modelo ni a ninguna herramienta y pasa a personas`, async () => {
      const c = await montarConCorte(guionNormal);
      try {
        c.corte.pausa = { ...SIN_CORTE, [alcance]: true };
        const s = await c.paso('9281', 'hola, quiero información del plan premium');
        assert.deepEqual(s.enviado, [], 'nada sale hacia el cliente');
        assert.equal(s.voz, 0, 'ninguna nota de voz');
        assert.equal(c.llamadasModelo(), 0, 'el cerebro no llamó al modelo');
        assert.equal(c.caminoActual(), 0, 'el camino de antes tampoco');
        assert.deepEqual(c.doble.llamadas, [], 'ninguna herramienta tocó el CRM');
        assert.equal(s.estado, 'escalado');
        assert.equal(s.motivo, 'pausa');
        assert.ok(s.flags.includes(`pausa_${alcance}`), s.flags.join(','));
      } finally {
        await c.m.cerrar();
      }
    });
  }

  it('un turno en curso: el corte llega mientras el modelo redacta y lo redactado no se envía', async () => {
    let c: Corrida | null = null;
    c = await montarConCorte((cliente, trasHerramienta) => {
      if (!trasHerramienta) return herramienta(['buscar_servicio', { consulta: 'plan premium' }]);
      // El supervisor corta mientras el modelo escribe la respuesta final.
      c!.corte.pausa = { ...SIN_CORTE, cuenta: true };
      return texto(RESPUESTA);
    });
    try {
      const s = await c.paso('9281', 'hola, quiero información del plan premium');
      assert.ok(c.llamadasModelo() >= 2, 'el turno sí estaba en curso con el modelo');
      assert.deepEqual(s.enviado, [], 'lo redactado después del corte no sale');
      assert.equal(s.voz, 0);
      assert.equal(s.estado, 'escalado');
      assert.equal(s.motivo, 'pausa');
      assert.ok(s.flags.includes('pausa_tras_modelo'), s.flags.join(','));
    } finally {
      await c.m.cerrar();
    }
  });

  it('un turno en curso: el corte llega y el modelo falla; la respuesta segura del cerebro tampoco sale', async () => {
    let c: Corrida | null = null;
    c = await montarConCorte(() => {
      c!.corte.pausa = { ...SIN_CORTE, global: true };
      return new Error('el modelo no respondió (doble)');
    });
    try {
      const s = await c.paso('9281', 'hola, quiero información del plan premium');
      assert.ok(c.llamadasModelo() >= 1, 'el turno pasó por el cerebro');
      assert.deepEqual(s.enviado, [], `nada sale después del corte: ${s.enviado.join(' | ')}`);
      assert.equal(s.voz, 0);
      assert.equal(s.estado, 'escalado', `${s.estado} ${s.motivo} ${s.flags.join(',')}`);
      assert.equal(s.motivo, 'pausa');
    } finally {
      await c.m.cerrar();
    }
  });

  it('un turno en curso: el corte llega y el cerebro no responde; la respuesta de respaldo del motor tampoco sale', async () => {
    const c = await montarConCorte(guionNormal);
    try {
      // El cerebro tarda y falla del todo (p. ej. su plazo venció) después de que el supervisor cortó: responde el motor.
      const cerebro = c.m.casos.cerebroHerramientas!;
      cerebro.turno = async () => {
        c.corte.pausa = { ...SIN_CORTE, cuenta: true };
        throw new Error('el cerebro no respondió (doble)');
      };
      const s = await c.paso('9281', 'hola, quiero información del plan premium');
      assert.deepEqual(s.enviado, [], `nada sale después del corte: ${s.enviado.join(' | ')} | ${s.flags.join(',')}`);
      assert.equal(s.voz, 0);
      assert.equal(s.estado, 'escalado', `${s.estado} ${s.motivo} ${s.flags.join(',')}`);
      assert.equal(s.motivo, 'pausa');
    } finally {
      await c.m.cerrar();
    }
  });

  it('un turno en curso: el corte llega y el cerebro no responde; el texto fijo del motor (autorización de datos) tampoco sale', async () => {
    const c = await montarConCorte(guionNormal);
    try {
      // R14: la aceptación de la autorización la registra el motor y la redacta el cerebro; si el cerebro no responde, sale el
      // texto fijo del motor, sin pasar por ningún modelo (`cerebro:sin_respuesta`, 0 llamadas).
      const cerebro = c.m.casos.cerebroHerramientas!;
      cerebro.turno = async () => {
        c.corte.pausa = { ...SIN_CORTE, cuenta: true };
        throw new Error('el cerebro no respondió (doble)');
      };
      const s = await c.paso('9282', 'sí, autorizo el servicio de mis datos');
      assert.ok(s.flags.includes('cerebro:sin_respuesta'), s.flags.join(','));
      assert.deepEqual(s.enviado, [], `nada sale después del corte: ${s.enviado.join(' | ')} | ${s.flags.join(',')}`);
      assert.equal(s.voz, 0);
      assert.equal(s.estado, 'escalado', `${s.estado} ${s.motivo} ${s.flags.join(',')}`);
      assert.equal(s.motivo, 'pausa');
    } finally {
      await c.m.cerrar();
    }
  });

  it('un turno en curso: tras el corte, el cerebro no aparta un cupo (sin ejecutar acciones pendientes)', async () => {
    let c: Corrida | null = null;
    c = await montarConCorte((cliente, trasHerramienta, mensajes) => {
      if (/me quedo con la primera/.test(cliente)) {
        if (trasHerramienta) return texto('Listo, Laura 🌸 Te aparté ese horario.');
        // El supervisor corta mientras el modelo decide apartar.
        c!.corte.pausa = { ...SIN_CORTE, cuenta: true };
        return herramienta(
          ['registrar_datos', { nombres: 'Laura', apellidos: 'Gómez Pérez', tipoDocumento: 'CC', numeroDocumento: '52323819', edad: 34 }],
          ['apartar_horario', { opcion: 1, servicio: 'Plan premium (tercio superior)', eligioElla: true }],
        );
      }
      return guionNormal(cliente, trasHerramienta, mensajes);
    });
    try {
      const oferta = await c.paso('9281', '¿qué horarios tienen para plan premium?');
      assert.equal(oferta.enviado.length, 1, `sin corte responde: ${oferta.flags.join(',')}`);
      assert.match(oferta.enviado[0]!, /Tengo estos horarios/);
      const s = await c.paso('9281', 'me quedo con la primera. Tengo 34 años, mi apellido es Gómez Pérez, me llamo Laura y mi cédula es 52323819');
      assert.deepEqual(s.enviado, [], 'nada sale después del corte');
      assert.equal(s.estado, 'escalado');
      assert.equal(s.motivo, 'pausa');
      assert.ok(s.flags.includes('cerebro:corte_en_turno'), s.flags.join(','));
      assert.deepEqual(
        c.doble.llamadas.filter((l) => l.ruta === 'apartar'),
        [],
        `ningún cupo apartado después del corte: ${JSON.stringify(c.doble.llamadas.map((l) => l.ruta))}`,
      );
    } finally {
      await c.m.cerrar();
    }
  });

  it('al levantar el corte, la conversación nueva vuelve a recibir respuesta del cerebro', async () => {
    const c = await montarConCorte(guionNormal);
    try {
      c.corte.pausa = { ...SIN_CORTE, cuenta: true };
      const cortado = await c.paso('9281', 'hola, quiero información del plan premium');
      assert.deepEqual(cortado.enviado, []);
      assert.equal(cortado.motivo, 'pausa');
      // «Volver a encender» en el panel: la bandera baja.
      c.corte.pausa = { ...SIN_CORTE };
      // La conversación que quedó con las personas no vuelve sola al bot (K6); una conversación nueva sí recibe respuesta.
      const s = await c.paso('9283', 'hola, quiero información del plan premium');
      assert.ok(c.llamadasModelo() >= 1, 'el cerebro volvió a llamar al modelo');
      assert.ok(s.enviado.some((e) => e.includes('El plan premium relaja')), `${s.estado} ${s.motivo} | ${s.enviado.join(' | ')} | ${s.flags.join(',')}`);
      assert.ok(s.flags.includes('cerebro:herramientas'), s.flags.join(','));
      assert.notEqual(s.motivo, 'pausa');
    } finally {
      await c.m.cerrar();
    }
  });
});
