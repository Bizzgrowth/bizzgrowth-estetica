/**
 * R11c · F4 (verificación en vivo R11b, 1 de 2 corridas): «la segunda» sin una lista en el último mensaje
 * del agente se leyó como «la asesoría virtual» (la segunda modalidad de la BASE) y, en el mensaje siguiente, se le
 * ofreció un sábado que la misma respuesta decía que no hay. La regla B (R11, C26) decía dónde contar («en la lista de tu
 * último mensaje») pero no qué hacer si no había lista. El lenguaje lo entiende el modelo: la regla le dice que, sin una
 * lista a la que referirse, pregunte a qué se refiere. Sin el modelo real no se mide cuánto baja; se prueba el contexto.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ContextoAgente } from '../src/comun/contratos';
import { instrucciones } from '../src/llm/agente-llm';

const CONTEXTO_PRUEBA: ContextoAgente = {
  cuentaId: '00000000-0000-0000-0000-000000000001',
  persona: { tipo: 'lead', id: '00000000-0000-0000-0000-0000000000aa', nombre: null, nueva: true },
  recurrente: false,
  ajustes: { tono: 'calido', costoAsesoriaCop: 300000, textoIdentificacion: '' },
  servicios: [],
  referente: null,
  pausa: { global: false, cuenta: false, canal: false },
};

const reglaB = (opciones: Parameters<typeof instrucciones>[4] = { base: true }) =>
  instrucciones(CONTEXTO_PRUEBA, [], false, 'BASE', opciones)
    .split('\n')
    .find((l) => l.startsWith('B. ')) ?? '';

describe('R11c · F4 (C06): «la segunda» sin una lista en el último mensaje', () => {
  it('la regla B dice qué hacer si su último mensaje no tenía una lista: preguntar a qué se refiere', () => {
    const b = reglaB();
    assert.match(b, /«la segunda»/);
    assert.match(b, /lista de tu último mensaje/);
    assert.match(b, /Si tu último mensaje no tenía una lista/);
    assert.match(b, /pregúntale a qué se refiere/);
    // Ni la BASE ni la referencia dan una lista a la que referirse; tampoco las modalidades de la asesoría.
    assert.match(b, /no la busques en la BASE ni en la referencia/);
  });

  it('sigue igual en inglés y sin la base (la regla B es la misma)', () => {
    assert.equal(reglaB({ base: true, ingles: true }), reglaB());
    assert.match(reglaB({}), /Si tu último mensaje no tenía una lista/);
  });
});
