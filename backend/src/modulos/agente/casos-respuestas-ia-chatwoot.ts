import { Inject, Injectable } from '@nestjs/common';
import {
  PERMISO_RESPUESTAS_IA_CHATWOOT,
  type CodigoPermiso,
  type MarcaRespuestaIaVista,
  type RespuestasIaChatwoot,
} from '../../comun/contratos';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorProhibido } from '../../nucleo/errores-http';
import { puedeEfectivo } from '../../nucleo/guardia';
import { ConsultaChatwoot } from '../chatwoot-app/consulta-chatwoot';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { exigirCuenta } from '../exigir';
import { CasosRespuestasIa } from './casos-respuestas-ia';
import { leerMarca, validarIdChatwoot } from './respuestas-ia';

/**
 * Lo que pinta la Dashboard App «Respuestas de la IA» dentro de una
 * conversación de Chatwoot: las respuestas del agente en ESA conversación (lo
 * mismo que `GET /respuestas-ia/conversaciones/:n`) y si quien mira puede
 * marcarlas. Dentro del iframe no se carga `/sesion/yo`, así que el permiso lo
 * dice el servidor, como `puedeMover` del pipeline o `acciones` de la Ficha CRM.
 *
 * El tipo vive en `contratos/src/respuestas-ia.ts` (A-CWIA: antes estaba copiado aquí y en el panel).
 */
export type { RespuestasIaChatwoot };

const OTRA_CUENTA = 'Esta conversación es de otro negocio del CRM: cámbiate a ese negocio para verla.';
const BANDEJA_NO_LEIDA = 'Esta conversación es de una línea que el CRM no lee.';
const TODAVIA_NO_LEIDA = 'El CRM todavía no ha leído esta conversación de Chatwoot. Vuelve a intentarlo en un minuto.';

/**
 * «Respuestas de la IA» dentro de Chatwoot (; como Dashboard
 * App «todo lo que se integre con la IA se trabaja en Chatwoot»
 * [ENT l.700–712]).
 *
 * No hay lógica nueva de respuestas ni de marcas: se delega en
 * `CasosRespuestasIa` (la del panel), así que la vista, la marca y la
 * auditoría son las mismas. Lo único que se añade es la comprobación de la
 * conversación: del iframe solo llega un número (el contexto que Chatwoot
 * manda por `postMessage` no va firmado, v4.17.1 `DashboardApp/Frame.vue`), y
 * antes de enseñar o marcar nada se comprueba, en este orden:
 *
 * 1. el permiso de atender conversaciones, `PERMISO_RESPUESTAS_IA_CHATWOOT`
 *    (403 sin leer Chatwoot ni la base de respuestas); el del módulo IA no
 *    hace falta aquí;
 * 2. que la cuenta del CRM de la sesión es la de Chatwoot (si no, 404 sin
 *    preguntar a Chatwoot);
 * 3. que Chatwoot, con el token del CRM y su `CHATWOOT_CUENTA_ID`, tiene esa
 *    conversación AHORA (`ConsultaChatwoot`: 404 si no existe en esa cuenta,
 *    502 si Chatwoot no responde o devuelve otra);
 * 4. que es de una bandeja que lee el CRM (`CHATWOOT_BANDEJAS_CRM`) y que el
 *    CRM ya la leyó, con la misma bandeja (404 si no).
 */
@Injectable()
export class CasosRespuestasIaChatwoot {
  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(CasosRespuestasIa) private readonly casos: CasosRespuestasIa,
    @Inject(ConsultaChatwoot) private readonly chatwoot: ConsultaChatwoot,
    @Inject(SincronizadorChatwoot) private readonly sincronizador: SincronizadorChatwoot,
  ) {}

  /** `GET /respuestas-ia/chatwoot?conversacion=<n>`: las respuestas del agente en esa conversación. */
  async vista(contexto: Contexto, conversacionCruda: unknown): Promise<RespuestasIaChatwoot> {
    const cuentaId = exigirCuenta(contexto);
    await this.exigir(contexto, PERMISO_RESPUESTAS_IA_CHATWOOT);
    const conversacion = await this.comprobar(cuentaId, conversacionCruda);
    const detalle = await this.casos.conversacion(contexto, conversacion, PERMISO_RESPUESTAS_IA_CHATWOOT);
    return {
      ...detalle,
      // `casos.conversacion` ya solo lee esa; se vuelve a cortar aquí para que nada de otra se cuele.
      items: detalle.items.filter(item => item.conversacion === conversacion),
      puedeMarcar: await puedeEfectivo(this.db, contexto, PERMISO_RESPUESTAS_IA_CHATWOOT),
    };
  }

  /**
   * `PUT /respuestas-ia/chatwoot/:mensaje/marca`, cuerpo `{ conversacion,
   * categoria, comentario }`: la misma marca que el panel (una por respuesta;
   * volver a marcar la sustituye) y la misma auditoría, porque la escribe
   * `CasosRespuestasIa.marcar`.
   */
  async marcar(contexto: Contexto, mensajeParam: unknown, cuerpo: unknown): Promise<MarcaRespuestaIaVista> {
    const cuentaId = exigirCuenta(contexto);
    await this.exigir(contexto, PERMISO_RESPUESTAS_IA_CHATWOOT);
    validarIdChatwoot(mensajeParam, 'mensaje');
    const datos = leerMarca(cuerpo);
    await this.comprobar(cuentaId, datos.conversacion);
    return this.casos.marcar(contexto, mensajeParam, cuerpo, PERMISO_RESPUESTAS_IA_CHATWOOT);
  }

  /** El número de la conversación, comprobado contra la cuenta, Chatwoot y lo que lee el CRM. */
  private async comprobar(cuentaId: string, conversacionCruda: unknown): Promise<number> {
    const id = validarIdChatwoot(conversacionCruda, 'conversacion');
    if (!(await this.casos.esCuentaDeChatwoot(cuentaId))) throw new ErrorNoEncontrado(OTRA_CUENTA);
    const leida = await this.chatwoot.conversacion(id);
    const bandeja = Number(leida.inbox_id);
    const filtro = this.sincronizador.filtroBandejas();
    if (filtro && !filtro.has(bandeja)) throw new ErrorNoEncontrado(BANDEJA_NO_LEIDA);
    const conocida = this.sincronizador.todas().find(c => c.id === id);
    if (!conocida || conocida.bandejaId !== bandeja) throw new ErrorNoEncontrado(TODAVIA_NO_LEIDA);
    return id;
  }

  private async exigir(contexto: Contexto, permiso: CodigoPermiso): Promise<void> {
    if (!(await puedeEfectivo(this.db, contexto, permiso))) throw new ErrorProhibido();
  }
}
