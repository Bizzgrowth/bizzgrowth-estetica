import 'reflect-metadata';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MensajeEnviado, ProveedorMensajeria } from '../src/integraciones/puertos';
import { CONECTANDO_CHATWOOT, PLAZO_ARRANQUE_LECTURA_MS, SincronizadorChatwoot } from '../src/modulos/crm/sincronizador-chatwoot';
import { CasosBajasCampanas, LISTA_BAJA_VACIA, SIN_LECTURA_DE_BAJAS } from '../src/modulos/supervision/campanas-baja';
import { CasosEnvioCampanas } from '../src/modulos/supervision/casos-envio-campanas';
import { ESTADO_ENVIO_CAMPANAS, type EstadoEnvioCampanas, OPCIONES_ENVIO_CAMPANAS, type OpcionesEnvioCampanas, proveedoresEnvioCampanas } from '../src/modulos/supervision/envio-campanas';
import { CasosSinAsignar, CONECTANDO_CHATWOOT_CHATS } from '../src/modulos/supervision/sin-asignar';
import { contextoDe } from './apoyo-casos';

/**
 * después de cada despliegue, mientras el sincronizador hace su primera lectura de Chatwoot
 * (unos minutos), Campañas y Supervisión decían en alarma «falta configuración» y «el CRM no está leyendo Chatwoot»,
 * aunque todo estuviera bien. Lo que se fija:
 * - el sincronizador distingue «arrancando» (encendido, sin ninguna pasada completa, dentro del plazo) de «apagado o
 *   caído»; un fallo de la primera pasada dentro del plazo sigue siendo «arrancando»; pasado el plazo, o con una pasada
 *   ya hecha, no;
 * - mientras arranca, `/api/envio-campanas/estado` da `conectando: true` y un motivo neutro, no el de `CRM_LEER_CHATWOOT`;
 *   sigue sin salir nada (`configurado: false`);
 * - «Chats sin una persona» lo dice en neutro (`conectando: true`);
 * - la alarma de siempre, si la lectura falla después de haber leído o pasa el plazo sin leer.
 */

const CONFIGURADO = {
  CRM_ENVIO_CAMPANAS: 'encendido',
  CRM_ENVIO_CAMPANAS_BANDEJA: '4',
  CHATWOOT_URL: 'http://chatwoot.prueba',
  CHATWOOT_TOKEN: 'token-admin',
  CHATWOOT_CUENTA_ID: '1',
  CHATWOOT_TOKEN_ENVIO: 'token-envio',
};

const T0 = Date.parse('2026-11-23T15:00:00.000Z');

/** Un lector de Chatwoot que puede fallar a voluntad. */
function lector() {
  const estado = { falla: false };
  return {
    estado,
    configurado: () => true,
    bandejas: async () => {
      if (estado.falla) throw new Error('Chatwoot no responde');
      return [{ id: 4, name: 'WhatsApp' }];
    },
    todasLasConversaciones: async () => {
      if (estado.falla) throw new Error('Chatwoot no responde');
      return [];
    },
    conversacionesActualizadas: async () => {
      if (estado.falla) throw new Error('Chatwoot no responde');
      return [];
    },
    mensajesDespuesDe: async () => ({ mensajes: [], completo: true }),
    idDelToken: async () => null,
    cuenta: () => '1',
  };
}

function sincronizador(l = lector()) {
  return new SincronizadorChatwoot(l as never, { modoProceso: 'api' } as never, { hash: (t: string) => `h-${t}` } as never);
}

class MensajeriaChatwoot implements ProveedorMensajeria {
  readonly nombre = 'chatwoot-prueba';
  async disponible(): Promise<boolean> {
    return true;
  }
  async enviar(): Promise<MensajeEnviado> {
    return { idExterno: 'm-1', estado: 'enviado', conversacionId: '1' };
  }
}

function envioCon(sinc: SincronizadorChatwoot): CasosEnvioCampanas {
  const proveedores = proveedoresEnvioCampanas(CONFIGURADO);
  const valor = (s: symbol) =>
    (proveedores.find(p => typeof p === 'object' && p !== null && 'provide' in p && p.provide === s) as { useValue?: unknown } | undefined)?.useValue;
  const estado = valor(ESTADO_ENVIO_CAMPANAS) as EstadoEnvioCampanas;
  const opciones = valor(OPCIONES_ENVIO_CAMPANAS) as OpcionesEnvioCampanas;
  const bajas = new CasosBajasCampanas({} as never, {} as never, {} as never, sinc, { lista: LISTA_BAJA_VACIA, avisos: [] });
  return new CasosEnvioCampanas({} as never, {} as never, new MensajeriaChatwoot(), estado, opciones, bajas);
}

describe('la lectura de Chatwoot arrancando no es una alarma', () => {
  it('el sincronizador: «conectando» solo encendido, sin pasada completa y dentro del plazo', async () => {
    const l = lector();
    const sinc = sincronizador(l);
    assert.equal(sinc.conectando(T0), false, 'sin arrancar la lectura (apagada o sin configurar), nunca «conectando»');
    sinc.arrancarLectura(T0);
    assert.equal(sinc.conectando(T0 + 60_000), true);
    assert.equal(sinc.estado(T0 + 60_000).conectando, true);
    assert.equal(sinc.estado(T0 + 60_000).disponible, false);
    assert.equal(sinc.conectando(T0 + PLAZO_ARRANQUE_LECTURA_MS), false, 'pasado el plazo sin leer, vale la alarma');

    // La primera pasada falla dentro del plazo: sigue «conectando» (se reintenta sola).
    l.estado.falla = true;
    await sinc.sincronizar(T0 + 1_000);
    assert.notEqual(sinc.estado(T0 + 2_000).error, null);
    assert.equal(sinc.conectando(T0 + 2_000), true);

    // Lee bien: disponible, ya no «conectando».
    l.estado.falla = false;
    await sinc.sincronizar(T0 + 3_000);
    assert.equal(sinc.estado(T0 + 4_000).disponible, true);
    assert.equal(sinc.conectando(T0 + 4_000), false);

    // Falla después de haber leído: no disponible y no «conectando» (alarma).
    l.estado.falla = true;
    await sinc.sincronizar(T0 + 5_000);
    assert.equal(sinc.estado(T0 + 6_000).disponible, false);
    assert.equal(sinc.conectando(T0 + 6_000), false);
    sinc.onModuleDestroy();
  });

  it('el estado del envío: «Conectando…» en neutro mientras arranca, y la alarma de siempre si falla después de leer', async () => {
    const l = lector();
    const sinc = sincronizador(l);
    sinc.arrancarLectura(Date.now());
    const envio = envioCon(sinc);

    const arrancando = envio.estado();
    assert.equal(arrancando.conectando, true);
    assert.equal(arrancando.motivo, CONECTANDO_CHATWOOT);
    assert.doesNotMatch(arrancando.motivo ?? '', /CRM_LEER_CHATWOOT/);
    assert.equal(arrancando.configurado, false, 'mientras arranca sigue sin salir nada');

    await sinc.sincronizar();
    const leyendo = envio.estado();
    assert.equal(leyendo.conectando, false);
    assert.equal(leyendo.configurado, true);
    assert.equal(leyendo.motivo, null);

    l.estado.falla = true;
    await sinc.sincronizar();
    const caido = envio.estado();
    assert.equal(caido.conectando, false);
    assert.equal(caido.configurado, false);
    assert.equal(caido.motivo, SIN_LECTURA_DE_BAJAS);
    sinc.onModuleDestroy();
  });

  it('«Chats sin una persona»: «Conectando…» en neutro mientras arranca; sin arrancar, la alarma', async () => {
    const ctx = contextoDe('00000000-0000-4000-8000-0000000000aa', '00000000-0000-4000-8000-0000000000bb');
    const sinc = sincronizador();
    const chatwoot = { configurada: () => false };
    const apagada = await new CasosSinAsignar(sinc, chatwoot as never).vista(ctx);
    assert.equal(apagada.disponible, false);
    assert.equal(apagada.conectando, false);
    assert.match(apagada.aviso ?? '', /no está leyendo Chatwoot/);

    sinc.arrancarLectura(Date.now());
    const arrancando = await new CasosSinAsignar(sinc, chatwoot as never).vista(ctx);
    assert.equal(arrancando.disponible, false);
    assert.equal(arrancando.conectando, true);
    assert.equal(arrancando.aviso, CONECTANDO_CHATWOOT_CHATS);
    sinc.onModuleDestroy();
  });
});
