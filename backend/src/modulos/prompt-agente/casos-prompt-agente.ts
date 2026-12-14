import { Inject, Injectable } from '@nestjs/common';
import { PERMISO_IA_GESTIONAR, TONOS_AGENTE, type CodigoPermiso, type TonoAgente } from '../../comun/contratos';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorProhibido } from '../../nucleo/errores-http';
import { puedeEfectivo } from '../../nucleo/guardia';
import { exigirCuenta } from '../exigir';
import { ClienteAgentePrompt, ErrorAgenteNoDisponible } from './cliente-agente-prompt';
import { FormaInesperada, vistaDesdeAgente, type PromptAgenteVista } from './vista-prompt-agente';

/**
 * El prompt es parte del módulo «Inteligencia artificial»: lo ve quien tiene su
 * único permiso, `ia:gestionar` (
 * migración 074), también en la Dashboard App `/chatwoot-prompt-ia`.
 */
export const PERMISO_PROMPT_AGENTE: CodigoPermiso = PERMISO_IA_GESTIONAR;

/**
 * «ver el prompt principal del agente que está funcionando,
 * también en Chatwoot» (cliente, por el equipo; «Verlo en
 * Chatwoot», solo lectura).
 *
 * En este orden:
 * 1. la cuenta de la sesión y el permiso (403 sin preguntar nada al agente);
 * 2. que la cuenta es la que atiende el agente: la primera activa, la misma
 *    regla de `CasosAgenteInterno.cuentaActiva()` (404 si no);
 * 3. el tono y el valor de la asesoría de esa cuenta (`ajustes_cuenta`),
 *    los mismos que el CRM le da al agente en cada turno (`/contexto`);
 * 4. el agente arma el prompt con esos ajustes y el CRM lo revisa campo a
 *    campo antes de enseñarlo (`vistaDesdeAgente`).
 * Nada se escribe: ni en la base ni en el agente.
 */
@Injectable()
export class CasosPromptAgente {
  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(ClienteAgentePrompt) private readonly agente: Pick<ClienteAgentePrompt, 'leer'>,
  ) {}

  async ver(contexto: Contexto): Promise<PromptAgenteVista> {
    const cuentaId = exigirCuenta(contexto);
    if (!(await puedeEfectivo(this.db, contexto, PERMISO_PROMPT_AGENTE))) throw new ErrorProhibido();
    const delAgente = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en LIMIT 1`);
    if (delAgente.rows[0]?.id !== cuentaId) throw new ErrorNoEncontrado('La IA atiende otro negocio del CRM: cámbiate a ese negocio para ver esto.');
    const fila = (
      await this.db.query<{ tono: string; costo_asesoria_cop: number | string }>(`SELECT tono, costo_asesoria_cop FROM ajustes_cuenta WHERE cuenta_id = $1`, [cuentaId])
    ).rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos los ajustes de este negocio.');
    const costo = Number(fila.costo_asesoria_cop);
    if (!(TONOS_AGENTE as readonly string[]).includes(fila.tono) || !Number.isInteger(costo) || costo < 0) {
      throw new ErrorAgenteNoDisponible('El tono o el valor de la asesoría del negocio no son válidos. Revísalos en los ajustes de la IA.');
    }
    const ajustes = { tono: fila.tono as TonoAgente, costoAsesoriaCop: costo };
    const crudo = await this.agente.leer(ajustes);
    try {
      return vistaDesdeAgente(crudo, ajustes, new Date());
    } catch (error) {
      if (error instanceof FormaInesperada) throw new ErrorAgenteNoDisponible('La IA respondió algo que no entendemos.');
      throw error;
    }
  }
}
