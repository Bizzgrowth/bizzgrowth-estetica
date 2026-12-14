import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { BaseDatos } from '../../nucleo/base-datos';
import { Configuracion } from '../../nucleo/configuracion';
import { estadoDelInterruptor } from '../interruptores/estado';
import { CasosCargaBase } from './casos-carga-base';

/** Cada cuánto se mira si hay cargas en marcha, sin nada que hacer. */
export const CADA_MS_CARGA_BASE = 20_000;
/** Entre una vuelta con trabajo y la siguiente. */
export const SEGUIDO_MS_CARGA_BASE = 1_000;
/** El turno de un proceso sobre una carga (una vuelta dura ≤ 45 s más lo que tarde la última llamada, ≤ 15 s). */
export const TURNO_MS_CARGA_BASE = 6 * 60_000;
const CARGAS_POR_VUELTA = 5;

export interface ResultadoVueltaCargaBase {
  estado: 'hecha' | 'en_curso' | 'apagado';
  cargas: number;
  procesadas: number;
  terminadas: number;
}

/**
 * «Cargar base a Chatwoot» en segundo plano, con el patrón del envío de campañas (`TrabajoEnvioCampanas`):
 *
 *  - **Reanudable:** lo en marcha está en la base (`cargas_base_chatwoot.estado = 'en_curso'` y el paso de cada fila): al
 *    reiniciar sigue donde iba.
 *  - **Dos réplicas:** cada carga la recorre un proceso a la vez por su turno (`tomado_*`, un `UPDATE … WHERE` de una
 *    sentencia); la espera tras un 429/5xx está en la base (`espera_hasta`), así que la otra réplica también espera.
 *  - **Idempotente:** cada fila guarda su contacto y su conversación antes del paso siguiente, y la nota se anota por
 *    conversación y huella (`notas_campana_chatwoot`).
 *  - **Apagado = nada:** apagada (la enciende el negocio; `CRM_CARGA_BASE=apagado` la frena y ni se programa) o sin
 *    Chatwoot con el token de envío, no carga nada; lo pendiente
 *    se queda pendiente.
 *  - Corre en el proceso de la API (`MODO_PROCESO` `api` o `todo`), como el envío de campañas; no en el worker.
 */
@Injectable()
export class TrabajoCargaBase implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('CargaBase');
  private readonly proceso = `${process.pid}-${randomUUID().slice(0, 8)}`;
  private temporizador: NodeJS.Timeout | null = null;
  private detenido = false;
  private enCurso: Promise<ResultadoVueltaCargaBase> | null = null;

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(Configuracion) private readonly configuracion: Pick<Configuracion, 'modoProceso'>,
    @Inject(CasosCargaBase) private readonly casos: Pick<CasosCargaBase, 'avanzar' | 'config'>,
  ) {}

  onModuleInit(): void {
    this.arrancar();
  }

  arrancar(): boolean {
    if (this.configuracion.modoProceso === 'worker') return false;
    // Encendida, o apagada sin freno del servidor (el negocio la enciende en el CRM): se programa y cada vuelta mira.
    if (!this.casos.config.encendida && estadoDelInterruptor('carga_base').origen === 'freno') return false;
    this.log.log(`Carga de bases a Chatwoot en segundo plano: ${this.casos.config.porMinuto} filas por minuto, ${this.casos.config.enParalelo} a la vez.`);
    this.programar(CADA_MS_CARGA_BASE);
    return true;
  }

  onModuleDestroy(): void {
    this.detenido = true;
    if (this.temporizador) clearTimeout(this.temporizador);
  }

  private programar(espera: number): void {
    if (this.detenido) return;
    this.temporizador = setTimeout(() => {
      void this.vuelta().then(r => this.programar(r.procesadas > 0 ? SEGUIDO_MS_CARGA_BASE : CADA_MS_CARGA_BASE));
    }, espera);
    this.temporizador.unref?.();
  }

  /** Una vuelta: cada carga en marcha con su turno, un lote. Nunca dos a la vez en el proceso y nunca lanza. */
  vuelta(ahora: () => Date = () => new Date()): Promise<ResultadoVueltaCargaBase> {
    if (this.enCurso) return Promise.resolve({ estado: 'en_curso', cargas: 0, procesadas: 0, terminadas: 0 });
    this.enCurso = this.vueltaInterna(ahora)
      .catch(error => {
        this.log.error(`La vuelta de la carga a Chatwoot falló: ${String((error as Error).message).slice(0, 200)}`);
        return { estado: 'hecha' as const, cargas: 0, procesadas: 0, terminadas: 0 };
      })
      .finally(() => {
        this.enCurso = null;
      });
    return this.enCurso;
  }

  private async vueltaInterna(ahora: () => Date): Promise<ResultadoVueltaCargaBase> {
    const resultado: ResultadoVueltaCargaBase = { estado: 'hecha', cargas: 0, procesadas: 0, terminadas: 0 };
    if (!this.casos.config.encendida) return { ...resultado, estado: 'apagado' };
    const enMarcha = await this.db.query<{ id: string }>(
      `SELECT id FROM cargas_base_chatwoot WHERE estado = 'en_curso' AND (espera_hasta IS NULL OR espera_hasta <= $1)
       ORDER BY creada_en, id LIMIT ${CARGAS_POR_VUELTA}`,
      [ahora()],
    );
    for (const { id } of enMarcha.rows) {
      if (this.detenido) break;
      if (!(await this.tomarTurno(id, ahora()))) continue;
      try {
        const r = await this.casos.avanzar(id);
        resultado.cargas += 1;
        resultado.procesadas += r.procesadas;
        if (r.terminada) resultado.terminadas += 1;
      } finally {
        await this.soltarTurno(id);
      }
    }
    return resultado;
  }

  private async tomarTurno(id: string, ahora: Date): Promise<boolean> {
    const r = await this.db.query<{ id: string }>(
      `UPDATE cargas_base_chatwoot SET tomado_por = $2, tomado_hasta = $4
       WHERE id = $1 AND (tomado_hasta IS NULL OR tomado_hasta < $3 OR tomado_por = $2) RETURNING id`,
      [id, this.proceso, ahora, new Date(ahora.getTime() + TURNO_MS_CARGA_BASE)],
    );
    return r.rows.length > 0;
  }

  private async soltarTurno(id: string): Promise<void> {
    await this.db.query(`UPDATE cargas_base_chatwoot SET tomado_por = NULL, tomado_hasta = NULL WHERE id = $1 AND tomado_por = $2`, [id, this.proceso]);
  }
}
