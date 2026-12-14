import { createHash, randomBytes } from 'crypto';
import { Injectable } from '@nestjs/common';
import jwt from 'jsonwebtoken';
import { esNombreRol, type NombreRol } from '../comun/contratos';
import { Configuracion } from './configuracion';
import { ErrorNoAutenticado } from './errores-http';

export interface CargaAcceso {
  sub: string;
  rol: NombreRol;
  cuentaId: string | null;
  /**
   * La sesión de la que sale el token (`sesiones.familia_id`): la misma para todos los refrescos de un inicio de sesión.
   * La guardia comprueba en cada petición que siga viva; al cerrar la sesión o al detectar el reúso de un refresh, el
   * token deja de servir aunque no haya vencido. Un token emitido antes de existir este campo no lo trae: vale hasta que
   * vence (15 minutos).
   */
  sid?: string;
}

@Injectable()
export class Tokens {
  constructor(private readonly configuracion: Configuracion) {}

  firmarAcceso(carga: CargaAcceso): { token: string; expiraEn: number } {
    const token = jwt.sign(
      { sub: carga.sub, rol: carga.rol, cuentaId: carga.cuentaId, ...(carga.sid ? { sid: carga.sid } : {}) },
      this.configuracion.jwtSecreto,
      { expiresIn: '15m' },
    );
    const leido = jwt.decode(token);
    if (!leido || typeof leido === 'string' || typeof leido.exp !== 'number') {
      throw new ErrorNoAutenticado('No se pudo emitir la sesión.');
    }
    return { token, expiraEn: leido.exp };
  }

  leerAcceso(token: string): CargaAcceso {
    try {
      const leido = jwt.verify(token, this.configuracion.jwtSecreto);
      if (typeof leido === 'string' || typeof leido.sub !== 'string' || !esNombreRol(leido.rol)) {
        throw new ErrorNoAutenticado();
      }
      const cuentaId = leido.cuentaId;
      if (cuentaId !== null && typeof cuentaId !== 'string') throw new ErrorNoAutenticado();
      if (leido.sid !== undefined && typeof leido.sid !== 'string') throw new ErrorNoAutenticado();
      return { sub: leido.sub, rol: leido.rol, cuentaId: cuentaId ?? null, ...(typeof leido.sid === 'string' ? { sid: leido.sid } : {}) };
    } catch (error) {
      if (error instanceof ErrorNoAutenticado) throw error;
      throw new ErrorNoAutenticado('La sesión expiró o no es válida.');
    }
  }
}

export class TokenOpaco {
  emitir(): { crudo: string; hash: string } {
    const crudo = randomBytes(32).toString('base64url');
    return { crudo, hash: this.hash(crudo) };
  }
  hash(crudo: string): string {
    return createHash('sha256').update(crudo).digest('hex');
  }
}
