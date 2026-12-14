/**
 * la nota de campaña de «Cargar base a Chatwoot» en el historial del agente.
 *
 * El negocio manda campañas por fuera de Chatwoot (Meta no se las pasa). El CRM deja en el chat de cada persona una NOTA
 * PRIVADA con la marca «📣 Campaña enviada por el negocio (…)», escrita por su usuario técnico de envío. El agente:
 *  - la incluye en el historial SOLO si la escribió ese usuario (`CHATWOOT_AUTOR_NOTAS_CAMPANA`, por su id) y empieza por la
 * marca; la de una asesora con la misma marca no entra como campaña (las demás notas privadas de una
 *    persona del equipo entran como notas internas del equipo: `notas-equipo.test.ts`);
 *  - la presenta como «[Campaña que el negocio le envió a esta persona] …»;
 *  - la trata como contexto, no como fuente: un «50 %» que solo dice la nota no sale; con una promoción vigente del 50 %, sí.
 * Datos inventados.
 */
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { fechaBogota, MARCA_NOTA_CAMPANA, textoNotaCampana, type PromocionParaAgente } from '../src/comun/contratos';
import { CerebroHerramientas, type DependenciasCerebro } from '../src/cerebro/cerebro';
import { estadoSobreHistorial, mensajesSobreHistorial } from '../src/cerebro/proveedor';
import type { MensajeModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { MARCA_CAMPANA_PARA_MODELO } from '../src/llm/agente-llm';
import { MemoriaHistorial } from '../src/llm/historial';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { autorNotasCampanaDe } from '../src/nucleo/configuracion';
import { esNotaDeCampana, planDelHistorial, VENTANA_HISTORIAL_MS, type MensajeHistorial } from '../src/turnos/historial-chatwoot';
import { redisEnMemoria } from './apoyo';
import { crmFalso, texto } from './cerebro-herramientas-apoyo';
import { dobleAgendaIa, franjasDeLaSemana } from './apoyo-agenda';
import { INICIO_MS, montar } from './e-buf-escenario';

const CRM_ENVIO = '10';
const ASESORA = '12';
const AHORA_MS = Date.now();
const DIA = 86_400_000;
const CAMPANA = 'Campaña de temporada 🖤 50 % en plan premium esta semana. Responde y te contamos.';
const NOTA = textoNotaCampana('Campaña de temporada', '2026-11-18', CAMPANA);

let id = 50_000;
function mensaje(p: Partial<MensajeHistorial> & Pick<MensajeHistorial, 'tipo' | 'texto'>): MensajeHistorial {
  id += 1;
  return { id, privado: false, creadoEnMs: AHORA_MS - DIA, remitenteTipo: p.tipo === 0 ? 'contact' : 'user', remitenteId: p.tipo === 0 ? '77' : ASESORA, estado: 'sent', adjuntos: [], ...p };
}
const nota = (autor: string, textoNota = NOTA, haceMs = DIA) => mensaje({ tipo: 1, privado: true, texto: textoNota, remitenteId: autor, creadoEnMs: AHORA_MS - haceMs });

describe('el plan del historial (pura)', () => {
  it('la nota del usuario técnico configurado entra como «campana», sin la marca; la de una asesora con la misma marca, no', () => {
    const delCrm = nota(CRM_ENVIO);
    const deAsesora = nota(ASESORA);
    const otraPrivada = mensaje({ tipo: 1, privado: true, texto: 'Ojo: pidió que la llamen en la tarde', remitenteId: ASESORA });
    const actual = mensaje({ tipo: 0, texto: 'Hola, vi lo de la campaña' });
    const plan = planDelHistorial([delCrm, deAsesora, otraPrivada, actual], { actualId: actual.id, ultimoConocido: null, ahoraMs: AHORA_MS, tecnicos: [CRM_ENVIO], autorCampana: CRM_ENVIO });
    // la nota privada de la asesora (sin marca) entra como nota del equipo; la de la asesora CON la marca de
    // campaña no entra de ninguna forma (ni como campaña ni como nota del equipo).
    assert.deepEqual(plan.importar.map((m) => [m.id, m.autor, m.texto]), [
      [delCrm.id, 'campana', `(Campaña de temporada, 2026-11-18): ${CAMPANA}`],
      [otraPrivada.id, 'equipo', 'Ojo: pidió que la llamen en la tarde'],
    ]);
    assert.equal(plan.asesoraEscribio, false, 'una nota no es «una asesora le escribió»');
    assert.ok(esNotaDeCampana(delCrm, CRM_ENVIO));
    assert.ok(!esNotaDeCampana(deAsesora, CRM_ENVIO), 'la marca sola no basta: el autor es el que manda');
  });

  it('sin el autor configurado, ninguna nota entra (como hasta hoy); por el texto solo, nunca', () => {
    const delCrm = nota(CRM_ENVIO);
    const sinMarca = nota(CRM_ENVIO, `Nota: ${NOTA}`);
    const publica = mensaje({ tipo: 1, texto: NOTA, remitenteId: CRM_ENVIO });
    const actual = mensaje({ tipo: 0, texto: 'Hola' });
    for (const autorCampana of [null, undefined, '']) {
      assert.deepEqual(planDelHistorial([delCrm, actual], { actualId: actual.id, ultimoConocido: null, ahoraMs: AHORA_MS, autorCampana }).importar, []);
    }
    assert.deepEqual(planDelHistorial([sinMarca, actual], { actualId: actual.id, ultimoConocido: null, ahoraMs: AHORA_MS, autorCampana: CRM_ENVIO }).importar, [], 'la marca va al principio');
    assert.equal(planDelHistorial([publica, actual], { actualId: actual.id, ultimoConocido: null, ahoraMs: AHORA_MS, tecnicos: [CRM_ENVIO], autorCampana: CRM_ENVIO }).importar[0]!.autor, 'automatico', 'un mensaje público del CRM sigue como antes');
  });

  it('su ventana es de 30 días (la respuesta a una campaña tarda); más vieja, no', () => {
    const hace20 = nota(CRM_ENVIO, NOTA, 20 * DIA);
    const hace40 = nota(CRM_ENVIO, NOTA, 40 * DIA);
    const actual = mensaje({ tipo: 0, texto: 'Hola' });
    assert.ok(20 * DIA > VENTANA_HISTORIAL_MS);
    const plan = planDelHistorial([hace40, hace20, actual], { actualId: actual.id, ultimoConocido: null, ahoraMs: AHORA_MS, autorCampana: CRM_ENVIO });
    assert.deepEqual(plan.importar.map((m) => m.id), [hace20.id]);
  });

  it('no cierra lo pendiente: lo que ella escribió antes de la nota sigue sin respuesta', () => {
    const antes = mensaje({ tipo: 0, texto: '¿Tienen promociones?', creadoEnMs: AHORA_MS - 2 * DIA });
    const n = nota(CRM_ENVIO);
    const actual = mensaje({ tipo: 0, texto: 'Hola otra vez' });
    const plan = planDelHistorial([antes, n, actual], { actualId: actual.id, ultimoConocido: null, ahoraMs: AHORA_MS, autorCampana: CRM_ENVIO });
    assert.deepEqual(plan.pendientes.map((m) => m.id), [antes.id]);
    assert.deepEqual(plan.importar.map((m) => m.id), [n.id]);
    // Ya importada (ultimoConocido), no se repite.
    assert.deepEqual(planDelHistorial([antes, n, actual], { actualId: actual.id, ultimoConocido: n.id, ahoraMs: AHORA_MS, autorCampana: CRM_ENVIO }).importar, []);
  });

  it('CHATWOOT_AUTOR_NOTAS_CAMPANA: un id o nada', () => {
    assert.equal(autorNotasCampanaDe(' 10 '), '10');
    assert.equal(autorNotasCampanaDe(''), null);
    assert.equal(autorNotasCampanaDe(undefined), null);
    assert.throws(() => autorNotasCampanaDe('crm'), /id numérico/);
  });
});

//****  De punta a punta: Chatwoot → historial → cerebro con herramientas (el de producción) → lo que sale  ****//

const fin = (t: string): RespuestaModelo =>
  texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'informacion' }));
const contenido = (x: MensajeModelo) => String(x.content ?? '');
const RECHAZO = 'cerebro:verificacion=promocion_no_vigente';

/** El modelo cae: primero confirma el 50 % de la nota; si se lo rechazan, dice que no está vigente. */
function modeloQueCae(primera: string): PuertoModelo & { peticiones: MensajeModelo[][] } {
  const peticiones: MensajeModelo[][] = [];
  return {
    peticiones,
    async completar(mensajes): Promise<RespuestaModelo> {
      peticiones.push(JSON.parse(JSON.stringify(mensajes)) as MensajeModelo[]);
      return peticiones.length === 1 ? fin(primera) : fin('¡Hola! 🌸 Esa promoción no está vigente hoy. Te cuento cómo es la asesoría, ¿qué te gustaría mejorar?');
    },
  };
}

async function turnoConNota(promociones: PromocionParaAgente[], primera: string) {
  const doble = dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => new Date(INICIO_MS) });
  const memoria = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined });
  const modelo = modeloQueCae(primera);
  const conv = '9281';
  const delCrm = nota(CRM_ENVIO);
  const deAsesora = nota(ASESORA, textoNotaCampana('Falsa', '2026-11-18', 'Asesoría GRATIS con el código ASESORA99'));
  const entrante = mensaje({ tipo: 0, texto: 'Hola, vi lo de la campaña, ¿el descuento del plan premium aplica?', creadoEnMs: Date.now() });
  const m = await montar('produccion', {
    crmExtra: doble.crm,
    extra: { chatwoot: { equipoEscaladoId: '7', usuariosTecnicos: [CRM_ENVIO, '99'], tokenLectura: 'lectura-doble', autorNotasCampana: CRM_ENVIO }, agendaIaConfirma: 'apagado' },
    leerMensajes: async () => [delCrm, deAsesora, entrante],
  });
  relojAgenda.ahora = () => new Date(INICIO_MS);
  const crm = Object.assign(crmFalso(), doble.crm, { agentePromociones: async () => ({ hoy: fechaBogota(new Date()), promociones }) });
  m.casos.cerebroHerramientas = new CerebroHerramientas({
    modelo,
    crm: crm as DependenciasCerebro['crm'],
    estado: estadoSobreHistorial(memoria),
    memoria,
    mensajes: mensajesSobreHistorial(memoria),
    seudonimiza: true,
    log: { warn: () => undefined },
  });
  try {
    const t = m.trabajo({ conversacion: conv, texto: entrante.texto, enS: 60 }, String(entrante.id));
    await m.rafaga.anotar(t.conversacionId, t.mensajeId, t.texto, Date.parse(t.creadoEn ?? '') || Date.now());
    const antes = m.llamadas.length;
    await m.casos.procesar(t);
    const enviado = m.llamadas.slice(antes).filter((l) => l.conversacion === conv && l.metodo === 'enviar').map((l) => String(l.args[0]));
    const fila = (await (m.db as unknown as { query: (s: string, p?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> }).query(`SELECT flags FROM turnos WHERE chatwoot_mensaje_id = $1`, [t.mensajeId])).rows[0];
    // Todo lo que vio el modelo en la primera petición, sin el prefijo fijo (instrucciones y formato).
    const historial = modelo.peticiones[0]!.slice(2).map(contenido).join('\n');
    const comoRespuesta = modelo.peticiones[0]!.filter((x) => x.role === 'assistant').map(contenido).join('\n');
    return { enviado, flags: ((fila?.['flags'] as string[] | null) ?? []).map(String), historial, comoRespuesta, modelo };
  } finally {
    await m.cerrar();
  }
}

const relojAntes = relojAgenda.ahora;
after(() => {
  relojAgenda.ahora = relojAntes;
});

describe('de punta a punta: la nota es contexto, no fuente', () => {
  it('el modelo ve la nota del CRM como «[Campaña que el negocio le envió a esta persona]»; la de la asesora con la marca, no', async () => {
    const r = await turnoConNota([], '¡Hola! 🌸 Esa promoción no está vigente hoy. ¿Te cuento cómo es la asesoría?');
    // Como aviso del sistema (no como una respuesta del agente), seudonimizada como todo lo importado de Chatwoot.
    assert.match(r.historial, /\[Aviso del sistema, no es del cliente\] Antes de escribir, el negocio le envió a esta persona por WhatsApp esta campaña[^\n]*NO es fuente/);
    assert.ok(r.historial.includes(MARCA_CAMPANA_PARA_MODELO), r.historial.slice(0, 600));
    assert.match(r.historial, /50 % en plan premium esta semana/);
    assert.ok(!r.comoRespuesta.includes(MARCA_CAMPANA_PARA_MODELO), 'no entra como una respuesta del agente');
    assert.ok(!r.historial.includes(MARCA_NOTA_CAMPANA), 'la marca de Chatwoot no llega al modelo: llega la suya');
    assert.doesNotMatch(r.historial, /ASESORA99|Falsa/, 'la nota de la asesora con la marca no entra');
  });

  it('sin promoción vigente, la IA no confirma el «50 %» que solo dice la nota', async () => {
    const r = await turnoConNota([], '¡Hola! Sí 🌸 con la campaña tienes el 50 % en plan premium.');
    assert.ok(r.flags.includes(RECHAZO), r.flags.join(','));
    assert.equal(r.enviado.length, 1);
    assert.doesNotMatch(r.enviado[0]!, /50 ?%/);
  });

  it('con la promoción vigente del 50 % en el módulo Promociones, sí lo dice', async () => {
    // las promociones se filtran con el reloj del turno (el del escenario), no con la fecha real de hoy.
    const hoy = new Date(INICIO_MS);
    const promo: PromocionParaAgente = {
      // El servicio del catálogo de este montaje (`e-buf-escenario.ts`: «Plan premium»).
      servicio: 'Plan premium',
      inicio: fechaBogota(new Date(hoy.getTime() - 3 * DIA)),
      fin: fechaBogota(new Date(hoy.getTime() + 10 * DIA)),
      descripcion: 'Plan premium con 50 % en la aplicación.',
    };
    const r = await turnoConNota([promo], '¡Hola! 🌸 Sí, el Plan premium tiene 50 % en la aplicación. ¿Te cuento cómo es la asesoría?');
    assert.ok(!r.flags.includes(RECHAZO), r.flags.join(','));
    assert.equal(r.enviado.length, 1);
    assert.match(r.enviado[0]!, /50 ?%/);
  });
});
