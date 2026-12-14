/**
 * fallo medido en producción (conversación 1532): un cliente que llegó por el formulario del
 * anuncio de Meta; la asesora pulsó «Llenar con IA» y no se llenó nada. El registro del agente decía «ningún campo; 714
 * tokens (626 de entrada, 88 de salida)»: el modelo devolvió todo `null` aunque el formulario traía los datos con sus
 * etiquetas («Full name:», «CC:», «Email:», «Date of birth:», «Street address:»), y la línea «Full name:» ni siquiera
 * llegaba al modelo (`PUEDE_LLEVAR_DATO` no conocía «name»).
 *
 * Corrección (código para la fontanería, modelo solo para el juicio): `datosDelFormularioMeta` lee el formulario por
 * código; el modelo solo rellena lo que siga en `null`, nunca pisa lo del código, y si falla o no hay hueco, sale lo del
 * código. Con el formulario completo no se llama al modelo (ni tokens ni datos en claro al proveedor).
 *
 * («el número que escribe en el chat la persona… solo el número»): el teléfono
 * del formulario («WhatsApp number:», «Teléfono:», «Celular:»…) ya no se descarta: da el celular por código, normalizado
 * (`3XXXXXXXXX`, sin +57), y su línea sigue sin salir al modelo. Es el único celular que el código toma por sí solo
 * (auditoría independiente, A2): otro número escrito en el chat lo elige el modelo.
 *
 * Todo sintético: nombres, documentos, correos y direcciones inventados ([EJEMPLO], .invalid). Ninguna prueba sale a la red.
 */
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { MensajeModelo, OpcionesModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import {
  datosDelFormularioMeta,
  ENCABEZADO_TEXTO,
  ErrorExtraccion,
  ExtractorDatos,
  lineasConDato,
  propuestaVacia,
  soloLoQueEscribio,
  VARIABLE_TOPE_EXTRACCION,
  type Propuestos,
} from '../src/llm/extraer-datos';
import type { MensajeHistorial } from '../src/turnos/historial-chatwoot';
import { basePGlite } from './apoyo';

const AHORA = Date.parse('2026-11-06T15:00:00Z');

function mensaje(id: number, tipo: number, texto: string, o: Partial<MensajeHistorial> = {}): MensajeHistorial {
  return { id, tipo, privado: false, texto, creadoEnMs: AHORA - 3_600_000 + id, remitenteTipo: tipo === 0 ? 'contact' : 'user', remitenteId: '7', estado: 'sent', adjuntos: [], ...o };
}
const entrante = (id: number, texto: string) => mensaje(id, 0, texto);
const saliente = (id: number, texto: string) => mensaje(id, 1, texto);

/** El formulario del anuncio de Meta con la forma del de la conversación 1532; los datos, inventados. */
const LINEAS_1532 = {
  servicio: 'Servicio de Interes?: Plan avanzado',
  costo: 'La asesoría tiene un costo de $300.000 COP, redimibles en tu servicio. El pago puede realizarse el día de tu cita: Agendar por Whatsapp',
  nombre: 'Full name: Laura Marcela Ejemplo Prueba',
  cc: 'CC: 1000000001',
  correo: 'Email: laura.ejemplo@ejemplo.invalid',
  whatsapp: 'WhatsApp number: +573009990000',
  nacimiento: 'Date of birth: 1990-03-14',
  direccion: 'Street address: Calle 10 # 20-30 Barrio Ejemplo',
};
const FORMULARIO_1532 = Object.values(LINEAS_1532).join('\n');
const sin = (...quitar: (keyof typeof LINEAS_1532)[]) =>
  Object.entries(LINEAS_1532)
    .filter(([k]) => !quitar.includes(k as keyof typeof LINEAS_1532))
    .map(([, v]) => v)
    .join('\n');

const LLENO_1532: Propuestos = {
  ...propuestaVacia(),
  nombres: 'Laura Marcela',
  primer_apellido: 'Ejemplo',
  segundo_apellido: 'Prueba',
  tipo_documento: 'CC',
  documento: '1000000001',
  fecha_nacimiento: '1990-03-14',
  // «WhatsApp number: +573009990000», normalizado (sin +57).
  celular: '3009990000',
  correo: 'laura.ejemplo@ejemplo.invalid',
  direccion: 'Calle 10 # 20-30 Barrio Ejemplo',
};

/** El de `calidad-q4.test.ts` (FORMULARIO): el saludo «Completé el formulario» y la fecha DD/MM/AAAA. */
const FORMULARIO_Q4 =
  'Hola! Completé el formulario y me gustaría obtener más información sobre el negocio.\n\nCC: 1000000000\n' +
  'Servicio de Interes?: Plan avanzado\nFull name: Cliente Ejemplo\nDate of birth: 01/01/1990\n' +
  'La asesoría tiene un costo de $300.000 COP, redimibles en tu servicio. El pago puede realizarse el día de tu cita: Agendar por Whatsapp\n' +
  'Email: ejemplo@ejemplo.invalid\nWhatsApp number: 573000000000';

/** Lo que devolvió el modelo en la 1532: todo `null`. */
const TODO_NULL = JSON.stringify(propuestaVacia());

function modeloFalso(contenido: string | (() => never), uso = { entrada: 626, salida: 88 }) {
  const pedidos: { mensajes: MensajeModelo[]; opciones: OpcionesModelo | undefined }[] = [];
  const modelo: PuertoModelo = {
    async completar(mensajes, _herramientas, _plazo, opciones): Promise<RespuestaModelo> {
      pedidos.push({ mensajes, opciones });
      if (typeof contenido === 'function') contenido();
      return { mensaje: { role: 'assistant', content: contenido as string }, tokensEntrada: uso.entrada, tokensSalida: uso.salida };
    },
  };
  return { modelo, pedidos };
}

type Base = Awaited<ReturnType<typeof basePGlite>>;
let base: Base;
before(async () => {
  base = await basePGlite();
});
after(async () => {
  await base.pg.close();
});
beforeEach(async () => {
  await base.db.query('DELETE FROM consumo_llm');
});

function montar(mensajes: MensajeHistorial[], contenido: string | (() => never) = TODO_NULL, entorno: Record<string, string> = {}) {
  const { modelo, pedidos } = modeloFalso(contenido);
  const chatwoot = { leerMensajes: async () => mensajes };
  const configuracion = { llm: { url: 'http://llm.invalid', clave: 'clave', modelo: 'agente', tokensDia: 2_000_000, turnosConversacion: 20 } };
  const extractor = new ExtractorDatos(chatwoot, base.db as never, configuracion as never, modelo);
  extractor.ahoraMs = () => AHORA;
  extractor.entorno = entorno;
  const registro: string[] = [];
  extractor.log = { log: (m: unknown) => void registro.push(String(m)), warn: (m: unknown) => void registro.push(String(m)) };
  /** Lo que salió al proveedor (el mensaje de usuario de cada petición). */
  const enviado = () => pedidos.map((p) => String(p.mensajes[1]?.content ?? '')).join('\n');
  return { extractor, pedidos, registro, enviado };
}

const consumo = async () =>
  ((await base.db.query('SELECT llamadas, tokens_entrada, tokens_salida, tokens_reservados FROM consumo_llm')).rows as Record<string, unknown>[]).map((f) => ({
    llamadas: Number(f['llamadas']),
    tokens_entrada: Number(f['tokens_entrada']),
    tokens_salida: Number(f['tokens_salida']),
    tokens_reservados: Number(f['tokens_reservados']),
  }));

//*****************************************************************//
//****  El fallo de la conversación 1532                         ****//
//*****************************************************************//

describe('Llenar con IA · el formulario del anuncio de Meta (fallo 1532)', () => {
  it('fallo 1532: el formulario completo con un modelo que devuelve todo null llena todo', async () => {
    const m = montar([entrante(1, FORMULARIO_1532), saliente(2, '¡Hola! Gracias por escribirnos [EJEMPLO]')], TODO_NULL);
    const r = await m.extractor.extraer('1532');
    assert.deepEqual(r.propuestos, LLENO_1532);
  });

  it('con el formulario completo no se llama al modelo: 0 llamadas, 0 tokens y nada sale al proveedor (protección de datos)', async () => {
    const m = montar([entrante(1, FORMULARIO_1532)]);
    const r = await m.extractor.extraer('1532');
    assert.deepEqual([r.llamadas, r.tokens], [0, 0]);
    assert.equal(m.pedidos.length, 0);
    assert.deepEqual(await consumo(), [], 'no aparta ni gasta tokens');
  });

  it('el del saludo «Completé el formulario» (fixture de calidad-q4): nombre de 2 palabras y fecha 01/01/1990', async () => {
    const m = montar([entrante(1, FORMULARIO_Q4)]);
    const r = await m.extractor.extraer('42');
    assert.deepEqual(r.propuestos, {
      ...propuestaVacia(),
      nombres: 'Cliente',
      primer_apellido: 'Ejemplo',
      tipo_documento: 'CC',
      documento: '1000000000',
      fecha_nacimiento: '1990-01-01',
      celular: '3000000000',
      correo: 'ejemplo@ejemplo.invalid',
    });
    // Falta la dirección y no hay ninguna otra línea con datos: no hay nada que preguntar al modelo.
    assert.equal(m.pedidos.length, 0);
  });

  it('con un campo abierto (sin dirección), el modelo se llama solo con lo que falta: lo que ya se tiene no sale', async () => {
    const m = montar([entrante(1, sin('direccion')), entrante(2, 'mi dirección es Carrera 7 # 8-9 [EJEMPLO]')], TODO_NULL);
    const r = await m.extractor.extraer('42');
    assert.equal(m.pedidos.length, 1);
    const enviado = m.enviado();
    // la línea sale, con la dirección seudonimizada.
    assert.ok(/mi dirección es \[DIRECCION_1\]/.test(enviado) && !enviado.includes('Carrera 7'), 'la línea que el código no resolvió sí sale (seudonimizada)');
    for (const ya of ['Laura', '1000000001', 'laura.ejemplo', '1990-03-14', '+573009990000', '300.000', 'Plan avanzado']) assert.ok(!enviado.includes(ya), `salió «${ya}»`);
    // El modelo devolvió todo null: queda lo del formulario.
    assert.deepEqual(r.propuestos, { ...LLENO_1532, direccion: null });
    assert.deepEqual([r.llamadas, r.tokens], [1, 714]);
  });

  it('el modelo rellena lo que el código dejó en null (la dirección escrita aparte)', async () => {
    const m = montar([entrante(1, sin('direccion')), entrante(2, 'mi dirección es Carrera 7 # 8-9 [EJEMPLO]')], JSON.stringify({ ...propuestaVacia(), direccion: 'Carrera 7 # 8-9' }));
    const r = await m.extractor.extraer('42');
    assert.deepEqual(r.propuestos, { ...LLENO_1532, direccion: 'Carrera 7 # 8-9' });
  });
});

//*****************************************************************//
//****  datosDelFormularioMeta: la lectura por código            ****//
//*****************************************************************//

describe('datosDelFormularioMeta · reconocer el formulario', () => {
  it('el de la 1532 y el de calidad-q4, enteros', () => {
    assert.deepEqual(datosDelFormularioMeta(FORMULARIO_1532), LLENO_1532);
    assert.equal(datosDelFormularioMeta(FORMULARIO_Q4).documento, '1000000000');
  });

  it('lo marca «Completé el formulario» (con o sin tilde) o al menos 3 etiquetas conocidas; con 2 y sin la frase, no', () => {
    assert.equal(datosDelFormularioMeta('Complete el formulario\nEmail: ana@ejemplo.invalid').correo, 'ana@ejemplo.invalid');
    assert.equal(datosDelFormularioMeta('Completé el formulario\nEmail: ana@ejemplo.invalid').correo, 'ana@ejemplo.invalid');
    assert.deepEqual(datosDelFormularioMeta('CC: 52123456\nEmail: ana@ejemplo.invalid'), propuestaVacia());
    assert.equal(datosDelFormularioMeta('CC: 52123456\nEmail: ana@ejemplo.invalid\nWhatsApp number: 573000000000').documento, '52123456');
  });

  it('un mensaje normal no es un formulario: todo null', () => {
    for (const t of ['Me llamo Laura Marcela Ejemplo Prueba', 'mi cédula es 1.000.000.001 y nací el 14 de marzo de 1990', 'correo laura.ejemplo@ejemplo.invalid', 'Hola, quiero una asesoría', '']) {
      assert.deepEqual(datosDelFormularioMeta(t), propuestaVacia(), t);
    }
  });

  it('las etiquetas, sin distinguir mayúsculas ni tildes; el WhatsApp da el celular (sin 57) y el servicio no se usa', () => {
    const r = datosDelFormularioMeta('FULL NAME: Ana Ejemplo\ncc: 52123456\nEMAIL: Ana@Ejemplo.invalid\nWhatsApp number: 573001112233\nServicio de Interés?: Plan avanzado');
    assert.deepEqual(r, { ...propuestaVacia(), nombres: 'Ana', primer_apellido: 'Ejemplo', tipo_documento: 'CC', documento: '52123456', celular: '3001112233', correo: 'Ana@Ejemplo.invalid' });
    assert.ok(!Object.values(r).includes('573001112233'), 'normalizado, sin el indicativo');
    assert.ok(!Object.values(r).includes('Plan avanzado'));
  });

  it('las etiquetas en español', () => {
    assert.deepEqual(
      datosDelFormularioMeta('Nombre completo: Ana María Ejemplo Prueba\nCédula de ciudadanía: 52.123.456\nCorreo electrónico: ana.ejemplo@ejemplo.invalid\nFecha de nacimiento: 14/03/1990\nDirección: Carrera 7 # 8-9'),
      {
        ...propuestaVacia(),
        nombres: 'Ana María',
        primer_apellido: 'Ejemplo',
        segundo_apellido: 'Prueba',
        tipo_documento: 'CC',
        documento: '52123456',
        fecha_nacimiento: '1990-03-14',
        correo: 'ana.ejemplo@ejemplo.invalid',
        direccion: 'Carrera 7 # 8-9',
      },
    );
    const cedula = datosDelFormularioMeta('Nombre: Ana Ejemplo\nCédula: 52123456\nCorreo: ana@ejemplo.invalid');
    assert.deepEqual([cedula.tipo_documento, cedula.documento, cedula.nombres], ['CC', '52123456', 'Ana']);
    for (const etiqueta of ['Documento', 'Número de documento']) {
      const r = datosDelFormularioMeta(`Nombre: Ana Ejemplo\n${etiqueta}: 52123456\nCorreo: ana@ejemplo.invalid`);
      assert.deepEqual([r.tipo_documento, r.documento], [null, '52123456'], `${etiqueta}: sin tipo, solo el número`);
    }
  });
});

describe('datosDelFormularioMeta · el nombre (ante la duda, null)', () => {
  const nombre = (valor: string) => {
    const r = datosDelFormularioMeta(`Completé el formulario\nFull name: ${valor}`);
    return [r.nombres, r.primer_apellido, r.segundo_apellido];
  };

  it('4 palabras: 2 nombres + primer y segundo apellido; 2 palabras: nombre + primer apellido', () => {
    assert.deepEqual(nombre('Laura Marcela Ejemplo Prueba'), ['Laura Marcela', 'Ejemplo', 'Prueba']);
    assert.deepEqual(nombre('Laura Ejemplo'), ['Laura', 'Ejemplo', null]);
  });

  it('las partículas (de, del, la, las, los, y) van pegadas a la palabra siguiente', () => {
    assert.deepEqual(nombre('María de los Ángeles Ejemplo Prueba'), ['María de los Ángeles', 'Ejemplo', 'Prueba']);
    assert.deepEqual(nombre('Ana María de la Ejemplo Prueba'), ['Ana María', 'de la Ejemplo', 'Prueba']);
    assert.deepEqual(nombre('Juan del Ejemplo'), ['Juan', 'del Ejemplo', null]);
  });

  it('3 palabras, más de 4, una sola, una partícula al final o algo que no es solo letras: null por código', () => {
    for (const v of ['Ana Ejemplo Prueba', 'Ana María Ejemplo Prueba Otra', 'Ana', 'Ana Ejemplo de', 'Ana Ejemplo 2', 'Ana Ejemplo-Prueba', 'Ana Ejemplo de la Prueba']) {
      assert.deepEqual(nombre(v), [null, null, null], v);
    }
  });

  it('con los apellidos en otra etiqueta, «Nombre» no es el nombre completo: null por código', () => {
    const r = datosDelFormularioMeta('Nombre: Ana María\nApellidos: Ejemplo Prueba\nCédula: 52123456\nCorreo: ana@ejemplo.invalid');
    assert.deepEqual([r.nombres, r.primer_apellido, r.segundo_apellido, r.documento], [null, null, null, '52123456']);
    const ingles = datosDelFormularioMeta('Completé el formulario\nFull name: Ana Ejemplo\nLast name: Prueba');
    assert.equal(ingles.nombres, null);
  });

  it('el nombre de 3 palabras lo decide el modelo: su línea sí le llega', async () => {
    const texto = 'Completé el formulario\nFull name: Ana Ejemplo Prueba\nCC: 52123456\nEmail: ana@ejemplo.invalid\nDate of birth: 1990-03-14\nStreet address: Carrera 7 # 8-9';
    const m = montar([entrante(1, texto)], JSON.stringify({ ...propuestaVacia(), nombres: 'Ana', primer_apellido: 'Ejemplo', segundo_apellido: 'Prueba', documento: '99999999' }));
    const r = await m.extractor.extraer('42');
    assert.equal(m.pedidos.length, 1);
    assert.ok(m.enviado().includes('Full name: [NOMBRE_1] [NOMBRE_2] [NOMBRE_3]'), m.enviado());
    assert.ok(!m.enviado().includes('52123456'), 'lo que el código ya tiene no sale');
    assert.deepEqual([r.propuestos.nombres, r.propuestos.primer_apellido, r.propuestos.segundo_apellido], ['Ana', 'Ejemplo', 'Prueba']);
    assert.equal(r.propuestos.documento, '52123456', 'y no pisa el documento del código');
  });

  it('PUEDE_LLEVAR_DATO conoce las etiquetas del formulario: «Full name:» y compañía llegan al modelo', () => {
    for (const l of ['Full name: Ana Ejemplo Prueba', 'Street address: Carrera siete', 'Date of birth: catorce de marzo', 'Nombre completo: Ana Ejemplo Prueba', 'Address: Barrio Ejemplo']) {
      assert.equal(lineasConDato(l), l, l);
    }
  });
});

describe('datosDelFormularioMeta · la fecha de nacimiento', () => {
  const fecha = (valor: string) => datosDelFormularioMeta(`Completé el formulario\nDate of birth: ${valor}`).fecha_nacimiento;

  it('AAAA-MM-DD; DD/MM/AAAA o MM/DD/AAAA solo si uno de los dos pasa de 12 (o son iguales)', () => {
    assert.equal(fecha('1990-03-14'), '1990-03-14');
    assert.equal(fecha('14/03/1990'), '1990-03-14');
    assert.equal(fecha('03/14/1990'), '1990-03-14');
    assert.equal(fecha('14-03-1990'), '1990-03-14');
    assert.equal(fecha('01/01/1990'), '1990-01-01', 'el mismo día y mes: una sola lectura');
  });

  it('ambigua (los dos ≤ 12 y distintos), irreal, de dos cifras o en otra forma: null', () => {
    for (const v of ['03/04/1990', '04/03/1990', '31/02/1990', '1990-02-30', '1990-13-01', '14/03/90', '14 de marzo de 1990', '1990/03/14', '32/01/1990']) {
      assert.equal(fecha(v), null, v);
    }
  });

  it('el verificador acepta MM/DD/AAAA cuando no es ambigua (y sigue sin aceptar el día y el mes cruzados)', () => {
    const verificada = (valor: string, texto: string) => soloLoQueEscribio({ ...propuestaVacia(), fecha_nacimiento: valor }, texto).fecha_nacimiento;
    assert.equal(verificada('1990-03-14', 'Date of birth: 03/14/1990'), '1990-03-14');
    assert.equal(verificada('1990-04-03', 'Date of birth: 04/03/1990'), null, '04/03 es 4 de marzo, no 3 de abril');
    assert.equal(verificada('1990-03-04', 'Date of birth: 04/03/1990'), '1990-03-04');
  });

  it('por el extractor, la de MM/DD/AAAA llega al resultado', async () => {
    const m = montar([entrante(1, sin('nacimiento') + '\nDate of birth: 03/14/1990')]);
    assert.equal((await m.extractor.extraer('42')).propuestos.fecha_nacimiento, '1990-03-14');
  });
});

describe('datosDelFormularioMeta · documento y correo', () => {
  const doc = (valor: string) => {
    const r = datosDelFormularioMeta(`Completé el formulario\nCC: ${valor}`);
    return [r.tipo_documento, r.documento];
  };

  it('el documento, solo dígitos (6 a 10); por miles con puntos o espacios, también', () => {
    assert.deepEqual(doc('1000000001'), ['CC', '1000000001']);
    assert.deepEqual(doc('1.000.000.001'), ['CC', '1000000001']);
    assert.deepEqual(doc('52 123 456'), ['CC', '52123456']);
    for (const v of ['12345', '12345678901', 'no tengo', 'CE 1234567', '']) assert.deepEqual(doc(v), [null, null], v);
  });

  it('el correo, con forma de correo', () => {
    const correo = (valor: string) => datosDelFormularioMeta(`Completé el formulario\nEmail: ${valor}`).correo;
    assert.equal(correo('ana@ejemplo.invalid'), 'ana@ejemplo.invalid');
    assert.equal(correo('ana@ejemplo.invalid.'), 'ana@ejemplo.invalid');
    for (const v of ['ana', 'ana@', 'ana@ejemplo', 'ana ejemplo@ejemplo.invalid', 'n/a']) assert.equal(correo(v), null, v);
  });

  it('dos formularios que no coinciden: ese dato, null (los que coinciden, sí)', () => {
    const r = datosDelFormularioMeta(`${FORMULARIO_1532}\n\nCompleté el formulario\nCC: 52123456\nEmail: laura.ejemplo@ejemplo.invalid`);
    assert.deepEqual([r.tipo_documento, r.documento, r.correo], [null, null, 'laura.ejemplo@ejemplo.invalid']);
  });
});

//*****************************************************************//
//****  La fusión: el código primero, el modelo solo rellena      ****//
//*****************************************************************//

describe('Llenar con IA · el modelo no pisa lo del código', () => {
  it('un valor del código se queda aunque el modelo proponga otro escrito en sus mensajes', async () => {
    const m = montar(
      [entrante(1, sin('direccion')), entrante(2, 'mi otro correo es otra.ejemplo@ejemplo.invalid, me llamo Lina Otra Ejemplo, CC 52123456, dirección Carrera 7 # 8-9')],
      JSON.stringify({ ...propuestaVacia(), nombres: 'Lina', primer_apellido: 'Otra', segundo_apellido: 'Ejemplo', tipo_documento: 'CC', documento: '52123456', correo: 'otra.ejemplo@ejemplo.invalid', direccion: 'Carrera 7 # 8-9' }),
    );
    const r = await m.extractor.extraer('42');
    assert.equal(m.pedidos.length, 1);
    assert.deepEqual(r.propuestos, { ...LLENO_1532, direccion: 'Carrera 7 # 8-9' });
  });

  it('el nombre es una unidad: con 2 palabras del código, el modelo no añade un segundo apellido', async () => {
    const texto = sin('nombre', 'direccion') + '\nFull name: Laura Ejemplo';
    const m = montar([entrante(1, texto), entrante(2, 'soy Laura Ejemplo Prueba, vivo en Carrera 7 # 8-9')], JSON.stringify({ ...propuestaVacia(), segundo_apellido: 'Prueba', direccion: 'Carrera 7 # 8-9' }));
    const r = await m.extractor.extraer('42');
    assert.deepEqual([r.propuestos.nombres, r.propuestos.primer_apellido, r.propuestos.segundo_apellido, r.propuestos.direccion], ['Laura', 'Ejemplo', null, 'Carrera 7 # 8-9']);
  });
});

describe('Llenar con IA · sin el modelo, lo del código igual', () => {
  const ABIERTO = () => [entrante(1, sin('direccion')), entrante(2, 'mi dirección es Carrera 7 # 8-9 [EJEMPLO]')];

  it('el modelo caído: lo del formulario, sin error; la llamada se anota', async () => {
    const m = montar(ABIERTO(), () => {
      throw new Error('el gateway del modelo respondió 500: Laura 1000000001');
    });
    const r = await m.extractor.extraer('42');
    assert.deepEqual(r.propuestos, { ...LLENO_1532, direccion: null });
    assert.deepEqual([r.llamadas, r.tokens], [1, 0]);
    assert.deepEqual(await consumo(), [{ llamadas: 1, tokens_entrada: 0, tokens_salida: 0, tokens_reservados: 0 }]);
    assert.ok(!m.registro.join('\n').includes('Laura'));
  });

  it('el modelo devuelve algo que no es JSON: lo del formulario', async () => {
    const r = await montar(ABIERTO(), 'Claro, aquí tienes los datos').extractor.extraer('42');
    assert.deepEqual(r.propuestos, { ...LLENO_1532, direccion: null });
  });

  it('el tope propio de la extracción alcanzado: lo del formulario, sin llamar al modelo', async () => {
    const m = montar(ABIERTO(), TODO_NULL, { [VARIABLE_TOPE_EXTRACCION]: '1000' });
    await m.extractor.extraer('41'); // gasta 714 de 1.000: la siguiente reserva ya no cabe
    const r = await m.extractor.extraer('42');
    assert.equal(m.pedidos.length, 1);
    assert.deepEqual(r, { propuestos: { ...LLENO_1532, direccion: null }, llamadas: 0, tokens: 0, seudonimizado: true });
    assert.match(m.registro.join('\n'), /conversación 42: .*8 del formulario de Meta; sin el modelo \(tope_extraccion\); 0 tokens\./);
  });

  it('el tope diario de tokens alcanzado: lo del formulario, sin llamar al modelo y sin tocar el consumo', async () => {
    await base.db.query(`INSERT INTO consumo_llm (dia, tokens_entrada) VALUES ((now() AT TIME ZONE 'America/Bogota')::date, $1)`, [2_000_000]);
    const m = montar(ABIERTO());
    const r = await m.extractor.extraer('42');
    assert.equal(m.pedidos.length, 0);
    assert.deepEqual(r, { propuestos: { ...LLENO_1532, direccion: null }, llamadas: 0, tokens: 0, seudonimizado: true });
    assert.deepEqual(await consumo(), [{ llamadas: 0, tokens_entrada: 2_000_000, tokens_salida: 0, tokens_reservados: 0 }]);
  });

  it('una segunda vez enseguida vuelve a leer (sin límite) y da lo mismo del formulario', async () => {
    const m = montar(ABIERTO());
    const r1 = await m.extractor.extraer('42');
    const r2 = await m.extractor.extraer('42');
    assert.equal(m.pedidos.length, 2);
    assert.deepEqual(r2.propuestos, r1.propuestos);
  });

  it('sin formulario, el modelo caído sigue siendo un error (como hoy)', async () => {
    const m = montar([entrante(1, 'mi cédula es 52123456')], () => {
      throw new Error('500');
    });
    await assert.rejects(m.extractor.extraer('42'), (e: ErrorExtraccion) => e.motivo === 'modelo');
  });
});

//*****************************************************************//
//****  Un mensaje normal se comporta igual que antes            ****//
//*****************************************************************//

describe('Llenar con IA · sin formulario, igual que antes ', () => {
  const CONVERSACION = [
    entrante(1, 'Hola, quiero una asesoría'),
    saliente(2, 'Con gusto. ¿Me regalas tu nombre completo y tu cédula?'),
    entrante(3, 'Me llamo Laura Marcela Ejemplo Prueba'),
    entrante(4, 'mi cédula es 1.000.000.001 y nací el 14 de marzo de 1990'),
    entrante(5, 'correo laura.ejemplo@ejemplo.invalid'),
  ];
  const RESPUESTA = JSON.stringify({ ...propuestaVacia(), nombres: 'Laura Marcela', primer_apellido: 'Ejemplo', segundo_apellido: 'Prueba', tipo_documento: 'CC', documento: '1000000001', fecha_nacimiento: '1990-03-14', correo: 'laura.ejemplo@ejemplo.invalid' });

  it('el mismo texto al modelo, el mismo resultado y el mismo registro', async () => {
    const m = montar(CONVERSACION, RESPUESTA);
    const r = await m.extractor.extraer('42');
    // el encabezado es neutro («del o el cliente»); las líneas, las mismas.: seudonimizadas.
    assert.equal(m.enviado(), `${ENCABEZADO_TEXTO}\n- Me llamo [NOMBRE_1] [NOMBRE_2] [NOMBRE_3] [NOMBRE_4]\n- mi cédula es [DOC_1] y nací el [FECHA_1]\n- correo [CORREO_1]`);
    assert.deepEqual(r, { propuestos: { ...LLENO_1532, direccion: null, celular: null }, llamadas: 1, tokens: 714, seudonimizado: true });
    assert.deepEqual(m.registro, [
      'Extracción de datos de la conversación 42: nombres, primer_apellido, segundo_apellido, tipo_documento, documento, fecha_nacimiento, correo; 714 tokens (626 de entrada, 88 de salida).',
    ]);
  });

  it('y si el modelo devuelve todo null, todo null (no hay formulario que leer)', async () => {
    const r = await montar(CONVERSACION, TODO_NULL).extractor.extraer('42');
    assert.deepEqual(r.propuestos, propuestaVacia());
  });
});

//*****************************************************************//
//****  Seguridad: lo de antes va antes; el registro sin valores  ****//
//*****************************************************************//

describe('Llenar con IA · el formulario no salta la seguridad', () => {

  it('el registro dice cuántos campos salieron del formulario y nunca un valor', async () => {
    const m = montar([entrante(1, FORMULARIO_1532)]);
    await m.extractor.extraer('1532');
    const abierto = montar([entrante(1, sin('direccion')), entrante(2, 'mi dirección es Carrera 7 # 8-9 [EJEMPLO]')]);
    await abierto.extractor.extraer('43');
    assert.match(m.registro.join('\n'), /conversación 1532: nombres, primer_apellido, segundo_apellido, tipo_documento, documento, fecha_nacimiento, celular, correo, direccion; 9 del formulario de Meta; sin llamar al modelo; 0 tokens\./);
    assert.match(abierto.registro.join('\n'), /8 del formulario de Meta; 714 tokens \(626 de entrada, 88 de salida\)\./);
    const todo = [...m.registro, ...abierto.registro].join('\n');
    for (const v of ['Laura', 'Marcela', 'Ejemplo', 'Prueba', '1000000001', 'laura.ejemplo', '1990', 'Calle', 'Carrera', '573009990000', '3009990000', 'Plan avanzado']) {
      assert.ok(!todo.includes(v), `el registro lleva «${v}»`);
    }
  });
});

//*****************************************************************//
//**** (H2): el teléfono del formulario da el celular ****//
//*****************************************************************//

describe('datosDelFormularioMeta · el celular del teléfono del formulario', () => {
  const celular = (linea: string) => datosDelFormularioMeta(`Completé el formulario\n${linea}`).celular;

  it('«WhatsApp number:», «Phone number:», «Teléfono:», «Celular:», «Número de celular:», «Número de WhatsApp:»: el celular, normalizado', () => {
    for (const etiqueta of ['WhatsApp number', 'Phone number', 'Teléfono', 'Celular', 'Número de celular', 'Número de WhatsApp', 'WhatsApp']) {
      assert.equal(celular(`${etiqueta}: +57 300 999 0000`), '3009990000', etiqueta);
    }
    assert.equal(celular('WhatsApp number: 573009990000'), '3009990000', 'el 57 sin «+»');
    assert.equal(celular('WhatsApp number: 3009990000'), '3009990000');
    assert.equal(celular('Phone number: +1 305 555 0101'), '+13055550101', 'uno de otro país, con «+»');
  });

  it('un valor que no es un celular (un fijo, un usuario, corto, dos números): null', () => {
    for (const v of ['+57 601 2345678', 'usuario_ejemplo', '300123', '3009990000 3001112233', 'n/a', '']) assert.equal(celular(`WhatsApp number: ${v}`), null, v);
  });

  it('dos formularios con distinto WhatsApp: el celular, null (ante la duda, null)', () => {
    const r = datosDelFormularioMeta(`${FORMULARIO_1532}\n\nCompleté el formulario\nWhatsApp number: +573001112233`);
    assert.equal(r.celular, null);
  });

  it('por el extractor: el WhatsApp del formulario llega como celular por código, sin llamar al modelo y sin que su línea salga', async () => {
    const m = montar([entrante(1, sin('direccion')), entrante(2, 'mi dirección es Carrera 7 # 8-9 [EJEMPLO]')], TODO_NULL);
    const r = await m.extractor.extraer('42');
    assert.equal(r.propuestos.celular, '3009990000');
    assert.ok(!m.enviado().includes('3009990000') && !m.enviado().includes('WhatsApp'), 'la línea del teléfono no sale al proveedor');
    const completo = montar([entrante(1, FORMULARIO_1532)]);
    const c = await completo.extractor.extraer('1532');
    assert.equal(c.propuestos.celular, '3009990000');
    assert.equal(completo.pedidos.length, 0, 'formulario + celular resueltos: no se llama al modelo');
  });

  it('el formulario más otro celular escrito en el chat: se pregunta al modelo; si elige el del chat, ese (A2)', async () => {
    const mensajes = [entrante(1, FORMULARIO_1532), entrante(2, 'mejor escríbanme al 310 765 4321')];
    const elige = montar(mensajes, JSON.stringify({ ...propuestaVacia(), celular: '310 765 4321' }));
    const r = await elige.extractor.extraer('42');
    assert.equal(elige.pedidos.length, 1, 'con dos celulares distintos sí se pregunta');
    assert.equal(r.propuestos.celular, '3107654321');
    assert.deepEqual({ ...r.propuestos, celular: null }, { ...LLENO_1532, celular: null }, 'lo demás, del formulario');
    const noElige = await montar(mensajes, TODO_NULL).extractor.extraer('42');
    assert.equal(noElige.propuestos.celular, '3009990000', 'el modelo no eligió: queda el del formulario (el único que el código toma solo)');
    const inventa = await montar(mensajes, JSON.stringify({ ...propuestaVacia(), celular: '3209998877' })).extractor.extraer('42');
    assert.equal(inventa.propuestos.celular, '3009990000', 'uno que no es candidato no pisa el del formulario');
  });
});
