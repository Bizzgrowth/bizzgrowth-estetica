import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { MensajeChatwootLeido } from '../src/integraciones/lector-chatwoot';
import type { ConversacionDerivada } from '../src/modulos/crm/conversaciones-derivadas';
import {
  ETAPAS_CITA,
  MOTIVOS,
  PASOS_QUE_QUIEREN_AGENDAR,
  ETIQUETAS_QUIEREN_AGENDAR,
  VARIABLE_CORTE_AGENDAR_ASESORIA,
  acumularEmbudo,
  calcularEmbudo,
  corteAgendarAsesoria,
  esNotaConMotivo,
  esNotaDeAgenda,
  motivoDeNota,
  normalizarEtapa,
  seguimientoEmbudoNuevo,
} from '../src/modulos/supervision/embudo-ia';

/**
 * Embudo de la IA de WhatsApp (R-16 y del informe). Cada etapa con
 * datos inventados: ni nombres, ni teléfonos, ni texto de nadie. Reglas puras: nada sale a la red.
 */

const BOT = 1;
const ASESORA = 7;
const TECNICO = 12; // «Sistema · CRM administración»: técnico por agentes() (correo .invalid).

const HOY_9 = Date.parse('2026-11-06T09:00:00-05:00');
const HACE_3_DIAS = Date.parse('2026-11-03T10:00:00-05:00');
const min = (base: number, m: number) => Math.floor((base + m * 60_000) / 1000);

const TRASPASO_AGENDA =
  'Agente de IA: paso esta conversación a una persona. Por qué: quiere agendar su asesoría y ya dio el día; el agente le pidió los datos de su perfil. Lo que ya dio: día viernes.\nResumen del agente: quiere precio';
const TRASPASO_PIDE = 'Agente de IA: paso esta conversación a una persona. Por qué: el cliente pidió hablar con una persona.';
const MARCA_AGENDA =
  'Agente de IA (sigue atendiendo; no se le avisó al cliente): para el equipo. Por qué: quiere agendar una asesoría: el agente le pide el día y la hora.';
const MARCA_PRECIO = 'Agente de IA (sigue atendiendo; no se le avisó al cliente): para el equipo. Por qué: preguntó el precio; se le explicó que el valor se define en la asesoría.';

/** Mensajes de una conversación, con ids crecientes. */
function hilo() {
  let id = 0;
  const lista: MensajeChatwootLeido[] = [];
  const poner = (m: Omit<MensajeChatwootLeido, 'id'>) => {
    lista.push({ id: ++id, ...m } as MensajeChatwootLeido);
    return lista[lista.length - 1]!;
  };
  return {
    lista,
    cliente: (en: number) => poner({ content: 'hola', message_type: 0, private: false, created_at: en, sender: { id: 900, type: 'contact' } }),
    bot: (en: number) => poner({ content: 'respuesta', message_type: 1, private: false, created_at: en, sender: { id: BOT, type: 'agent_bot' } }),
    notaBot: (en: number, texto: string) => poner({ content: texto, message_type: 1, private: true, created_at: en, sender: { id: BOT, type: 'agent_bot' } }),
    persona: (en: number) => poner({ content: 'te atiendo', message_type: 1, private: false, created_at: en, sender: { id: ASESORA, type: 'user' } }),
    notaPersona: (en: number) => poner({ content: 'lo reviso', message_type: 1, private: true, created_at: en, sender: { id: ASESORA, type: 'user' } }),
    tecnico: (en: number) => poner({ content: 'Recordatorio', message_type: 1, private: false, created_at: en, sender: { id: TECNICO, type: 'user' } }),
  };
}

/** Una conversación como la deja el sincronizador (`acumular`). */
function conversacion(id: number, parcial: Partial<ConversacionDerivada> & { mensajes?: MensajeChatwootLeido[] } = {}): ConversacionDerivada & { mensajes: MensajeChatwootLeido[] } {
  const mensajes = parcial.mensajes ?? [];
  const notas = mensajes
    .filter(m => m.private && m.message_type === 1)
    .map(m => ({ autor: m.sender?.type === 'agent_bot' ? 'Agente de IA' : 'Asesora', tipo: (m.sender?.type === 'agent_bot' ? 'agente' : 'asesora') as 'agente' | 'asesora', texto: m.content ?? '', en: m.created_at * 1000 }))
    .reverse()
    .slice(0, 10);
  return {
    id,
    bandejaId: 4,
    estado: 'open',
    creadaEn: HOY_9,
    ultimaActividad: HOY_9,
    marca: '',
    etiquetas: [],
    contactoId: 900 + id,
    identidadHash: null,
    ficha: null,
    ultimoMensajeId: mensajes.reduce((x, m) => Math.max(x, m.id), 0),
    mensajesCompletos: true,
    mensajesCliente: mensajes.filter(m => m.message_type === 0).length,
    primerEntrante: null,
    primeraAgente: null,
    primeraAsesora: null,
    mensajesAgente: mensajes.filter(m => m.message_type === 1 && !m.private && m.sender?.type === 'agent_bot').length,
    asesoras: {},
    intenciones: [],
    tratamientos: {},
    notas,
    casos: [],
    interesAgente: [],
    primerTratamiento: null,
    asignadaA: null,
    pasoAgenda: null,
    ultimoEntrante: null,
    ultimoNegocio: null,
    ...parcial,
    mensajes,
  };
}

//*******************************//
//****  Regla pura: motivos  ****//
//*******************************//

describe('embudo de la IA · el motivo de la nota del agente', () => {
  it('lee solo el «Por qué»: ni «Lo que ya dio» ni el «Resumen del agente» (que puede llevar lo que escribió el cliente)', () => {
    assert.equal(motivoDeNota(TRASPASO_AGENDA), 'agenda');
    assert.equal(motivoDeNota('Agente de IA: paso esta conversación a una persona. Por qué: el cliente pidió hablar con una persona.\nResumen del agente: quiere agendar'), 'pide_persona');
    assert.equal(motivoDeNota('Agente de IA: paso esta conversación a una persona. Por qué: el agente consideró que debe atenderla una persona. Además: llegó fuera del horario de la IA (AGENTE_HORARIO_IA=en-horario).'), 'otro');
    assert.equal(motivoDeNota('Agente de IA: URGENTE. WhatsApp rechazó mi última respuesta y la persona NO la recibió (error: 131047). Paso la conversación a una persona.'), 'fallo');
    assert.equal(motivoDeNota(null), 'otro');
  });

  it('la marca «sigue atendiendo» tiene motivo pero no es un traspaso; una nota de voz del agente no tiene motivo', () => {
    assert.equal(esNotaConMotivo(MARCA_AGENDA), true);
    assert.equal(esNotaDeAgenda(MARCA_AGENDA), true);
    assert.equal(esNotaDeAgenda(MARCA_PRECIO), false);
    assert.equal(esNotaConMotivo('Agente de IA: esta respuesta salió solo como nota de voz. Su texto: ¿quiere agendar su asesoría?'), false);
    assert.equal(esNotaDeAgenda('Agente de IA: esta respuesta salió solo como nota de voz. Su texto: ¿quiere agendar su asesoría?'), false);
  });

  it('las etapas de cita se comparan sin tildes ni mayúsculas', () => {
    assert.equal(normalizarEtapa('  ASesoría   PROMO '), 'asesoria promo');
    assert.deepEqual(ETAPAS_CITA.map(normalizarEtapa), ['asesoria', 'asesoria promo', 'asesorias del mes']);
  });
});

describe('embudo de la IA · el seguimiento mensaje a mensaje', () => {
  const tecnicos = new Set([TECNICO]);

  it('un traspaso sin respuesta de una persona no cuenta como respondido (ni con el bot, un técnico o una nota privada)', () => {
    const h = hilo();
    h.cliente(min(HOY_9, 0));
    h.notaBot(min(HOY_9, 1), TRASPASO_PIDE);
    h.bot(min(HOY_9, 2));
    h.tecnico(min(HOY_9, 3));
    h.notaPersona(min(HOY_9, 4));
    const s = acumularEmbudo(seguimientoEmbudoNuevo(), h.lista, tecnicos, true);
    assert.equal(s.traspaso?.motivo, 'pide_persona');
    assert.equal(s.respondidaEn, null);
  });

  it('cuenta la primera respuesta pública de una persona DESPUÉS del primer traspaso, y una anterior no', () => {
    const h = hilo();
    h.cliente(min(HOY_9, 0));
    h.persona(min(HOY_9, 1)); // antes del traspaso: no lo atiende
    h.notaBot(min(HOY_9, 2), TRASPASO_AGENDA);
    h.notaBot(min(HOY_9, 5), TRASPASO_PIDE); // un segundo traspaso no cambia el primero
    h.persona(min(HOY_9, 14));
    h.persona(min(HOY_9, 30));
    const s = acumularEmbudo(seguimientoEmbudoNuevo(), h.lista, tecnicos, true);
    assert.equal(s.traspaso?.motivo, 'agenda');
    assert.equal((s.respondidaEn! - s.traspaso!.en) / 60_000, 12);
    assert.equal(s.notaAgenda, true);
  });

  it('es incremental e idempotente: releer lo mismo no cambia nada, y lo nuevo se suma', () => {
    const h = hilo();
    h.notaBot(min(HOY_9, 0), TRASPASO_PIDE);
    const primero = acumularEmbudo(seguimientoEmbudoNuevo(), h.lista, tecnicos, true);
    assert.deepEqual(acumularEmbudo(primero, h.lista, tecnicos, true), primero);
    h.persona(min(HOY_9, 7));
    const segundo = acumularEmbudo(primero, h.lista.slice(-1), tecnicos, true);
    assert.equal((segundo.respondidaEn! - segundo.traspaso!.en) / 60_000, 7);
  });
});

//*****************************************************//
//****  Contrato con el agente de IA (lee su código)  ****//
//*****************************************************//

describe('embudo de la IA · contrato con el agente de IA (lee su código)', () => {
  const raiz = join(__dirname, '..', '..', 'agente-ia', 'src', 'turnos');
  const decidir = readFileSync(join(raiz, 'decidir.ts'), 'utf8');
  const herramientasAgente = readFileSync(join(raiz, '..', 'cerebro', 'herramientas.ts'), 'utf8');
  const contratos = readFileSync(join(__dirname, '..', '..', 'contratos', 'src', 'pipeline-asesoras.ts'), 'utf8');

  it('cada motivo de una línea de `notaDeEscalado` cae en su grupo (y solo «otro» y el filtro sexual quedan en «otro»)', () => {
    const bloque = /const legible: Record<string, string> = \{([\s\S]*?)\n  \};/.exec(decidir)?.[1];
    assert.ok(bloque, 'no se encontró la tabla `legible` de notaDeEscalado');
    const entradas = [...bloque.matchAll(/^ {4}(\[?[A-Za-z_]+\]?):\s*(?:\/\/[^\n]*\n\s*)?'([^'\n]+)',$/gm)].map(m => ({ clave: m[1]!, texto: m[2]! }));
    assert.ok(entradas.length >= 30, `solo se leyeron ${entradas.length} motivos de una línea`);
    const esperado: Record<string, string> = {
      urgencia_grave: 'negocio',
      especializado: 'negocio',
      incidencia_tras_servicio: 'negocio',
      area_negocio: 'negocio',
      '[MOTIVO_CRITERIO_PROFESIONAL]': 'negocio',
      pide_humano: 'pide_persona',
      pausa: 'fallo',
      fuga_precio: 'precio',
      '[MOTIVO_PRECIO_EXACTO]': 'precio',
      incierto: 'fallo',
      fallido: 'fallo',
      envio_rechazado: 'fallo',
      conversacion_larga: 'fallo',
      '[MOTIVO_MODELO_SIN_RESPUESTA]': 'fallo',
      '[MOTIVO_FUERA_DE_HORARIO]': 'fallo',
      '[MOTIVO_AGENDA_LISTA]': 'agenda',
      agendar_completo: 'agenda',
      '[MOTIVO_AGENDA_INCOMPLETA]': 'agenda',
      '[MOTIVO_AGENDA_MENOS_2H]': 'agenda',
      // la cita confirmada por la IA y la reserva sin datos.
      '[MOTIVO_AGENDA_IA_CONFIRMADA]': 'agenda',
      '[MOTIVO_AGENDA_IA_SIN_DATOS]': 'agenda',
      '[MOTIVO_GESTION_CITA]': 'agenda',
      '[MOTIVO_VARIAS_PERSONAS]': 'agenda',
      '[MOTIVO_PAGO]': 'agenda',
      // el cliente canceló la cita que el equipo tenía para confirmar.
      '[MOTIVO_CUPO_LIBERADO]': 'agenda',
      // quería agendar y los profesionales del servicio no tienen horario cargado.
      '[MOTIVO_SIN_HORARIO_PROFESIONALES]': 'agenda',
      cita_inventada: 'agenda',
      '[MOTIVO_ADJUNTO_FOTO]': 'adjunto',
      '[MOTIVO_ADJUNTO_ARCHIVO]': 'adjunto',
      adjunto_sin_texto: 'adjunto',
      queja: 'queja',
      duda_sin_respuesta: 'sin_respuesta',
      '[MOTIVO_REPITE_SIN_AVANZAR]': 'sin_respuesta',
      '[MOTIVO_FUERA_DE_CATALOGO]': 'sin_respuesta',
      idioma_ingles: 'sin_respuesta',
      por_confirmar: 'sin_respuesta',
      revocacion_datos: 'datos',
      solicitud_datos: 'datos',
      riesgo_vital: 'riesgo',
      contenido_inapropiado: 'riesgo',
      otro: 'otro',
      contenido_sexual: 'otro',
    };
    const leidos = new Map(entradas.map(e => [e.clave, motivoDeNota(`Agente de IA: paso esta conversación a una persona. Por qué: ${e.texto}.`)]));
    for (const [clave, motivo] of leidos) {
      if (clave in esperado) assert.equal(motivo, esperado[clave], `${clave}: «${entradas.find(e => e.clave === clave)!.texto.slice(0, 60)}…»`);
      else assert.notEqual(motivo, 'otro', `motivo nuevo del agente sin grupo: ${clave}`);
    }
    // Los de varias líneas (agendar, precio, pagos, promoción de spa, fuera de alcance), con su texto de hoy.
    assert.equal(motivoDeNota('Por qué: quiere agendar una asesoría: el agente le pide el día, la franja y los datos de su perfil.'), 'agenda');
    assert.equal(motivoDeNota('Por qué: el cliente insiste en el precio (ya preguntó antes); se le explicó que se define en la asesoría.'), 'precio');
    assert.equal(motivoDeNota('Por qué: pregunta por medios de pago o financiación (lo que no está publicado, el agente no lo dio).'), 'precio');
    // la promoción de spa salió del agente; la única fuente es el módulo «Promociones».
    assert.equal(motivoDeNota('Por qué: preguntó por promociones (no están publicadas: el agente no las dio y le dijo que el equipo se las confirma al agendar).'), 'precio');
    assert.equal(motivoDeNota('Por qué: preguntó por algo que el negocio no atiende (tatuajes); el agente le dijo, con su texto fijo, que el negocio no lo atiende.'), 'negocio');
    // pasar_a_asesora con motivo `promocion` (campaña que no conoce) escribe la nota de `duda_sin_respuesta`.
    assert.ok(/promocion: 'duda_sin_respuesta'/.test(herramientasAgente), 'pasar_a_asesora `promocion` ya no usa la nota de duda_sin_respuesta');
    assert.equal(motivoDeNota('Por qué: el agente no encontró la respuesta en la información publicada.'), 'sin_respuesta');
    assert.ok(decidir.includes('preguntó por promociones (no están publicadas'));
    assert.ok(decidir.includes("'quiere agendar una asesoría: el agente le pide el día, la franja"));
    assert.ok(decidir.includes('preguntó por algo que el negocio no atiende'));
    assert.equal(MOTIVOS.length, 10);
  });
});

//*************************************************//
//****  El servicio, con PGlite y dobles (sin red)  ****//
//*************************************************//

describe('embudo de la IA · : las etiquetas de la agenda de la IA', () => {
  const entrada = (cohorte: ConversacionDerivada[], extra: { reservaIaConfirmada?: Set<number>; corteAgendarAsesoria?: number | null } = {}) =>
    calcularEmbudo({ cohorte, seguimientos: new Map(), datosEnFicha: new Set(), citaEnPipeline: new Set(), hashEnviado: new Map(), ...extra });
  const total = (r: ReturnType<typeof calcularEmbudo>, codigo: string) => r.etapas.find(e => e.codigo === codigo)!;

  it('«quieren agendar» cuenta también ia-agendando y agenda-asesora', () => {
    assert.deepEqual([...ETIQUETAS_QUIEREN_AGENDAR], ['agendar-asesoria', 'ia-agendando', 'agenda-asesora']);
    const r = entrada([
      conversacion(201, { etiquetas: ['ia-agendando'] }),
      conversacion(202, { etiquetas: ['agenda-asesora'] }),
      conversacion(203, { etiquetas: ['agendar-asesoria'] }),
      conversacion(204, { etiquetas: ['precio'] }),
    ]);
    assert.equal(total(r, 'quieren_agendar').total, 3);
    assert.deepEqual(Object.fromEntries(total(r, 'quieren_agendar').desglose.map(d => [d.codigo, d.total])), { etiqueta: 3, nota: 0, paso_agenda: 0 });
  });

  it('«cita confirmada»: agendar-asesoria solo en conversaciones creadas desde el corte, o una reserva confirmada por la IA', () => {
    const corte = HOY_9 - 60_000;
    const cohorte = [
      conversacion(211, { etiquetas: ['agendar-asesoria'], creadaEn: HOY_9 }),
      conversacion(212, { etiquetas: ['agendar-asesoria'], creadaEn: HACE_3_DIAS }),
      conversacion(213, { etiquetas: ['ia-agendando'] }),
      conversacion(214, { etiquetas: ['agenda-asesora'] }),
    ];
    // Sin corte (lo de antes): la etiqueta no es una cita.
    assert.equal(total(entrada(cohorte), 'cita_confirmada').total, 0);
    assert.deepEqual(total(entrada(cohorte), 'cita_confirmada').desglose.map(d => d.codigo), ['etiqueta', 'pipeline'], 'sin filas nuevas en 0');
    const r = entrada(cohorte, { corteAgendarAsesoria: corte, reservaIaConfirmada: new Set([213]) });
    assert.equal(total(r, 'cita_confirmada').total, 2, 'la 211 (después del corte) y la 213 (reserva de la IA); la 212 es de antes');
    assert.deepEqual(Object.fromEntries(total(r, 'cita_confirmada').desglose.map(d => [d.codigo, d.total])), { etiqueta: 0, pipeline: 0, reserva_ia: 1, agendar_asesoria: 1 });
    assert.match(total(r, 'cita_confirmada').definicion, /Agenda de la IA/);
  });

  it('el corte se lee del entorno: ISO 8601 con zona; vacío o inválido, ninguno', () => {
    assert.equal(corteAgendarAsesoria({}), null);
    assert.equal(corteAgendarAsesoria({ [VARIABLE_CORTE_AGENDAR_ASESORIA]: '2026-11-12' }), null, 'sin hora ni zona');
    assert.equal(corteAgendarAsesoria({ [VARIABLE_CORTE_AGENDAR_ASESORIA]: 'mañana' }), null);
    assert.equal(corteAgendarAsesoria({ [VARIABLE_CORTE_AGENDAR_ASESORIA]: ' 2026-11-12T08:00:00-05:00 ' }), Date.parse('2026-11-12T13:00:00Z'));
  });
});
