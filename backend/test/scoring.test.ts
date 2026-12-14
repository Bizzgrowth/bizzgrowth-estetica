import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { servicioDelTratamiento } from '../src/modulos/crm/senales-whatsapp-scoring';
import {
  calcular,
  estadoSla,
  nivelDe,
  type Criterio,
  type SenalesLead,
  type SenalesWhatsappScoring,
  type Umbrales,
} from '../src/modulos/scoring/motor-scoring';

const UMBRALES: Umbrales = { umbralTibio: 40, umbralCaliente: 70 };

const CRITERIOS: Criterio[] = [
  { codigo: 'servicio', nombre: 'Servicio de interés', tipo: 'servicio_interes', peso: 30 },
  { codigo: 'ticket', nombre: 'Ticket potencial', tipo: 'ticket_potencial', peso: 25 },
  { codigo: 'intencion', nombre: 'Señales de intención', tipo: 'intencion', peso: 20 },
  { codigo: 'urgencia', nombre: 'Urgencia comercial', tipo: 'urgencia_comercial', peso: 15 },
  { codigo: 'recencia', nombre: 'Qué tan reciente es', tipo: 'recencia', peso: 10 },
];

function senales(parcial: Partial<SenalesLead> = {}): SenalesLead {
  return {
    texto: parcial.texto ?? 'hola, quiero información',
    precioServicioCop: parcial.precioServicioCop ?? null,
    precioMaximoCop: parcial.precioMaximoCop ?? 5_000_000,
    canal: parcial.canal ?? 'whatsapp',
    horasDesdeIngreso: parcial.horasDesdeIngreso ?? 0,
    // Sin conversación de WhatsApp salvo que la prueba la pida: los 5
    // criterios de WhatsApp no aplican (ver `NO_APLICA` en el motor).
    whatsapp: parcial.whatsapp ?? null,
  };
}

/** Un lead CON conversación de WhatsApp en la que todavía no pasa nada: los criterios aplican y valen 0. */
function conversacion(parcial: Partial<SenalesWhatsappScoring> = {}): SenalesWhatsappScoring {
  return {
    mensajesCliente: 0,
    etapa: 'saludo',
    horasDesdeUltimaActividad: 999,
    pidioAgendarOPrecio: false,
    tomadaPorAsesora: false,
    ...parcial,
  };
}

describe('scoring · la regla de oro', () => {
  it('nunca descarta: el score más bajo posible sigue siendo un nivel válido', () => {
    // «Aquí no hay cliente pequeño». Un lead sin ninguna señal
    // debe seguir apareciendo en la lista, como frío.
    const resultado = calcular(CRITERIOS, UMBRALES, senales({ horasDesdeIngreso: 999 }));
    assert.equal(resultado.score, 0);
    assert.equal(resultado.nivel, 'frio');
    assert.ok(['frio', 'tibio', 'caliente'].includes(resultado.nivel));
  });

  it('el score nunca sale del rango 0-100', () => {
    const maximo = calcular(
      CRITERIOS,
      UMBRALES,
      senales({
        texto: 'quiero agendar cita urgente, viajo mañana',
        precioServicioCop: 5_000_000,
        precioMaximoCop: 5_000_000,
      }),
    );
    assert.ok(maximo.score >= 0 && maximo.score <= 100, String(maximo.score));
    assert.equal(maximo.nivel, 'caliente');
  });

  it('sin criterios configurados todos quedan tibios, no fríos', () => {
    // No se penaliza al lead por una configuración incompleta del negocio.
    const resultado = calcular([], UMBRALES, senales());
    assert.equal(resultado.nivel, 'tibio');
  });
});

describe('scoring · los criterios que definió el negocio', () => {
  it('quien pide cita puntúa más que quien solo saluda', () => {
    const pide = calcular(CRITERIOS, UMBRALES, senales({ texto: 'quiero agendar una cita' }));
    const saluda = calcular(CRITERIOS, UMBRALES, senales({ texto: 'hola buenas tardes' }));
    assert.ok(pide.score > saluda.score, `${pide.score} vs ${saluda.score}`);
  });

  it('un servicio identificado y caro sube la prioridad', () => {
    const caro = calcular(
      CRITERIOS,
      UMBRALES,
      senales({ precioServicioCop: 5_000_000, precioMaximoCop: 5_000_000 }),
    );
    const barato = calcular(
      CRITERIOS,
      UMBRALES,
      senales({ precioServicioCop: 500_000, precioMaximoCop: 5_000_000 }),
    );
    assert.ok(caro.score > barato.score, `${caro.score} vs ${barato.score}`);
  });

  it('la urgencia comercial cuenta, y no se confunde con el negocio', () => {
    const conViaje = calcular(CRITERIOS, UMBRALES, senales({ texto: 'viajo la otra semana' }));
    const sinNada = calcular(CRITERIOS, UMBRALES, senales({ texto: 'quisiera informacion' }));
    assert.ok(conViaje.score > sinNada.score);

    // Un síntoma no es urgencia comercial: no debe sumar puntos. Lo suyo es
    // escalar a una persona, que hace el chatbot.
    const conSintoma = calcular(CRITERIOS, UMBRALES, senales({ texto: 'tengo dolor y sangrado' }));
    assert.equal(conSintoma.score, sinNada.score);
  });

  it('un lead reciente se atiende antes que uno de hace días', () => {
    const hoy = calcular(CRITERIOS, UMBRALES, senales({ horasDesdeIngreso: 0 }));
    const anteayer = calcular(CRITERIOS, UMBRALES, senales({ horasDesdeIngreso: 72 }));
    assert.ok(hoy.score > anteayer.score);
  });

  it('respeta los pesos que configure el negocio', () => {
    // Si el negocio decide que solo importa la intención, un lead con
    // intención debe salir caliente aunque no se sepa nada más.
    const soloIntencion: Criterio[] = [
      { codigo: 'intencion', nombre: 'Intención', tipo: 'intencion', peso: 100 },
    ];
    const resultado = calcular(soloIntencion, UMBRALES, senales({ texto: 'quiero agendar cita' }));
    assert.equal(resultado.score, 100);
    assert.equal(resultado.nivel, 'caliente');
  });

  it('explica de dónde sale el score, criterio por criterio', () => {
    // Sin explicación, la asesora no confía en el orden y lo ignora.
    const resultado = calcular(CRITERIOS, UMBRALES, senales({ texto: 'quiero agendar cita' }));
    assert.equal(resultado.detalle.length, CRITERIOS.length);
    const suma = resultado.detalle.reduce((total, aporte) => total + aporte.aporte, 0);
    assert.ok(Math.abs(suma - resultado.score) <= 1, `${suma} vs ${resultado.score}`);
  });

  it('el valor estimado sale del precio interno y es un supuesto', () => {
    // sirve para priorizar y jamás se revela al cliente.
    const resultado = calcular(CRITERIOS, UMBRALES, senales({ precioServicioCop: 3_800_000 }));
    assert.equal(resultado.valorEstimadoCop, 3_800_000);
  });
});

describe('scoring · niveles y umbrales', () => {
  it('traduce el score al nivel según los umbrales del negocio', () => {
    assert.equal(nivelDe(0, UMBRALES), 'frio');
    assert.equal(nivelDe(39, UMBRALES), 'frio');
    assert.equal(nivelDe(40, UMBRALES), 'tibio');
    assert.equal(nivelDe(69, UMBRALES), 'tibio');
    assert.equal(nivelDe(70, UMBRALES), 'caliente');
    assert.equal(nivelDe(100, UMBRALES), 'caliente');
  });

  it('si el negocio cambia los umbrales, cambia la clasificación', () => {
    const exigentes: Umbrales = { umbralTibio: 60, umbralCaliente: 90 };
    assert.equal(nivelDe(70, UMBRALES), 'caliente');
    assert.equal(nivelDe(70, exigentes), 'tibio');
  });
});

describe('scoring · señales de WhatsApp', () => {
  const CRITERIOS_WHATSAPP: Criterio[] = [
    { codigo: 'respuesta_whatsapp', nombre: 'Respondió por WhatsApp', tipo: 'respuesta_whatsapp', peso: 10 },
    { codigo: 'etapa_embudo', nombre: 'Etapa del embudo', tipo: 'etapa_embudo', peso: 15 },
    { codigo: 'recencia_actividad_whatsapp', nombre: 'Actividad reciente', tipo: 'recencia_actividad_whatsapp', peso: 10 },
    { codigo: 'intencion_agendar_o_precio', nombre: 'Pidió agendar o precio', tipo: 'intencion_agendar_o_precio', peso: 10 },
    { codigo: 'tomada_por_asesora', nombre: 'Asesora', tipo: 'tomada_por_asesora', peso: 5 },
  ];

  it('un lead sin conversación: los criterios de WhatsApp no aplican (si son los únicos activos, queda neutro, sin detalle)', () => {
    // Cierre del hallazgo de dilución: «no aplica» no es «vale
    // 0». Con solo criterios de WhatsApp activos y sin conversación, ninguno
    // aplica: el lead queda como sin criterios (tibio, 50), no frío.
    const resultado = calcular(CRITERIOS_WHATSAPP, UMBRALES, senales());
    assert.equal(resultado.score, 50);
    assert.equal(resultado.nivel, 'tibio');
    assert.deepEqual(resultado.detalle, []);
  });

  it('una conversación en la que aún no pasa nada: los criterios aplican y valen 0', () => {
    const resultado = calcular(CRITERIOS_WHATSAPP, UMBRALES, senales({ whatsapp: conversacion() }));
    assert.equal(resultado.score, 0);
    assert.equal(resultado.nivel, 'frio');
    assert.equal(resultado.detalle.length, CRITERIOS_WHATSAPP.length);
    assert.ok(resultado.detalle.every(d => d.aporte === 0));
  });

  it('responder varias veces aporta más, hasta un tope', () => {
    const una = calcular(CRITERIOS_WHATSAPP, UMBRALES, senales({ whatsapp: conversacion({ mensajesCliente: 1 }) }));
    const varias = calcular(CRITERIOS_WHATSAPP, UMBRALES, senales({ whatsapp: conversacion({ mensajesCliente: 4 }) }));
    const demasiadas = calcular(CRITERIOS_WHATSAPP, UMBRALES, senales({ whatsapp: conversacion({ mensajesCliente: 40 }) }));
    assert.ok(varias.score > una.score, `${varias.score} vs ${una.score}`);
    assert.equal(varias.score, demasiadas.score, 'el aporte no sigue subiendo sin tope');
  });

  it('una etapa más avanzada del embudo puntúa más', () => {
    const saludo = calcular(CRITERIOS_WHATSAPP, UMBRALES, senales({ whatsapp: conversacion({ etapa: 'saludo' }) }));
    const cita = calcular(CRITERIOS_WHATSAPP, UMBRALES, senales({ whatsapp: conversacion({ etapa: 'cita' }) }));
    assert.ok(cita.score > saludo.score);
  });

  it('una conversación reactivada hoy sube aunque el lead sea viejo', () => {
    const vieja = calcular(
      CRITERIOS_WHATSAPP,
      UMBRALES,
      senales({ horasDesdeIngreso: 999, whatsapp: conversacion({ horasDesdeUltimaActividad: 999 }) }),
    );
    const reactivada = calcular(
      CRITERIOS_WHATSAPP,
      UMBRALES,
      senales({ horasDesdeIngreso: 999, whatsapp: conversacion({ horasDesdeUltimaActividad: 0 }) }),
    );
    assert.ok(reactivada.score > vieja.score);
  });

  it('pedir agendar o precio, y que una asesora ya la atienda, puntúan como señales booleanas', () => {
    const nada = calcular(CRITERIOS_WHATSAPP, UMBRALES, senales({ whatsapp: conversacion() }));
    const pidio = calcular(CRITERIOS_WHATSAPP, UMBRALES, senales({ whatsapp: conversacion({ pidioAgendarOPrecio: true }) }));
    const asesora = calcular(CRITERIOS_WHATSAPP, UMBRALES, senales({ whatsapp: conversacion({ tomadaPorAsesora: true }) }));
    assert.ok(pidio.score > nada.score);
    assert.ok(asesora.score > nada.score);
  });
});

describe('scoring · servicio del clasificador → servicio del catálogo', () => {
  const CATALOGO = [
    { id: 'p-corte', nombre: 'Corte de cabello' },
    { id: 'p-tinte', nombre: 'Tinte' },
    { id: 'p-asesoria', nombre: 'Asesoría' },
  ];

  it('mapea el id del servicio al servicio activo del catálogo (con o sin tildes)', () => {
    assert.equal(servicioDelTratamiento('corte-de-cabello', CATALOGO), 'p-corte');
    assert.equal(servicioDelTratamiento('tinte', CATALOGO), 'p-tinte');
    assert.equal(servicioDelTratamiento('asesoria', CATALOGO), 'p-asesoria');
  });

  it('un servicio sin servicio activo que lo cubra se queda sin servicio (sin dueño, visible)', () => {
    assert.equal(servicioDelTratamiento('peinado', CATALOGO), null);
    assert.equal(servicioDelTratamiento(null, CATALOGO), null);
  });

  it('si el catálogo no tiene el servicio activo, tampoco inventa uno', () => {
    const sinCorte = CATALOGO.filter(p => p.id !== 'p-corte');
    assert.equal(servicioDelTratamiento('corte-de-cabello', sinCorte), null);
  });

  it('si más de un servicio coincide, no adivina: devuelve null en vez del primero', () => {
    const dos = [...CATALOGO, { id: 'p-corte-2', nombre: 'Corte de cabello (promo)' }];
    assert.equal(servicioDelTratamiento('corte-de-cabello', dos), null);
  });
});

describe('scoring · SLA de primera respuesta', () => {
  it('avisa al 50 %, marca incumplido al 100 % y crítico al 150 %', () => {
    assert.equal(estadoSla(10, 30), 'a_tiempo');
    assert.equal(estadoSla(15, 30), 'por_vencer');
    assert.equal(estadoSla(30, 30), 'vencido');
    assert.equal(estadoSla(45, 30), 'critico');
    assert.equal(estadoSla(500, 30), 'critico');
  });

  it('sin SLA configurado no inventa incumplimientos', () => {
    assert.equal(estadoSla(1_000, 0), 'a_tiempo');
  });
});
