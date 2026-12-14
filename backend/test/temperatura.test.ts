import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ConversacionDerivada } from '../src/modulos/crm/conversaciones-derivadas';
import { pidioAgendarOPrecioEn, senalesWhatsappDeLead } from '../src/modulos/crm/senales-whatsapp-scoring';
import { calcular, type Criterio, type SenalesLead, type Umbrales } from '../src/modulos/scoring/motor-scoring';

/**
 * EVAL-ANDRES (temperatura,
 * ): «Ajuste rápido + señal de agenda».
 *
 * Cambio 6, en código: la intención de agendar o de precio cuenta también lo
 *   que marcó el agente en la conversación (etiqueta `agendar-asesoria` o `precio`,
 *   o `paso_agenda` desde `dia_hora`).
 * Pesos en 0 de los 4 criterios de texto: es configuración de producción
 *   (`backend/scripts/temperatura-whatsapp/`), no código. Aquí solo se fija qué hace
 *   el motor con esa configuración.
 */

const UMBRALES: Umbrales = { umbralTibio: 40, umbralCaliente: 70 };

/** Los criterios de producción (medidos el en `criterios_scoring`) con los 4 de texto en 0. */
const CRITERIOS_PRODUCCION_AJUSTE: Criterio[] = [
  { codigo: 'servicio', nombre: 'Servicio de interés', tipo: 'servicio_interes', peso: 0 },
  { codigo: 'ticket', nombre: 'Ticket potencial estimado', tipo: 'ticket_potencial', peso: 0 },
  { codigo: 'intencion', nombre: 'Señales de intención', tipo: 'intencion', peso: 0 },
  { codigo: 'etapa_embudo', nombre: 'Etapa del embudo en WhatsApp', tipo: 'etapa_embudo', peso: 15 },
  { codigo: 'urgencia', nombre: 'Urgencia comercial', tipo: 'urgencia_comercial', peso: 0 },
  { codigo: 'respuesta_whatsapp', nombre: 'Respondió por WhatsApp', tipo: 'respuesta_whatsapp', peso: 10 },
  { codigo: 'recencia', nombre: 'Qué tan reciente es', tipo: 'recencia', peso: 10 },
  { codigo: 'recencia_actividad_whatsapp', nombre: 'Actividad reciente en WhatsApp', tipo: 'recencia_actividad_whatsapp', peso: 10 },
  { codigo: 'intencion_agendar_o_precio', nombre: 'Pidió agendar o precio por WhatsApp', tipo: 'intencion_agendar_o_precio', peso: 10 },
  { codigo: 'tomada_por_asesora', nombre: 'Una asesora ya la atiende', tipo: 'tomada_por_asesora', peso: 5 },
];

/** Los mismos criterios con los pesos de hoy (antes del ajuste). */
const CRITERIOS_PRODUCCION_HOY: Criterio[] = CRITERIOS_PRODUCCION_AJUSTE.map(c => ({
  ...c,
  peso: ({ servicio: 30, ticket: 25, intencion: 20, urgencia: 15 } as Record<string, number>)[c.codigo] ?? c.peso,
}));

const AHORA = Date.UTC(2026, 10, 3, 18, 40);

/** Una conversación de la bandeja 4 ya derivada por el sincronizador, sin nada que sume salvo lo que pida la prueba. */
function conversacion(parcial: Partial<ConversacionDerivada> = {}): ConversacionDerivada {
  return {
    id: 866,
    bandejaId: 4,
    estado: 'pending',
    creadaEn: AHORA,
    ultimaActividad: AHORA,
    marca: 'm',
    etiquetas: [],
    contactoId: 1,
    identidadHash: 'hash-866',
    ficha: null,
    ultimoMensajeId: 1,
    mensajesCompletos: true,
    mensajesCliente: 0,
    primerEntrante: AHORA,
    primeraAgente: AHORA,
    primeraAsesora: null,
    mensajesAgente: 1,
    asesoras: {},
    intenciones: [],
    tratamientos: {},
    notas: [],
    casos: [],
    interesAgente: [],
    primerTratamiento: null,
    asignadaA: null,
    pasoAgenda: null,
    ultimoEntrante: AHORA,
    ultimoNegocio: AHORA,
    ...parcial,
  };
}

/** Lo que `CasosScoring.recalcularCuenta` pasa al motor para un lead de WhatsApp sin notas (nombre sin palabras clave). */
function senalesDeLead(conversaciones: ConversacionDerivada[], horas = 0): SenalesLead {
  const w = senalesWhatsappDeLead(conversaciones);
  return {
    texto: 'Cliente ',
    precioServicioCop: null,
    precioMaximoCop: 1_200_000,
    canal: 'whatsapp',
    horasDesdeIngreso: horas,
    whatsapp: w
      ? {
          mensajesCliente: w.mensajesCliente,
          etapa: w.etapa,
          horasDesdeUltimaActividad: horas,
          pidioAgendarOPrecio: w.pidioAgendarOPrecio,
          tomadaPorAsesora: w.tomadaPorAsesora,
        }
      : null,
  };
}

describe('EVAL-ANDRES cambio 6 · «pidió agendar o precio» cuenta lo que marcó el agente', () => {
  it('sigue contando las intenciones del clasificador, como antes', () => {
    assert.equal(pidioAgendarOPrecioEn({ intenciones: ['quiere_agendar'], etiquetas: [], pasoAgenda: null }), true);
    assert.equal(pidioAgendarOPrecioEn({ intenciones: ['precio_asesoria'], etiquetas: [] }), true);
    assert.equal(pidioAgendarOPrecioEn({ intenciones: ['saludo'], etiquetas: [] }), false);
  });

  it('cuenta la etiqueta agendar-asesoria o precio del agente, aunque el clasificador no vea nada', () => {
    // también ia-agendando y agenda-asesora.
    for (const etiqueta of ['agendar-asesoria', 'precio', ' Agendar-Asesoria ', 'ia-agendando', 'agenda-asesora']) {
      assert.equal(pidioAgendarOPrecioEn({ intenciones: [], etiquetas: [etiqueta] }), true, etiqueta);
    }
  });

  it('no cuenta otras etiquetas (temperatura, escalado, revisión)', () => {
    assert.equal(
      pidioAgendarOPrecioEn({ intenciones: [], etiquetas: ['frio', 'escalado-agente', 'revisar-agente', 'precio-especial'] }),
      false,
    );
  });

  it('cuenta paso_agenda desde dia_hora (dia_hora, datos, pago, cita); interes y sin paso no cuentan', () => {
    for (const paso of ['dia_hora', 'datos', 'pago', 'cita'] as const) {
      assert.equal(pidioAgendarOPrecioEn({ intenciones: [], etiquetas: [], pasoAgenda: paso }), true, paso);
    }
    assert.equal(pidioAgendarOPrecioEn({ intenciones: [], etiquetas: [], pasoAgenda: 'interes' }), false);
    assert.equal(pidioAgendarOPrecioEn({ intenciones: [], etiquetas: [], pasoAgenda: null }), false);
    assert.equal(pidioAgendarOPrecioEn({ intenciones: [], etiquetas: [] }), false);
  });

  it('senalesWhatsappDeLead: basta con una de sus conversaciones con la marca del agente', () => {
    const sinMarca = conversacion({ id: 1 });
    const conEtiqueta = conversacion({ id: 2, etiquetas: ['agendar-asesoria'] });
    const conPaso = conversacion({ id: 3, pasoAgenda: 'pago' });
    assert.equal(senalesWhatsappDeLead([sinMarca])?.pidioAgendarOPrecio, false);
    assert.equal(senalesWhatsappDeLead([sinMarca, conEtiqueta])?.pidioAgendarOPrecio, true);
    assert.equal(senalesWhatsappDeLead([conPaso])?.pidioAgendarOPrecio, true);
    // Una foto anterior a PIPELINE-AUTO no trae `pasoAgenda`: se lee como sin paso.
    const { pasoAgenda: _sinPaso, ...vieja } = conversacion({ id: 4 });
    assert.equal(senalesWhatsappDeLead([vieja as ConversacionDerivada])?.pidioAgendarOPrecio, false);
  });
});

describe('EVAL-ANDRES · temperatura de un lead de WhatsApp con el ajuste', () => {
  // Como la #866: 4 mensajes del cliente, el agente puso agendar-asesoria (etapa «agendar»)
  // y paso_agenda=interes; el clasificador no vio ninguna intención de agendar.
  const caso866 = conversacion({ mensajesCliente: 4, etiquetas: ['agendar-asesoria'], pasoAgenda: 'interes' });

  it('hoy (pesos de texto 30/25/20/15) queda frío aunque pidió agendar: los criterios de texto valen 0 sin notas', () => {
    const r = calcular(CRITERIOS_PRODUCCION_HOY, UMBRALES, senalesDeLead([caso866]));
    // (9 etapa + 10 respuesta + 10 recencia + 10 actividad + 10 intención) / 150.
    assert.equal(r.score, 33);
    assert.equal(r.nivel, 'frio');
  });

  it('con los 4 pesos de texto en 0 salen del denominador (60) y no aparecen en el detalle', () => {
    const r = calcular(CRITERIOS_PRODUCCION_AJUSTE, UMBRALES, senalesDeLead([caso866]));
    assert.deepEqual(
      r.detalle.map(d => d.codigo),
      ['etapa_embudo', 'respuesta_whatsapp', 'recencia', 'recencia_actividad_whatsapp', 'intencion_agendar_o_precio', 'tomada_por_asesora'],
    );
    // 49 / 60: la etiqueta del agente suma los 10 de la intención (sin ella serían 39 / 60 = 65, tibio).
    assert.equal(r.score, 82);
    assert.equal(r.nivel, 'caliente');
  });

  it('sin la marca del agente, el mismo lead queda tibio con el ajuste', () => {
    const sinMarca = conversacion({ mensajesCliente: 4 });
    const r = calcular(CRITERIOS_PRODUCCION_AJUSTE, UMBRALES, senalesDeLead([sinMarca]));
    // 10 respuesta + 10 recencia + 10 actividad = 30 / 60.
    assert.equal(r.score, 50);
    assert.equal(r.nivel, 'tibio');
  });

  it('efecto conocido del ajuste: saluda 2 veces y es reciente → tibio (42), sin haber pedido nada', () => {
    const saludo = conversacion({ mensajesCliente: 2 });
    const r = calcular(CRITERIOS_PRODUCCION_AJUSTE, UMBRALES, senalesDeLead([saludo]));
    // 5 respuesta (2 de 4) + 10 recencia + 10 actividad = 25 / 60. Con los pesos de hoy: 25 / 150 = 17, frío.
    assert.equal(r.score, 42);
    assert.equal(r.nivel, 'tibio');
    assert.equal(calcular(CRITERIOS_PRODUCCION_HOY, UMBRALES, senalesDeLead([saludo])).score, 17);
  });

  it('solo saluda y no vuelve en 3 días: frío con el ajuste', () => {
    const saludo = conversacion({ mensajesCliente: 1 });
    const r = calcular(CRITERIOS_PRODUCCION_AJUSTE, UMBRALES, senalesDeLead([saludo], 72));
    // 2,5 respuesta / 60.
    assert.equal(r.score, 4);
    assert.equal(r.nivel, 'frio');
  });

  it('efecto conocido del ajuste (decisión pendiente): un lead SIN conversación en la bandeja del CRM se mide solo por recencia', () => {
    // Hoy les pasa a los leads de la bandeja de pruebas: CHATWOOT_BANDEJAS_CRM=4, así que el
    // sincronizador no los ve y los 5 criterios de WhatsApp no aplican. Con los de texto en 0
    // solo queda `recencia`: caliente hasta 21,6 h, tibio hasta 43,2 h. Antes del ajuste eran frío.
    const sinWhatsapp = (horas: number) => calcular(CRITERIOS_PRODUCCION_AJUSTE, UMBRALES, senalesDeLead([], horas));
    assert.deepEqual([sinWhatsapp(10).nivel, sinWhatsapp(30).nivel, sinWhatsapp(50).nivel], ['caliente', 'tibio', 'frio']);
    assert.equal(calcular(CRITERIOS_PRODUCCION_HOY, UMBRALES, senalesDeLead([], 10)).nivel, 'frio');
  });
});
