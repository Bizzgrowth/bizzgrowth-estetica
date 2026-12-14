import { Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { PestanasAgendaComponent } from '../agenda/pestanas-agenda.component';
import { AparecerDirective } from '../../../core/shared/components/cargando-marca/aparecer.directive';
import { confirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { recurso } from '../../../core/shared/datos/recurso';
import {
  ConfirmacionesService,
  type CitaPendiente,
} from '../../../core/shared/services/confirmaciones.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { fechaHoraNegocio, horaNegocio, hoyNegocio } from '../../../core/shared/utilidades/formato';
// E-P2E: estado del profesional, registro por teléfono y avisos de agenda.
import { ConfirmacionProfesionalComponent } from './confirmacion-profesional.component';
import { ZONA } from '../../../core/shared/utilidades/formato';

/**
 * Bandeja de confirmaciones y check-in.
 *
 * Es la pantalla del día a día de recepción: qué citas siguen sin confirmar,
 * cuántas veces se les escribió, y el registro de llegada. La llegada la marca
 * una persona, no el sistema: de ahí sale la estadística de no-shows.
 *
 * La lista va por la caché común (`recurso()`): se refresca sola cada 60 s,
 * así una confirmación que llega por WhatsApp aparece sin tocar nada.
 * «Enviar ronda» no es un «Actualizar»: manda los avisos, y se queda.
 * Cada acción invalida `confirmaciones`, `agenda` y `panel` (citas de hoy).
 */
@Component({
  selector: 'app-confirmaciones',
  standalone: true,
  imports: [
    MatButtonModule,
    MatTooltipModule,
    TranslateModule,
    PestanasAgendaComponent,
    EstadoVacioComponent,
    IconoComponent,
    ConfirmacionProfesionalComponent,
    CargandoMarcaComponent,
    AparecerDirective,
  ],
  templateUrl: './confirmaciones.component.html',
  styleUrl: './confirmaciones.component.scss',
})
export class ConfirmacionesComponent {
  private confirmaciones = inject(ConfirmacionesService);
  private notificador = inject(NotificadorService);
  private dialogo = inject(MatDialog);
  private sesion = inject(SesionService);
  private traductor = inject(TranslateService);
  private almacen = inject(AlmacenDatos);

  readonly lista = recurso('confirmaciones:pendientes', () => this.confirmaciones.pendientes());
  readonly items = computed<CitaPendiente[]>(() => this.lista.datos()?.items ?? []);
  readonly procesando = signal(false);

  readonly puedeActuar = puedeEscribir(this.sesion, 'cita:leer');
  /** «Enviar recordatorios ahora» solo si los recordatorios salen por WhatsApp: si no, no mandaría nada. */
  readonly recordatoriosEncendidos = computed(() => this.lista.datos()?.recordatoriosEncendidos !== false);

  /** Hora de la lista a la vista, para el aviso de refresco fallido. */
  horaLista(): string {
    const fecha = this.lista.actualizadoEn();
    return fecha ? horaNegocio(fecha.toISOString()) : '';
  }

  /** Lo que cambia al mover una cita: esta bandeja, la del profesional, la agenda y las citas de hoy del Dashboard. */
  private invalidar(): void {
    this.almacen.invalidar('confirmaciones', 'agenda', 'panel');
  }

  fecha(iso: string): string {
    return fechaHoraNegocio(iso);
  }

  /** ¿La cita es hoy? Es lo que recepción mira primero. */
  esHoy(iso: string): boolean {
    return new Date(iso).toLocaleDateString('en-CA', { timeZone: ZONA }) === hoyNegocio();
  }

  /**
   * Cuántos avisos se le mandaron. Al tercero sin respuesta, el hueco se
   * libera solo, así que conviene verlo antes de que pase.
   */
  intentosTexto(intentos: number): string {
    return this.txt('CONFIRMACIONES.INTENTOS', { n: intentos });
  }

  /** Tras dos intentos, se avisa de que el hueco está por liberarse. */
  enRiesgo(intentos: number): boolean {
    return intentos >= 2;
  }

  confirmar(cita: CitaPendiente): void {
    this.confirmaciones.confirmar(cita.citaId, 'recepcion').subscribe({
      next: () => {
        this.notificador.exito(this.txt('CONFIRMACIONES.CONFIRMADA'));
        this.invalidar();
      },
      error: (error: unknown) => this.notificador.error(error),
    });
  }

  llego(cita: CitaPendiente): void {
    this.confirmaciones.registrarLlegada(cita.citaId).subscribe({
      next: () => {
        this.notificador.exito(this.txt('CONFIRMACIONES.LLEGO_OK'));
        this.invalidar();
      },
      error: (error: unknown) => this.notificador.error(error),
    });
  }

  /** Pide confirmación, con el mismo texto que el detalle de la cita en la Agenda. */
  noLlego(cita: CitaPendiente): void {
    confirmar(this.dialogo, {
      titulo: 'Marcar que no llegó',
      mensaje: 'La cita queda como «No asistió» y cuenta en las inasistencias. Si te equivocas, se corrige en la Agenda, en el detalle de la cita, con «Corregir».',
      detalle: `${fechaHoraNegocio(cita.inicio)} · ${cita.motivo}`,
      textoConfirmar: 'Marcar que no llegó',
      destructivo: true,
    }).subscribe(si => {
      if (si) this.registrarNoLlego(cita);
    });
  }

  private registrarNoLlego(cita: CitaPendiente): void {
    this.confirmaciones.registrarNoAsistio(cita.citaId).subscribe({
      next: () => {
        this.notificador.aviso(this.txt('CONFIRMACIONES.NO_LLEGO_OK'));
        this.invalidar();
      },
      error: (error: unknown) => this.notificador.error(error),
    });
  }

  /** Dispara la ronda sin esperar al reloj; solo afecta a la propia cuenta. */
  procesar(): void {
    this.procesando.set(true);
    this.confirmaciones.procesar().subscribe({
      next: resultado => {
        this.procesando.set(false);
        this.notificador.exito(
          this.txt('CONFIRMACIONES.RONDA_OK', {
            avisados: resultado.avisados,
            liberadas: resultado.liberadas,
          }),
        );
        this.invalidar();
      },
      error: (error: unknown) => {
        this.procesando.set(false);
        this.notificador.error(error);
      },
    });
  }

  private txt(clave: string, params?: Record<string, unknown>): string {
    return String(this.traductor.instant(clave, params));
  }
}
