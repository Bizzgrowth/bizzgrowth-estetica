/**
 * (parte de agenda-franjas-nuevas-y-si-explicito.test.ts, partida en la para que cada archivo sea un proceso con pocas bases
 * PGlite: el aborto de V8 salía con 128 casos en un proceso): el seguimiento de la agenda: la espera (O5), la reserva caducada y el «sí» que falla cerrado (O1).
 * Todo sintético: ningún dato de un cliente real.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MensajeModelo, RespuestaModelo } from '../src/llm/cliente';
import { afirmaConfirmar, niegaOEspera, rangoDeHora } from '../src/motor/agenda-ia';
import { paraElModelo, textoSinElPerfil } from '../src/motor/agenda-perfil';
import { conElDiaReal, enZonaNegocio, fechaParaElModelo, relojAgenda, sinElAnio } from '../src/motor/agenda-tiempo';
import { enHorarioDeSeguimiento, Seguimiento } from '../src/turnos/seguimiento';
import { datosDeAgenda } from '../src/motor/reglas';
import { unSoloSaludo } from '../src/turnos/formato';
import { agendaDeTurnos } from '../src/turnos/casos-turno';
import { citaParaOtraPersona, diceParaMi, mencionaPariente, paraMiYOtra, soloQuienLaAcompana, citaDeUnPariente, edadEnPrimeraPersona } from '../src/motor/senales';
import { normalizar } from '../src/motor/salida';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido, type SalidaPaso } from './apoyo-agenda';
import { INICIO_MS } from './e-buf-escenario';

const AHORA = new Date(INICIO_MS);
const conAgenda = () => dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA, diasCerrados: { '2026-11-02': 'festivo', '2026-11-16': 'festivo' } });
const pasos = (...textos: string[]) => textos.map((texto) => ({ texto }));
const etiquetas = (s: SalidaPaso) => s.etiquetas.flat();
const ofrecidas = (s: SalidaPaso) => s.flags.filter((f) => f.startsWith('agenda_ia:ofrecida=')).map((f) => f.slice('agenda_ia:ofrecida='.length));
const QUIERE = 'quiero agendar una asesoría de plan premium';
const TERCERA = '2026-10-27T12:00:00-05:00';
const DATOS = 'Laura Gómez Pérez, CC 52323819, tengo 34 años';

/** Las 12 respuestas del auditor que confirmaban (más variantes de espera). */
const NO_CONFIRMAN = [
  'claro que no',
  'claro que no puedo',
  'por favor cancélala',
  'listo, cancela',
  'sí, cancela',
  'esa misma no',
  'de acuerdo, ya no',
  'claro, déjame consultarlo',
  'listo, después te confirmo',
  'okay espérame',
  'si puedo voy',
  'no',
];

describe('O5: el turno del seguimiento de la espera no cuenta como resumen', () => {
  it('agendaDeTurnos', () => {
    const resumen = ['agenda', 'agenda_ia:pide_confirmar', 'agenda_ia:pide_confirmar=2026-10-27T12:00:00-05:00'];
    const seg = [...resumen, 'agenda_ia:seguimiento'];
    const apartada = ['agenda', 'agenda_ia:apartada', 'agenda_ia:reserva=r1', 'agenda_ia:inicio=2026-10-27T12:00:00-05:00'];
    assert.equal(agendaDeTurnos([{ flags: seg }, { flags: ['agenda', 'agenda_ia:espera_confirmar'] }, { flags: resumen }, { flags: apartada }])?.resumenesIa, 1);
  });
});

describe(': seguimiento con la reserva caducada → «sí» no confirma la vieja', () => {
  type Db = { query: (s: string, p?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };
  for (const etapa of ['resumen', 'datos'] as const) {
    it(`tras ${etapa}: el seguimiento ofrece franjas nuevas y el «sí»/la elección no confirma la caducada`, async () => {
      // la primera media hora en horario de chat desde dentro de 5 h (antes, corrida después de la 1:00 p. m.,
      // AHORA_R caía fuera del horario y el seguimiento no enviaba nada: la prueba dependía de la hora del reloj).
      let AHORA_R = new Date(Date.now() + 5 * 3_600_000);
      while (!enHorarioDeSeguimiento(AHORA_R)) AHORA_R = new Date(AHORA_R.getTime() + 30 * 60_000);
      const hoy = enZonaNegocio(AHORA_R).fecha;
      const doble = dobleAgendaIa({ franjas: franjasDeLaSemana(hoy, 30), ahora: () => AHORA_R });
      const textos = etapa === 'resumen' ? [QUIERE, 'la tercera', DATOS] : [QUIERE, 'la tercera', 'Laura Gómez Pérez'];
      // la conversación es de la bandeja 4 (la del seguimiento); la bandeja se guarda con el turno.
      const { m } = await correr(pasos(...textos).map((p) => ({ ...p, inboxId: '4' })), {
        crmExtra: doble.crm,
        antes: () => {
          relojAgenda.ahora = () => AHORA_R;
        },
      });
      try {
        const db = m.db as unknown as Db;
        await db.query(`UPDATE turnos SET recibido_en = recibido_en - interval '3 hours', terminado_en = terminado_en - interval '3 hours'`);
        await db.query(`UPDATE turnos SET recibido_en = recibido_en - interval '27 hours', terminado_en = terminado_en - interval '27 hours' WHERE flags ? 'agenda_ia:apartada' OR flags ? 'agenda_ia:ofrecidas'`);
        const enviados: string[] = [];
        let id = 95_000;
        const cw = {
          async conversacion() {
            return { estado: 'pending', asignada: null, recientes: [{ id: '1', saliente: false, privado: false, remitenteTipo: 'contact', remitenteId: '9' }, { id: '2', saliente: true, privado: false, remitenteTipo: 'agent_bot', remitenteId: '1' }], etiquetas: ['ia-agendando'] };
          },
          async leerMensajes() {
            return null;
          },
          async enviar(_c: string, t: string) {
            enviados.push(t);
            return String((id += 1));
          },
          async sumarEtiquetas() {},
          async nota() {},
          async conversacionCruda() {
            return { inbox_id: 4, meta: { sender: { id: 9000, phone_number: '+573000000000', name: 'X' } } };
          },
        };
        const crm = { async pausa() { return { global: false, cuenta: false, canal: false }; }, agendaIaFranjas: doble.crm.agendaIaFranjas };
        const r = await new Seguimiento(db as never, { seguimiento: 'apagado', seguimientoAgenda: 'encendido', seguimientoBandejas: [4] } as never, cw as never, crm as never).vueltaAgenda(AHORA_R);
        assert.equal(r.enviados, 1, JSON.stringify(r));
        assert.match(enviados[0]!, /^Tu espacio anterior ya no está separado/, enviados[0]);
        for (const [, x] of doble.apartadas) if (x.ok) doble.cambiarEstado(x.reservaId, 'liberada');
        const t = m.trabajo({ conversacion: '9281', texto: 'sí', enS: 600 } as never, '79990');
        await m.rafaga.anotar(t.conversacionId, t.mensajeId, t.texto, Date.parse(t.creadoEn ?? '') || Date.now());
        await m.casos.procesar(t);
        assert.equal(doble.llamadas.filter((l) => l.ruta === 'confirmar').length, 0, 'el «sí» no confirma la cita caducada');
        const respuesta = String(m.llamadas.filter((l) => l.metodo === 'enviar').at(-1)?.args[0] ?? '');
        assert.doesNotMatch(respuesta, /quedó agendada|necesito tu tipo y número de documento/, respuesta);
        // el «sí» suelto pregunta cuál de las franjas nuevas (no re-aparta la hora vieja).
        // R4c: con varias franjas, la pregunta corta «¿Cuál de los tres?» (un «sí» es ambiguo).
        assert.match(respuesta, /^¿Cuál de (?:estos prefieres|los tres|los dos)\?/, respuesta);
        assert.equal(doble.llamadas.filter((l) => l.ruta === 'apartar').length, 1, 'no vuelve a apartar la hora caducada');
      } finally {
        relojAgenda.ahora = () => new Date();
        await m.cerrar();
      }
    });
  }
});

describe('O1: la comprobación del «sí» falla cerrado', () => {
  const conToken = { chatwoot: { equipoEscaladoId: '7', usuariosTecnicos: [], tokenLectura: 'token-de-lectura' } };
  it('con el token de lectura y el historial ilegible (lanza): no confirma, vuelve el resumen', async () => {
    const doble = conAgenda();
    let falla = false;
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS), {
      crmExtra: doble.crm,
      extra: conToken,
      leerMensajes: async () => {
        if (falla) throw new Error('chatwoot 500 (doble)');
        return [];
      },
    } as never);
    try {
      assert.match(leido(salidas[2]!), /^Te confirmo/);
      falla = true;
      const t = m.trabajo({ conversacion: '9281', texto: 'sí', enS: 900 } as never, '79996');
      await m.rafaga.anotar(t.conversacionId, t.mensajeId, t.texto, Date.parse(t.creadoEn ?? '') || Date.now());
      await m.casos.procesar(t);
      assert.equal(doble.llamadas.filter((l) => l.ruta === 'confirmar').length, 0);
      assert.match(String(m.llamadas.filter((l) => l.metodo === 'enviar').at(-1)?.args[0] ?? ''), /Te confirmo tu asesoría/);
    } finally {
      await m.cerrar();
    }
  });

  it('con el token de lectura y el historial legible sin asesoras: confirma', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS, 'sí'), { crmExtra: doble.crm, extra: conToken, leerMensajes: async () => [] } as never);
    try {
      assert.equal(salidas[3]!.motivo, 'agenda_ia_confirmada', leido(salidas[3]!));
    } finally {
      await m.cerrar();
    }
  });
});
