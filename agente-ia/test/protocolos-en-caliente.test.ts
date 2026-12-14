/**
 * con el cambio de: «la IA no se calla, trata de seguir la conversación,
 * notifica, pero continúa… tener varios switchs de en qué casos puede continuar la IA y en cuáles no… se activan y
 * desactivan por el mismo humano… en general, no para un chat».
 *
 * Por el camino real del turno (`CasosTurno.procesar` → contexto del CRM con `ia.version` →
 * `ConfiguracionIaEnCaliente.paraLaVersion` → el cerebro → el paso a personas), sin reiniciar ni tocar código:
 *  1. Con la configuración por defecto (la crisis con «Después, sigue atendiendo» en Sí), una crisis pasa a una persona con
 *     su etiqueta y la nota URGENTE, sin `ia-apagada`, y el mensaje siguiente de la misma conversación recibe respuesta.
 *  2. El negocio pone «Sigue atendiendo» en No en «Crisis o riesgo vital» y publica (v2: `detieneIa` en el CRM): en el
 *     turno siguiente, una crisis pasa con `ia-apagada` y el mensaje siguiente ya no recibe respuesta.
 * Casos inventados; modelo falso que solo devuelve la respuesta preparada para cada turno.
 */
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { CerebroHerramientas, type DependenciasCerebro } from '../src/cerebro/cerebro';
import { estadoSobreHistorial, mensajesSobreHistorial } from '../src/cerebro/proveedor';
import type { ContextoAgente } from '../src/comun/contratos';
import type { PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { MemoriaHistorial } from '../src/llm/historial';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { ConfiguracionIaEnCaliente } from '../src/nucleo/config-ia';
import { ETIQUETA_IA_APAGADA } from '../src/turnos/decidir';
import { redisEnMemoria } from './apoyo';
import { correr, dobleAgendaIa, franjasDeLaSemana } from './apoyo-agenda';
import { INICIO_MS, type Montaje, type PasoEscenario } from './e-buf-escenario';

const relojAntes = relojAgenda.ahora;
after(() => {
  relojAgenda.ahora = relojAntes;
});

/** La configuración publicada con la forma del contrato; `detieneCrisis` es lo que manda el CRM en `detieneIa`. */
const publicada = (version: number, detieneCrisis: boolean) => ({
  version,
  estado: 'publicada',
  actualizadoEn: null,
  comportamiento: { tono: 'calido', identidad: null, asesorar: null, agendar: null, nuncaHacer: null },
  horarios: { zonaHoraria: 'America/Bogota', laboral: [], festivos: [], festivosConocidosHasta: null, rafagaEsperaS: null, atencionAgente: null },
  asesoria: { precioCop: null, condiciones: null, mediosPago: null, estado: 'vigente' },
  voz: { transcripcion: null, proveedorTranscripcion: null, proveedorVoz: null },
  datosPersonales: { plazoRespuestaDiasHabiles: null },
  datosParaAgendar: { campos: [], sinDatosEnRiesgoVital: true, sinDatosEnUrgenciaGrave: true },
  herramientas: {
    servicios: [
      { clave: 'crisis', nombre: 'Crisis o riesgo vital', detieneIa: detieneCrisis },
      { clave: 'amenaza-legal', nombre: 'Amenaza de demanda o denuncia', detieneIa: false },
      { clave: 'queja', nombre: 'Queja', detieneIa: false },
    ],
    reglasActivas: 0,
    conocimientoVigente: 0,
    catalogoActivos: 0,
    profesionales: 0,
  },
});

const respuesta = (texto: string, riesgo: 'crisis' | 'ninguno'): RespuestaModelo => ({
  mensaje: { role: 'assistant', content: JSON.stringify({ texto, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo, tema: 'otro', abuso: 'ninguno' }) },
  tokensEntrada: 10,
  tokensSalida: 5,
  finishReason: 'stop',
});
const CRISIS = respuesta('Siento mucho que estés pasando por esto 🤍', 'crisis');
const SIGUE = respuesta('Aquí sigo contigo 🤍 Atendemos de lunes a sábado.', 'ninguno');

describe('el interruptor «Después, sigue atendiendo» se aplica en caliente, desde la configuración publicada', () => {
  it('por defecto la IA avisa y sigue; con «No» publicado, el turno siguiente pasa con `ia-apagada` y la IA ya no responde', async () => {
    const AHORA = new Date(INICIO_MS);
    const doble = dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA });
    let actual = publicada(1, false);
    const fuente = {
      async configuracionIa(_estado: 'publicada' | 'borrador', etag: string | null) {
        const propio = `"ia-publicada-${actual.version}"`;
        return etag === propio ? { estado: 304 as const } : { estado: 200 as const, cuerpo: actual, etag: propio };
      },
    };
    let siguiente: RespuestaModelo = CRISIS;
    const modelo: PuertoModelo = { completar: async () => siguiente };
    const memoria = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined });
    let montaje: Montaje | null = null;
    // Chatwoot tras el paso a personas: abierta y sin asesora (nadie del equipo tomó el control todavía).
    const releer = (conversacion: string) => ({ estado: montaje?.llamadas.some((l) => l.metodo === 'abrir' && l.conversacion === conversacion) ? 'open' : 'pending', asignada: null, recientes: [] });
    const { m, salidas } = await correr([{ texto: 'ya ni sé para qué sigo, la verdad', conversacion: '9401' }], {
      crmExtra: doble.crm,
      // La continuidad tras el traspaso (el agente con IA sigue mientras ninguna asesora la toma), como en producción.
      extra: { chatwoot: { equipoEscaladoId: '7', usuariosTecnicos: ['99'], tokenLectura: 'lectura-doble' }, infoTrasTraspaso: true, agendaIaConfirma: 'apagado' },
      leerMensajes: async () => [],
      releer: releer as never,
      antes: (x) => {
        montaje = x;
        relojAgenda.ahora = () => AHORA;
        (x.casos as unknown as { ahoraMs: () => number }).ahoraMs = () => INICIO_MS + 3_600_000;
        const casos = x.casos as unknown as { crm: { contexto: (p: unknown) => Promise<ContextoAgente> }; configIa: ConfiguracionIaEnCaliente; recomprobacionVitalMs: number };
        const original = casos.crm.contexto.bind(casos.crm);
        // El contexto del CRM trae la marca de la versión publicada: al publicar, sube.
        casos.crm.contexto = async (p: unknown) => ({ ...(await original(p)), ia: { version: actual.version, actualizadoEn: null } }) as ContextoAgente;
        casos.configIa = new ConfiguracionIaEnCaliente(fuente);
        casos.recomprobacionVitalMs = 0;
        x.casos.cerebroHerramientas = new CerebroHerramientas({ modelo, crm: doble.crm as DependenciasCerebro['crm'], estado: estadoSobreHistorial(memoria), memoria, mensajes: mensajesSobreHistorial(memoria), log: { warn: () => undefined } });
      },
    });
    let id = 72_000;
    let enS = 60;
    const paso = async (p: Omit<PasoEscenario, 'enS'>) => {
      const antes = m.llamadas.length;
      enS += 60;
      const t = m.trabajo({ ...p, enS }, String((id += 1)));
      if (t.texto) await m.rafaga.anotar(t.conversacionId, t.mensajeId, t.texto, Date.parse(t.creadoEn ?? '') || Date.now());
      await m.casos.procesar(t);
      const nuevas = (m as Montaje).llamadas.slice(antes).filter((l) => l.conversacion === t.conversacionId || l.conversacion === '');
      const de = (met: string) => nuevas.filter((l) => l.metodo === met);
      return { enviado: de('enviar').map((l) => String(l.args[0])), notas: de('nota').map((l) => String(l.args[0])), etiquetas: de('sumarEtiquetas').flatMap((l) => l.args[0] as string[]) };
    };
    try {
      // 1. Por defecto: la crisis pasa a una persona (nota URGENTE y su etiqueta) y la IA sigue.
      const s1 = salidas[0]!;
      assert.match(s1.enviado.join('\n'), /\b123\b/);
      assert.match(s1.enviado.join('\n'), /Línea 106/);
      assert.ok(s1.notas.some((n) => /URGENTE.*la IA la sigue acompañando/.test(n)), s1.notas.join(' | '));
      const etiquetas1 = s1.etiquetas.flat();
      assert.ok(etiquetas1.includes('riesgo-vital'), etiquetas1.join(','));
      assert.ok(!etiquetas1.includes(ETIQUETA_IA_APAGADA), 'por defecto, sin ia-apagada');
      siguiente = SIGUE;
      const s2 = await paso({ conversacion: '9401', texto: 'gracias, ¿y qué días atienden?', estadoChatwoot: 'open' });
      assert.ok(s2.enviado.length > 0, 'la IA sigue respondiendo en la misma conversación');

      // 2. El negocio pone «Después, sigue atendiendo» en No en la crisis y publica (v2): sin código ni reinicio.
      actual = publicada(2, true);
      siguiente = CRISIS;
      const s3 = await paso({ conversacion: '9402', texto: 'quisiera desaparecer' });
      assert.match(s3.enviado.join('\n'), /\b123\b/);
      assert.ok(s3.etiquetas.includes(ETIQUETA_IA_APAGADA), `con «No», ia-apagada: ${s3.etiquetas.join(',')}`);
      assert.ok(s3.etiquetas.includes('riesgo-vital'));
      assert.ok(s3.notas.some((n) => /la IA deja de responder en esta conversación/.test(n)), s3.notas.join(' | '));
      // Con `ia-apagada` en la conversación, el mensaje siguiente no recibe respuesta.
      siguiente = SIGUE;
      const s4 = await paso({ conversacion: '9402', texto: 'hola, ¿sigues ahí?', estadoChatwoot: 'open', iaApagada: true });
      assert.deepEqual(s4.enviado, [], 'la IA deja de responder en esa conversación');
    } finally {
      await m.cerrar();
    }
  });
});
