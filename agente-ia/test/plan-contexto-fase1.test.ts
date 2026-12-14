/**
 * PLAN-CONTEXTO fase 1: errores claros del contexto que recibe el modelo (MAPA-CONTEXTO.md, C-03 a C-09;
 * respuestas del negocio). Todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { bloqueBase, paraElModelo } from '../src/conocimiento/base-negocio';
import { instrucciones } from '../src/llm/agente-llm';
import type { ContextoAgente } from '../src/comun/contratos';

const CTX = {
  cuentaId: '00000000-0000-0000-0000-000000000001',
  persona: { tipo: 'lead', id: '00000000-0000-0000-0000-0000000000aa', nombre: null, nueva: true },
  recurrente: false,
  ajustes: { tono: 'calido', costoAsesoriaCop: 300000, textoIdentificacion: 'Hola, soy el asistente virtual del negocio.' },
  servicios: [],
  referente: null,
  pausa: { global: false, cuenta: false, canal: false },
} as unknown as ContextoAgente;

describe('1.4 · : el corte por frases no parte en «Prof.»', () => {
  it('la frase con el profesional sale entera (fuera) y la siguiente se conserva', () => {
    assert.equal(paraElModelo('El profesional atiende lunes. Se puede agendar el mismo día.'), 'Se puede agendar el mismo día.');
  });
});

describe('1.5 · 1.6 · : reglas sin contradicciones', () => {
  const ia = instrucciones(CTX, [], false, 'BASE', { base: true, agendaTraspaso: true, agendaIa: true, agendaIaConfirma: true });
  const iaAsesora = instrucciones(CTX, [], false, 'BASE', { base: true, agendaTraspaso: true, agendaIa: true, agendaIaConfirma: false });
  it('con la Agenda de la IA no dice «no tienes la agenda» ni que una asesora confirma la hora', () => {
    assert.doesNotMatch(ia, /no tienes la agenda|una asesora se la confirma/);
    // P1: la regla 6 ya no narra el final («deja la cita agendada»): el modelo lo repetía como hecho.
    assert.match(ia, /la agenda la lleva el sistema, no tú/);
  });
  it('si la confirma una asesora (producción hoy), la regla 6 no le da al modelo una frase que repetir como hecho (P1)', () => {
    assert.doesNotMatch(iaAsesora, /deja la cita apartada para que una asesora la confirme/);
    assert.match(iaAsesora, /no le cuentes lo que hará el sistema ni qué pasará con su cita/);
  });
  it('con la Agenda de la IA el modelo no pide datos (ni fecha de nacimiento ni correo)', () => {
    assert.doesNotMatch(ia, /fecha de nacimiento y correo/);
    assert.match(ia, /los datos para agendar los pide el sistema/);
  });
  it('el modo asesora no manda sobre la regla 1 (identidad) y hay una sola regla de longitud', () => {
    assert.doesNotMatch(ia, /manda sobre las reglas 1,/);
    assert.doesNotMatch(ia, /máximo 3 frases|de 1 a 3 frases \(unos 350/);
    assert.match(ia, /menos de 300 caracteres/);
  });
  it('la IA nunca dice si alguien es apto', () => {
    assert.match(ia, /nunca dices si una persona es apta o no para un servicio/);
  });
});
