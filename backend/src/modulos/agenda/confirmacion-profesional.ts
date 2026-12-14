import { Inject, Injectable, Logger, type OnModuleInit, type Provider } from '@nestjs/common';
import { Colas } from '../../nucleo/colas';
import { CasosConfirmacionProfesional } from './casos-confirmacion-profesional';
import {
  ControladorAvisosAgenda,
  ControladorConfirmacionProfesional,
  ControladorInternoProfesional,
} from './controlador-confirmacion-profesional';
import {
  INTERRUPTOR_CONFIRMACION_PROFESIONAL,
  OPCIONES_CONFIRMACION_PROFESIONAL,
  RELOJ_CONFIRMACION_PROFESIONAL,
  opcionesConfirmacionProfesionalDesdeEntorno,
  type RelojConfirmacionProfesional,
} from './reglas-confirmacion-profesional';

/** Cada 5 minutos: el espaciamiento mínimo configurable es de 15. */
export const CRON_CONFIRMACION_PROFESIONAL = '*/5 * * * *';
export const TRABAJO_CONFIRMACION_PROFESIONAL = 'agenda:profesional-confirmaciones';

/**
 * Trabajo programado de la confirmación del profesional. Corre
 * siempre, con el interruptor encendido o apagado: apagado no envía nada, pero
 * cierra las solicitudes de citas que salieron de la agenda y deja escrito por
 * qué no salió cada aviso. La escalada solo llega tras tres avisos reales, así
 * que apagado nunca escala ni libera. Idempotente (ver `procesar`).
 */
@Injectable()
export class TrabajoConfirmacionProfesional implements OnModuleInit {
  private readonly log = new Logger('TrabajoConfirmacionProfesional');

  constructor(
    @Inject(Colas) private readonly colas: Colas,
    @Inject(CasosConfirmacionProfesional) private readonly casos: CasosConfirmacionProfesional,
  ) {}

  onModuleInit(): void {
    this.colas.registrar(TRABAJO_CONFIRMACION_PROFESIONAL, () => this.casos.procesar());
    void this.colas.programar('scheduled', TRABAJO_CONFIRMACION_PROFESIONAL, CRON_CONFIRMACION_PROFESIONAL);
    const valor = (process.env[INTERRUPTOR_CONFIRMACION_PROFESIONAL] ?? '').trim().toLowerCase();
    if (valor !== '' && valor !== 'panel' && valor !== 'encendido' && valor !== 'apagado') {
      this.log.warn(`${INTERRUPTOR_CONFIRMACION_PROFESIONAL}=«${valor}» no se entiende: queda apagado (admite «encendido», «apagado» o «panel»).`);
    }
  }
}

/**
 * Lo que `app.module.ts` registra de la confirmación del profesional y los
 * avisos de agenda. Usa `BaseDatos`,
 * `Auditor`, `Cifrador`, `Colas`, `CasosAgenda`, `GuardiaServicio` y
 * `PROVEEDOR_MENSAJERIA`, que ya registra el módulo. Interruptor:
 * `CRM_CONFIRMACION_PROFESIONAL` (apagado); plantilla:
 * `CRM_PLANTILLA_CONFIRMACION_PROFESIONAL` (vacía, [PENDIENTE PROVEEDOR]);
 * espaciamiento: `CRM_CONFIRMACION_PROFESIONAL_ESPACIO_MIN` (vacío = 120,
 * [PENDIENTE CLIENTE] d5).
 */
export const CONTROLADORES_CONFIRMACION_PROFESIONAL = [
  ControladorConfirmacionProfesional,
  ControladorAvisosAgenda,
  ControladorInternoProfesional,
];

const reloj: RelojConfirmacionProfesional = () => new Date();

export const PROVEEDORES_CONFIRMACION_PROFESIONAL: Provider[] = [
  { provide: RELOJ_CONFIRMACION_PROFESIONAL, useValue: reloj },
  { provide: OPCIONES_CONFIRMACION_PROFESIONAL, useFactory: () => opcionesConfirmacionProfesionalDesdeEntorno() },
  CasosConfirmacionProfesional,
  TrabajoConfirmacionProfesional,
];
