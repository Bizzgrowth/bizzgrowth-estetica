import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { probabilidadDeVoz, configuracionVoz } from '../src/nucleo/configuracion';
import { enPalabras, textoParaHablar } from '../src/voz/hablado';
import { esParaHablar, FLAG_NOTA_DE_VOZ, FLAG_VOZ_AZAR, razonDeVoz, textoParaVoz, type TurnoParaVoz } from '../src/voz/voz';

/**
 * Propuesta (audio natural): el azar inyectado y el texto reescrito para hablarse. Desde quien ESCRIBE
 * nunca recibe voz (ni al azar): solo quien manda una nota de voz o la pide. Datos inventados.
 */
const EXPLICACION =
  'La limpieza facial profunda ayuda a que la piel se vea más fresca y uniforme. En la cita se limpia con calma, se retiran las impurezas y se termina con una crema que la protege, todo se hace con cuidado.';
const turno = (respuesta: string, cambios: Partial<TurnoParaVoz> = {}): TurnoParaVoz => ({ respuesta, escalar: false, motivo: 'informacion_general', flags: [], ...cambios });
const azarFijo = (x: number) => () => x;

describe('razonDeVoz con azar inyectado', () => {
  it('quien escribe recibe solo texto, con cualquier azar (antes, : la mitad de las veces en voz)', () => {
    for (const x of [0, 0.3, 0.49, 0.99]) assert.equal(razonDeVoz(turno(EXPLICACION), { azar: azarFijo(x), probabilidadAudio: 100 }), null, String(x));
    assert.equal(razonDeVoz(turno(EXPLICACION, { flags: [FLAG_NOTA_DE_VOZ] }), { azar: azarFijo(0.99), probabilidadAudio: 100 }), 'audio_cliente', 'a su nota de voz, sí');
  });

  it('sin azar inyectado se comporta como D-A1 (solo si manda audio o lo pide)', () => {
    assert.equal(razonDeVoz(turno(EXPLICACION)), null);
    assert.equal(razonDeVoz(turno(EXPLICACION, { flags: [FLAG_NOTA_DE_VOZ] })), 'audio_cliente');
    assert.equal(razonDeVoz(turno(EXPLICACION), { forzar: true }), 'pedido');
  });

  it('si el cliente mandó audio la probabilidad es más alta (probabilidadAudio); sin azar inyectado, siempre como D-A1', () => {
    const conAudio = turno(EXPLICACION, { flags: [FLAG_NOTA_DE_VOZ] });
    assert.equal(razonDeVoz(conAudio, { azar: azarFijo(0.8), probabilidadAudio: 85 }), 'audio_cliente');
    assert.equal(razonDeVoz(conAudio, { azar: azarFijo(0.9), probabilidadAudio: 85 }), null);
    assert.equal(razonDeVoz(turno(EXPLICACION), { azar: azarFijo(0.1), probabilidadAudio: 85 }), null, 'escribiendo, nunca');
    assert.equal(razonDeVoz(conAudio, { azar: azarFijo(0.99), probabilidadAudio: 100 }), 'audio_cliente');
    assert.equal(razonDeVoz(conAudio), 'audio_cliente');
    assert.equal(razonDeVoz(turno(EXPLICACION), { forzar: true, azar: azarFijo(0.99) }), 'pedido', 'si pide audio, voz siempre');
  });

  it('lo que nunca lleva voz no la lleva ni con el azar a favor', () => {
    const a = { azar: azarFijo(0), probabilidadAudio: 100 };
    const audio = [FLAG_NOTA_DE_VOZ];
    assert.equal(razonDeVoz(turno(EXPLICACION, { escalar: true, flags: audio }), a), null, 'traspaso');
    assert.equal(razonDeVoz(turno(EXPLICACION, { motivo: 'riesgo_vital', flags: audio }), a), null);
    assert.equal(razonDeVoz(turno(EXPLICACION, { flags: [...audio, 'datos_agenda'] }), a), null);
    assert.equal(razonDeVoz(turno(EXPLICACION, { flags: [...audio, 'voz:no'] }), a), null, 'la preferencia manda');
    assert.equal(razonDeVoz(turno(EXPLICACION, { consentimiento: 'rechazado', flags: audio }), a), null);
  });

  it('esParaHablar: no en listas, horarios, datos para copiar, confirmaciones ni traspasos; sí en explicaciones', () => {
    assert.equal(esParaHablar(EXPLICACION), true);
    const no = [
      'Tengo estos espacios:\n- Lunes 23 a las 9:00\n- Martes 24 a las 10:00\n¿Cuál prefieres? Cuéntame y lo dejamos apartado para ti.',
      'Atendemos de lunes a viernes de 8 a 5 y los sábados en la mañana, con cita previa y sin costo de la primera consulta.',
      'Puedes escribirnos al correo asesorías@ejemplo.test o llamar al 6015550123 para cualquier cambio en tu cita de este mes.',
      'Puedes ver todo aquí https://ejemplo.test/limpieza y ahí encuentras la información completa de cada servicio disponible.',
      'Tu asesoría queda agendada para el jueves 26 de noviembre a las 3 de la tarde, te esperamos con mucho gusto en el negocio.',
      'Listo, te paso con una asesora que te va a escribir en unos minutos para ayudarte con tu caso y resolver todas tus dudas.',
      'Hola, soy el asistente virtual. Al escribir por este chat se acepta nuestra política de datos: https://ejemplo.test/datos y seguimos.',
      '- Limpieza facial\n- Plan premium\n- Hilos\nTodos los servicios se valoran primero con el profesional en una cita corta y sin compromiso.',
      'Claro que sí.',
    ];
    for (const t of no) assert.equal(esParaHablar(t), false, t);
  });
});

describe('textoParaHablar', () => {
  it('números en palabras, con «un/una» según el género y rangos', () => {
    assert.equal(enPalabras(0), 'cero');
    assert.equal(enPalabras(21), 'veintiuno');
    assert.equal(enPalabras(101), 'ciento uno');
    assert.equal(enPalabras(1500), 'mil quinientos');
    assert.equal(enPalabras(21000), 'veintiún mil');
    assert.equal(enPalabras(1200000), 'un millón doscientos mil');
    assert.match(textoParaHablar('Dura 1 hora y son 30-45 minutos de sesión, cada 3 meses.'), /una hora y son treinta a cuarenta y cinco minutos de sesión, cada tres meses/);
    assert.match(textoParaHablar('Son 21 días y 1 mes.'), /veintiún días y un mes/);
    assert.match(textoParaHablar('Cuesta 150 mil pesos y dura 2 horas.'), /ciento cincuenta mil pesos|150 mil pesos/);
    assert.match(textoParaHablar('Con un 20% menos y el plan mensual CO2 en 3D.'), /veinte por ciento.*CO2.*3D/);
  });

  it('sin viñetas, emojis, URLs, markdown, paréntesis, guiones ni abreviaturas; el resultado se habla', () => {
    const base = textoParaVoz('**La asesoría** (gratis) es con el profesional - sin compromiso 🌸\n- Revisa tu piel\n- Define el plan\nMás info https://ejemplo.test/x', []);
    const t = textoParaHablar(base);
    assert.doesNotMatch(t, /[*_#•\n]|https?:|\(|\)| - |🌸|Prof\./u);
    assert.match(t, /el profesional/);
    assert.match(t, /gratis/);
  });

  it('parte las frases largas y agrega una muletilla suave solo cuando cabe; es determinista', () => {
    const larga = 'La limpieza se hace con productos suaves que no irritan la piel y la dejan lista para el siguiente paso del cuidado, pero el profesional decide en la asesoría si te conviene combinarla con otro servicio.';
    const t = textoParaHablar(larga);
    assert.match(t, /\. Pero el profesional/);
    assert.match(t, /^(Mira|Te cuento|Bueno|A ver|Claro), la limpieza/);
    assert.equal(textoParaHablar(larga), t, 'misma entrada, misma salida');
    assert.doesNotMatch(textoParaHablar('Hola, claro que sí, con gusto te cuento.'), /^(Mira|Bueno|A ver), /, 'ya empieza hablado');
    assert.doesNotMatch(textoParaHablar('Plan total es un diseño facial completo.'), /^(Mira|Bueno|A ver|Claro|Te cuento), /, 'un nombre propio no se baja a minúscula');
  });
});

describe('configuración', () => {
  it('AGENTE_VOZ_PROBABILIDAD_AUDIO: 85 por defecto, de 0 a 100, lo raro falla; AGENTE_VOZ_PROBABILIDAD ya no se lee', () => {
    assert.equal(probabilidadDeVoz(undefined), 85);
    assert.equal(probabilidadDeVoz(' 0 '), 0);
    assert.equal(probabilidadDeVoz('100'), 100);
    assert.throws(() => probabilidadDeVoz('101'), /AGENTE_VOZ_PROBABILIDAD/);
    assert.throws(() => probabilidadDeVoz('mitad'), /AGENTE_VOZ_PROBABILIDAD/);
    assert.ok(!('probabilidad' in configuracionVoz({ AGENTE_VOZ_PROBABILIDAD: '100' })), 'la voz al azar para quien escribe se quitó');
    assert.equal(configuracionVoz({}).probabilidadConAudio, 85);
    assert.equal(configuracionVoz({ AGENTE_VOZ_PROBABILIDAD_AUDIO: '100' }).probabilidadConAudio, 100);
    assert.throws(() => configuracionVoz({ AGENTE_VOZ_PROBABILIDAD_AUDIO: '-1' }), /AGENTE_VOZ_PROBABILIDAD/);
    assert.equal(FLAG_VOZ_AZAR, 'voz:azar');
  });
});
