import { Inject, Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AdministracionChatwoot, type EtiquetaChatwoot } from '../../integraciones/chatwoot';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Configuracion } from '../../nucleo/configuracion';

/**
 * una etiqueta renombrada en Chatwoot se renombra también en las reglas del CRM.
 *
 * Chatwoot aplica las etiquetas por su título y no avisa de un cambio de nombre (no hay evento de etiquetas en sus
 * webhooks). El CRM guarda el último título visto de cada etiqueta por su id (`etiquetas_chatwoot_nombres`, 154) y, al
 * leer el catálogo (al abrir «Etiquetas» y cada CADA_MS), si el título de un id cambió, cambia el nombre viejo por el nuevo
 * en lo que el CRM hará con ella: acciones de etapa, reglas por etiqueta, disparadores y las acciones del pipeline aún
 * pendientes. Lo ya hecho (historial, eventos recibidos) queda con el nombre que tenía. Cada cambio va a la auditoría.
 * Si el nombre nuevo ya existía en la cuenta con otro id, no se toca nada (sería mezclar dos etiquetas) y se avisa en el log.
 */
export const TABLAS_CON_ETIQUETA: { tabla: string; donde: string }[] = [
  { tabla: 'pipeline_etapa_acciones', donde: '' },
  { tabla: 'etiqueta_reglas', donde: '' },
  { tabla: 'disparadores', donde: '' },
  { tabla: 'pipeline_acciones_pendientes', donde: ` AND estado = 'pendiente'` },
];

export interface Renombre {
  chatwootId: number;
  antes: string;
  despues: string;
  filas: number;
}

type Db = Pick<BaseDatos, 'query'>;

export async function seguirRenombres(db: Db, auditor: Pick<Auditor, 'registrar'> | null, cuentaId: string, catalogo: EtiquetaChatwoot[]): Promise<Renombre[]> {
  const vistas = await db.query<{ chatwoot_id: number; titulo: string }>(
    `SELECT chatwoot_id, titulo FROM etiquetas_chatwoot_nombres WHERE cuenta_id = $1`,
    [cuentaId],
  );
  const antes = new Map(vistas.rows.map((f) => [Number(f.chatwoot_id), f.titulo]));
  const titulos = new Set(catalogo.map((e) => e.titulo.toLowerCase()));
  const hechos: Renombre[] = [];
  for (const e of catalogo) {
    const viejo = antes.get(e.id);
    const nuevo = e.titulo.toLowerCase();
    if (viejo && viejo !== nuevo && !titulos.has(viejo)) {
      let filas = 0;
      for (const t of TABLAS_CON_ETIQUETA) {
        const r = await db.query(`UPDATE ${t.tabla} SET etiqueta = $3 WHERE cuenta_id = $1 AND etiqueta = $2${t.donde}`, [cuentaId, viejo, nuevo]);
        filas += r.rowCount ?? 0;
      }
      hechos.push({ chatwootId: e.id, antes: viejo, despues: nuevo, filas });
      await auditor?.registrar({
        cuentaId,
        actorId: null,
        accion: 'etiqueta_renombrada_en_chatwoot',
        recurso: 'etiqueta_chatwoot',
        recursoId: null,
        solicitudId: randomUUID(),
        antes: { titulo: viejo, chatwootId: e.id },
        despues: { titulo: nuevo, chatwootId: e.id, reglasActualizadas: filas },
      });
    }
  }
  // El último nombre visto de cada una (y fuera las que ya no existen).
  await db.query(`DELETE FROM etiquetas_chatwoot_nombres WHERE cuenta_id = $1 AND NOT (chatwoot_id = ANY($2::int[]))`, [cuentaId, catalogo.map((e) => e.id)]);
  for (const e of catalogo) {
    await db.query(
      `INSERT INTO etiquetas_chatwoot_nombres (cuenta_id, chatwoot_id, titulo) VALUES ($1, $2, $3)
       ON CONFLICT (cuenta_id, chatwoot_id) DO UPDATE SET titulo = EXCLUDED.titulo, visto_en = now()
       WHERE etiquetas_chatwoot_nombres.titulo IS DISTINCT FROM EXCLUDED.titulo`,
      [cuentaId, e.id, e.titulo.toLowerCase()],
    );
  }
  return hechos;
}

export const CADA_MS = 5 * 60 * 1000;

/** Cada CADA_MS, con la cuenta activa del CRM (la misma regla que las campañas). Sin Chatwoot configurado, nada. */
@Injectable()
export class SeguimientoNombresEtiquetas implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('NombresEtiquetas');
  private reloj: NodeJS.Timeout | null = null;

  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(AdministracionChatwoot) private readonly chatwoot: AdministracionChatwoot,
    @Optional() @Inject(Auditor) private readonly auditor?: Auditor,
    @Optional() @Inject(Configuracion) private readonly configuracion?: Configuracion,
  ) {}

  onModuleInit(): void {
    if (this.configuracion?.modoProceso === 'worker' || !this.chatwoot.configurada()) return;
    this.reloj = setInterval(() => void this.vuelta().catch((e) => this.log.warn(`no se pudieron seguir los nombres de las etiquetas: ${(e as Error).message}`)), CADA_MS);
    this.reloj.unref?.();
  }

  onModuleDestroy(): void {
    if (this.reloj) clearInterval(this.reloj);
  }

  async vuelta(): Promise<Renombre[]> {
    const fila = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en LIMIT 1`);
    const cuentaId = fila.rows[0]?.id;
    if (!cuentaId) return [];
    const hechos = await seguirRenombres(this.db, this.auditor ?? null, cuentaId, await this.chatwoot.etiquetas());
    for (const h of hechos) this.log.log(`etiqueta ${h.chatwootId} renombrada en Chatwoot («${h.antes}» → «${h.despues}»): ${h.filas} reglas del CRM al día`);
    return hechos;
  }
}
