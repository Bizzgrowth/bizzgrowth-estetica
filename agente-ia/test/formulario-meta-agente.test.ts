/**
 * Formulario de Meta (línea 304; la forma medida, los datos no): un lead del anuncio abrió WhatsApp con UN
 * mensaje que lo traía todo en una sola línea («Date of birth: … Servicio de Interes?: … WhatsApp number: … Street
 * address: … Email: … Full name: … CC: …»). La IA respondió «¿Con quién tengo el gusto y qué te gustaría mejorar?» y nada
 * quedó en la ficha.: los datos los entiende y los guarda el AGENTE (el modelo con registrar_datos),
 * desde su primer mensaje y leyendo toda la conversación; la revisión de lo ya pasado la hace el mismo agente, sin escribirle
 * a nadie.
 *
 * Por el camino real del cerebro (CerebroHerramientas con un modelo de guion y un CRM con la forma del contrato). Todo
 * inventado: nombres, documentos y correos de ejemplo.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { CerebroHerramientas, yaRespondioElAgente } from '../src/cerebro/cerebro';
import { MemoriaEstadoCerebro, MemoriaMensajesCerebro } from '../src/cerebro/estado';
import { AVISO_FORMULARIO, nombresDelFormulario, pareceFormulario } from '../src/cerebro/formulario';
import { fechaDeNacimientoIso, NombresSeudonimos, taparIdentificadores } from '../src/cerebro/seudonimiza';
import { diasDeLaPeticion, peticionRevision } from '../src/http/revisar-datos';
import type { MensajeModelo } from '../src/llm/cliente';
import { MemoriaHistorial } from '../src/llm/historial';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { leerOpciones } from '../src/operacion/revisar-datos-conversaciones';
import { anterioresSinVer } from '../src/turnos/casos-turno';
import { redisEnMemoria } from './apoyo';
import { AHORA, CONTEXTO, conversacion, crmFalso, herramienta, modeloGuion, resultadoDe, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const fin = (t: string) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'informacion', abuso: 'ninguno' }));

/** El mensaje del anuncio con la forma del de producción (una sola línea, etiquetas en inglés y en español); datos inventados. */
const FORMULARIO =
  '¡Hola! Completé el formulario y me gustaría obtener más información sobre el negocio. Date of birth: 03/21/1990 Servicio de Interes?: Plan avanzado WhatsApp number: +573001112233 Street address: Soacha Centro Email: lucia.ejemplo@ejemplo.test Full name: Lucía Fernanda Montaño Ríos CC: 1012345678 La asesoría tiene un costo de $300.000 COP, redimibles en tu servicio.';
const REALES = ['Lucía', 'Fernanda', 'Montaño', 'Ríos', '1012345678', 'lucia.ejemplo@', '3001112233', '03/21/1990'];

type Persona = { tipo: string; id: string };
type Pedido = { persona: Persona; campos: { campo: string; valor: string; fuente: string }[] };
/** El CRM con la ficha del módulo IA: guarda campo por campo y devuelve la ficha. `inicial`: lo que ya tiene. */
function crmConFicha(inicial: Record<string, { valor: string; fuente: string }> = {}) {
  const campos: Record<string, { valor: string; fuente: string }> = { ...inicial };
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
const escritoDelModelo = (crm: ReturnType<typeof crmConFicha>, campo: string) => crm.pedidos.flatMap((p) => p.campos).filter((c) => c.campo === campo);
/** Lo que el modelo registra al leer el formulario: decide qué es cada valor y usa los marcadores tal cual. */
const REGISTRO_DEL_MODELO = { nombres: '[NOMBRE_1] [NOMBRE_2]', apellidos: '[NOMBRE_3] [NOMBRE_4]', tipoDocumento: 'CC', numeroDocumento: '[DOC_1]', fechaNacimiento: '[FECHA_1]', correo: '[CORREO_1]', ciudad: 'Soacha' };

describe('Formulario de Meta · lo que ve el modelo', () => {
  it('se reconoce el formulario y su nombre; las etiquetas no son nombres; el celular con +57 es un celular', () => {
    assert.ok(pareceFormulario(FORMULARIO));
    assert.ok(pareceFormulario('Nombre: Ana Ejemplo\nCédula: 52987123\nCorreo: ana@ejemplo.test'));
    assert.ok(!pareceFormulario('Hola, me llamo Ana y quiero información del plan avanzado'));
    assert.deepEqual(nombresDelFormulario(FORMULARIO), ['Lucía Fernanda Montaño Ríos']);
    assert.deepEqual(nombresDelFormulario('nombre: ana pérez gómez\ncédula: 52987123\ncorreo: ana@ejemplo.test'), ['ana pérez gómez']);
    // Dos etiquetas sin la del nombre no son un formulario (el nombre lo descubre la regla de siempre); con la del nombre, sí
    // (verificación en vivo: «Completé el formulario… Servicio de Interes?: … Full name: …» dejaba el nombre en claro).
    assert.deepEqual(nombresDelFormulario('Correo: ana@ejemplo.test CC: 52987123'), []);
    assert.deepEqual(nombresDelFormulario('Full name: Ana Montaño CC: 52987123'), ['Ana Montaño']);
    const aMedias = '¡Hola! Completé el formulario y me gustaría obtener más información sobre el negocio. Servicio de Interes?: Plan personalizado Full name: Carolina Gómez La asesoría tiene un costo de $300.000 COP.';
    assert.ok(pareceFormulario(aMedias));
    const m = new NombresSeudonimos();
    m.descubrir(aMedias);
    assert.match(m.tapar(aMedias), /^¡Hola! Completé el formulario.*Full name: \[NOMBRE_1\] \[NOMBRE_2\] La asesoría/);
    const tapado = taparIdentificadores(FORMULARIO, {}, 2026);
    assert.match(tapado.texto, /WhatsApp number: \+\[TEL_1\]/);
    assert.equal(tapado.mapa['[TEL_1]'], '3001112233');
    assert.match(tapado.texto, /CC: \[DOC_1\]/);
    const n = new NombresSeudonimos();
    n.descubrir(tapado.texto);
    const visto = n.tapar(`${tapado.texto}\nservicio: ninguno aún`);
    assert.match(visto, /Full name: \[NOMBRE_1\] \[NOMBRE_2\] \[NOMBRE_3\] \[NOMBRE_4\] CC/);
    // Antes: «Completé», «Servicio», «Interes», «Soacha Centro Email» salían como [NOMBRE_n], y la línea del ESTADO también.
    for (const palabra of ['Completé', 'Servicio de Interes?:', 'Street address: Soacha Centro Email:', 'servicio: ninguno aún']) assert.ok(visto.includes(palabra), palabra);
  });
});

describe('Formulario de Meta · el primer mensaje es el formulario', () => {

  it('no pisa lo que puso el equipo: el nombre y el correo de la ficha se quedan', async () => {
    const crm = crmConFicha({ nombres: { valor: 'Lucía', fuente: 'equipo' }, apellidos: { valor: 'Montaño Otra', fuente: 'equipo' }, correo: { valor: 'otra@ejemplo.test', fuente: 'equipo' } });
    const conv = conversacion({ crm, seudonimiza: true });
    // El modelo usa los marcadores que ve tras «Full name:» (los de la ficha se numeran antes).
    const delFormulario = (m: MensajeModelo[]) => /Full name: ((?:\[NOMBRE_\d+\] ?){4})/.exec(String(m.at(-1)?.content))![1]!.trim().split(' ');
    const { modelo } = await conv.turno(FORMULARIO, [
      (m) => {
        const [a, b, c, d] = delFormulario(m);
        return herramienta(['registrar_datos', { ...REGISTRO_DEL_MODELO, nombres: `${a} ${b}`, apellidos: `${c} ${d}` }]);
      },
      fin('¡Hola! Te cuento sobre el plan avanzado.'),
    ]);
    const reg = resultadoDe(modelo.vistas, 'registrar_datos') as { rechazados: { campo: string; motivo: string }[] };
    assert.ok(reg.rechazados.some((x) => x.campo === 'correo' && /lo puso el equipo/.test(x.motivo)));
    assert.ok(reg.rechazados.some((x) => x.campo === 'apellidos' && /choca/.test(x.motivo)));
    assert.deepEqual(escritoDelModelo(crm, 'correo'), []);
    assert.deepEqual(escritoDelModelo(crm, 'apellidos'), []);
    assert.equal(crm.campos['correo']?.valor, 'otra@ejemplo.test');
    // Lo que faltaba sí: el documento.
    assert.equal(escritoDelModelo(crm, 'numeroDocumento').at(-1)?.valor, '1012345678');
  });

  it('en su primera respuesta lee lo que ella escribió antes (lo atendió el equipo): lo ve tapado y lo puede registrar', async () => {
    const crm = crmConFicha();
    const conv = conversacion({ crm, seudonimiza: true });
    let vio = '';
    await conv.turno('¿y cuánto cuesta la asesoría?', [
      (m) => {
        vio = JSON.stringify(m);
        return herramienta(['registrar_datos', { nombres: '[NOMBRE_1] [NOMBRE_2]', apellidos: '[NOMBRE_3] [NOMBRE_4]', numeroDocumento: '[DOC_1]', tipoDocumento: 'CC' }]);
      },
      fin('[NOMBRE_1], la asesoría cuesta $300.000 y se abona al servicio.'),
    ], { anterioresDeElla: [FORMULARIO] });
    assert.match(vio, /Lo que ella escribió antes en esta conversación/);
    assert.match(vio, /Full name: \[NOMBRE_1\] \[NOMBRE_2\] \[NOMBRE_3\] \[NOMBRE_4\] CC: \[DOC_1\]/);
    for (const real of REALES) assert.ok(!vio.includes(real), `«${real}» llegó al modelo`);
    assert.equal(escritoDelModelo(crm, 'nombres').at(-1)?.valor, 'Lucía Fernanda');
    assert.equal(escritoDelModelo(crm, 'numeroDocumento').at(-1)?.valor, '1012345678');
  });
});

describe('Revisión de datos por el agente (lo ya pasado)', () => {
  function cerebroDePrueba(crm: ReturnType<typeof crmConFicha>, pasos: Parameters<typeof modeloGuion>[0]) {
    const redis = redisEnMemoria();
    const modelo = modeloGuion(pasos);
    const memoria = new MemoriaHistorial(redis, { warn: () => undefined });
    const cerebro = new CerebroHerramientas({ modelo, crm, estado: new MemoriaEstadoCerebro(redis), memoria, mensajes: new MemoriaMensajesCerebro(redis), seudonimiza: true, log: { warn: () => undefined } });
    return { cerebro, modelo, redis };
  }

  it('aplicando: escribe en su ficha solo lo que falta (lo del equipo se queda)', async () => {
    const crm = crmConFicha({ correo: { valor: 'otra@ejemplo.test', fuente: 'equipo' } });
    const { cerebro } = cerebroDePrueba(crm, [herramienta(['registrar_datos', REGISTRO_DEL_MODELO]), fin('')]);
    const r = await cerebro.revisarDatos({ conversacionId: '5002', contexto: CONTEXTO, mensajes: [FORMULARIO], aplicar: true, ahora: AHORA });
    assert.ok(r.campos.includes('nombres') && r.campos.includes('numeroDocumento'));
    assert.ok(!r.campos.includes('correo'));
    assert.ok(r.rechazados.includes('correo'));
    assert.equal(crm.campos['correo']?.valor, 'otra@ejemplo.test');
    assert.equal(crm.campos['nombres']?.valor, 'Lucía Fernanda');
  });

  it('las peticiones y el script: simula por defecto, 14 días, ids y pausa validados', () => {
    assert.deepEqual(peticionRevision({ conversacion: '5290' }), { conversacion: '5290', aplicar: false });
    assert.deepEqual(peticionRevision({ conversacion: 5290, aplicar: true }), { conversacion: '5290', aplicar: true });
    assert.throws(() => peticionRevision({ conversacion: '52a' }));
    assert.equal(diasDeLaPeticion({}), 14);
    assert.throws(() => diasDeLaPeticion({ dias: 0 }));
    const entorno = { AGENTE_TOKEN_SERVICIO: 'x'.repeat(40) };
    const o = leerOpciones([], entorno);
    assert.equal(o.aplicar, false);
    assert.equal(o.dias, 14);
    assert.equal(o.pausaMs, 2500);
    assert.equal(o.url, 'http://127.0.0.1:4100');
    assert.deepEqual(leerOpciones(['--aplicar', '--ids', '5290,5304', '--pausa', '3'], entorno).ids, ['5290', '5304']);
    assert.throws(() => leerOpciones(['--aplicar', '--simular'], entorno));
    assert.throws(() => leerOpciones([], {}));
  });
});
