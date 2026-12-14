import type { Provider } from '@nestjs/common';
import { CasosConectorMercadoPago, OPCIONES_MERCADO_PAGO, type OpcionesConectorMercadoPago } from './conector-mercadopago';
import { ControladorAvisosMercadoPago, ControladorConectorMercadoPago } from './controlador-mercadopago';
import { PagosMercadoPago } from './pagos-mercadopago';
import { ReceptorAvisosMercadoPago } from './receptor-mercadopago';

/**
 * Mercado Pago (cobros con enlace de pago): la fila de «Conexiones», la pasarela conmutable que `app.module.ts`
 * registra como `PROVEEDOR_PAGOS` (apagada, sigue la simulada) y el receptor de avisos firmados. Usa `AlmacenConectores`
 * (de `PROVEEDORES_CONECTORES`), `PagosSimulados`, `BaseDatos`, `Auditor` y `CasosMfa`, que ya registra `app.module.ts`.
 * Cómo conectarla: `backend/src/integraciones/mercadopago/LEEME.md`.
 */
export const CONTROLADORES_MERCADO_PAGO = [ControladorConectorMercadoPago, ControladorAvisosMercadoPago];

export const PROVEEDORES_MERCADO_PAGO: Provider[] = [
  CasosConectorMercadoPago,
  PagosMercadoPago,
  ReceptorAvisosMercadoPago,
  { provide: OPCIONES_MERCADO_PAGO, useValue: { entorno: process.env } satisfies OpcionesConectorMercadoPago },
];

export { PagosMercadoPago } from './pagos-mercadopago';
