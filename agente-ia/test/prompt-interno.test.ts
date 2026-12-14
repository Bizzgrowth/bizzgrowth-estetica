import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { type INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import type { ContextoAgente } from '../src/comun/contratos';
import { cargarCerebro, type Cerebro } from '../src/conocimiento/cerebro';
import { CerebroAgente } from '../src/conocimiento/cerebro-agente';
import { RESPUESTA_NEUTRA } from '../src/conocimiento/redaccion-cerebro';
import {
  ControladorPromptInterno,
  DESCRIPCION_REGLA_MOTOR,
  GuardiaServicioAgente,
  INTERRUPTORES,
  interruptores,
  modoDelModelo,
  MARCADOR_CEREBRO,
  MARCADOR_FRAGMENTO,
  NOMBRE_DE_SECRETO,
  RUTA_PROMPT_INTERNO,
  seccionesDe,
  shaDesplegado,
  vistaPrompt,
  type VistaPromptAgente,
} from '../src/http/prompt-interno';
import { instrucciones, TEXTO_QUE_TRATAMIENTO } from '../src/llm/agente-llm';
import { pesos } from '../src/motor/negocio';
import { reglasPorDefecto, TEXTO_PASO_A_PERSONA, TEXTO_RIESGO_VITAL, TEXTO_TEMA_SENSIBLE_A_PERSONA, TEXTO_EMERGENCIA, textoPrecioServicio } from '../src/motor/reglas';
import { Configuracion } from '../src/nucleo/configuracion';
import { leerOperacionCrm } from '../src/nucleo/operacion';
// El validador del CRM (backend/src/modulos/prompt-agente): lo que devuelve esta ruta tiene que pasarlo entero.
import { vistaDesdeAgente } from '../../backend/src/modulos/prompt-agente/vista-prompt-agente';
import { leerConfiguracionIa } from '../src/nucleo/config-ia';
import { TRASPASO } from '../src/turnos/decidir';

/**
 * `GET /interno/prompt` del agente, lo que el CRM enseña en el
 * panel y en la Dashboard App «Prompt de la IA» (solo lectura).
 *
 * Lo que se fija:
 *  · ningún secreto sale: con variables trampa en el entorno (claves, tokens,
 *    secretos, contraseñas, URLs con contraseña y una variable inocua), la
 *    respuesta no trae ni una; los interruptores son una lista blanca exacta y
 *    la segunda defensa no tuvo que descartar nada;
 *  · el prompt es el de `instrucciones()` (la función de cada turno), no una
 *    copia: cambia con el tono y el valor de la asesoría, con y sin cerebro,
 *    y el archivo de la ruta no lleva el texto del prompt;
 *  · sin el token de servicio (o con otro), 401; solo GET;
 *  · cerebro, sha, reglas por código y cadena del motor salen del código.
 * Todo con dobles y datos inventados; ninguna prueba sale a la red.
 */

const CARPETA_CEREBRO = join(__dirname, '..', 'conocimiento', 'cerebro');
const ARCHIVO_RUTA = join(__dirname, '..', 'src', 'http', 'prompt-interno.ts');
const TOKEN = 'TRAMPA-token-de-servicio-0123456789abcdef';
const CLAVE_COLA = 'deadbeef'.repeat(8);

/** El entorno de la prueba: lo mínimo del agente y, en TODO lo secreto, una trampa. */
const ENTORNO_TRAMPA: Record<string, string> = {
  DATABASE_URL: 'postgres://agente:TRAMPA-pg-clave@postgres:5432/agente',
  REDIS_URL: 'redis://:TRAMPA-redis-clave@redis:6379',
  REDIS_VOLATIL_URL: 'redis://:TRAMPA-redis-volatil@redis-volatil:6379',
  AGENTE_CLAVE_COLA: CLAVE_COLA,
  CHATWOOT_URL: 'http://TRAMPA-chatwoot.invalid:3000',
  CHATWOOT_CUENTA_ID: '1',
  CHATWOOT_BOT_TOKEN: 'TRAMPA-bot-token',
  CHATWOOT_BOT_SECRETO: 'TRAMPA-bot-secreto',
  CHATWOOT_TOKEN_LECTURA: 'TRAMPA-token-lectura',
  AGENTE_TOKEN_SERVICIO: TOKEN,
  CRM_URL: 'http://TRAMPA-crm.invalid/api/interno/agente',
  CRM_PANEL_URL: 'https://TRAMPA-panel.invalid',
  AGENTE_LLM: 'produccion',
  LLM_URL: 'http://TRAMPA-llm.invalid:4000',
  LLM_CLAVE: 'TRAMPA-sk-llm-clave',
  DEEPSEEK_API_KEY: 'TRAMPA-deepseek',
  LITELLM_MASTER_KEY: 'TRAMPA-sk-maestra',
  AGENTE_VOZ: 'produccion',
  ELEVENLABS_API_KEY: 'TRAMPA-elevenlabs',
  ELEVENLABS_VOICE_ID: 'TRAMPA-voz-id',
  ELEVENLABS_URL: 'http://TRAMPA-elevenlabs.invalid',
  POSTGRES_PASSWORD: 'TRAMPA-postgres',
  REDIS_PASSWORD: 'TRAMPA-redis',
  JWT_SECRETO: 'TRAMPA-jwt',
  CIFRADO_CLAVE: 'TRAMPA-cifrado',
  HMAC_CLAVE: 'TRAMPA-hmac',
  META_TOKEN_PLANTILLAS: 'TRAMPA-meta',
  OTRO_SERVICIO_TOKEN: 'TRAMPA-otro-token',
  ALGO_SECRET: 'TRAMPA-algo-secret',
  // Una variable que no parece secreta: si la ruta volcara el entorno, saldría.
  NOMBRE_COMERCIAL_PRUEBA: 'TRAMPA-inocua',
  AGENTE_CEREBRO_POR_CONFIRMAR: 'afirmar',
  AGENTE_PIDE_PERSONA: 'ofrecer',
};

const antes = { ...process.env };
function entorno(extra: Record<string, string> = {}): void {
  for (const k of Object.keys(process.env)) if (!(k in antes)) delete process.env[k];
  Object.assign(process.env, antes, ENTORNO_TRAMPA, extra);
}
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in antes)) delete process.env[k];
  Object.assign(process.env, antes);
});

let cerebro: Cerebro;
before(() => {
  const carga = cargarCerebro(CARPETA_CEREBRO);
  assert.ok(carga.ok, 'el cerebro del repo valida');
  cerebro = carga.cerebro;
});

const conCerebro = () => ({ disponible: () => cerebro, estado: { cargado: true, version: cerebro.version, hash: cerebro.hash.slice(0, 12), motivo: null } });
const sinCerebro = (motivo = 'AGENTE_CEREBRO=apagado') => ({ disponible: () => null, estado: { cargado: false, version: null, hash: null, motivo } });

/** El contexto que el modelo recibe en un turno, armado aquí por separado (otra persona, otro lead): `instrucciones()` no lo mira. */
function contextoDeTurno(tono: 'formal' | 'calido' | 'personalizado', costo: number): ContextoAgente {
  return {
    cuentaId: 'cuenta-[EJEMPLO]',
    persona: { tipo: 'cliente', id: 'p-[EJEMPLO]', nombre: 'Nombre [EJEMPLO]', nueva: true },
    recurrente: true,
    ajustes: { tono, costoAsesoriaCop: costo, textoIdentificacion: 'Texto [EJEMPLO]' },
    servicios: [{ nombre: 'Proc [EJEMPLO]', descripcionPublica: '', precioReferenciaCop: 1 }],
    referente: 'Ref [EJEMPLO]',
    pausa: { global: false, cuenta: false, canal: false },
  };
}

function sinSecretos(vista: unknown, contexto: string): void {
  const texto = JSON.stringify(vista);
  assert.ok(!texto.includes('TRAMPA'), `${contexto}: sale una trampa: ${/.{0,60}TRAMPA.{0,40}/.exec(texto)?.[0]}`);
  assert.ok(!texto.toLowerCase().includes('deadbeef'), `${contexto}: sale la clave de la cola`);
}

//*****************************************************************//
//****  Secretos                                                 ****//
//*****************************************************************//

describe('GET /interno/prompt · ningún secreto', () => {
  it('con trampas en todo lo secreto (y una inocua), la vista no trae ninguna y no descarta nada', () => {
    const casos: Record<string, string>[] = [{}, { AGENTE_VOZ: 'apagado' }, { AGENTE_LLM: 'apagado' }, { AGENTE_CEREBRO_POR_CONFIRMAR: 'neutra', AGENTE_PIDE_PERSONA: 'pasar' }];
    for (const extra of casos) {
      entorno(extra);
      const c = new Configuracion();
      for (const cer of [conCerebro(), sinCerebro()]) {
        for (const ajustes of [{ tono: 'calido' as const, costoAsesoriaCop: 300000 }, { tono: 'formal' as const, costoAsesoriaCop: 0 }]) {
          const vista = vistaPrompt({ configuracion: c, cerebro: cer, ajustes, entorno: process.env });
          sinSecretos(vista, JSON.stringify(extra));
          assert.equal(vista.interruptoresOmitidos, 0, 'ninguna entrada de la lista blanca parece un secreto');
          assert.equal(vista.interruptores.length, INTERRUPTORES.length);
        }
      }
    }
  });


  it('segunda defensa: una entrada cuyo valor es un secreto se descarta y se cuenta', () => {
    entorno({ LLM_MODELO: 'TRAMPA-sk-llm-clave' }); // el alias del modelo, por error igual a la clave
    const c = new Configuracion();
    const { lista, omitidos } = interruptores(c, process.env);
    assert.equal(omitidos, 1);
    assert.ok(!lista.some((i) => i.variable === 'LLM_MODELO'));
    sinSecretos(lista, 'segunda defensa');
  });

});

//*****************************************************************//
//****  El prompt es el del código                               ****//
//*****************************************************************//

describe('GET /interno/prompt · el prompt es el que arma instrucciones()', () => {
  it('igual a instrucciones() con los mismos ajustes, para cada tono y valor, con y sin cerebro', () => {
    entorno();
    const c = new Configuracion();
    const vistos = new Set<string>();
    for (const [tono, costo] of [['formal', 123456], ['calido', 0], ['personalizado', 300000], ['calido', 987000]] as const) {
      for (const cargado of [true, false]) {
        const vista = vistaPrompt({ configuracion: c, cerebro: cargado ? conCerebro() : sinCerebro(), ajustes: { tono, costoAsesoriaCop: costo }, entorno: process.env });
        const esperado = instrucciones(contextoDeTurno(tono, costo), [MARCADOR_FRAGMENTO], false, cargado ? MARCADOR_CEREBRO : null, {});
        assert.equal(vista.prompt.texto, esperado, `${tono} ${costo} cerebro=${cargado}`);
        assert.deepEqual(vista.prompt.ajustes, { tono, costoAsesoriaCop: costo });
        if (costo > 0) assert.ok(vista.prompt.texto.includes(pesos(costo)), 'el valor de la asesoría del CRM');
        assert.equal(vista.prompt.texto.includes('11. CEREBRO del NEGOCIO'), cargado, 'las reglas del cerebro solo con cerebro');
        assert.equal(vista.prompt.texto.includes(MARCADOR_CEREBRO), cargado);
        vistos.add(vista.prompt.texto);
      }
    }
    assert.equal(vistos.size, 8, 'cada combinación da un texto distinto: no es una copia fija');
    const formal = vistaPrompt({ configuracion: c, cerebro: null, ajustes: { tono: 'formal', costoAsesoriaCop: 1 }, entorno: process.env });
    assert.match(formal.prompt.texto, /tratando de usted/);
  });

  it('el archivo de la ruta llama a instrucciones() y no lleva el texto del prompt', () => {
    const fuente = readFileSync(ARCHIVO_RUTA, 'utf8');
    assert.match(fuente, /import \{[^}]*\binstrucciones\b[^}]*\} from '\.\.\/llm\/agente-llm'/);
    for (const trozo of ['REGLAS (obligatorias', 'Eres el asistente virtual de', 'DATOS del NEGOCIO (publicados)', 'CONOCIMIENTO (información publicada', 'No das precios de servicios']) {
      assert.ok(!fuente.includes(trozo), `prompt-interno.ts copia «${trozo}»`);
    }
  });


  it('las variantes salen de llamar a instrucciones() con cada caso', () => {
    entorno();
    const c = new Configuracion();
    const con = vistaPrompt({ configuracion: c, cerebro: conCerebro(), ajustes: { tono: 'calido', costoAsesoriaCop: 300000 }, entorno: process.env });
    const nombre = con.prompt.variantes.find((v) => v.condicion.includes('[NOMBRE]'))!;
    assert.ok(nombre.anade.some((l) => l.includes('La persona se llama [NOMBRE]')));
    assert.ok(con.prompt.variantes.some((v) => v.anade.some((l) => l.startsWith('13. Quien escribe es un hombre'))));
    const sinPiezas = con.prompt.variantes.find((v) => v.condicion.includes('no recupera'))!;
    assert.ok(sinPiezas.quita.includes(MARCADOR_CEREBRO));
    const sin = vistaPrompt({ configuracion: c, cerebro: sinCerebro(), ajustes: { tono: 'calido', costoAsesoriaCop: 300000 }, entorno: process.env });
    assert.ok(!sin.prompt.variantes.some((v) => v.condicion.includes('hombre')), 'sin cerebro, la regla 13 no existe');
    assert.ok(!sin.prompt.variantes.some((v) => v.condicion.includes('no recupera')));
  });
});

//*****************************************************************//
//****  Cerebro, sha, reglas por código y cadena del motor        ****//
//*****************************************************************//

describe('GET /interno/prompt · lo demás sale del código', () => {
  it('cerebro: versión, huella y conteo por estado; sin cerebro, el motivo', () => {
    entorno();
    const c = new Configuracion();
    const vista = vistaPrompt({ configuracion: c, cerebro: conCerebro(), ajustes: { tono: 'calido', costoAsesoriaCop: 0 }, entorno: process.env });
    assert.equal(vista.cerebro.cargado, true);
    assert.equal(vista.cerebro.version, cerebro.version);
    assert.equal(vista.cerebro.huella, cerebro.hash.slice(0, 12));
    const cuenta = (xs: Iterable<{ estado: string }>, e: string) => [...xs].filter((x) => x.estado === e).length;
    for (const e of ['VIGENTE', 'POR CONFIRMAR', 'CONTRADICTORIA'] as const) {
      assert.equal(vista.cerebro.conteo!.piezas[e], cuenta(cerebro.piezas.values(), e), `piezas ${e}`);
      assert.equal(vista.cerebro.conteo!.reglas[e], cuenta(cerebro.reglas.values(), e), `reglas ${e}`);
      assert.equal(vista.cerebro.conteo!.preguntas[e], cuenta(cerebro.preguntas.values(), e), `preguntas ${e}`);
      assert.equal(vista.cerebro.conteo!.hechos[e], cuenta(cerebro.hechos.values(), e), `hechos ${e}`);
    }
    const apagado = vistaPrompt({ configuracion: c, cerebro: sinCerebro('no valida'), ajustes: { tono: 'calido', costoAsesoriaCop: 0 }, entorno: process.env });
    assert.deepEqual(apagado.cerebro, { cargado: false, version: null, huella: null, motivo: 'no valida', conteo: null });
  });

  it('sha: solo un sha de git de AGENTE_SHA; si no, null y por qué', () => {
    assert.deepEqual(shaDesplegado({ AGENTE_SHA: 'D840329' }), { sha: 'd840329', motivo: null });
    assert.equal(shaDesplegado({ AGENTE_SHA: '78b83fd0a1b2c3d4e5f6' }).sha, '78b83fd0a1b2c3d4e5f6');
    assert.equal(shaDesplegado({}).sha, null);
    assert.match(shaDesplegado({}).motivo!, /AGENTE_SHA/);
    for (const malo of ['TRAMPA-no-es-sha', 'abc', 'd840329; rm', 'g840329']) assert.equal(shaDesplegado({ AGENTE_SHA: malo }).sha, null, malo);
  });

  it('la cadena del motor es la de reglasPorDefecto(), y cada regla tiene descripción', () => {
    entorno();
    const c = new Configuracion();
    for (const cargado of [true, false]) {
      const vista = vistaPrompt({ configuracion: c, cerebro: cargado ? conCerebro() : sinCerebro(), ajustes: { tono: 'calido', costoAsesoriaCop: 0 }, entorno: process.env });
      assert.deepEqual(vista.cadenaMotor.map((r) => r.codigo), reglasPorDefecto(cargado).map((r) => r.codigo));
      for (const r of reglasPorDefecto(cargado)) assert.ok(DESCRIPCION_REGLA_MOTOR[r.codigo], `falta la descripción de «${r.codigo}»`);
    }
  });
});

//*****************************************************************//
//****  Por HTTP: guardia, método y consulta                     ****//
//*****************************************************************//

describe('GET /interno/prompt · por HTTP', () => {
  let app: INestApplication;
  let base: string;

  before(async () => {
    entorno();
    const configuracion = new Configuracion();
    @Module({
      controllers: [ControladorPromptInterno],
      providers: [
        { provide: Configuracion, useValue: configuracion },
        { provide: CerebroAgente, useValue: conCerebro() },
      ],
    })
    class ModuloPrueba {}
    app = await NestFactory.create(ModuloPrueba, { logger: false });
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });
  after(async () => {
    await app?.close();
  });

  async function pedir(ruta: string, cabeceras: Record<string, string> = {}, metodo = 'GET') {
    // Las trampas siguen en el entorno durante la petición: el controlador lee process.env.
    entorno();
    const r = await fetch(`${base}/${ruta}`, { method: metodo, headers: cabeceras });
    return { estado: r.status, texto: await r.text() };
  }
  const BIEN = { Authorization: `Bearer ${TOKEN}` };

  it('con el token de servicio: 200 y la vista, sin ningún secreto', async () => {
    const r = await pedir(`${RUTA_PROMPT_INTERNO}?tono=calido&costo=300000`, BIEN);
    assert.equal(r.estado, 200, r.texto);
    const vista = JSON.parse(r.texto) as VistaPromptAgente;
    assert.equal(vista.prompt.texto, instrucciones(contextoDeTurno('calido', 300000), [MARCADOR_FRAGMENTO], false, MARCADOR_CEREBRO, {}));
    assert.equal(vista.interruptoresOmitidos, 0);
    assert.ok(r.texto.length < 200_000, `respuesta de ${r.texto.length} bytes`);
    // La comprobación de trampas no puede mirar el token (es la credencial de la petición) sino que no vuelva.
    assert.ok(!r.texto.includes('TRAMPA'), /.{0,60}TRAMPA.{0,40}/.exec(r.texto)?.[0]);
  });

  it('sin token, con otro, con el mismo más un carácter o en minúsculas: 401 sin la vista', async () => {
    const casos: Record<string, string>[] = [
      {},
      { Authorization: 'Bearer otro-token-de-32-caracteres-xxxxxxxxx' },
      { Authorization: `Bearer ${TOKEN}x` },
      { Authorization: `Bearer ${TOKEN.toLowerCase()}` },
      { Authorization: TOKEN.slice(0, -1) },
      { Authorization: 'Bearer ' },
    ];
    for (const cabeceras of casos) {
      const r = await pedir(`${RUTA_PROMPT_INTERNO}?tono=calido&costo=1`, cabeceras);
      assert.equal(r.estado, 401, JSON.stringify(cabeceras));
      assert.ok(!r.texto.includes('REGLAS'), 'nada del prompt');
    }
  });

  it('consulta inválida: 400; solo GET', async () => {
    for (const q of ['', '?tono=calido', '?costo=1', '?tono=raro&costo=1', '?tono=calido&costo=abc', '?tono=calido&costo=-1', '?tono=calido&costo=1.5', '?tono=calido&costo=1000000000']) {
      assert.equal((await pedir(`${RUTA_PROMPT_INTERNO}${q}`, BIEN)).estado, 400, q);
    }
    for (const metodo of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      assert.equal((await pedir(`${RUTA_PROMPT_INTERNO}?tono=calido&costo=1`, BIEN, metodo)).estado, 404, metodo);
    }
  });


  it('la guardia va en el controlador y el AppModule registra la ruta', () => {
    const guardias = Reflect.getMetadata('__guards__', ControladorPromptInterno) as unknown[];
    assert.ok(guardias?.includes(GuardiaServicioAgente), 'GuardiaServicioAgente');
    assert.ok((Reflect.getMetadata('controllers', AppModule) as unknown[]).includes(ControladorPromptInterno));
  });
});

//*****************************************************************//
//****  Fase T: abuso y operación visibles                       ****//
//*****************************************************************//

describe('GET /interno/prompt · fase T: la protección contra el abuso y la operación del panel', () => {
  it('los ABUSO_* efectivos y AGENTE_REVISOR están entre los interruptores; la operación dice el origen de cada valor, sin claves', () => {
    entorno({ ABUSO_INTENTOS: '7', ABUSO_PROTECCION: 'apagado', AGENTE_REVISOR: 'encendido', AGENTE_CEREBRO: 'herramientas' });
    const c = new Configuracion();
    const ultimaOperacion = { operacion: leerOperacionCrm({ operacion: { llmProveedor: 'anthropic', abuso: { pausaMin: 15 }, revisor: 'apagado' } }), vistoEn: '2026-11-14T10:00:00.000Z' };
    const vista = vistaPrompt({ configuracion: c, cerebro: null, ajustes: { tono: 'calido', costoAsesoriaCop: 1 }, entorno: process.env, ultimaOperacion });
    const valor = (v: string) => vista.interruptores.find((i) => i.variable === v)?.valor;
    assert.equal(valor('ABUSO_INTENTOS'), '7');
    assert.equal(valor('ABUSO_PROTECCION'), 'apagado');
    assert.equal(valor('ABUSO_MENSAJES_CONVERSACION'), '30', 'por defecto');
    assert.equal(valor('ABUSO_PAUSA_MIN'), '30', 'el del entorno (el del panel va en «operacion»)');
    assert.equal(valor('AGENTE_REVISOR'), 'encendido');
    assert.equal(valor('AGENTE_CEREBRO'), 'herramientas');
    const op = vista.operacion as { llmProveedor: string; abuso: Record<string, unknown>; revisor: string; cerebro: string; origen: Record<string, string> };
    assert.equal(op.llmProveedor, 'anthropic');
    assert.equal(op.abuso['pausaMin'], 15);
    assert.equal(op.abuso['intentos'], 7);
    assert.equal(op.abuso['proteccion'], 'apagado');
    assert.equal(op.revisor, 'apagado');
    assert.equal(op.cerebro, 'herramientas');
    assert.deepEqual(op.origen, { proveedor: 'crm', respaldo: 'defecto', abuso: 'crm', cerebro: 'entorno', revisor: 'crm' });
    assert.equal(vista.interruptoresOmitidos, 0);
    sinSecretos(vista, 'fase T');
  });
});

//*****************************************************************//
//****  el prompt del agente con herramientas, desde el CRM ****//
//*****************************************************************//

describe('GET /interno/prompt · el prompt armado con lo publicado en el CRM', () => {
  const publicada = leerConfiguracionIa({
    version: 5,
    estado: 'publicada',
    comportamiento: { tono: 'calido', identidad: 'Eres la asistente virtual del negocio; hablas con calma [PUBLICADO].', asesorar: null, agendar: null, nuncaHacer: null },
  });

  it('cumple el contrato del CRM (modelo.modo) y muestra cada sección con su origen', () => {
    entorno({ AGENTE_CEREBRO: 'herramientas' });
    const c = new Configuracion();
    const vista = vistaPrompt({ configuracion: c, cerebro: null, ajustes: { tono: 'calido', costoAsesoriaCop: 300000 }, entorno: process.env, configuracionIa: { ...publicada, origen: 'crm' } });
    const delCrm = vistaDesdeAgente(JSON.parse(JSON.stringify(vista)), { tono: 'calido', costoAsesoriaCop: 300000 }, new Date());
    assert.equal(delCrm.modelo.modo, 'produccion');
    assert.match(delCrm.prompt.texto, /hablas con calma \[PUBLICADO\]/);
    const identidad = delCrm.prompt.secciones.find((s) => s.titulo.startsWith('Identidad y tono'))!;
    assert.match(identidad.titulo, /publicado en el CRM/);
    // «Cómo asesorar» y «Cómo llevar a agendar» van en el prefijo; la única guía consultable es la de la asesoría.
    assert.ok(delCrm.prompt.secciones.some((s) => /^Cómo asesorar · valor por defecto/.test(s.titulo)));
    assert.ok(delCrm.prompt.secciones.some((s) => /^Cómo llevar a agendar · valor por defecto/.test(s.titulo)));
    assert.ok(delCrm.prompt.secciones.some((s) => /Guía «asesoria» \(con consultar_guia, fuera del prefijo\)/.test(s.titulo)));
    assert.ok(!delCrm.prompt.secciones.some((s) => /Guía «(asesorar|agendar)»/.test(s.titulo)));
    assert.ok(delCrm.prompt.secciones.some((s) => /Salvaguardas .* código del agente/.test(s.titulo)));
    assert.ok(delCrm.prompt.marcadores.some((m) => /versión 5 publicada, leída del CRM/.test(m.marcador)));
    sinSecretos(vista, 'prompt desde el CRM');
  });

  it('sin el gateway del modelo, modo apagado; en el sandbox, pruebas', () => {
    entorno();
    assert.equal(modoDelModelo({ llm: { ...new Configuracion().llm, url: null, clave: null } }, process.env), 'apagado');
    assert.equal(modoDelModelo(new Configuracion(), process.env), 'produccion');
    entorno({ AGENTE_SANDBOX: '1' });
    assert.equal(modoDelModelo(new Configuracion(), process.env), 'pruebas');
  });
});
