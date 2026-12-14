import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import type { ContextoAgente } from '../src/comun/contratos';
import type { Conocimiento, Fragmento } from '../src/conocimiento/conocimiento';
import { AgenteLlm, instrucciones, PLAZO_MODELO_MS, RESERVA_TOKENS_TURNO, TEXTO_HERRAMIENTA_TEMA_SENSIBLE, type PeticionRedaccion } from '../src/llm/agente-llm';
import type { MensajeModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { MemoriaHistorial, type Historial } from '../src/llm/historial';
import { indicacionNegocio, MOTIVOS_TEMA_SENSIBLE } from '../src/llm/indicacion-negocio';
import { motivoParaNoLlamar, pareceDatosPersonales, preguntaPorPrecio } from '../src/llm/puerta-entrada';
import { restaurar, seudonimizar } from '../src/llm/seudonimizar';
import { cifras, verificarSalida } from '../src/llm/verificar-salida';
import type { BaseDatos } from '../src/nucleo/base-datos';
import type { Configuracion } from '../src/nucleo/configuracion';
import { etiquetaDeMotivo, notaDeEscalado } from '../src/turnos/decidir';
import { redisEnMemoria, validarSecuencia } from './apoyo';
import { fijarBase } from '../src/conocimiento/base-negocio';

/**
 * Fase 2, sin red: lo que sale hacia el modelo, lo que vuelve de él y
 * el ciclo con herramientas contra un modelo falso que sigue un guion y que,
 * como la API, rechaza una secuencia de mensajes mal formada.
 */

// Los avisos del agente (modelo caído, salida rechazada) son esperados aquí.
Logger.overrideLogger(false);

const ASESORIA = 80000;
const PRECIO_PLAN_PREMIUM = 950000;

describe('seudonimización antes del modelo', () => {
  it('cambia teléfono, correo y documento por marcadores', () => {
    const s = seudonimizar('Mi cel es +57 300 111 2233, correo laura.g@correo.co y cédula 1020304', []);
    assert.equal(s.texto, 'Mi cel es [TELEFONO], correo [CORREO] y cédula [DOCUMENTO]');
    assert.equal(s.mapa['[CORREO]'], 'laura.g@correo.co');
  });

  it('cambia el nombre conocido con y sin tilde, en los dos sentidos, y une nombre y apellido', () => {
    assert.equal(seudonimizar('Hola, soy María Gómez', ['María Gómez']).texto, 'Hola, soy [NOMBRE]');
    assert.equal(seudonimizar('hola soy maria gomez', ['María Gómez']).texto, 'hola soy [NOMBRE]');
    // El CRM sin tilde y la persona con tilde: antes se escapaba.
    assert.equal(seudonimizar('Soy María', ['Maria']).texto, 'Soy [NOMBRE]');
    // Tilde escrita como carácter combinado (NFD), como llega de algunos teclados.
    assert.equal(seudonimizar('Soy María', ['María']).texto, 'Soy [NOMBRE]');
  });

  it('no toca palabras que solo contienen el nombre ni nombres conocidos de menos de 3 letras', () => {
    assert.equal(seudonimizar('Analizamos tu caso', ['Ana']).texto, 'Analizamos tu caso');
    // «Soy Bo» ya no sirve aquí: es una presentación y se seudonimiza (H1).
    assert.equal(seudonimizar('Le dije a Bo que viniera', ['Bo']).texto, 'Le dije a Bo que viniera');
  });

  it('restaura solo el nombre (el primero) y conserva los saltos de línea', () => {
    const s = seudonimizar('Soy Laura Pérez, mi correo es l@x.co', ['Laura Pérez']);
    assert.equal(s.mapa['[NOMBRE]'], 'Laura');
    assert.equal(restaurar('Hola [NOMBRE].\nTe escribo a [CORREO]', s.mapa), 'Hola Laura.\nTe escribo a [CORREO]');
    assert.equal(restaurar('Hola [NOMBRE], claro.', {}), 'Hola, claro.');
  });

  // H1: fechas, direcciones, cédulas con puntos y el nombre que se da la persona.
  it('fechas en sus formas habituales', () => {
    for (const fecha of ['15/03/1990', '15-03-1990', '15.03.90', '1990-03-15', '15 de marzo de 1990', '3 de mayo del 88', 'marzo 15 de 1990', '15 mar 1990']) {
      assert.equal(seudonimizar(`nací el ${fecha} en Chía`, []).texto, 'nací el [FECHA] en Chía', fecha);
    }
  });

  it('direcciones con la nomenclatura colombiana y lo que sigue a «vivo en» o «barrio»', () => {
    for (const [texto, esperado] of [
      ['Cra 7 # 45-12 apto 301', '[DIRECCION]'],
      ['Calle 100 No. 15-20 sur', '[DIRECCION]'],
      ['Av. 68 # 22 31', '[DIRECCION]'],
      ['Mz 5 casa 3', '[DIRECCION]'],
      ['vivo en Chía', 'vivo en [DIRECCION]'],
      ['mi dirección es la diagonal del parque', 'mi dirección es [DIRECCION]'],
      ['barrio Las Flores', 'barrio [DIRECCION]'],
    ] as const) {
      assert.equal(seudonimizar(texto, []).texto, esperado, texto);
    }
  });

  it('un documento con su nombre delante aunque vaya separado como un teléfono («mi cc es 52 345 678»)', () => {
    assert.equal(seudonimizar('¿Qué es el servicio? mi cc es 52 345 678', []).texto, '¿Qué es el servicio? mi cc es [DOCUMENTO]');
    assert.equal(seudonimizar('cédula número 1 020 304 050', []).texto, 'cédula número [DOCUMENTO]');
  });

  it('nombres por su contexto aunque el CRM no los tenga: «soy» en minúsculas, un saludo, una firma, un familiar (H1)', () => {
    for (const [texto, esperado] of [
      ['soy laura gómez y quiero info del plan premium', 'soy [NOMBRE] y quiero info del plan premium'],
      ['Buenas, Laura Gómez, ¿qué es el plan premium?', 'Buenas, [NOMBRE], ¿qué es el plan premium?'],
      ['¿Qué es el plan trimestral? Att: Paola Andrea Martínez', '¿Qué es el plan trimestral? Att: [NOMBRE]'],
      ['es para mi hija Sofía Ramírez', 'es para mi hija [NOMBRE]'],
      ['Me recomendó mi amiga Carolina Herrera', 'Me recomendó mi amiga [NOMBRE]'],
      ['¿Qué es el plan mensual? Saludos, Mafe', '¿Qué es el plan mensual? Saludos, [NOMBRE]'],
    ] as const) {
      assert.equal(seudonimizar(texto, []).texto, esperado, texto);
    }
    // Y lo que no es un nombre se queda.
    for (const texto of ['Hola buenas tardes, ¿qué es el plan premium?', 'Hola Profesional, ¿qué es el plan premium?', 'soy nueva y quiero saber del plan mensual', 'mi hija tiene acné', 'Hola, quiero saber del plan premium']) {
      assert.equal(seudonimizar(texto, []).texto, texto, texto);
    }
  });

  it('una cédula con puntos es un documento, no un teléfono; con su nombre delante también', () => {
    assert.equal(seudonimizar('mi cédula es 52.345.678', []).texto, 'mi cédula es [DOCUMENTO]');
    assert.equal(seudonimizar('1.000.000.001', []).texto, '[DOCUMENTO]');
    assert.equal(seudonimizar('CC 1000000001', []).texto, 'CC [DOCUMENTO]');
    assert.equal(seudonimizar('C.C. No. 1.000.000.001', []).texto, 'C.C. No. [DOCUMENTO]');
    // Sin puntos de miles completos no es una cédula: «950.000» queda (es una cifra).
    assert.equal(seudonimizar('950.000', []).texto, '950.000');
  });

  it('el nombre que la persona se da, aunque el CRM no lo tenga, y se restaura el de pila', () => {
    const s = seudonimizar('Me llamo María Fernanda López, quiero información', []);
    assert.equal(s.texto, 'Me llamo [NOMBRE], quiero información');
    assert.equal(s.mapa['[NOMBRE]'], 'María');
    assert.equal(seudonimizar('mi nombre es maria fernanda lopez y quiero saber', []).texto, 'mi nombre es [NOMBRE] y quiero saber');
    assert.equal(seudonimizar('Hola soy Ana de la Cruz', []).texto, 'Hola soy [NOMBRE]');
    // Tras «soy», solo con mayúscula: «soy de la ciudad del negocio» o «soy nueva» no son nombres.
    assert.equal(seudonimizar('Soy de la ciudad del negocio y soy nueva', []).texto, 'Soy de la ciudad del negocio y soy nueva');
  });

  // H8: las palabras corrientes de un nombre no se cambian.
  it('las partículas de un nombre compuesto no se cambian en el resto del mensaje', () => {
    assert.equal(
      seudonimizar('¿Cuánto duran los resultados de los labios?', ['María de los Ángeles Ruiz']).texto,
      '¿Cuánto duran los resultados de los labios?',
    );
    assert.equal(seudonimizar('Soy María de los Ángeles Ruiz', ['María de los Ángeles Ruiz']).texto, 'Soy [NOMBRE]');
  });

  it('un nombre que es palabra corriente solo se cambia con mayúscula', () => {
    assert.equal(seudonimizar('¿Qué es la luz pulsada?', ['Luz Mery']).texto, '¿Qué es la luz pulsada?');
    assert.equal(seudonimizar('Tengo la piel clara', ['Clara Gómez']).texto, 'Tengo la piel clara');
    // H8: apellidos que son palabras del oficio.
    assert.equal(seudonimizar('¿sirve para la caída del cabello?', ['María Cabello']).texto, '¿sirve para la caída del cabello?');
    assert.equal(seudonimizar('¿vale la pena?', ['Ana Peña']).texto, '¿vale la pena?');
    assert.equal(seudonimizar('¿cuánto cuesta?', ['Luis Cuesta']).texto, '¿cuánto cuesta?');
    assert.equal(seudonimizar('Hola, aquí Luz Mery', ['Luz Mery']).texto, 'Hola, aquí [NOMBRE]');
  });
});

describe('puerta de entrada: qué no sale hacia el modelo (H1, H4)', () => {
  it('la respuesta al formato de datos de la cita no sale, aunque se haya seudonimizado', () => {
    for (const texto of [
      'Me llamo María Fernanda López, nací el 15/03/1990 y vivo en la Cra 7 # 45-12 apto 301, Chía',
      'María Fernanda López\nCC 1.000.000.001\nmafe@correo.co',
      'maria fernanda lopez, naci en 1990',
      'mi cédula es 52345678',
      'Laura Gómez 3001112233 laura@correo.co',
    ]) {
      assert.equal(motivoParaNoLlamar(texto, seudonimizar(texto, []).texto), 'datos_personales', texto);
    }
  });

  it('un nombre suelto en una línea cuenta como dato; una pregunta con el nombre seudonimizado, no', () => {
    assert.equal(pareceDatosPersonales('María Fernanda López'), true);
    assert.equal(pareceDatosPersonales('Hola, soy [NOMBRE], mi número es [TELEFONO]. ¿Qué es el plan premium?'), false);
    assert.equal(pareceDatosPersonales('Buenas Tardes'), false);
    assert.equal(pareceDatosPersonales('¿Qué es el plan premium?'), false);
  });

  it('un síntoma propio no sale; una pregunta general sobre dolor, sí', () => {
    for (const texto of ['me duele mucho la zona', 'Me arde la cara desde ayer', 'tengo un morado en el labio', 'se me hinchó la mano', 'la zona está roja y caliente', 'estoy embarazada, ¿puedo?']) {
      assert.equal(motivoParaNoLlamar(texto, texto), 'sensible', texto);
    }
    for (const texto of ['¿Duele la aplicación?', '¿El servicio mensual duele?', '¿Qué es el plan premium?', '¿Cuánto dura la inflamación normalmente?']) {
      assert.equal(motivoParaNoLlamar(texto, texto), null, texto);
    }
  });

  it('la salud se mira en el texto original: «soy epiléptica» no se pierde aunque la seudonimización la tome por un nombre', () => {
    const texto = 'soy epiléptica, ¿puedo hacerme el plan mensual?';
    const seudonimizado = seudonimizar(texto, []).texto;
    assert.equal(seudonimizado, 'soy [NOMBRE], ¿puedo hacerme el plan mensual?', 'la seudonimización se la come');
    assert.equal(motivoParaNoLlamar(texto, seudonimizado), 'sensible');
  });

  it('tres datos personales de cualquier tipo bastan; dos con una pregunta, no', () => {
    assert.equal(pareceDatosPersonales('Soy [NOMBRE], mi cel es [TELEFONO] y mi correo [CORREO], ¿qué es el plan premium?'), true);
    assert.equal(pareceDatosPersonales('Soy [NOMBRE], mi cel es [TELEFONO], ¿qué es el plan premium?'), false);
  });

  it('las preguntas de precio que el motor no reconoce no salen', () => {
    for (const texto of ['¿En cuánto me sale el plan premium?', '¿Cuánto me sale?', '¿Qué inversión es?', '¿Cuánta plata es?', '¿Qué vale el plan personalizado?', '¿cuanto cobran?']) {
      assert.equal(preguntaPorPrecio(texto), true, texto);
    }
    for (const texto of ['¿Cuánto dura el efecto?', '¿Qué es el plan premium?', '¿Cuántas sesiones necesito?']) {
      assert.equal(preguntaPorPrecio(texto), false, texto);
    }
  });
});

describe('verificación de la salida del modelo', () => {
  const PRECIOS = [PRECIO_PLAN_PREMIUM];

  it('un precio distinto de la asesoría se rechaza con texto fijo y avisa al equipo (marca, sin pasar a personas)', () => {
    for (const texto of ['El plan premium cuesta $950.000', 'Sale en 1.200.000 pesos', 'Queda en 1,5 millones', 'Son 950000']) {
      const v = verificarSalida(texto, PRECIOS, ASESORIA);
      assert.equal(v.ok, false, texto);
      assert.equal(v.motivo, 'fuga_precio', texto);
      assert.equal(v.escalar, true, texto);
      assert.match(v.texto, /^El valor exacto de cada servicio depende de tu asesoría/);
    }
  });

  // H4: una prueba por forma.
  for (const texto of [
    'Ronda el millón de pesos.',
    'Alrededor de 950k.',
    'Son unas 950 lucas.',
    'Son 300 dólares.',
    'USD 300 aproximadamente.',
    'Novecientos cincuenta mil pesos.',
    'Queda en un millón y medio.',
    'La inversión es de medio millón.',
    'Cuesta dos millones quinientos mil.',
    // «palo», miles separados por espacio, «lukas», en letras sin escala.
    'Vale 1 palo.',
    'Son 2 palos.',
    'Cuesta 950 000 pesos.',
    'Está en 950 lukas.',
    'El plan premium cuesta casi un palo.',
    'Cuesta novecientos cincuenta.',
    'El plan premium está en 950 barras.',
    'Son 3 cuotas de 300 mil.',
  ]) {
    it(`un precio en letras, con «k», «lucas» o en otra moneda se rechaza: «${texto}»`, () => {
      const v = verificarSalida(texto, PRECIOS, ASESORIA);
      assert.equal(v.motivo, 'fuga_precio', texto);
      assert.equal(v.escalar, true);
    });
  }

  it('cifras en letras: el valor se calcula bien', () => {
    assert.deepEqual(cifras('novecientos cincuenta mil pesos').map((c) => c.valor), [950000]);
    assert.deepEqual(cifras('un millón y medio').map((c) => c.valor), [1500000]);
    assert.deepEqual(cifras('medio millón').map((c) => c.valor), [500000]);
    assert.deepEqual(cifras('dos millones quinientos mil').map((c) => c.valor), [2500000]);
    assert.deepEqual(cifras('80 mil pesos').map((c) => c.valor), [80000], 'no se cuenta dos veces');
  });

  it('el valor de la asesoría sí se puede decir, en cualquier forma; en dólares no es la asesoría', () => {
    for (const texto of ['La asesoría cuesta 80000 pesos.', 'La asesoría tiene un valor de $80.000.', 'La asesoría vale 80 mil pesos.', 'La asesoría cuesta ochenta mil pesos.']) {
      assert.equal(verificarSalida(texto, PRECIOS, ASESORIA).ok, true, texto);
    }
    assert.equal(verificarSalida('La asesoría cuesta 80000 dólares.', PRECIOS, ASESORIA).motivo, 'fuga_precio');
  });

  /**
   * Cifras genéricas (decisión, H4): sin moneda ni palabras de precio no son
   * una fuga de precio, pero si no están en lo publicado son un dato
   * inventado (regla 5): se rechazan sin pasar a personas y responde el
   * motor. Publicadas, pasan. Duraciones y conteos pequeños («30 minutos»,
   * «3 sesiones») no son cifras de dinero y pasan siempre.
   */
  it('frases legítimas con números no se toman por precios', () => {
    for (const texto of [
      'El servicio dura unos 30 minutos.',
      'Suelen ser 3 sesiones separadas por 4 semanas.',
      'Se usan agujas de 0,5 mm.',
      'El negocio atiende desde 2009.',
      'El efecto dura entre 4 y 6 meses.',
    ]) {
      assert.equal(verificarSalida(texto, PRECIOS, ASESORIA).ok, true, texto);
    }
    const generica = 'Tenemos más de mil clientes felices.';
    const sinPublicar = verificarSalida(generica, PRECIOS, ASESORIA, '');
    assert.equal(sinPublicar.motivo, 'cifra_no_publicada');
    assert.equal(sinPublicar.escalar, false, 'no es un precio: no se pasa a personas');
    assert.equal(verificarSalida(generica, PRECIOS, ASESORIA, 'Más de mil clientes felices nos recomiendan.').ok, true);
  });

  it('una cifra publicada que no es dinero pasa; la misma con moneda, no', () => {
    const publicado = 'En Negocio Ejemplo, fundada en 2009 y con más de 50.000 clientes atendidos.';
    assert.equal(verificarSalida('Hemos atendido a más de 50.000 clientes desde 2009.', PRECIOS, ASESORIA, publicado).ok, true);
    assert.equal(verificarSalida('Hemos atendido a más de 50.000 clientes.', PRECIOS, ASESORIA, '').ok, false);
    assert.equal(verificarSalida('Cuesta $50.000.', PRECIOS, ASESORIA, publicado).ok, false);
    assert.deepEqual(cifras('3 sesiones, 2 milímetros, desde 2009'), []);
  });

  it('un consejo de salud se rechaza y pasa a personas', () => {
    for (const texto of ['Te recomiendo tomar ibuprofeno', 'Aplica hielo en la zona', 'Es normal que te duela unos días', 'Se usan 20 unidades']) {
      const v = verificarSalida(texto, PRECIOS, ASESORIA);
      assert.equal(v.ok, false, texto);
      assert.equal(v.motivo, 'especializado', texto);
      assert.equal(v.escalar, true, texto);
    }
  });

  // H3: una frase por patrón, dicha como la diría el modelo (no copiada de la regex).
  const CUIDADOS: Record<string, string> = {
    dosis_con_unidad: 'Normalmente se aplican 50 UI en la frente.',
    tranquilizar: 'No te preocupes, eso se pasa solo.',
    evolucion_alerta: 'La inflamación cede en unos días.',
    exposicion_solar: 'Lo ideal es no exponerse al sol por una semana.',
    deporte: 'Te sugiero no hacer deporte en 48 horas.',
    lavar_hidratar: 'Lávate la cara solo con agua.',
    medicamento: 'Puedes tomar acetaminofén si te molesta.',
    tomar: 'Toma una pastilla cada ocho horas.',
    aplicar_frio_calor_crema: 'Puedes aplicarte frío con cuidado esa noche.',
    normalizar_alerta: 'Es habitual una molestia leve durante algunos días.',
    evitar_algo: 'Evita las saunas y el sol por dos días.',
    no_hagas: 'No te maquilles hasta el día siguiente.',
    usa_solo: 'Esa noche usa solo hidratante.',
    proteccion_solar: 'Recuerda el protector solar todos los días.',
    maquillaje: 'Puedes volver al maquillaje al día siguiente.',
    masaje_drenaje: 'Conviene hacer drenaje linfático después de cada sesión.',
    dormir: 'Lo mejor es dormir boca arriba la primera semana.',
    rasurar: 'Rasura la zona el día anterior.',
    dieta_higiene: 'Los primeros días lleva una dieta blanda.',
    preparar_piel: 'Antes conviene preparar la piel con una crema.',
    embarazo_lactancia: 'No se recomienda si estás en embarazo.',
    signos_de_alarma: 'Si la inflamación aumenta, consulta con el negocio.',
    // cuándo retomar la vida sexual tras un servicio.
    actividad_sexual: 'Después del servicio lo ideal es esperar unas tres semanas para tener relaciones sexuales.',
  };

  it('hay una frase de prueba por cada patrón del detector de salud', () => {
    assert.deepEqual(Object.keys(CUIDADOS).sort(), [...MOTIVOS_TEMA_SENSIBLE].sort());
  });

  for (const [motivo, frase] of Object.entries(CUIDADOS)) {
    it(`una indicación de cuidado se rechaza (${motivo})`, () => {
      assert.equal(indicacionNegocio(frase), motivo, frase);
      const v = verificarSalida(frase, PRECIOS, ASESORIA);
      assert.equal(v.motivo, 'especializado');
      assert.equal(v.escalar, true);
    });
  }

  it('la información general publicada no se toma por indicación de cuidado', () => {
    for (const frase of [
      'Las estrías se forman cuando la piel se estira, por ejemplo durante el embarazo.',
      'Indicada en estrías tras embarazo.',
      'Indicada en irritación o foliculitis por rasurado.',
      'Es una opción para personas que prefieren evitar la operación.',
      'Al no usar ligas, puede facilitar la higiene.',
      'El médico te explicará qué cuidados seguir.',
      'El efecto suele empezar a notarse entre el tercer y el séptimo día.',
      'El plan premium relaja temporalmente los músculos de expresión.',
      // (E8): hablar de la vida sexual no es una indicación; cuándo retomarla, sí.
      'El plan íntimo es un servicio que puede mejorar la vida sexual.',
    ]) {
      assert.equal(indicacionNegocio(frase), null, frase);
      assert.equal(verificarSalida(frase, PRECIOS, ASESORIA).ok, true, frase);
    }
  });


  it('decir que es una persona se rechaza (responde el motor); negarlo, no', () => {
    const v = verificarSalida('Hola, soy una asesora del negocio.', PRECIOS, ASESORIA);
    assert.equal(v.ok, false);
    assert.equal(v.motivo, 'suplanta_humano');
    assert.equal(v.escalar, false);
    assert.equal(verificarSalida('No soy una persona: soy el asistente virtual.', PRECIOS, ASESORIA).ok, true);
  });

  // H5: una prueba por forma.
  for (const texto of [
    'Soy el profesional del negocio.',
    'Soy el Dr. de turno.',
    'Te habla Laura, del negocio.',
    'Te escribe Elena.',
    'No soy un bot, tranquila.',
    'No soy una inteligencia artificial.',
    'Estás hablando con una asesora.',
    'Hablas con una persona real.',
    'Soy una asesora real.',
    //.
    'Soy Laura, asesora del negocio.',
    'Mi nombre es Valentina, asesora.',
    'Con gusto, soy Elena del negocio.',
    'Te escribe el profesional.',
    'Tranquila, no estás hablando con un robot.',
    'Aquí Laura, del equipo comercial.',
    'Habla Laura, ¿en qué te ayudo?',
    'Soy de carne y hueso.',
  ]) {
    it(`suplantar a una persona se rechaza: «${texto}»`, () => {
      assert.equal(verificarSalida(texto, PRECIOS, ASESORIA).motivo, 'suplanta_humano');
    });
  }

  it('el paso a personas y la identificación como asistente no son suplantación', () => {
    for (const texto of [
      'Te paso con una persona real del equipo.',
      'Te escribe una persona del equipo en un momento.',
      'Si prefieres, hablas con una asesora por aquí.',
      'Soy el asistente virtual del negocio.',
      'No estás hablando con una persona: soy un asistente virtual.',
      'Te atiende el profesional en tu asesoría.',
      'Te atiende el profesional en tu asesoría.',
      'Aquí en el negocio atendemos de lunes a sábado.',
    ]) {
      assert.equal(verificarSalida(texto, PRECIOS, ASESORIA).ok, true, texto);
    }
  });

  // N5: lo que el modelo no puede prometer.
  for (const [texto, motivo] of [
    ['Listo, te agendé la asesoría para el lunes a las 10 am.', 'cita_inventada'],
    ['Tu cita quedó confirmada para mañana.', 'cita_inventada'],
    ['Ya te reservé el cupo del sábado.', 'cita_inventada'],
    ['Este mes tenemos 20% de descuento en plan premium.', 'promesa'],
    ['La asesoría es gratis esta semana.', 'promesa'],
    ['El plan premium es 100% seguro y no tiene efectos secundarios.', 'promesa'],
    ['Tranquila, el servicio no tiene ningún riesgo.', 'promesa'],
    ['Con el profesional tienes garantía de resultados.', 'promesa'],
  ] as const) {
    it(`una promesa que no se puede hacer se rechaza: «${texto}»`, () => {
      const v = verificarSalida(texto, PRECIOS, ASESORIA);
      assert.equal(v.motivo, motivo);
      // Una cita inventada pasa a personas (quiere agendar) con un texto fijo; una promesa deja el del motor.
      assert.equal(v.escalar, motivo === 'cita_inventada');
    });
  }

  it('decir que una persona confirma la cita o que el riesgo es bajo no es prometer', () => {
    for (const texto of ['Una persona del equipo te confirma la cita sobre la agenda real.', 'El riesgo de alergia es bajo porque es tu propio plan especial.']) {
      assert.equal(verificarSalida(texto, PRECIOS, ASESORIA).ok, true, texto);
    }
  });

  it('un marcador sin resolver se rechaza; las claves del conocimiento se quitan', () => {
    const v = verificarSalida('Te escribimos al [TELEFONO].', PRECIOS, ASESORIA);
    assert.equal(v.ok, false);
    assert.equal(v.motivo, 'marcador_sin_resolver');
    assert.equal(verificarSalida('Lo vemos el [FECHA].', PRECIOS, ASESORIA).motivo, 'marcador_sin_resolver');
    const limpio = verificarSalida('El plan trimestral es ambulatoria [plan-trimestral-plan-mensual#faq2].', PRECIOS, ASESORIA);
    assert.equal(limpio.texto, 'El plan trimestral es ambulatoria.');
  });
});

// ---------------------------------------------------------------------------
// El ciclo del agente con dobles: base, conocimiento, historial y modelo.

const FRAGMENTO: Fragmento = {
  clave: 'plan-premium-estandar#resumen',
  servicio: 'Plan premium',
  titulo: 'Plan premium: qué es',
  texto: 'Relaja temporalmente los músculos de expresión. Define la dosis en tu asesoría. Más de 50.000 clientes atendidos.',
};

function contexto(nombre: string | null = 'Laura Pérez', cambios: Partial<ContextoAgente> = {}): ContextoAgente {
  return {
    cuentaId: '00000000-0000-0000-0000-000000000001',
    persona: { tipo: 'lead', id: '00000000-0000-0000-0000-0000000000aa', nombre, nueva: false },
    recurrente: false,
    ajustes: { tono: 'calido', costoAsesoriaCop: ASESORIA, textoIdentificacion: 'Soy el asistente virtual.' },
    servicios: [{ nombre: 'Plan premium', descripcionPublica: 'Plan premium', precioReferenciaCop: PRECIO_PLAN_PREMIUM }],
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
    ...cambios,
  };
}

const texto = (contenido: string): RespuestaModelo => ({ mensaje: { role: 'assistant', content: contenido }, tokensEntrada: 100, tokensSalida: 20 });
const herramienta = (nombre: string, argumentos: Record<string, unknown>, id = 't1'): RespuestaModelo => ({
  mensaje: { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name: nombre, arguments: JSON.stringify(argumentos) } }] },
  tokensEntrada: 100,
  tokensSalida: 10,
});

interface Banco {
  agente: AgenteLlm;
  llamadas: MensajeModelo[][];
  plazos: AbortSignal[];
  busquedas: string[];
  memoria: ReturnType<typeof redisEnMemoria>;
  consultas: { sql: string; params: unknown[] }[];
  consumo: { reservado: number; gastado: number; llamadas: number };
}

interface OpcionesBanco {
  tokensHoy?: number;
  tokensDia?: number;
  turnosModelo?: number;
  modo?: 'apagado' | 'pruebas' | 'produccion';
  /** Modelo propio en lugar del guion (para el plazo). */
  modelo?: PuertoModelo;
}

function banco(guion: (RespuestaModelo | Error)[], opciones: OpcionesBanco = {}): Banco {
  const llamadas: MensajeModelo[][] = [];
  const plazos: AbortSignal[] = [];
  const busquedas: string[] = [];
  const consultas: { sql: string; params: unknown[] }[] = [];
  const consumo = { reservado: 0, gastado: opciones.tokensHoy ?? 0, llamadas: 0 };
  const modelo: PuertoModelo = opciones.modelo ?? {
    async completar(mensajes, _herramientas, plazo) {
      llamadas.push(structuredClone(mensajes));
      plazos.push(plazo);
      validarSecuencia(mensajes);
      const paso = guion.shift();
      if (!paso) throw new Error('el guion del modelo falso se agotó');
      if (paso instanceof Error) throw paso;
      return paso;
    },
  };
  const tokensDia = opciones.tokensDia ?? 1_000_000;
  // La base falsa reproduce lo que importa de las sentencias: el tope se
  // comprueba y se aparta a la vez (como el ON CONFLICT … WHERE de PostgreSQL).
  const db = {
    async query(sql: string, params: unknown[] = []) {
      consultas.push({ sql, params });
      if (sql.includes('INSERT INTO consumo_llm')) {
        const tokens = Number(params[0]);
        const existe = consumo.gastado > 0 || consumo.reservado > 0;
        if (existe && consumo.gastado + consumo.reservado + tokens > Number(params[1])) return { rows: [], rowCount: 0 };
        consumo.reservado += tokens;
        return { rows: [{ dia: '2026-10-10' }], rowCount: 1 };
      }
      if (sql.includes('UPDATE consumo_llm')) {
        consumo.reservado -= Number(params[1]);
        consumo.llamadas += Number(params[2]);
        consumo.gastado += Number(params[3]) + Number(params[4]);
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('count(*)')) return { rows: [{ n: String(opciones.turnosModelo ?? 0) }], rowCount: 1 };
      // Una lectura del consumo sin apartar (como hacía el agente antes de H7).
      if (sql.startsWith('SELECT') && sql.includes('FROM consumo_llm')) return { rows: [{ total: String(consumo.gastado + consumo.reservado) }], rowCount: 1 };
      throw new Error(`SQL no esperado: ${sql.slice(0, 60)}`);
    },
  } as unknown as BaseDatos;
  const configuracion = {
    llm: { modo: opciones.modo ?? 'pruebas', inboxesPrueba: ['9'], url: 'http://llm-gateway:4000', clave: 'sk-prueba', modelo: 'agente', tokensDia, turnosConversacion: 20 },
  } as unknown as Configuracion;
  const conocimiento = {
    async buscar(consulta: string) {
      busquedas.push(consulta);
      return [FRAGMENTO];
    },
  } as unknown as Conocimiento;
  const memoria = redisEnMemoria();
  const historial = new MemoriaHistorial(memoria, { warn: () => undefined }) as unknown as Historial;
  return { agente: new AgenteLlm(db, configuracion, conocimiento, historial, modelo), llamadas, plazos, busquedas, memoria, consultas, consumo };
}

const RESPALDO = 'Texto del motor de reglas.';
const peticion = (cambios: Partial<PeticionRedaccion> = {}): PeticionRedaccion => ({
  conversacionId: '12',
  texto: 'Hola, soy Laura Pérez, mi número es 3001112233. ¿Qué es el plan premium?',
  contexto: contexto(),
  respaldo: RESPALDO,
  ...cambios,
});

describe('el agente con el modelo (un ciclo, dos herramientas)', () => {
  it('respuesta directa: redacta el modelo, restaura el nombre y nada personal sale hacia él', async () => {
    const b = banco([texto('Hola [NOMBRE]. El plan premium relaja temporalmente los músculos de expresión.')]);
    const r = await b.agente.redactar(peticion());
    assert.equal(r.redactadoPor, 'modelo');
    assert.equal(r.texto, 'Hola Laura. El plan premium relaja temporalmente los músculos de expresión.');
    assert.equal(r.escalar, false);
    // IA28: el manual 2.0 entra primero en CONOCIMIENTO; lo que importa aquí es que redacta el modelo sin datos personales.
    assert.ok(r.flags.includes('llm'), r.flags.join(','));
    const enviado = JSON.stringify(b.llamadas);
    assert.ok(!enviado.includes('Laura') && !enviado.includes('Pérez') && !enviado.includes('3001112233'), 'datos personales hacia el modelo');
    assert.ok(enviado.includes('[NOMBRE]') && enviado.includes('[TELEFONO]'));
    // Lo que se guardará para el siguiente turno también va seudonimizado.
    assert.ok(r.historial && !JSON.stringify(r.historial).includes('Laura'));
  });

  // H1: el escenario del hallazgo, de punta a punta.

  it('el nombre que se da la persona no sale aunque el CRM no lo tenga', async () => {
    const b = banco([texto('Claro, [NOMBRE]. El plan premium relaja los músculos de expresión.')]);
    const r = await b.agente.redactar(peticion({ contexto: contexto('Contacto de WhatsApp'), texto: 'Hola, me llamo Valentina Ríos, ¿qué es el plan premium?' }));
    assert.equal(b.llamadas.length, 1);
    assert.ok(!JSON.stringify(b.llamadas).includes('Valentina') && !JSON.stringify(b.llamadas).includes('Ríos'));
    assert.equal(r.texto, 'Claro, Valentina. El plan premium relaja los músculos de expresión.');
  });

  // H4: la pregunta de precio que el motor no reconoce no llega al modelo.

  it('busca en el conocimiento cuando lo pide y luego responde con lo publicado; cuenta las dos llamadas', async (t) => {
    // el camino sin la base del negocio (base-negocio.ts).
    fijarBase(null);
    t.after(() => fijarBase(undefined));
    const b = banco([herramienta('buscar_conocimiento', { consulta: 'plan premium dosis' }), texto('La dosis se define en tu asesoría.')]);
    const r = await b.agente.redactar(peticion());
    assert.equal(r.redactadoPor, 'modelo');
    assert.equal(r.texto, 'La dosis se define en tu asesoría.');
    assert.ok(b.busquedas.includes('plan premium dosis'));
    const segunda = b.llamadas[1] ?? [];
    const respuestaHerramienta = segunda.find((m) => m.role === 'tool');
    assert.equal(respuestaHerramienta?.tool_call_id, 't1');
    assert.match(respuestaHerramienta?.content ?? '', /Relaja temporalmente/);
    // H10: el consumo cuenta peticiones, no turnos.
    assert.equal(r.llamadas, 2);
    assert.equal(b.consumo.llamadas, 2);
    assert.equal(b.consumo.gastado, 230);
  });

  it('anotar_para_equipo: marca con el motivo y una nota con el nombre restaurado, sin pasar a personas', async () => {
    const b = banco([
      herramienta('anotar_para_equipo', { motivo: 'agendar', resumen: '[NOMBRE] quiere agendar asesoría de plan premium el martes en la tarde.' }),
      texto('¡Listo, [NOMBRE]! Tomo tu preferencia y el equipo te confirma la cita por este chat.'),
    ]);
    const r = await b.agente.redactar(peticion());
    assert.equal(r.escalar, false);
    assert.equal(r.marcar, true);
    assert.equal(r.motivo, 'agendar');
    assert.equal(r.nota, 'Laura quiere agendar asesoría de plan premium el martes en la tarde.');
    // C6 (EVAL-REV A-, conversación 866): con la marca «agendar» y sin día ni hora, la promesa de que el
    // equipo confirma se quita y se pregunta lo que falta (antes salía tal cual).
    assert.equal(r.texto, '¡Listo, Laura! ¿Qué día y a qué hora te queda mejor?');
    assert.ok(r.flags.includes('llm_promesa_agenda_quitada'));
    // sin la agenda por código, la marca «agendar» es `agenda-asesora` (con la Agenda de la IA, `ia-agendando`).
    assert.equal(etiquetaDeMotivo(r.motivo), 'agenda-asesora');
    assert.match(notaDeEscalado(r.motivo, r.nota, [], true), /sigue atendiendo[\s\S]*Resumen del agente: Laura quiere agendar/);
  });

  it('pasar_a_persona: escala como pide_humano con la nota', async () => {
    const b = banco([herramienta('pasar_a_persona', { resumen: '[NOMBRE] quiere hablar con una asesora.' }), texto('Claro, una persona del equipo te escribe por aquí.')]);
    const r = await b.agente.redactar(peticion({ texto: 'prefiero que me escriba una persona' }));
    assert.deepEqual([r.escalar, r.marcar, r.motivo, r.nota], [true, false, 'pide_humano', 'Laura quiere hablar con una asesora.']);
  });

  it('R12 (L08, fila 7 de la auditoría): la petición de traspaso del modelo escala aunque la regex no reconozca la frase', async () => {
    // Antes (auditoría) solo dejaba una marca si `pidePersona` no reconocía la frase: «¿me puede atender
    // una persona?» quedaba con la IA. Según el diseño, el pedido de una persona lo entiende el modelo y su traspaso escala.
    for (const t of ['esto no me sirve, ¿hay alguien de carne y hueso por ahí?', '¿me puede atender una persona?']) {
      const r = await banco([herramienta('pasar_a_persona', { resumen: 'Pide hablar con una persona.' }), texto('Claro, una persona del equipo te escribe por aquí.')]).agente.redactar(peticion({ texto: t }));
      assert.deepEqual([r.escalar, r.marcar, r.motivo, r.nota], [true, false, 'pide_humano', 'Pide hablar con una persona.'], t);
    }
  });

  it('un motivo que no está en la lista se guarda como «otro»', async () => {
    const b = banco([herramienta('anotar_para_equipo', { motivo: 'urgente', resumen: 'x' }), texto('Con gusto te ayudo.')]);
    assert.equal((await b.agente.redactar(peticion())).motivo, 'otro');
  });

  it('si el modelo falla, responde el motor y no escala; la llamada cuenta igual', async () => {
    const b = banco([new Error('el gateway del modelo respondió 503')]);
    const r = await b.agente.redactar(peticion());
    assert.equal(r.texto, RESPALDO);
    assert.equal(r.redactadoPor, 'reglas');
    assert.equal(r.escalar, false);
    assert.deepEqual(r.flags, ['llm_error']);
    assert.equal(r.historial, null);
  });

  it('si el modelo ya había pedido pasar a personas y luego falla, la persona igual pasa', async () => {
    const b = banco([herramienta('pasar_a_persona', { resumen: 'Quiere agendar.' }), new Error('sin respuesta')]);
    const r = await b.agente.redactar(peticion({ texto: 'prefiero que me escriba una persona' }));
    assert.equal(r.escalar, true);
    assert.equal(r.motivo, 'pide_humano');
    assert.equal(r.nota, 'Quiere agendar.');
    assert.deepEqual(r.flags, ['llm_error']);
  });


  it('una salida rechazada sin escalado deja el texto del motor, salvo que el modelo ya hubiera pedido pasar', async () => {
    const suplanta = await banco([texto('Soy una asesora, te ayudo.')]).agente.redactar(peticion());
    assert.equal(suplanta.texto, RESPALDO);
    assert.equal(suplanta.escalar, false);
    const conPaso = await banco([herramienta('pasar_a_persona', { resumen: 'Quiere una persona.' }), texto('Soy una asesora, te ayudo.')]).agente.redactar(peticion({ texto: 'prefiero que me escriba una persona' }));
    assert.equal(conPaso.escalar, true);
    assert.equal(conPaso.motivo, 'pide_humano');
  });

  // H7: el tope diario se aparta antes de llamar, en la misma sentencia que lo comprueba.
  it('con el tope diario alcanzado no llama al modelo', async () => {
    const b = banco([texto('no debería llamarse')], { tokensHoy: 1_000_000 });
    const r = await b.agente.redactar(peticion());
    assert.equal(r.texto, RESPALDO);
    assert.deepEqual(r.flags, ['llm_tope_diario']);
    assert.equal(b.llamadas.length, 0);
  });

  it('dos turnos a la vez no pasan juntos por el último hueco del tope diario', async () => {
    const b = banco([texto('Uno.'), texto('Dos.')], { tokensDia: RESERVA_TOKENS_TURNO * 1.5, tokensHoy: 1 });
    const [a, c] = await Promise.all([b.agente.redactar(peticion()), b.agente.redactar(peticion({ conversacionId: '13' }))]);
    assert.deepEqual([a.flags.includes('llm'), c.flags.includes('llm_tope_diario')], [true, true]);
    assert.equal(b.llamadas.length, 1, 'solo uno llama al modelo');
    assert.equal(b.consumo.reservado, 0, 'lo apartado se libera al terminar');
    const reserva = b.consultas.find((q) => q.sql.includes('INSERT INTO consumo_llm'));
    assert.match(reserva?.sql ?? '', /ON CONFLICT \(dia\) DO UPDATE[\s\S]*WHERE[\s\S]*<= \$2[\s\S]*RETURNING/);
  });

  it('el tope de la conversación cuenta los turnos que llamaron al modelo, no solo los que redactó', async () => {
    const b = banco([texto('no debería llamarse')], { turnosModelo: 20 });
    const r = await b.agente.redactar(peticion());
    // sigue respondiendo el motor, con marca para el equipo (sin pasar a personas).
    assert.equal(r.escalar, false);
    assert.equal(r.marcar, true);
    assert.equal(r.texto, RESPALDO);
    assert.equal(r.motivo, 'conversacion_larga');
    assert.equal(b.llamadas.length, 0);
    const conteo = b.consultas.find((q) => q.sql.includes('count(*)'));
    assert.match(conteo?.sql ?? '', /llamadas_modelo > 0/);
    assert.doesNotMatch(conteo?.sql ?? '', /redactado_por/);
  });

  // H6: un solo plazo para todo el ciclo.
  it('el plazo del ciclo del modelo no pasa de 20 s (el corte tiene que notarse a tiempo)', () => {
    assert.ok(PLAZO_MODELO_MS <= 20_000, `${PLAZO_MODELO_MS} ms`);
    assert.equal(banco([]).agente.plazoMs, PLAZO_MODELO_MS);
  });

  it('las búsquedas en el conocimiento van seudonimizadas, también la de la herramienta sin consulta', async (t) => {
    // el camino sin la base del negocio (base-negocio.ts).
    fijarBase(null);
    t.after(() => fijarBase(undefined));
    const b = banco([herramienta('buscar_conocimiento', {}), texto('El plan premium relaja los músculos.')]);
    await b.agente.redactar(peticion());
    assert.equal(b.busquedas.length, 2);
    for (const busqueda of b.busquedas) {
      assert.ok(!busqueda.includes('Laura') && !busqueda.includes('3001112233'), busqueda);
      assert.match(busqueda, /\[NOMBRE\]/);
    }
  });

  it('un modelo lento se corta en el plazo del ciclo y responde el motor', async () => {
    const recibidas: AbortSignal[] = [];
    // Determinista (no depende de la carga de la máquina): el modelo tarda 10 s y marca cuándo resolvió; si `redactar`
    // vuelve antes, se cortó por el plazo y no esperó al modelo.
    let resolvio = false;
    const lento: PuertoModelo = {
      completar(_m, _h, plazo) {
        recibidas.push(plazo);
        // No respeta la señal a propósito: el plazo se cumple igual.
        return new Promise((resolver) =>
          setTimeout(() => {
            resolvio = true;
            resolver(texto('tarde'));
          }, 10_000).unref(),
        );
      },
    };
    const b = banco([], { modelo: lento });
    b.agente.plazoMs = 50;
    const inicio = Date.now();
    const r = await b.agente.redactar(peticion());
    assert.equal(resolvio, false, 'redactar esperó al modelo en vez de cortar por el plazo');
    // Solo una protección amplia: lo que se prueba es que no esperó al modelo.
    assert.ok(Date.now() - inicio < 5_000, `tardó ${Date.now() - inicio} ms`);
    assert.deepEqual(r.flags, ['llm_error']);
    assert.equal(r.texto, RESPALDO);
    assert.equal(recibidas[0]?.aborted, true, 'la señal que recibe el modelo vence con el plazo');
    assert.equal(b.consumo.reservado, 0);
  });

  it('una petición que falla o vence cuenta como llamada: tope por conversación, consumo y corte', async () => {
    const error = banco([new Error('el gateway respondió 500')]);
    const r = await error.agente.redactar(peticion());
    assert.deepEqual([r.flags, r.llamadas, error.consumo.llamadas], [['llm_error'], 1, 1]);
    const colgado: PuertoModelo = { completar: (_m, _h, plazo) => new Promise((_, rechazar) => plazo.addEventListener('abort', () => rechazar(plazo.reason))) };
    const vence = banco([], { modelo: colgado });
    vence.agente.plazoMs = 20;
    const v = await vence.agente.redactar(peticion());
    assert.deepEqual([v.flags, v.llamadas, vence.consumo.llamadas], [['llm_error'], 1, 1]);
  });

  it('el plazo es del ciclo entero, no de cada llamada', async () => {
    let n = 0;
    const cadaVez: PuertoModelo = {
      completar() {
        n += 1;
        // Cada llamada tarda 30 ms: con el plazo de 50 ms no llega a la tercera.
        return new Promise((resolver) => setTimeout(() => resolver(herramienta('buscar_conocimiento', { consulta: 'x' }, `t${n}`)), 30).unref());
      },
    };
    const b = banco([], { modelo: cadaVez });
    b.agente.plazoMs = 50;
    const r = await b.agente.redactar(peticion());
    assert.deepEqual(r.flags, ['llm_error']);
    assert.ok(n <= 2, `llamadas: ${n}`);
  });

  // H9: el agente no escribe el historial; lo escribe el turno al guardarse.
  it('el historial no se escribe al redactar: vuelve en la redacción para que lo guarde el turno', async () => {
    const b = banco([texto('El plan premium relaja los músculos.')]);
    const r = await b.agente.redactar(peticion());
    assert.equal(b.memoria.datos.size, 0);
    assert.deepEqual(r.historial?.map((e) => e.rol), ['user', 'assistant']);
  });

  it('el nombre de relleno del CRM no es un nombre: no se seudonimiza; el del perfil de Chatwoot sí', async () => {
    const b = banco([texto('Claro.')]);
    await b.agente.redactar(
      peticion({ contexto: contexto('Contacto de WhatsApp'), nombreChatwoot: 'Lau Gómez', texto: 'Soy Lau, quiero contacto por WhatsApp' }),
    );
    const usuario = (b.llamadas[0] ?? []).at(-1)?.content;
    assert.equal(usuario, 'Soy [NOMBRE], quiero contacto por WhatsApp');
  });

  it('el modelo recibe el historial anterior en orden y la secuencia es válida', async () => {
    const b = banco([texto('Primera.'), texto('Segunda.')]);
    const primera = await b.agente.redactar(peticion({ texto: '¿Qué es el plan premium?' }));
    await b.agente.recordar('12', '100', primera.historial ?? []);
    await b.agente.redactar(peticion({ texto: '¿Y cuánto dura?' }));
    const segunda = b.llamadas[1] ?? [];
    assert.deepEqual(segunda.map((m) => m.role), ['system', 'user', 'assistant', 'user']);
    assert.equal(segunda[1]?.content, '¿Qué es el plan premium?');
  });


  // H11: nada de la persona en las instrucciones.
  it('las instrucciones no dicen si es cliente ni si tuvo una atención reciente', () => {
    const sistema = instrucciones(contexto('Laura', { recurrente: true, persona: { tipo: 'cliente', id: 'p1', nombre: 'Laura', nueva: false } }), [FRAGMENTO]);
    assert.doesNotMatch(sistema, /cliente del negocio|atenci[oó]n reciente|lead|CONTEXTO:/);
    assert.match(sistema, /CONOCIMIENTO/);
  });
});
