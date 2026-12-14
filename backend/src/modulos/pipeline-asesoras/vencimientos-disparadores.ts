import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger, Optional, type OnModuleInit } from '@nestjs/common';
import { BaseDatos } from '../../nucleo/base-datos';
import { Colas } from '../../nucleo/colas';
import { arregloDe } from './casos-disparadores';
import {
  MAX_INTENTOS_DISPARADOR,
  TOPE_ESTANCIAS_POR_VUELTA,
  disparadoresEncendidos,
  estanciaQueVence,
  motivoParaNoEjecutar,
  type DisparadorMotor,
} from './disparadores';

/** Nombre del trabajo en la cola `scheduled`. */
export const TRABAJO_VENCIMIENTOS_DISPARADORES = 'disparadores:vencimientos';

/** Cada minuto (hora del negocio, como todos los de `Colas.programar`). */
export const CRON_VENCIMIENTOS_DISPARADORES = '* * * * *';

export interface ResultadoVencimientos {
  estado: 'apagado' | 'hecha' | 'en_curso' | 'fallida';
  /** Estancias nuevas que quedaron pendientes con su fecha de vencimiento. */
  programadas: number;
  /** Pendientes que ya no se van a hacer (salió de la etapa, el disparador se apagó o se borró). */
  canceladas: number;
}

interface FilaDisparadorEtapa {
  id: string;
  cuenta_id: string;
  nombre: string;
  horas: number;
  etapa_condicion_id: string;
  etapa_nombre: string;
  salvo_etiqueta: string | null;
  accion: DisparadorMotor['accion'];
  lineas: number[] | string;
  activo_desde: Date | string;
}

interface FilaPosicion {
  tipo_persona: 'lead' | 'cliente';
  lead_id: string | null;
  cliente_id: string | null;
  etapa_id: string;
  movido_en: Date | string;
}

interface FilaPendiente {
  id: string;
  activo: boolean | null;
  etapa_condicion_id: string | null;
  salvo_etiqueta: string | null;
  etapa_desde: Date | string;
  actual_desde: Date | string | null;
}

/**
 * Los vencimientos de los disparadores «lleva un tiempo en una etapa», como trabajo periódico de la cola `scheduled`
 * (lo consume el worker; el manejador se registra en todos los procesos y la programación tiene un identificador
 * fijo, así que cada arranque actualiza la misma). Solo con `CRM_DISPARADORES=encendido`; apagado no hace nada (el
 * motor de la API deja «omitida» lo pendiente).
 *
 * En cada vuelta:
 * 1. **Cancela** lo pendiente que ya no se va a hacer: la persona salió de la etapa (o salió y volvió a entrar: es otra
 *    estancia) o el disparador se apagó o se borró. Queda «omitida» con el motivo. No toca lo que el motor ya reclamó.
 * 2. **Programa** cada estancia nueva: la persona entró a la etapa que mira un disparador activo, después de activarlo.
 *    Queda «pendiente» con `proximo_intento_en` = entrada + plazo, una sola vez por estancia
 *    (`disparador_ejecuciones_una_estancia`). Como mucho {@link TOPE_ESTANCIAS_POR_VUELTA} por vuelta.
 *
 * La ejecución la hace el motor de la API (`motor-disparadores.ts`) al llegar la fecha, después de volver a mirar la
 * etapa y la etiqueta de excepción: lo que aquí no alcanzó a cancelarse, allí se omite igual.
 *
 * Nunca lanza y nunca hay dos vueltas a la vez en el mismo proceso; entre procesos, la base garantiza una ejecución por
 * estancia.
 */
@Injectable()
export class TrabajoVencimientosDisparadores implements OnModuleInit {
  private readonly log = new Logger('VencimientosDisparadores');
  private enCurso: Promise<ResultadoVencimientos> | null = null;

  /** El entorno que se mira (las pruebas lo cambian). */
  entorno: NodeJS.ProcessEnv = process.env;

  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Optional() @Inject(Colas) private readonly colas?: Pick<Colas, 'registrar' | 'programar'> | null,
  ) {}

  /** Devuelve si quedó registrado (sin colas, los plazos en una etapa no se programan ni se cancelan solos). */
  onModuleInit(): boolean {
    if (!this.colas) {
      this.log.warn(`Sin colas: ${TRABAJO_VENCIMIENTOS_DISPARADORES} no se programa.`);
      return false;
    }
    this.colas.registrar(TRABAJO_VENCIMIENTOS_DISPARADORES, () => this.vuelta());
    Promise.resolve(this.colas.programar('scheduled', TRABAJO_VENCIMIENTOS_DISPARADORES, CRON_VENCIMIENTOS_DISPARADORES)).catch(error =>
      this.log.warn(`No se pudo programar ${TRABAJO_VENCIMIENTOS_DISPARADORES}: ${(error as Error).message}`),
    );
    return true;
  }

  /** Una vuelta. Nunca dos a la vez y nunca lanza. */
  vuelta(ahora: Date = new Date()): Promise<ResultadoVencimientos> {
    if (this.enCurso) return Promise.resolve({ estado: 'en_curso', programadas: 0, canceladas: 0 });
    this.enCurso = this.revisar(ahora)
      .then(r => {
        if (r.programadas > 0 || r.canceladas > 0) this.log.log(`disparadores en una etapa: ${r.programadas} programadas, ${r.canceladas} canceladas`);
        return r;
      })
      .catch(error => {
        this.log.error(`La vuelta de vencimientos de disparadores falló: ${(error as Error).message}`);
        return { estado: 'fallida' as const, programadas: 0, canceladas: 0 };
      })
      .finally(() => {
        this.enCurso = null;
      });
    return this.enCurso;
  }

  private async revisar(ahora: Date): Promise<ResultadoVencimientos> {
    if (!disparadoresEncendidos(this.entorno)) return { estado: 'apagado', programadas: 0, canceladas: 0 };
    const canceladas = await this.cancelar(ahora);
    const programadas = await this.programar(ahora);
    return { estado: 'hecha', programadas, canceladas };
  }

  /** Lo pendiente sin reclamar cuya persona ya no está en la misma estancia, o cuyo disparador se apagó o se borró. */
  private async cancelar(ahora: Date): Promise<number> {
    const r = await this.db.query<FilaPendiente>(
      `SELECT e.id, d.activo, d.etapa_condicion_id, d.salvo_etiqueta,
              date_trunc('milliseconds', e.etapa_desde) AS etapa_desde,
              (SELECT date_trunc('milliseconds', p.movido_en) FROM pipeline_posiciones p
               WHERE p.cuenta_id = e.cuenta_id AND p.etapa_id = d.etapa_condicion_id
                 AND (p.lead_id = e.lead_id OR p.cliente_id = e.cliente_id)
               ORDER BY p.movido_en DESC LIMIT 1) AS actual_desde
       FROM disparador_ejecuciones e
       LEFT JOIN disparadores d ON d.id = e.disparador_id
       WHERE e.estado = 'pendiente' AND e.condicion = 'en_etapa' AND e.intentos = 0`,
    );
    let canceladas = 0;
    for (const f of r.rows) {
      const motivo =
        !f.activo || !f.etapa_condicion_id
          ? 'El disparador se apagó o se borró: se canceló.'
          : motivoParaNoEjecutar(
              { etapaId: f.etapa_condicion_id, etapaDesde: new Date(f.etapa_desde).getTime(), salvoEtiqueta: f.salvo_etiqueta },
              f.actual_desde === null ? null : { etapaId: f.etapa_condicion_id, movidoEn: new Date(f.actual_desde).getTime() },
              // Las etiquetas de la conversación no se leen aquí: las mira el motor justo antes de ejecutar.
              null,
            );
      if (!motivo) continue;
      const u = await this.db.query(
        `UPDATE disparador_ejecuciones SET estado = 'omitida', ultimo_error = $2, terminado_en = $3, actualizado_en = $3
         WHERE id = $1 AND estado = 'pendiente' AND intentos = 0`,
        [f.id, motivo, ahora.toISOString()],
      );
      canceladas += u.rowCount ?? 0;
    }
    return canceladas;
  }

  /** Las estancias nuevas en las etapas que miran los disparadores activos, pendientes hasta que venzan. */
  private async programar(ahora: Date): Promise<number> {
    const disparadores = await this.db.query<FilaDisparadorEtapa>(
      `SELECT d.id, d.cuenta_id, d.nombre, d.horas, d.etapa_condicion_id, e.nombre AS etapa_nombre, d.salvo_etiqueta, d.accion, d.lineas,
              d.activo_desde
       FROM disparadores d
       JOIN pipeline_etapas e ON e.id = d.etapa_condicion_id
       JOIN pipelines p ON p.id = e.pipeline_id AND p.activo
       JOIN cuentas c ON c.id = d.cuenta_id AND c.estado = 'activa'
       WHERE d.activo AND d.condicion = 'en_etapa'
       ORDER BY d.creado_en, d.id`,
    );
    let nuevas = 0;
    for (const f of disparadores.rows) {
      if (nuevas >= TOPE_ESTANCIAS_POR_VUELTA) break;
      const d: DisparadorMotor = {
        id: f.id,
        cuentaId: f.cuenta_id,
        nombre: f.nombre,
        condicion: 'en_etapa',
        palabras: [],
        modoPalabras: 'alguna',
        lineas: arregloDe(f.lineas).map(Number),
        horas: Number(f.horas),
        temperatura: null,
        origen: null,
        etapaCondicionId: f.etapa_condicion_id,
        salvoEtiqueta: f.salvo_etiqueta,
        unaVez: true,
        accion: f.accion,
        activoDesde: new Date(f.activo_desde).getTime(),
      };
      // Quien está en la etapa desde que el disparador está activo y aún no tiene esta estancia programada. Leads sin
      // convertir y que no son de demostración (como el resto de los disparadores).
      const posiciones = await this.db.query<FilaPosicion>(
        `SELECT p.tipo_persona, p.lead_id, p.cliente_id, p.etapa_id, date_trunc('milliseconds', p.movido_en) AS movido_en
         FROM pipeline_posiciones p
         LEFT JOIN leads l ON l.id = p.lead_id
         WHERE p.cuenta_id = $1 AND p.etapa_id = $2 AND p.movido_en >= $3
           AND (p.lead_id IS NULL OR (l.cliente_id IS NULL AND NOT l.es_demo))
           AND NOT EXISTS (
             SELECT 1 FROM disparador_ejecuciones x
             WHERE x.disparador_id = $4 AND x.condicion = 'en_etapa' AND x.etapa_desde = date_trunc('milliseconds', p.movido_en)
               AND (x.lead_id = p.lead_id OR x.cliente_id = p.cliente_id))
         ORDER BY p.movido_en, p.id
         LIMIT $5`,
        [f.cuenta_id, f.etapa_condicion_id, new Date(d.activoDesde).toISOString(), f.id, TOPE_ESTANCIAS_POR_VUELTA - nuevas],
      );
      for (const p of posiciones.rows) {
        const personaId = (p.lead_id ?? p.cliente_id)!;
        const estancia = estanciaQueVence(d, { tipo: p.tipo_persona, personaId, etapaId: p.etapa_id, movidoEn: new Date(p.movido_en).getTime() }, f.etapa_nombre);
        if (!estancia) continue;
        const r = await this.db.query(
          `INSERT INTO disparador_ejecuciones (id, cuenta_id, disparador_id, nombre, condicion, accion, detalle, chatwoot_conversacion_id, clave,
             lead_id, cliente_id, etapa_desde, max_intentos, proximo_intento_en, creado_en, actualizado_en)
           SELECT $1, d.cuenta_id, d.id, d.nombre, d.condicion, d.accion, $3, NULL, $4, $5, $6, $7, $8, $9, $10, $10
           FROM disparadores d WHERE d.id = $2 AND d.activo
           ON CONFLICT (disparador_id, clave) WHERE condicion = 'en_etapa' DO NOTHING`,
          [
            randomUUID(),
            f.id,
            estancia.detalle,
            estancia.clave,
            p.lead_id,
            p.cliente_id,
            new Date(p.movido_en).toISOString(),
            MAX_INTENTOS_DISPARADOR,
            new Date(estancia.venceEn).toISOString(),
            ahora.toISOString(),
          ],
        );
        nuevas += r.rowCount ?? 0;
      }
    }
    return nuevas;
  }
}
