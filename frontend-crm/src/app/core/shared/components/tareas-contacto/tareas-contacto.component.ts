import { Component, Input, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import {
  TITULO_TAREA_MAX,
  TITULO_VOLVER_A_LLAMAR,
  type EstadoTareaContacto,
  type ResponsableTareaVista,
  type TareaContactoVista,
} from '@bizzgrowth-crm/contratos';
import type { SujetoGestion } from '../../services/interacciones.service';
import { confirmar } from '../confirmar-dialog/confirmar-dialog.component';
import { NotificadorService } from '../../services/notificador.service';
import { SesionService, puedeEscribir } from '../../services/sesion.service';
import { TareasContactoService } from '../../services/tareas-contacto.service';
import { fechaNegocio, fechaHoraNegocio, hoyNegocio, sumarDias } from '../../utilidades/formato';
import { EstadoVacioComponent } from '../estado-vacio/estado-vacio.component';
import { IconoComponent } from '../icono/icono.component';
import { SELECTOR_CRM } from '../selector';

/** Valor del selector de responsable para «sin responsable» (lo ve todo el equipo). */
export const SIN_RESPONSABLE = 'nadie';

/** «Hoy», «Mañana» o la fecha corta, con la hora si la tiene. */
export function cuandoTarea(fecha: string, hora: string | null, hoy: string): string {
  const dia = fecha === hoy ? 'Hoy' : fecha === sumarDias(hoy, 1) ? 'Mañana' : fechaNegocio(`${fecha}T17:00:00Z`);
  return hora ? `${dia}, ${hora}` : dia;
}

/**
 * Tareas con fecha de una persona (lead o cliente) en su ficha: «llamar el jueves», con responsable. Las pendientes
 * con «Hecha», «Mañana» (la pasa al día siguiente) y «Quitar»; debajo, las últimas cerradas. Si la persona no asistió a
 * varias citas, el aviso va arriba.
 *
 * Con el permiso del módulo de la persona (Leads o Clientes), como sus llamadas. Sin poder escribir (solo lectura),
 * se ven sin botones.
 */
@Component({
  selector: 'app-tareas-contacto',
  standalone: true,
  imports: [FormsModule, MatButtonModule, SELECTOR_CRM, EstadoVacioComponent, IconoComponent],
  templateUrl: './tareas-contacto.component.html',
  styleUrl: './tareas-contacto.component.scss',
})
export class TareasContactoComponent implements OnInit {
  private servicio = inject(TareasContactoService);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private dialogo = inject(MatDialog);

  @Input({ required: true }) sujeto!: SujetoGestion;
  @Input({ required: true }) personaId!: string;

  readonly tituloMaximo = TITULO_TAREA_MAX;
  readonly sinResponsable = SIN_RESPONSABLE;

  readonly tareas = signal<TareaContactoVista[]>([]);
  readonly noAsistio = signal(0);
  readonly reincide = signal(false);
  readonly cargando = signal(true);
  readonly fallo = signal(false);
  /** La tarea que se está cambiando (sin doble clic). */
  readonly cambiando = signal<string | null>(null);

  readonly abierto = signal(false);
  readonly guardando = signal(false);
  readonly responsables = signal<ResponsableTareaVista[]>([]);
  readonly error = signal<string | null>(null);
  titulo = '';
  fecha = '';
  hora = '';
  responsable = '';

  readonly hoy = signal(hoyNegocio());
  readonly pendientes = computed(() => this.tareas().filter(t => t.estado === 'pendiente'));
  readonly cerradas = computed(() => this.tareas().filter(t => t.estado !== 'pendiente'));

  private get permiso() {
    return this.sujeto === 'leads' ? ('lead:leer' as const) : ('cliente:leer' as const);
  }
  get puedeLeer(): boolean {
    return this.sesion.puede(this.permiso);
  }
  get puedeEscribir(): boolean {
    return puedeEscribir(this.sesion, this.permiso);
  }

  ngOnInit(): void {
    this.cargar();
  }

  cargar(): void {
    if (!this.puedeLeer) {
      this.cargando.set(false);
      return;
    }
    this.cargando.set(true);
    this.fallo.set(false);
    this.hoy.set(hoyNegocio());
    this.servicio.dePersona(this.sujeto, this.personaId).subscribe({
      next: datos => {
        this.tareas.set(datos.tareas);
        this.noAsistio.set(datos.noAsistio);
        this.reincide.set(datos.reincide);
        this.cargando.set(false);
      },
      error: () => {
        this.cargando.set(false);
        this.fallo.set(true);
      },
    });
  }

  abrir(): void {
    if (!this.puedeEscribir) return;
    this.titulo = TITULO_VOLVER_A_LLAMAR;
    this.fecha = sumarDias(hoyNegocio(), 1);
    this.hora = '';
    this.responsable = this.sesion.usuario()?.id ?? SIN_RESPONSABLE;
    this.error.set(null);
    this.abierto.set(true);
    if (this.responsables().length === 0) {
      this.servicio.responsables().subscribe({ next: lista => this.responsables.set(lista), error: () => this.responsables.set([]) });
    }
  }

  cerrar(): void {
    this.abierto.set(false);
    this.error.set(null);
  }

  /** Lo mínimo antes de enviar; el servidor valida lo demás (día pasado, responsable). */
  listo(): boolean {
    return this.titulo.trim().length > 0 && this.titulo.trim().length <= this.tituloMaximo && !!this.fecha && !this.guardando();
  }

  guardar(): void {
    if (!this.listo()) return;
    if (this.fecha < hoyNegocio()) {
      this.error.set('Elige hoy o un día que venga.');
      return;
    }
    this.guardando.set(true);
    this.error.set(null);
    this.servicio
      .crear(this.sujeto, this.personaId, {
        titulo: this.titulo.trim(),
        fecha: this.fecha,
        hora: this.hora || null,
        responsableId: this.responsableElegido(),
      })
      .subscribe({
        next: creada => {
          this.tareas.set([...this.pendientes(), creada].sort(ordenPendientes).concat(this.cerradas()));
          this.guardando.set(false);
          this.abierto.set(false);
          this.notificador.exito('Tarea guardada.');
        },
        error: (fallo: unknown) => {
          this.guardando.set(false);
          const detalle = (fallo as { detalles?: { mensaje?: string }[] } | null)?.detalles?.[0]?.mensaje;
          this.error.set(detalle ?? null);
          this.notificador.error(fallo, 'No pudimos guardar la tarea.');
        },
      });
  }

  /**
   * `null` sin responsable; el id si es de la lista del equipo. Quien no está en la lista (p. ej. un usuario de la
   * plataforma) no se envía como responsable: sin la lista, el servidor decide (quien la crea, si es del equipo).
   */
  private responsableElegido(): string | null | undefined {
    if (!this.responsable || this.responsable === SIN_RESPONSABLE) return null;
    if (this.responsables().length === 0) return undefined;
    return this.responsables().some(p => p.id === this.responsable) ? this.responsable : null;
  }

  /** «Quitar» pregunta antes (suave: se deshace con «Reabrir»); «Hecha» y «Reabrir» van directo. */
  marcar(tarea: TareaContactoVista, estado: EstadoTareaContacto): void {
    if (estado !== 'cancelada') {
      this.cambiar(tarea, { estado }, estado === 'hecha' ? 'Tarea hecha.' : 'Tarea pendiente otra vez.');
      return;
    }
    confirmar(this.dialogo, {
      titulo: 'Quitar la tarea',
      mensaje: 'Sale de las pendientes y queda en las cerradas, con quién la quitó. Si fue un error, la vuelves a abrir con «Reabrir».',
      detalle: tarea.titulo,
      textoConfirmar: 'Quitar',
    }).subscribe(si => {
      if (si) this.cambiar(tarea, { estado }, 'Tarea quitada.');
    });
  }

  /** La pasa al día siguiente de hoy (o de su fecha, si ya era para después). */
  posponer(tarea: TareaContactoVista): void {
    const base = tarea.fecha > this.hoy() ? tarea.fecha : this.hoy();
    this.cambiar(tarea, { fecha: sumarDias(base, 1) }, 'Tarea pasada al día siguiente.');
  }

  private cambiar(tarea: TareaContactoVista, cambio: { estado?: EstadoTareaContacto; fecha?: string }, aviso: string): void {
    if (!this.puedeEscribir || this.cambiando()) return;
    this.cambiando.set(tarea.id);
    this.servicio.cambiar(tarea, cambio).subscribe({
      next: nueva => {
        const resto = this.tareas().filter(t => t.id !== nueva.id);
        const pendientes = resto.filter(t => t.estado === 'pendiente');
        const cerradas = resto.filter(t => t.estado !== 'pendiente');
        this.tareas.set(
          nueva.estado === 'pendiente' ? [...pendientes, nueva].sort(ordenPendientes).concat(cerradas) : [...pendientes, nueva, ...cerradas],
        );
        this.cambiando.set(null);
        this.notificador.exito(aviso);
      },
      error: (fallo: unknown) => {
        this.cambiando.set(null);
        this.notificador.error(fallo, 'No pudimos cambiar la tarea.');
      },
    });
  }

  cuando(tarea: TareaContactoVista): string {
    return cuandoTarea(tarea.fecha, tarea.hora, this.hoy());
  }

  cierre(tarea: TareaContactoVista): string {
    const que = tarea.estado === 'hecha' ? 'Hecha' : 'Quitada';
    const quien = tarea.cerradaPorNombre ? ` por ${tarea.cerradaPorNombre}` : '';
    return tarea.cerradaEn ? `${que}${quien}, ${fechaHoraNegocio(tarea.cerradaEn)}` : que;
  }
}

function ordenPendientes(a: TareaContactoVista, b: TareaContactoVista): number {
  return a.fecha.localeCompare(b.fecha) || (a.hora ?? '99').localeCompare(b.hora ?? '99');
}
