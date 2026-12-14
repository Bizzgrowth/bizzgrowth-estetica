import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { ErrorNoAutenticado } from '../../nucleo/errores-http';
import { coincide } from '../../nucleo/guardia-servicio';

/**
 * Credencial de la carga del catálogo del agente (`CRM_TOKEN_CARGA_CATALOGO`, al menos 32 caracteres).
 *
 * Es otra credencial que la del agente (`AGENTE_TOKEN_SERVICIO`) a propósito: el agente solo LEE el catálogo; quien
 * puede escribirlo es el script de carga (`backend/scripts/catalogo-agente/cargar.ts`), y solo donde alguien puso
 * esta variable. Sin ella (lo normal en producción) la ruta de carga responde 401 a todos.
 */
@Injectable()
export class ConfiguracionCargaCatalogo {
  readonly token: string | null;

  constructor() {
    const token = (process.env.CRM_TOKEN_CARGA_CATALOGO ?? '').trim();
    if (token && token.length < 32) throw new Error('CRM_TOKEN_CARGA_CATALOGO debe tener al menos 32 caracteres.');
    // si alguien pone aquí el mismo valor que el token del agente, el agente podría escribir el catálogo con su
    // credencial. Entonces la carga queda apagada (401 para todos), en vez de abrirle la escritura al agente.
    const delAgente = (process.env.AGENTE_TOKEN_SERVICIO ?? '').trim();
    this.token = token && token !== delAgente ? token : null;
  }
}

/** Guardia de `/api/interno/catalogo-agente/carga/*`: solo con `Authorization: Bearer <CRM_TOKEN_CARGA_CATALOGO>`. */
@Injectable()
export class GuardiaCargaCatalogo implements CanActivate {
  constructor(@Inject(ConfiguracionCargaCatalogo) private readonly configuracion: ConfiguracionCargaCatalogo) {}

  canActivate(contexto: ExecutionContext): boolean {
    const esperado = this.configuracion.token;
    if (!esperado) throw new ErrorNoAutenticado('La carga del catálogo no está habilitada en este entorno.');
    const peticion = contexto.switchToHttp().getRequest<{ headers?: Record<string, string | string[] | undefined> }>();
    const valor = peticion.headers?.authorization;
    const cabecera = Array.isArray(valor) ? valor[0] : valor;
    const recibido = (cabecera ?? '').replace(/^Bearer\s+/i, '');
    if (!coincide(recibido, esperado)) throw new ErrorNoAutenticado('Credencial de carga inválida.');
    return true;
  }
}
