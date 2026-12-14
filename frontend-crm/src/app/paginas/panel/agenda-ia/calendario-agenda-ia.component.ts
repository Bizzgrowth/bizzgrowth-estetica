import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import {
  EXPLICACION_MOTIVO_AGENDA_IA,
  NOMBRE_TIPO_BLOQUEO_AGENDA_IA,
  type CalendarioAgendaIa,
  type DiaCalendarioAgendaIa,
  type FranjaCalendarioAgendaIa,
  type MotivoAgendaIa,
} from '@bizzgrowth-crm/contratos';
import { diaLargoNegocio } from '../../../core/shared/utilidades/formato';

export type VistaCalendarioIa = 'semana' | 'mes';

/** Lo que pide bloquear el clic en una franja libre. */
export interface FranjaABloquear {
  fecha: string;
  desde: string;
  hasta: string;
}

/** Cómo se ve una franja: el motivo del servidor, traducido a un estado de color. */
export type EstadoFranjaIa = 'disponible' | 'llena' | 'bloqueada' | 'margen' | 'cerrada' | 'pasada';

const DIA_CORTO = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];

/** Qué se lee en la cabecera de un día que no se atiende. */
const ETIQUETA_DIA: Partial<Record<MotivoAgendaIa, string>> = {
  festivo: 'Festivo',
  cierre: 'Cierre',
  dia_off: 'Sin atención',
  bloqueado: 'Bloqueado',
};

/**
 * Calendario semanal o mensual de la agenda de la IA (;, Andrés
 * ). Solo pinta lo que trae `GET /api/agenda-ia/calendario` y avisa de los
 * clics: bloquear o desbloquear una franja, o el día entero (Andrés 
 * «Bloqueo con un clic»; prueba 7). La página hace las llamadas.
 *
 * Cada franja muestra su ocupación (x/4). Un festivo nacional
 * (`FESTIVOS_NACIONALES` del CRM) no se desbloquea desde aquí.
 */
@Component({
  selector: 'app-calendario-agenda-ia',
  standalone: true,
  templateUrl: './calendario-agenda-ia.component.html',
  styleUrl: './calendario-agenda-ia.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CalendarioAgendaIaComponent {
  readonly calendario = input<CalendarioAgendaIa | null>(null);
  readonly vista = input<VistaCalendarioIa>('semana');
  readonly puedeAdministrar = input(false);
  /** Claves (`fecha` o `fecha desde`) con una petición en curso: su botón queda quieto. */
  readonly ocupadas = input<ReadonlySet<string>>(new Set());

  readonly bloquearFranja = output<FranjaABloquear>();
  readonly bloquearDia = output<string>();
  readonly desbloquear = output<string>();

  readonly dias = computed(() => this.calendario()?.dias ?? []);
  readonly cabeceras = ['lun', 'mar', 'mié', 'jue', 'vie', 'sáb', 'dom'];

  estadoFranja(dia: DiaCalendarioAgendaIa, f: FranjaCalendarioAgendaIa): EstadoFranjaIa {
    if (f.bloqueo) return 'bloqueada';
    if (dia.motivoDia) return 'cerrada';
    switch (f.motivo) {
      case null:
        return 'disponible';
      case 'lleno':
        return 'llena';
      case 'bloqueado':
        return 'bloqueada';
      case 'menos_de_margen':
        return 'margen';
      case 'pasado':
        return 'pasada';
      default:
        return 'cerrada';
    }
  }

  /** Se puede tocar: quien administra, sin petición en curso, y no es pasado ni un día cerrado sin bloqueo propio. */
  franjaClicable(dia: DiaCalendarioAgendaIa, f: FranjaCalendarioAgendaIa): boolean {
    if (!this.puedeAdministrar() || this.ocupadas().has(`${dia.fecha} ${f.desde}`)) return false;
    if (f.bloqueo) return true;
    return dia.motivoDia === null && f.motivo !== 'pasado';
  }

  clicFranja(dia: DiaCalendarioAgendaIa, f: FranjaCalendarioAgendaIa): void {
    if (!this.franjaClicable(dia, f)) return;
    if (f.bloqueo) this.desbloquear.emit(f.bloqueo.id);
    else this.bloquearFranja.emit({ fecha: dia.fecha, desde: f.desde, hasta: f.hasta });
  }

  /** «Bloquear día» solo en un día que se atiende; «Desbloquear día» si el bloqueo es del panel. */
  accionDia(dia: DiaCalendarioAgendaIa): 'bloquear' | 'desbloquear' | null {
    if (!this.puedeAdministrar()) return null;
    if (dia.bloqueoDia) return 'desbloquear';
    return dia.motivoDia === null ? 'bloquear' : null;
  }

  clicDia(dia: DiaCalendarioAgendaIa): void {
    if (this.ocupadas().has(dia.fecha)) return;
    const accion = this.accionDia(dia);
    if (accion === 'desbloquear' && dia.bloqueoDia) this.desbloquear.emit(dia.bloqueoDia.id);
    else if (accion === 'bloquear') this.bloquearDia.emit(dia.fecha);
  }

  etiquetaDia(dia: DiaCalendarioAgendaIa): string | null {
    if (dia.festivoNacional) return 'Festivo nacional';
    if (dia.bloqueoDia) return NOMBRE_TIPO_BLOQUEO_AGENDA_IA[dia.bloqueoDia.tipo];
    return dia.motivoDia ? (ETIQUETA_DIA[dia.motivoDia] ?? EXPLICACION_MOTIVO_AGENDA_IA[dia.motivoDia]) : null;
  }

  titulo(dia: DiaCalendarioAgendaIa): string {
    return this.vista() === 'mes' ? `${DIA_CORTO[dia.diaSemana]} ${Number(dia.fecha.slice(8))}` : diaLargoNegocio(dia.fecha);
  }

  esHoy(dia: DiaCalendarioAgendaIa): boolean {
    return this.calendario()?.hoy === dia.fecha;
  }

  /** Lo que lee un lector de pantalla y el título al pasar el ratón. */
  descripcion(dia: DiaCalendarioAgendaIa, f: FranjaCalendarioAgendaIa): string {
    const base = `${diaLargoNegocio(dia.fecha)}, ${f.desde} a ${f.hasta}: ${f.ocupacion} de ${f.capacidad} ocupados`;
    const estado = f.bloqueo
      ? `bloqueada${f.bloqueo.motivo ? ` (${f.bloqueo.motivo})` : ''}`
      : f.motivo
        ? EXPLICACION_MOTIVO_AGENDA_IA[f.motivo]
        : 'la IA la ofrece';
    const accion = this.franjaClicable(dia, f) ? (f.bloqueo ? ' Pulsa para desbloquear.' : ' Pulsa para bloquear.') : '';
    return `${base}; ${estado}.${accion}`;
  }
}
