import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { BaseDatos } from '../../nucleo/base-datos';
import { Configuracion } from '../../nucleo/configuracion';
import { CasosCampanas } from './casos-campanas';

/** Cada cuánto se mira si hay campañas en marcha, sin nada que mandar. */
export const CADA_MS_ENVIO_CAMPANAS = 30_000;
/** Lo que dura el turno de un proceso sobre una campaña (un lote dura ≤ 45 s; una llamada a Chatwoot, hasta ~4 min). */
export const TURNO_MS_ENVIO_CAMPANAS = 6 * 60_000;
/** Campañas en marcha que se recorren por vuelta, como mucho. */
const CAMPANAS_POR_VUELTA = 10;
/** espera tras un 429 de Chatwoot sin `Retry-After`: 15 s, 30 s, 60 s… hasta 2 min. */
export const ESPERA_SATURADO_BASE_MS = 15_000;
export const ESPERA_SATURADO_MAXIMA_MS = 120_000;

type Consultable = Pick<BaseDatos, 'query'>;
type Casos = Pick<CasosCampanas, 'envioActivo' | 'ritmoMs' | 'avanzarEnvioAutomatico'> & Partial<Pick<CasosCampanas, 'lanzarProgramadas' | 'envioEncendible'>>;

export interface ResultadoVueltaEnvio {
  estado: 'hecha' | 'en_curso' | 'apagado';
  campanas: number;
  enviados: number;
  terminadas: number;
}

/**
 * Envío completo de campañas en segundo plano.
 *
 * «Enviar» (`CasosCampanas.iniciarEnvio`) deja la campaña en marcha; este
 * trabajo manda lo pendiente, campaña por campaña, con `avanzarEnvioAutomatico`
 * (que usa `despachar` y `enviarUno` de siempre: la reserva de una sola
 * sentencia, las paradas antes de cada mensaje y las exclusiones por
 * destinatario). Al ritmo `CRM_ENVIO_CAMPANAS_POR_MINUTO` (también entre una
 * vuelta y la siguiente), con el tope diario por campaña y la ventana horaria:
 * lo que no cabe hoy sigue solo el próximo día de envío.
 *
 * **Dónde corre: en el proceso de la API (`MODO_PROCESO` `api` o `todo`), no en
 * el worker.** El worker no lee Chatwoot (`SincronizadorChatwoot` no arranca en
 * él), y sin esa lectura el CRM no ve quién pidió la baja por WhatsApp:
 * `enviar` se niega (`SIN_LECTURA_DE_BAJAS`, prerrequisito 6) y aquí también.
 * Es el mismo motivo por el que el envío a Meta (`EjecutorMetaCapi`) corre en
 * la API.
 *
 * **Apagado = nada.** Con el envío apagado (lo enciende el negocio en
 * Campañas; `CRM_ENVIO_CAMPANAS=apagado` lo frena y entonces el trabajo ni se
 * programa) cada vuelta no hace nada y lo que esté en marcha se queda pendiente. Los cortes del agente, «Pausar envío», la
 * plantilla, el tope y el presupuesto se miran antes de cada mensaje.
 *
 * **Reinicios y réplicas.** Lo en marcha está en la base (`envio_automatico_desde`):
 * al reiniciar sigue. Cada campaña la recorre un proceso a la vez por su turno
 * (`envio_automatico_tomado_*`, un `UPDATE … WHERE` de una sentencia); si dos se
 * cruzaran igual, la reserva por envío (036) no deja mandar dos veces el mismo
 * ni pasar del tope. Un envío que murió a mitad se cierra «sin confirmar» y no
 * se repite (`cerrarSinConfirmar`).
 *
 * **Ritmo y Chatwoot.** Varios mensajes en curso a la vez
 * (`CRM_ENVIO_CAMPANAS_EN_PARALELO`, 6 por defecto), con las salidas espaciadas
 * por el ritmo. Un 429 de Chatwoot devuelve el envío a pendiente y la campaña
 * espera (lo que diga `Retry-After`, o 15 s, 30 s, 60 s… hasta 2 min); tres
 * fallos seguidos la pausan. Con el freno de la IA (`CRM_ENVIO_CAMPANAS_FRENO_IA`)
 * espera mientras la línea tenga demasiadas conversaciones sin responder.
 *
 * **Programadas.** Al empezar cada vuelta pone en marcha las campañas cuya hora programada llegó
 * (`CasosCampanas.lanzarProgramadas`), o deja escrito por qué no salen; en la misma vuelta empiezan a salir.
 */
@Injectable()
export class TrabajoEnvioCampanas implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('EnvioCampanas');
  private readonly proceso = `${process.pid}-${randomUUID().slice(0, 8)}`;
  private temporizador: NodeJS.Timeout | null = null;
  private detenido = false;
  private enCurso: Promise<ResultadoVueltaEnvio> | null = null;
  /** campañas a las que Chatwoot pidió esperar (429), con cuántas veces seguidas y hasta cuándo. */
  private readonly saturadas = new Map<string, { veces: number; hasta: number }>();

  constructor(
    @Inject(BaseDatos) private readonly db: Consultable,
    @Inject(Configuracion) private readonly configuracion: Pick<Configuracion, 'modoProceso'>,
    @Inject(CasosCampanas) private readonly casos: Casos,
  ) {}

  onModuleInit(): void {
    this.arrancar();
  }

  /** Programa las vueltas si toca. Devuelve si quedó programado (pruebas). */
  arrancar(): boolean {
    if (this.configuracion.modoProceso === 'worker') return false;
    // Encendido, o apagado sin freno del servidor (el negocio lo enciende en el CRM): se programa y cada vuelta mira.
    if (!this.casos.envioActivo() && !this.casos.envioEncendible?.()) return false;
    this.log.log(`Envío de campañas en segundo plano: una vuelta cada ${CADA_MS_ENVIO_CAMPANAS / 1000} s mientras haya campañas en marcha.`);
    this.programar(CADA_MS_ENVIO_CAMPANAS);
    return true;
  }

  onModuleDestroy(): void {
    this.detenido = true;
    if (this.temporizador) clearTimeout(this.temporizador);
  }

  private programar(espera: number): void {
    if (this.detenido) return;
    this.temporizador = setTimeout(() => {
      void this.vuelta().then(r => this.programar(r.enviados > 0 ? Math.max(1_000, this.casos.ritmoMs()) : CADA_MS_ENVIO_CAMPANAS));
    }, espera);
    this.temporizador.unref?.();
  }

  /** Una vuelta: cada campaña en marcha con su turno, un lote. Nunca dos a la vez y nunca lanza. */
  vuelta(ahora: () => Date = () => new Date()): Promise<ResultadoVueltaEnvio> {
    if (this.enCurso) return Promise.resolve({ estado: 'en_curso', campanas: 0, enviados: 0, terminadas: 0 });
    this.enCurso = this.vueltaInterna(ahora)
      .catch(error => {
        // Sin datos de personas: el mensaje de un error de la base o de la red no los lleva, pero se recorta igual.
        this.log.error(`La vuelta del envío de campañas falló: ${String((error as Error).message).slice(0, 200)}`);
        return { estado: 'hecha' as const, campanas: 0, enviados: 0, terminadas: 0 };
      })
      .finally(() => {
        this.enCurso = null;
      });
    return this.enCurso;
  }

  private async vueltaInterna(ahora: () => Date): Promise<ResultadoVueltaEnvio> {
    const resultado: ResultadoVueltaEnvio = { estado: 'hecha', campanas: 0, enviados: 0, terminadas: 0 };
    if (!this.casos.envioActivo()) return { ...resultado, estado: 'apagado' };
    if (this.casos.lanzarProgramadas) await this.casos.lanzarProgramadas();
    const enMarcha = await this.db.query<{ id: string; cuenta_id: string }>(
      `SELECT id, cuenta_id FROM campanas
       WHERE estado = 'aprobada' AND envio_automatico_desde IS NOT NULL AND envio_automatico_terminado_en IS NULL
         AND envio_detenido_en IS NULL AND NOT es_demo
         -- Una campaña de una regla sin nadie pendiente espera a la próxima persona: no ocupa turno (180).
         AND EXISTS (SELECT 1 FROM envios_campana e WHERE e.campana_id = campanas.id AND e.estado = 'pendiente')
       ORDER BY envio_automatico_desde, id
       LIMIT ${CAMPANAS_POR_VUELTA}`,
    );
    let anteriorEnvio = false;
    for (const campana of enMarcha.rows) {
      if (this.detenido) break;
      const saturada = this.saturadas.get(campana.id);
      if (saturada && saturada.hasta > ahora().getTime()) continue;
      if (!(await this.tomarTurno(campana.id, ahora()))) continue;
      try {
        // El ritmo también entre una campaña y la siguiente: nunca dos mensajes más juntos que lo configurado.
        if (anteriorEnvio && this.casos.ritmoMs() > 0) await new Promise(listo => setTimeout(listo, this.casos.ritmoMs()));
        const vuelta = await this.casos.avanzarEnvioAutomatico(campana.cuenta_id, campana.id);
        resultado.campanas += 1;
        resultado.enviados += vuelta.enviados;
        if (vuelta.terminada) resultado.terminadas += 1;
        anteriorEnvio = vuelta.enviados > 0;
        if (vuelta.saturado) {
          // Espera creciente (o la que pidió Chatwoot, si es mayor); nada se perdió: lo pendiente sigue pendiente.
          const veces = (saturada?.veces ?? 0) + 1;
          const espera = Math.max(vuelta.esperaMs ?? 0, Math.min(ESPERA_SATURADO_MAXIMA_MS, ESPERA_SATURADO_BASE_MS * 2 ** (veces - 1)));
          this.saturadas.set(campana.id, { veces, hasta: ahora().getTime() + espera });
        } else {
          this.saturadas.delete(campana.id);
        }
      } finally {
        await this.soltarTurno(campana.id);
      }
    }
    return resultado;
  }

  /** El turno sobre una campaña: libre, vencido o ya de este proceso. Una sola sentencia. */
  private async tomarTurno(campanaId: string, ahora: Date): Promise<boolean> {
    const tomado = await this.db.query<{ id: string }>(
      `UPDATE campanas SET envio_automatico_tomado_por = $2, envio_automatico_tomado_hasta = $4
       WHERE id = $1 AND (envio_automatico_tomado_hasta IS NULL OR envio_automatico_tomado_hasta < $3 OR envio_automatico_tomado_por = $2)
       RETURNING id`,
      [campanaId, this.proceso, ahora, new Date(ahora.getTime() + TURNO_MS_ENVIO_CAMPANAS)],
    );
    return tomado.rows.length > 0;
  }

  private async soltarTurno(campanaId: string): Promise<void> {
    await this.db.query(
      `UPDATE campanas SET envio_automatico_tomado_por = NULL, envio_automatico_tomado_hasta = NULL
       WHERE id = $1 AND envio_automatico_tomado_por = $2`,
      [campanaId, this.proceso],
    );
  }
}
