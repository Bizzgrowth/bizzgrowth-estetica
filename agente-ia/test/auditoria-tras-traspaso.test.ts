/**
 * Auditoría de diseño (filas 1-2: silencio tras el traspaso).: tras un traspaso, el
 * agente sigue respondiendo lo informativo hasta que una asesora TOMA EL CONTROL; entonces deja de hablar. Configurable:
 * el panel del CRM (bloque `operacion.trasTraspaso`) sobre el entorno (`AGENTE_INFO_TRAS_TRASPASO`,
 * `AGENTE_INFO_TRAS_TRASPASO_SENALES`), y las señales de «tomó el control» se eligen (escribe, asigna, nota). Todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ContextoAgente } from '../src/comun/contratos';
import { configuracionSenalesTomaControl } from '../src/nucleo/configuracion';
import { baseOperacion, leerOperacionCrm, operacionEfectiva, senalesDeTexto, trasTraspasoDelEntorno, vistaOperacion } from '../src/nucleo/operacion';
import { FLAG_INFO_TRAS_TRASPASO } from '../src/turnos/info-tras-traspaso';
import { correr, leido } from './apoyo-agenda';
import { DESCRIPCION_PLAN_PREMIUM, INICIO_MS, type Montaje } from './e-buf-escenario';

describe('Auditoría (filas 1-2) · la configuración: panel > entorno > por defecto', () => {
  it('el entorno: apagado por defecto; las señales por defecto, escribe y asigna; una desconocida falla al arrancar', () => {
    assert.deepEqual(trasTraspasoDelEntorno({}), { responde: false, senales: ['escribe', 'asigna'] });
    assert.deepEqual(trasTraspasoDelEntorno({ AGENTE_INFO_TRAS_TRASPASO: 'encendido', AGENTE_INFO_TRAS_TRASPASO_SENALES: 'nota, escribe ,nota' }), { responde: true, senales: ['nota', 'escribe'] });
    assert.deepEqual(configuracionSenalesTomaControl({}), ['escribe', 'asigna']);
    assert.deepEqual(configuracionSenalesTomaControl({ AGENTE_INFO_TRAS_TRASPASO_SENALES: 'ASIGNA;nota' }), ['asigna', 'nota']);
    assert.throws(() => configuracionSenalesTomaControl({ AGENTE_INFO_TRAS_TRASPASO_SENALES: 'escribe,toma' }), /solo admite escribe, asigna, nota/);
    assert.deepEqual(senalesDeTexto('escribe, llama'), { senales: ['escribe'], desconocidas: ['llama'] });
  });

  it('el bloque del panel se lee con tolerancia: lo que no vale queda en null y avisa sin el valor', () => {
    const avisos: string[] = [];
    const op = leerOperacionCrm({ operacion: { trasTraspaso: { responde: true, senales: ['asigna', 'otra'] } } }, (a) => avisos.push(a));
    assert.deepEqual(op?.trasTraspaso, { responde: true, senales: ['asigna'] });
    assert.equal(avisos.length, 1);
    assert.doesNotMatch(avisos[0]!, /otra/);
    const malo = leerOperacionCrm({ operacion: { trasTraspaso: { responde: 'si', senales: 'escribe' } } }, (a) => avisos.push(a));
    assert.deepEqual(malo?.trasTraspaso, { responde: null, senales: null });
    assert.deepEqual(leerOperacionCrm({ operacion: { cerebro: null } })?.trasTraspaso, { responde: null, senales: null });
  });

  it('el panel manda sobre el entorno, campo por campo, y dice el origen', () => {
    const base = baseOperacion({ AGENTE_INFO_TRAS_TRASPASO: 'encendido' });
    assert.deepEqual(operacionEfectiva(null, base).trasTraspaso, { responde: true, senales: ['escribe', 'asigna'] });
    assert.equal(operacionEfectiva(null, base).origenTrasTraspaso, 'entorno');
    const apagadoEnElPanel = operacionEfectiva(leerOperacionCrm({ operacion: { trasTraspaso: { responde: false } } }), base);
    assert.deepEqual(apagadoEnElPanel.trasTraspaso, { responde: false, senales: ['escribe', 'asigna'] });
    assert.equal(apagadoEnElPanel.origenTrasTraspaso, 'crm');
    const soloEscribe = operacionEfectiva(leerOperacionCrm({ operacion: { trasTraspaso: { senales: ['escribe'] } } }), baseOperacion({}));
    assert.deepEqual(soloEscribe.trasTraspaso, { responde: false, senales: ['escribe'] });
    assert.equal(operacionEfectiva(null, baseOperacion({})).origenTrasTraspaso, 'defecto');
    const vista = vistaOperacion(apagadoEnElPanel, null);
    assert.deepEqual(vista['trasTraspaso'], { responde: 'apagado', senales: ['escribe', 'asigna'], origen: 'crm' });
  });
});

/** El contexto del CRM doble con el bloque `operacion` ya leído (como lo deja CrmInterno.contexto). */
function conOperacion(operacion: Record<string, unknown> | null) {
  const contexto = {
    cuentaId: 'c1',
    persona: { tipo: 'lead', id: '00000000-0000-0000-0000-0000000000a1', nombre: 'Persona Ejemplo', nueva: false },
    recurrente: false,
    ajustes: { tono: 'calido', costoAsesoriaCop: 300_000, textoIdentificacion: '' },
    servicios: [{ nombre: 'Plan premium', descripcionPublica: DESCRIPCION_PLAN_PREMIUM, precioReferenciaCop: 1_000_000 }],
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
    operacion: leerOperacionCrm({ operacion }),
  };
  return { contexto: async () => contexto as unknown as ContextoAgente };
}

describe('Auditoría (filas 1-2) · en la conversación: responde hasta que una asesora toma el control', () => {
  const LECTURA = { chatwoot: { equipoEscaladoId: '7', usuariosTecnicos: ['99'], tokenLectura: 'lectura-doble' } };
  const abierta = (texto: string) => ({ texto, estadoChatwoot: 'open' });
  const PASOS = [{ texto: 'tomo anticoagulantes, me puedo hacer plan premium?' }, abierta('dónde quedan?')];
  type Opciones = NonNullable<Parameters<typeof correr>[1]>;
  /** Tras el traspaso, Chatwoot dice lo que pasó en la conversación (`despues`); antes, la conversación del bot. */
  const opciones = (o: { extra?: Record<string, unknown>; operacion?: Record<string, unknown>; despues?: Record<string, unknown> }): Opciones => {
    let mm: Montaje | null = null;
    const releer = () =>
      mm?.llamadas.some((l) => l.metodo === 'abrir') ? { estado: 'open', asignada: null, recientes: [], ...(o.despues ?? {}) } : { estado: 'pending', asignada: null, recientes: [] };
    return {
      extra: { ...LECTURA, ...(o.extra ?? {}) },
      leerMensajes: async () => [],
      releer: releer as never,
      ...(o.operacion ? { crmExtra: conOperacion(o.operacion) } : {}),
      antes: async (x: Montaje) => {
        mm = x;
        (x.casos as unknown as { ahoraMs: () => number }).ahoraMs = () => INICIO_MS + 3_600_000;
      },
    };
  };
  const responde = async (o: Parameters<typeof opciones>[0]) => {
    const { salidas, m } = await correr(PASOS, opciones(o));
    try {
      assert.equal(salidas[0]!.estado, 'escalado', salidas[0]!.flags.join(','));
      return { texto: leido(salidas[1]!), flags: salidas[1]!.flags };
    } finally {
      await m.cerrar();
    }
  };

  it('el panel lo apaga (el entorno lo enciende): calla', async () => {
    assert.equal((await responde({ extra: { infoTrasTraspaso: true }, operacion: { trasTraspaso: { responde: false } } })).texto, '');
  });
});
