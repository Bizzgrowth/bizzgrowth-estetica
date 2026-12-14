/**
 * (sandbox, caso 3, conversación #1008): la nota de traspaso decía «intereses: plan total.
 * preguntas ya respondidas: la dirección y el horario», y nada de eso se habló. No venía de otra conversación (los 9
 * turnos de `turnos` con ese id eran de ella): venía de los flags que el MOTOR DE REGLAS deja con palabras clave sobre el
 * texto del cliente («algo para las líneas de expresión» → `interes:total-face`; «cuáles horarios hay» → `informacion_negocio`),
 * aunque la respuesta la escribió el cerebro con herramientas (le ofreció cupos). De esos turnos el resumen toma solo
 * hechos registrados: la reserva, la menor (estado o herramientas) y el idioma.
 *
 * Los flags son los reales de la base local (lectura), sin las marcas de ráfaga que no cambian nada.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resumenDeConversacion } from '../src/turnos/resumen-traspaso';

const CEREBRO = ['modo:modelo', 'cerebro:herramientas', 'cerebro:fuente=hechos', 'idioma:es'];

/** Caso 3 (#1008), cita para su mamá: los cuatro turnos que respondió el cerebro. */
const CASO_3 = [
  { flags: ['cita_sin_reserva', 'interes:total-face', 'agenda_ia:otra_persona', 'agenda_ia:menciona_pariente', ...CEREBRO] },
  { flags: ['informacion_negocio', 'nat:nombre', ...CEREBRO, 'cerebro:fuente=horarios_adelantados', 'agenda_ia:ofrecida=2026-11-17T09:00:00-05:00', 'agenda_ia:agendando'] },
  { flags: ['cita_sin_reserva', 'ref_ya_enviada:1', ...CEREBRO, 'agenda_ia:agendando'] },
  {
    flags: [
      'respaldo',
      ...CEREBRO,
      'cerebro:herramienta=registrar_datos',
      'cerebro:herramienta=apartar_horario',
      'cerebro:herramienta=confirmar_cita',
      'ficha:beneficiario',
      'agenda_ia:apartada',
      'agenda_ia:reserva=f359e831-0568-4852-9be3-0b5e469a7954',
      'agenda_ia:inicio=2026-11-18T09:00:00-05:00',
      'agenda:servicio=Plan premium (tercio superior)',
      'agenda:para_quien=mamá',
    ],
  },
];

describe('el resumen de la nota de traspaso sale solo de hechos registrados', () => {
  it('caso 3 (#1008): sin «plan total» ni «la dirección y el horario»; con la reserva y el idioma', () => {
    const resumen = resumenDeConversacion(CASO_3) ?? '';
    assert.doesNotMatch(resumen, /plan total/);
    assert.doesNotMatch(resumen, /intereses:/);
    assert.doesNotMatch(resumen, /preguntas ya respondidas/);
    assert.doesNotMatch(resumen, /la dirección y el horario/);
    assert.equal(resumen, 'Resumen de la conversación (sin datos personales): idioma: español. reserva de la agenda de la IA: f359e831-0568-4852-9be3-0b5e469a7954.');
  });

  it('en un turno del cerebro no cuentan objeciones, precios, plantillas ni el día que leyó el motor', () => {
    const resumen = resumenDeConversacion([
      { flags: [...CEREBRO, 'objecion_precio', 'precio_bloqueado', 'plantilla:PR-011', 'pagos_medios', 'no_se_realiza:servicio', 'agenda:dia=martes', 'agenda:hora=3 pm'] },
    ]);
    assert.equal(resumen, null);
  });

  it('los turnos que respondió el motor (sin el cerebro) siguen contando lo que el motor de verdad respondió', () => {
    const resumen = resumenDeConversacion([{ flags: ['interes:labios', 'informacion_negocio', 'idioma:es'] }]) ?? '';
    assert.match(resumen, /intereses: labios/);
    assert.match(resumen, /preguntas ya respondidas: la dirección y el horario/);
  });
});
