/**
 * el agente sabe si quien escribe ya es cliente del negocio. El CRM lo dice en `contexto`
 * (`persona.tipo`: `cliente` si está en «Clientes» por su celular o si su lead ya pasó a cliente; si no, `lead`) y el
 * cerebro lo pone en el ESTADO DEL TURNO como un hecho del sistema. Lo que diga la persona no lo cambia, y como la base de
 * clientes puede estar incompleta, no figurar no se usa para contradecirla. Las promociones por público usan el
 * mismo dato; aquí no se toca su lógica. Datos inventados.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { bloqueEstado, estadoInicial, lineaQuienEscribe, TRATO_CLIENTE } from '../src/cerebro/estado';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { AHORA, CONTEXTO, conversacion, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const estadoDelTurno = (vistas: { mensajes: { role: string; content?: string | null }[] }[]) =>
  vistas[0]!.mensajes.filter((m) => m.role === 'system' && String(m.content).includes('ESTADO DEL TURNO')).map((m) => String(m.content)).join('\n');

describe('quién escribe, en el estado del turno', () => {
  it('la línea: cliente según el CRM; lead, sin contradecirla si dice que ya se atendió', () => {
    // y cómo se la trata (no se le vuelve a pedir lo que ya está ni se la trata como nueva).
    assert.equal(lineaQuienEscribe('cliente'), `quien escribe: según el CRM, ya es cliente del negocio. ${TRATO_CLIENTE}`);
    assert.match(TRATO_CLIENTE, /no le vuelvas a pedir lo que ya está en sus datos/);
    assert.match(lineaQuienEscribe('lead'), /aún no figura como cliente/);
    assert.match(lineaQuienEscribe('lead'), /no la contradigas/);
  });

  it('bloqueEstado la pone justo después de «hoy» y sin el dato no la pone', () => {
    const con = bloqueEstado(estadoInicial(), null, { ahora: AHORA, quienEscribe: 'cliente' }).split('\n');
    assert.equal(con[2], lineaQuienEscribe('cliente'));
    const sin = bloqueEstado(estadoInicial(), null, { ahora: AHORA });
    assert.doesNotMatch(sin, /quien escribe: según el CRM/);
  });

  it('en un turno: el modelo recibe «ya es cliente» con persona.tipo cliente, y «aún no figura» con un lead', async () => {
    const cliente = conversacion();
    const t1 = await cliente.turno('hola, quiero agendar un control', [texto('¡Hola! 🌸 Con gusto te ayudo con tu control.')], {
      contexto: { ...CONTEXTO, persona: { tipo: 'cliente', id: '00000000-0000-4000-8000-0000000000aa', nombre: 'Ana', nueva: false } },
    });
    assert.match(estadoDelTurno(t1.modelo.vistas), /quien escribe: según el CRM, ya es cliente del negocio/);

    const lead = conversacion();
    const t2 = await lead.turno('hola, ya soy cliente de ustedes', [texto('¡Hola! 🌸 Qué gusto saludarte de nuevo.')]);
    const estado = estadoDelTurno(t2.modelo.vistas);
    assert.match(estado, /quien escribe: según el CRM, aún no figura como cliente/);
    assert.doesNotMatch(estado, /ya es cliente del negocio/, 'lo que ella dice no cambia el dato del CRM');
  });
});
