import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { type Observable, concat, forkJoin } from 'rxjs';
import {
  EQUIPOS_PIPELINE,
  NOMBRE_EQUIPO_PIPELINE,
  TIPOS_PERSONA_PIPELINE,
  areaAdmiteTipo,
  type CandidatoEquipoVista,
  type EquipoPipeline,
  type EquipoVista,
} from '@bizzgrowth-crm/contratos';
import { AparecerDirective } from '../../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { AsesorasChatwootComponent } from './asesoras-chatwoot.component';
import { EquiposPipelineService } from './equipos.service';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

/** Texto de un campo de un formulario enviado; vacío si no está. */
function campo(datos: FormData, nombre: string): string {
  const valor = datos.get(nombre);
  return typeof valor === 'string' ? valor.trim() : '';
}

/** Los valores marcados de un grupo de casillas con el mismo nombre. */
function marcados(datos: FormData, nombre: string): string[] {
  return datos.getAll(nombre).filter((v): v is string => typeof v === 'string');
}

/**
 * Vista «Equipos» del Pipeline (`?vista=equipos`;; CIERRE
 *). Solo para quien tiene `pipeline:administrar`. Era la parte de
 * equipos de «Configuración del pipeline» (`/panel/equipos`, que ahora lleva
 * aquí).
 *
 * **Equipos**: crear (con su área), renombrar, desactivar y
 *   elegir sus personas. No se borran.
 * **Asesoras en Chatwoot**: `AsesorasChatwootComponent`.
 *
 * Qué equipos ven cada pipeline se elige en el modal de editar el pipeline
 * (menú «⋯» del tablero). Qué ve cada asesora lo decide SIEMPRE el servidor.
 *
 * Textos literales y no en `es.json`, como la página del pipeline.
 */
@Component({
  selector: 'app-equipos',
  standalone: true,
  imports: [SELECTOR_CRM, MatButtonModule, AparecerDirective, CargandoMarcaComponent, EstadoVacioComponent, IconoComponent, AsesorasChatwootComponent],
  templateUrl: './equipos.component.html',
  styleUrl: './configuracion.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EquiposComponent implements OnInit {
  private servicio = inject(EquiposPipelineService);
  private notificador = inject(NotificadorService);

  readonly areas = EQUIPOS_PIPELINE;
  readonly nombreArea = NOMBRE_EQUIPO_PIPELINE;

  readonly cargando = signal(true);
  readonly fallo = signal<string | null>(null);
  readonly equipos = signal<EquipoVista[]>([]);
  readonly candidatos = signal<CandidatoEquipoVista[]>([]);

  ngOnInit(): void {
    this.cargar();
  }

  cargar(): void {
    this.cargando.set(true);
    this.fallo.set(null);
    forkJoin({ equipos: this.servicio.equipos(), candidatos: this.servicio.candidatos() }).subscribe({
      next: datos => {
        this.equipos.set(datos.equipos);
        this.candidatos.set(datos.candidatos);
        this.cargando.set(false);
      },
      error: (error: unknown) => {
        this.fallo.set(this.textoError(error));
        this.cargando.set(false);
      },
    });
  }

  crearEquipo(evento: SubmitEvent): void {
    evento.preventDefault();
    const formulario = evento.target as HTMLFormElement;
    const datos = new FormData(formulario);
    const nombre = campo(datos, 'nombre');
    if (!nombre) return this.notificador.aviso('Escribe el nombre del equipo.');
    this.servicio.crearEquipo({ nombre, area: campo(datos, 'area') as EquipoPipeline }).subscribe({
      next: creado => {
        formulario.reset();
        this.equipos.update(lista => [...lista, creado].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')));
        this.notificador.exito(`Equipo «${creado.nombre}» creado. Elige sus personas.`);
      },
      error: (error: unknown) => this.notificador.error(error),
    });
  }

  /** El equipo que se está guardando (su «Guardar» queda deshabilitado mientras). */
  readonly guardando = signal<string | null>(null);

  /**
   * QA #10: un solo «Guardar» por equipo. Manda solo lo que cambió: el nombre y «Activo» (`editarEquipo`) y la
   * lista completa de personas (`fijarMiembros`), una tras otra; si no cambió nada, lo dice.
   */
  guardarEquipo(equipo: EquipoVista, evento: SubmitEvent): void {
    evento.preventDefault();
    const datos = new FormData(evento.target as HTMLFormElement);
    const nombre = campo(datos, 'nombre');
    if (!nombre) return this.notificador.aviso('Escribe el nombre del equipo.');
    const activo = datos.get('activo') !== null;
    const usuarios = marcados(datos, 'usuario');
    const cambianDatos = nombre !== equipo.nombre || activo !== equipo.activo;
    const ordenada = (lista: string[]) => [...lista].sort().join('|');
    const cambianPersonas = ordenada(usuarios) !== ordenada(equipo.miembros.map(m => m.usuarioId));
    if (!cambianDatos && !cambianPersonas) return this.notificador.aviso('No hay cambios que guardar.');

    const pasos: Observable<EquipoVista>[] = [];
    if (cambianDatos) pasos.push(this.servicio.editarEquipo(equipo.id, { nombre, activo }));
    if (cambianPersonas) pasos.push(this.servicio.fijarMiembros(equipo.id, usuarios));
    this.guardando.set(equipo.id);
    concat(...pasos).subscribe({
      next: vista => this.equipos.update(lista => lista.map(e => (e.id === vista.id ? vista : e))),
      error: (error: unknown) => {
        this.guardando.set(null);
        this.notificador.error(error);
      },
      complete: () => {
        this.guardando.set(null);
        this.notificador.exito('Equipo guardado.');
      },
    });
  }

  esMiembro(equipo: EquipoVista, usuarioId: string): boolean {
    return equipo.miembros.some(m => m.usuarioId === usuarioId);
  }

  tipoPersona(tipo: 'lead' | 'cliente'): string {
    return tipo === 'lead' ? 'Leads' : 'Clientes';
  }

  /**
   * Qué personas trabaja un área («leads», «clientes» o «leads y
   * clientes»), sacado de la regla de contratos en vez de
   * escribirlo a mano en la ayuda: si la regla cambia, la pantalla también.
   */
  queTrabaja(area: EquipoPipeline): string {
    return TIPOS_PERSONA_PIPELINE.filter(tipo => areaAdmiteTipo(area, tipo))
      .map(tipo => this.tipoPersona(tipo).toLowerCase())
      .join(' y ');
  }

  private textoError(error: unknown): string {
    if (esErrorApi(error) && error.estado === 403) return 'Tu usuario no tiene permiso para administrar los pipelines. Pídelo a administración.';
    return esErrorApi(error) ? error.mensaje : 'No pudimos cargar los equipos.';
  }
}
