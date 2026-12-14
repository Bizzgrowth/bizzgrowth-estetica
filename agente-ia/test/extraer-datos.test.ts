/**
 * «Llenar con IA» de la ficha de Chatwoot, lado del agente (`POST /interno/extraer-datos`,
 * `src/http/extraer-datos.ts` y `src/llm/extraer-datos.ts`).
 *
 * Cada regla tiene una prueba que falla si se quita: la ruta va detrás del token de servicio y fuera de Caddy; al modelo
 * solo van los entrantes del cliente (sin privados, salientes, actividad, viejos, ni lo de menores o revocación); un
 * JSON mal formado da todo `null` y un valor que no está escrito en sus mensajes se descarta (nunca inventar); se
 * respeta el tope diario de tokens (el MISMO de los turnos, en la MISMA fila de `consumo_llm`); y el registro nunca
 * lleva los valores ni el texto.
 *
 * Auditoría («apto con correcciones»; sondas S1–S9 y B1–B3): una conversación de una menor o con la
 * autorización revocada se rechaza ENTERA (422) antes de llamar al modelo; la fecha solo vale con día, mes y año juntos;
 * el correo, entero; los números, unidos solo por miles; el remitente, el cliente; al modelo, solo las líneas con datos;
 * una extracción por conversación cada 10 minutos salvo mensajes nuevos; y un tope propio de tokens.
 *
 * Fallo 1963/1638/1676: con un cliente hombre, el modelo puso sus datos en «Acompañante» o no
 * llenó nada. El prompt es neutro: quien escribe es el o el cliente, hombre o mujer;
 * y el celular: por sí solo, el código solo toma el del formulario de
 * Meta; los demás números escritos son candidatos (línea por línea) y el modelo elige entre ellos; nunca un usuario.
 * Auditoría independiente (A1, A2, A3, A7): un tercero («mi marido», «para una amiga») no pasa a la
 * cliente; «Nequi 3109876543» no es su celular si el modelo no lo elige; «voy con mi mamá» es un acompañante; el filtro
 * del celular va por línea.
 *
 * Todo sintético: nombres, documentos y correos inventados ([EJEMPLO], .invalid). Ninguna prueba sale a la red.
 */
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { type INestApplication, Module } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { ControladorExtraerDatos, RUTA_EXTRAER_DATOS, validarPeticionExtraccion } from '../src/http/extraer-datos';
import { GuardiaServicioAgente } from '../src/http/prompt-interno';
import { ModeloLiteLlm, type Herramienta, type MensajeModelo, type OpcionesModelo, type PuertoModelo, type RespuestaModelo } from '../src/llm/cliente';
import { liquidarTokens, reservarTokens } from '../src/llm/consumo';
import {
  celularesDelCliente,
  celularesDelTexto,
  CLAVES_EXTRACCION,
  datosDelFormularioMeta,
  elegirCelular,
  ENCABEZADO_TEXTO,
  ErrorExtraccion,
  ExtractorDatos,
  leerPropuesta,
  lineasConDato,
  MAX_MENSAJES_CLIENTE,
  mensajesDelCliente,
  motivoParaRechazar,
  normalizarCelular,
  PROMPT_EXTRACCION,
  propuestaVacia,
  RESERVA_TOKENS_EXTRACCION,
  respuestasAPedidos,
  soloLoQueEscribio,
  textoDelCliente,
  VARIABLE_TOPE_EXTRACCION,
  VENTANA_EXTRACCION_MS,
  type RespuestaExtraccion,
} from '../src/llm/extraer-datos';
import { Configuracion } from '../src/nucleo/configuracion';
import type { MensajeHistorial } from '../src/turnos/historial-chatwoot';
import { basePGlite } from './apoyo';

const AHORA = Date.parse('2026-11-05T15:00:00Z');
const TOKEN = 'token-de-servicio-de-prueba-0123456789abcdef';

function mensaje(id: number, tipo: number, texto: string, o: Partial<MensajeHistorial> = {}): MensajeHistorial {
  return { id, tipo, privado: false, texto, creadoEnMs: AHORA - 3_600_000 + id, remitenteTipo: tipo === 0 ? 'contact' : 'user', remitenteId: '7', estado: 'sent', adjuntos: [], ...o };
}

/** Lo que escribió el cliente (inventado) y lo que el negocio respondió. */
const CONVERSACION: MensajeHistorial[] = [
  mensaje(1, 0, 'Hola, quiero una asesoría'),
  mensaje(2, 1, 'Con gusto. ¿Me regalas tu nombre completo y tu cédula?'),
  mensaje(3, 0, 'Me llamo Laura Marcela Ejemplo Prueba'),
  mensaje(4, 0, 'mi cédula es 1.000.000.001 y nací el 14 de marzo de 1990'),
  mensaje(5, 0, 'correo laura.ejemplo@ejemplo.invalid'),
  mensaje(6, 1, 'NOTA PRIVADA: la asesora anota algo', { privado: true }),
  mensaje(7, 0, 'NOTA PRIVADA DE CONTACTO', { privado: true }),
  mensaje(8, 2, 'Asignada a Asesora [EJEMPLO]'),
  mensaje(9, 3, 'Plantilla del widget'),
  mensaje(10, 0, 'MENSAJE VIEJO DE HACE 40 DIAS', { creadoEnMs: AHORA - 40 * 86_400_000 }),
  mensaje(11, 0, ''),
];

const RESPUESTA_BUENA = JSON.stringify({
  nombres: 'Laura Marcela',
  primer_apellido: 'Ejemplo',
  segundo_apellido: 'Prueba',
  tipo_documento: 'CC',
  documento: '1000000001',
  fecha_nacimiento: '1990-03-14',
  correo: 'laura.ejemplo@ejemplo.invalid',
  direccion: null,
});

/** El modelo de mentira: guarda lo que recibe y responde `contenido`. */
function modeloFalso(contenido: string | (() => never) = RESPUESTA_BUENA, uso = { entrada: 900, salida: 120 }) {
  const pedidos: { mensajes: MensajeModelo[]; herramientas: unknown[]; opciones: OpcionesModelo | undefined }[] = [];
  const modelo: PuertoModelo = {
    async completar(mensajes, herramientas, _plazo, opciones): Promise<RespuestaModelo> {
      pedidos.push({ mensajes, herramientas, opciones });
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

function montar(o: { mensajes?: MensajeHistorial[] | null | 'falla'; contenido?: string | (() => never); tokensDia?: number; entorno?: Record<string, string> } = {}) {
  const { modelo, pedidos } = modeloFalso(o.contenido);
  const lecturas: unknown[] = [];
  /** Lo que devuelve Chatwoot (se puede cambiar entre dos extracciones). */
  const leidos = { mensajes: o.mensajes };
  const chatwoot = {
    leerMensajes: async (conversacion: string, opciones: unknown) => {
      lecturas.push({ conversacion, opciones });
      if (leidos.mensajes === 'falla') throw new Error('Chatwoot respondió 500');
      return leidos.mensajes === undefined ? CONVERSACION : leidos.mensajes;
    },
  };
  const configuracion = { llm: { url: 'http://llm.invalid', clave: 'clave', modelo: 'agente', tokensDia: o.tokensDia ?? 2_000_000, turnosConversacion: 20 } };
  const extractor = new ExtractorDatos(chatwoot, base.db as never, configuracion as never, modelo);
  const reloj = { ahora: AHORA };
  extractor.ahoraMs = () => reloj.ahora;
  extractor.entorno = o.entorno ?? {};
  const registro: string[] = [];
  extractor.log = { log: (m: unknown) => void registro.push(String(m)), warn: (m: unknown) => void registro.push(String(m)) };
  return { extractor, pedidos, lecturas, registro, leidos, reloj };
}

/** La fila de `consumo_llm`, con los números como números (PGlite y pg devuelven los bigint distinto). */
const consumo = async () =>
  ((await base.db.query('SELECT llamadas, tokens_entrada, tokens_salida, tokens_reservados FROM consumo_llm')).rows as Record<string, unknown>[]).map((f) => ({
    llamadas: Number(f['llamadas']),
    tokens_entrada: Number(f['tokens_entrada']),
    tokens_salida: Number(f['tokens_salida']),
    tokens_reservados: Number(f['tokens_reservados']),
  }));

//*****************************************************************//
//****  La ruta: token de servicio y red interna                 ****//
//*****************************************************************//

describe('POST /interno/extraer-datos · token de servicio y red', () => {
  it('va detrás de GuardiaServicioAgente y el AppModule la registra con su extractor', () => {
    const guardias = Reflect.getMetadata(GUARDS_METADATA, ControladorExtraerDatos) as unknown[];
    assert.ok(guardias?.includes(GuardiaServicioAgente));
    assert.ok((Reflect.getMetadata('controllers', AppModule) as unknown[]).includes(ControladorExtraerDatos));
    assert.ok((Reflect.getMetadata('providers', AppModule) as unknown[]).includes(ExtractorDatos));
    assert.ok(RUTA_EXTRAER_DATOS.startsWith('interno/'), 'bajo /interno, como las demás rutas del CRM');
  });

  it('el proxy de producción no la expone y el contenedor solo publica en el anfitrión local (y nada en producción)', () => {
    const raiz = join(__dirname, '..', '..');
    const caddy = readFileSync(join(raiz, 'ops/produccion/Caddyfile'), 'utf8');
    assert.ok(!/agente/i.test(caddy) && !caddy.includes('extraer-datos') && !caddy.includes('/interno'), 'el proxy no enruta nada al agente');
    const compose = readFileSync(join(raiz, 'docker-compose.yml'), 'utf8');
    // El servicio `agente` (contenedor agente-ia), hasta el siguiente servicio.
    const servicio = /\n {2}agente:\n([\s\S]*?)\n(?= {2}\S)/.exec(compose)?.[1] ?? '';
    assert.ok(servicio, 'el servicio agente existe');
    assert.match(servicio, /ports:\n\s+- "\$\{BIND:-127\.0\.0\.1\}:/, 'solo se publica en BIND (127.0.0.1 por defecto)');
    const produccion = readFileSync(join(raiz, 'ops/produccion/docker-compose.produccion.yml'), 'utf8');
    assert.match(/\n {2}agente:\n([\s\S]*?)\n(?= {2}\S)/.exec(produccion)?.[1] ?? '', /ports: !reset \[\]/, 'en producción no publica nada');
  });

  it('valida el cuerpo: la conversación, solo dígitos', () => {
    for (const malo of [{}, { conversacion: '12/../1' }, { conversacion: '0' }, { conversacion: 'abc' }, null]) assert.throws(() => validarPeticionExtraccion(malo), JSON.stringify(malo));
    assert.equal(validarPeticionExtraccion({ conversacion: 42 }), '42');
  });

  describe('por HTTP', () => {
    let app: INestApplication;
    let url = '';
    const llamadas: string[] = [];
    let responde: () => Promise<RespuestaExtraccion> = async () => ({ propuestos: propuestaVacia(), llamadas: 0, tokens: 0, seudonimizado: true });

    before(async () => {
      @Module({
        controllers: [ControladorExtraerDatos],
        providers: [
          { provide: Configuracion, useValue: { crm: { token: TOKEN } } },
          {
            provide: ExtractorDatos,
            useValue: {
              extraer: (c: string) => {
                llamadas.push(c);
                return responde();
              },
            },
          },
        ],
      })
      class ModuloPrueba {}
      app = await NestFactory.create(ModuloPrueba, { logger: false });
      await app.listen(0, '127.0.0.1');
      url = `${(await app.getUrl()).replace('[::1]', '127.0.0.1')}/${RUTA_EXTRAER_DATOS}`;
    });
    after(async () => {
      await app?.close();
    });

    const pedir = (cabeceras: Record<string, string>, cuerpo: unknown = { conversacion: 42 }) =>
      fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...cabeceras }, body: JSON.stringify(cuerpo) });

    it('sin token, con otro, o con el mismo más un carácter: 401 y el extractor no se llama', async () => {
      llamadas.length = 0;
      const casos: Record<string, string>[] = [{}, { Authorization: 'Bearer otro-token-de-servicio-0123456789abcdef' }, { Authorization: `Bearer ${TOKEN}x` }, { Authorization: TOKEN.slice(1) }];
      for (const cabeceras of casos) {
        assert.equal((await pedir(cabeceras)).status, 401, JSON.stringify(cabeceras));
      }
      assert.deepEqual(llamadas, []);
    });

    it('con el token: 200 con lo propuesto; cuerpo inválido, 400; tope diario, 429 sin datos', async () => {
      llamadas.length = 0;
      responde = async () => ({ propuestos: { ...propuestaVacia(), nombres: 'Laura' }, llamadas: 1, tokens: 10, seudonimizado: true });
      const bien = await pedir({ Authorization: `Bearer ${TOKEN}` });
      assert.equal(bien.status, 200);
      assert.deepEqual(await bien.json(), { propuestos: { ...propuestaVacia(), nombres: 'Laura' }, llamadas: 1, tokens: 10, seudonimizado: true });
      assert.deepEqual(llamadas, ['42']);
      assert.equal((await pedir({ Authorization: `Bearer ${TOKEN}` }, { conversacion: '4/2' })).status, 400);
      responde = async () => {
        throw new ErrorExtraccion('tope_diario', 'Se alcanzó el tope diario de tokens del modelo.');
      };
      const tope = await pedir({ Authorization: `Bearer ${TOKEN}` });
      assert.equal(tope.status, 429);
      assert.equal(((await tope.json()) as { motivo: string }).motivo, 'tope_diario');
    });
  });
});

//*****************************************************************//
//****  Qué va al modelo: solo los entrantes del cliente      ****//
//*****************************************************************//

describe('extraer datos · solo los entrantes del cliente', () => {
  it('al modelo van solo sus mensajes con texto de los últimos 30 días; nada privado, saliente, actividad ni plantilla', async () => {
    const m = montar();
    await m.extractor.extraer('42');
    assert.equal(m.pedidos.length, 1);
    const enviado = m.pedidos[0]!.mensajes.map((x) => x.content).join('\n');
    // sus líneas salen, pero seudonimizadas: ni el nombre, ni la cédula, ni la fecha, ni el correo.
    for (const marcado of ['Me llamo [NOMBRE_1] [NOMBRE_2] [NOMBRE_3] [NOMBRE_4]', 'mi cédula es [DOC_1] y nací el [FECHA_1]', 'correo [CORREO_1]']) assert.ok(enviado.includes(marcado), `${marcado} en «${enviado}»`);
    for (const enClaro of ['Laura', 'Marcela', 'Ejemplo Prueba', '1.000.000.001', '1000000001', '14 de marzo de 1990', 'laura.ejemplo@ejemplo.invalid']) assert.ok(!enviado.includes(enClaro), `en claro: ${enClaro}`);
    for (const ajeno of ['nombre completo y tu cédula', 'NOTA PRIVADA', 'Asignada a', 'Plantilla del widget', 'MENSAJE VIEJO']) assert.ok(!enviado.includes(ajeno), ajeno);
    // Auditoría: lo que no puede llevar un dato no sale (filtrado por código).
    assert.ok(!enviado.includes('Hola, quiero una asesoría'), 'un saludo sin datos no sale al modelo');
    // La lectura: con el token de lectura (el del puerto), los últimos 30 días.
    assert.deepEqual(m.lecturas, [{ conversacion: '42', opciones: { ultimoConocido: null, desdeMs: AHORA - VENTANA_EXTRACCION_MS, tope: 200, plazoMs: 6_000 } }]);
    // Sin herramientas, con respuesta JSON y temperatura 0.
    assert.deepEqual(m.pedidos[0]!.herramientas, []);
    assert.deepEqual(m.pedidos[0]!.opciones, { formatoJson: true, maxTokens: 500, temperatura: 0 });
    assert.match(String(m.pedidos[0]!.mensajes[0]!.content), /JSON/, 'DeepSeek pide la palabra «json» en el prompt');
  });

  it('como mucho los últimos 100; en orden; sin repetir', () => {
    const muchos = Array.from({ length: 130 }, (_, i) => mensaje(i + 1, 0, `mensaje ${i + 1}`));
    const salida = mensajesDelCliente([...muchos].reverse().concat(muchos.slice(0, 5)), AHORA);
    assert.equal(salida.length, MAX_MENSAJES_CLIENTE);
    assert.deepEqual([salida[0]!.id, salida.at(-1)!.id], [31, 130]);
  });

  it('sin mensajes del cliente no se llama al modelo ni se gasta nada', async () => {
    const m = montar({ mensajes: [mensaje(1, 1, 'Hola, soy el negocio'), mensaje(2, 0, 'privado', { privado: true })] });
    const r = await m.extractor.extraer('42');
    assert.deepEqual(r, { propuestos: propuestaVacia(), llamadas: 0, tokens: 0, seudonimizado: true });
    assert.equal(m.pedidos.length, 0);
    assert.deepEqual(await consumo(), []);
  });

  it('sin token de lectura (503) o con Chatwoot caído (502): error claro y sin llamar al modelo', async () => {
    const sin = montar({ mensajes: null });
    await assert.rejects(sin.extractor.extraer('42'), (e: ErrorExtraccion) => e.motivo === 'sin_lectura' && e.estado === 503);
    const caido = montar({ mensajes: 'falla' });
    await assert.rejects(caido.extractor.extraer('42'), (e: ErrorExtraccion) => e.motivo === 'chatwoot' && e.estado === 502);
    assert.equal(sin.pedidos.length + caido.pedidos.length, 0);
  });
});

//*****************************************************************//
//****  Nunca inventar                                           ****//
//*****************************************************************//

describe('extraer datos · un JSON mal formado da null y nada se inventa', () => {
  it('lo que sí escribió pasa, normalizado (documento sin puntos, tipo en mayúscula)', async () => {
    const r = await montar().extractor.extraer('42');
    assert.deepEqual(r.propuestos, {
      ...propuestaVacia(),
      nombres: 'Laura Marcela',
      primer_apellido: 'Ejemplo',
      segundo_apellido: 'Prueba',
      tipo_documento: 'CC',
      documento: '1000000001',
      fecha_nacimiento: '1990-03-14',
      correo: 'laura.ejemplo@ejemplo.invalid',
    });
    assert.deepEqual([r.llamadas, r.tokens], [1, 1020]);
  });

  for (const [caso, contenido] of [
    ['texto que no es JSON', 'Claro, aquí tienes: nombres Laura'],
    ['JSON cortado', '{"nombres": "Laura", "documento": "10203'],
    ['solo espacios (DeepSeek reemplaza lo que no es JSON por espacios)', '     '],
    ['un arreglo', '["Laura"]'],
    ['texto antes del JSON', 'Respuesta: {"nombres": "Laura"}'],
  ] as const) {
    it(`${caso}: todo null`, async () => {
      const r = await montar({ contenido }).extractor.extraer('42');
      assert.deepEqual(r.propuestos, propuestaVacia());
      assert.equal(r.llamadas, 1, 'la llamada cuenta');
    });
  }

  it('el verificador: documento como número entero (con o sin puntos), tipo por su nombre, fecha por día, mes y año', () => {
    const texto = '- soy Ana Ejemplo, CC 52.123.456, nací el 3 de febrero del 88\n- mi celular es 3001234567';
    const p = { ...propuestaVacia(), nombres: 'Ana', primer_apellido: 'Ejemplo', tipo_documento: 'CC', documento: '52123456', fecha_nacimiento: '1988-02-03' };
    assert.deepEqual(soloLoQueEscribio(p, texto), p);
    assert.equal(soloLoQueEscribio({ ...p, documento: '1234567' }, texto).documento, null, 'un trozo del celular no es su documento');
    assert.equal(soloLoQueEscribio({ ...p, tipo_documento: 'CE' }, texto).tipo_documento, null);
    assert.equal(soloLoQueEscribio({ ...p, fecha_nacimiento: '1988-03-02' }, texto).fecha_nacimiento, null, 'día y mes cruzados');
    assert.equal(soloLoQueEscribio({ ...p, tipo_documento: 'CC' }, '- mi cédula de extranjería es 52123456').tipo_documento, null);
  });
});

//*****************************************************************//
//****  El tope diario de tokens                                 ****//
//*****************************************************************//

describe('extraer datos · el tope diario de tokens', () => {
  it('con el tope alcanzado no llama al modelo: 429 «tope_diario» y el consumo no cambia', async () => {
    const tope = 50_000;
    await base.db.query(`INSERT INTO consumo_llm (dia, tokens_entrada) VALUES ((now() AT TIME ZONE 'America/Bogota')::date, $1)`, [tope - 1_000]);
    const m = montar({ tokensDia: tope });
    await assert.rejects(m.extractor.extraer('42'), (e: ErrorExtraccion) => e.motivo === 'tope_diario' && e.estado === 429);
    assert.equal(m.pedidos.length, 0);
    assert.deepEqual(await consumo(), [{ llamadas: 0, tokens_entrada: tope - 1_000, tokens_salida: 0, tokens_reservados: 0 }]);
  });

  it('con hueco: aparta, llama y anota lo gastado en la MISMA fila del día que los turnos (la reserva se libera)', async () => {
    await base.db.query(`INSERT INTO consumo_llm (dia, llamadas, tokens_entrada, tokens_salida) VALUES ((now() AT TIME ZONE 'America/Bogota')::date, 5, 10000, 2000)`);
    await montar().extractor.extraer('42');
    assert.deepEqual(await consumo(), [{ llamadas: 6, tokens_entrada: 10_900, tokens_salida: 2_120, tokens_reservados: 0 }]);
  });

  it('si el modelo falla, la llamada y la reserva se liquidan igual y el error es claro', async () => {
    const m = montar({
      contenido: () => {
        throw new Error('el gateway del modelo respondió 500: {"echo":"Laura Marcela 1000000001"}');
      },
    });
    await assert.rejects(m.extractor.extraer('42'), (e: ErrorExtraccion) => e.motivo === 'modelo' && !e.message.includes('Laura'));
    assert.deepEqual(await consumo(), [{ llamadas: 1, tokens_entrada: 0, tokens_salida: 0, tokens_reservados: 0 }]);
  });

  it('la reserva cabe en un tope pequeño (nunca aparta más que el tope)', async () => {
    const m = montar({ tokensDia: RESERVA_TOKENS_EXTRACCION / 2 });
    await m.extractor.extraer('42');
    assert.equal(m.pedidos.length, 1);
  });
});

//*****************************************************************//
//**** Auditoría: B1, B3 y las sondas S1–S8 ****//
//*****************************************************************//

const entrante = (id: number, texto: string, o: Partial<MensajeHistorial> = {}) => mensaje(id, 0, texto, o);
const saliente = (id: number, texto: string) => mensaje(id, 1, texto);

describe('extraer datos · el remitente es el cliente (S8)', () => {
  it('un entrante de un usuario o de un bot no cuenta como del cliente; sin remitente, sí', () => {
    const ms = [entrante(1, 'Me llamo Usuaria Ejemplo', { remitenteTipo: 'user' }), entrante(2, 'Me llamo Bot Ejemplo', { remitenteTipo: 'agent_bot' }), entrante(3, 'Me llamo Ana Ejemplo', { remitenteTipo: null })];
    assert.deepEqual(
      mensajesDelCliente(ms, AHORA).map((m) => m.id),
      [3],
    );
  });
});

describe('extraer datos · al modelo solo las líneas que pueden llevar un dato', () => {
  it('por código: dígitos, @ y palabras que anuncian un dato (y la línea que sigue a «Mi nombre es:»); lo demás no sale', () => {
    assert.equal(lineasConDato('Hola, buenas tardes\nquiero saber el precio del servicio'), '');
    assert.equal(lineasConDato('Hola\nmi cédula es 52123456\nme interesa el servicio'), 'mi cédula es 52123456');
    assert.equal(lineasConDato('Mi nombre es:\nLaura Ejemplo\ny quiero el servicio'), 'Mi nombre es: / Laura Ejemplo');
    assert.equal(lineasConDato('correo: ana@ejemplo.invalid'), 'correo: ana@ejemplo.invalid');
  });

  it('lo que contesta a un mensaje del negocio que pedía datos sale entero (el nombre sin más); lo demás, no', () => {
    const ms = [
      entrante(1, 'Hola, quiero una asesoría'),
      saliente(2, '¿Me regalas tu nombre completo?'),
      entrante(3, 'Laura Marcela Ejemplo'),
      saliente(4, '¿Qué día te queda bien?'),
      entrante(5, 'El martes en la tarde'),
    ];
    assert.deepEqual([...respuestasAPedidos(ms)], [3]);
    assert.equal(textoDelCliente(mensajesDelCliente(ms, AHORA), respuestasAPedidos(ms)), '- Laura Marcela Ejemplo');
  });
});

describe('extraer datos · B3: la fecha, con día, mes y año juntos', () => {
  const fecha = (valor: string, texto: string) => soloLoQueEscribio({ ...propuestaVacia(), fecha_nacimiento: valor }, texto).fecha_nacimiento;

  it('S1 y S1b: piezas sueltas (en mensajes distintos o en el mismo) no son una fecha', () => {
    assert.equal(fecha('1990-03-02', '- Hola, quiero 2 sesiones de plan mensual\n- Puedo a las 3 de la tarde\n- Nací en 1990'), null, 'S1');
    assert.equal(fecha('1990-12-05', '- cuanto vale? me dijeron 90 mil\n- tengo 5 hijos y el 12 voy'), null, 'S1b');
    assert.equal(fecha('1990-03-14', '- nací en marzo de 1990, el 14'), null, 'el día suelto');
    assert.equal(fecha('1988-02-03', '- nací en el 88\n- el 3 de febrero'), null, 'el año de dos cifras, suelto');
    assert.equal(fecha('1990-03-14', '- nací el 14 de marzo\n- de 1990'), null, 'en dos mensajes');
  });

  it('las formas válidas, en un mismo mensaje y seguidas; el año de dos cifras solo pegado al día y al mes', () => {
    for (const [valor, texto] of [
      ['1990-03-14', '- nací el 14 de marzo de 1990'],
      ['1990-03-14', '- 14 marzo 1990'],
      ['1988-02-03', '- nací el 3 de febrero del 88'],
      ['1990-03-14', '- 14/03/1990'],
      ['1990-03-04', '- 4/3/1990'],
      ['1988-02-03', '- 03/02/88'],
      ['1990-03-14', '- 14-03-1990'],
      ['1990-03-14', '- 1990-03-14'],
      ['1990-03-14', '- 14031990'],
      ['1990-09-14', '- 14 de sept de 1990'],
    ] as const) {
      assert.equal(fecha(valor, texto), valor, texto);
    }
    assert.equal(fecha('1990-03-14', '- 140390'), null, 'el año de dos cifras no vale sin separadores');
    assert.equal(fecha('1990-03-14', '- 114/03/1990'), null, 'el día es otro número');
  });
});

describe('extraer datos · el correo, entero (S2)', () => {
  it('un trozo o un correo recortado no pasa; entero (con punto final o en mayúsculas), sí', () => {
    const correo = (valor: string, texto: string) => soloLoQueEscribio({ ...propuestaVacia(), correo: valor }, texto).correo;
    const texto = '- mi correo es mariaperez@ejemplo.test.';
    assert.equal(correo('aperez@ejemplo.test', texto), null);
    assert.equal(correo('mariaperez@gmail.co', texto), null);
    assert.equal(correo('mariaperez@ejemplo.test', texto), 'mariaperez@ejemplo.test');
    assert.equal(correo('MariaPerez@Gmail.com', '- MARIAPEREZ@GMAIL.COM'), 'MariaPerez@Gmail.com');
  });
});

describe('extraer datos · los números se unen solo por miles (S3, S4)', () => {
  it('un celular partido o una fecha no se vuelven un documento; una cédula por miles, sí', () => {
    const doc = (valor: string, texto: string) => soloLoQueEscribio({ ...propuestaVacia(), documento: valor }, texto).documento;
    assert.equal(doc('3001234567', '- me pueden llamar al 300 123 4567, mi cédula se la doy luego'), null, 'S3');
    assert.equal(doc('15102026', '- la cita el 15 10 2026'), null, 'S4');
    assert.equal(doc('15102026', '- la cita el 15-10-2026'), null, 'S4 con guiones');
    assert.equal(doc('1000000001', '- CC 1.000.000.001'), '1000000001');
    assert.equal(doc('52123456', '- cédula 52 123 456'), '52123456');
    assert.equal(doc('1000000001', '- CC 1000000001'), '1000000001');
  });
});

describe('extraer datos · límite de uso por conversación', () => {
  it('sin límite por conversación: cada pulsación vuelve a leer y llama al modelo, aunque el cliente no haya escrito nada nuevo', async () => {
    const m = montar();
    await m.extractor.extraer('42');
    await m.extractor.extraer('42');
    await m.extractor.extraer('42');
    assert.equal(m.pedidos.length, 3);
  });

  it('si el modelo falla, no cuenta: se puede reintentar enseguida', async () => {
    let veces = 0;
    const m = montar({
      contenido: (() => {
        if (veces++ === 0) throw new Error('el gateway del modelo respondió 500');
      }) as () => never,
    });
    await assert.rejects(m.extractor.extraer('42'), (e: ErrorExtraccion) => e.motivo === 'modelo');
    await m.extractor.extraer('42');
    assert.equal(m.pedidos.length, 2);
  });
});

describe('extraer datos · el tope propio de la extracción (LLM_TOKENS_DIA_EXTRACCION)', () => {
  it('por defecto, el 5 % de LLM_TOKENS_DIA; la variable lo cambia (nunca más que el global); un valor raro, el 5 %', () => {
    assert.equal(montar({ tokensDia: 2_000_000 }).extractor.topeExtraccion(), 100_000);
    assert.equal(montar({ tokensDia: 2_000_000, entorno: { [VARIABLE_TOPE_EXTRACCION]: '30000' } }).extractor.topeExtraccion(), 30_000);
    assert.equal(montar({ tokensDia: 20_000, entorno: { [VARIABLE_TOPE_EXTRACCION]: '30000' } }).extractor.topeExtraccion(), 20_000);
    assert.equal(montar({ tokensDia: 2_000_000, entorno: { [VARIABLE_TOPE_EXTRACCION]: 'mucho' } }).extractor.topeExtraccion(), 100_000);
  });

  it('alcanzado: 429 «tope_extraccion» sin llamar al modelo, aunque el tope global tenga hueco', async () => {
    const m = montar({ entorno: { [VARIABLE_TOPE_EXTRACCION]: '1500' } });
    await m.extractor.extraer('42');
    await assert.rejects(m.extractor.extraer('43'), (e: ErrorExtraccion) => e.motivo === 'tope_extraccion' && e.estado === 429);
    assert.equal(m.pedidos.length, 1);
    assert.deepEqual(await consumo(), [{ llamadas: 1, tokens_entrada: 900, tokens_salida: 120, tokens_reservados: 0 }], 'en la base, solo la primera');
  });
});

//*****************************************************************//
//****  El registro                                              ****//
//*****************************************************************//

describe('extraer datos · el registro no lleva valores ni texto', () => {
  const VALORES = ['Laura', 'Marcela', 'Ejemplo', 'Prueba', '1000000001', '1.000.000.001', 'laura.ejemplo', '1990', 'marzo', 'asesoría', 'Hola'];

  it('dice la conversación, los campos encontrados y los tokens; nunca un valor ni un trozo de sus mensajes', async () => {
    const m = montar();
    await m.extractor.extraer('42');
    const todo = m.registro.join('\n');
    assert.equal(m.registro.length, 1);
    assert.match(todo, /conversación 42/);
    assert.match(todo, /nombres, primer_apellido, segundo_apellido, tipo_documento, documento, fecha_nacimiento, correo/);
    assert.match(todo, /1020 tokens \(900 de entrada, 120 de salida\)/);
    for (const v of VALORES) assert.ok(!todo.includes(v), `el registro lleva «${v}»`);
  });

  it('tampoco cuando descarta lo inventado, cuando el JSON no vale o cuando el modelo falla con un eco de lo enviado', async () => {
    const registros: string[] = [];
    const inventa = montar({ contenido: JSON.stringify({ nombres: 'Laura Marcela', primer_apellido: 'Inventado' }) });
    await inventa.extractor.extraer('42');
    registros.push(...inventa.registro);
    const roto = montar({ contenido: '{"nombres": "Laura' });
    await roto.extractor.extraer('42');
    registros.push(...roto.registro);
    const falla = montar({
      contenido: () => {
        throw new Error('el gateway del modelo respondió 400: Laura Marcela 1000000001');
      },
    });
    await assert.rejects(falla.extractor.extraer('42'));
    registros.push(...falla.registro);
    const todo = registros.join('\n');
    assert.match(todo, /descartados por no estar en sus mensajes: primer_apellido/);
    assert.match(todo, /sin la forma pedida/);
    for (const v of [...VALORES, 'Inventado']) assert.ok(!todo.includes(v), `el registro lleva «${v}»`);
  });
});

//*****************************************************************//
//****  El cliente del gateway: respuesta JSON sin herramientas  ****//
//*****************************************************************//

describe('cliente del gateway · la petición de la extracción', () => {
  const fetchOriginal = globalThis.fetch;
  after(() => {
    globalThis.fetch = fetchOriginal;
  });

  async function cuerpoEnviado(herramientas: Herramienta[], opciones?: OpcionesModelo): Promise<Record<string, unknown>> {
    let cuerpo = '';
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      cuerpo = String(init?.body ?? '');
      return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '{}' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200 });
    }) as typeof fetch;
    const configuracion = { llm: { url: 'http://llm-gateway:4000', clave: 'sk-prueba', modelo: 'agente' } } as unknown as Configuracion;
    await new ModeloLiteLlm(configuracion).completar([{ role: 'user', content: 'x' }], herramientas, new AbortController().signal, opciones);
    globalThis.fetch = fetchOriginal;
    return JSON.parse(cuerpo) as Record<string, unknown>;
  }

  it('con formatoJson y sin herramientas: response_format json_object, temperatura 0, 500 de salida, sin tools ni tool_choice', async () => {
    const c = await cuerpoEnviado([], { formatoJson: true, maxTokens: 500, temperatura: 0 });
    assert.deepEqual(c['response_format'], { type: 'json_object' });
    assert.equal(c['temperature'], 0);
    assert.equal(c['max_tokens'], 500);
    assert.ok(!('tools' in c) && !('tool_choice' in c));
    assert.deepEqual(c['thinking'], { type: 'disabled' });
  });

  it('la petición de los turnos no cambia: con herramientas, tool_choice, 400 de salida y sin response_format', async () => {
    const herramientas: Herramienta[] = [{ type: 'function', function: { name: 'buscar_conocimiento', description: 'x', parameters: { type: 'object' } } }];
    const c = await cuerpoEnviado(herramientas);
    assert.deepEqual(Object.keys(c), ['model', 'messages', 'tools', 'tool_choice', 'temperature', 'max_tokens', 'thinking']);
    assert.equal(c['tool_choice'], 'auto');
    assert.equal(c['max_tokens'], 400);
    assert.equal(c['temperature'], 0.3);
  });
});

//*****************************************************************//
//**** Fallo 1963/1638/1676: cliente hombre (H1) ****//
//*****************************************************************//

/** El pedido de la IA en la 1963 (su forma; los datos, inventados). */
const PIDE_DATOS_1963 = '¿Me compartes tu nombre completo, tipo y número de documento, fecha de nacimiento y correo?';
const DATOS_1963 = 'la revisión Ejemplo\nCédula 80123456\n29 de julio de 1981\nandres.ejemplo@ejemplo.invalid';
/** Lo que devolvió el modelo en el 1.er clic de la 1963: solo el acompañante. */
const CLIENTE_1963 = { ...propuestaVacia(), nombres: 'la revisión', primer_apellido: 'Ejemplo', tipo_documento: 'CC', documento: '80123456' };

describe('Llenar con IA · fallo 1963/1638/1676: el prompt es neutro', () => {
  it('«el o el cliente (puede ser hombre o mujer)»; sin «SÍ MISMA», sin «un cliente», sin «el cliente» a secas', () => {
    assert.ok(!/s[ií] misma/i.test(PROMPT_EXTRACCION), 'SÍ MISMA');
    assert.ok(!/un cliente/i.test(PROMPT_EXTRACCION), 'un cliente');
    for (const t of [PROMPT_EXTRACCION, ENCABEZADO_TEXTO]) assert.ok(!/(?<!o )\bla cliente\b/i.test(t), t.slice(0, 60));
    assert.match(PROMPT_EXTRACCION, /el o el cliente \(puede ser hombre o mujer\)/);
    assert.match(PROMPT_EXTRACCION, /SUYOS, aunque el nombre sea de hombre o de mujer, salvo que diga claramente que son de otra persona/);
    assert.match(PROMPT_EXTRACCION, /celular: el número de celular que da como suyo/);
    assert.match(PROMPT_EXTRACCION, /"fecha_nacimiento":null,"celular":null,"correo":null/, 'el celular, en el orden de la ficha');
  });

  it('lo que sale al modelo lleva el encabezado neutro', async () => {
    const m = montar();
    await m.extractor.extraer('42');
    assert.ok(String(m.pedidos[0]!.mensajes[1]!.content).startsWith(`${ENCABEZADO_TEXTO}\n- `));
  });

  it('la clave celular va después de fecha_nacimiento (orden de la ficha)', () => {
    assert.equal(CLAVES_EXTRACCION.indexOf('celular'), CLAVES_EXTRACCION.indexOf('fecha_nacimiento') + 1);
  });
});

//*****************************************************************//
//**** (H2): el celular que escribió, por código ****//
//*****************************************************************//

describe('Llenar con IA · el celular que escribió', () => {
  it('los formatos: con espacios, guiones, puntos, paréntesis, +57 o 57; normalizado a 10 cifras', () => {
    for (const t of ['3001234567', '300 123 4567', '(300) 123-4567', '300.123.4567', '300-123-4567', '+57 300 1234567', '+573001234567', '57 3001234567', '(+57) 300 123 4567', 'mi cel es 300 1234567.']) {
      assert.deepEqual(celularesDelTexto(t), ['3001234567'], t);
    }
  });

  it('uno de otro país, solo con «+» (8 a 15 cifras): «+<cifras>»', () => {
    assert.deepEqual(celularesDelTexto('+1 (305) 555-0101'), ['+13055550101']);
    assert.deepEqual(celularesDelTexto('+34 612 345 678'), ['+34612345678']);
    assert.deepEqual(celularesDelTexto('+44 300 123 4567'), ['+443001234567'], 'no se vuelve uno de Colombia');
    assert.deepEqual(celularesDelTexto('13055550101'), [], 'sin «+», no');
  });

  it('no es un celular: una cédula de 10 cifras que empieza por 1, un fijo, un precio, una fecha, un número más largo', () => {
    for (const t of ['mi cédula es 1000000001', 'CC 1.000.000.001', '+57 601 2345678', 'cuesta $300.000', '$3.500.000', '+15.000.000', 'el servicio + 15.000.000', 'el 15/10/2026 a las 3:00', '30012345678', '5730012345678', 'nací el 29 de julio de 1981']) {
      assert.deepEqual(celularesDelTexto(t), [], t);
    }
    assert.deepEqual(celularesDelTexto('CC 1000000001 cel 3001234567'), ['3001234567'], 'junto a la cédula, solo el celular');
  });

  it('A7: la línea que sigue a una que anuncia el número de otra persona tampoco cuenta', () => {
    assert.deepEqual(celularesDelTexto('El número de mi esposo es:\n3109876543\nel mío es 3001234567'), ['3001234567']);
    assert.deepEqual(celularesDelTexto('Te paso el celular de mi mamá\n\n310 987 6543'), [], 'aunque haya una línea en blanco');
    assert.deepEqual(celularesDelTexto('voy con mi mamá\nmi cel 3001234567'), ['3001234567'], 'una mención sin anunciar un número no tapa la línea siguiente');
    assert.deepEqual(celularesDelTexto('el celular de mi esposo es 3109876543\nmi cel 3001234567'), ['3001234567'], 'si el número va en la misma línea, la siguiente vale');
  });

  it('elegir (A2): el del modelo si es del formulario o un candidato; si no, o en null, el del formulario; sin formulario, null', () => {
    assert.equal(elegirCelular(null, ['3001234567'], null), null, 'un candidato del chat no se toma sin el modelo');
    assert.equal(elegirCelular(null, ['3001234567'], '300 123 4567'), '3001234567');
    assert.equal(elegirCelular(null, ['3001234567', '3107654321'], '+57 310 765 4321'), '3107654321');
    assert.equal(elegirCelular(null, ['3001234567', '3107654321'], '3209998877'), null, 'uno que no es candidato');
    assert.equal(elegirCelular(null, [], '3001234567'), null, 'sin candidatos, nunca el del modelo');
    assert.equal(elegirCelular('3009990000', [], null), '3009990000', 'el del formulario, por código');
    assert.equal(elegirCelular('3009990000', ['3107654321'], '3107654321'), '3107654321', 'el modelo elige el escrito en el chat');
    assert.equal(elegirCelular('3009990000', ['3107654321'], null), '3009990000');
    assert.equal(elegirCelular('3009990000', ['3107654321'], '3209998877'), '3009990000');
  });

  it('A2: «Ya transferí al Nequi 3109876543 que me dieron» con el modelo en null: null (de quién es un número es juicio)', async () => {
    const m = montar({ mensajes: [entrante(1, 'Ya transferí al Nequi 3109876543 que me dieron')], contenido: JSON.stringify(propuestaVacia()) });
    const r = await m.extractor.extraer('42');
    assert.equal(m.pedidos.length, 1, 'con un número fuera del formulario se pregunta al modelo');
    assert.equal(r.propuestos.celular, null);
  });

  it('A2: un número suelto que el modelo elige: ese; si el modelo falla, error como siempre (sin formulario)', async () => {
    const ms = [saliente(1, '¿Me regalas un número de contacto?'), entrante(2, '3000000881')];
    assert.equal((await montar({ mensajes: ms, contenido: JSON.stringify({ ...propuestaVacia(), celular: '3000000881' }) }).extractor.extraer('42')).propuestos.celular, '3000000881');
    const falla = montar({
      mensajes: ms,
      contenido: () => {
        throw new Error('500');
      },
    });
    await assert.rejects(falla.extractor.extraer('42'), (e: ErrorExtraccion) => e.motivo === 'modelo');
  });

  it('nunca un usuario ni nada que no sea un número: la forma y el verificador lo descartan', () => {
    for (const v of ['andres_ejemplo', '@andres.ejemplo', 'la revisión Ejemplo', '1000000001', '3001234567 3107654321', 'chatwoot:1887']) {
      assert.equal(normalizarCelular(v), null, v);
      assert.equal(leerPropuesta(JSON.stringify({ celular: v })).propuestos.celular, null, v);
    }
    assert.equal(leerPropuesta(JSON.stringify({ celular: '300 123 4567' })).propuestos.celular, '3001234567');
    assert.equal(leerPropuesta(JSON.stringify({ celular: 3001234567 })).propuestos.celular, '3001234567', 'como entero, también');
    const texto = '- mi celular es 300 123 4567';
    assert.equal(soloLoQueEscribio({ ...propuestaVacia(), celular: '3001234567' }, texto).celular, '3001234567');
    assert.equal(soloLoQueEscribio({ ...propuestaVacia(), celular: '3209998877' }, texto).celular, null, 'no está escrito');
  });

  it('1676: el celular escrito al pedido sale si el modelo lo elige; si el modelo da todo null, null (A2)', async () => {
    const mensajes = [
      saliente(1, 'Para agendar envíanos: NOMBRE COMPLETO, NÚMERO DE DOCUMENTO, FECHA DE NACIMIENTO, CORREO y CELULAR'),
      entrante(2, 'ANDRÉS EJEMPLO PRUEBA\n80123456\n29/07/1981\nandres.ejemplo@ejemplo.invalid\n300 123 4567'),
    ];
    const elige = await montar({ mensajes, contenido: JSON.stringify({ ...propuestaVacia(), celular: '300 123 4567' }) }).extractor.extraer('1676');
    assert.equal(elige.propuestos.celular, '3001234567');
    const nulo = await montar({ mensajes, contenido: JSON.stringify(propuestaVacia()) }).extractor.extraer('1676');
    assert.deepEqual(nulo.propuestos, propuestaVacia());
    const otro = await montar({ mensajes, contenido: JSON.stringify({ ...propuestaVacia(), celular: '80123456' }) }).extractor.extraer('1676');
    assert.equal(otro.propuestos.celular, null, 'un documento no es un celular');
  });

  it('varios celulares distintos: el que elige el modelo entre ellos; uno inventado o ninguno, null', async () => {
    const mensajes = [entrante(1, 'Me llamo la revisión Ejemplo, mi cel 300 123 4567'), entrante(2, 'o mejor al +57 310 765 4321, ese es el mío')];
    const conModelo = (celular: string | null) => montar({ mensajes, contenido: JSON.stringify({ ...propuestaVacia(), nombres: 'la revisión', primer_apellido: 'Ejemplo', celular }) }).extractor.extraer('42');
    assert.equal((await conModelo('310 765 4321')).propuestos.celular, '3107654321');
    assert.equal((await conModelo('3001234567')).propuestos.celular, '3001234567');
    assert.equal((await conModelo('3209998877')).propuestos.celular, null);
    assert.equal((await conModelo(null)).propuestos.celular, null);
  });

  it('el registro dice «celular», nunca el número', async () => {
    const m = montar({ mensajes: [entrante(1, 'Me llamo la revisión Ejemplo, mi cel 300 123 4567')], contenido: JSON.stringify({ ...propuestaVacia(), nombres: 'la revisión', primer_apellido: 'Ejemplo', celular: '300 123 4567' }) });
    await m.extractor.extraer('42');
    const todo = m.registro.join('\n');
    assert.match(todo, /nombres, primer_apellido, celular;/);
    for (const v of ['3001234567', '300 123 4567', '4567', 'la revisión']) assert.ok(!todo.includes(v), `el registro lleva «${v}»`);
  });
});

//*****************************************************************//
//**** Auditoría independiente: A1 y A3 ****//
//*****************************************************************//

describe('Llenar con IA · A1: el formulario de otra persona no se lee', () => {
  it('DE_OTRA_PERSONA, ampliado: «mi señora», «para mi marido», «una amiga», «un amigo», «mi nuera»… (el formulario no se lee)', () => {
    for (const quien of ['mi señora', 'para mi marido', 'una amiga', 'un amigo', 'mi nuera', 'mi compañera', 'mi nieto']) {
      assert.deepEqual(datosDelFormularioMeta(`Te paso los datos de ${quien}:\nNombre: Rosa Ejemplo\nCédula: 41234567\nCorreo: rosa@ejemplo.invalid`), propuestaVacia(), quien);
    }
  });
});
