import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { BaseDatos } from '../../nucleo/base-datos';
import { Configuracion } from '../../nucleo/configuracion';
import { CasosCargaClientes } from './casos-carga-clientes';

/** Cada cuánto se mira si hay cargas en curso, sin nada que hacer. */
export const CADA_MS_CARGA_CLIENTES = 15_000;
/** Entre un lote y el siguiente. */
export const SEGUIDO_MS_CARGA_CLIENTES = 500;
/** El turno de un proceso sobre una carga (un lote de 250 filas tarda segundos). */
export const TURNO_MS_CARGA_CLIENTES = 5 * 60_000;

/**
 * «Cargar clientes» en segundo plano, con el patrón de «Cargar base a Chatwoot» (`TrabajoCargaBase`):
 *  - **Reanudable**: lo pendiente está en la base (`cargas_clientes_filas.estado`); al reiniciar sigue donde iba.
 *  - **Dos réplicas**: cada carga la recorre un proceso a la vez por su turno (`tomado_*`, un `UPDATE … WHERE`).
 *  - Sin interruptor: no sale nada hacia fuera del CRM (ni Chatwoot ni WhatsApp); solo escribe en sus tablas.
 *  - Corre en el proceso de la API (`MODO_PROCESO` `api` o `todo`), no en el worker.
 */
@Injectable()
export class TrabajoCargaClientes implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('CargaClientes');
  private readonly proceso = `${process.pid}-${randomUUID().slice(0, 8)}`;
  private temporizador: NodeJS.Timeout | null = null;
  private detenido = false;
  private enCurso: Promise<number> | null = null;

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(Configuracion) private readonly configuracion: Pick<Configuracion, 'modoProceso'>,
    @Inject(CasosCargaClientes) private readonly casos: Pick<CasosCargaClientes, 'avanzar'>,
  ) {}

  onModuleInit(): void {
    if (this.configuracion.modoProceso === 'worker') return;
    this.programar(CADA_MS_CARGA_CLIENTES);
  }

  onModuleDestroy(): void {
    this.detenido = true;
    if (this.temporizador) clearTimeout(this.temporizador);
  }

  private programar(espera: number): void {
    if (this.detenido) return;
    this.temporizador = setTimeout(() => {
      void this.vuelta().then(n => this.programar(n > 0 ? SEGUIDO_MS_CARGA_CLIENTES : CADA_MS_CARGA_CLIENTES));
    }, espera);
    this.temporizador.unref?.();
  }

  /** Una vuelta: un lote de cada carga en curso con su turno. Nunca dos a la vez y nunca lanza. Devuelve las filas hechas. */
  vuelta(ahora: () => Date = () => new Date()): Promise<number> {
    if (this.enCurso) return Promise.resolve(0);
    this.enCurso = this.vueltaInterna(ahora)
      .catch(error => {
        this.log.error(`La vuelta de la carga de clientes falló: ${String((error as Error).message).slice(0, 200)}`);
        return 0;
      })
      .finally(() => {
        this.enCurso = null;
      });
    return this.enCurso;
  }

  private async vueltaInterna(ahora: () => Date): Promise<number> {
    const enCurso = await this.db.query<{ id: string }>(`SELECT id FROM cargas_clientes WHERE estado = 'en_curso' ORDER BY creada_en, id LIMIT 5`);
    let hechas = 0;
    for (const { id } of enCurso.rows) {
      if (this.detenido) break;
      if (!(await this.tomarTurno(id, ahora()))) continue;
      try {
        hechas += (await this.casos.avanzar(id)).procesadas;
      } finally {
        await this.db.query(`UPDATE cargas_clientes SET tomado_por = NULL, tomado_hasta = NULL WHERE id = $1 AND tomado_por = $2`, [id, this.proceso]);
      }
    }
    return hechas;
  }

  private async tomarTurno(id: string, ahora: Date): Promise<boolean> {
    const r = await this.db.query<{ id: string }>(
      `UPDATE cargas_clientes SET tomado_por = $2, tomado_hasta = $4
       WHERE id = $1 AND (tomado_hasta IS NULL OR tomado_hasta < $3 OR tomado_por = $2) RETURNING id`,
      [id, this.proceso, ahora, new Date(ahora.getTime() + TURNO_MS_CARGA_CLIENTES)],
    );
    return r.rows.length > 0;
  }
}
