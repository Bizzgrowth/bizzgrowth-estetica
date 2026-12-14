import { ZONA_HORARIA } from './zona';
import { writeFileSync } from 'fs';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Job, Queue, Worker, type ConnectionOptions, type JobsOptions } from 'bullmq';
import { Configuracion } from './configuracion';

/**
 * Archivo que el proceso `worker` toca mientras sus trabajadores corren. Lo
 * lee el healthcheck del contenedor (`find … -mmin -1`): un worker sin HTTP no
 * tiene otra forma de decir que está vivo, y comprobar solo que el proceso
 * existe daría por sano a uno cuyos trabajadores se cerraron.
 */
export const ARCHIVO_LATIDO = '/tmp/crm-worker.latido';
const CADA_LATIDO_MS = 15_000;

/**
 * Colas por dominio (ADR-011). Cada una tiene su propio ritmo y sus propios
 * reintentos: una ráfaga de campañas no debe retrasar un recordatorio de cita.
 */
export const COLAS = [
  'wa-inbound',
  'wa-outbound',
  'integrations',
  'campaigns',
  'scheduled',
] as const;

export type NombreCola = (typeof COLAS)[number];

/** Manejador de un tipo de trabajo. Devuelve lo que quiera registrarse. */
export type Manejador = (datos: Record<string, unknown>, job: Job) => Promise<unknown>;

/**
 * Reintentos por defecto: cinco intentos con espera exponencial desde 5 s
 * (5 s, 10 s, 20 s, 40 s). Cubre los cortes transitorios de Meta o
 * Mercado Pago sin machacar a un tercero que está caído.
 */
const REINTENTOS: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 5_000 },
  // Se conserva un rastro corto de lo terminado para poder mirar qué pasó, y
  // los fallos más tiempo porque son los que hay que investigar.
  removeOnComplete: { age: 3_600, count: 1_000 },
  removeOnFail: { age: 24 * 3_600 },
};

/**
 * Colas de trabajo diferido sobre Redis + BullMQ.
 *
 * Regla que no se negocia (ADR-011): **PostgreSQL es la fuente de verdad** y
 * Redis solo contiene trabajo en tránsito. Si Redis se pierde, se pierde la
 * planificación de unos reintentos, nunca un dato del negocio.
 *
 * Todo trabajo debe ser idempotente: BullMQ garantiza «al menos una vez», así
 * que un recordatorio puede intentarse dos veces y no debe enviarse dos veces.
 * Para eso se usa `jobId` como llave de deduplicación.
 */
@Injectable()
export class Colas implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Colas');
  private readonly colas = new Map<NombreCola, Queue>();
  private readonly trabajadores: Worker[] = [];
  private readonly manejadores = new Map<string, Manejador>();
  private latido: NodeJS.Timeout | null = null;
  private conexion: ConnectionOptions;
  /** Sin Redis la API sigue sirviendo; solo no hay trabajo diferido. */
  private activo = false;

  constructor(private readonly configuracion: Configuracion) {
    this.conexion = {
      url: this.configuracion.redisUrl,
      // BullMQ exige null: con un número, un trabajo largo se cancelaría solo.
      maxRetriesPerRequest: null,
    } as ConnectionOptions;
  }

  onModuleInit(): void {
    // En modo `api` se encola pero no se consume (ADR-018): el consumo es del
    // contenedor crm-worker, y si la API también consumiera, un fallo de un
    // trabajo pesado volvería a tumbar al proceso que atiende el panel.
    const consume = this.configuracion.modoProceso !== 'api';
    for (const nombre of COLAS) {
      this.colas.set(nombre, new Queue(nombre, { connection: this.conexion, defaultJobOptions: REINTENTOS }));
      if (!consume) continue;
      const trabajador = new Worker(nombre, job => this.ejecutar(job), {
        connection: this.conexion,
        // Cinco trabajos a la vez por cola: suficiente para el volumen de la
        // negocio (~600 chats/día) sin saturar a los terceros.
        concurrency: 5,
      });
      trabajador.on('failed', (job, error) => {
        this.log.warn(
          `Trabajo ${job?.name ?? '?'} de ${nombre} falló (intento ${job?.attemptsMade ?? 0}): ${error.message}`,
        );
      });
      // Sin este manejador, un corte de Redis tumbaría el proceso entero.
      trabajador.on('error', error => this.log.warn(`Cola ${nombre}: ${error.message}`));
      this.trabajadores.push(trabajador);
    }
    this.activo = true;
    this.log.log(
      consume
        ? `Colas listas y consumiendo: ${COLAS.join(', ')}`
        : `Colas listas solo para encolar (consume crm-worker): ${COLAS.join(', ')}`,
    );
    if (this.configuracion.modoProceso === 'worker') this.empezarLatido();
  }

  /**
   * Late solo si **todos** los trabajadores siguen corriendo: uno caído debe
   * volver enfermo al contenedor, no dejarlo sano a medias.
   */
  private empezarLatido(): void {
    const latir = (): void => {
      if (this.trabajadores.length === 0 || !this.trabajadores.every(trabajador => trabajador.isRunning())) return;
      try {
        writeFileSync(ARCHIVO_LATIDO, new Date().toISOString());
      } catch (error) {
        this.log.warn(`No se pudo escribir el latido: ${String(error)}`);
      }
    };
    latir();
    this.latido = setInterval(latir, CADA_LATIDO_MS);
    this.latido.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.latido) clearInterval(this.latido);
    this.activo = false;
    await Promise.all(this.trabajadores.map(trabajador => trabajador.close()));
    await Promise.all([...this.colas.values()].map(cola => cola.close()));
  }

  /** Registra quién atiende un tipo de trabajo. */
  registrar(tipo: string, manejador: Manejador): void {
    this.manejadores.set(tipo, manejador);
  }

  /**
   * Encola un trabajo.
   *
   * @param idempotencia Llave de deduplicación: con la misma, BullMQ ignora el
   *   duplicado. Es lo que impide que un webhook reintentado por Meta produzca
   *   dos mensajes.
   */
  async encolar(
    cola: NombreCola,
    tipo: string,
    datos: Record<string, unknown>,
    opciones: { idempotencia?: string; retrasoMs?: number } = {},
  ): Promise<string | null> {
    const instancia = this.colas.get(cola);
    if (!instancia || !this.activo) return null;
    const job = await instancia.add(tipo, datos, {
      jobId: opciones.idempotencia,
      delay: opciones.retrasoMs,
    });
    return job.id ?? null;
  }

  /**
   * Trabajo que se repite con un patrón cron. Se usa para lo que debe ocurrir
   * solo: liberar huecos vencidos, revisar seguimientos del día.
   */
  async programar(
    cola: NombreCola,
    tipo: string,
    patronCron: string,
    datos: Record<string, unknown> = {},
  ): Promise<void> {
    const instancia = this.colas.get(cola);
    if (!instancia || !this.activo) return;
    // upsert: el identificador fijo hace que cada arranque actualice la misma
    // programación en lugar de acumular una repetición más.
    await instancia.upsertJobScheduler(
      `repetir:${tipo}`,
      { pattern: patronCron, tz: ZONA_HORARIA },
      { name: tipo, data: datos },
    );
  }

  /** Estado de las colas, para el panel de supervisión y el semáforo de salud. */
  async estado(): Promise<Record<string, { esperando: number; activos: number; fallidos: number }>> {
    const salida: Record<string, { esperando: number; activos: number; fallidos: number }> = {};
    for (const [nombre, cola] of this.colas) {
      try {
        const [esperando, activos, fallidos] = await Promise.all([
          cola.getWaitingCount(),
          cola.getActiveCount(),
          cola.getFailedCount(),
        ]);
        salida[nombre] = { esperando, activos, fallidos };
      } catch {
        salida[nombre] = { esperando: -1, activos: -1, fallidos: -1 };
      }
    }
    return salida;
  }

  /**
   * Detiene las colas indicadas y descarta lo que esté esperando.
   *
   * Es la parte del kill switch que de verdad corta la salida: pausar sin
   * vaciar dejaría los mensajes encolados listos para salir en cuanto alguien
   * reanudara, que es justo lo que no se quiere cuando el agente está
   * diciendo algo que no debe.
   *
   * No se tocan los trabajos **activos**: un mensaje a medio enviar no se
   * puede «des-enviar», y abortarlo dejaría el estado a medias. El objetivo
   * del contrato es ≤ 60 s en las colas de mensajería, y esto es inmediato.
   *
   * Devuelve cuántos trabajos se descartaron y cuánto tardó, porque el
   * ensayo previo a producción tiene que poder demostrar el tiempo.
   */
  async cortar(nombres: NombreCola[]): Promise<{
    detenidas: string[];
    descartados: number;
    milisegundos: number;
  }> {
    const inicio = Date.now();
    const detenidas: string[] = [];
    let descartados = 0;

    for (const nombre of nombres) {
      const cola = this.colas.get(nombre);
      if (!cola) continue;
      try {
        await cola.pause();
        // `drain` quita lo que espera y lo retrasado, y deja intactos los
        // activos, que es exactamente la semántica que se busca.
        const antes = await cola.getWaitingCount();
        const retrasados = await cola.getDelayedCount();
        await cola.drain(true);
        descartados += antes + retrasados;
        detenidas.push(nombre);
      } catch (error) {
        // Si Redis no responde, el corte de la bandera en PostgreSQL sigue en
        // pie: se registra y se continúa con las demás colas en vez de
        // abortar el kill switch entero por una cola.
        this.log.error(`No se pudo cortar la cola "${nombre}": ${String(error)}`);
      }
    }

    return { detenidas, descartados, milisegundos: Date.now() - inicio };
  }

  /** Reanuda las colas tras un corte. */
  async reanudar(nombres: NombreCola[]): Promise<{ reanudadas: string[] }> {
    const reanudadas: string[] = [];
    for (const nombre of nombres) {
      const cola = this.colas.get(nombre);
      if (!cola) continue;
      try {
        await cola.resume();
        reanudadas.push(nombre);
      } catch (error) {
        this.log.error(`No se pudo reanudar la cola "${nombre}": ${String(error)}`);
      }
    }
    return { reanudadas };
  }

  /** ¿Están pausadas? Alimenta el semáforo del panel. */
  async pausadas(): Promise<Record<string, boolean>> {
    const salida: Record<string, boolean> = {};
    for (const [nombre, cola] of this.colas) {
      try {
        salida[nombre] = await cola.isPaused();
      } catch {
        // Sin Redis no se puede afirmar que estén corriendo; se informa como
        // pausadas para no dar una sensación falsa de normalidad.
        salida[nombre] = true;
      }
    }
    return salida;
  }

  private async ejecutar(job: Job): Promise<unknown> {
    const manejador = this.manejadores.get(job.name);
    if (!manejador) {
      // No se reintenta lo que nadie sabe atender: solo llenaría la cola.
      this.log.warn(`Sin manejador para "${job.name}"; se descarta.`);
      return { ignorado: true };
    }
    return manejador((job.data ?? {}) as Record<string, unknown>, job);
  }
}
