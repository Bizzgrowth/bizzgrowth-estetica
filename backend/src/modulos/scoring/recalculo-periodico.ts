import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { FabricaRol } from '../../comun/contratos';
import { BaseDatos } from '../../nucleo/base-datos';
import { Configuracion } from '../../nucleo/configuracion';
import type { Contexto } from '../../nucleo/contexto';
import { fotoDeChatwootLista, SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { estadoDelInterruptor, modoDelInterruptor } from '../interruptores/estado';
import { CasosScoring } from './casos-scoring';

/**
 * Interruptor del recálculo periódico del puntaje de los leads.
 *
 * **Apagado por defecto, como los demás `CRM_*` del repo** (corrección del
 * PR #). El PR lo dejaba encendido con la variable vacía; pero
 * cada vuelta toca todos los leads abiertos de producción y los reenruta, y un
 * trabajo nuevo que escribe en datos reales se enciende a propósito, con la
 * variable en `ops/compose/prod/crm.env.example`, no por omisión. Mientras
 * esté apagado, un lead que nadie toca se queda con el puntaje de su último
 * recálculo (al cambiar los criterios o sus conversaciones), aunque varios
 * criterios dependen del tiempo (horas desde el ingreso, horas desde la última
 * actividad en WhatsApp).
 *
 * Lo enciende y lo apaga el negocio en Leads › Reglas de temperatura
 * (interruptor `recalculo_puntaje`, 195). La variable queda de freno:
 * `apagado` lo frena siempre; vacía o `panel`, manda el CRM (sin decisión,
 * apagado); `encendido`, manda el CRM y sin decisión corre (lo de antes).
 * Cualquier otro valor queda apagado con un aviso en el arranque: un valor mal
 * escrito no debe decidir por su cuenta.
 */
export const INTERRUPTOR_RECALCULO_PERIODICO = 'CRM_RECALCULO_PERIODICO';

/** Cada cuánto corre: una hora basta para criterios que se miden en horas y es barato para la base. */
export const CADA_MS = 60 * 60_000;

/**
 * Espera de la primera vuelta tras arrancar. No es inmediata para no sumar
 * carga al arranque (migraciones, primera lectura de Chatwoot) y para dar
 * tiempo a que el sincronizador tenga la foto de las conversaciones; tampoco
 * es una hora entera, para que un despliegue frecuente no deje sin recálculo.
 */
export const PRIMERA_ESPERA_MS = 10 * 60_000;

/**
 * Clave del candado de PostgreSQL (advisory lock de sesión) del recálculo
 * completo. Hoy solo lo toma este trabajo: evita que dos instancias corran su
 * vuelta a la vez. El recálculo del PATCH de criterios y el de cambios de
 * WhatsApp no lo toman (decisión): si se solapan con una vuelta
 * solo se repite trabajo, porque ambos escriben con upsert lo mismo. Se exporta
 * por si algún día se quiere que también lo tomen con {@link conCandadoRecalculo}.
 */
export const CLAVE_CANDADO_RECALCULO = 'scoring:recalculo-completo';

export type EstadoInterruptorRecalculo = 'encendido' | 'apagado' | 'desconocido';

export function interruptorRecalculoPeriodico(entorno: NodeJS.ProcessEnv = process.env): EstadoInterruptorRecalculo {
  const modo = modoDelInterruptor('recalculo_puntaje', entorno);
  return modo === 'encendido' || modo === 'desconocido' ? modo : 'apagado';
}

export interface ResultadoRecalculoPeriodico {
  /**
   * - `hecha`: corrió (aunque alguna cuenta fallara: ver `fallidas`).
   * - `apagado`: el interruptor no está encendido.
   * - `en_curso`: este proceso ya tiene una vuelta corriendo.
   * - `ocupado`: otra instancia tiene el candado (está en su vuelta periódica).
   * - `esperando_chatwoot`: el sincronizador aún no leyó Chatwoot en este proceso.
   * - `fallida`: no se pudo ni tomar el candado ni leer las cuentas.
   */
  estado: 'hecha' | 'apagado' | 'en_curso' | 'ocupado' | 'esperando_chatwoot' | 'fallida';
  cuentas: number;
  fallidas: number;
  recalculados: number;
  milisegundos: number;
}

function resultado(estado: ResultadoRecalculoPeriodico['estado'], inicio: number = Date.now()): ResultadoRecalculoPeriodico {
  return { estado, cuentas: 0, fallidas: 0, recalculados: 0, milisegundos: Date.now() - inicio };
}

/**
 * Ejecuta `trabajo` con el candado del recálculo completo, sin esperar: si
 * otro lo tiene, devuelve `{ tomado: false }` y no hace nada.
 *
 * Por qué un advisory lock **de sesión** en una conexión propia y no
 * `pg_advisory_xact_lock` dentro de `BaseDatos.transaccion`: el recálculo
 * escribe por el pool (`db.query`), no por el cliente de una transacción, así
 * que un candado de transacción obligaría a mantener abierta una transacción
 * vacía mientras tanto. Con el de sesión basta una conexión del pool parada
 * mientras dura el trabajo.
 *
 * Por qué `try` y no esperar: si otra instancia ya está recalculando, esperar
 * solo serviría para repetir el mismo trabajo justo después y para retener una
 * conexión del pool (máx. 20) bloqueada. Saltarse la vuelta es lo barato.
 *
 * Si soltar el candado falla (conexión caída), la conexión se destruye en vez
 * de devolverse al pool: PostgreSQL suelta los candados de sesión al cerrarla,
 * y devolverla viva dejaría el candado tomado para siempre en una conexión que
 * otro reutilizaría sin saberlo.
 */
export async function conCandadoRecalculo<T>(
  db: Pick<BaseDatos, 'pool'>,
  trabajo: () => Promise<T>,
): Promise<{ tomado: true; valor: T } | { tomado: false }> {
  const cliente = await db.pool.connect();
  let destruirConexion = false;
  try {
    const intento = await cliente.query<{ tomado: boolean }>(`SELECT pg_try_advisory_lock(hashtext($1)) AS tomado`, [
      CLAVE_CANDADO_RECALCULO,
    ]);
    if (intento.rows[0]?.tomado !== true) return { tomado: false };
    try {
      return { tomado: true, valor: await trabajo() };
    } finally {
      try {
        await cliente.query(`SELECT pg_advisory_unlock(hashtext($1))`, [CLAVE_CANDADO_RECALCULO]);
      } catch {
        destruirConexion = true;
      }
    }
  } finally {
    cliente.release(destruirConexion);
  }
}

/**
 * Identificador fijo del actor de sistema. No es un usuario: si `recalcular`
 * llegara a escribirlo como `actor_id`, en `reclasificaciones_lead` fallaría
 * la clave foránea a `usuarios` (007) y en la auditoría quedaría un actor que
 * no existe. Hoy solo lo usa `puedeEfectivo`, que con el rol de plataforma
 * `admin` responde sin consultar la base.
 */
const ACTOR_SISTEMA_ID = '00000000-0000-0000-0000-000000000000';

/**
 * El contexto con el que el trabajo llama a `CasosScoring.recalcular`, el
 * mismo método público que usaba el botón. Rol de plataforma `admin` para que
 * el recálculo también reenrute (Asignación, `routing:leer`), igual que cuando lo
 * pulsaba un administrador: el puntaje deriva el servicio de interés, y
 * la asignación solo sirve si lo usa en seguida. El reenrutado es determinista
 * (preferencia del cliente o primera fila de la matriz), así que repetirlo
 * cada hora no baraja asignaciones, y solo escribe en los leads cuyo
 * profesional cambia (`reenrutarCuenta`): un lead sin cambios no se reescribe
 * ni le cambia `actualizado_en`.
 */
function contextoDelSistema(cuentaId: string): Contexto {
  return {
    solicitudId: randomUUID(),
    cuentaId,
    actor: {
      id: ACTOR_SISTEMA_ID,
      rol: 'admin',
      cuentaId,
      email: '',
      nombreCompleto: 'Recálculo periódico del puntaje',
      estado: 'activo',
    },
    rol: FabricaRol.desde('admin'),
  };
}

/**
 * Solo el tipo y el código de un error, nunca su mensaje: el de PostgreSQL
 * puede traer valores de la fila («Key (x)=(…)») y estos logs no deben llevar
 * datos personales.
 */
function describirError(error: unknown): string {
  const codigo = (error as { code?: unknown } | null)?.code;
  const nombre = error instanceof Error ? error.name : typeof error;
  return typeof codigo === 'string' ? `${nombre} (código ${codigo})` : nombre;
}

/**
 * Recálculo periódico del puntaje de los leads (sustituye al botón
 * «Recalcular» del Pipeline).
 *
 * Cada {@link CADA_MS} (la primera a los {@link PRIMERA_ESPERA_MS}), si
 * {@link INTERRUPTOR_RECALCULO_PERIODICO} está encendido, llama a
 * `CasosScoring.recalcular` para cada cuenta activa, una tras otra.
 *
 * **Dónde corre: en la API (`MODO_PROCESO=api` o `todo`), no en el worker, y
 * por eso no es un trabajo repetible de BullMQ.** El puntaje usa las señales de
 * WhatsApp que `CasosScoring` lee de la foto EN MEMORIA del
 * `SincronizadorChatwoot`, y el sincronizador no corre en el worker
 * (`sincronizador-chatwoot.ts`, `onModuleInit`). Un trabajo de BullMQ lo
 * consumiría el worker en producción y recalcularía con la foto vacía: los
 * cinco criterios de WhatsApp quedarían «no aplica» y la temperatura de los
 * leads cambiaría cada hora sin que nada hubiera cambiado. Mismo patrón de
 * temporizador que `TrabajoAlarmasDocumentales` y `TrabajoDisponibilidad`.
 *
 * Para no saturar:
 * - nunca dos vueltas a la vez en el mismo proceso (`enCurso`);
 * - nunca dos recálculos completos a la vez entre procesos: candado de
 *   PostgreSQL ({@link conCandadoRecalculo}); si está tomado, la vuelta se
 *   salta, no espera;
 * - las cuentas van en serie y `recalcular` recorre los leads abiertos en lotes de 500 ordenados por id;
 * - si el sincronizador está configurado pero aún no leyó Chatwoot en este
 *   proceso, la vuelta se salta en vez de escribir puntajes sin WhatsApp;
 * - el temporizador no mantiene vivo el proceso (`unref`) y se apaga con el
 *   módulo. Nunca lanza.
 */
@Injectable()
export class TrabajoRecalculoPeriodico implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('RecalculoPeriodico');
  private temporizador: NodeJS.Timeout | null = null;
  private detenido = false;
  private enCurso: Promise<ResultadoRecalculoPeriodico> | null = null;

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query' | 'pool'>,
    @Inject(Configuracion) private readonly configuracion: Pick<Configuracion, 'modoProceso'>,
    @Inject(CasosScoring) private readonly scoring: Pick<CasosScoring, 'recalcular'>,
    @Inject(SincronizadorChatwoot) private readonly sincronizador: Pick<SincronizadorChatwoot, 'estado'>,
  ) {}

  onModuleInit(): void {
    this.arrancar(process.env);
  }

  /**
   * Lo que hace el arranque: programar o no, según el modo y el freno del servidor. Devuelve si quedó programado. Sin
   * freno se programa aunque esté apagado: el negocio lo enciende en el CRM y cada vuelta lo mira.
   */
  arrancar(entorno: NodeJS.ProcessEnv): boolean {
    // El worker no tiene la foto de Chatwoot (ver la documentación de la clase).
    if (this.configuracion.modoProceso === 'worker') return false;
    if (interruptorRecalculoPeriodico(entorno) === 'desconocido') {
      this.log.warn(`${INTERRUPTOR_RECALCULO_PERIODICO} solo admite «encendido», «apagado» o «panel»: queda apagado.`);
      return false;
    }
    if (estadoDelInterruptor('recalculo_puntaje', entorno).origen === 'freno') {
      this.log.log(`${INTERRUPTOR_RECALCULO_PERIODICO}=apagado: el puntaje solo se recalcula al cambiar los criterios o las conversaciones.`);
      return false;
    }
    this.programar(PRIMERA_ESPERA_MS, entorno);
    return true;
  }

  onModuleDestroy(): void {
    this.detenido = true;
    if (this.temporizador) clearTimeout(this.temporizador);
    this.temporizador = null;
  }

  private programar(esperaMs: number, entorno: NodeJS.ProcessEnv): void {
    if (this.detenido) return;
    this.temporizador = setTimeout(() => {
      // La siguiente se programa al TERMINAR esta: una vuelta lenta corre la
      // siguiente en vez de amontonarse con ella.
      void this.vuelta(entorno).finally(() => this.programar(CADA_MS, entorno));
    }, esperaMs);
    this.temporizador.unref?.();
  }

  /** Una vuelta. Nunca dos a la vez en este proceso y nunca lanza. */
  vuelta(entorno: NodeJS.ProcessEnv = process.env): Promise<ResultadoRecalculoPeriodico> {
    if (this.enCurso) return Promise.resolve(resultado('en_curso'));
    const inicio = Date.now();
    this.enCurso = this.vueltaInterna(entorno, inicio)
      .catch(error => {
        this.log.error(`El recálculo periódico falló: ${describirError(error)}.`);
        return resultado('fallida', inicio);
      })
      .finally(() => {
        this.enCurso = null;
      });
    return this.enCurso;
  }

  private async vueltaInterna(entorno: NodeJS.ProcessEnv, inicio: number): Promise<ResultadoRecalculoPeriodico> {
    // Se relee en cada vuelta: apagarlo y reiniciar no es la única forma de pararlo en una prueba o un arreglo en caliente.
    if (interruptorRecalculoPeriodico(entorno) !== 'encendido') return resultado('apagado', inicio);
    if (!this.fotoDeChatwootLista(entorno)) {
      this.log.log('Recálculo periódico aplazado: el CRM aún no ha leído las conversaciones de Chatwoot.');
      return resultado('esperando_chatwoot', inicio);
    }

    const corrida = await conCandadoRecalculo(this.db, async () => {
      const total = resultado('hecha', inicio);
      const cuentas = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en, id`);
      for (const cuenta of cuentas.rows) {
        total.cuentas += 1;
        try {
          const { recalculados } = await this.scoring.recalcular(contextoDelSistema(cuenta.id));
          total.recalculados += recalculados;
        } catch (error) {
          // Una cuenta que falla no frena a las demás.
          total.fallidas += 1;
          this.log.warn(`Recálculo periódico: una cuenta falló (${describirError(error)}).`);
        }
      }
      return total;
    });

    if (!corrida.tomado) {
      this.log.log('Recálculo periódico saltado: otra instancia está en su vuelta.');
      return resultado('ocupado', inicio);
    }
    const total = { ...corrida.valor, milisegundos: Date.now() - inicio };
    // Solo conteos y tiempo: ningún nombre, teléfono ni identificador de lead.
    this.log.log(
      `Recálculo periódico: ${total.recalculados} lead(s) en ${total.cuentas} cuenta(s)` +
        `${total.fallidas > 0 ? `, ${total.fallidas} con fallo` : ''}, ${total.milisegundos} ms.`,
    );
    return total;
  }

  /**
   * ¿Puede el puntaje usar ya las señales de WhatsApp? Si Chatwoot está
   * configurado y se lee, hace falta al menos una pasada del sincronizador en
   * este proceso; si no, recalcular escribiría puntajes sin WhatsApp que la
   * siguiente pasada desharía. Sin Chatwoot, o con `CRM_LEER_CHATWOOT=apagado`,
   * no hay nada que esperar (es lo mismo que haría el botón).
   */
  private fotoDeChatwootLista(entorno: NodeJS.ProcessEnv): boolean {
    // La regla vive en el sincronizador: la misma del botón y de la simulación.
    return fotoDeChatwootLista(this.sincronizador.estado(), entorno);
  }
}
