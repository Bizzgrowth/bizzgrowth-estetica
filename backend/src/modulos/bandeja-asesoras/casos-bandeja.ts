import { Inject, Injectable } from '@nestjs/common';
import { validarEntradaBandeja, type EstadoBandeja, type OrdenBandeja } from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorValidacion } from '../../nucleo/errores-http';
import { exigirCuenta } from '../exigir';
import {
  aplicarEntrada,
  atajosParaChatwoot,
  etapasConEtiqueta,
  minutosDelAviso,
  modoCarpetas,
  resolverAjustes,
  temperaturaEncendida,
  type AjustesBandeja,
  type AtajoBandeja,
  type EtapaConEtiqueta,
} from './catalogo-vistas';

/** Lo que recibe el script de Chatwoot además de las listas (`bandeja` de `GET /api/chatwoot-botones/interruptores`). */
export interface BandejaParaChatwoot {
  orden: OrdenBandeja;
  fichaAbierta: boolean;
  carpetas: ReturnType<typeof modoCarpetas>;
}

/** Cuánto vale lo leído para Chatwoot: cada persona lo pide al cargar y cada 5 min; tras guardar, al instante. */
const CACHE_MS = 30_000;

/**
 * «Bandeja de las asesoras», lo que el negocio configura en el CRM y Chatwoot refleja.
 *
 *  - `leer` / `guardar` (panel del CRM, `etiqueta:administrar`, lo exige la guardia en cada ruta): las listas con su
 *    nombre, su explicación (el (?) en Chatwoot), si se ven, su orden y los minutos de «Sin responder»; el orden de la
 *    lista al entrar y si la ficha se abre sola. Guardar queda en la auditoría con lo de antes y lo de después.
 *  - `paraChatwoot` (sin sesión del CRM: la usa `ControladorBotonesIa` después de comprobar la sesión de Chatwoot): las
 *    listas visibles con sus condiciones, para la cuenta activa del CRM (la misma regla que la ficha del panel
 *    «Contacto», `CasosFichaContacto.cuentaDelCrm`).
 */
@Injectable()
export class CasosBandeja {
  private cache: { vence: number; datos: Promise<{ atajos: AtajoBandeja[]; bandeja: BandejaParaChatwoot }> } | null = null;

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
  ) {}

  private async fila(cuentaId: string): Promise<{ ajustes: unknown; por: string | null; en: string } | null> {
    const r = await this.db.query<{ ajustes: unknown; por: string | null; en: Date | string }>(
      `SELECT b.ajustes, u.nombre_completo AS por, b.actualizado_en AS en
         FROM bandeja_asesoras b LEFT JOIN usuarios u ON u.id = b.actualizado_por
        WHERE b.cuenta_id = $1`,
      [cuentaId],
    );
    const f = r.rows[0];
    return f ? { ajustes: f.ajustes, por: f.por, en: new Date(f.en).toISOString() } : null;
  }

  /** Las etapas con la acción «Poner etiqueta en la conversación de Chatwoot» activa: una lista «Etapa: …» cada una. */
  private async etapas(cuentaId: string): Promise<EtapaConEtiqueta[]> {
    const r = await this.db.query<{ pipeline_id: string; pipeline: string; etapa_id: string; etapa: string; etiqueta: string }>(
      `SELECT p.id AS pipeline_id, p.nombre AS pipeline, e.id AS etapa_id, e.nombre AS etapa, a.etiqueta
         FROM pipeline_etapa_acciones a
         JOIN pipeline_etapas e ON e.id = a.etapa_id
         JOIN pipelines p ON p.id = e.pipeline_id
        WHERE a.cuenta_id = $1 AND p.cuenta_id = $1 AND p.activo AND a.activa
          AND a.tipo = 'etiqueta_chatwoot' AND a.etiqueta IS NOT NULL
        ORDER BY p.orden, p.nombre, e.orden, a.nombre, a.id`,
      [cuentaId],
    );
    return etapasConEtiqueta(r.rows);
  }

  private estado(ajustes: AjustesBandeja, actualizado: EstadoBandeja['actualizado']): EstadoBandeja {
    return {
      ...ajustes,
      temperatura: temperaturaEncendida(),
      carpetas: modoCarpetas(),
      avisoMinutos: minutosDelAviso(),
      actualizado,
    };
  }

  async leer(contexto: Contexto): Promise<EstadoBandeja> {
    const cuentaId = exigirCuenta(contexto);
    const [f, etapas] = await Promise.all([this.fila(cuentaId), this.etapas(cuentaId)]);
    return this.estado(resolverAjustes(f?.ajustes, etapas), f ? { por: f.por, en: f.en } : null);
  }

  async guardar(contexto: Contexto, cuerpo: unknown): Promise<EstadoBandeja> {
    const cuentaId = exigirCuenta(contexto);
    const { valor, detalles } = validarEntradaBandeja(cuerpo);
    if (!valor) throw new ErrorValidacion('Revisa las listas.', detalles);
    const { guardar, detalles: mas } = aplicarEntrada(valor, await this.etapas(cuentaId));
    if (!guardar) throw new ErrorValidacion('Revisa las listas.', mas);
    const antes = await this.fila(cuentaId);
    await this.db.query(
      `INSERT INTO bandeja_asesoras (cuenta_id, ajustes, actualizado_por, actualizado_en)
       VALUES ($1, $2::jsonb, $3, now())
       ON CONFLICT (cuenta_id) DO UPDATE SET ajustes = EXCLUDED.ajustes, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`,
      [cuentaId, JSON.stringify(guardar), contexto.actor.id],
    );
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'bandeja_asesoras_guardada',
      recurso: 'bandeja_asesoras',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      antes: antes ? (antes.ajustes as Record<string, unknown>) : null,
      despues: guardar as unknown as Record<string, unknown>,
    });
    this.cache = null;
    return this.leer(contexto);
  }

  /** Para el script de Chatwoot. Sin cuenta activa en el CRM, lo propuesto. */
  paraChatwoot(): Promise<{ atajos: AtajoBandeja[]; bandeja: BandejaParaChatwoot }> {
    const ahora = Date.now();
    if (!this.cache || this.cache.vence <= ahora) {
      const datos = (async () => {
        const c = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en, id LIMIT 1`);
        const cuentaId = c.rows[0]?.id;
        const etapas = cuentaId ? await this.etapas(cuentaId) : [];
        const ajustes = resolverAjustes(cuentaId ? (await this.fila(cuentaId))?.ajustes : null, etapas);
        return {
          atajos: atajosParaChatwoot(ajustes, process.env, etapas),
          bandeja: { orden: ajustes.orden, fichaAbierta: ajustes.fichaAbierta, carpetas: modoCarpetas() },
        };
      })();
      this.cache = { vence: ahora + CACHE_MS, datos };
      datos.catch(() => {
        if (this.cache?.datos === datos) this.cache = null;
      });
    }
    return this.cache.datos;
  }
}
