import { BadRequestException, Body, Controller, HttpCode, Inject, Post, UseGuards } from '@nestjs/common';
import { PUERTO_MODELO } from '../llm/cliente';
import { PROVEEDORES, type Proveedor } from '../llm/proveedores';
import type { MotivoFallo } from '../llm/selector-proveedor';
import { MODELO_VALIDO } from '../nucleo/operacion';
import { GuardiaServicioAgente } from './prompt-interno';

/** La ruta, para el CRM y las pruebas. */
export const RUTA_PROBAR_MODELO = 'interno/modelo/probar';

/** Lo que el CRM necesita del modelo para la prueba (lo implementa `ModeloLiteLlm.probar`). */
export interface ProbadorModelo {
  probar(proveedor: Proveedor, modelo: string | null): Promise<{ ok: true; ms: number } | { ok: false; motivo: MotivoFallo; ms: number }>;
}

/**
 * «Probar» de «Proveedores y claves» del CRM: `POST /interno/modelo/probar`, cuerpo `{ proveedor, modelo? }`.
 *
 * El CRM nunca tiene la clave de un proveedor; el servidor sí. Esta ruta hace, con la clave puesta, la misma llamada que
 * hace una conversación (la pasarela, el alias del proveedor o el modelo elegido en el CRM), con un mensaje mínimo y sin
 * datos de clientes, y responde `{ ok, motivo?, ms }`: si respondió, o por qué no (saldo, clave, límite, tiempo…). No
 * toca el circuito ni el reparto. Mismas tres capas que `GET /interno/prompt`: token de servicio en tiempo constante,
 * Caddy no la publica y el CRM llega por la red interna.
 */
@Controller(RUTA_PROBAR_MODELO)
@UseGuards(GuardiaServicioAgente)
export class ControladorProbarModelo {
  constructor(@Inject(PUERTO_MODELO) private readonly modelo: ProbadorModelo) {}

  @Post()
  @HttpCode(200)
  async probar(@Body() cuerpo: unknown) {
    const { proveedor, modelo } = validarPeticionProbar(cuerpo);
    return this.modelo.probar(proveedor, modelo);
  }
}

/** El cuerpo, validado: un proveedor conocido y, si viene, un modelo con la forma de los del catálogo. */
export function validarPeticionProbar(cuerpo: unknown): { proveedor: Proveedor; modelo: string | null } {
  const c = cuerpo && typeof cuerpo === 'object' ? (cuerpo as Record<string, unknown>) : {};
  const proveedor = c['proveedor'];
  if (typeof proveedor !== 'string' || !(PROVEEDORES as readonly string[]).includes(proveedor)) {
    throw new BadRequestException(`proveedor debe ser uno de ${PROVEEDORES.join(', ')}.`);
  }
  const modelo = c['modelo'];
  if (modelo !== undefined && modelo !== null && (typeof modelo !== 'string' || !MODELO_VALIDO.test(modelo))) {
    throw new BadRequestException('modelo no tiene la forma de un modelo del catálogo.');
  }
  return { proveedor: proveedor as Proveedor, modelo: typeof modelo === 'string' ? modelo : null };
}
