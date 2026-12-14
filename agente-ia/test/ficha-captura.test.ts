/**
 * (conversaciones 5290 y 5304 de la línea del negocio; sin sus textos, con lo medido): el cliente escribió su
 * nombre completo en un mensaje suelto y después lo que quería; la ficha del lead quedó solo con el nombre del perfil, y en la
 * 5290 la IA la llamó «Expresiones». También: quien manda todos sus datos en un mensaje («formulario lleno»).
 *
 * Por el camino real del cerebro (CerebroHerramientas con un modelo de guion y un CRM con la forma del contrato). Todas
 * fallaban antes de: el nombre suelto no llegaba a la ficha si el modelo no llamaba registrar_datos, el formulario solo
 * dejaba nombre, documento y edad (ni fecha, ni correo, ni celular, ni ciudad, ni dirección), «Expresiones» pasaba como
 * nombre y como trato, y el servicio identificado no iba a la ficha. Datos inventados.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { capturarDatosEscritos, pidioElNombre, sinTratoDeServicio, tratoConPalabraDeServicio } from '../src/cerebro/captura-ficha';
import { camposDeLaFicha } from '../src/cerebro/ficha';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import type { MensajeModelo } from '../src/llm/cliente';
import { AHORA, conversacion, crmFalso, herramienta, resultadoDe, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const fin = (t: string, extra: Record<string, unknown> = {}) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'informacion', abuso: 'ninguno', ...extra }));
const HOY = '2026-11-12';

type Persona = { tipo: string; id: string };
type Pedido = { persona: Persona; campos: { campo: string; valor: string; fuente: string; chatwootConversacionId?: string; chatwootMensajeId?: string | null }[] };
/** El CRM con la ficha del módulo IA: guarda campo por campo y devuelve la ficha. */
function crmConFicha() {
  const campos: Record<string, { valor: string; fuente: string }> = {};
  const pedidos: Pedido[] = [];
  return Object.assign(crmFalso(), {
    pedidos,
    campos,
    async fichaIa(persona: Persona) {
      return { persona, campos, faltan: { apartar: [], traspaso: [] }, datosParaAgendarVersion: 1 };
    },
    async actualizarFichaIa(p: Pedido) {
      pedidos.push(p);
      for (const c of p.campos) campos[c.campo] = { valor: c.valor, fuente: c.fuente };
      return { persona: p.persona, campos, faltan: { apartar: [], traspaso: [] }, datosParaAgendarVersion: 1, rechazados: [] };
    },
  });
}
const escrito = (crm: ReturnType<typeof crmConFicha>, campo: string) => crm.pedidos.flatMap((p) => p.campos).filter((c) => c.campo === campo);
const todoLoQueVio = (m: MensajeModelo[]) => JSON.stringify(m);

describe('el nombre suelto llega a la ficha y es el trato (5290)', () => {
  it('«Laura Gómez» suelto y «líneas de expresión»: nombres y apellidos en la ficha sin registrar_datos, el modelo solo ve marcadores, y nunca «Expresiones»', async () => {
    const crm = crmConFicha();
    const conv = conversacion({ crm, seudonimiza: true });
    let vio = '';
    const { r } = await conv.turno(
      ['Laura Gómez', 'líneas de expresión', 'las de los ojos'],
      [
        (m) => {
          vio = todoLoQueVio(m);
          return fin('¡Hola, Expresiones! Para las líneas de los ojos el negocio usa plan premium; el profesional lo define en la asesoría.');
        },
        // La corrección suave: la llama por su nombre (el marcador).
        fin('¡Hola, [NOMBRE_1]! Para las líneas de los ojos el negocio usa plan premium; el profesional lo define en la asesoría.'),
      ],
      { mensajeId: '901' },
    );
    // La ficha: su nombre, de ella (fuente cliente), con el mensaje de origen; el nombre del perfil no se usa.
    assert.equal(escrito(crm, 'nombres')[0]?.valor, 'Laura');
    assert.equal(escrito(crm, 'apellidos')[0]?.valor, 'Gómez');
    assert.equal(escrito(crm, 'nombres')[0]?.fuente, 'cliente');
    assert.equal(escrito(crm, 'nombres')[0]?.chatwootMensajeId, '901');
    // Seudonimización: el modelo nunca vio el nombre real; sí que ya está registrado.
    assert.ok(!/Laura|Gómez/.test(vio), 'el nombre real llegó al modelo');
    assert.match(vio, /Ya registrados en su ficha: nombre, apellidos/);
    // El trato: su nombre, nunca la palabra del servicio.
    assert.match(r!.texto, /Laura/);
    assert.doesNotMatch(r!.texto, /Expresiones/);
    assert.ok(r!.flags.includes('ficha:captura'));
    // Lo que se recuerda para el turno siguiente lo tiene (no se lo vuelve a pedir).
    assert.equal(r!.datos?.nombres, 'Laura');
  });

  it('si el modelo insiste en «Expresiones», el código lo quita del trato', async () => {
    const conv = conversacion({ crm: crmConFicha(), seudonimiza: true });
    const { r } = await conv.turno('expresiones de la cara', [fin('¡Hola, Expresiones! Te cuento.'), fin('¡Hola, Expresiones! Te cuento.')]);
    assert.doesNotMatch(r!.texto, /Expresiones/);
    assert.match(r!.texto, /¡Hola!/);
    assert.match(r!.texto, /Te cuento\./);
  });

  it('registrar_datos no acepta una palabra del servicio como nombre', async () => {
    const crm = crmConFicha();
    const conv = conversacion({ crm, seudonimiza: true });
    const { modelo } = await conv.turno('quiero algo para las expresiones de la cara', [herramienta(['registrar_datos', { nombres: 'Expresiones' }]), fin('Cuéntame, ¿con quién tengo el gusto?')]);
    const r = resultadoDe(modelo.vistas, 'registrar_datos') as { rechazados?: { campo: string; motivo: string }[] };
    assert.match(String(r?.rechazados?.[0]?.motivo), /no su nombre/);
    assert.deepEqual(escrito(crm, 'nombres'), []);
  });
});

describe('el servicio identificado va a la ficha (5304)', () => {
});

describe('el «formulario lleno» (todos los datos en un mensaje)', () => {
  const FORMULARIO = 'Nombre: Ana María Quintero Lozada\nCédula: 52.987.123\nFecha de nacimiento: 12/03/1990\nCorreo: ana.quintero@ejemplo.test\nCelular: 300 123 4567\nCiudad: Medellín\nDirección: Calle 45 # 12-30 apto 301';

  it('con etiquetas: cada dato a su campo de la ficha, nada en claro hacia el modelo, y el aviso para confirmarlo sin pedirlo otra vez', async () => {
    const crm = crmConFicha();
    const conv = conversacion({ crm, seudonimiza: true });
    let vio = '';
    const { r } = await conv.turno(FORMULARIO, [
      (m) => {
        vio = todoLoQueVio(m);
        return fin('Gracias, [NOMBRE_1]. Recibí tus datos: nombre, documento, fecha de nacimiento, correo, celular, ciudad y dirección. ¿Qué te gustaría mejorar?');
      },
    ]);
    const valor = (k: string) => escrito(crm, k)[0]?.valor;
    assert.equal(valor('nombres'), 'Ana María');
    assert.equal(valor('apellidos'), 'Quintero Lozada');
    assert.equal(valor('tipoDocumento'), 'CC');
    assert.equal(valor('numeroDocumento'), '52987123');
    assert.equal(valor('fechaNacimiento'), '1990-03-12');
    assert.equal(valor('edad'), '36');
    assert.equal(valor('correo'), 'ana.quintero@ejemplo.test');
    assert.equal(valor('celular'), '3001234567');
    assert.equal(valor('ciudad'), 'Medellín');
    assert.equal(valor('direccion'), 'Calle 45 # 12-30 apto 301');
    assert.ok(crm.pedidos.every((p) => p.campos.every((c) => c.fuente === 'cliente')));
    for (const real of ['Ana', 'Quintero', '52.987.123', '52987123', 'ana.quintero@', '300 123 4567', '12/03/1990', 'Calle 45']) assert.ok(!vio.includes(real), `«${real}» llegó al modelo`);
    assert.match(vio, /Ya registrados en su ficha: nombre, apellidos, tipo de documento, número de documento, fecha de nacimiento, celular, correo, ciudad, dirección/);
    assert.match(vio, /Confírmale en una frase corta cuáles recibiste/);
    // Las etiquetas del formulario se leen: antes «Lozada⏎Cédula» salía como dos [NOMBRE_n] y el modelo no sabía qué dato era.
    assert.match(vio, /Cédula: \[DOC_1\]/);
    assert.match(vio, /Dirección: \[DIRECCION_1\]/);
    assert.ok(r!.flags.includes('ficha:captura_formulario'));
    assert.equal(r!.datos?.numeroDocumento, '52987123');
  });

  it('sin etiquetas, una línea por dato: lo mismo', async () => {
    const crm = crmConFicha();
    const conv = conversacion({ crm, seudonimiza: true });
    await conv.turno('Ana María Quintero Lozada\nCC 52987123\n12/03/1990\nana.quintero@ejemplo.test\n3001234567\nMedellín\nCalle 45 # 12-30', [fin('Gracias, [NOMBRE_1], ya tengo tus datos.')]);
    const campos = Object.fromEntries(crm.pedidos.flatMap((p) => p.campos).map((c) => [c.campo, c.valor]));
    assert.deepEqual(
      { ...campos },
      { nombres: 'Ana María', apellidos: 'Quintero Lozada', tipoDocumento: 'CC', numeroDocumento: '52987123', edad: '36', fechaNacimiento: '1990-03-12', celular: '3001234567', correo: 'ana.quintero@ejemplo.test', ciudad: 'Medellín', direccion: 'Calle 45 # 12-30' },
    );
  });

  it('no pisa lo que ya estaba: un nombre distinto al registrado no lo cambia el código (una corrección la registra el modelo)', async () => {
    const crm = crmConFicha();
    const conv = conversacion({ crm, seudonimiza: true });
    await conv.turno('Laura Gómez', [fin('Mucho gusto, [NOMBRE_1].')]);
    await conv.turno('Paula Rincón', [fin('¿Me confirmas tu nombre, por favor?')]);
    assert.deepEqual(escrito(crm, 'nombres').map((c) => c.valor), ['Laura']);
  });
});

describe('reglas puras', () => {
  it('el nombre: suelto con certeza, en frase, pedido; nunca una palabra del servicio, el negocio ni una condición', () => {
    const c = (m: string | string[], pidioNombre = false) => capturarDatosEscritos(Array.isArray(m) ? m : [m], { hoy: HOY, pidioNombre }).datos;
    assert.deepEqual(c('Laura Gómez'), { nombres: 'Laura', apellidos: 'Gómez' });
    assert.deepEqual(c('Marcela Rincón Prieto'), { nombres: 'Marcela', apellidos: 'Rincón Prieto' });
    assert.deepEqual(c('Hola soy Laura Gómez y quiero info del plan premium'), { nombres: 'Laura', apellidos: 'Gómez' });
    assert.deepEqual(c('Laura', true), { nombres: 'Laura' });
    assert.deepEqual(c('Rosa Gómez', true), { nombres: 'Rosa', apellidos: 'Gómez' });
    for (const no of ['expresiones de la cara', 'Expresiones', 'líneas de expresión', 'las de los ojos', 'Plan premium para frente y patas de gallina, Betacal', 'soy sorda', 'Negocio Ejemplo', 'Quiero asesoría con la Dra Isabel', 'Patas de Gallina']) {
      assert.deepEqual(c(no, true), {}, no);
    }
  });

  it('los datos de un tercero no son suyos: en tercera persona, o si antes habló de otra persona (lo lleva el modelo)', () => {
    assert.equal(capturarDatosEscritos(['ella se llama Rosa Elena Díaz Mora, cc 41234567, tiene 62 años'], { hoy: HOY }).omitida, 'otra_persona');
    const conAntes = capturarDatosEscritos(['Rosa Díaz, cc 41234567'], { hoy: HOY, anteriores: ['hola quiero una asesoría para mi mamá'] });
    assert.deepEqual([conAntes.omitida, conAntes.datos], ['otra_persona', {}]);
  });

  it('un nombre de tres palabras sin certeza no se separa a ciegas (lo confirma el modelo)', () => {
    assert.deepEqual(capturarDatosEscritos(['Zuleta Quintero Lozada'], { hoy: HOY, pidioNombre: true }).datos, {});
  });

  it('en prosa con comas', () => {
    const r = capturarDatosEscritos(['Ana Quintero, cc 52987123, nací el 12 de marzo de 1990, ana@ejemplo.test, 3001234567, Medellín'], { hoy: HOY });
    assert.deepEqual(r.datos, { nombres: 'Ana', apellidos: 'Quintero', tipoDocumento: 'CC', numeroDocumento: '52987123', fechaNacimiento: '1990-03-12', edad: 36, correo: 'ana@ejemplo.test', celular: '3001234567', ciudad: 'Medellín' });
    assert.equal(r.formulario, true);
  });

  it('un celular no es un documento; un valor en pesos tampoco', () => {
    assert.equal(capturarDatosEscritos(['cc 3001234567'], { hoy: HOY }).datos.numeroDocumento, undefined);
    assert.equal(capturarDatosEscritos(['Cédula: 300000'], { hoy: HOY }).datos.numeroDocumento, undefined);
  });

  it('¿le pidió el nombre?', () => {
    assert.ok(pidioElNombre('¿Con quién tengo el gusto y qué te gustaría mejorar?'));
    assert.ok(pidioElNombre('¿Me regalas tu nombre completo?'));
    assert.ok(!pidioElNombre('¿Qué te gustaría mejorar?'));
  });

  it('el trato con una palabra del servicio', () => {
    assert.equal(tratoConPalabraDeServicio('¡Hola, Expresiones! Te cuento'), 'Expresiones');
    assert.equal(tratoConPalabraDeServicio('Gracias, [NOMBRE_1]. Te cuento'), null);
    assert.equal(tratoConPalabraDeServicio('Hola, Laura!'), null);
    assert.equal(sinTratoDeServicio('Expresiones, te cuento que sí.'), 'Te cuento que sí.');
  });
});
