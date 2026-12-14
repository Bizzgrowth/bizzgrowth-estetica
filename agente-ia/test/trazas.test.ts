/**
 * (transparencia): la traza seudonimizada de cada turno, su retención y lo que el cerebro aporta. Sintético.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { AlmacenTrazas, construirTraza, decisionDeTraza, diasDeTrazas, etapasDeTraza, herramientaOk } from '../src/transparencia/trazas';
import { basePGlite } from './apoyo';
import { AHORA, conversacion, herramienta, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

describe('traza por turno', () => {
  it('la retención va de 1 a 30 días (30 por defecto)', () => {
    assert.equal(diasDeTrazas({}), 30);
    assert.equal(diasDeTrazas({ AGENTE_TRAZAS_DIAS: '7' }), 7);
    const avisos: string[] = [];
    assert.equal(diasDeTrazas({ AGENTE_TRAZAS_DIAS: '90' }, (a) => avisos.push(a)), 30);
    assert.equal(avisos.length, 1);
  });

  it('las etapas van con los nombres del contrato y la decisión sale de lo que hizo el turno', () => {
    const etapas = etapasDeTraza({ decidir: { ms: 300, n: 1 }, contexto_crm: { ms: 120, n: 1 }, modelo: { ms: 2000, n: 2 }, 'herramienta:ver_horarios': { ms: 80, n: 1 }, 'herramienta:apartar_horario': { ms: 90, n: 1 }, revisor: { ms: 900, n: 1 }, envio: { ms: 60, n: 1 }, voz: { ms: 5, n: 1 } });
    assert.deepEqual(Object.fromEntries(etapas.map((e) => [e.nombre, e.ms])), { guardas: 180, contexto_crm: 120, modelo: 2000, herramientas: 170, revisor: 900, envio: 60, otra: 5 });
    assert.equal(decisionDeTraza({ escalar: true, motivo: 'pide_humano', respuesta: 'x', flags: [] }).tipo, 'paso_a_persona');
    assert.equal(decisionDeTraza({ escalar: false, motivo: null, respuesta: 'x', flags: ['agenda_ia:apartada', 'agenda_ia:reserva=r1'] }).tipo, 'aparto_cupo');
    assert.equal(decisionDeTraza({ escalar: false, motivo: null, respuesta: null, flags: [] }).tipo, 'silencio');
    assert.equal(herramientaOk('{"ok":false,"motivo":"faltan datos"}'), false);
    assert.equal(herramientaOk('{"opciones":[]}'), true);
  });

  it('el cerebro deja su parte seudonimizada: herramientas, revisor, modelo; sin el documento en claro', async () => {
    const conv = conversacion({ seudonimiza: true });
    const { r } = await conv.turno('Soy Ana Pérez, cc 1032456789, tengo 34', [
      herramienta(['registrar_datos', { nombres: 'Ana', apellidos: 'Pérez', tipoDocumento: 'CC', numeroDocumento: '[DOC_1]', edad: 34 }]),
      texto(JSON.stringify({ texto: 'Gracias, Ana. ¿Para qué servicio sería?', afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'agenda' })),
    ]);
    const t = r!.traza;
    assert.equal(t.herramientas[0]?.nombre, 'registrar_datos');
    assert.deepEqual(t.ficha?.escritos.sort(), ['apellidos', 'edad', 'nombres', 'numeroDocumento', 'tipoDocumento']);
    assert.equal(t.modelo?.llamadas, 2);
    assert.ok(!JSON.stringify(t).includes('1032456789'), 'el documento quedó en claro en la traza');
    // tampoco los nombres (el recibido, la respuesta y los argumentos de registrar_datos).
    const todo = JSON.stringify(t);
    for (const nombre of ['Ana', 'Pérez']) assert.ok(!new RegExp(`\\b${nombre}\\b`).test(todo), `«${nombre}» quedó en claro en la traza: ${todo.slice(0, 400)}`);
    assert.match(t.recibido, /\[NOMBRE_\d+\]/);
    assert.match(t.respuesta ?? '', /Gracias, \[NOMBRE_\d+\]/);
    // Sin seudonimizar en el modelo (AGENTE_CEREBRO_SEUDONIMIZA apagado), la traza también va sin nombres.
    const sin = await conversacion().turno('Hola, soy Ana Pérez', [texto(JSON.stringify({ texto: 'Hola, Ana 🌸 ¿En qué te ayudo?', afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'otro' }))], { nombresConocidos: ['Ana Pérez'] });
    assert.ok(!/\bAna\b|Pérez/.test(JSON.stringify(sin.r!.traza)), JSON.stringify(sin.r!.traza).slice(0, 300));
  });

  it('se guarda en la base, se lista por conversación con paginación y lo vencido se borra', async () => {
    const { db } = await basePGlite();
    const almacen = new AlmacenTrazas(db as unknown as ConstructorParameters<typeof AlmacenTrazas>[0], 30, undefined, Buffer.alloc(32, 7));
    const base = { conversacionId: '77', duracionMs: 10, etapas: {}, configuracion: { version: 0, estado: 'publicada' as const }, recibido: { texto: 'hola', adjuntos: [], rafaga: 1 }, decision: { tipo: 'respondio' as const, motivo: '' }, cerebro: null, respuesta: 'hola' };
    for (let i = 0; i < 3; i++) await almacen.guardar(construirTraza({ ...base, turnoId: `t-${i}`, inicio: new Date(Date.now() - (3 - i) * 1000) }));
    await almacen.guardar(construirTraza({ ...base, turnoId: 'viejo', inicio: new Date(Date.now() - 40 * 86_400_000) }));
    const p1 = await almacen.listar('77', 2, null);
    assert.deepEqual(p1.turnos.map((t) => t.turnoId), ['t-2', 't-1']);
    assert.equal(p1.siguiente, 't-1');
    const p2 = await almacen.listar('77', 2, p1.siguiente);
    assert.deepEqual(p2.turnos.map((t) => t.turnoId), ['t-0']);
    assert.equal(await almacen.leer('viejo'), null, 'una traza vencida no se entrega');
    assert.equal(await almacen.purgar(), 1);
    assert.equal((await almacen.leer('t-0'))?.recibido.texto, 'hola');
    // En la base, el contenido va cifrado: el texto no se lee en ninguna columna.
    const crudo = JSON.stringify((await db.query('SELECT * FROM trazas_turno')).rows);
    assert.ok(!crudo.includes('hola'), 'la traza quedó en claro en la base');
    // Sin la clave, no se guarda nada.
    const sinClave = new AlmacenTrazas(db as unknown as ConstructorParameters<typeof AlmacenTrazas>[0], 30);
    await sinClave.guardar(construirTraza({ ...base, turnoId: 'sin-clave', inicio: new Date() }));
    assert.equal(await almacen.leer('sin-clave'), null);
  });
});
