/**
 * (sandbox): lo publicado en el CRM lo usa el turno SIGUIENTE, por el camino real del turno
 * (`CasosTurno.procesar` → contexto del CRM con `ia.version` → `ConfiguracionIaEnCaliente.paraLaVersion` → el cerebro), en una
 * conversación ya abierta y en una nueva, sin reiniciar. Y el trato lo fija solo el tono: con `formal`, ninguna instrucción
 * dice «tú» ni «tutea». Sin el modelo real: un modelo que solo guarda el prompt.
 */
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { CerebroHerramientas, type DependenciasCerebro } from '../src/cerebro/cerebro';
import { armarPrompt } from '../src/cerebro/instrucciones';
import { estadoSobreHistorial, mensajesSobreHistorial } from '../src/cerebro/proveedor';
import type { ContextoAgente } from '../src/comun/contratos';
import type { MensajeModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { instrucciones } from '../src/llm/agente-llm';
import { MemoriaHistorial } from '../src/llm/historial';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { ConfiguracionIaEnCaliente } from '../src/nucleo/config-ia';
import { redisEnMemoria } from './apoyo';
import { correr, dobleAgendaIa, franjasDeLaSemana } from './apoyo-agenda';
import { INICIO_MS } from './e-buf-escenario';

const relojAntes = relojAgenda.ahora;
after(() => {
  relojAgenda.ahora = relojAntes;
});

/** La configuración publicada con la forma del contrato, con una marca en la identidad. */
const publicada = (version: number, marca: string, tono: 'calido' | 'formal' = 'calido') => ({
  version,
  estado: 'publicada',
  actualizadoEn: null,
  comportamiento: { tono, identidad: `Eres el asistente virtual del negocio ${marca}.`, asesorar: null, agendar: null, nuncaHacer: null },
  horarios: { zonaHoraria: 'America/Bogota', laboral: [], festivos: [], festivosConocidosHasta: null, rafagaEsperaS: null, atencionAgente: null },
  asesoria: { precioCop: null, condiciones: null, mediosPago: null, estado: 'vigente' },
  voz: { transcripcion: null, proveedorTranscripcion: null, proveedorVoz: null },
  datosPersonales: { plazoRespuestaDiasHabiles: null },
  datosParaAgendar: { campos: [], sinDatosEnRiesgoVital: true, sinDatosEnUrgenciaGrave: true },
  herramientas: { servicios: [], reglasActivas: 0, conocimientoVigente: 0, catalogoActivos: 0, profesionales: 0 },
});

describe('lo publicado lo usa el turno siguiente (camino real del turno)', () => {
  it('publicar v(n+1): el siguiente turno de una conversación abierta y el de una nueva usan v(n+1), sin reiniciar', async () => {
    const AHORA = new Date(INICIO_MS);
    const doble = dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA });
    let actual = publicada(1, '[V1]');
    const pedidos: (string | null)[] = [];
    const fuente = {
      async configuracionIa(_estado: 'publicada' | 'borrador', etag: string | null) {
        pedidos.push(etag);
        const propio = `"ia-publicada-${actual.version}"`;
        return etag === propio ? { estado: 304 as const } : { estado: 200 as const, cuerpo: actual, etag: propio };
      },
    };
    const prompts: string[] = [];
    const modelo: PuertoModelo = {
      async completar(mensajes: MensajeModelo[]): Promise<RespuestaModelo> {
        prompts.push(String(mensajes[0]?.content ?? ''));
        return { mensaje: { role: 'assistant', content: JSON.stringify({ texto: 'Con gusto te ayudo 🌸', afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'informacion', abuso: 'ninguno' }) }, tokensEntrada: 10, tokensSalida: 5, finishReason: 'stop' };
      },
    };
    const memoria = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined });
    const pasos = [
      { texto: 'hola, ¿qué servicios tienen?', conversacion: '9301' },
      { texto: '¿y para manchas?', conversacion: '9301', estadoChatwoot: undefined as 'open' | undefined },
      { texto: 'hola, una pregunta', conversacion: '9302' },
    ];
    const { m: montaje } = await correr(pasos.slice(0, 1), {
      crmExtra: doble.crm,
      extra: { agendaIaConfirma: 'apagado' },
      leerMensajes: async () => [],
      antes: (x) => {
        relojAgenda.ahora = () => AHORA;
        const casos = x.casos as unknown as { crm: { contexto: (p: unknown) => Promise<ContextoAgente> }; configIa: ConfiguracionIaEnCaliente };
        const original = casos.crm.contexto.bind(casos.crm);
        // El contexto del CRM trae la marca de la versión publicada.
        casos.crm.contexto = async (p: unknown) => ({ ...(await original(p)), ia: { version: actual.version, actualizadoEn: null } }) as ContextoAgente;
        casos.configIa = new ConfiguracionIaEnCaliente(fuente);
        x.casos.cerebroHerramientas = new CerebroHerramientas({ modelo, crm: doble.crm as DependenciasCerebro['crm'], estado: estadoSobreHistorial(memoria), memoria, mensajes: mensajesSobreHistorial(memoria), log: { warn: () => undefined } });
      },
    });
    try {
      assert.ok(prompts.length >= 1, 'el turno no llegó al cerebro');
      assert.match(prompts.at(-1)!, /\[V1\]/);
      // Se publica la v2 en el CRM: el turno siguiente de la misma conversación y el de una nueva la usan.
      actual = publicada(2, '[V2]', 'formal');
      let enS = 60;
      let id = 71_000;
      for (const p of pasos.slice(1)) {
        const antes = prompts.length;
        enS += 60;
        const t = montaje.trabajo({ conversacion: p.conversacion, texto: p.texto, enS, ...(p.estadoChatwoot ? { estadoChatwoot: p.estadoChatwoot } : {}) }, String((id += 1)));
        if (t.texto) await montaje.rafaga.anotar(t.conversacionId, t.mensajeId, t.texto, Date.parse(t.creadoEn ?? '') || Date.now());
        await montaje.casos.procesar(t);
        assert.ok(prompts.length > antes, `«${p.texto}» no llegó al cerebro`);
        assert.match(prompts.at(-1)!, /\[V2\]/, p.conversacion);
        assert.doesNotMatch(prompts.at(-1)!, /\[V1\]/);
        assert.match(prompts.at(-1)!, /de usted/);
      }
      // Con la misma versión, la caché responde sin volver a bajar el documento (el ETag va en la petición).
      assert.equal(pedidos[0], null);
      assert.ok(pedidos.slice(1).every((e) => e !== null));
    } finally {
      await montaje.cerrar();
    }
  });
});

describe('el trato lo fija solo el tono del CRM', () => {
  const contexto = (tono: 'formal' | 'calido'): ContextoAgente => ({
    cuentaId: 'c',
    persona: { tipo: 'lead', id: 'x', nombre: null, nueva: false },
    recurrente: false,
    ajustes: { tono, costoAsesoriaCop: 300_000, textoIdentificacion: '' },
    servicios: [],
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
  });
  const TRATO = /\btú\b|tute(a|ando|o)\b|\bde tú\b/i;

  it('con tono formal, ninguna instrucción dice «tú» ni «tutea» (agente con herramientas y redacción del modelo)', () => {
    const cerebro = armarPrompt({ config: { version: 1, estado: 'publicada', comportamiento: { tono: 'formal', identidad: null, asesorar: null, agendar: null, nuncaHacer: null }, rafagaEsperaS: null, voz: { transcripcion: null, proveedorTranscripcion: null, proveedorVoz: null }, plazoRespuestaDiasHabiles: null, sinDatosEnRiesgoVital: true, sinDatosEnUrgenciaGrave: true, servicios: [], origen: 'crm' }, costoAsesoriaCop: 300_000 }).texto;
    assert.doesNotMatch(cerebro, TRATO, (cerebro.match(new RegExp(`.{0,60}(${TRATO.source}).{0,30}`, 'i')) ?? [''])[0]);
    assert.match(cerebro, /de usted/);
    for (const conCerebro of [null, '{{CEREBRO del NEGOCIO}}']) {
      const t = instrucciones(contexto('formal'), [], false, conCerebro, {});
      assert.doesNotMatch(t, TRATO, (t.match(new RegExp(`.{0,60}(${TRATO.source}).{0,30}`, 'i')) ?? [''])[0]);
      assert.match(t, /tratando de usted/);
    }
  });

  it('con tono cálido, el trato cercano sale del tono (no de una regla fija)', () => {
    assert.match(instrucciones(contexto('calido'), [], false, null, {}), /tuteando con respeto/);
  });
});
