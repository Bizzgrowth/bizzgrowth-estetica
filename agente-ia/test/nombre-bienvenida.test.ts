/**
 * correcciones de la auditoría independiente, por el camino REAL de producción
 * (CasosTurno → decidir con el cerebro → AgenteLlm → aplicarRedaccionModelo), con un modelo de mentira. Datos sintéticos.
 *  · 7: el nombre del perfil de WhatsApp solo si es claramente un nombre («La Mona» no saluda «La»).
 *  · 8: la bienvenida variada llega al primer mensaje, lo escriba el motor o el modelo, y nunca sin el aviso de datos.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ContextoAgente } from '../src/comun/contratos';
import { AVISO_DATOS } from '../src/motor/negocio';
import { bienvenidaDeLaConversacion } from '../src/turnos/decidir';
import { bienvenidasVariadas, nombreDePerfilFiable, nombreParaSaludar } from '../src/turnos/naturalidad';
import { montar, webhook, type Montaje, type OpcionesMontaje } from './e-buf-escenario';

function contexto(conversacion: string, nombre: string | null): ContextoAgente {
  // Una persona distinta por conversación: si no, la segunda sería un «contacto conocido» (sin bienvenida ni aviso).
  const id = `00000000-0000-0000-0000-${conversacion.padStart(12, '0')}`;
  return {
    cuentaId: 'c1',
    persona: { tipo: 'lead', id, nombre, nueva: true },
    recurrente: false,
    ajustes: { tono: 'calido', costoAsesoriaCop: 300_000, textoIdentificacion: '' },
    servicios: [],
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
  };
}

/** Un primer mensaje por conversación (bandeja 3) y lo que se le envió al cliente. */
async function primeros(
  nombreConfiguracion: 'produccion' | 'defecto',
  conversaciones: { id: string; texto: string; perfil: string | null }[],
  opciones: OpcionesMontaje = {},
): Promise<{ enviados: Map<string, string>; m: Montaje }> {
  const perfiles = new Map(conversaciones.map((c) => [c.id, c.perfil]));
  const m = await montar(nombreConfiguracion, {
    ...opciones,
    crmExtra: { contexto: async (p) => contexto(p.chatwootConversacionId, perfiles.get(p.chatwootConversacionId) ?? null) },
  });
  try {
    for (const [i, c] of conversaciones.entries()) {
      const t = { ...m.trabajo({ conversacion: c.id, texto: c.texto, enS: 0, inboxId: '3' }, String(80_001 + i)), nombre: c.perfil ?? '' };
      await webhook(m, t);
      await m.casos.procesar(t);
    }
    const enviados = new Map<string, string>();
    for (const l of m.llamadas) if (l.metodo === 'enviar' && !enviados.has(l.conversacion)) enviados.set(l.conversacion, String(l.args[0]));
    return { enviados, m };
  } finally {
    await m.cerrar();
  }
}

/** Qué bienvenida lleva un primer mensaje: una de las variadas, o la de siempre. */
function bienvenidaDe(texto: string): string {
  return bienvenidasVariadas().slice(1).find((f) => texto.toLowerCase().includes(f.slice(0, -1).toLowerCase())) ?? (/bienvenid/i.test(texto) ? 'la de siempre' : 'ninguna');
}

describe(' (7) · el nombre del perfil de WhatsApp, solo si es claramente un nombre', () => {
  it('reglas puras: apodos y palabras genéricas no son un nombre; lo que ella dice en el mensaje manda', () => {
    for (const n of ['La Mona', 'Enamorate De Ti !!!', 'Mamá', 'Dios Es Amor', 'Hola', 'Princesa', 'Gorda Bella', 'Negra Linda', 'Reina', 'Bebe', 'Desconocido', 'Unknown', 'Sin Nombre', 'Fit Plan mensual', 'Niña Bonita', 'Inmobiliaria Sol', 'Cristo Vive', 'Lic Martha']) {
      assert.equal(nombreDePerfilFiable(n), null, n);
    }
    assert.equal(nombreDePerfilFiable('Blanca Restrepo'), 'Blanca');
    assert.equal(nombreParaSaludar({ texto: 'Hola, quiero info', suelto: null, perfil: 'La Mona', crm: 'La Mona', actual: 'La' }), null);
    assert.equal(nombreParaSaludar({ texto: 'Hola, me llamo Ana', suelto: null, perfil: 'La Mona', crm: 'La Mona', actual: 'La' }), 'Ana');
    assert.equal(nombreParaSaludar({ texto: 'laura, quiero info del plan premium', suelto: 'laura', perfil: 'Mamá', crm: null, actual: 'laura' }), 'Laura');
    assert.equal(nombreParaSaludar({ texto: 'Hola', suelto: null, perfil: 'Blanca Restrepo', crm: null, actual: 'Blanca' }), 'Blanca');
  });

  it('de punta a punta (modelo de mentira): «La Mona» no saluda «La»; «Blanca Restrepo» saluda «Blanca»; «me llamo Ana» saluda «Ana»', async () => {
    const { enviados, m } = await primeros(
      'produccion',
      [
        { id: '9401', texto: 'Hola, quiero info del Plan total', perfil: 'La Mona' },
        { id: '9402', texto: 'Hola, quiero info del Plan total', perfil: 'Enamorate De Ti !!!' },
        { id: '9403', texto: 'Hola, quiero info del Plan total', perfil: 'Mamá' },
        { id: '9404', texto: 'Hola, quiero info del Plan total', perfil: 'Blanca Restrepo' },
        { id: '9405', texto: 'Hola, me llamo Ana, quiero info del Plan total', perfil: 'La Mona' },
      ],
      { modelo: () => '¡Buenos días, [NOMBRE]! El Plan total combina servicios para la piel del rostro. ¿Te cuento cómo funciona?' },
    );
    for (const id of ['9401', '9402', '9403']) {
      const t = enviados.get(id) ?? '';
      assert.match(t, /^¡Buenos días!/, `${id}: ${t}`);
      assert.doesNotMatch(t, /\b(La|Enamorate|Mamá)!/, `${id}: ${t}`);
    }
    assert.match(enviados.get('9404') ?? '', /^¡Buenos días, Blanca!/);
    assert.match(enviados.get('9405') ?? '', /^¡Buenos días, Ana!/);
    // Al modelo: sin nombre fiable no se le dice que la persona se llama [NOMBRE]; el nombre real nunca sale.
    const sistemas = m.peticiones.map((p) => String(p[0]?.content ?? ''));
    assert.equal(sistemas.filter((s) => /La persona se llama \[NOMBRE\]/.test(s)).length, 2, 'solo Blanca y Ana');
    assert.ok(!m.peticiones.flat().some((x) => /\b(Mona|Restrepo)\b/.test(String(x.content ?? ''))), 'el nombre del perfil no sale hacia el modelo');
  });
});

describe(' (8) · la bienvenida variada por el camino real de producción', () => {
  const doce = Array.from({ length: 12 }, (_, i) => ({ id: String(9501 + i), texto: 'Hola, quiero información', perfil: null }));

  it('pura: la frase del modelo pasa a la de la variante; la variante 0 y las frases ajenas no se tocan', () => {
    const motor = '¡Buenos días! ¿Cómo vas? Gracias por escribirnos a Negocio Ejemplo.\n\nCuéntame…';
    assert.equal(bienvenidaDeLaConversacion('Buenos días, bienvenida a Negocio Ejemplo 🌸 ¿Qué te gustaría mejorar?', motor), 'Buenos días, gracias por escribirnos a Negocio Ejemplo 🌸 ¿Qué te gustaría mejorar?');
    assert.equal(bienvenidaDeLaConversacion('¡Buenos días! Bienvenida a Negocio Ejemplo. ¿Qué te gustaría mejorar?', motor), '¡Buenos días! Gracias por escribirnos a Negocio Ejemplo. ¿Qué te gustaría mejorar?');
    assert.equal(bienvenidaDeLaConversacion('Hola, cualquier pregunta es bienvenida 🌸', motor), 'Hola, cualquier pregunta es bienvenida 🌸');
    const v0 = '¡Buenos días! ¿Cómo estás? Te damos la bienvenida a Negocio Ejemplo.';
    assert.equal(bienvenidaDeLaConversacion('¡Buenos días! Bienvenida a Negocio Ejemplo.', v0), '¡Buenos días! Bienvenida a Negocio Ejemplo.');
  });

  it('motor con el cerebro (CasosTurno; la salida del modelo se rechaza y sale la del motor): 12 conversaciones, al menos 3 bienvenidas distintas y siempre el aviso', async () => {
    // Desde IA28 el modelo redacta siempre que hay contexto; el texto del motor (decidir.ts con el cerebro) sale cuando la
    // verificación rechaza lo del modelo (aquí, una promesa de resultados), como en producción.
    const { enviados } = await primeros('produccion', doce, { modelo: () => 'Te garantizamos resultados permanentes y garantizados, sin ningún riesgo.' });
    assert.equal(enviados.size, 12);
    for (const [id, t] of enviados) assert.ok(t.includes(AVISO_DATOS), `${id} sin aviso: ${t}`);
    const distintas = new Set([...enviados.values()].map(bienvenidaDe));
    assert.ok(distintas.size >= 3, `solo ${[...distintas].join(' | ')}`);
  });

  it('modelo (CasosTurno → AgenteLlm, el modelo escribe siempre «Bienvenida a…»): al menos 3 bienvenidas distintas y siempre el aviso', async () => {
    const { enviados } = await primeros('produccion', doce, {
      modelo: () => '¡Buenos días! Bienvenida a Negocio Ejemplo 🌸 Cuéntame, ¿qué te gustaría mejorar?',
    });
    assert.equal(enviados.size, 12);
    for (const [id, t] of enviados) assert.ok(t.includes(AVISO_DATOS), `${id} sin aviso: ${t}`);
    const distintas = new Set([...enviados.values()].map(bienvenidaDe));
    assert.ok(distintas.size >= 3, `solo ${[...distintas].join(' | ')}`);
  });
});
