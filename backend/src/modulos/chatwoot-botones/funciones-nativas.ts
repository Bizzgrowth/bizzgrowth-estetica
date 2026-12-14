/**
 * quién ve las funciones nativas de Chatwoot que no están en el contrato (Bots, Macros,
 * Automatización, Integraciones, Captain, «Añadir bandeja» y la pestaña «Configuración del bot» de cada entrada). Las
 * oculta a todos el script `frontend-crm/public/chatwoot/funciones-nativas.js`, salvo a los técnicos: un administrador de
 * Chatwoot cuyo id está en `CRM_CHATWOOT_TECNICOS` (ids separados por comas; por ejemplo `7,12,19`).
 *
 *   GET /api/chatwoot-botones/funciones-nativas   → `{tecnico: boolean}` (sesión de Chatwoot en X-Cw-*; 401 si no vale).
 *
 * Falla cerrado: sin la variable, vacía o con algo que no es un id, nadie es técnico (todo oculto) y se dice en el log.
 * Es solo VISTA: la API de Chatwoot sigue dejando a un administrador hacer todo eso; la defensa real es que las cuentas
 * del negocio sean `agent` (ver `ops/compose/prod/README.md`).
 */
import { Controller, Get, Header, Inject, Logger, Optional, Req } from '@nestjs/common';
import type { Configuracion } from '../../nucleo/configuracion';
import { Publico } from '../../nucleo/decoradores';
import { ErrorNoAutenticado } from '../../nucleo/errores-http';
import { ErrorChatwootNoDisponible } from '../chatwoot-app/consulta-chatwoot';
import type { CuentaChatwoot } from './interruptores';
import type { Cabeceras } from './panel-comun';
import { quienEnChatwoot, sesionDeCabeceras } from './sesion-chatwoot';

export const TECNICOS_CHATWOOT = 'CRM_CHATWOOT_TECNICOS';

export interface OpcionesFuncionesNativas {
  /** `null` si el CRM no tiene CHATWOOT_URL, CHATWOOT_TOKEN y CHATWOOT_CUENTA_ID. */
  cuenta: CuentaChatwoot | null;
  /** Ids de usuario de Chatwoot que ven las funciones nativas. Vacía = nadie. */
  tecnicos: number[];
}

export const OPCIONES_FUNCIONES_NATIVAS = Symbol('OPCIONES_FUNCIONES_NATIVAS');

/** Lee `CRM_CHATWOOT_TECNICOS`. Un valor mal escrito NO abre nada: deja la lista vacía y lo dice en el log. */
export function opcionesFuncionesNativas(chatwoot: Configuracion['chatwoot'], entorno: NodeJS.ProcessEnv = process.env): OpcionesFuncionesNativas {
  const registro = new Logger('FuncionesNativas');
  const cuenta = chatwoot ? { baseUrl: chatwoot.url, accountId: chatwoot.cuentaId, token: chatwoot.token } : null;
  const crudo = (entorno[TECNICOS_CHATWOOT] ?? '').trim();
  const partes = crudo ? crudo.split(',').map((p) => p.trim()) : [];
  const ok = partes.every((p) => /^[1-9]\d{0,9}$/.test(p));
  if (!ok) registro.error(`${TECNICOS_CHATWOOT} debe tener ids de Chatwoot separados por comas: nadie ve las funciones nativas`);
  const tecnicos = ok ? [...new Set(partes.map(Number))] : [];
  registro.log(`Funciones nativas de Chatwoot: ${tecnicos.length ? `solo los usuarios ${tecnicos.join(', ')}` : 'ocultas para todos'}`);
  return { cuenta, tecnicos };
}

@Controller('chatwoot-botones/funciones-nativas')
export class ControladorFuncionesNativas {
  constructor(@Optional() @Inject(OPCIONES_FUNCIONES_NATIVAS) private readonly opciones?: OpcionesFuncionesNativas) {}

  @Get()
  @Publico()
  @Header('Cache-Control', 'no-store')
  async consultar(@Req() peticion: { headers: Cabeceras }): Promise<{ tecnico: boolean }> {
    const cuenta = this.opciones?.cuenta;
    const tecnicos = this.opciones?.tecnicos ?? [];
    // Sin lista o sin Chatwoot no hay a quién enseñárselas: ni se pregunta.
    if (!cuenta || tecnicos.length === 0) return { tecnico: false };
    let persona;
    try {
      persona = await quienEnChatwoot(cuenta.baseUrl, cuenta.accountId, sesionDeCabeceras((n) => peticion.headers[n]));
    } catch (e) {
      throw new ErrorChatwootNoDisponible(`No pudimos comprobar la sesión en Chatwoot: ${(e as Error).message}`);
    }
    if (!persona) throw new ErrorNoAutenticado('Sesión de Chatwoot no válida para esta cuenta.');
    return { tecnico: persona.rol === 'administrator' && tecnicos.includes(persona.id) };
  }
}
