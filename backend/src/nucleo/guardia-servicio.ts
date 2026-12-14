import { timingSafeEqual } from 'crypto';
import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Configuracion } from './configuracion';
import { ErrorNoAutenticado } from './errores-http';

/**
 * Guardia de la API interna (`/api/interno/*`, ADR-018).
 *
 * Solo la llama otro servicio del mismo despliegue —hoy agente-ia— con
 * `Authorization: Bearer <AGENTE_TOKEN_SERVICIO>`. No hay usuario ni cuenta en
 * juego: el servicio actúa como sistema, y por eso estas rutas se marcan
 * `@Publico()` para la guardia de sesiones y llevan esta en su lugar.
 *
 * Tres capas, porque ninguna basta sola: el token; que el nginx del panel no
 * deje pasar `/api/interno/` desde fuera; y que el agente llegue por la red
 * Docker `interna`, que no publica Caddy.
 */
@Injectable()
export class GuardiaServicio implements CanActivate {
  constructor(private readonly configuracion: Configuracion) {}

  canActivate(contexto: ExecutionContext): boolean {
    const esperado = this.configuracion.agenteTokenServicio;
    if (!esperado) throw new ErrorNoAutenticado('La API interna no está habilitada en este entorno.');

    const peticion = contexto.switchToHttp().getRequest<{ headers?: Record<string, string | string[] | undefined> }>();
    const valor = peticion.headers?.authorization;
    const cabecera = Array.isArray(valor) ? valor[0] : valor;
    const recibido = (cabecera ?? '').replace(/^Bearer\s+/i, '');
    if (!coincide(recibido, esperado)) throw new ErrorNoAutenticado('Token de servicio inválido.');
    return true;
  }
}

/** Comparación en tiempo constante: no filtra por cuánto tarda en fallar. */
export function coincide(recibido: string, esperado: string): boolean {
  const a = Buffer.from(recibido);
  const b = Buffer.from(esperado);
  return a.length === b.length && timingSafeEqual(a, b);
}
