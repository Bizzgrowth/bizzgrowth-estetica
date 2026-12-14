import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { BaseDatos } from '../../nucleo/base-datos';
import { Configuracion } from '../../nucleo/configuracion';
import type { ConversacionDerivada } from './conversaciones-derivadas';
import { SincronizadorChatwoot } from './sincronizador-chatwoot';

/**
 * La asesora de cada lead, desde Chatwoot (del
 * ). La asignación de una conversación vive en Chatwoot
 * (`meta.assignee`, que el sincronizador ya trae como `asignadaA`); el CRM la
 * copia a `leads.asignado_a`, de donde salen «Carga por asesora», el nombre de
 * la asesora en «Lo más urgente» y el alcance «Tus leads». **Chatwoot manda**:
 * el CRM no reparte conversaciones ni corrige a Chatwoot.
 *
 * **Quién es quién.** Un usuario de Chatwoot es un usuario del CRM solo si
 * alguien los vinculó en «Pipeline» → «Equipos» → «Asesoras en Chatwoot»
 * (`usuarios_chatwoot`, 094). Sin ningún vínculo esta vuelta no toca nada: así
 * no borra lo que el CRM asignó por su cuenta antes de configurarlo.
 *
 * **Qué conversación.** La más reciente del lead (por última actividad) entre
 * las de la foto del sincronizador, cruzada por el teléfono (la regla del
 * pipeline automático: con teléfono, solo el teléfono decide; `ficha_crm`, solo
 * sin identidad). Una conversación de un teléfono de cliente no es de un lead
 * (cliente primero). Un lead sin conversación en la foto no se toca.
 *
 * **Qué escribe.** Con al menos un vínculo, el lead queda con el usuario del
 * CRM de la asesora asignada en Chatwoot, o sin asesora si la conversación no
 * está asignada a nadie o lo está a alguien sin vincular. Solo donde hay
 * diferencia, en una sola sentencia por vuelta y con un tope
 * ({@link TOPE_POR_VUELTA}); el resto, en la siguiente. Es un espejo de
 * Chatwoot, que guarda quién asignó qué: aquí no se audita cada copia; el
 * registro lleva conteos, nunca personas.
 *
 * Corre donde corre el sincronizador (la API; no el worker), cada {@link CADA_MS}.
 */

export const CADA_MS = 60_000;
/** Leads que se actualizan por vuelta, como mucho. */
export const TOPE_POR_VUELTA = 500;

export interface ResultadoAsignacion {
  estado: 'sin_lectura' | 'sin_cuenta' | 'sin_vinculos' | 'hecha' | 'en_curso';
  /** Leads con una conversación en la foto. */
  leads: number;
  actualizados: number;
  pendientes: number;
}

@Injectable()
export class AsignacionDesdeChatwoot implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('AsignacionDesdeChatwoot');
  private temporizador: NodeJS.Timeout | null = null;
  private detenido = false;
  private enCurso: Promise<ResultadoAsignacion> | null = null;

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(Configuracion) private readonly configuracion: Pick<Configuracion, 'modoProceso'>,
    @Inject(SincronizadorChatwoot) private readonly sincronizador: Pick<SincronizadorChatwoot, 'estado' | 'todas'>,
  ) {}

  onModuleInit(): void {
    if (this.configuracion.modoProceso === 'worker') return;
    this.programar();
  }

  onModuleDestroy(): void {
    this.detenido = true;
    if (this.temporizador) clearTimeout(this.temporizador);
  }

  private programar(): void {
    if (this.detenido) return;
    this.temporizador = setTimeout(() => {
      void this.reconciliar().finally(() => this.programar());
    }, CADA_MS);
    this.temporizador.unref?.();
  }

  /** Una vuelta. Nunca lanza ni corren dos a la vez. */
  reconciliar(): Promise<ResultadoAsignacion> {
    if (this.enCurso) return Promise.resolve({ estado: 'en_curso', leads: 0, actualizados: 0, pendientes: 0 });
    this.enCurso = this.vuelta()
      .catch((error) => {
        this.log.warn(`La vuelta de la asignación desde Chatwoot falló: ${(error as Error).message}`);
        return { estado: 'hecha' as const, leads: 0, actualizados: 0, pendientes: 0 };
      })
      .finally(() => {
        this.enCurso = null;
      });
    return this.enCurso;
  }

  private async vuelta(): Promise<ResultadoAsignacion> {
    const vacio = (estado: ResultadoAsignacion['estado']): ResultadoAsignacion => ({ estado, leads: 0, actualizados: 0, pendientes: 0 });
    if (!this.sincronizador.estado().disponible) return vacio('sin_lectura');
    const cuenta = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en LIMIT 1`);
    const cuentaId = cuenta.rows[0]?.id;
    if (!cuentaId) return vacio('sin_cuenta');

    const vinculos = await this.db.query<{ usuario_id: string; chatwoot_user_id: number }>(
      `SELECT usuario_id, chatwoot_user_id FROM usuarios_chatwoot WHERE cuenta_id = $1`,
      [cuentaId],
    );
    if (vinculos.rows.length === 0) return vacio('sin_vinculos');
    const usuarioDe = new Map(vinculos.rows.map((v) => [Number(v.chatwoot_user_id), v.usuario_id]));

    const deseado = await this.asesoraPorLead(cuentaId, this.sincronizador.todas(), usuarioDe);
    if (deseado.size === 0) return { ...vacio('hecha') };

    const ids = [...deseado.keys()];
    const actuales = await this.db.query<{ id: string; asignado_a: string | null }>(
      `SELECT id, asignado_a FROM leads WHERE cuenta_id = $1 AND id = ANY($2::uuid[])`,
      [cuentaId, ids],
    );
    const cambios = actuales.rows.filter((f) => (f.asignado_a ?? null) !== (deseado.get(f.id) ?? null));
    const lote = cambios.slice(0, TOPE_POR_VUELTA);
    if (lote.length > 0) {
      await this.db.query(
        `UPDATE leads l SET asignado_a = c.usuario, actualizado_en = now()
         FROM unnest($2::uuid[], $3::uuid[]) AS c(id, usuario)
         WHERE l.cuenta_id = $1 AND l.id = c.id AND l.asignado_a IS DISTINCT FROM c.usuario`,
        [cuentaId, lote.map((f) => f.id), lote.map((f) => deseado.get(f.id) ?? null)],
      );
    }
    const r: ResultadoAsignacion = { estado: 'hecha', leads: ids.length, actualizados: lote.length, pendientes: cambios.length - lote.length };
    if (r.actualizados > 0) this.log.log(`Asesora desde Chatwoot: ${r.actualizados} leads actualizados (${r.pendientes} para la vuelta siguiente).`);
    return r;
  }

  /** Lead → usuario del CRM (o `null`) según la asignación de su conversación más reciente. */
  private async asesoraPorLead(
    cuentaId: string,
    conversaciones: readonly ConversacionDerivada[],
    usuarioDe: ReadonlyMap<number, string>,
  ): Promise<Map<string, string | null>> {
    const hashes = [...new Set(conversaciones.map((c) => c.identidadHash).filter((h): h is string => !!h))];
    const fichas = [...new Set(conversaciones.filter((c) => !c.identidadHash && c.ficha?.tipo === 'lead').map((c) => c.ficha!.id))];
    if (hashes.length === 0 && fichas.length === 0) return new Map();
    const deClientes = new Set(
      (
        await this.db.query<{ telefono_hash: string }>(`SELECT DISTINCT telefono_hash FROM clientes WHERE cuenta_id = $1 AND telefono_hash = ANY($2::text[])`, [
          cuentaId,
          hashes,
        ])
      ).rows.map((f) => f.telefono_hash),
    );
    const leads = await this.db.query<{ id: string; telefono_hash: string | null }>(
      `SELECT id, telefono_hash FROM leads
       WHERE cuenta_id = $1 AND cliente_id IS NULL AND NOT es_demo AND (telefono_hash = ANY($2::text[]) OR id = ANY($3::uuid[]))`,
      [cuentaId, hashes, fichas],
    );
    const porHash = new Map<string, string>();
    const abiertos = new Set<string>();
    for (const l of leads.rows) {
      abiertos.add(l.id);
      if (l.telefono_hash) porHash.set(l.telefono_hash, l.id);
    }
    const elegida = new Map<string, ConversacionDerivada>();
    for (const c of conversaciones) {
      if (c.identidadHash && deClientes.has(c.identidadHash)) continue;
      const leadId = c.identidadHash ? porHash.get(c.identidadHash) : c.ficha?.tipo === 'lead' && abiertos.has(c.ficha.id) ? c.ficha.id : undefined;
      if (!leadId) continue;
      const previa = elegida.get(leadId);
      if (!previa || c.ultimaActividad > previa.ultimaActividad || (c.ultimaActividad === previa.ultimaActividad && c.id > previa.id)) elegida.set(leadId, c);
    }
    const salida = new Map<string, string | null>();
    for (const [leadId, c] of elegida) salida.set(leadId, c.asignadaA === null ? null : (usuarioDe.get(c.asignadaA) ?? null));
    return salida;
  }
}
