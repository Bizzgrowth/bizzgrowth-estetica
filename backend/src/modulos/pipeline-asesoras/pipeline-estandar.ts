import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { BaseDatos } from '../../nucleo/base-datos';
import { ErrorConflicto } from '../../nucleo/errores-http';
import { LectorChatwoot } from '../../integraciones/lector-chatwoot';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { CasosPipelineAsesoras } from './casos-pipeline-asesoras';
import { modoPipelineAuto } from './pipeline-automatico';

/**
 * El pipeline ESTANDARIZADO de las asesoras y su primera etapa (pedido del
 * responsable, decisión 1 de las preguntas de opciones de ese
 * día: «Toda conversación entra a la primera etapa»).
 *
 * El estandarizado es el mismo que mueve el pipeline automático (
 * `pipeline-automatico.ts`): el ÚNICO pipeline activo de leads con reglas en
 * `pipeline_etapa_auto` (057; hoy «Contact center»). Su primera etapa es la de
 * la regla `general` («General», orden 0 en producción), la
 * misma en la que el motor coloca a quien no tiene señales: así el motor sigue
 * avanzándola desde ahí. Con ninguno o con más de uno, no hay estandarizado
 * (`null`): no se adivina.
 */
export interface PipelineEstandar {
  pipelineId: string;
  nombre: string;
  /** La etapa de la regla `general`. */
  primeraEtapaId: string;
  /** Las etapas en su orden (para el desplegable de la ficha). */
  etapas: { id: string; nombre: string }[];
}

export async function pipelineEstandar(db: Pick<BaseDatos, 'query'>, cuentaId: string): Promise<PipelineEstandar | null> {
  const filas = await db.query<{ pipeline_id: string; nombre: string; etapa_id: string; regla: string }>(
    `SELECT a.pipeline_id, p.nombre, a.etapa_id, a.regla
     FROM pipeline_etapa_auto a JOIN pipelines p ON p.id = a.pipeline_id
     WHERE p.cuenta_id = $1 AND p.activo AND p.tipo_persona = 'lead'`,
    [cuentaId],
  );
  const ids = [...new Set(filas.rows.map((f) => f.pipeline_id))];
  if (ids.length !== 1) return null;
  const general = filas.rows.find((f) => f.regla === 'general');
  if (!general) return null;
  const etapas = await db.query<{ id: string; nombre: string }>(`SELECT id, nombre FROM pipeline_etapas WHERE pipeline_id = $1 ORDER BY orden, id`, [ids[0]]);
  return { pipelineId: ids[0]!, nombre: general.nombre, primeraEtapaId: general.etapa_id, etapas: etapas.rows.map((e) => ({ id: e.id, nombre: e.nombre })) };
}

/** Las bandejas que lee el CRM (`CHATWOOT_BANDEJAS_CRM`, la misma regla que el sincronizador); `null` = todas. */
export function bandejasDelCrm(entorno: NodeJS.ProcessEnv = process.env): Set<number> | null {
  const crudo = (entorno.CHATWOOT_BANDEJAS_CRM ?? '').trim();
  if (!crudo) return null;
  const ids = crudo.split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0);
  return ids.length ? new Set(ids) : null;
}

export type ResultadoEntrada = 'colocado' | 'ya_estaba' | 'apagado' | 'otra_bandeja' | 'bandeja_desconocida' | 'sin_pipeline' | 'fallo';

/**
 * Coloca un lead RECIÉN CREADO desde Chatwoot (el alta del agente,
 * `CasosAgenteInterno.identificar`, o el alta desde Chatwoot del CRM con la IA
 * apagada, `interno/alta-desde-chatwoot.ts` decisión 3: el mismo
 * camino) en la primera etapa del pipeline
 * estandarizado, en el acto: así nadie se ve «Sin pipeline» en la ficha
 * mientras el motor da su vuelta (cada 60 s).
 *
 * - Por el mismo camino que el motor (`CasosPipelineAsesoras.moverAutomatico`
 *   → `moverNucleo`): historial con `origen = 'automatico'` y la regla
 *   `general.alta_lead`, auditoría, posición sin fijar (el motor la sigue
 *   avanzando), una persona en un solo pipeline, sin pisar a nadie (409 = ya
 *   la colocó otro: no es un error).
 * - Solo con `CRM_PIPELINE_AUTO=encendido`: es parte del pipeline automático
 *   (apagado o en ensayo no coloca a nadie).
 * - Solo si la conversación es de una bandeja del CRM (`CHATWOOT_BANDEJAS_CRM`
 * y, las líneas por QR; las pruebas de la bandeja 5 no entran). La bandeja sale de la foto del
 *   sincronizador o, si aún no la tiene, de Chatwoot (una lectura). Si no se
 *   sabe, no se coloca: el motor la colocará en su vuelta si es de una bandeja
 *   del CRM.
 * - Nunca lanza: el alta del agente no puede fallar por esto (se registra).
 */
@Injectable()
export class EntradaPipelineEstandar {
  private readonly registro = new Logger('EntradaPipeline');

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(CasosPipelineAsesoras) private readonly casos: Pick<CasosPipelineAsesoras, 'moverAutomatico'>,
    // `filtroBandejas` (con las líneas por QR); sin él (dobles de las pruebas), `CHATWOOT_BANDEJAS_CRM`.
    @Optional() @Inject(SincronizadorChatwoot) private readonly sincronizador?:
      | (Pick<SincronizadorChatwoot, 'conversacion'> & Partial<Pick<SincronizadorChatwoot, 'filtroBandejas'>>)
      | null,
    @Optional() @Inject(LectorChatwoot) private readonly lector?: Pick<LectorChatwoot, 'configurado' | 'bandejaDe'> | null,
  ) {}

  async colocarNuevoLead(cuentaId: string, leadId: string, conversacionCruda: string | number | null): Promise<ResultadoEntrada> {
    try {
      if (modoPipelineAuto() !== 'encendido') return 'apagado';
      const conversacionId = Number(conversacionCruda);
      const conversacion = Number.isSafeInteger(conversacionId) && conversacionId > 0 ? conversacionId : null;
      // Solo las bandejas de CHATWOOT_BANDEJAS_CRM entran al CRM y al pipeline; los leads de las demás no entran aquí
      // ni el motor los coloca.
      // también las líneas por QR, que entran al pipeline como las de CHATWOOT_BANDEJAS_CRM.
      const filtro = this.sincronizador?.filtroBandejas ? this.sincronizador.filtroBandejas() : bandejasDelCrm();
      if (filtro) {
        const bandeja = conversacion === null ? null : await this.bandejaDe(conversacion);
        if (bandeja === null) return 'bandeja_desconocida';
        if (!filtro.has(bandeja)) return 'otra_bandeja';
      }
      const estandar = await pipelineEstandar(this.db, cuentaId);
      if (!estandar) {
        this.registro.warn('No hay un pipeline estandarizado (uno solo, activo, de leads, con reglas automáticas y etapa «general»): el lead nuevo queda sin etapa.');
        return 'sin_pipeline';
      }
      const r = await this.casos.moverAutomatico({
        cuentaId,
        pipelineId: estandar.pipelineId,
        etapaId: estandar.primeraEtapaId,
        leadId,
        conversacionId: conversacion,
        regla: 'general.alta_lead',
        desdeEtapaId: null,
        soloSiAutomatica: true,
      });
      return r.cambio ? 'colocado' : 'ya_estaba';
    } catch (error) {
      if (error instanceof ErrorConflicto) return 'ya_estaba';
      // Ids y el mensaje; nada del cliente.
      this.registro.warn(`No se pudo colocar el lead ${leadId} en la primera etapa: ${(error as Error).message}`);
      return 'fallo';
    }
  }

  /**
   * un lead creado A MANO en el panel entra en la primera etapa del pipeline estandarizado, con
   * la misma regla que el alta desde Chatwoot (`CRM_PIPELINE_AUTO=encendido`, el pipeline estandarizado y su etapa
   * `general`, por `moverAutomatico`, sin fijar y sin pisar a nadie). No tiene conversación, así que no se mira la
   * bandeja: lo creó una persona del negocio. Regla `general.alta_manual`. Nunca lanza: crear el lead no falla por
   * esto, y desde su ficha se le puede poner en un pipeline.
   */
  async colocarLeadManual(cuentaId: string, leadId: string): Promise<ResultadoEntrada> {
    try {
      if (modoPipelineAuto() !== 'encendido') return 'apagado';
      const estandar = await pipelineEstandar(this.db, cuentaId);
      if (!estandar) return 'sin_pipeline';
      const r = await this.casos.moverAutomatico({
        cuentaId,
        pipelineId: estandar.pipelineId,
        etapaId: estandar.primeraEtapaId,
        leadId,
        conversacionId: null,
        regla: 'general.alta_manual',
        desdeEtapaId: null,
        soloSiAutomatica: true,
      });
      return r.cambio ? 'colocado' : 'ya_estaba';
    } catch (error) {
      if (error instanceof ErrorConflicto) return 'ya_estaba';
      this.registro.warn(`No se pudo colocar el lead ${leadId} (alta a mano) en la primera etapa: ${(error as Error).message}`);
      return 'fallo';
    }
  }

  private async bandejaDe(conversacion: number): Promise<number | null> {
    const enFoto = this.sincronizador?.conversacion(conversacion);
    if (enFoto) return enFoto.bandejaId;
    if (!this.lector?.configurado()) return null;
    try {
      return await this.lector.bandejaDe(conversacion);
    } catch {
      return null;
    }
  }
}
