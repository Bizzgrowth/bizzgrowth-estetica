import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { Router } from '@angular/router';
import {
  ACCION_AVISO_CLIENTE,
  EVENTOS_AVISO_DE_LA_CLIENTE,
  NOMBRE_ESTADO_PROFESIONAL,
  NOMBRE_EVENTO_AVISO,
  NOMBRE_MOTIVO_PROPUESTA,
  textoSinCanal,
  type AvisoAgendaVista,
  type EstadoConfirmacionProfesional,
  type FiltroConfirmacionProfesional,
  type ResultadoRespuestaProfesional,
  type SolicitudProfesionalVista,
} from '@bizzgrowth-crm/contratos';
import { BadgeEstadoComponent, type TonoBadge } from '../../../core/shared/components/badge-estado/badge-estado.component';
import { AparecerDirective } from '../../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { ConfirmarDialogComponent, type DatosConfirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { recurso } from '../../../core/shared/datos/recurso';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { fechaHoraNegocio, desfaseNegocio } from '../../../core/shared/utilidades/formato';
import { ConfirmacionProfesionalService } from './confirmacion-profesional.service';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';
import { ZONA } from '../../../core/shared/utilidades/formato';

/** Color de cada estado del profesional. El color nunca va solo: siempre con su texto. */
export const TONO_ESTADO_PROFESIONAL: Readonly<Record<EstadoConfirmacionProfesional, TonoBadge>> = {
  pendiente: 'aviso',
  confirmada: 'exito',
  rechazada: 'error',
  propone_otra: 'info',
  sin_respuesta: 'neutro',
  escalada: 'error',
};

const ACEPTA_RESPUESTA: readonly EstadoConfirmacionProfesional[] = ['pendiente', 'escalada', 'propone_otra'];

/**
 * «Confirmación del profesional», dentro de la
 * bandeja de Confirmaciones: es la pantalla diaria de recepción, que hoy
 * confirma las citas y la que llama al profesional la tarde anterior
 * La agenda es una cuadrícula por profesional y día; una insignia
 * más con tres acciones por cita la saturaba.
 *
 * - Filtro «esperando profesional» (por defecto), respondidas o todas.
 * - Insignia del estado del profesional y, mientras espera, si el aviso no
 *   tiene canal y qué falta.
 * - Registrar confirmación, rechazo u otra hora cuando el profesional lo dijo
 *   por teléfono.
 * - Tras un rechazo, la siguiente disponibilidad como sugerencia; tras «otra
 *   hora», si cabe en su agenda. En esta ronda no se escribe al cliente.
 * Avisos de agenda: cada cita creada, reagendada, cancelada o
 *   liberada, y lo que respondió el profesional, con «Visto». Los que pide la
 *   cliente desde el recordatorio («Necesito cambiarla», o «Confirmo» sobre
 *   una cita que ya no estaba) van aparte y primero, cada uno con su acción:
 *   «Reagendar» abre la cita en la Agenda; «Agendar de nuevo» abre «Agendar
 *   cita» con el cliente puesta.
 *
 * Las dos lecturas van por la caché común (`recurso()`, el filtro en la
 * clave): se refrescan solas cada 60 s, así una respuesta del profesional por
 * WhatsApp aparece sin tocar nada. Registrar invalida `confirmaciones`,
 * `agenda` (los avisos son `agenda:avisos`) y `panel`.
 */
@Component({
  selector: 'app-confirmacion-profesional',
  standalone: true,
  imports: [SELECTOR_CRM, MatButtonModule, MatDialogModule, BadgeEstadoComponent, EstadoVacioComponent, CargandoMarcaComponent, AparecerDirective],
  templateUrl: './confirmacion-profesional.component.html',
  styleUrl: './confirmacion-profesional.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConfirmacionProfesionalComponent {
  private servicio = inject(ConfirmacionProfesionalService);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private dialogo = inject(MatDialog);
  private almacen = inject(AlmacenDatos);
  private router = inject(Router);

  readonly filtro = signal<FiltroConfirmacionProfesional>('esperando');
  readonly lectura = recurso(
    () => `confirmaciones:profesional:${this.filtro()}`,
    () => this.servicio.listar(this.filtro()),
  );
  /** Si fallan, la sección sigue: dice que no hay avisos sin ver, como antes. */
  readonly lecturaAvisos = recurso('agenda:avisos', () => this.servicio.avisos());

  readonly lista = this.lectura.datos;
  readonly cargando = computed(() => this.lectura.primeraCarga());
  readonly fallo = computed(() => this.lectura.error() !== null && !this.lectura.tieneDatos());
  /** Avisos marcados «Visto» aquí: salen ya, sin esperar al siguiente refresco. */
  private readonly vistos = signal<ReadonlySet<string>>(new Set());
  readonly avisos = computed<AvisoAgendaVista[]>(() =>
    (this.lecturaAvisos.datos()?.items ?? []).filter(a => !this.vistos().has(a.id)),
  );
  /** Lo que pide el cliente: Recepción tiene que actuar. */
  readonly avisosDelCliente = computed(() => this.avisos().filter(a => EVENTOS_AVISO_DE_LA_CLIENTE.includes(a.evento)));
  /** El resto: para estar al tanto. */
  readonly avisosDeAgenda = computed(() => this.avisos().filter(a => !EVENTOS_AVISO_DE_LA_CLIENTE.includes(a.evento)));
  /** Fila con el formulario de «otra hora» abierto. */
  readonly proponiendo = signal<string | null>(null);
  readonly horaPropuesta = signal('');
  /** Fila con una petición en curso: no se envía dos veces. */
  readonly enviando = signal<string | null>(null);

  readonly puedeRegistrar = puedeEscribir(this.sesion, 'cita:leer');
  readonly puedeMarcarVisto = puedeEscribir(this.sesion, 'cita:leer');

  readonly nombreEstado = NOMBRE_ESTADO_PROFESIONAL;
  readonly tonoEstado = TONO_ESTADO_PROFESIONAL;
  readonly nombreEvento = NOMBRE_EVENTO_AVISO;
  readonly accionAviso = ACCION_AVISO_CLIENTE;

  /** Cambia la clave: la lista de ese filtro sale de la caché o se pide. */
  cambiarFiltro(elegido: string): void {
    const valor = elegido as FiltroConfirmacionProfesional;
    this.filtro.set(valor);
    this.proponiendo.set(null);
  }

  fecha(iso: string): string {
    return fechaHoraNegocio(iso);
  }

  /** Cuándo llegó la lista a la vista, para el aviso de refresco fallido. */
  fechaLista(): string {
    const fecha = this.lectura.actualizadoEn();
    return fecha ? fechaHoraNegocio(fecha.toISOString()) : '';
  }

  /** «Sin aviso automático: falta …» mientras espera; vacío si el canal está listo o ya respondió. */
  sinCanal(s: SolicitudProfesionalVista): string {
    return textoSinCanal(s.faltasCanal);
  }

  aceptaRespuesta(s: SolicitudProfesionalVista): boolean {
    return this.puedeRegistrar && ACEPTA_RESPUESTA.includes(s.estado);
  }

  motivoPropuesta(s: SolicitudProfesionalVista): string {
    if (!s.propuesta) return '';
    return s.propuesta.valida ? 'cabe en su agenda' : `no cabe: ${s.propuesta.motivo ? NOMBRE_MOTIVO_PROPUESTA[s.propuesta.motivo] : 'revisar'}`;
  }

  registrarConfirmacion(s: SolicitudProfesionalVista): void {
    this.enviar(s, this.servicio.confirmar(s.id), 'Confirmación del profesional registrada.');
  }

  registrarRechazo(s: SolicitudProfesionalVista): void {
    const datos: DatosConfirmar = {
      titulo: 'Registrar el rechazo del profesional',
      mensaje: 'La cita se libera y queda la siguiente disponibilidad como sugerencia. Al cliente no se le escribe: hay que avisarle.',
      detalle: `${s.clienteNombre} · ${this.fecha(s.citaInicio)} · ${s.profesionalNombre}`,
      textoConfirmar: 'Registrar rechazo',
      destructivo: true,
    };
    this.dialogo
      .open(ConfirmarDialogComponent, { data: datos })
      .afterClosed()
      .subscribe(si => {
        if (si) this.enviar(s, this.servicio.rechazar(s.id), 'Rechazo registrado. El cupo quedó libre.');
      });
  }

  abrirOtraHora(s: SolicitudProfesionalVista): void {
    this.proponiendo.set(s.id);
    this.horaPropuesta.set('');
  }

  cancelarOtraHora(): void {
    this.proponiendo.set(null);
  }

  escribirHora(evento: Event): void {
    this.horaPropuesta.set((evento.target as HTMLInputElement).value);
  }

  /** La hora del formulario es la del negocio (UTC−5 todo el año: el negocio no cambia de hora). */
  registrarOtraHora(s: SolicitudProfesionalVista): void {
    const valor = this.horaPropuesta();
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(valor)) {
      this.notificador.aviso('Indica la fecha y la hora que propone el profesional.');
      return;
    }
    this.enviar(s, this.servicio.proponer(s.id, `${valor}:00${desfaseNegocio(valor.slice(0, 10), valor.slice(11, 16))}`), 'Quedó registrada la hora que propone el profesional.');
  }

  /**
   * La acción del aviso del cliente. «Reagendar»: la cita en la Agenda, en su día, con su detalle abierto.
   * «Agendar de nuevo»: «Agendar cita» con el cliente puesta (la cita anterior ya no está en la agenda).
   */
  actuar(aviso: AvisoAgendaVista): void {
    if (aviso.evento === 'confirmo_cita_no_vigente' && aviso.clienteId) {
      void this.router.navigate(['/panel/agenda'], {
        queryParams: { cliente: aviso.clienteId, agendar: '1', ...(aviso.citaInicio ? { fecha: diaNegocio(aviso.citaInicio) } : {}) },
      });
      return;
    }
    if (aviso.citaId) {
      void this.router.navigate(['/panel/agenda'], {
        queryParams: { cita: aviso.citaId, ...(aviso.citaInicio ? { fecha: diaNegocio(aviso.citaInicio) } : {}) },
      });
    }
  }

  /** El aviso del cliente tiene a dónde ir: la cita, o el cliente para agendar de nuevo. */
  tieneAccion(aviso: AvisoAgendaVista): boolean {
    return this.puedeRegistrar && (aviso.evento === 'confirmo_cita_no_vigente' ? aviso.clienteId !== null : aviso.citaId !== null);
  }

  marcarVisto(aviso: AvisoAgendaVista): void {
    this.servicio.marcarVisto(aviso.id).subscribe({
      next: () => this.vistos.set(new Set([...this.vistos(), aviso.id])),
      error: (error: unknown) => this.notificador.error(error),
    });
  }

  private enviar(s: SolicitudProfesionalVista, peticion: ReturnType<ConfirmacionProfesionalService['confirmar']>, exito: string): void {
    if (this.enviando()) return;
    this.enviando.set(s.id);
    peticion.subscribe({
      next: (r: ResultadoRespuestaProfesional) => {
        this.enviando.set(null);
        this.proponiendo.set(null);
        if (r.propuesta && !r.propuesta.valida) {
          this.notificador.aviso(`Registrado, pero la hora propuesta no cabe: ${r.propuesta.motivo ? NOMBRE_MOTIVO_PROPUESTA[r.propuesta.motivo] : 'revisar'}.`);
        } else {
          this.notificador.exito(exito);
        }
        // Esta lista, la bandeja de arriba, los avisos de agenda y las citas de hoy del Dashboard.
        this.almacen.invalidar('confirmaciones', 'agenda', 'panel');
      },
      error: (error: unknown) => {
        this.enviando.set(null);
        this.notificador.error(error);
      },
    });
  }
}

/** El día del negocio (AAAA-MM-DD) de un instante ISO. */
function diaNegocio(iso: string): string {
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: ZONA });
}
