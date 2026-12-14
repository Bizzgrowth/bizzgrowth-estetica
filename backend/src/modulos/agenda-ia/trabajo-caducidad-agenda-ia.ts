import { Inject, Injectable, Logger, Optional, type OnModuleInit } from '@nestjs/common';
import { Colas } from '../../nucleo/colas';
import { CasosAgendaIa, type ResultadoCaducidadAgendaIa } from './casos-agenda-ia';

/** Nombre del trabajo en la cola `scheduled`. */
export const TRABAJO_CADUCIDAD_AGENDA_IA = 'agenda-ia:caducar-apartadas';

/**
 * Cada 15 minutos, hora del negocio (el patrón lo interpreta `Colas.programar`
 * con `tz: la zona horaria del negocio`). Con 24 h de caducidad, una reserva se libera a lo
 * sumo 15 minutos después de su hora; la consulta es barata (índice parcial de
 * la 048 sobre las apartadas).
 */
export const CRON_CADUCIDAD_AGENDA_IA = '*/15 * * * *';

export interface ResultadoVueltaCaducidad extends ResultadoCaducidadAgendaIa {
  estado: 'hecha' | 'en_curso' | 'fallida';
}

function vacio(estado: ResultadoVueltaCaducidad['estado']): ResultadoVueltaCaducidad {
  return { estado, revisadas: 0, liberadas: 0, fallidas: 0 };
}

/**
 * Caducidad de las reservas apartadas de la IA.
 *
 * Se registra en la cola `scheduled` como los trabajos de la agenda del CRM
 * (`TrabajosAgenda`): el manejador en todos los procesos y la programación con
 * un identificador fijo (`upsert`), así que cada arranque actualiza la misma
 * programación. Solo consume quien consume colas (el worker en producción).
 *
 * No hay interruptor nuevo: sin reservas apartadas (la agenda nace apagada y
 * en producción tiene 0), la vuelta no escribe nada. Lo que libera lo decide
 * `CasosAgendaIa.caducarApartadas`, que revalida cada reserva antes.
 *
 * Nunca lanza (un fallo queda en el log y la siguiente vuelta lo reintenta: no
 * hay reintentos sin fin) y nunca hay dos vueltas a la vez en el mismo proceso.
 * Entre procesos, la base garantiza que cada reserva se libera una sola vez.
 */
@Injectable()
export class TrabajoCaducidadAgendaIa implements OnModuleInit {
  private readonly log = new Logger('CaducidadAgendaIa');
  private enCurso: Promise<ResultadoVueltaCaducidad> | null = null;

  constructor(
    @Inject(CasosAgendaIa) private readonly casos: Pick<CasosAgendaIa, 'caducarApartadas'>,
    // Opcional para que un módulo de prueba sin colas (agenda-ia-http.test.ts) monte la agenda igual; AppModule siempre la trae.
    @Optional() @Inject(Colas) private readonly colas?: Pick<Colas, 'registrar' | 'programar'> | null,
  ) {}

  /** Devuelve si quedó registrado (sin colas no hay trabajo programado: nada caduca solo). */
  onModuleInit(): boolean {
    if (!this.colas) {
      this.log.warn(`Sin colas: ${TRABAJO_CADUCIDAD_AGENDA_IA} no se programa y las reservas apartadas no caducan solas.`);
      return false;
    }
    this.colas.registrar(TRABAJO_CADUCIDAD_AGENDA_IA, () => this.vuelta());
    // Sin Redis, `programar` no hace nada (Colas no está activa): el panel sigue y nada caduca hasta que vuelva.
    Promise.resolve(this.colas.programar('scheduled', TRABAJO_CADUCIDAD_AGENDA_IA, CRON_CADUCIDAD_AGENDA_IA)).catch(error =>
      this.log.warn(`No se pudo programar ${TRABAJO_CADUCIDAD_AGENDA_IA}: ${(error as Error).message}`),
    );
    return true;
  }

  /** Una vuelta: libera las apartadas que caducaron. Nunca dos a la vez y nunca lanza. */
  vuelta(): Promise<ResultadoVueltaCaducidad> {
    if (this.enCurso) return Promise.resolve(vacio('en_curso'));
    this.enCurso = this.casos
      .caducarApartadas()
      .then(resultado => {
        if (resultado.liberadas > 0 || resultado.fallidas > 0) {
          this.log.log(
            `Reservas apartadas de la IA caducadas: ${resultado.liberadas} liberadas, ${resultado.fallidas} con fallo (se reintentan en la siguiente vuelta), de ${resultado.revisadas} revisadas.`,
          );
        }
        return { estado: 'hecha' as const, ...resultado };
      })
      .catch(error => {
        this.log.error(`La vuelta de caducidad de la agenda de la IA falló: ${(error as Error).message}`);
        return vacio('fallida');
      })
      .finally(() => {
        this.enCurso = null;
      });
    return this.enCurso;
  }
}
