import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { BaseDatos } from '../../nucleo/base-datos';
import { CasosScoring } from '../scoring/casos-scoring';
import { ETIQUETA_DE_NIVEL, EtiquetasTemperatura, esNivel, type NivelTemperatura } from './etiquetas-temperatura';
import { sqlLeadActivo } from './lead-activo';
import { SincronizadorChatwoot } from './sincronizador-chatwoot';

const TEMPERATURAS: ReadonlySet<string> = new Set(Object.values(ETIQUETA_DE_NIVEL));

export type ResultadoTemperaturaEtiqueta =
  | 'nada'
  | 'propia'
  | 'ambigua'
  | 'sin_lead'
  | 'fijada'
  | 'sin_cambio'
  | 'soltada'
  | 'error';

/**
 * la etiqueta `frio`, `tibio` o `caliente` que una asesora pone en una conversación de Chatwoot es
 * una temperatura puesta a mano, igual que fijarla en la ficha o reclasificar en el tablero del CRM. El CRM la guarda
 * (`CasosScoring.fijarNivel`, vista `etiqueta_chatwoot`), el recálculo no la pisa y la vuelta de etiquetas quita las otras
 * dos. Quitar esa etiqueta sin poner otra la devuelve a automática. La regla de cuánto dura está en
 * `scoring/temperatura-manual.ts`.
 *
 * Medido en producción (solo conteos): del 4 al se añadieron 93 etiquetas de temperatura en 87
 * conversaciones y ninguna temperatura quedó fijada en el CRM (0 de 3.329): lo que ponía una asesora lo pisaba la vuelta
 * siguiente.
 *
 * Lo llama el receptor del webhook de cuenta de Chatwoot (`ReceptorWebhookChatwoot`) con el cambio de etiquetas. El
 * webhook no dice quién cambió las etiquetas, así que no se toma por decisión de una persona:
 *  - la que acaba de poner el propio CRM (`EtiquetasTemperatura.esPropio`, el delta enviado hace menos de 5 min);
 *  - la que coincide con la temperatura automática que ya tiene el lead (no cambia nada y, con dos procesos de la API,
 *    el delta pudo salir del otro);
 *  - dos o más temperaturas a la vez (no se sabe cuál quiso).
 * Qué lead: el de la ficha del CRM de la conversación (`ficha_crm`) o, sin ella, el lead activo de su teléfono (la regla de
 * `etiquetas-temperatura.ts`), sacado de la foto del sincronizador. Sin conversación en la foto, no hace nada. Nunca lanza.
 */
@Injectable()
export class TemperaturaDesdeEtiquetas {
  private readonly log = new Logger('TemperaturaDesdeEtiquetas');

  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(SincronizadorChatwoot) private readonly sincronizador: Pick<SincronizadorChatwoot, 'todas'>,
    @Inject(CasosScoring) private readonly scoring: Pick<CasosScoring, 'fijarNivel' | 'soltarNivel'>,
    @Optional() @Inject(EtiquetasTemperatura) private readonly etiquetas?: Pick<EtiquetasTemperatura, 'esPropio' | 'reconciliarLead'> | null,
  ) {}

  async aplicar(
    cuentaId: string,
    conversacionId: number,
    cambio: { anadidas: readonly string[]; quitadas: readonly string[]; actuales?: readonly string[] },
    ahora: number = Date.now(),
  ): Promise<ResultadoTemperaturaEtiqueta> {
    try {
      const puestas = cambio.anadidas.filter(e => TEMPERATURAS.has(e));
      const quitadas = cambio.quitadas.filter(e => TEMPERATURAS.has(e));
      if (puestas.length === 0 && quitadas.length === 0) return 'nada';
      if (puestas.length > 1) return 'ambigua';
      const nivel = puestas[0];
      if (nivel && this.etiquetas?.esPropio(conversacionId, nivel, ahora)) return 'propia';

      const lead = await this.leadDe(cuentaId, conversacionId);
      if (!lead) return 'sin_lead';

      if (nivel && esNivel(nivel)) {
        if (lead.nivel_fijado === null && lead.nivel === nivel) return 'propia';
        // Ya estaba a mano en ese nivel (p. ej. el delta que puso el CRM tras fijarla en el tablero): no se toca.
        if (lead.nivel_fijado === nivel) return 'sin_cambio';
        const hecho = await this.scoring.fijarNivel(cuentaId, lead.id, nivel as NivelTemperatura, { vista: 'etiqueta_chatwoot', conversacionId });
        // Si quedó otra temperatura en la conversación, la vuelta de un lead la quita ya (delta: quitar las otras dos).
        const otras = (cambio.actuales ?? []).filter(e => TEMPERATURAS.has(e) && e !== nivel);
        if (otras.length > 0) void this.etiquetas?.reconciliarLead(lead.id);
        this.log.log(`conversación=${conversacionId} temperatura=${nivel} a mano por etiqueta${hecho.cambio ? '' : ' (ya estaba)'}`);
        return hecho.cambio ? 'fijada' : 'sin_cambio';
      }

      // Quitó una temperatura sin poner otra: si era la puesta a mano y no queda ninguna, vuelve a automática.
      const quedan = (cambio.actuales ?? []).some(e => TEMPERATURAS.has(e));
      if (!quedan && lead.nivel_fijado !== null && quitadas.includes(lead.nivel_fijado)) {
        const hecho = await this.scoring.soltarNivel(cuentaId, lead.id, { vista: 'etiqueta_chatwoot', conversacionId });
        this.log.log(`conversación=${conversacionId} temperatura automática otra vez (quitaron la etiqueta)`);
        return hecho.cambio ? 'soltada' : 'sin_cambio';
      }
      return 'nada';
    } catch (error) {
      this.log.warn(`No se pudo aplicar la temperatura de la etiqueta en la conversación ${conversacionId}: ${(error as Error).message}`);
      return 'error';
    }
  }

  private async leadDe(cuentaId: string, conversacionId: number): Promise<{ id: string; nivel: string | null; nivel_fijado: string | null } | null> {
    const conversacion = this.sincronizador.todas().find(c => c.id === conversacionId);
    if (!conversacion) return null;
    const porFicha = conversacion.ficha?.tipo === 'lead' ? conversacion.ficha.id : null;
    if (!porFicha && !conversacion.identidadHash) return null;
    const r = await this.db.query<{ id: string; nivel: string | null; nivel_fijado: string | null }>(
      `SELECT l.id, s.nivel, s.nivel_fijado
         FROM leads l LEFT JOIN lead_scores s ON s.lead_id = l.id
        WHERE l.cuenta_id = $1 AND ${sqlLeadActivo('l')} AND NOT l.es_demo
          AND (l.id::text = $2 OR ($2::text IS NULL AND l.telefono_hash = $3))
        ORDER BY l.creado_en DESC, l.id
        LIMIT 1`,
      [cuentaId, porFicha, porFicha ? null : conversacion.identidadHash],
    );
    return r.rows[0] ?? null;
  }
}
