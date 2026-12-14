/**
 * con `AGENTE_CEREBRO_SEUDONIMIZA=encendido`, los nombres de persona salen hacia el modelo y el
 * revisor como [NOMBRE_n] (uno por palabra, estable en el turno); ella ve su nombre real y las herramientas reciben los
 * valores reales. La edad sigue en claro. Modelo falso; datos inventados.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { MaterialRevisor } from '../src/cerebro/cerebro';
import { AVISO_NOMBRES } from '../src/cerebro/cerebro';
import { formaDeNombre, NombresSeudonimos, respuestaANombre } from '../src/cerebro/seudonimiza';
import { nombreDePerfilLimpio, nombresPorContexto } from '../src/llm/seudonimizar';
import { nombreDePerfilFiable } from '../src/turnos/naturalidad';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { entradaDesdeMaterialDelCerebro } from '../src/revisor/cerebro';
import { prepararVista } from '../src/revisor/vista';
import { comprobaciones } from '../src/revisor/comprobaciones';
import type { MensajeModelo } from '../src/llm/cliente';
import { AHORA, CONTEXTO, conversacion, herramienta, resultadoDe, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const SIN_PRIMER = { primerMensaje: false };
const json = (x: Record<string, unknown>) => texto(JSON.stringify({ afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', ...x }));
const todo = (ms: readonly MensajeModelo[]) => ms.map((m) => `${m.content ?? ''}${JSON.stringify(m.tool_calls ?? '')}`).join('\n');
/** Lo que vio el modelo, sin el prefijo fijo del negocio (instrucciones, formato y HECHOS fijos). */
const variable = (ms: readonly MensajeModelo[]) => todo(ms.filter((m, i) => !(m.role === 'system' && i < 3)));

function con(...frases: string[]): NombresSeudonimos {
  const n = new NombresSeudonimos();
  for (const f of frases) n.descubrir(f);
  return n;
}

describe('qué se reconoce como nombre', () => {
  it('por su contexto: «me llamo», «a nombre de» a mitad de frase, «mi hija», «soy» con mayúscula', () => {
    assert.deepEqual(nombresPorContexto('hola, me llamo rosa maría pérez gómez y quiero plan premium'), ['rosa maría pérez gómez']);
    assert.deepEqual(nombresPorContexto('quiero la cita a nombre de Ana Lucía Torres para el sábado'), ['Ana Lucía Torres']);
    assert.deepEqual(nombresPorContexto('es para mi hija sofía de 15 años'), ['sofía']);
    // «soy» solo con mayúscula; dos «soy» en el mismo mensaje cuentan los dos.
    assert.deepEqual(nombresPorContexto('soy alta y soy Paz'), ['Paz']);
    assert.deepEqual(nombresPorContexto('soy nueva, soy de la ciudad del negocio'), []);
  });

  it('nombre solo de pila: «me llamo Luz» lo tapa, aunque «luz» sea palabra corriente', () => {
    const n = con('me llamo Luz');
    assert.deepEqual(n.mapa(), { '[NOMBRE_1]': 'Luz' });
    assert.equal(n.tapar('Luz, ¿la luz pulsada sirve para el bozo?'), '[NOMBRE_1], ¿la luz pulsada sirve para el bozo?');
  });

  it('junto a un dato suyo ya tapado o a su edad: dos palabras con mayúscula', () => {
    assert.deepEqual(con('Sara Milena Quintero López cc [DOC_1]').mapa(), { '[NOMBRE_1]': 'Sara', '[NOMBRE_2]': 'Milena', '[NOMBRE_3]': 'Quintero', '[NOMBRE_4]': 'López' });
    assert.deepEqual(con('Sara Quintero, 34 años').mapa(), { '[NOMBRE_1]': 'Sara', '[NOMBRE_2]': 'Quintero' });
    // Sin un dato al lado, las mayúsculas no bastan (marcas y productos).
    assert.equal(con('me interesa Juvederm Voluma').tamano, 0);
  });

  it('respuesta a «¿tu nombre?» en minúsculas; no lo que no es un nombre', () => {
    assert.deepEqual(respuestaANombre('rosa perez gomez, cc [DOC_1], 30 años'), ['rosa perez gomez']);
    assert.deepEqual(respuestaANombre('si claro, mas tarde te digo'), []);
    assert.deepEqual(respuestaANombre('servicio facial'), []);
    const n = new NombresSeudonimos();
    n.descubrir('valentina ríos', 'nombre');
    assert.deepEqual(n.mapa(), { '[NOMBRE_1]': 'Valentina', '[NOMBRE_2]': 'Ríos' });
    const sinPregunta = new NombresSeudonimos();
    sinPregunta.descubrir('valentina ríos', 'documento');
    assert.equal(sinPregunta.tamano, 0, 'sin habérselo pedido, no');
  });

  it('el cliente corrige su nombre: la variante de una letra y el nombre nuevo con «me llamo»', () => {
    const n = con('me llamo Rosa Pérez');
    n.descubrir('perdón, es Rossa, no Rosa');
    assert.equal(n.mapa()['[NOMBRE_3]'], 'Rossa');
    n.descubrir('mejor dicho, mi nombre es Ana');
    assert.equal(n.mapa()['[NOMBRE_4]'], 'Ana');
    assert.equal(n.tapar('es Rossa, no Rosa; Ana'), 'es [NOMBRE_3], no [NOMBRE_1]; [NOMBRE_4]');
  });

  it('un insulto o un apodo no es un dato personal: queda en claro (el modelo y el revisor lo juzgan)', () => {
    const n = con('me llamo zorra');
    assert.equal(n.tamano, 0);
  });
});

describe('cómo se tapa', () => {
  it('el mismo número para la misma palabra, sin importar mayúsculas ni tildes', () => {
    const n = new NombresSeudonimos();
    n.conocer('María José');
    n.conocer('Pérez Gómez');
    assert.equal(n.tapar('MARÍA josé perez GÓMEZ y maria'), '[NOMBRE_1] [NOMBRE_2] [NOMBRE_3] [NOMBRE_4] y [NOMBRE_1]');
  });

  it('apellidos compuestos y partículas: «De la Cruz», «Ana-María», «D’Angelo»', () => {
    const n = new NombresSeudonimos();
    n.conocer('Ana-María');
    n.conocer("De la Cruz D'Angelo");
    assert.equal(n.tapar("Ana-María de la Cruz D'Angelo"), '[NOMBRE_1]-[NOMBRE_2] de la [NOMBRE_3] [NOMBRE_4]');
    assert.equal(n.restaurar('[NOMBRE_1]-[NOMBRE_2] de la [NOMBRE_3] [NOMBRE_4]'), "Ana-María de la Cruz D'Angelo");
  });

  it('palabra común que es nombre («Rosa», «Paz», «Ángel», «Luz»): con mayúscula o junto a otra parte del nombre', () => {
    const n = new NombresSeudonimos();
    n.conocer('Rosa');
    n.conocer('Rico');
    n.conocer('Ángel');
    n.conocer('Paz');
    assert.equal(n.tapar('agua de rosa, un ángel, paz y amor'), 'agua de rosa, un ángel, paz y amor');
    assert.equal(n.tapar('rosa rico, cc [DOC_1]'), '[NOMBRE_1] [NOMBRE_2], cc [DOC_1]');
    assert.equal(n.tapar('Hola Ángel, ¿y Paz?'), 'Hola [NOMBRE_3], ¿y [NOMBRE_4]?');
    // Dentro del nombre de un servicio del catálogo, no: «Plan especial».
    assert.equal(n.tapar('quiero Plan especial en plan base'), 'quiero Plan especial en plan base');
  });

  it('el negocio no es el cliente: «Negocio Ejemplo» y «El profesional» quedan', () => {
    const n = new NombresSeudonimos();
    n.conocer('Elena Marcela Ruiz');
    assert.equal(n.tapar('Elena Ruiz quiere cita con el profesional en Negocio Ejemplo'), '[NOMBRE_1] [NOMBRE_3] quiere cita con el profesional en Negocio Ejemplo');
  });

  it('QA final (M4): del perfil, nada entre paréntesis o corchetes, ni emojis, ni palabras sueltas que no son de un nombre', () => {
    assert.equal(nombreDePerfilLimpio('Daniela Ruiz (QA final)'), 'Daniela Ruiz');
    assert.equal(nombreDePerfilLimpio('[trabajo] Laura 🌸 Gómez'), 'Laura Gómez');
    assert.equal(nombreDePerfilLimpio('Laura QA final'), 'Laura');
    assert.equal(nombreDePerfilLimpio('✨✨ (ensayo)'), '');
    const n = new NombresSeudonimos();
    n.conocer('Daniela Ruiz (QA final)', true);
    assert.deepEqual(n.mapa(), { '[NOMBRE_1]': 'Daniela', '[NOMBRE_2]': 'Ruiz' });
    // «al final» de su mensaje no es un nombre (antes salía «Al [NOMBRE_3]» y el modelo la saludó «Listo, Final»).
    assert.equal(n.tapar('Al final no me acompaña mi mamá'), 'Al final no me acompaña mi mamá');
    // Lo que ella misma dice de su nombre sigue igual (sin el perfil de por medio).
    const m = new NombresSeudonimos();
    m.conocer('Laura Final');
    assert.deepEqual(m.mapa(), { '[NOMBRE_1]': 'Laura', '[NOMBRE_2]': 'Final' });
    // El saludo por el perfil: lo de entre paréntesis no cuenta; con emojis, por prudencia, sin nombre (como antes).
    assert.equal(nombreDePerfilFiable('Daniela Ruiz (QA final)'), 'Daniela');
    assert.equal(nombreDePerfilFiable('(QA final)'), null);
    assert.equal(nombreDePerfilFiable('Yuli 🌹🌹'), null);
  });

  it('QA final (M4): en el cerebro, con el contacto «Daniela Ruiz (QA final)», «al final» llega en claro y no saluda «Final»', async () => {
    const c = conversacion({ seudonimiza: true });
    let vio = '';
    const t = await c.turno('Al final no me acompaña mi mamá, me acompaña mi abuela', [
      (mensajes) => {
        vio = variable(mensajes);
        return json({ texto: 'Listo 🌸 ¿Me cuentas el nombre de tu abuela?' });
      },
    ], { ...SIN_PRIMER, contexto: { ...CONTEXTO, persona: { ...CONTEXTO.persona, nombre: 'Daniela Ruiz (QA final)' } } });
    // Lo que vio el modelo (fuera del guion: un fallo dentro lo absorbe el turno).
    assert.match(vio, /Al final no me acompaña/);
    assert.doesNotMatch(vio, /\[NOMBRE_\d+\] no me acompaña/);
    assert.ok(t.r);
    assert.doesNotMatch(t.r.texto ?? '', /Final/);
  });

  it('los marcadores que ya están no se tocan ([DOC_1], [NOMBRE_2])', () => {
    const n = new NombresSeudonimos();
    n.conocer('Doc');
    n.conocer('Nombre');
    assert.equal(n.tapar('[DOC_1] y [NOMBRE_2]'), '[DOC_1] y [NOMBRE_2]');
  });

  it('de vuelta: la forma con que se registra y JSON bien escapado', () => {
    assert.equal(formaDeNombre('rosa'), 'Rosa');
    assert.equal(formaDeNombre('PÉREZ'), 'Pérez');
    assert.equal(formaDeNombre('McDonald'), 'McDonald');
    const n = new NombresSeudonimos();
    n.conocer('ana PÉREZ');
    assert.equal(n.restaurar('¡Listo, [NOMBRE_1]! [NOMBRE_9]'), '¡Listo, Ana! [NOMBRE_9]', 'uno que no conoce queda (la verificación lo rechaza)');
    assert.equal(n.restaurarEnJson('{"nombres":"[NOMBRE_1]","apellidos":"[NOMBRE_2]"}'), '{"nombres":"Ana","apellidos":"Pérez"}');
    const comilla = new NombresSeudonimos();
    comilla.conocer('Ana"x');
    assert.doesNotThrow(() => JSON.parse(comilla.restaurarEnJson('{"nombres":"[NOMBRE_1]"}')));
  });
});

describe('en el cerebro: el modelo no ve el nombre, ella sí, el CRM recibe el real', () => {
  it('agenda dando el nombre: ni el modelo ni el revisor lo ven; registro real; saludo real; el turno siguiente igual', async () => {
    const materiales: MaterialRevisor[] = [];
    const revisor = { async revisar(m: MaterialRevisor) { materiales.push(JSON.parse(JSON.stringify(m)) as MaterialRevisor); return { ok: true as const }; } };
    const c = conversacion({ seudonimiza: true, revisor });
    const t1 = await c.turno('hola, me llamo Rosa María Pérez Gómez, cc 1032456789, tengo 45', [
      (mensajes) => {
        const vio = variable(mensajes);
        assert.doesNotMatch(vio, /Rosa|María|Pérez|Gómez/i);
        assert.match(vio, /me llamo \[NOMBRE_1\] \[NOMBRE_2\] \[NOMBRE_3\] \[NOMBRE_4\], cc \[DOC_1\], tengo 45/);
        assert.ok(mensajes.some((m) => m.content === AVISO_NOMBRES), 'el aviso de cómo usar los nombres');
        return herramienta(['registrar_datos', { nombres: '[NOMBRE_1] [NOMBRE_2]', apellidos: '[NOMBRE_3] [NOMBRE_4]', tipoDocumento: 'CC', numeroDocumento: '[DOC_1]', edad: 45 }]);
      },
      (mensajes) => {
        // El resultado de la herramienta y el ESTADO tampoco lo llevan.
        assert.doesNotMatch(variable(mensajes), /Rosa|María|Pérez|Gómez/i);
        return json({ texto: '¡Gracias, [NOMBRE_1]! 🌸 ¿Para qué servicio sería la asesoría?' });
      },
    ], SIN_PRIMER);
    assert.ok(t1.r);
    assert.equal(t1.r.texto, '¡Gracias, Rosa! 🌸 ¿Para qué servicio sería la asesoría?');
    assert.equal(t1.r.datos?.nombres, 'Rosa María');
    assert.equal(t1.r.datos?.apellidos, 'Pérez Gómez');
    assert.equal(t1.r.datos?.numeroDocumento, '1032456789');
    const r = resultadoDe(t1.modelo.vistas, 'registrar_datos');
    assert.ok(r && (r['aceptados'] as string[]).includes('nombres'), JSON.stringify(r));
    // El revisor vio lo mismo que el agente.
    const mat = materiales.at(-1)!;
    assert.doesNotMatch(JSON.stringify(mat), /Rosa|María|Pérez|Gómez/i);
    assert.equal(mat.valores.nombres, '[NOMBRE_1] [NOMBRE_2]');
    assert.equal(mat.valores.edad, '45', 'la edad no se tapa');
    const v = prepararVista(entradaDesdeMaterialDelCerebro(mat));
    assert.ok(!comprobaciones(v).hallazgos.some((h) => h.codigo === 'dato_no_escrito'), 'el revisor ve el nombre como escrito por ella');

    // Turno siguiente: el historial (con el nombre real de la respuesta) y el ESTADO salen tapados con los mismos números.
    const t2 = await c.turno('plan premium porfa', [
      (mensajes) => {
        const vio = variable(mensajes);
        assert.doesNotMatch(vio, /Rosa|María|Pérez|Gómez/i);
        assert.match(vio, /¡Gracias, \[NOMBRE_1\]!/);
        assert.match(vio, /nombre \[NOMBRE_1\] \[NOMBRE_2\] \[NOMBRE_3\] \[NOMBRE_4\]/, 'el ESTADO');
        return json({ texto: 'Perfecto, [NOMBRE_1] 🌸' });
      },
    ], SIN_PRIMER);
    assert.equal(t2.r!.texto, 'Perfecto, Rosa 🌸');
  });

  it('el nombre que no se reconoce antes: el modelo lo registra en claro y desde ahí se tapa en todo', async () => {
    const c = conversacion({ seudonimiza: true });
    const t = await c.turno('Ximena, quiero agendar', [
      (mensajes) => {
        assert.match(variable(mensajes), /Ximena/, 'riesgo residual: sin contexto, la primera vez sale');
        return herramienta(['registrar_datos', { nombres: 'Ximena' }]);
      },
      (mensajes) => {
        assert.doesNotMatch(variable(mensajes), /Ximena/);
        return json({ texto: 'Listo, [NOMBRE_1] 🌸' });
      },
    ], SIN_PRIMER);
    assert.equal(t.r!.texto, 'Listo, Ximena 🌸');
    assert.equal(t.r!.datos?.nombres, 'Ximena');
  });

  it('la ficha del CRM: el nombre de la persona conocida tampoco sale', async () => {
    const c = conversacion({ seudonimiza: true });
    const contexto = { ...CONTEXTO, persona: { ...CONTEXTO.persona, tipo: 'cliente' as const, nombre: 'Gloria Estefanía Quiroga' } };
    const t = await c.turno('Gloria por acá, quiero una cita', [
      (mensajes) => {
        assert.doesNotMatch(variable(mensajes), /Gloria|Estefan|Quiroga/i);
        return json({ texto: 'Hola, [NOMBRE_1] 🌸' });
      },
    ], { ...SIN_PRIMER, contexto });
    assert.equal(t.r!.texto, 'Hola, Gloria 🌸');
  });

  it('sin la seudonimización, nada cambia (el nombre en claro, sin aviso)', async () => {
    const c = conversacion();
    const t = await c.turno('me llamo Rosa Pérez', [
      (mensajes) => {
        assert.ok(!mensajes.some((m) => m.content === AVISO_NOMBRES));
        return json({ texto: 'Hola 🌸' });
      },
    ], SIN_PRIMER);
    assert.ok(t.r);
  });

  // el prompt creció ~600 (ver el caso «hola» de cerebro-herramientas.test.ts); el tope sube lo justo, a 26.200.
  it('el tamaño de la petición: los marcadores y el aviso suman menos de 400 caracteres y no rompen el tope de 27.000', async () => {
    const mensaje = 'hola, me llamo Rosa María Pérez Gómez y quiero información de plan premium';
    const sin = await conversacion().turno(mensaje, [json({ texto: 'Hola 🌸' })], SIN_PRIMER);
    const con = await conversacion({ seudonimiza: true }).turno(mensaje, [json({ texto: 'Hola, [NOMBRE_1] 🌸' })], SIN_PRIMER);
    const [a, b] = [sin.r!.medidas.porLlamada[0]!, con.r!.medidas.porLlamada[0]!];
    assert.ok(b - a < 400, `sin ${a}, con ${b}`);
    // +300: añade al estado del turno si la persona ya es cliente según el CRM.
    // +400:: la regla fija de promociones no niega una promo que no le aplica y pide pasar a una persona.
    // +100: (los avisos de cómo atienden las asesoras) (la línea «Traspaso»: el traspaso es interno).
    // +500 (integracion-24nov, deshecho en la rama no-repetir-verde): cada rama cabía sola, juntas no: (la ficha que llena la IA: registrar_datos
    // cuenta lo ya capturado y el aviso corto) más (memoria de lo ya dicho) más (datos del negocio del
    // CRM). Medido al unir: 27.393. Rama no-repetir-verde: recortado sin quitar reglas (ver el caso «hola» de
    // cerebro-herramientas.test.ts); el tope vuelve a 27.000.
    assert.ok(b < 27_000, `con ${b}`);
  });

  it('R19 (batería 16): en minúsculas, un gerundio o un verbo tras «mi mamá» no es un nombre; un nombre sí', () => {
    assert.deepEqual(nombresPorContexto('ni con mi mama acompañandome me la harian?'), []);
    assert.deepEqual(nombresPorContexto('mi mamá viene conmigo'), []);
    assert.deepEqual(nombresPorContexto('mi mama esta trabajando'), []);
    assert.deepEqual(nombresPorContexto('mi mamá Rosa me acompaña'), ['Rosa']);
    assert.deepEqual(nombresPorContexto('mi papá armando'), ['armando']);
    assert.deepEqual(nombresPorContexto('mi hija camila'), ['camila']);
  });
});
