import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MensajeriaSimulada,
  PagosSimulados,
} from '../src/integraciones/mocks';
import type {
  ProveedorMensajeria,
  ProveedorPagos,
} from '../src/integraciones/puertos';

/**
 * Pruebas de contrato de las integraciones.
 *
 * Definen lo que cualquier implementación del puerto debe cumplir, no cómo lo
 * hace el simulador. Cuando lleguen las credenciales de Meta,
 * Mercado Pago, el conector real se somete a estas mismas pruebas:
 * si las pasa, se puede enchufar sin tocar la lógica de negocio.
 */

describe('contrato · proveedor de mensajería (I10)', () => {
  it('devuelve un identificador externo que sirve de idempotencia', async () => {
    const mensajeria: ProveedorMensajeria = new MensajeriaSimulada();
    const enviado = await mensajeria.enviar({
      destinatario: '+573001112233',
      texto: 'Tu cita quedó agendada.',
      referencia: 'cita-1',
    });
    assert.ok(enviado.idExterno.length > 0);
    assert.equal(enviado.estado, 'enviado');
  });

  it('conserva la referencia del CRM para poder cruzar la respuesta', async () => {
    const mensajeria = new MensajeriaSimulada();
    await mensajeria.enviar({ destinatario: '+573001112233', texto: 'Hola', referencia: 'cita-9' });
    assert.equal(mensajeria.historial()[0]?.referencia, 'cita-9');
  });

  it('falla cuando el canal no está disponible', async () => {
    const mensajeria = new MensajeriaSimulada();
    mensajeria.simularCaida(true);
    await assert.rejects(() =>
      mensajeria.enviar({ destinatario: '+573001112233', texto: 'Hola', referencia: 'x' }),
    );
  });
});

describe('contrato · proveedor de pagos (I5)', () => {
  it('emite un enlace y deja el pago pendiente', async () => {
    const pagos: ProveedorPagos = new PagosSimulados();
    const enlace = await pagos.crearEnlace({
      pagoId: 'pago-1',
      montoCop: 150_000,
      descripcion: 'Asesoría',
      referencia: 'pago-1',
    });
    assert.ok(enlace.url.startsWith('http'));
    assert.equal(await pagos.consultarEstado(enlace.idExterno), 'pendiente');
  });

  it('un pago aprobado por la pasarela sigue siendo solo información', async () => {
    // La pasarela informa; la reserva del cupo exige validación humana
    //. El puerto no expone ninguna forma de confirmar.
    const pagos = new PagosSimulados();
    const enlace = await pagos.crearEnlace({
      pagoId: 'pago-2', montoCop: 150_000, descripcion: 'Asesoría', referencia: 'pago-2',
    });
    pagos.simularPago(enlace.idExterno, 'aprobado');
    assert.equal(await pagos.consultarEstado(enlace.idExterno), 'aprobado');
    assert.equal('confirmar' in pagos, false, 'el puerto no debe poder confirmar una cita');
  });

  it('falla cuando la pasarela no responde', async () => {
    const pagos = new PagosSimulados();
    pagos.simularCaida(true);
    await assert.rejects(() =>
      pagos.crearEnlace({ pagoId: 'p', montoCop: 1, descripcion: 'x', referencia: 'p' }),
    );
  });
});
