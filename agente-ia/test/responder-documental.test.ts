/**
 * Asistente de documentos (P7), lado del agente: `POST /interno/documental/responder`
 * (`src/http/responder-documental.ts` y `src/llm/responder-documental.ts`).
 *
 * La ruta va detrás del token de servicio; la petición se valida por código; el modelo solo ve los documentos que mandó
 * el CRM; una respuesta sin cita a un documento enviado se cambia por «no está en los documentos»; se respetan el tope
 * propio y el diario; y el registro nunca lleva la pregunta, los títulos ni la respuesta.
 *
 * Todo sintético. Ninguna prueba sale a la red: el modelo es falso y la base, un objeto en memoria.
 */
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { type INestApplication, Module } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { DOCUMENTOS_POR_PREGUNTA, RUTA_AGENTE_DOCUMENTAL, type PeticionAgenteDocumental, type RespuestaAgenteDocumental } from '../src/comun/contratos';
import { ControladorResponderDocumental } from '../src/http/responder-documental';
import { GuardiaServicioAgente } from '../src/http/prompt-interno';
import type { MensajeModelo, OpcionesModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import {
  AsistenteDocumentalAgente,
  ErrorDocumental,
  leerRespuestaDocumental,
  mensajeDocumental,
  PROMPT_DOCUMENTAL,
  SIN_RESPUESTA_DOCUMENTAL,
  validarPeticionDocumental,
  VARIABLE_TOPE_DOCUMENTAL,
} from '../src/llm/responder-documental';
import { Configuracion } from '../src/nucleo/configuracion';

const TOKEN = 'token-de-servicio-de-prueba-0123456789abcdef';
const PREGUNTA = '¿Cuál es la vigencia del permiso?';

const PETICION: PeticionAgenteDocumental = {
  pregunta: PREGUNTA,
  hoy: '2026-11-27',
  documentos: [
    {
      ref: 'D1',
      titulo: 'Permiso sede principal',
      categoria: 'Permiso',
      fechaExpedicion: '2025-03-01',
      fechaVencimiento: '2027-03-01',
      estado: 'Vigente',
      descripcion: 'Distintivo de permiso de la sede.',
      texto: 'El permiso tiene vigencia de dos años desde su expedición.',
    },
    { ref: 'D2', titulo: 'Póliza de responsabilidad civil', categoria: 'Pólizas', fechaExpedicion: null, fechaVencimiento: '2026-12-10', estado: 'Por vencer', descripcion: null, texto: null },
  ],
};

/** El modelo de mentira: guarda lo que recibe y responde `contenido`. */
function modeloFalso(contenido: string | (() => never), uso = { entrada: 800, salida: 90 }, finishReason: string | null = 'stop') {
  const pedidos: { mensajes: MensajeModelo[]; herramientas: unknown[]; opciones: OpcionesModelo | undefined }[] = [];
  const modelo: PuertoModelo = {
    async completar(mensajes, herramientas, _plazo, opciones): Promise<RespuestaModelo> {
      pedidos.push({ mensajes, herramientas, opciones });
      if (typeof contenido === 'function') contenido();
      return { mensaje: { role: 'assistant', content: contenido as string }, tokensEntrada: uso.entrada, tokensSalida: uso.salida, finishReason };
    },
  };
  return { modelo, pedidos };
}

/** La fila de `consumo_llm` en memoria: lo justo para `reservarTokens` y `liquidarTokens`. */
function baseFalsa() {
  const fila = { reservados: 0, entrada: 0, salida: 0, llamadas: 0 };
  const db = {
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes('INSERT INTO consumo_llm')) {
        const [tokens, tope] = params as number[];
        if (fila.entrada + fila.salida + fila.reservados + tokens! > tope!) return { rows: [] };
        fila.reservados += tokens!;
        return { rows: [{ dia: '2026-11-27' }] };
      }
      if (sql.includes('UPDATE consumo_llm')) {
        const [, reserva, llamadas, entrada, salida] = params as number[];
        fila.reservados = Math.max(0, fila.reservados - reserva!);
        fila.llamadas += llamadas!;
        fila.entrada += entrada!;
        fila.salida += salida!;
        return { rows: [] };
      }
      throw new Error(`consulta inesperada: ${sql}`);
    },
  };
  return { db, fila };
}

function montar(o: { contenido?: string | (() => never); tokensDia?: number; entorno?: Record<string, string>; finishReason?: string | null } = {}) {
  const { modelo, pedidos } = modeloFalso(o.contenido ?? JSON.stringify({ encontrado: true, respuesta: 'Vence el 1 de marzo de 2027 [D1].', citas: ['D1'] }), undefined, o.finishReason ?? 'stop');
  const { db, fila } = baseFalsa();
  const configuracion = { llm: { url: 'http://llm.invalid', clave: 'clave', modelo: 'agente', tokensDia: o.tokensDia ?? 2_000_000 } };
  const asistente = new AsistenteDocumentalAgente(db as never, configuracion as never, modelo);
  asistente.entorno = o.entorno ?? {};
  asistente.ahoraMs = () => Date.parse('2026-11-27T15:00:00Z');
  const registro: string[] = [];
  asistente.log = { log: (m: unknown) => void registro.push(String(m)), warn: (m: unknown) => void registro.push(String(m)) };
  return { asistente, pedidos, registro, fila };
}

describe('POST /interno/documental/responder · token de servicio', () => {
  it('va detrás de GuardiaServicioAgente, bajo /interno, y el AppModule la registra con su servicio', () => {
    const guardias = Reflect.getMetadata(GUARDS_METADATA, ControladorResponderDocumental) as unknown[];
    assert.ok(guardias?.includes(GuardiaServicioAgente));
    assert.ok((Reflect.getMetadata('controllers', AppModule) as unknown[]).includes(ControladorResponderDocumental));
    assert.ok((Reflect.getMetadata('providers', AppModule) as unknown[]).includes(AsistenteDocumentalAgente));
    assert.ok(RUTA_AGENTE_DOCUMENTAL.startsWith('interno/'));
  });

  describe('por HTTP', () => {
    let app: INestApplication;
    let url = '';
    const recibidas: PeticionAgenteDocumental[] = [];
    let responde: () => Promise<RespuestaAgenteDocumental> = async () => ({ encontrado: true, respuesta: 'Sí [D1].', citas: ['D1'], llamadas: 1, tokens: 10 });

    before(async () => {
      @Module({
        controllers: [ControladorResponderDocumental],
        providers: [
          { provide: Configuracion, useValue: { crm: { token: TOKEN } } },
          {
            provide: AsistenteDocumentalAgente,
            useValue: {
              responder: (p: PeticionAgenteDocumental) => {
                recibidas.push(p);
                return responde();
              },
            },
          },
        ],
      })
      class ModuloPrueba {}
      app = await NestFactory.create(ModuloPrueba, { logger: false });
      await app.listen(0, '127.0.0.1');
      url = `${(await app.getUrl()).replace('[::1]', '127.0.0.1')}/${RUTA_AGENTE_DOCUMENTAL}`;
    });
    after(async () => {
      await app?.close();
    });

    const pedir = (cabeceras: Record<string, string>, cuerpo: unknown = PETICION) =>
      fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...cabeceras }, body: JSON.stringify(cuerpo) });

    it('sin token o con otro: 401 y el asistente no se llama', async () => {
      recibidas.length = 0;
      for (const cabeceras of <Record<string, string>[]>[{}, { Authorization: 'Bearer otro-token-de-servicio-0123456789abcdef' }, { Authorization: `Bearer ${TOKEN}x` }]) {
        assert.equal((await pedir(cabeceras)).status, 401, JSON.stringify(cabeceras));
      }
      assert.equal(recibidas.length, 0);
    });

    it('con el token: 200; petición inválida, 400; tope, 429 con su motivo y sin la pregunta', async () => {
      recibidas.length = 0;
      const bien = await pedir({ Authorization: `Bearer ${TOKEN}` });
      assert.equal(bien.status, 200);
      assert.deepEqual(await bien.json(), { encontrado: true, respuesta: 'Sí [D1].', citas: ['D1'], llamadas: 1, tokens: 10 });
      assert.equal(recibidas.length, 1);
      assert.equal((await pedir({ Authorization: `Bearer ${TOKEN}` }, { ...PETICION, documentos: [] })).status, 400);
      responde = async () => {
        throw new ErrorDocumental('tope_documental', 'Se alcanzó el tope.');
      };
      const tope = await pedir({ Authorization: `Bearer ${TOKEN}` });
      assert.equal(tope.status, 429);
      const cuerpo = await tope.text();
      assert.match(cuerpo, /tope_documental/);
      assert.ok(!cuerpo.includes('permiso'));
    });
  });
});

describe('asistente de documentos · la petición se valida por código', () => {
  it('pregunta, hoy y documentos: lo que falta o sobra es un 400', () => {
    const malas: unknown[] = [
      null,
      { ...PETICION, pregunta: 'a' },
      { ...PETICION, pregunta: 'x'.repeat(501) },
      { ...PETICION, hoy: '27/11/2026' },
      { ...PETICION, documentos: [] },
      { ...PETICION, documentos: Array.from({ length: DOCUMENTOS_POR_PREGUNTA + 1 }, (_, i) => ({ ...PETICION.documentos[0], ref: `D${i + 1}` })) },
      { ...PETICION, documentos: [{ ...PETICION.documentos[0], ref: 'X1' }] },
      { ...PETICION, documentos: [PETICION.documentos[0], { ...PETICION.documentos[1], ref: 'D1' }] },
      { ...PETICION, documentos: [{ ...PETICION.documentos[0], titulo: '' }] },
      { ...PETICION, documentos: [{ ...PETICION.documentos[0], fechaVencimiento: 'mañana' }] },
    ];
    for (const mala of malas) {
      assert.throws(() => validarPeticionDocumental(mala), (e: unknown) => e instanceof ErrorDocumental && e.estado === 400, JSON.stringify(mala)?.slice(0, 80));
    }
  });

  it('recorta los textos y quita los caracteres de control', () => {
    const p = validarPeticionDocumental({ ...PETICION, documentos: [{ ...PETICION.documentos[0], titulo: 'Hab\u0000ilitación', texto: 'x'.repeat(10_000) }] });
    assert.equal(p.documentos[0]!.titulo, 'Hab ilitación');
    assert.equal(p.documentos[0]!.texto!.length, 4_000);
  });
});

describe('asistente de documentos · el modelo solo ve lo que mandó el CRM', () => {
  it('un mensaje de sistema con las reglas y uno con la pregunta y los documentos; JSON, temperatura 0, sin herramientas', async () => {
    const m = montar();
    const r = await m.asistente.responder(PETICION);
    assert.deepEqual(r, { encontrado: true, respuesta: 'Vence el 1 de marzo de 2027 [D1].', citas: ['D1'], llamadas: 1, tokens: 890 });
    assert.equal(m.pedidos.length, 1);
    const { mensajes, herramientas, opciones } = m.pedidos[0]!;
    assert.deepEqual(herramientas, []);
    assert.equal(opciones?.formatoJson, true);
    assert.equal(opciones?.temperatura, 0);
    assert.equal(mensajes[0]!.content, PROMPT_DOCUMENTAL);
    assert.equal(mensajes[1]!.content, mensajeDocumental(PETICION));
    assert.match(String(mensajes[1]!.content), /\[D1\] Permiso sede principal/);
    assert.match(String(mensajes[1]!.content), /Hoy: 2026-11-27/);
    assert.match(PROMPT_DOCUMENTAL, /SOLO con lo que dicen esos documentos/);
  });

  it('una respuesta cortada por largo o una que no es JSON: error del modelo, nunca una respuesta inventada', async () => {
    await assert.rejects(montar({ finishReason: 'length' }).asistente.responder(PETICION), (e: unknown) => e instanceof ErrorDocumental && e.motivo === 'modelo');
    await assert.rejects(montar({ contenido: 'El permiso vence en 2027.' }).asistente.responder(PETICION), (e: unknown) => e instanceof ErrorDocumental && e.motivo === 'modelo');
    await assert.rejects(
      montar({
        contenido: () => {
          throw new Error('gateway caído: «¿Cuál es la vigencia del permiso?»');
        },
      }).asistente.responder(PETICION),
      (e: unknown) => e instanceof ErrorDocumental && e.estado === 502 && !e.message.includes('permiso'),
    );
  });
});

describe('asistente de documentos · sin cita no hay respuesta', () => {
  const refs = ['D1', 'D2'];
  it('las citas valen solo si son de documentos enviados (también las del texto); las otras se quitan del texto', () => {
    const r = leerRespuestaDocumental(JSON.stringify({ encontrado: true, respuesta: 'Vence en 2027 [D1] y la otra en 2028 [D7].', citas: ['D7', 'D2'] }), refs);
    assert.deepEqual(r.citas, ['D1', 'D2']);
    assert.equal(r.respuesta, 'Vence en 2027 [D1] y la otra en 2028 .');
    assert.equal(r.encontrado, true);
  });

  it('«encontrado» sin ninguna cita válida: «no está en los documentos»', () => {
    const r = leerRespuestaDocumental(JSON.stringify({ encontrado: true, respuesta: 'El permiso dura cuatro años [D9].', citas: [] }), refs);
    assert.deepEqual(r, { encontrado: false, respuesta: SIN_RESPUESTA_DOCUMENTAL, citas: [], valido: true });
  });

  it('«no encontrado» con su explicación sin citas se conserva; con citas, no', () => {
    const sinCitas = leerRespuestaDocumental(JSON.stringify({ encontrado: false, respuesta: 'Los documentos no dicen la vigencia de la licencia.', citas: [] }), refs);
    assert.deepEqual(sinCitas, { encontrado: false, respuesta: 'Los documentos no dicen la vigencia de la licencia.', citas: [], valido: true });
    const conCitas = leerRespuestaDocumental(JSON.stringify({ encontrado: false, respuesta: 'Puede que sea 2027 [D1].', citas: ['D1'] }), refs);
    assert.equal(conCitas.encontrado, false);
    assert.equal(conCitas.respuesta, SIN_RESPUESTA_DOCUMENTAL);
  });

  it('lo que no tiene la forma pedida no es válido', () => {
    for (const malo of ['no es json', '[]', JSON.stringify({ encontrado: true }), null, 42]) {
      assert.equal(leerRespuestaDocumental(malo, refs).valido, false, String(malo));
    }
  });
});

describe('asistente de documentos · topes de tokens', () => {
  it('con el tope diario lleno, 429 y no se llama al modelo', async () => {
    const m = montar({ tokensDia: 5_000 });
    m.fila.entrada = 4_999;
    await assert.rejects(m.asistente.responder(PETICION), (e: unknown) => e instanceof ErrorDocumental && e.motivo === 'tope_diario' && e.estado === 429);
    assert.equal(m.pedidos.length, 0);
  });

  it('el tope propio (LLM_TOKENS_DIA_DOCUMENTAL) corta después de gastarlo, y cada llamada queda en consumo_llm', async () => {
    const m = montar({ entorno: { [VARIABLE_TOPE_DOCUMENTAL]: '10500' } });
    await m.asistente.responder(PETICION);
    assert.deepEqual({ llamadas: m.fila.llamadas, entrada: m.fila.entrada, salida: m.fila.salida, reservados: m.fila.reservados }, { llamadas: 1, entrada: 800, salida: 90, reservados: 0 });
    await assert.rejects(m.asistente.responder(PETICION), (e: unknown) => e instanceof ErrorDocumental && e.motivo === 'tope_documental');
    assert.equal(m.pedidos.length, 1);
  });

  it('sin la variable, el 5 % del tope diario; un valor raro no sube del tope diario', () => {
    assert.equal(montar({ tokensDia: 1_000_000 }).asistente.topeDocumental(), 50_000);
    assert.equal(montar({ tokensDia: 1_000_000, entorno: { [VARIABLE_TOPE_DOCUMENTAL]: '9999999' } }).asistente.topeDocumental(), 1_000_000);
    assert.equal(montar({ tokensDia: 1_000_000, entorno: { [VARIABLE_TOPE_DOCUMENTAL]: 'mucho' } }).asistente.topeDocumental(), 50_000);
  });
});

describe('asistente de documentos · el registro no lleva la pregunta, los títulos ni la respuesta', () => {
  it('solo cuántos documentos, cuántas citas y los tokens', async () => {
    const m = montar();
    await m.asistente.responder(PETICION);
    const todo = m.registro.join('\n');
    assert.match(todo, /2 documentos; 1 citados; 890 tokens/);
    for (const prohibido of ['vigencia', 'Permiso', 'Póliza', '2027', 'marzo']) assert.ok(!todo.includes(prohibido), prohibido);
  });
});
