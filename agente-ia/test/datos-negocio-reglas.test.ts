/**
 * lo que estaba fijo en el código del agente pasa al CRM y se lee en caliente.
 * - «Datos del negocio» (módulo IA): el nombre con que se presenta, la dirección, cómo llegar y el teléfono. Sin valor,
 *   lo de siempre (`IA_POR_DEFECTO.negocio`, que es también el respaldo `DATOS_NEGOCIO`): al desplegar no cambia nada.
 * - Reglas de la Agenda de la IA por servicio: la frase llana que manda `franjas` (`reglaServicio`) llega al
 *   modelo en `ver_horarios`, y el contrato la acepta solo cuando va.
 * Puro: sin red ni base. Todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { IA_POR_DEFECTO, erroresRespuestaFranjasAgendaIa } from '../src/comun/contratos';
import { hechosDelNegocio, hechosDelTurno } from '../src/cerebro/hechos';
import { conReglaDelServicio } from '../src/cerebro/herramientas';
import { instruccionesCerebro, lineaDeIdentidad } from '../src/cerebro/instrucciones';
import { DATOS_NEGOCIO } from '../src/motor/negocio';
import { datosDelNegocio, leerConfiguracionIa } from '../src/nucleo/config-ia';
import { conIdentificacion } from '../src/turnos/identificacion';

const DE_LA_NEGOCIO = { nombre: 'Negocio Inventada [EJEMPLO]', direccion: 'Calle 1 # 2-3, Barrio Inventado, la ciudad', comoLlegar: 'https://mapa.example/negocio', telefono: '+57 601 000 0000' };

describe('«Datos del negocio» en caliente', () => {
  it('sin valor en el CRM, lo de siempre: el respaldo del código es el mismo valor por defecto del contrato', () => {
    assert.equal(DATOS_NEGOCIO.nombre, IA_POR_DEFECTO.negocio.nombre);
    assert.equal(DATOS_NEGOCIO.direccion, IA_POR_DEFECTO.negocio.direccion);
    assert.deepEqual(datosDelNegocio(null), { nombre: 'Negocio Ejemplo', direccion: 'Calle 1 # 2-3, Ciudad', comoLlegar: null, telefono: null });
    // Un CRM anterior (sin «negocio») o con todo vacío: igual.
    assert.deepEqual(datosDelNegocio(leerConfiguracionIa({ version: 3 })), datosDelNegocio(null));
    assert.deepEqual(datosDelNegocio(leerConfiguracionIa({ version: 3, negocio: { nombre: null, direccion: '  ', comoLlegar: null, telefono: null } })), datosDelNegocio(null));
  });

  it('con valor en el CRM, el agente dice el del negocio (y un valor que no es texto queda por defecto con aviso)', () => {
    assert.deepEqual(datosDelNegocio(leerConfiguracionIa({ version: 4, negocio: DE_LA_NEGOCIO })), DE_LA_NEGOCIO);
    const avisos: string[] = [];
    const raro = leerConfiguracionIa({ version: 4, negocio: { ...DE_LA_NEGOCIO, direccion: 7 } }, (t) => avisos.push(t));
    assert.equal(datosDelNegocio(raro).direccion, DATOS_NEGOCIO.direccion);
    assert.ok(avisos.some((a) => a.includes('negocio.direccion')));
  });

  it('los hechos del prefijo: la dirección siempre (como antes); cómo llegar y teléfono solo si el negocio los puso', async () => {
    assert.deepEqual(hechosDelNegocio(datosDelNegocio(null)), [{ id: 'H-DIRECCION', texto: 'Dirección: Calle 1 # 2-3, Ciudad. Es la única sede.' }]);
    const con = hechosDelNegocio(DE_LA_NEGOCIO);
    assert.deepEqual(con.map((h) => h.id), ['H-DIRECCION', 'H-COMO-LLEGAR', 'H-TELEFONO']);
    assert.match(con[2]!.texto, /solo si lo pide o si necesita llamar/);
    const conocimiento = { indice: async () => ({ valor: [], fuente: 'crm' as const }), buscar: async () => ({ valor: [], fuente: 'crm' as const }), negocio: async () => ({ valor: [], fuente: 'crm' as const }) } as never;
    const hechos = await hechosDelTurno({ mensajes: [], servicioActual: null, costoAsesoriaCop: 0, conocimiento, negocio: DE_LA_NEGOCIO });
    assert.ok(hechos.some((h) => h.id === 'H-DIRECCION' && h.texto.includes('Calle 1 # 2-3')));
    assert.ok(hechos.some((h) => h.id === 'H-TELEFONO'));
  });

  it('se presenta con el nombre del negocio del CRM (salvaguarda del prompt y línea de identificación)', () => {
    assert.match(lineaDeIdentidad(null, DE_LA_NEGOCIO.nombre), /asistente virtual de Negocio Inventada \[EJEMPLO\], nunca una persona/);
    assert.match(lineaDeIdentidad('Clara'), /asistente virtual de Negocio Ejemplo/);
    const prompt = instruccionesCerebro({ costoAsesoriaCop: 0, config: leerConfiguracionIa({ version: 5, negocio: DE_LA_NEGOCIO }) });
    assert.ok(prompt.includes('asistente virtual de Negocio Inventada [EJEMPLO]'));
    assert.ok(!prompt.includes('Negocio Ejemplo, nunca una persona'));
    assert.equal(conIdentificacion('¿En qué te ayudo?', { negocio: DE_LA_NEGOCIO.nombre }).split('\n\n')[0], 'Este chat lo atiende el asistente virtual de Negocio Inventada [EJEMPLO].');
    assert.equal(conIdentificacion('¿En qué te ayudo?').split('\n\n')[0], 'Este chat lo atiende el asistente virtual de Negocio Ejemplo.');
  });
});

describe('reglas de la agenda por servicio en ver_horarios', () => {
  it('la frase del CRM llega al modelo con el servicio; sin regla, nada', () => {
    assert.deepEqual(conReglaDelServicio(undefined, 'Plan premium'), {});
    assert.deepEqual(conReglaDelServicio('  ', 'Plan premium'), {});
    const r = conReglaDelServicio('Se ofrece los martes y jueves; la cita dura 90 minutos.', 'Plan premium');
    assert.match(r.reglaDelServicio!, /^Para Plan premium, el negocio lo agenda así: Se ofrece los martes y jueves; la cita dura 90 minutos\./);
    assert.match(r.reglaDelServicio!, /no lo inventes/);
  });

  it('el contrato de franjas acepta reglaServicio solo bien formada (un CRM sin regla responde lo de siempre)', () => {
    const base = { activa: true, zona: 'America/Bogota', motivo: null, franjas: [] };
    assert.deepEqual(erroresRespuestaFranjasAgendaIa(base), []);
    assert.deepEqual(erroresRespuestaFranjasAgendaIa({ ...base, reglaServicio: { resumen: 'Se ofrece los martes.' } }), []);
    assert.deepEqual(erroresRespuestaFranjasAgendaIa({ ...base, reglaServicio: { resumen: '' } }), ['reglaServicio']);
    assert.ok(erroresRespuestaFranjasAgendaIa({ ...base, otra: 1 }).length > 0);
  });
});
