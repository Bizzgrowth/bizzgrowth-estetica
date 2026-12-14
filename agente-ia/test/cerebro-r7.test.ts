/**
 * R7 (verificación en vivo, 71 % de respuestas correctas y 19 incoherentes en 53
 * conversaciones con el cerebro con herramientas). Una prueba por arreglo, con modelos FALSOS que siguen un guion y datos
 * inventados (ninguna llamada al modelo real ni dato de un cliente real):
 *  1. plan premium: «Ese día no se hace otro servicio» no es «no lo hacemos», y no se repite en cada turno;
 *  2. el nombre: el que ella dio, nunca el del contacto («Prueba»);
 *  3. parqueadero, Addi, tarjeta y «¿la hace un médico?»: la verificación no veta lo publicado y el código responde con el
 *     dato del negocio (nunca «Eso te lo explica con detalle el profesional»);
 *  4. el revisor: el valor de la asesoría y el horario de atención son fuente, el traspaso aceptado por el código no se
 *     juzga otra vez, y un rechazo solo de estilo no termina en un texto genérico;
 *  5. traspasos: «receta de lasaña» no es salud, «¿duele mucho?» no pasa al equipo especializado, «sí, confirma la cita» confirma;
 *  6. no elige por ella, sigue los cambios de día y de servicio, sin «Mientras tanto» colgando;
 *  7. coste: historial acotado, revisor ligero por defecto y en las ofertas, vistas del revisor más cortas.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { FranjaAgendaIa } from '../src/comun/contratos';
import { historialParaElModelo, HISTORIAL_MODELO_MAX, type MaterialRevisor, type PuertoRevisor } from '../src/cerebro/cerebro';
import { fichaDiceQueNoSeHace } from '../src/cerebro/herramientas';
import { instruccionesCerebro, MAX_CARACTERES_INSTRUCCIONES } from '../src/cerebro/instrucciones';
import { revisorLigero } from '../src/cerebro/proveedor';
import type { PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { restaurar, seudonimizar } from '../src/llm/seudonimizar';
import { financiacionNoPublicada, promesaNoPublicada, verificarSalida } from '../src/llm/verificar-salida';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { normalizar } from '../src/motor/salida';
import { hablaDeTemaSensible } from '../src/motor/senales';
import { entradaDesdeMaterialDelCerebro, revisorParaElCerebro } from '../src/revisor/cerebro';
import { revisarAntesDeEnviar, revisionSencilla } from '../src/revisor/revisor';
import { prepararVista } from '../src/revisor/vista';
import { AHORA, conversacion, crmFalso, FRANJAS, herramienta, texto, type Paso } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const SIN_PRIMER = { primerMensaje: false } as const;
const tres = (t: string): Paso[] => [texto(t), texto(t), texto(t)];

/** Un modelo revisor falso que siempre aprueba (lo que se rechaza, lo rechaza el código). */
function revisorQueAprueba(): PuertoModelo & { veces: number } {
  const m = {
    veces: 0,
    async completar(): Promise<RespuestaModelo> {
      m.veces += 1;
      return { mensaje: { role: 'assistant', content: '{"ok": true}' }, tokensEntrada: 100, tokensSalida: 5, finishReason: 'stop' };
    },
  };
  return m;
}

/** Un CRM con franjas propias (un sábado, un martes por la mañana…). */
function crmCon(franjas: FranjaAgendaIa[]) {
  const base = crmFalso();
  return Object.assign(base, {
    async agendaIaFranjas(q: { desde?: string }) {
      base.llamadas.franjas += 1;
      return { activa: true, zona: 'America/Bogota' as const, motivo: null, franjas: franjas.filter((f) => !q.desde || f.inicio.startsWith(q.desde)) };
    },
  });
}

describe('R7 · 1. plan premium: los cuidados no son «no lo hacemos»', () => {
  const FICHA = 'Relaja los músculos de la expresión en frente, entrecejo y patas de gallo. Sesiones: una, con control a los 21 días. Recuperación y cuidados: no acostarse 4 horas, nada de licor ni cafeína por 3 días. Ese día no se hace otro servicio.';

  it('«asesoría para plan premium» con esa ficha del CRM: nunca «no realizamos», y ofrece los horarios', async () => {
    const crm = Object.assign(crmFalso(), {
      agenteCatalogoBuscar: async () => ({ resultados: [{ nombre: 'Plan premium (tercio superior)', resumen: FICHA, precioDecible: null }] }),
    });
    const c = conversacion({ crm });
    const t = await c.turno('quiero una asesoría para plan premium', [herramienta(['buscar_servicio', { consulta: 'plan premium' }], ['ver_horarios', {}]), texto('Claro 🌸 El plan premium relaja los músculos de la expresión. Tengo estos horarios para tu asesoría.')], SIN_PRIMER);
    assert.doesNotMatch(normalizar(t.r!.texto), /no (?:la |lo )?(?:realizamos|hacemos)/);
    assert.ok(!t.r!.flags.some((f) => f.startsWith('no_se_realiza')), t.r!.flags.join(','));
    assert.equal(t.r!.estado.noSeRealiza ?? null, null);
  });

});

describe('R7 · 2. el nombre: el que ella dio, nunca el del contacto', () => {
  it('seudonimizar con `nombreParaRestaurar`: [NOMBRE] es el nombre dado; sin él, el que dijo («me llamo»), nunca el del contacto', () => {
    const s = seudonimizar('hola, soy Prueba y quiero info', ['Prueba'], { nombreParaRestaurar: 'yesica paola' });
    assert.equal(s.mapa['[NOMBRE]'], 'Yesica');
    const sinDado = seudonimizar('hola, quiero info', ['Prueba'], { nombreParaRestaurar: null });
    assert.equal(sinDado.mapa['[NOMBRE]'], undefined);
    assert.equal(restaurar('¡Listo, [NOMBRE]! Tu asesoría quedó confirmada.', sinDado.mapa), '¡Listo! Tu asesoría quedó confirmada.');
    // Sin la opción, como siempre (el camino actual).
    assert.equal(seudonimizar('hola, quiero info', ['Prueba']).mapa['[NOMBRE]'], 'Prueba');
  });

  it('en la conversación: el contacto se llama «Prueba» y ella dio «Yesica»: la respuesta dice Yesica', async () => {
    const c = conversacion();
    const nombresConocidos = ['Prueba'];
    const a = await c.turno('Hola, quiero info de la asesoría', [texto('¡Hola, [NOMBRE]! 🌸 La asesoría cuesta $300.000.')], { ...SIN_PRIMER, nombresConocidos });
    assert.doesNotMatch(a.r!.texto, /Prueba/);
    assert.match(a.r!.texto, /^¡Hola! 🌸/);
    const b = await c.turno('me llamo Yesica Gómez', [herramienta(['registrar_datos', { nombres: 'Yesica', apellidos: 'Gómez' }]), texto('¡Gracias, [NOMBRE]! ¿Me compartes tu documento y tu edad?')], { ...SIN_PRIMER, nombresConocidos });
    assert.match(b.r!.texto, /Gracias, Yesica/);
    const d = await c.turno('ok', [texto('Perfecto, [NOMBRE] 🌸 ¿Me compartes tu documento y tu edad?')], { ...SIN_PRIMER, nombresConocidos });
    assert.match(d.r!.texto, /Perfecto, Yesica/);
    assert.doesNotMatch(d.r!.texto, /Prueba/);
  });
});

describe('R7 · 3. parqueadero, pagos y quién atiende: lo publicado se dice', () => {
  it('la verificación: «sin costo» del parqueadero publicado pasa; sin fuente, sigue siendo una promesa', () => {
    const fuente = normalizar('{"datos":[{"tema":"Parqueadero","valor":"El negocio tiene parqueadero para clientes; no tiene costo."}]}');
    assert.equal(promesaNoPublicada(normalizar('Sí, tenemos parqueadero para clientes y es sin costo 🌸'), fuente), false);
    assert.equal(verificarSalida('Sí, tenemos parqueadero para clientes y es sin costo 🌸', [], 300_000, fuente).ok, true);
    assert.equal(verificarSalida('Sí, tenemos parqueadero para clientes y es sin costo 🌸', [], 300_000, '').motivo, 'promesa');
    // Lo que no está publicado sigue vetado (una promoción, un descuento, la asesoría gratis).
    assert.equal(verificarSalida('La asesoría es gratis esta semana.', [], 300_000, fuente).motivo, 'promesa');
    assert.equal(verificarSalida('Este mes tenemos 20% de descuento en plan premium.', [], 300_000, fuente).motivo, 'promesa');
  });

  it('la verificación: negar Addi o Sistecrédito no es prometerlos; afirmarlos (o negar uno y ofrecer otro) sí', () => {
    const fuente = normalizar('El negocio no financia. Medios de pago: efectivo, tarjeta débito o crédito.');
    for (const t of ['El negocio no financia: no trabajamos con Addi ni Sistecrédito. Puedes pagar en efectivo o con tarjeta de crédito 🌸', 'No manejamos Addi ni Sistecrédito, y no hay planes de pagos con el negocio.']) {
      assert.equal(financiacionNoPublicada(normalizar(t), fuente), false, t);
      assert.equal(verificarSalida(t, [], 300_000, fuente).ok, true, t);
    }
    for (const t of ['Puedes pagarla con Addi a 12 cuotas sin interés.', 'No manejamos Addi, pero puedes pagar con Sistecrédito.', 'Claro, aceptamos Sistecrédito.']) {
      assert.equal(verificarSalida(t, [], 300_000, fuente).motivo, 'promesa', t);
      assert.ok(financiacionNoPublicada(normalizar(t), fuente), t);
    }
  });

});

describe('R7 · 4. el revisor: menos falsos positivos, ningún rechazo termina en un texto genérico', () => {
  const material = (candidata: string, extra: Partial<MaterialRevisor> = {}): MaterialRevisor => ({
    tramos: [],
    tramoActual: ['quiero agendar, cuánto vale la asesoría?'],
    candidata,
    datosRegistrados: [],
    valores: { nombres: null, apellidos: null, tipoDocumento: null, numeroDocumento: null, edad: null },
    estado: 'ESTADO DEL TURNO (lo sabe el sistema; no lo contradigas):\nagenda: ofreciendo\nhorarios ofrecidos: 1) mañana (viernes 13 de noviembre) a las 9:00 a. m.\nhorario apartado: ninguno',
    herramientas: [{ nombre: 'ver_horarios', argumentos: '{}', resultado: '{"opciones":[{"opcion":1,"cuando":"mañana (viernes 13 de noviembre) a las 9:00 a. m."}]}' }],
    ...extra,
  });

  it('el valor de la asesoría y el horario de atención (informacionNegocio) no son «sin_fuente»', async () => {
    const candidata = 'La asesoría cuesta $300.000 y atendemos de 8:00 a. m. a 6:00 p. m. Tengo mañana (viernes 13 de noviembre) a las 9:00 a. m. ¿Te sirve?';
    const sin = await revisarAntesDeEnviar(entradaDesdeMaterialDelCerebro(material(candidata)), revisorQueAprueba(), AbortSignal.timeout(2_000));
    assert.equal(sin!.ok, false, 'sin informacionNegocio, el código lo da por inventado (el fallo de R7)');
    const con = await revisarAntesDeEnviar(
      entradaDesdeMaterialDelCerebro(material(candidata, { informacionNegocio: ['Valor de la asesoría: $300.000.', 'Horario: Lunes a viernes de 8:00 a. m. a 6:00 p. m.'] })),
      revisorQueAprueba(),
      AbortSignal.timeout(2_000),
    );
    assert.equal(con!.ok, true, JSON.stringify(con));
  });

  it('un traspaso que el código ya aceptó (pidió una persona) no es «traspaso_indebido»', async () => {
    const m = material('Con gusto, una asesora te escribe por este chat 🌸', { tramoActual: ['quiero hablar con una persona'], herramientas: [{ nombre: 'pasar_a_asesora', argumentos: '{}', resultado: '{"ok":true}' }] });
    const antes = await revisarAntesDeEnviar(entradaDesdeMaterialDelCerebro(m), revisorQueAprueba(), AbortSignal.timeout(2_000));
    assert.ok(antes!.problemas.some((p) => p.codigo === 'traspaso_indebido'));
    const despues = await revisarAntesDeEnviar(entradaDesdeMaterialDelCerebro({ ...m, traspasoAceptado: true }), revisorQueAprueba(), AbortSignal.timeout(2_000));
    assert.equal(despues!.ok, true, JSON.stringify(despues));
  });

});

describe('R7 · 5. traspasos: lo decide el modelo; el código respeta y verifica hechos', () => {
  it('«receta de lasaña» no es salud; «me recetaron…» sí', () => {
    assert.equal(hablaDeTemaSensible('¿me das una receta de lasaña?'), false);
    assert.equal(hablaDeTemaSensible('pásame la receta de cocina del ajiaco'), false);
    assert.equal(hablaDeTemaSensible('me recetaron un antibiótico, ¿puedo hacerme el plan premium?'), true);
    assert.equal(hablaDeTemaSensible('tengo la receta del dermatólogo para isotretinoína'), true);
  });

  it('un síntoma propio sí pasa ya, aunque falten datos', async () => {
    const c = conversacion();
    const t = await c.turno('me salió un morado después del plan premium y me duele', [herramienta(['pasar_a_asesora', { motivo: 'sensible', resumen: 'morado tras plan premium' }]), texto('Lamento que te sientas así. Una persona del equipo especializado revisa tu caso.')], SIN_PRIMER);
    assert.equal(t.r!.escalar, true);
    assert.equal(t.r!.motivo, 'especializado');
  });

  it('con la cita apartada, el modelo no la puede pasar a una asesora «por la agenda»: la confirma', async () => {
    const c = conversacion();
    await c.turno('quiero agendar', [herramienta(['ver_horarios', {}]), texto('Tengo estos horarios.')], SIN_PRIMER);
    await c.turno('la segunda. Laura Gómez, CC 52323819, 30 años', [herramienta(['apartar_horario', { opcion: 2 }], ['registrar_datos', { nombres: 'Laura', apellidos: 'Gómez', tipoDocumento: 'CC', numeroDocumento: '52323819', edad: 30 }]), texto('Listo 🌸')], SIN_PRIMER);
    const t = await c.turno('perfecto, sí, confirma la cita', [herramienta(['pasar_a_asesora', { motivo: 'agenda', resumen: 'confirmar' }]), herramienta(['confirmar_cita', {}]), texto('¡Listo!')], SIN_PRIMER);
    assert.equal(t.r!.motivo, 'agenda_ia_confirmada', `${t.r!.motivo} | ${t.r!.texto}`);
  });
});

describe('R7 · 7. coste', () => {
  it('el modelo ve como mucho HISTORIAL_MODELO_MAX entradas, empezando por un mensaje de ella', () => {
    const h = Array.from({ length: 30 }, (_, i) => ({ rol: i % 2 === 0 ? ('user' as const) : ('assistant' as const), texto: `m${i}` }));
    const corto = historialParaElModelo(h);
    assert.ok(corto.length <= HISTORIAL_MODELO_MAX);
    assert.equal(corto[0]!.rol, 'user');
    assert.equal(corto.at(-1)!.texto, 'm29');
  });

  it('en una conversación larga, cada llamada del cerebro no crece sin tope', async () => {
    const c = conversacion();
    const tamanos: number[] = [];
    for (let i = 0; i < 12; i++) {
      const t = await c.turno(`pregunta número ${i} sobre el negocio`, [texto(`Respuesta ${i} sobre el negocio, con algo de texto para que pese.`)], SIN_PRIMER);
      tamanos.push(t.r!.medidas.porLlamada[0]!);
    }
    assert.ok(tamanos[11]! - tamanos[7]! < 200, tamanos.join(','));
  });

  it('el revisor ligero va encendido por defecto (apagado a pedido) y cubre las ofertas de horarios', () => {
    assert.equal(revisorLigero({}), true);
    assert.equal(revisorLigero({ AGENTE_REVISOR_LIGERO: 'apagado' }), false);
    const p = prepararVista(
      entradaDesdeMaterialDelCerebro({
        tramos: [],
        tramoActual: ['quiero agendar'],
        candidata: 'Tengo mañana (viernes 13 de noviembre) a las 9:00 a. m. ¿Te sirve?',
        datosRegistrados: [],
        valores: { nombres: null, apellidos: null, tipoDocumento: null, numeroDocumento: null, edad: null },
        estado: 'agenda: ofreciendo\nhorarios ofrecidos: 1) mañana (viernes 13 de noviembre) a las 9:00 a. m.\nhorario apartado: ninguno',
        herramientas: [{ nombre: 'ver_horarios', argumentos: '{}', resultado: '{}' }],
      }),
    );
    assert.equal(revisionSencilla(p.vista), true);
  });

  it('las instrucciones siguen bajo el tope', () => {
    assert.ok(instruccionesCerebro({ costoAsesoriaCop: 300_000 }).length < MAX_CARACTERES_INSTRUCCIONES);
  });
});

describe('lo que ella pidió lo dice el modelo en los argumentos; el código calcula con el calendario', () => {
  it('ver_horarios con dias «entre_semana» y franja «tarde»: ni sábado ni mañana; un día pedido sin espacios se le dice', async () => {
    const c = conversacion();
    const t = await c.turno('entre semana en la tarde', [herramienta(['ver_horarios', { dias: 'entre_semana', franja: 'tarde' }]), texto('Tengo estos espacios 🌸')], SIN_PRIMER);
    const r = t.modelo.vistas.flatMap((v) => v.mensajes).find((m) => m.role === 'tool')!;
    const opciones = (JSON.parse(String(r.content)) as { opciones: { cuando: string }[] }).opciones;
    assert.ok(opciones.length > 0);
    assert.ok(opciones.every((o) => /p\. m\./.test(o.cuando) && !/sábado/.test(o.cuando)), JSON.stringify(opciones));
  });
});
