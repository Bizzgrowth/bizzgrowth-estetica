/**
 * La nota privada para el equipo con los nombres reales. Medido en producción:
 * la nota del protocolo decía «Comprobante de pago (protocolo del agente, para [NOMBRE])»: el nombre del equipo,
 * configurado en el CRM, pasaba por el filtro de nombres (`seudonimizar`, su contexto «para …») y no se restauraba.
 *
 * Lo que debe pasar: en las notas internas el nombre del equipo y el del cliente se ven reales; un marcador sin
 * resolver nunca se ve («[NOMBRE]» o «[NOMBRE_n]» pasan a su valor real o, sin él, a «el cliente» o «el equipo»); el
 * documento se sigue tapando. Con dobles (modelo con guion, CRM falso), sin el modelo real; datos inventados.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { serviciosPorDefecto } from '../src/cerebro/servicios';
import { notaParaElEquipo, seudonimizar } from '../src/llm/seudonimizar';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { AHORA, conversacion, crmFalso, herramienta, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const MARCADOR = /\[NOMBRE(?:_\d+)?\]|\{\{?\s*nombre/i;

describe('notaParaElEquipo: nombres reales, ningún marcador a la vista', () => {
  it('el responsable del protocolo y el cliente se ven reales; el documento se sigue tapando', () => {
    const nota = notaParaElEquipo(
      'Agente de IA: URGENTE · Comprobante de pago (protocolo del agente, para Laura Gómez): María Pérez envió el comprobante. Lo que ya se sabe: documento 1000000001.',
      { documento: '1000000001', nombreCliente: 'María' },
    );
    assert.match(nota, /\(protocolo del agente, para Laura Gómez\): María Pérez envió el comprobante\./);
    assert.match(nota, /documento \[DOCUMENTO\]/);
    assert.doesNotMatch(nota, /1000000001/);
    assert.doesNotMatch(nota, MARCADOR);
  });

  it('el filtro de siempre (hacia el modelo) sigue tapando ese nombre: el cambio es solo para la nota', () => {
    const t = seudonimizar('Comprobante de pago (protocolo del agente, para Laura Gómez): envió el comprobante.', [], { fechasDeAgenda: true }).texto;
    assert.match(t, /para \[NOMBRE\]/);
  });

  it('[NOMBRE_n] con su valor; sin valor, «el equipo» donde va el equipo y el cliente en lo demás', () => {
    const valores: Record<string, string> = { '[NOMBRE_1]': 'Ana' };
    const restaurarMarcadores = (t: string) => t.replace(/\[NOMBRE_\d+\]/g, (m) => valores[m] ?? m);
    assert.equal(
      notaParaElEquipo('Agente de IA: servicio para [NOMBRE_7]: [NOMBRE_1] pide su factura.', { restaurarMarcadores }),
      'Agente de IA: servicio para el equipo: Ana pide su factura.',
    );
    assert.equal(
      notaParaElEquipo('Agente de IA: Datos personales (protocolo del agente, para [NOMBRE]): [NOMBRE] pide borrar sus datos.', { nombreCliente: 'Ana' }),
      'Agente de IA: Datos personales (protocolo del agente, para el equipo): Ana pide borrar sus datos.',
    );
    assert.equal(notaParaElEquipo('Agente de IA: [NOMBRE] quiere agendar; {{nombre}} vuelve mañana.'), 'Agente de IA: el cliente quiere agendar; el cliente vuelve mañana.');
  });

  it('la edad se queda y una nota sin nombres no cambia', () => {
    assert.equal(notaParaElEquipo('Agente de IA: cliente de 34 años pide asesoría.', { edad: 34 }), 'Agente de IA: cliente de 34 años pide asesoría.');
    assert.equal(notaParaElEquipo('Agente de IA: pasa la conversación a una persona.'), 'Agente de IA: pasa la conversación a una persona.');
  });
});

describe('la nota del turno con el responsable del protocolo configurado en el CRM', () => {
  const FOTO = '[El cliente envió una foto: captura de una transferencia de $300.000 al negocio por Bancolombia]';
  const fin = (t: string) =>
    texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'pago', abuso: 'ninguno' }));
  /** El CRM devuelve el protocolo del comprobante con una persona de responsable (como en producción). */
  function crmConResponsable() {
    const base = serviciosPorDefecto().find((p) => p.clave === 'comprobante-pago')!;
    return { ...crmFalso(), iaServicio: async () => ({ ...base, responsable: { clave: 'pagos', nombre: 'Laura Gómez' } }) };
  }

  for (const seudonimiza of [false, true]) {
    it(`el comprobante pasa a una persona y la nota dice «para Laura Gómez», sin marcadores (seudonimización ${seudonimiza ? 'encendida' : 'apagada'})`, async () => {
      const conv = conversacion({ crm: crmConResponsable() as never, exigirDatos: true, seudonimiza });
      const t = await conv.turno(['ya hice el pago de la asesoría, te envío el comprobante', FOTO], [
        herramienta(['aplicar_servicio', { clave: 'comprobante-pago', resumen: 'El cliente dice que ya pagó la asesoría y envía el comprobante.' }]),
        fin('Comprobante recibido 🌸 Quedó con el equipo de pagos para que lo verifique.'),
      ]);
      const r = t.r!;
      assert.equal(r.escalar, true, 'pasa a una persona');
      assert.match(r.nota!, /Comprobante de pago \(protocolo del agente, para Laura Gómez\): El cliente dice que ya pagó la asesoría/);
      assert.doesNotMatch(r.nota!, MARCADOR);
    });
  }
});
