import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DelayedError, Queue, Worker, type ConnectionOptions, type Job } from 'bullmq';
import { cifrarCarga, descifrarCarga } from './cifrado-cola';
import { Configuracion } from './configuracion';

export type Manejador = (datos: Record<string, unknown>, job: Job) => Promise<unknown>;
export type AlAgotar = (datos: Record<string, unknown>, error: Error) => Promise<void>;

/** Nombre de la cola de turnos. Sin «:», que BullMQ reserva. */
export const COLA_TURNOS = 'turnos';

/**
 * Un turno que no puede decidirse todavía (el anterior de la misma
 * conversación sigue con el modelo). No es un fallo: la cola lo aplaza `ms`
 * sin gastar un intento.
 */
export class EsperarTurno extends Error {
  constructor(
    readonly ms: number,
    mensaje: string,
  ) {
    super(mensaje);
  }
}

/**
 * AGN el turno espera el silencio de la ráfaga (`AGENTE_RAFAGA_ESPERA_S`). Tampoco es un fallo:
 * la cola lo aplaza `ms` sin gastar un intento, como a `EsperarTurno`. Distinguirlo solo sirve a las trazas y a las
 * pruebas o reproducciones que simulan el tiempo.
 */
export class EsperarRafaga extends EsperarTurno {}

/** Lo que el procesador usa de un trabajo de BullMQ (para probarlo sin Redis). */
export type TrabajoCola = Pick<Job, 'name' | 'data' | 'moveToDelayed'>;

/**
 * Procesa un trabajo con su manejador. `EsperarTurno` lo aplaza
 * (`moveToDelayed` y `DelayedError`, que BullMQ no cuenta como intento
 * fallido); cualquier otro error sigue el camino de los reintentos.
 */
export async function procesarTrabajo(
  manejadores: ReadonlyMap<string, { manejador: Manejador }>,
  job: TrabajoCola,
  token: string | undefined,
  log: Pick<Logger, 'warn'>,
  /** abre la carga cifrada del trabajo (sin ella, la carga se usa tal cual). */
  abrir: (tipo: string, datos: unknown) => Record<string, unknown> = (_tipo, datos) => (datos ?? {}) as Record<string, unknown>,
): Promise<unknown> {
  const registrado = manejadores.get(job.name);
  // Sin manejador no se reintenta: solo llenaría la cola.
  if (!registrado) {
    log.warn(`Sin manejador para «${job.name}»; se descarta.`);
    return { ignorado: true };
  }
  try {
    return await registrado.manejador(abrir(job.name, job.data), job as Job);
  } catch (error) {
    if (error instanceof EsperarTurno && token) {
      await job.moveToDelayed(Date.now() + error.ms, token);
      throw new DelayedError();
    }
    throw error;
  }
}

/**
 * Cola de turnos sobre el Redis propio del agente.
 *
 * El webhook solo valida y encola: Chatwoot abandona una entrega a los pocos
 * segundos, y un turno incluye una llamada al CRM y otra a Chatwoot. El worker
 * vive en este mismo proceso: el agente es pequeño y su dominio de fallo es
 * uno solo (ADR-018 separa el agente del CRM, no el agente de sí mismo).
 *
 * Reintentos acotados (5, espera exponencial desde 2 s). Agotados, se llama a
 * `alAgotar`, que pasa la conversación a personas: nunca se reintenta para
 * siempre ni se deja al cliente sin respuesta y sin humano.
 */
@Injectable()
export class Colas implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Colas');
  private readonly conexion: ConnectionOptions;
  private cola: Queue | null = null;
  private trabajador: Worker | null = null;
  /** Un manejador por tipo de trabajo (`turno`, `respuesta-humana`). */
  private readonly manejadores = new Map<string, { manejador: Manejador; alAgotar: AlAgotar | null }>();
  /** la carga de cada trabajo va cifrada (AES-256-GCM) con esta clave. */
  private readonly clave: Buffer | null;
  /** `AGENTE_TURNOS_PARALELOS` (por defecto 40). */
  private readonly paralelos: number;

  constructor(configuracion: Configuracion) {
    this.conexion = { url: configuracion.redisUrl, maxRetriesPerRequest: null } as ConnectionOptions;
    this.clave = configuracion.claveCola;
    this.paralelos = configuracion.turnosParalelos ?? 40;
  }

  /** La carga de un trabajo, cifrada para la cola. Sin clave no se encola nada (en claro, nunca). */
  sellar(tipo: string, datos: Record<string, unknown>): Record<string, unknown> {
    if (!this.clave) throw new Error('Falta AGENTE_CLAVE_COLA: la cola no guarda trabajos en claro.');
    return cifrarCarga(tipo, datos, this.clave) as unknown as Record<string, unknown>;
  }

  /** Abre la carga de un trabajo de la cola. */
  abrir(tipo: string, datos: unknown): Record<string, unknown> {
    if (!this.clave) throw new Error('Falta AGENTE_CLAVE_COLA: no se puede abrir el trabajo.');
    return descifrarCarga(tipo, datos, this.clave);
  }

  registrar(tipo: string, manejador: Manejador, alAgotar: AlAgotar | null = null): void {
    this.manejadores.set(tipo, { manejador, alAgotar });
  }

  onModuleInit(): void {
    // sin la clave, el agente no arranca (desplegar.sh lo ve: no queda sano y sigue la versión anterior).
    if (!this.clave) throw new Error('Falta AGENTE_CLAVE_COLA en el .env del agente (la genera despliegue/preparar-entorno.sh).');
    this.cola = new Queue(COLA_TURNOS, {
      connection: this.conexion,
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: 'exponential', delay: 2_000 },
        // El trabajo lleva el texto del cliente: se borra al terminar, y
        // los fallidos a las 24 h, que es tiempo de sobra para investigarlos.
        removeOnComplete: true,
        removeOnFail: { age: 24 * 3_600 },
      },
    });
    this.trabajador = new Worker(COLA_TURNOS, (job, token) => procesarTrabajo(this.manejadores, job, token, this.log, (tipo, datos) => this.abrir(tipo, datos)), {
      connection: this.conexion,
      concurrency: this.paralelos,
    });
    this.trabajador.on('failed', (job, error) => {
      if (!job) return;
      const agotado = job.attemptsMade >= (job.opts.attempts ?? 1);
      this.log.warn(`Turno ${job.id} falló (intento ${job.attemptsMade}${agotado ? ', último' : ''}): ${error.message}`);
      const alAgotar = this.manejadores.get(job.name)?.alAgotar;
      if (agotado && alAgotar) {
        let datos: Record<string, unknown>;
        try {
          datos = this.abrir(job.name, job.data);
        } catch (fallo) {
          this.log.error(`No se pudo abrir el trabajo ${job.id} para pasarlo a personas (¿clave cambiada?): ${String(fallo).slice(0, 120)}`);
          return;
        }
        alAgotar(datos, error).catch(fallo =>
          this.log.error(`Tampoco se pudo pasar a personas el turno ${job.id}: ${String(fallo)}`),
        );
      }
    });
    this.trabajador.on('error', error => this.log.warn(`Cola: ${error.message}`));
  }

  /**
   * Encola un trabajo; el id del mensaje de Chatwoot es la llave de idempotencia. `retrasoMs`: el trabajo empieza
   * después de ese tiempo (la vuelta de una persona espera la ráfaga, como un mensaje normal).
   */
  async encolar(tipo: string, datos: Record<string, unknown>, idempotencia: string, retrasoMs = 0): Promise<void> {
    if (!this.cola) throw new Error('La cola no está lista.');
    // en el Redis de la cola (con AOF) solo queda el sobre cifrado.
    await this.cola.add(tipo, this.sellar(tipo, datos), { jobId: idempotencia, ...(retrasoMs > 0 ? { delay: retrasoMs } : {}) });
  }

  /**
   * Para la salud: la cola responde a una consulta real. Con tope de 2 s,
   * porque con `maxRetriesPerRequest: null` una consulta a un Redis caído
   * esperaría para siempre y colgaría el propio healthcheck.
   */
  async viva(): Promise<boolean> {
    if (!this.cola) return false;
    const tope = new Promise<false>(resolver => setTimeout(() => resolver(false), 2_000).unref());
    const consulta = this.cola.getWaitingCount().then(() => true).catch(() => false);
    return Promise.race([consulta, tope]);
  }

  async onModuleDestroy(): Promise<void> {
    await this.trabajador?.close();
    await this.cola?.close();
  }
}
