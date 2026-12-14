/**
 * ·: antes de apartar un cupo o de pasar a una persona para agendar, el agente tiene
 * el SERVICIO DE INTERÉS, deducido de toda la conversación y solo del catálogo del negocio. «Asesoría» sola no es un
 * servicio. Si no está claro, el modelo asesora con el catálogo y pregunta; el código verifica contra el catálogo (sin
 * listas de palabras) y el 422 del CRM llega al modelo como observación.
 *
 * Evidencia: «Conversaciones del agente nuevo», caso 01 (#994): «tengo obesidad, qué me recomiendan» terminó con
 * un cupo apartado y el servicio «Asesoría». Modelo simulado (guion) y CRM falso; todo sintético.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { ErrorDependencia } from '../src/nucleo/errores';
import { esAsesoriaSola, faltanDatosParaAgendar, servicioVerificado } from '../src/cerebro/politica-datos';
import { bloqueEstado, estadoInicial } from '../src/cerebro/estado';
import type { MensajeModelo } from '../src/llm/cliente';
import { AHORA, conversacion, crmFalso, herramienta, resultadoDe, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const fin = (t: string, extra: Record<string, unknown> = {}) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'agenda', abuso: 'ninguno', ...extra }));
const HORARIOS = { afirmaciones: [{ tipo: 'horario', valor: 'opciones', fuente: 'ver_horarios' }] };
const plano = (t: string) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Un catálogo inventado con la forma del CRM (`catalogo/buscar` e `indice`), con «Asesoría» como la semilla base. */
const CATALOGO = [
  { nombre: 'Plan premium (tercio superior)', resumen: 'Suaviza las líneas de expresión de la frente y el entrecejo.', sinonimos: ['plan premium', 'plan premium', 'garantÃ­a'] },
  { nombre: 'Tratamientos corporales', resumen: 'Reductores y moldeadores corporales para el contorno.', sinonimos: ['bajar de peso', 'sobrepeso', 'reducir medidas', 'corporal'] },
  { nombre: 'Plan de contorno', resumen: 'Para ajustes puntuales.', sinonimos: ['ajuste puntual'] },
  { nombre: 'Asesoría', resumen: 'Asesoría médica previa.', sinonimos: [] as string[] },
];

function crmConCatalogo(opciones: { apartar422?: boolean } = {}) {
  const base = crmFalso();
  const buscadas: string[] = [];
  const crm = Object.assign(base, {
    buscadas,
    async agenteCatalogoBuscar(q: string) {
      buscadas.push(q);
      const n = plano(q);
      const resultados = CATALOGO.filter((p) => [p.nombre, ...p.sinonimos].some((t) => n.includes(plano(t)) || plano(t).includes(n))).map((p) => ({ nombre: p.nombre, resumen: p.resumen, precioDecible: null }));
      return { resultados, consulta: q, servicios: [], siPreguntanPor: [] };
    },
    async agenteCatalogoIndice() {
      return { total: CATALOGO.length, servicios: CATALOGO.map((p) => ({ nombre: p.nombre, categoria: 'Prueba' })) };
    },
  });
  if (opciones.apartar422) {
    crm.agendaIaApartar = async (p) => {
      base.llamadas.apartar.push(p);
      throw new ErrorDependencia('crm', '422 en agenda-ia/apartar', 422, {
        mensaje: 'Revisa la reserva.',
        detalles: [{ campo: 'servicioInteres', mensaje: 'No es un servicio activo del catálogo del negocio. Usa el nombre exacto de uno del catálogo (catalogo/buscar).' }],
      });
    };
  }
  return crm;
}

const estadoVisto = (mensajes: readonly MensajeModelo[]) => String(mensajes.find((m) => m.role === 'system' && String(m.content).startsWith('ESTADO'))?.content ?? '');
const DATOS = ['registrar_datos', { nombres: 'Marta Lucia', apellidos: 'Rojas Pinto', tipoDocumento: 'CC', numeroDocumento: '52345678', edad: 41 }] as [string, Record<string, unknown>];

describe('servicio obligatorio · piezas puras', () => {
  it('«Asesoría» sola no es un servicio; «Asesoría general» o «Tratamientos corporales» sí son nombres posibles', () => {
    for (const v of ['Asesoría', 'asesoria', ' ASESORÍA ', 'Asesoría.']) assert.equal(esAsesoriaSola(v), true, v);
    for (const v of ['Asesoría general', 'Tratamientos corporales', 'Plan premium (tercio superior)', '']) assert.equal(esAsesoriaSola(v), false, v);
  });
});

describe('servicio obligatorio · «tengo obesidad, qué me recomiendan» (caso 01)', () => {
  it('con los datos y el horario elegido no aparta ni pasa a agendar hasta tener uno del catálogo; asesora, ella elige y entonces aparta', async () => {
    const crm = crmConCatalogo();
    const conv = conversacion({ crm, exigirDatos: true });
    // 1. Lo que dijo en el sandbox: el modelo busca «obesidad» (no hay nada con ese nombre) y ofrece la asesoría.
    await conv.turno(['hola buenas', 'tengo obesidad, que me recomiendan'], [
      herramienta(['buscar_servicio', { consulta: 'obesidad' }]),
      fin('Para eso lo mejor es una asesoría con el profesional, que revisa tu caso 🌸 ¿Quieres ver horarios?', { tema: 'asesoria' }),
    ]);
    // 2. «si quiero agendar la asesoria»: el modelo pasa «Asesoría» como servicio (no cuenta) y muestra horarios.
    await conv.turno('si quiero agendar la asesoria', [herramienta(['ver_horarios', { servicio: 'Asesoría' }]), fin('Tengo estos cupos: …', HORARIOS)]);
    // 3. Los datos.
    await conv.turno(['me llamo Marta Lucia Rojas Pinto', 'cedula 52345678, tengo 41 años'], [herramienta(DATOS), fin('Gracias, Marta Lucía. ¿Cuál de los cupos prefieres?')]);
    // 4. Elige el horario: apartar sin servicio, con «Asesoría» o pasar a agendar: nada sale.
    let estado = '';
    const t4 = await conv.turno('la primera opcion', [
      (m) => ((estado = estadoVisto(m)), herramienta(['apartar_horario', { opcion: 1 }])),
      herramienta(['apartar_horario', { opcion: 1, servicio: 'Asesoría' }]),
      herramienta(['pasar_a_asesora', { motivo: 'agenda', resumen: 'quiere agendar la asesoría', servicio: 'Asesoría' }]),
      fin('Antes de apartarlo, cuéntame: ¿qué te gustaría mejorar? Para el contorno tenemos tratamientos corporales e plan de contorno.', { tema: 'asesoria' }),
    ]);
    assert.match(estado, /servicio: ninguno aún/, 'el «Asesoría» de ver_horarios no quedó como servicio');
    assert.match(estado, /falta para agendar o pasar a una persona: servicio\b/);
    assert.equal(crm.llamadas.apartar.length, 0, 'no apartó');
    const apartar = resultadoDe(t4.modelo.vistas, 'apartar_horario') as { ok: boolean; faltan: string[]; nota: string };
    assert.equal(apartar.ok, false);
    assert.deepEqual(apartar.faltan, ['servicio']);
    assert.match(apartar.nota, /«Asesoría» sola no lo es/);
    assert.match(apartar.nota, /asesórala: busca en el catálogo \(buscar_servicio\) lo que corresponde a lo que ella quiere mejorar/);
    assert.match(apartar.nota, /Si en el catálogo no hay nada para eso, díselo con honestidad y no agendes/);
    const pasar = resultadoDe(t4.modelo.vistas, 'pasar_a_asesora') as { ok: boolean; faltan: string[] };
    assert.equal(pasar.ok, false);
    assert.deepEqual(pasar.faltan, ['servicio']);
    assert.equal(t4.r!.escalar, false, 'no pasó a una persona');
    assert.ok(t4.r!.flags.includes('agenda:falta_servicio_catalogo'), t4.r!.flags.join(','));
    assert.equal(t4.r!.estado.reserva, null);
    // 5. Asesora con el catálogo según lo que quiere mejorar; ella elige y entonces sí aparta, con el nombre del catálogo.
    await conv.turno('quiero bajar de peso y reducir medidas', [
      herramienta(['buscar_servicio', { consulta: 'bajar de peso' }]),
      fin('Para eso tenemos los servicios corporales (reductores y moldeadores) 🌸 ¿Te interesa ese para tu asesoría?', { tema: 'asesoria' }),
    ]);
    const t6 = await conv.turno('si, ese, en la primera opcion', [herramienta(['apartar_horario', { opcion: 1, servicio: 'tratamientos corporales', eligioElla: true }]), fin('Listo, Marta Lucía: te dejé apartado el cupo.', { afirmaCupoApartado: true })]);
    assert.equal(crm.llamadas.apartar.length, 1);
    assert.equal(crm.llamadas.apartar[0]!.servicio, 'Tratamientos corporales', 'el nombre exacto del catálogo');
    assert.equal((resultadoDe(t6.modelo.vistas, 'apartar_horario') as { ok: boolean }).ok, true);
    assert.ok(t6.r!.flags.includes('agenda:servicio=Tratamientos corporales'), t6.r!.flags.join(','));
  });

  it('si en el catálogo no hay nada para lo que pide, no aparta aunque el modelo proponga un nombre inventado', async () => {
    const crm = crmConCatalogo();
    const conv = conversacion({ crm, exigirDatos: true });
    await conv.turno('quiero agendar, soy Marta Lucia Rojas Pinto, cedula 52345678, tengo 41 años', [herramienta(DATOS, ['ver_horarios', {}]), fin('Tengo estos cupos: …', HORARIOS)]);
    const t = await conv.turno('la primera, es para una un servicio que no ofrecemos', [
      herramienta(['apartar_horario', { opcion: 1, servicio: 'Servicio inexistente' }]),
      fin('En el negocio no ofrecemos ese servicio, así que no puedo apartarte un cupo para eso. ¿Hay algo más que quieras mejorar?', { tema: 'asesoria' }),
    ]);
    assert.equal(crm.llamadas.apartar.length, 0);
    const r = resultadoDe(t.modelo.vistas, 'apartar_horario') as { ok: boolean; faltan: string[] };
    assert.equal(r.ok, false);
    assert.deepEqual(r.faltan, ['servicio']);
    assert.match(t.r!.estado.servicio ?? '', /inexistente/i);
    assert.equal(t.r!.estado.servicioCatalogo ?? null, null);
  });
});

describe('servicio obligatorio · con un servicio claro', () => {
  it('«quiero plan premium»: buscar_servicio lo deja verificado y apartar sale normal, con el nombre del catálogo', async () => {
    const crm = crmConCatalogo();
    const conv = conversacion({ crm, exigirDatos: true });
    let estado = '';
    await conv.turno('hola, quiero plan premium. Soy Marta Lucia Rojas Pinto, cedula 52345678, tengo 41 años', [
      herramienta(DATOS, ['buscar_servicio', { consulta: 'plan premium' }], ['ver_horarios', { servicio: 'plan premium' }]),
      fin('Gracias, Marta Lucía 🌸 Estos son los cupos para tu asesoría de plan premium: …', HORARIOS),
    ]);
    const t = await conv.turno('la primera', [(m) => ((estado = estadoVisto(m)), herramienta(['apartar_horario', { opcion: 1, eligioElla: true }])), fin('Listo: te dejé apartado el cupo.', { afirmaCupoApartado: true })]);
    assert.match(estado, /servicio: Plan premium \(tercio superior\) \(del catálogo\)/, 'ver_horarios con «plan premium» no borró el verificado');
    assert.doesNotMatch(estado, /falta para agendar/);
    assert.equal(crm.llamadas.apartar.length, 1);
    assert.equal(crm.llamadas.apartar[0]!.servicio, 'Plan premium (tercio superior)');
    assert.equal((resultadoDe(t.modelo.vistas, 'apartar_horario') as { ok: boolean }).ok, true);
  });

  it('pasar_a_asesora con motivo agenda y el servicio del catálogo pasa; con motivo pide_persona no exige el catálogo', async () => {
    const crm = crmConCatalogo();
    const conv = conversacion({ crm, exigirDatos: true });
    const t = await conv.turno('soy Marta Lucia Rojas Pinto, cedula 52345678, tengo 41 años, quiero que me agenden plan de contorno', [
      herramienta(DATOS, ['pasar_a_asesora', { motivo: 'agenda', resumen: 'quiere agendar', servicio: 'Plan de contorno', eligioElla: true }]),
      fin('Listo 🌸 Tu pedido quedó para el equipo y sigo aquí contigo.'),
    ]);
    assert.equal((resultadoDe(t.modelo.vistas, 'pasar_a_asesora') as { ok: boolean }).ok, true);
    assert.equal(t.r!.escalar, true);
    assert.match(t.r!.nota ?? '', /servicio de interés: Plan de contorno/);
    // Pedir una persona no es pasarla para agendar: lo que ella dijo basta (la regla del catálogo es para agendar).
    const otra = conversacion({ crm: crmConCatalogo(), exigirDatos: true });
    const p = await otra.turno('soy Marta Lucia Rojas Pinto, cedula 52345678, tengo 41 años, tengo obesidad y quiero hablar con una persona', [
      herramienta(DATOS, ['pasar_a_asesora', { motivo: 'pide_persona', resumen: 'pide una persona; le preocupa su peso', servicio: 'obesidad' }]),
      fin('Listo 🌸 Tu pedido quedó para el equipo y sigo aquí contigo.', { tema: 'persona' }),
    ]);
    assert.equal((resultadoDe(p.modelo.vistas, 'pasar_a_asesora') as { ok: boolean }).ok, true);
    assert.equal(p.r!.escalar, true);
  });
});

describe('servicio obligatorio · el 422 del CRM', () => {
  it('llega al modelo como observación (campo servicioInteres y la nota de asesorar) y no se dice «te aparté»', async () => {
    const crm = crmConCatalogo({ apartar422: true });
    const conv = conversacion({ crm, exigirDatos: true });
    await conv.turno('quiero plan premium. Soy Marta Lucia Rojas Pinto, cedula 52345678, tengo 41 años', [
      herramienta(DATOS, ['buscar_servicio', { consulta: 'plan premium' }], ['ver_horarios', {}]),
      fin('Estos son los cupos: …', HORARIOS),
    ]);
    let correccion = '';
    const t = await conv.turno('la primera', [
      herramienta(['apartar_horario', { opcion: 1, eligioElla: true }]),
      // El modelo, mal, dice que lo apartó: la verificación del código lo corrige.
      fin('Listo, Marta Lucía: te aparté el cupo 🌸', { afirmaCupoApartado: true }),
      (m) => ((correccion = String(m.at(-1)?.content ?? '')), fin('Todavía no quedó apartado: antes necesito confirmar contigo el servicio del catálogo. ¿Es el plan premium para la frente y el entrecejo?', { tema: 'asesoria' })),
    ]);
    assert.equal(crm.llamadas.apartar.length, 1, 'el CRM recibió la petición');
    const r = resultadoDe(t.modelo.vistas, 'apartar_horario') as { ok: boolean; campo: string; motivo: string; faltan: string[]; nota: string };
    assert.equal(r.ok, false);
    assert.equal(r.campo, 'servicioInteres');
    assert.match(r.motivo, /el CRM no deja apartar: No es un servicio activo del catálogo/);
    assert.deepEqual(r.faltan, ['servicio']);
    assert.match(r.nota, /Nada quedó apartado ni pasado todavía/);
    assert.match(correccion, /no hay ninguno apartado/);
    assert.doesNotMatch(plano(t.r!.texto), /te aparte|quedo apartado el cupo|te deje apartado/);
    assert.equal(t.r!.estado.reserva, null);
    assert.equal(t.r!.estado.servicioCatalogo, null, 'deja de contar como verificado');
    assert.ok(t.r!.flags.includes('agenda:crm_rechaza_servicio'), t.r!.flags.join(','));
  });
});
