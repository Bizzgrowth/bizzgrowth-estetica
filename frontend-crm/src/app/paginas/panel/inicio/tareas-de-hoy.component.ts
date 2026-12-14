import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { UMBRAL_REINCIDENCIA_NO_ASISTIO, type EstadoTareaContacto, type TareaContactoVista } from '@bizzgrowth-crm/contratos';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { cuandoTarea } from '../../../core/shared/components/tareas-contacto/tareas-contacto.component';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { TareasContactoService } from '../../../core/shared/services/tareas-contacto.service';
import { sumarDias } from '../../../core/shared/utilidades/formato';
import { BloqueTableroComponent } from './bloque-tablero.component';
import type { VistaBloque } from './estado-bloque';

/**
 * «Tareas y llamadas» de «Tu día», arriba del Inicio: las tareas pendientes vencidas y de hoy de los leads y clientes
 * que ve quien entra. La asesora ve las suyas y las que no tienen responsable; la coordinación puede ver las de todo
 * el equipo. Cada tarea abre la ficha de su persona y se marca «Hecha» o se pasa a mañana aquí mismo.
 *
 * Sale con el módulo Leads o el módulo Clientes (las de cada módulo, solo con su permiso), como su API.
 */
@Component({
  selector: 'app-tareas-de-hoy',
  standalone: true,
  imports: [NgTemplateOutlet, MatButtonModule, RouterLink, TranslateModule, EstadoVacioComponent, IconoComponent, BloqueTableroComponent],
  templateUrl: './tareas-de-hoy.component.html',
  styleUrl: './tareas-de-hoy.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TareasDeHoyComponent implements OnInit {
  private servicio = inject(TareasContactoService);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);

  readonly umbral = UMBRAL_REINCIDENCIA_NO_ASISTIO;
  readonly alcance = signal<'mias' | 'todas'>('mias');
  readonly puedeVerTodas = signal(false);
  readonly hoy = signal('');
  readonly vencidas = signal<TareaContactoVista[]>([]);
  readonly deHoy = signal<TareaContactoVista[]>([]);
  readonly cargando = signal(true);
  readonly cargado = signal(false);
  readonly fallo = signal<string | null>(null);
  readonly actualizadoEn = signal<Date | null>(null);
  readonly cambiando = signal<string | null>(null);

  /** Lo que el marco del bloque necesita: carga, error y reintento. */
  readonly estado: VistaBloque = {
    primeraCarga: computed(() => this.cargando() && !this.cargado()),
    tieneDatos: this.cargado.asReadonly(),
    error: this.fallo.asReadonly(),
    actualizadoEn: this.actualizadoEn.asReadonly(),
    recargar: () => this.cargar(),
  };

  readonly total = computed(() => this.vencidas().length + this.deHoy().length);
  readonly resumen = computed(() => {
    const v = this.vencidas().length;
    const h = this.deHoy().length;
    return `${h === 1 ? '1 para hoy' : `${h} para hoy`}${v > 0 ? ` · ${v === 1 ? '1 vencida' : `${v} vencidas`}` : ''}`;
  });

  ngOnInit(): void {
    this.cargar();
  }

  cargar(): void {
    this.cargando.set(true);
    this.servicio.paraHoy(this.alcance()).subscribe({
      next: vista => {
        this.hoy.set(vista.hoy);
        this.vencidas.set(vista.vencidas);
        this.deHoy.set(vista.deHoy);
        this.puedeVerTodas.set(vista.puedeVerTodas);
        this.alcance.set(vista.alcance);
        this.fallo.set(null);
        this.cargado.set(true);
        this.actualizadoEn.set(new Date());
        this.cargando.set(false);
      },
      error: () => {
        this.cargando.set(false);
        this.fallo.set('Revisa la conexión e inténtalo de nuevo.');
      },
    });
  }

  elegirAlcance(alcance: 'mias' | 'todas'): void {
    if (alcance === this.alcance()) return;
    this.alcance.set(alcance);
    this.cargar();
  }

  /** Las de un lead se cierran con Leads y las de un cliente con Clientes (sin solo lectura). */
  puedeCambiar(tarea: TareaContactoVista): boolean {
    return puedeEscribir(this.sesion, tarea.persona.tipo === 'lead' ? 'lead:leer' : 'cliente:leer');
  }

  ruta(tarea: TareaContactoVista): string {
    return tarea.persona.tipo === 'lead' ? '/panel/leads' : '/panel/clientes';
  }

  cuando(tarea: TareaContactoVista): string {
    return cuandoTarea(tarea.fecha, tarea.hora, this.hoy());
  }

  hecha(tarea: TareaContactoVista): void {
    this.cambiar(tarea, { estado: 'hecha' }, 'Tarea hecha.');
  }

  manana(tarea: TareaContactoVista): void {
    this.cambiar(tarea, { fecha: sumarDias(this.hoy(), 1) }, 'Tarea pasada a mañana.');
  }

  private cambiar(tarea: TareaContactoVista, cambio: { estado?: EstadoTareaContacto; fecha?: string }, aviso: string): void {
    if (!this.puedeCambiar(tarea) || this.cambiando()) return;
    this.cambiando.set(tarea.id);
    this.servicio.cambiar(tarea, cambio).subscribe({
      next: () => {
        // Hecha o pasada a mañana: sale de la lista de hoy.
        this.vencidas.update(lista => lista.filter(t => t.id !== tarea.id));
        this.deHoy.update(lista => lista.filter(t => t.id !== tarea.id));
        this.cambiando.set(null);
        this.notificador.exito(aviso);
      },
      error: (fallo: unknown) => {
        this.cambiando.set(null);
        this.notificador.error(fallo, 'No pudimos cambiar la tarea.');
      },
    });
  }
}
