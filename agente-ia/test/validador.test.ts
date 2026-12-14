/**
 * (contratos C4 y C5 de -r1/diseno-r2.md; hallazgos de -r1/flujo.md): el agente
 * validador (llamada aparte, temperatura 0, JSON), «vetar y regenerar» en vez de las operaciones de texto con
 * AGENTE_VALIDADOR=encendido, y los arreglos que valen también con el validador apagado (F-02 a F-11, F-17). Sin red: un
 * modelo falso que sigue un guion. Datos inventados.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import type { ContextoAgente } from '../src/comun/contratos';
import type { Conocimiento } from '../src/conocimiento/conocimiento';
import {
  AgenteLlm,
  estadoCitaDe,
  estadoParaValidar,
  FLAG_VALIDADOR_OK,
  FLAG_VALIDADOR_PLANTILLA,
  FLAG_VALIDADOR_REGENERADA,
  FLAG_VALIDADOR_SIN_RESPUESTA,
  hablaAlRevisor,
  historialConLoEnviado,
  entradasDeCodigo,
  plantillaCoherente,
  PREFIJO_VALIDADOR_RECHAZO,
  PREFIJO_VALIDADOR_SOMBRA,
  sinPromesaDeContacto,
  sinPromesaDeAgenda,
  textoDelNegocio,
  TEXTO_CITA_YA_CONFIRMADA,
  tramosDe,
  type PeticionRedaccion,
  type Redaccion,
} from '../src/llm/agente-llm';
import type { MensajeModelo, OpcionesModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { MemoriaHistorial, type Historial } from '../src/llm/historial';
import {
  configuracionValidador,
  correccionDelValidador,
  leerVeredicto,
  MAX_TOKENS_VALIDADOR,
  mensajesValidador,
  sinRepiteLoPedido,
  validarRespuesta,
  type EntradaValidador,
} from '../src/llm/validador';
import { citaInventadaSegunEstado, frases, quitarFrasesConMarcador, quitarTraspaso, verificarSalida } from '../src/llm/verificar-salida';
import type { EstadoAgenda } from '../src/motor/reglas';
import { flagDeMemoria, memoriaDeFlags, memoriaVacia, PREFIJO_MEMORIA } from '../src/motor/memoria';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import type { BaseDatos } from '../src/nucleo/base-datos';
import type { Configuracion } from '../src/nucleo/configuracion';
import { conMemoriaDeLoEnviado, type ContextoNatural } from '../src/turnos/decidir';
import { redisEnMemoria, validarSecuencia } from './apoyo';

Logger.overrideLogger(false);

const ASESORIA = 300_000;

function contexto(nombre: string | null = 'Laura Pérez'): ContextoAgente {
  return {
    cuentaId: '00000000-0000-0000-0000-000000000001',
    persona: { tipo: 'lead', id: '00000000-0000-0000-0000-0000000000aa', nombre, nueva: false },
    recurrente: false,
    ajustes: { tono: 'calido', costoAsesoriaCop: ASESORIA, textoIdentificacion: 'Soy el asistente virtual.' },
    servicios: [{ nombre: 'Plan premium', descripcionPublica: 'Plan premium', precioReferenciaCop: 950_000 }],
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
  };
}

const texto = (contenido: string, finishReason: string | null = 'stop'): RespuestaModelo => ({ mensaje: { role: 'assistant', content: contenido }, tokensEntrada: 100, tokensSalida: 20, finishReason });
const veredicto = (v: unknown): RespuestaModelo => ({ mensaje: { role: 'assistant', content: JSON.stringify(v) }, tokensEntrada: 50, tokensSalida: 10, finishReason: 'stop' });

interface Llamada {
  mensajes: MensajeModelo[];
  validador: boolean;
  opciones: OpcionesModelo | undefined;
}

/**
 * El agente con un modelo falso: las llamadas del validador (sin herramientas y con JSON) sacan su respuesta de
 * `guionValidador`; las del ciclo, de `guion`. Una base falsa con lo que el agente consulta.
 */
function banco(guion: (RespuestaModelo | Error)[], guionValidador: (RespuestaModelo | Error | 'nunca')[] = [], modo: 'apagado' | 'sombra' | 'encendido' = 'apagado') {
  const llamadas: Llamada[] = [];
  const modelo: PuertoModelo = {
    async completar(mensajes, herramientas, _plazo, opciones) {
      const validador = herramientas.length === 0 && opciones?.formatoJson === true;
      llamadas.push({ mensajes: structuredClone(mensajes), validador, opciones });
      if (!validador) validarSecuencia(mensajes);
      const paso = (validador ? guionValidador : guion).shift();
      if (!paso) throw new Error(`el guion ${validador ? 'del validador' : 'del modelo'} se agotó`);
      // R3-I: un validador que tarda más que su plazo (nunca responde).
      if (paso === 'nunca') return new Promise<RespuestaModelo>(() => undefined);
      if (paso instanceof Error) throw paso;
      return paso;
    },
  };
  const db = {
    async query(sql: string) {
      if (sql.includes('INSERT INTO consumo_llm')) return { rows: [{ dia: '2026-11-14' }], rowCount: 1 };
      if (sql.includes('UPDATE consumo_llm')) return { rows: [], rowCount: 1 };
      if (sql.includes('count(*)')) return { rows: [{ n: '0' }], rowCount: 1 };
      if (sql.includes('jsonb_array_elements_text')) return { rows: [], rowCount: 0 };
      throw new Error(`SQL no esperado: ${sql.slice(0, 60)}`);
    },
  } as unknown as BaseDatos;
  const configuracion = {
    llm: { modo: 'pruebas', inboxesPrueba: ['9'], url: 'http://llm-gateway:4000', clave: 'sk-prueba', modelo: 'agente', tokensDia: 1_000_000, turnosConversacion: 20 },
  } as unknown as Configuracion;
  const conocimiento = { async buscar() { return []; } } as unknown as Conocimiento;
  const memoria = redisEnMemoria();
  const historial = new MemoriaHistorial(memoria, { warn: () => undefined }) as unknown as Historial;
  const agente = new AgenteLlm(db, configuracion, conocimiento, historial, modelo);
  agente.modoValidador = modo;
  return { agente, llamadas, historial };
}

const RESPALDO = 'Texto del motor de reglas.';
const peticion = (cambios: Partial<PeticionRedaccion> = {}): PeticionRedaccion => ({
  conversacionId: '77',
  texto: '¿Qué es el plan premium?',
  contexto: contexto(),
  respaldo: RESPALDO,
  ...cambios,
});

const ESTADO_NADA = { agenda: 'nada', ofrecidas: [], faltan: [], quienConfirma: 'ia', nombreConocido: false, pasaAPersona: false } as const;

describe('C4: el interruptor AGENTE_VALIDADOR', () => {
  it('por defecto, apagado; acepta los tres modos sin importar mayúsculas ni espacios', () => {
    assert.deepEqual(configuracionValidador({}), { modo: 'apagado' });
    assert.deepEqual(configuracionValidador({ AGENTE_VALIDADOR: '' }), { modo: 'apagado' });
    assert.deepEqual(configuracionValidador({ AGENTE_VALIDADOR: 'sombra' }), { modo: 'sombra' });
    assert.deepEqual(configuracionValidador({ AGENTE_VALIDADOR: ' Encendido ' }), { modo: 'encendido' });
    assert.deepEqual(configuracionValidador({ AGENTE_VALIDADOR: 'apagado' }), { modo: 'apagado' });
  });
  it('un valor raro lanza (no deja el validador apagado sin que nadie lo note)', () => {
    assert.throws(() => configuracionValidador({ AGENTE_VALIDADOR: 'si' }), /AGENTE_VALIDADOR/);
    assert.throws(() => configuracionValidador({ AGENTE_VALIDADOR: 'on' }), /apagado.*sombra.*encendido/);
  });
  it('el agente lo lee del entorno al construirse (sin la variable, apagado)', () => {
    const antes = process.env['AGENTE_VALIDADOR'];
    try {
      delete process.env['AGENTE_VALIDADOR'];
      assert.equal(banco([]).agente.modoValidador, 'apagado');
      process.env['AGENTE_VALIDADOR'] = 'sombra';
      const b = new AgenteLlm({} as BaseDatos, { llm: {} } as unknown as Configuracion, {} as Conocimiento, {} as Historial, {} as PuertoModelo);
      assert.equal(b.modoValidador, 'sombra');
      process.env['AGENTE_VALIDADOR'] = 'raro';
      assert.throws(() => new AgenteLlm({} as BaseDatos, { llm: {} } as unknown as Configuracion, {} as Conocimiento, {} as Historial, {} as PuertoModelo), /AGENTE_VALIDADOR/);
    } finally {
      if (antes === undefined) delete process.env['AGENTE_VALIDADOR'];
      else process.env['AGENTE_VALIDADOR'] = antes;
    }
  });
});

describe('C4: validarRespuesta con un modelo falso', () => {
  const entrada: EntradaValidador = {
    ultimosMensajesCliente: ['¿Cuánto dura el efecto del plan premium?'],
    enviadosRecientes: ['La asesoría tiene un costo de $300.000.'],
    estado: ESTADO_NADA,
    candidata: 'La asesoría tiene un costo de $300.000. ¿Te ayudo a agendar?',
  };
  const falso = (respuesta: RespuestaModelo | Error | 'nunca', registro: { opciones?: OpcionesModelo; herramientas?: number; mensajes?: MensajeModelo[] } = {}): PuertoModelo => ({
    completar(mensajes, herramientas, _plazo, opciones) {
      registro.opciones = opciones;
      registro.herramientas = herramientas.length;
      registro.mensajes = mensajes;
      if (respuesta === 'nunca') return new Promise(() => undefined);
      return respuesta instanceof Error ? Promise.reject(respuesta) : Promise.resolve(respuesta);
    },
  });

  it('va con temperatura 0, JSON, max_tokens bajo y sin herramientas; devuelve el veredicto', async () => {
    const registro: { opciones?: OpcionesModelo; herramientas?: number; mensajes?: MensajeModelo[] } = {};
    const v = await validarRespuesta(entrada, falso(veredicto({ ok: false, motivos: ['repite', 'no_responde'], explicacion: 'Repite el precio y no dice cuánto dura.' }), registro), AbortSignal.timeout(1000));
    assert.deepEqual(v, { ok: false, motivos: ['repite', 'no_responde'], explicacion: 'Repite el precio y no dice cuánto dura.' });
    assert.equal(registro.opciones?.temperatura, 0);
    assert.equal(registro.opciones?.formatoJson, true);
    assert.ok((registro.opciones?.maxTokens ?? 0) <= 200 && registro.opciones?.maxTokens === MAX_TOKENS_VALIDADOR);
    assert.equal(registro.herramientas, 0);
    // Sistema con los criterios y un solo mensaje con los datos en JSON.
    assert.equal(registro.mensajes?.[0]?.role, 'system');
    assert.match(String(registro.mensajes?.[0]?.content), /no_responde[\s\S]*repite[\s\S]*pregunta_lo_sabido[\s\S]*contradice_agenda[\s\S]*promesa_falsa[\s\S]*meta_texto[\s\S]*cortada[\s\S]*varias_preguntas/);
    const datos = JSON.parse(String(registro.mensajes?.[1]?.content)) as EntradaValidador;
    assert.deepEqual(datos.estado, ESTADO_NADA);
    assert.equal(datos.candidata, entrada.candidata);
  });

  it('ok:true sale sin motivos; los motivos que no son de C4 se descartan; ok:false sin ninguno es «sin veredicto» (R3-I, H-H)', async () => {
    assert.deepEqual(await validarRespuesta(entrada, falso(veredicto({ ok: true, motivos: ['repite'] })), AbortSignal.timeout(1000)), { ok: true, motivos: [], explicacion: '' });
    assert.deepEqual(leerVeredicto('{"ok": false, "motivos": ["raro", "cortada"], "explicacion": "x"}'), { ok: false, motivos: ['cortada'], explicacion: 'x' });
    // Antes valía como «incoherente» (un veto): con el validador encendido salía la plantilla.
    assert.equal(leerVeredicto('{"ok": false, "motivos": ["otro"]}'), null);
    assert.equal(leerVeredicto('{"ok": false}'), null);
    assert.equal(leerVeredicto('{"ok": false, "motivos": []}'), null);
    assert.equal(await validarRespuesta(entrada, falso(veredicto({ ok: false })), AbortSignal.timeout(1000)), null);
    // El JSON envuelto en ```json … ``` también se lee.
    assert.deepEqual(leerVeredicto('```json\n{"ok": true}\n```'), { ok: true, motivos: [], explicacion: '' });
  });

  it('en vivo: «¿cuánto vale la asesoría?» y luego «y el valor?»: repetir el valor NO es «repite»', async () => {
    // El modelo falso imita lo visto en sombra: marca «repite» porque el valor ya está en lo enviado.
    const registro: { mensajes?: MensajeModelo[] } = {};
    const caso: EntradaValidador = {
      ultimosMensajesCliente: ['y el valor?'],
      enviadosRecientes: ['La asesoría tiene un costo de $300.000 y se abona al servicio bajo términos y condiciones.'],
      estado: ESTADO_NADA,
      candidata: 'El valor de la asesoría es $300.000 y se abona al servicio bajo términos y condiciones 🌸',
    };
    const v = await validarRespuesta(caso, falso(veredicto({ ok: false, motivos: ['repite'], explicacion: 'Repite el precio.' }), registro), AbortSignal.timeout(1000));
    assert.equal(v?.ok, true, JSON.stringify(v));
    // Las instrucciones lo dicen (para el modelo real).
    assert.match(String(registro.mensajes?.[0]?.content), /vuelve a preguntar o pedir eso mismo \(«¿y el valor\?»/);
    // Con otro motivo además, el otro sigue.
    const conOtro = await validarRespuesta(caso, falso(veredicto({ ok: false, motivos: ['repite', 'cortada'], explicacion: 'x' })), AbortSignal.timeout(1000));
    assert.deepEqual(conOtro?.motivos, ['cortada']);
    // Si preguntó OTRA cosa y la candidata repite el precio, «repite» se queda.
    const otra = await validarRespuesta(entrada, falso(veredicto({ ok: false, motivos: ['repite'], explicacion: 'Repite el precio.' })), AbortSignal.timeout(1000));
    assert.deepEqual(otra?.motivos, ['repite']);
    assert.deepEqual(sinRepiteLoPedido({ ok: false, motivos: ['repite'], explicacion: '' }, { ultimosMensajesCliente: ['ok gracias'], candidata: 'El valor es $300.000.' }).motivos, ['repite'], 'sin pedir nada');
    assert.equal(sinRepiteLoPedido({ ok: false, motivos: ['repite'], explicacion: '' }, { ultimosMensajesCliente: ['me repites la dirección porfa'], candidata: 'Claro, la dirección es Cl. 1 # 2-3.' }).ok, true);
  });

  it('null (modo abierto) si falla, no responde a tiempo, se corta (finish_reason=length) o no devuelve el JSON pedido', async () => {
    assert.equal(await validarRespuesta(entrada, falso(new Error('caído')), AbortSignal.timeout(1000)), null);
    assert.equal(await validarRespuesta(entrada, falso('nunca'), AbortSignal.timeout(30)), null);
    assert.equal(await validarRespuesta(entrada, falso({ ...veredicto({ ok: true }), finishReason: 'length' }), AbortSignal.timeout(1000)), null);
    assert.equal(await validarRespuesta(entrada, falso(texto('Sí, está bien.')), AbortSignal.timeout(1000)), null);
    assert.equal(await validarRespuesta(entrada, falso(texto('{"motivos": []}')), AbortSignal.timeout(1000)), null);
    const vencido = AbortSignal.abort();
    assert.equal(await validarRespuesta(entrada, falso(veredicto({ ok: true })), vencido), null);
  });

  it('solo las 4 últimas enviadas; la corrección dice los motivos sin pedir que conteste a la revisión', () => {
    const m = mensajesValidador({ ...entrada, enviadosRecientes: ['1', '2', '3', '4', '5', '6'] });
    assert.deepEqual((JSON.parse(String(m[1]?.content)) as EntradaValidador).enviadosRecientes, ['3', '4', '5', '6']);
    const c = correccionDelValidador({ ok: false, motivos: ['repite', 'promesa_falsa'], explicacion: 'Promete una llamada.' });
    assert.match(c, /repite algo que ya le enviaste[\s\S]*promete un contacto/);
    assert.match(c, /No menciones esta revisión ni digas «entendido»/);
  });
});

describe('C5: AGENTE_VALIDADOR en redactar()', () => {
  const PROMESA = 'El plan premium relaja los músculos de expresión. El equipo te escribe para coordinar tu asesoría.';

  it('apagado: exactamente como hoy (una llamada, sin validador; la promesa de contacto se recorta)', async () => {
    const b = banco([texto(PROMESA)]);
    const r = await b.agente.redactar(peticion());
    assert.equal(b.llamadas.length, 1);
    assert.equal(r.texto, 'El plan premium relaja los músculos de expresión.');
    assert.ok(r.flags.includes('llm_promesa_contacto_quitada'));
    assert.ok(!r.flags.some((f) => f.startsWith('validador:')));
    assert.equal(r.llamadas, 1);
  });

  // R3-I (prueba sospechosa y H-H de -r4/verificador-r4b.md): la sombra solo se probaba con un
  // validador que lanza. También uno que tarda más que su plazo y basura que sí se puede leer como JSON: la respuesta es la
  // de apagado, sin cambiar, con la marca de «sin respuesta» (nunca un rechazo inventado).
  for (const [caso, paso] of [
    ['tarda más que su plazo', 'nunca'],
    ['{"ok":false} sin motivos', veredicto({ ok: false })],
    ['motivos desconocidos', veredicto({ ok: false, motivos: ['otro', 'raro'], explicacion: 'x' })],
    ['motivos como texto', veredicto({ ok: false, motivos: 'promesa_falsa' })],
    ['JSON sin «ok»', veredicto({ resultado: 'bien' })],
    ['«ok» nulo', veredicto({ ok: null, motivos: ['repite'] })],
  ] as [string, RespuestaModelo | 'nunca'][]) {
    it(`sombra con un validador que no da veredicto (${caso}): sale como apagado, con la marca`, async () => {
      const apagado = await banco([texto(PROMESA)]).agente.redactar(peticion());
      const b = banco([texto(PROMESA)], [paso], 'sombra');
      b.agente.plazoValidadorMs = 50;
      const r = await b.agente.redactar(peticion());
      assert.equal(r.texto, apagado.texto);
      assert.ok(r.flags.includes(FLAG_VALIDADOR_SIN_RESPUESTA), r.flags.join(','));
      assert.ok(!r.flags.some((f) => f.startsWith(PREFIJO_VALIDADOR_SOMBRA)), r.flags.join(','));
    });
  }

  it('encendido y ok: sin operaciones de texto (la promesa no se recorta: la juzga el validador)', async () => {
    const b = banco([texto(PROMESA)], [veredicto({ ok: true })], 'encendido');
    const r = await b.agente.redactar(peticion());
    assert.equal(r.texto, PROMESA);
    assert.ok(r.flags.includes(FLAG_VALIDADOR_OK));
    assert.ok(!r.flags.includes('llm_promesa_contacto_quitada'));
  });

  it('encendido y rechazo: UNA regeneración con los motivos como mensaje de SISTEMA, y se valida otra vez', async () => {
    const b = banco(
      [texto(PROMESA), texto('El plan premium relaja los músculos de expresión. Si quieres, te cuento cómo es la asesoría.')],
      [veredicto({ ok: false, motivos: ['promesa_falsa'], explicacion: 'Nadie le va a escribir.' }), veredicto({ ok: true })],
      'encendido',
    );
    const r = await b.agente.redactar(peticion());
    assert.equal(r.texto, 'El plan premium relaja los músculos de expresión. Si quieres, te cuento cómo es la asesoría.');
    assert.ok(r.flags.includes(`${PREFIJO_VALIDADOR_RECHAZO}promesa_falsa`) && r.flags.includes(FLAG_VALIDADOR_REGENERADA), r.flags.join(','));
    const regeneracion = b.llamadas.filter((l) => !l.validador)[1]!.mensajes;
    assert.equal(regeneracion.at(-1)?.role, 'system');
    assert.match(String(regeneracion.at(-1)?.content), /promete un contacto o una acción que no va a ocurrir/);
    assert.equal(regeneracion.at(-2)?.role, 'assistant');
    assert.equal(r.llamadas, 4);
    assert.equal(r.redactadoPor, 'modelo');
  });

  it('encendido y la regeneración también se rechaza: plantilla coherente con el estado (el texto del motor)', async () => {
    const b = banco(
      [texto(PROMESA), texto('Te escribimos pronto por aquí.')],
      [veredicto({ ok: false, motivos: ['promesa_falsa'] }), veredicto({ ok: false, motivos: ['promesa_falsa', 'no_responde'] })],
      'encendido',
    );
    const r = await b.agente.redactar(peticion());
    assert.equal(r.texto, RESPALDO);
    assert.equal(r.redactadoPor, 'reglas');
    assert.equal(r.historial, null);
    assert.ok(r.flags.includes(FLAG_VALIDADOR_PLANTILLA), r.flags.join(','));
  });

  it('encendido: lo regenerado pasa las guardas deterministas; si habla al revisor, plantilla', async () => {
    const b = banco([texto(PROMESA), texto('Entendido, te escribo de nuevo la respuesta: el plan premium relaja los músculos.')], [veredicto({ ok: false, motivos: ['promesa_falsa'] })], 'encendido');
    const r = await b.agente.redactar(peticion());
    assert.equal(r.texto, RESPALDO);
    assert.ok(r.flags.includes(FLAG_VALIDADOR_PLANTILLA));
  });

  it('encendido: si el validador no responde, sale con las operaciones de apagado (la promesa recortada), con su marca', async () => {
    // R4 (H4): antes salía la candidata cruda (modo abierto) y la promesa falsa llegaba al cliente.
    const r = await banco([texto(PROMESA)], [new Error('caído')], 'encendido').agente.redactar(peticion());
    assert.equal(r.texto, 'El plan premium relaja los músculos de expresión.');
    assert.ok(r.flags.includes('llm_promesa_contacto_quitada'), r.flags.join(','));
    assert.ok(r.flags.includes(FLAG_VALIDADOR_SIN_RESPUESTA));
  });

  it('encendido: la oferta de la Agenda de la IA ofrece horarios: si el validador rechaza las dos, sale la oferta del código', async () => {
    const oferta = { texto: 'Tengo estos espacios para tu asesoría:\n\n- el martes 17 de noviembre a las 9:00 a. m.\n\n¿Cuál prefieres?', inicios: ['2026-11-17T14:00:00.000Z'], ahora: new Date('2026-11-14T15:00:00Z') };
    const bueno = 'Claro 🌸 Tengo el martes 17 de noviembre a las 9:00 a. m. ¿Te sirve?';
    const b = banco([texto(bueno), texto(bueno)], [veredicto({ ok: false, motivos: ['repite'] }), veredicto({ ok: false, motivos: ['repite'] })], 'encendido');
    const r = await b.agente.redactar(peticion({ ofertaAgendaIa: oferta, texto: 'quiero agendar' }));
    assert.equal(r.texto, oferta.texto);
    // Lo que vio el validador: el estado con la oferta legible.
    const datos = JSON.parse(String(b.llamadas.find((l) => l.validador)?.mensajes[1]?.content)) as EntradaValidador;
    assert.equal(datos.estado.agenda, 'ofreciendo');
    assert.deepEqual(datos.estado.ofrecidas, ['el martes 17 de noviembre a las 9:00 a. m.']);
  });
});

describe('arreglos que valen también con el validador apagado', () => {
  it('F-09: finish_reason=length se trata como fallo (una corrección como mensaje de sistema), nunca se envía cortado', async () => {
    const b = banco([texto('El plan premium relaja los músculos de expresión y su efecto dura entre', 'length'), texto('El plan premium relaja los músculos de expresión.')]);
    const r = await b.agente.redactar(peticion());
    assert.equal(r.texto, 'El plan premium relaja los músculos de expresión.');
    assert.ok(r.flags.includes('llm_corregido_cortada'), r.flags.join(','));
    // Si la corrección también se corta: el respaldo.
    const otra = await banco([texto('Texto a medias que', 'length'), texto('Otra vez a medias que', 'length')]).agente.redactar(peticion());
    assert.equal(otra.texto, RESPALDO);
    assert.ok(otra.flags.includes('llm_rechazado_cortada'));
  });

  it('F-11: la corrección va como mensaje de SISTEMA y si el modelo le habla al revisor, no se envía', async () => {
    const b = banco([texto('El plan premium se aplica con 20 unidades.'), texto('Entendido, te escribo de nuevo: el plan premium relaja los músculos.')]);
    const r = await b.agente.redactar(peticion());
    const correccion = b.llamadas[1]!.mensajes;
    assert.equal(correccion.at(-1)?.role, 'system');
    assert.match(String(correccion.at(-1)?.content), /Revisión automática/);
    assert.notEqual(r.texto, 'Entendido, te escribo de nuevo: el plan premium relaja los músculos.');
    assert.ok(hablaAlRevisor('Entendido, te escribo de nuevo: el plan premium relaja los músculos.'));
    assert.ok(hablaAlRevisor('Claro, aquí va la respuesta corregida para ella: …'));
    assert.ok(!hablaAlRevisor('Claro, la asesoría dura unos 30 minutos.'));
    assert.ok(!hablaAlRevisor('Entendido 🌸 Te cuento: el plan premium relaja los músculos.'));
  });

  it('F-05: la guía del turno (texto del negocio) no se seudonimiza; solo se tapa el nombre del cliente', async () => {
    const guia = 'El lunes 16 de noviembre es festivo (Independencia de Cartagena). Referencia aprobada: «¡Mucho gusto, Laura! La sede queda cerca de Barrio Centro y te ofrezco el 17/11/2026 a las 9:00 a. m.»';
    const b = banco([texto('Claro.')]);
    await b.agente.redactar(peticion({ guia }));
    const sistema = String(b.llamadas[0]!.mensajes[0]!.content);
    assert.match(sistema, /Independencia de Cartagena/);
    assert.match(sistema, /Barrio Centro/);
    assert.match(sistema, /17\/11\/2026 a las 9:00 a\. m\./);
    assert.match(sistema, /¡Mucho gusto, \[NOMBRE\]!/);
    assert.ok(!sistema.includes('Laura'));
  });

  it('F-04: el historial guarda lo ENVIADO con sus horarios y su confirmación (solo el nombre tapado)', () => {
    const base = [{ rol: 'user' as const, texto: 'quiero agendar' }, { rol: 'assistant' as const, texto: 'lo que escribió el modelo' }];
    const oferta = historialConLoEnviado(base, 'Laura, tengo el martes 17 de noviembre a las 9:00 a. m. y el miércoles 18 de noviembre a las 2:00 p. m. ¿Cuál prefieres?', ['Laura Pérez']);
    assert.equal(oferta?.[1]?.texto, '[NOMBRE], tengo el martes 17 de noviembre a las 9:00 a. m. y el miércoles 18 de noviembre a las 2:00 p. m. ¿Cuál prefieres?');
    const confirmada = historialConLoEnviado(base, '¡Listo! 🌸 Tu asesoría quedó agendada para el martes 17 de noviembre a las 9:00 a. m. en la Cl. 1 # 2-3. Te esperamos.', ['Laura Pérez']);
    assert.match(confirmada?.[1]?.texto ?? '', /quedó agendada para el martes 17 de noviembre a las 9:00 a\. m\. en la Cl\. 1 # 2-3/);
    // Un dato que se le leyera (documento, correo) no entra en claro.
    const leido = historialConLoEnviado(base, 'Te confirmo: Laura Pérez, CC 1.000.000.001, laura@correo.co.', ['Laura Pérez']);
    assert.equal(leido?.[1]?.texto, 'Te confirmo: [NOMBRE], CC [NUMERO], [CORREO].');
    // Lo mismo para lo que respondió el código.
    const codigo = entradasDeCodigo('quiero agendar', 'Tengo el martes 17 de noviembre a las 9:00 a. m. ¿Te sirve?', ['Laura Pérez']);
    assert.equal(codigo?.[1]?.texto, 'Tengo el martes 17 de noviembre a las 9:00 a. m. ¿Te sirve?');
    // El precio no es un número de documento.
    assert.equal(textoDelNegocio('La asesoría cuesta $300.000 y se abona.', []), 'La asesoría cuesta $300.000 y se abona.');
  });

  it('F-03: la cita inventada se compara con el estado real (confirmada, apartada o nada)', () => {
    const dice = 'tu asesoria quedo agendada para el martes';
    assert.equal(citaInventadaSegunEstado(dice, 'nada'), true);
    assert.equal(citaInventadaSegunEstado(dice, 'confirmada'), false);
    assert.equal(citaInventadaSegunEstado(dice, 'apartada'), true);
    assert.equal(citaInventadaSegunEstado('te separe el martes a las 9', 'apartada'), false);
    assert.equal(citaInventadaSegunEstado('te separe el martes a las 9', 'nada'), true);
    const v = verificarSalida('¡Listo! Tu asesoría quedó agendada para el martes 17 de noviembre.', [], ASESORIA, '', undefined, { cita: 'confirmada' });
    assert.equal(v.ok, true);
    assert.equal(verificarSalida('¡Listo! Tu asesoría quedó agendada para el martes 17 de noviembre.', [], ASESORIA).motivo, 'cita_inventada');
    // El estado se deduce de lo que llega a redactar: el texto del motor o la reserva.
    assert.equal(estadoCitaDe({ respaldo: '¡Listo! 🌸 Tu asesoría quedó agendada para el martes 17 de noviembre a las 9:00 a. m.' }), 'confirmada');
    assert.equal(estadoCitaDe({ respaldo: 'Te separo el martes 17 de noviembre a las 9:00 a. m. 🌸 Para dejar tu cita agendada, compárteme…' }), 'apartada');
    assert.equal(estadoCitaDe({ respaldo: 'x', agenda: { reservaIa: { id: 'r1', inicio: '2026-11-17T14:00:00.000Z' } } as EstadoAgenda }), 'apartada');
    assert.equal(estadoCitaDe({ respaldo: 'x', citaConfirmada: true }), 'confirmada');
    assert.equal(estadoCitaDe({ respaldo: 'x' }), 'nada');
  });

  it('F-03 en redactar: tras la cita que confirmó la IA, repetirlo no sale como TEXTO_CITA («No puedo confirmar la cita…»)', async () => {
    const respaldo = '¡Listo! 🌸 Tu asesoría quedó agendada para el martes 17 de noviembre a las 9:00 a. m. en la Cl. 1 # 2-3. Te esperamos; si necesitas algo más, escríbenos por aquí.';
    // La cita del ejemplo es del martes: el reloj queda antes de ella (la prueba no debe vencer con la fecha real).
    const relojAntes = relojAgenda.ahora;
    relojAgenda.ahora = () => new Date('2026-11-16T15:00:00-05:00');
    const b = banco([texto('¡Listo! Tu asesoría quedó agendada para el martes 17 de noviembre a las 9:00 a. m. Te esperamos 🌸')]);
    let r: Awaited<ReturnType<typeof b.agente.redactar>>;
    try {
      r = await b.agente.redactar(peticion({ texto: 'sí', respaldo, traspaso: true }));
    } finally {
      relojAgenda.ahora = relojAntes;
    }
    assert.equal(r.texto, '¡Listo! Tu asesoría quedó agendada para el martes 17 de noviembre a las 9:00 a. m. Te esperamos 🌸');
    assert.ok(!/No puedo confirmar la cita/.test(r.texto));
    assert.ok(!r.flags.includes('llm_rechazado_cita_inventada'));
  });

  it('F-07 y F-17: un único separador que respeta abreviaturas y corta en palabras con tilde', () => {
    assert.deepEqual(frases('Te esperamos a las 8:00 a. m. en la Cl. 1 # 2-3 con el profesional. Trae tu documento.'), [
      'Te esperamos a las 8:00 a. m. en la Cl. 1 # 2-3 con el profesional.',
      'Trae tu documento.',
    ]);
    assert.deepEqual(frases('Atendemos de 2:00 p. m. a 6:00 p. m. en la Cra. 7. Escríbenos.'), ['Atendemos de 2:00 p. m. a 6:00 p. m. en la Cra. 7.', 'Escríbenos.']);
    assert.deepEqual(frases('Ese mismo día. Te paso con una asesora.'), ['Ese mismo día.', 'Te paso con una asesora.']);
    assert.equal(quitarTraspaso('Lo revisamos ese mismo día. Te paso con una asesora.'), 'Lo revisamos ese mismo día.');
    // Un emoji corta solo si sigue una frase nueva: quitar una no se lleva la de al lado.
    assert.equal(quitarFrasesConMarcador('¡Claro! 🌸 Te escribo al [TELEFONO]. Cualquier duda, aquí estoy.'), '¡Claro! 🌸 Cualquier duda, aquí estoy.');
    // tramosDe es el mismo separador.
    assert.deepEqual(tramosDe('Hola, día. El profesional te ve.').map((t) => t.frase), ['Hola, día.', 'El profesional te ve.']);
  });

  it('F-07 en sinPromesaDeAgenda: «día.» cierra frase y no se pierde la respuesta', () => {
    const r: Redaccion = { texto: 'Sí, se hace el mismo día. El equipo te confirma la cita por este chat.', escalar: false, marcar: false, motivo: null, nota: null, redactadoPor: 'modelo', flags: [], llamadas: 1, historial: null };
    const s = sinPromesaDeAgenda({ agenda: { enCurso: true, ofrecida: false, servicio: null, dia: null, hora: null, nombre: false } as EstadoAgenda, faltaParaAgendar: '¿Qué día te queda mejor?' }, r);
    assert.equal(s.texto, 'Sí, se hace el mismo día. ¿Qué día te queda mejor?');
  });

  it('F-01: quitar la promesa de contacto no deja colas huérfanas en minúscula', () => {
    const r = (t: string): Redaccion => ({ texto: t, escalar: false, marcar: false, motivo: null, nota: null, redactadoPor: 'modelo', flags: [], llamadas: 1, historial: null });
    const a = sinPromesaDeContacto({ respaldo: RESPALDO }, r('Entiendo 🌸 Una asesora te escribe mañana desde las 8:00 a. m. para terminar de agendar tu asesoría. Si tienes otra duda, aquí estoy.'));
    assert.equal(a.texto, 'Entiendo 🌸 Si tienes otra duda, aquí estoy.');
    const b = sinPromesaDeContacto({ respaldo: RESPALDO }, r('Claro, el equipo te escribe 🌸 para terminar de agendar tu asesoría.'));
    assert.equal(b.texto, RESPALDO);
    assert.ok(!/^para terminar/m.test(b.texto));
  });

  it('F-06: la memoria `agenda:nat` se calcula sobre lo ENVIADO, no sobre el borrador del motor', () => {
    const natural: ContextoNatural = {
      memoria: memoriaVacia(),
      textoCliente: '¿Qué es el plan premium?',
      encabezado: null,
      conAviso: false,
      costoAsesoriaCop: ASESORIA,
      nombre: null,
      nombreRecienDado: false,
      sinOferta: false,
      conocidos: {},
      pideInformacion: false,
      pidePrecio: false,
      pide: true,
      rechazo: false,
      primerMensaje: false,
    };
    // El borrador del motor decía el valor de la asesoría (p:1); lo enviado no lo dice.
    const delMotor = flagDeMemoria({ ...memoriaVacia(), m: 1, p: true });
    const flags = conMemoriaDeLoEnviado({ natural }, ['otra', delMotor], 'El plan premium relaja los músculos de expresión.');
    const memoria = memoriaDeFlags(flags);
    assert.equal(memoria?.p, false);
    assert.equal(memoria?.m, 1);
    assert.equal(flags.filter((f) => f.startsWith(PREFIJO_MEMORIA)).length, 1);
    assert.ok(flags.includes('otra'));
    // Y al revés: lo enviado dice el valor que el borrador no decía.
    const conPrecio = memoriaDeFlags(conMemoriaDeLoEnviado({ natural }, [flagDeMemoria({ ...memoriaVacia(), m: 1 })], 'La asesoría cuesta $300.000 y se abona al servicio.'));
    assert.equal(conPrecio?.p, true);
    // Sin contexto de naturalidad o sin memoria en el turno, nada cambia.
    assert.deepEqual(conMemoriaDeLoEnviado({}, ['a', delMotor], 'x'), ['a', delMotor]);
    assert.deepEqual(conMemoriaDeLoEnviado({ natural }, ['a'], 'x'), ['a']);
  });
});

describe('C4: el estado para el validador y la plantilla', () => {

  it('la plantilla: la oferta del código, el paso a persona, el texto del motor; nunca TEXTO_CITA tras una cita confirmada', () => {
    const r: Redaccion = { texto: 'malo', escalar: false, marcar: false, motivo: null, nota: null, redactadoPor: 'modelo', flags: ['llm'], llamadas: 2, historial: [] };
    assert.equal(plantillaCoherente({ respaldo: 'motor', ofertaAgendaIa: { texto: 'oferta', inicios: ['x'] } }, r, ESTADO_NADA).texto, 'oferta');
    // el traspaso es interno: la plantilla confirma su pedido sin anunciarle que la pasa.
    assert.match(plantillaCoherente({ respaldo: 'motor' }, { ...r, escalar: true }, ESTADO_NADA).texto, /quedó registrado/);
    assert.equal(plantillaCoherente({ respaldo: 'motor' }, r, ESTADO_NADA).texto, 'motor');
    const sinMotor = plantillaCoherente({ respaldo: '' }, r, { ...ESTADO_NADA, agenda: 'confirmada' });
    assert.equal(sinMotor.texto, TEXTO_CITA_YA_CONFIRMADA);
    assert.ok(!/No puedo confirmar la cita/.test(sinMotor.texto));
    assert.equal(sinMotor.redactadoPor, 'reglas');
    assert.ok(sinMotor.flags.includes(FLAG_VALIDADOR_PLANTILLA));
  });
});
