/**
 * (latencia): el registro de tiempos por etapa, las herramientas de lectura en paralelo, los horarios
 * adelantados cuando la conversación va hacia agendar y el indicador «escribiendo…». Por comportamiento, con dobles: sin el
 * modelo real ni frases fijadas del cliente.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { CABECERA_HORARIOS } from '../src/cerebro/cerebro';
import { ejecutarLlamadas, efectosVacios, type ContextoHerramientas } from '../src/cerebro/herramientas';
import { estadoInicial } from '../src/cerebro/estado';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { PREFIJO_OFRECIDA } from '../src/motor/agenda-ia';
import { conCronometro, Cronometro, lineaDeTiempos, marcasDeTiempos, medirEtapa } from '../src/nucleo/tiempos';
import { configuracionEscribiendo, cuerpoEscribiendoWhatsapp, IndicadorEscribiendo } from '../src/integraciones/escribiendo';
import { clasificar } from '../src/turnos/evento';
import { AHORA, CONTEXTO, conversacion, crmFalso, herramienta, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const respuesta = (t: string, extra: Record<string, unknown> = {}) =>
  texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'informacion', ...extra }));

describe('registro de tiempos por etapa', () => {
  it('anota cada etapa del turno (también si lanza) y fuera de un turno solo ejecuta', async () => {
    let t = 1_000;
    const c = new Cronometro(() => t);
    await conCronometro(c, async () => {
      await medirEtapa('modelo', async () => {
        t += 250;
      });
      await medirEtapa('modelo', async () => {
        t += 100;
      });
      await assert.rejects(
        medirEtapa('revisor', async () => {
          t += 40;
          throw new Error('caído');
        }),
      );
    });
    assert.deepEqual(c.resumen(), { modelo: { ms: 350, n: 2 }, revisor: { ms: 40, n: 1 } });
    assert.deepEqual(marcasDeTiempos(c.resumen(), c.totalMs), ['t:modelo=350/2', 't:revisor=40', 't:total=390']);
    assert.match(lineaDeTiempos(c.resumen(), c.totalMs), /total=390ms · modelo=350ms×2 · revisor=40ms/);
    assert.equal(await medirEtapa('envio', async () => 7), 7);
  });

  it('el turno del cerebro deja el tiempo del modelo y de cada herramienta en su cronómetro', async () => {
    const conv = conversacion();
    const c = new Cronometro();
    await conCronometro(c, () => conv.turno('quiero agendar', [herramienta(['ver_horarios', {}]), respuesta('Tengo estos espacios…', { tema: 'agenda' })]));
    const etapas = c.resumen();
    assert.equal(etapas['modelo']?.n, 2);
    assert.equal(etapas['herramienta:ver_horarios']?.n, 1);
    assert.ok(etapas['estado']);
  });
});

describe('herramientas de lectura en paralelo', () => {
  /** El orden de inicio y fin de cada consulta (no el reloj: la máquina puede estar cargada). */
  const eventos: string[] = [];
  function contexto(crm: Record<string, unknown>): ContextoHerramientas {
    return {
      conversacionId: '1',
      contexto: CONTEXTO,
      crm,
      conocimiento: {
        buscarServicio: async () => {
          eventos.push('inicio:buscar');
          await espera(40);
          eventos.push('fin:buscar');
          return { fuente: 'crm', valor: [] };
        },
        indice: async () => ({ fuente: 'crm', valor: [] }),
        datosNegocio: async () => {
          eventos.push('inicio:datos');
          await espera(40);
          eventos.push('fin:datos');
          return { fuente: 'crm', valor: [{ tema: 'Horario', valor: 'lunes a viernes' }] };
        },
        reglas: async () => ({ fuente: 'crm', valor: [] }),
      },
      estado: estadoInicial(),
      datos: null,
      mensajesEnClaro: [],
      preguntaPendiente: null,
      ahora: AHORA,
      iaConfirma: false,
      efectos: efectosVacios(),
    };
  }
  const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('dos consultas pedidas juntas corren a la vez y quedan anotadas en el orden en que se pidieron', async () => {
    const c = contexto({});
    eventos.length = 0;
    const r = await ejecutarLlamadas(
      [
        { nombre: 'datos_negocio', argumentos: '{"tema":"horario"}' },
        { nombre: 'buscar_servicio', argumentos: '{"consulta":"algo que no existe"}' },
      ],
      c,
      () => true,
      'tope',
    );

    assert.equal(r.length, 2);
    assert.deepEqual(eventos.slice(0, 2).sort(), ['inicio:buscar', 'inicio:datos'], `no corrieron a la vez: ${eventos.join(', ')}`);
    assert.deepEqual(c.efectos.llamadas.map((l) => l.nombre), ['datos_negocio', 'buscar_servicio']);
  });

  it('lo que cambia algo corre en orden y el tope del turno se respeta', async () => {
    const orden: string[] = [];
    const crm = crmFalso();
    const c = contexto({
      agendaIaApartar: async (p: Parameters<typeof crm.agendaIaApartar>[0]) => {
        orden.push('apartar');
        return crm.agendaIaApartar(p);
      },
    });
    c.ofrecidasVistas = [{ opcion: 1, inicio: '2026-11-13T09:00:00-05:00' }];
    // Lo que se prueba aquí es el orden; los datos para agendar se prueban en revisor-alineado.test.ts.
    c.exigirDatos = false;
    const r = await ejecutarLlamadas(
      [
        { nombre: 'registrar_datos', argumentos: '{"nombres":"Ana"}' },
        { nombre: 'apartar_horario', argumentos: '{"opcion":1}' },
        { nombre: 'datos_negocio', argumentos: '{"tema":"x"}' },
      ],
      c,
      (i) => i < 2,
      'TOPE',
    );
    assert.equal(r[2], 'TOPE');
    assert.deepEqual(c.efectos.llamadas.map((l) => l.nombre), ['registrar_datos', 'apartar_horario']);
    assert.deepEqual(orden, ['apartar']);
  });
});

describe('horarios adelantados cuando la conversación va hacia agendar', () => {
  it('desde el primer mensaje recibe los horarios ya consultados (sin la vuelta de ver_horarios), y el saludo no los ofrece', async () => {
    const conv = conversacion();
    const { r, modelo } = await conv.turno('hola', [respuesta('¡Hola! ¿En qué te ayudo?')]);
    assert.ok(JSON.stringify(modelo.vistas[0]!.mensajes).includes(CABECERA_HORARIOS));
    assert.equal(conv.crm.llamadas.franjas, 1);
    assert.ok(!r!.flags.some((f) => f.startsWith(PREFIJO_OFRECIDA)), 'sin mostrarlos, no cuentan como ofrecidos');
  });

  it('con horarios ya ofrecidos (los está eligiendo), no se vuelven a consultar', async () => {
    const conv = conversacion();
    await conv.turno('quiero agendar', [herramienta(['ver_horarios', {}]), respuesta('Tengo estos espacios…', { tema: 'agenda', afirmaciones: [{ tipo: 'horario', valor: 'opciones', fuente: 'ver_horarios' }] })]);
    const antes = conv.crm.llamadas.franjas;
    const { modelo } = await conv.turno('déjame pensarlo', [respuesta('Claro, aquí estoy.', { tema: 'agenda' })]);
    assert.equal(conv.crm.llamadas.franjas, antes);
    assert.ok(!JSON.stringify(modelo.vistas[0]!.mensajes).includes(CABECERA_HORARIOS));
  });

  it('tras un turno de agenda, los recibe ya consultados; si los muestra, quedan ofrecidos y se puede apartar uno', async () => {
    const conv = conversacion({ iaConfirma: false });
    await conv.turno('me interesa agendar', [respuesta('¿Para qué servicio sería?', { tema: 'agenda' })]);
    const { r, modelo } = await conv.turno('para plan premium', [
      (mensajes) => {
        assert.ok(JSON.stringify(mensajes).includes(CABECERA_HORARIOS), 'sin horarios adelantados');
        return respuesta('Tengo estos espacios: 1) viernes 13 a las 9:00 a. m., 2) viernes 13 a las 3:00 p. m., 3) martes 17 a las 10:00 a. m. ¿Cuál te sirve?', {
          tema: 'agenda',
          afirmaciones: [{ tipo: 'horario', valor: 'tres opciones', fuente: 'HORARIOS' }],
        });
      },
    ]);
    assert.equal(modelo.vistas.length, 1, 'una sola llamada al modelo: sin la vuelta de ver_horarios');
    assert.ok(r!.flags.some((f) => f.startsWith(PREFIJO_OFRECIDA)), 'los horarios mostrados no quedaron ofrecidos');
    const { r: r3 } = await conv.turno('el segundo', [herramienta(['apartar_horario', { opcion: 2 }]), respuesta('Te dejé apartado ese cupo.', { tema: 'agenda', afirmaCupoApartado: true })]);
    assert.equal(conv.crm.llamadas.apartar.length, 1);
    assert.ok(r3!.flags.includes('agenda_ia:apartada'));
  });

  it('si el modelo no los muestra, no cuentan como ofrecidos', async () => {
    const conv = conversacion();
    await conv.turno('quiero agendar', [respuesta('¿Para qué servicio?', { tema: 'agenda' })]);
    const { r } = await conv.turno('¿y duele?', [respuesta('Es una molestia leve.', { tema: 'informacion' })]);
    assert.ok(!r!.flags.some((f) => f.startsWith(PREFIJO_OFRECIDA)));
  });

  it('con la agenda caída, el turno sigue sin horarios adelantados', async () => {
    const conv = conversacion({ crm: crmFalso({ caido: true }) });
    await conv.turno('quiero agendar', [respuesta('¿Para qué servicio?', { tema: 'agenda' })]);
    const { r, modelo } = await conv.turno('plan premium', [respuesta('Cuéntame qué día prefieres.', { tema: 'agenda' })]);
    assert.ok(r);
    assert.ok(!JSON.stringify(modelo.vistas[0]!.mensajes).includes(CABECERA_HORARIOS));
  });
});

describe('indicador «escribiendo…»', () => {
  it('se configura por entorno y sin lo necesario queda apagado', () => {
    assert.equal(configuracionEscribiendo({}).modo, 'apagado');
    assert.equal(configuracionEscribiendo({ AGENTE_ESCRIBIENDO: 'chatwoot' }).modo, 'chatwoot');
    const avisos: string[] = [];
    assert.equal(configuracionEscribiendo({ AGENTE_ESCRIBIENDO: 'whatsapp' }, (a) => avisos.push(a)).modo, 'apagado');
    assert.equal(avisos.length, 1);
    const w = configuracionEscribiendo({ AGENTE_ESCRIBIENDO: 'whatsapp', WHATSAPP_TOKEN: 'x', WHATSAPP_NUMERO_ID: '1234567890' });
    assert.equal(w.modo, 'whatsapp');
    assert.equal(w.whatsapp?.graphUrl, 'https://graph.facebook.com/v23.0');
  });

  it('en WhatsApp marca el mensaje como leído con «escribiendo» y un fallo no rompe el turno', async () => {
    const pedidos: { url: string; cuerpo: unknown }[] = [];
    const avisos: string[] = [];
    const i = new IndicadorEscribiendo(configuracionEscribiendo({ AGENTE_ESCRIBIENDO: 'whatsapp', WHATSAPP_TOKEN: 't', WHATSAPP_NUMERO_ID: '555000111' }), {}, { warn: (m) => avisos.push(m) });
    i.pedir = (async (url: string, init: { body: string }) => {
      pedidos.push({ url, cuerpo: JSON.parse(init.body) });
      return new Response(null, { status: 500 });
    }) as unknown as typeof fetch;
    i.encender('7', 'wamid.ABC');
    i.encender('7', null);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(pedidos.length, 1);
    assert.equal(pedidos[0]!.url, 'https://graph.facebook.com/v23.0/555000111/messages');
    assert.deepEqual(pedidos[0]!.cuerpo, cuerpoEscribiendoWhatsapp('wamid.ABC'));
    assert.equal(avisos.length, 1);
  });

  it('en Chatwoot lo enciende y lo apaga por el puerto', async () => {
    const llamadas: [string, boolean][] = [];
    const i = new IndicadorEscribiendo({ modo: 'chatwoot', whatsapp: null }, { escribiendo: async (c, e) => void llamadas.push([c, e]) });
    i.encender('9', null);
    i.apagar('9');
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(llamadas, [
      ['9', true],
      ['9', false],
    ]);
  });

  it('el id del mensaje de WhatsApp llega en el trabajo del turno', () => {
    const c = clasificar({ event: 'message_created', message_type: 'incoming', id: 10, content: 'hola', source_id: 'wamid.HBg123', conversation: { id: 5, status: 'pending' } });
    assert.equal(c.tipo, 'turno');
    assert.equal(c.tipo === 'turno' ? c.trabajo.fuenteId : null, 'wamid.HBg123');
  });
});
