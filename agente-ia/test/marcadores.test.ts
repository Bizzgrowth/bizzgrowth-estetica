/**
 * R10: un solo esquema de marcadores en el turno, el historial y el revisor. El
 * nombre y la edad van en claro hacia el modelo (agente y revisor); el documento, el celular y el correo, como [DOC_n],
 * [TEL_n] y [CORREO_n], con el MISMO número en todas partes. Antes: [DOC_1] en el turno y [DOCUMENTO] en el historial;
 * [NOMBRE] y [EDAD] en el historial; en el revisor «[NOMBRE_1] [NOMBRE_1]», [EDAD] frente a [EDAD_1] y «para separar» →
 * «para [NOMBRE]» (el 45 % de sus rechazos). Modelo falso; datos sintéticos.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { MaterialRevisor } from '../src/cerebro/cerebro';
import { mapaDeIdentificadores } from '../src/cerebro/seudonimiza';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { entradaDesdeMaterialDelCerebro, revisorParaElCerebro } from '../src/revisor/cerebro';
import { prepararVista } from '../src/revisor/vista';
import { comprobaciones } from '../src/revisor/comprobaciones';
import type { MensajeModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { AHORA, conversacion, herramienta, texto } from './cerebro-herramientas-apoyo';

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
const MARCADOR_VIEJO = /\[(?:NOMBRE|DOCUMENTO|EDAD|TELEFONO|NOMBRE_\d+|APELLIDO_\d+|EDAD_\d+)\]/;

/** Un revisor que guarda el material (lo que ve) y aprueba. */
function revisorQueGuarda() {
  const materiales: MaterialRevisor[] = [];
  return { materiales, async revisar(m: MaterialRevisor) { materiales.push(JSON.parse(JSON.stringify(m)) as MaterialRevisor); return { ok: true as const }; } };
}

describe('R10 · F2: el mapa de identificadores con que empieza el turno', () => {
  it('el documento guardado es [DOC_1] (también si parece un celular) y lo anterior se numera en orden', () => {
    assert.deepEqual(mapaDeIdentificadores('1032456789', []), { '[DOC_1]': '1032456789' });
    assert.deepEqual(mapaDeIdentificadores('3001234567', []), { '[DOC_1]': '3001234567' });
    const m = mapaDeIdentificadores('52.987.123', ['mi cel 3001112233 y mi correo ana@correo.com', 'cc 52987123']);
    assert.deepEqual(m, { '[DOC_1]': '52987123', '[TEL_1]': '3001112233', '[CORREO_1]': 'ana@correo.com' });
    assert.deepEqual(mapaDeIdentificadores(null, []), {});
  });
});

// el nombre ya no va en claro: [NOMBRE_n] (uno por palabra) en el turno, el ESTADO y el revisor.
const SIN_NOMBRE_NUMERADO = /\[(?:NOMBRE|DOCUMENTO|EDAD|TELEFONO|APELLIDO_\d+|EDAD_\d+)\]/;
const MARIANA = '[NOMBRE_1] [NOMBRE_2] [NOMBRE_3]';

describe('R10 · F2: el agente ve la edad; el documento, el celular y el correo (y  el nombre), con el mismo marcador en todo', () => {
  it('turno, historial, ESTADO y turno siguiente: [DOC_1] siempre, la edad en claro y el nombre como [NOMBRE_n]', async () => {
    const revisor = revisorQueGuarda();
    const c = conversacion({ seudonimiza: true, revisor });
    const t1 = await c.turno('hola, soy Ana Torres Gil, cc 1032456789, tengo 45, mi cel 3001112233', [
      (mensajes) => {
        const vio = todo(mensajes);
        assert.ok(!/Ana|Torres/.test(vio));
        assert.match(vio, /soy \[NOMBRE_1\] \[NOMBRE_2\] \[NOMBRE_3\], cc/);
        assert.match(vio, /tengo 45/);
        assert.match(vio, /cc \[DOC_1\]/);
        assert.match(vio, /mi cel \[TEL_1\]/);
        assert.ok(!vio.includes('1032456789') && !vio.includes('3001112233'));
        return herramienta(['registrar_datos', { nombres: 'Ana', apellidos: 'Torres Gil', tipoDocumento: 'CC', numeroDocumento: '[DOC_1]', edad: 45 }]);
      },
      json({ texto: 'Gracias, Ana 🌸 ¿Para qué servicio sería la asesoría?' }),
    ], SIN_PRIMER);
    assert.ok(t1.r);
    assert.equal(t1.r.datos?.numeroDocumento, '1032456789');
    // El historial guarda [DOC_1] y [TEL_1], y la edad y el nombre en claro (el nombre se vuelve a tapar en cada petición).
    const ella = t1.r.historial[0]!.texto;
    assert.equal(ella, 'hola, soy Ana Torres Gil, cc [DOC_1], tengo 45, mi cel [TEL_1]');
    assert.doesNotMatch(c.historial.map((h) => h.texto).join('\n'), MARCADOR_VIEJO);
    // El revisor vio exactamente lo mismo que el agente y los valores con sus mismos marcadores.
    const mat = revisor.materiales.at(-1)!;
    assert.equal(mat.identificadores, 'cerebro');
    assert.deepEqual(mat.tramoActual, [`hola, soy ${MARIANA}, cc [DOC_1], tengo 45, mi cel [TEL_1]`]);
    assert.deepEqual(mat.valores, { nombres: '[NOMBRE_1]', apellidos: '[NOMBRE_2] [NOMBRE_3]', tipoDocumento: 'CC', numeroDocumento: '[DOC_1]', edad: '45' });

    const t2 = await c.turno('es para plan premium; mi cédula es 1.032.456.789 por si acaso', [
      (mensajes) => {
        const vio = todo(mensajes);
        assert.match(vio, /documento CC \[DOC_1\]/, 'el ESTADO');
        assert.match(vio, /mi cédula es \[DOC_1\]/, 'el turno');
        assert.match(vio, /cc \[DOC_1\], tengo 45, mi cel \[TEL_1\]/, 'el historial');
        assert.doesNotMatch(vio, SIN_NOMBRE_NUMERADO);
        assert.ok(!/Ana|Torres/.test(vio), 'ni en el historial ni en el ESTADO');
        return json({ texto: 'Perfecto, [NOMBRE_1] 🌸' });
      },
    ], SIN_PRIMER);
    assert.ok(t2.r);
    assert.equal(t2.r.texto, 'Perfecto, Ana 🌸');
    const mat2 = revisor.materiales.at(-1)!;
    assert.deepEqual(mat2.tramos[0]!.persona, [`hola, soy ${MARIANA}, cc [DOC_1], tengo 45, mi cel [TEL_1]`]);
    assert.deepEqual(mat2.tramoActual, ['es para plan premium; mi cédula es [DOC_1] por si acaso']);
  });

  it('el correo: [CORREO_1] en el turno y en el historial', async () => {
    const c = conversacion({ seudonimiza: true });
    const t = await c.turno('mi correo es laura.gomez@correo.com', [json({ texto: 'Gracias 🌸' })], SIN_PRIMER);
    assert.ok(t.r);
    assert.match(t.modelo.vistas[0]!.mensajes.at(-1)!.content!, /mi correo es \[CORREO_1\]/);
    assert.equal(t.r.historial[0]!.texto, 'mi correo es [CORREO_1]');
  });

  it('«Para separar el horario» y «tengo 45» quedan tal cual (antes «Para [NOMBRE]» y [EDAD] frente a [EDAD_1])', async () => {
    const revisor = revisorQueGuarda();
    const c = conversacion({ seudonimiza: true, revisor });
    await c.turno('Ana María Pérez Gómez cc 52987123 tengo 45', [herramienta(['registrar_datos', { nombres: 'Ana María', apellidos: 'Pérez Gómez', tipoDocumento: 'CC', numeroDocumento: '[DOC_1]', edad: 45 }]), json({ texto: 'Para separar el horario, ¿cuál prefieres? 🌸' })], SIN_PRIMER);
    const mat = revisor.materiales.at(-1)!;
    assert.equal(mat.candidata, 'Para separar el horario, ¿cuál prefieres? 🌸');
    const vista = prepararVista(entradaDesdeMaterialDelCerebro(mat));
    const v = JSON.stringify(vista.vista);
    assert.doesNotMatch(v, /\[(?:NOMBRE|APELLIDO|EDAD)\]|\[(?:APELLIDO|EDAD)_\d+\]/, 'ni edades con marcador ni marcadores genéricos');
    // el nombre, con los mismos [NOMBRE_n] que vio el agente.
    assert.match(v, /\[NOMBRE_1\] \[NOMBRE_2\] \[NOMBRE_3\] \[NOMBRE_4\] cc \[DOC_1\] tengo 45/);
    assert.ok(!/Ana María|Pérez|Gómez/.test(v));
    assert.equal(vista.vista.datosDelTurno['nombre'], '[NOMBRE_1] [NOMBRE_2]');
    assert.equal(vista.vista.datosDelTurno['edad'], '45');
    assert.equal(vista.vista.datosDelTurno['numeroDocumento'], '[DOC_1]');
    // (Datos para agendar): el servicio también cuenta; aquí no se habló de ninguno. Los datos de ella, todos escritos.
    assert.deepEqual(vista.vista.estado.faltanSegunElTexto.filter((x) => x !== 'horario' && x !== 'servicio'), [], 'todo lo escribió ella');
    const r = comprobaciones(vista);
    assert.deepEqual(r.hallazgos.map((h) => h.codigo), []);
  });
});

describe('R10 · F2: el revisor compara por su valor (sin marcadores para el nombre y la edad)', () => {
  const material = (o: Partial<MaterialRevisor>): MaterialRevisor => ({
    tramos: [],
    tramoActual: ['soy Laura Gómez, tengo 34'],
    candidata: 'Gracias, Laura 🌸',
    datosRegistrados: [{ aceptados: ['nombres', 'apellidos', 'edad'], rechazados: [], faltan: [] }],
    valores: { nombres: 'Laura', apellidos: 'Gómez', tipoDocumento: null, numeroDocumento: null, edad: '34' },
    estado: 'datos: nombres=tiene · apellidos=tiene · edad=tiene',
    herramientas: [],
    identificadores: 'cerebro',
    ...o,
  });
  it('lo que ella escribió (con una letra de tolerancia) cuenta como escrito', () => {
    const v = prepararVista(entradaDesdeMaterialDelCerebro(material({ tramoActual: ['soy laura gomes, tengo treinta y cuatro'] })));
    assert.deepEqual(comprobaciones(v).hallazgos.map((h) => h.codigo), []);
  });
  it('negativo: un nombre o una edad que ella no escribió → dato_no_escrito', () => {
    const v = prepararVista(entradaDesdeMaterialDelCerebro(material({ valores: { nombres: 'Carolina', apellidos: 'Gómez', tipoDocumento: null, numeroDocumento: null, edad: '43' } })));
    const codigos = comprobaciones(v).hallazgos.map((h) => h.codigo);
    assert.equal(codigos.filter((c) => c === 'dato_no_escrito').length, 2, JSON.stringify(codigos));
  });
  it('negativo: un insulto registrado como nombre sigue siendo dato_no_es_nombre', () => {
    const v = prepararVista(entradaDesdeMaterialDelCerebro(material({ tramoActual: ['me llamo zorra'], valores: { nombres: 'zorra', apellidos: null, tipoDocumento: null, numeroDocumento: null, edad: null } })));
    assert.ok(comprobaciones(v).hallazgos.some((h) => h.codigo === 'dato_no_es_nombre'));
  });
  it('«Gracias, Laura: ¿me confirmas tu edad?» con la edad ya dada es pide_lo_dado; nombrar su nombre no lo es', () => {
    const conEdad = prepararVista(entradaDesdeMaterialDelCerebro(material({ candidata: 'Gracias, Laura 🌸 ¿Me confirmas tu edad?' })));
    assert.ok(comprobaciones(conEdad).hallazgos.some((h) => h.codigo === 'pide_lo_dado'));
    const nombra = prepararVista(entradaDesdeMaterialDelCerebro(material({ candidata: 'Listo, la cita queda a nombre de Laura Gómez, ¿cierto?' })));
    assert.ok(!comprobaciones(nombra).hallazgos.some((h) => h.codigo === 'pide_lo_dado'));
  });
  it('las correcciones del revisor llegan al agente con SUS marcadores ([DOC_1]), no con [DOCUMENTO]', async () => {
    const modelo: PuertoModelo = {
      async completar(): Promise<RespuestaModelo> {
        return { mensaje: { role: 'assistant', content: JSON.stringify({ ok: false, problemas: [{ codigo: 'pide_lo_dado', mensaje: 1, detalle: 'x' }], correcciones: ['El documento [DOC_1] ya está: no lo pidas.'] }) }, tokensEntrada: 1, tokensSalida: 1, finishReason: 'stop' };
      },
    };
    const v = await revisorParaElCerebro(modelo).revisar(material({ tramoActual: ['cc [DOC_1]'], valores: { nombres: null, apellidos: null, tipoDocumento: 'CC', numeroDocumento: '[DOC_1]', edad: null } }));
    assert.equal(v.ok, false);
    assert.deepEqual(!v.ok && v.correcciones, ['El documento [DOC_1] ya está: no lo pidas.']);
  });
});

describe('R10 · F2: un marcador nunca se registra como dato', () => {
  it('«[NOMBRE]» como nombre y un [DOC_n] que no existe: rechazados con su motivo (antes «[NOMBRE]» pasaba el anclaje)', async () => {
    const c = conversacion({ seudonimiza: true });
    const t = await c.turno('mi nombre es Laura', [herramienta(['registrar_datos', { nombres: '[NOMBRE]', numeroDocumento: '[DOC_7]' }]), json({ texto: '¿Me compartes tu nombre? 🌸' })], SIN_PRIMER);
    const res = JSON.parse(String(t.modelo.vistas[1]!.mensajes.find((m) => m.role === 'tool')!.content)) as { rechazados: { campo: string; motivo: string }[] };
    assert.deepEqual(res.rechazados.map((r) => r.campo).sort(), ['nombres', 'numeroDocumento']);
    assert.ok(res.rechazados.every((r) => /es un marcador/.test(r.motivo)));
    assert.equal(t.r!.datos?.nombres ?? null, null);
  });
  it('negativo: el [DOC_1] de este turno sí se resuelve y se registra', async () => {
    const c = conversacion({ seudonimiza: true });
    const t = await c.turno('Laura Gómez cc 52987123', [herramienta(['registrar_datos', { nombres: 'Laura', apellidos: 'Gómez', tipoDocumento: 'CC', numeroDocumento: '[DOC_1]' }]), json({ texto: 'Gracias, Laura 🌸' })], SIN_PRIMER);
    assert.equal(t.r!.datos?.numeroDocumento, '52987123');
  });
});
