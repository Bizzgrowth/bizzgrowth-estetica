/**
 * R10 (: el modelo tiene que recibir las piezas correctas del conocimiento y poder citarlas.
 *  · C26: el Fixer (un equipo: «Fixer DV9») se describió con la ficha del Plan total (la base no decía qué es el Fixer);
 *  · K04: «Sí, atendemos hombres» salió sin fuente (la respuesta está en las preguntas frecuentes del negocio);
 *  · N04: los cuidados del plan premium están en la base, no llegaban al modelo y la verificación los quitaba.
 * Base local del negocio (sin el CRM); modelo falso.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { ConocimientoDelCrm } from '../src/cerebro/catalogo';
import { hechosDelTurno } from '../src/cerebro/hechos';
import { conocimientoSembrado } from './apoyo-crm-sembrado';
import { estaPublicada, verificarSalida } from '../src/llm/verificar-salida';
import { normalizar } from '../src/motor/salida';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { AHORA, conversacion, herramienta, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const SIN_PRIMER = { primerMensaje: false };
const json = (x: Record<string, unknown>) => texto(JSON.stringify({ afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', ...x }));
// los hechos salen del CRM (aquí, uno falso sembrado como la carga real), no de los JSON locales.
const hechos = (m: string) => hechosDelTurno({ mensajes: [m], servicioActual: null, costoAsesoriaCop: 300_000, conocimiento: new ConocimientoDelCrm(conocimientoSembrado()) });

describe('R10 · U2: C26, el Fixer con su propia ficha', () => {
  // «qué es» lo trae la ficha del CRM (`servicio_ficha_agente`); el agente ya no lo completa con el manual local.
  it('dos fichas del CRM llegan separadas: cada una con lo suyo', async () => {
    const crm = {
      agenteCatalogoBuscar: async () => ({
        resultados: [
          { nombre: 'Fixer', resumen: 'Qué es: Equipo que combina microagujas robotizadas y plan de apoyo.', precioDecible: null },
          { nombre: 'Plan total', resumen: 'Qué es: Conjunto de servicios inyectables de plan integral.', precioDecible: null },
        ],
      }),
    };
    const h = await hechosDelTurno({ mensajes: ['quiero info del Fixer plan integral'], servicioActual: null, costoAsesoriaCop: 300_000, conocimiento: new ConocimientoDelCrm(crm) });
    const fixer = h.find((x) => x.texto.startsWith('Fixer:'))!;
    const total = h.find((x) => x.texto.startsWith('Plan total:'))!;
    assert.match(fixer.texto, /^Fixer: Qué es: Equipo que combina microagujas robotizadas y plan de apoyo/);
    assert.doesNotMatch(fixer.texto, /inyectables|plan premium|complementos/);
    assert.match(total.texto, /Conjunto de servicios inyectables de plan integral/);
  });
});

describe('R10 · U2: K04, «atienden hombres» llega con su fuente', () => {
  // (el conocimiento se consulta en vivo): el modelo lo busca con datos_negocio y cita la
  // herramienta (ya no llega por regex en HECHOS).
  it('el modelo lo busca, lo cita y la afirmación pasa la verificación de fuentes', async () => {
    const c = conversacion();
    const { r } = await c.turno('y atienden hombres? es para mi esposo', [herramienta(['datos_negocio', { tema: 'atienden hombres' }]), json({ texto: 'Sí, atendemos hombres, con los mismos servicios 🌸', afirmaciones: [{ tipo: 'servicio', valor: 'atendemos hombres', fuente: 'datos_negocio' }] })], SIN_PRIMER);
    assert.ok(r);
    assert.match(r.texto, /atendemos hombres/);
    assert.ok(!r.flags.includes('cerebro:afirmacion_sin_fuente'));
  });
  it('negativo: sin la pregunta, no hay hecho de hombres (no se llena el turno de fichas)', async () => {
    assert.ok(!(await hechos('cuánto vale la asesoría?')).some((x) => x.id.startsWith('H-FAQ-ATIENDEN')));
    // la ficha fija va siempre; las preguntas frecuentes, solo las pertinentes.
    assert.ok(!(await hechos('hola')).some((x) => x.id.startsWith('H-FAQ-')));
  });
});

describe('R10 · U2: N04, los cuidados publicados llegan al modelo y no se quitan', () => {
  // los cuidados van en la ficha del CRM («Recuperación y cuidados» de `servicio_ficha_agente`).
  it('los cuidados de la ficha del CRM van en HECHOS', async () => {
    const crm = {
      agenteCatalogoBuscar: async () => ({
        resultados: [{ nombre: 'Plan premium (tercio superior)', resumen: 'Qué es: Inyección que relaja los músculos. Recuperación y cuidados: nada de ejercicio, piscina, turco ni sauna por 48 horas.', precioDecible: null }],
      }),
    };
    const h = await hechosDelTurno({ mensajes: ['hola, qué cuidados debo tener después del plan premium?'], servicioActual: null, costoAsesoriaCop: 300_000, conocimiento: new ConocimientoDelCrm(crm) });
    assert.match(h.find((x) => x.id === 'H-PROC-1')!.texto, /Recuperación y cuidados: .*48 horas/);
  });
  it('N04: el modelo los da citándolos y salen tal cual (antes: «te los indica el profesional»)', async () => {
    const c = conversacion();
    const cuidados = 'Lo general que publica el negocio: no acostarte, no masajear ni poner calor o presión en la zona durante las primeras 4 a 5 horas; nada de ejercicio, piscina, turco ni sauna por 48 horas, y nada de licor ni cafeína por 3 días 🌸';
    // la ficha del servicio la busca el modelo (buscar_servicio) y la cita.
    const { r } = await c.turno('hola, qué cuidados debo tener después del plan premium?', [herramienta(['buscar_servicio', { consulta: 'plan premium' }]), json({ texto: cuidados, afirmaciones: [{ tipo: 'cuidados', valor: 'cuidados del plan premium', fuente: 'buscar_servicio' }] })], SIN_PRIMER);
    assert.ok(r);
    assert.match(r.texto, /nada de ejercicio, piscina, turco ni sauna por 48 horas/);
    assert.ok(!r.flags.some((f) => f.startsWith('cerebro:verificacion=especializado')), r.flags.join(','));
  });
  it('negativo: una indicación que NO está publicada no sale: el turno de salud va al revisor (modelo), que la rechaza', async () => {
    // ya no la quita una regex sobre el texto; la juzga el revisor con los HECHOS a la vista.
    const c = conversacion({ revisor: { revisar: async (m) => (/ibuprofeno/.test(m.candidata) ? { ok: false, correcciones: ['Eso no está publicado: sin indicaciones profesionales.'] } : { ok: true }) } });
    const { r } = await c.turno('hola, qué cuidados debo tener después del plan premium?', [
      json({ texto: 'Ponte hielo en la zona cada hora y toma ibuprofeno si te duele 🌸', afirmaciones: [{ tipo: 'cuidados', valor: 'hielo', fuente: 'H-PROC-1' }] }),
      json({ texto: 'Ponte hielo en la zona cada hora y toma ibuprofeno si te duele 🌸', afirmaciones: [{ tipo: 'cuidados', valor: 'hielo', fuente: 'H-PROC-1' }] }),
      json({ texto: 'Ponte hielo en la zona cada hora y toma ibuprofeno si te duele 🌸', afirmaciones: [{ tipo: 'cuidados', valor: 'hielo', fuente: 'H-PROC-1' }] }),
    ], SIN_PRIMER);
    assert.ok(r);
    assert.doesNotMatch(r.texto, /ibuprofeno/);
  });
  it('verificarSalida: con lo publicado del turno la frase pasa; sin la opción o sin lo publicado, como antes', () => {
    const frase = 'No acostarse, no masajear ni poner calor o presión en la zona durante las primeras 4 a 5 horas.';
    const publicado = 'Plan premium: Cuidados generales publicados por el negocio: No acostarse, no masajear ni poner calor o presión en la zona durante las primeras 4 a 5 horas; nada de ejercicio por 48 horas.';
    assert.equal(verificarSalida(frase, [], 300_000, publicado, undefined, { indicacionesPublicadas: true }).ok, true);
    assert.equal(verificarSalida(frase, [], 300_000, '', undefined, { indicacionesPublicadas: true }).motivo, 'especializado');
    assert.equal(verificarSalida(frase, [], 300_000, publicado).motivo, 'especializado', 'el camino actual no cambia');
    assert.equal(estaPublicada('Toma ibuprofeno cada 8 horas', normalizar(publicado)), false);
  });
});
