import { CdkDrag, CdkDragHandle, CdkDropList, moveItemInArray, type CdkDragDrop } from '@angular/cdk/drag-drop';
import { ChangeDetectionStrategy, Component, Injector, afterNextRender, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatTooltipModule } from '@angular/material/tooltip';
import { RouterLink } from '@angular/router';
import { forkJoin, type Observable } from 'rxjs';
import {
  EQUIPOS_PIPELINE,
  NOMBRE_EQUIPO_PIPELINE,
  TIPOS_PERSONA_PIPELINE,
  areaAdmiteTipo,
  type CrearPipelineEntrada,
  type EditarPipelineEntrada,
  type EquipoPipeline,
  type EquipoVista,
  type PipelineVista,
  type ResultadoEtapa,
  type TipoPersonaPipeline,
} from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { esErrorApi, type ErrorApi } from '../../../core/shared/services/api.service';
import { EquiposPipelineService } from '../configuracion/equipos.service';
import { DisparadoresService } from '../configuracion/disparadores.service';
import { PipelineAsesorasService } from '../pipeline-asesoras.service';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

/**
 * Desde el tablero, a qué ir al abrir el modal de editar: a una
 * etapa (su nombre, resaltada), a confirmar el borrado de una etapa, o a la
 * fila de una etapa nueva. Sin `foco`, al nombre del pipeline.
 */
export type FocoModalPipeline = { etapa: string; borrar?: boolean } | 'agregar';

/** Lo que recibe el modal: el pipeline a editar, o `null` para crear uno. */
export interface DatosModalPipeline {
  pipeline: PipelineVista | null;
  foco?: FocoModalPipeline;
}

/**
 * Una etapa de la lista, en crear (borrador local) o en editar (la del
 * backend). `clave`: el id de la etapa al editar; al crear, uno local.
 */
export interface FilaEtapa {
  clave: string;
  nombre: string;
  color: string;
  provisional: boolean;
  /** si llegar aquí cierra el lead (`null`: no cierra). */
  resultado: ResultadoEtapa | null;
}

/** las opciones de «Al llegar aquí». El valor vacío es «no cierra». */
export const OPCIONES_RESULTADO: readonly { valor: ResultadoEtapa | ''; texto: string }[] = [
  { valor: '', texto: 'Sigue en curso' },
  { valor: 'ganado', texto: 'Cierra: venta lograda' },
  { valor: 'perdido', texto: 'Cierra: venta perdida' },
];

/** Del valor del desplegable al del contrato. */
export function resultadoDe(valor: string): ResultadoEtapa | null {
  return valor === 'ganado' || valor === 'perdido' ? valor : null;
}

/**
 * Quién ve el pipeline que se edita (se elige aquí; antes era
 * la sección «Quién ve cada pipeline» de la página aparte). `equipos`: todos
 * los equipos de la cuenta; `conAcceso`: los ids de los que lo ven.
 */
type AccesoModal = { estado: 'cargando' } | { estado: 'listo'; equipos: EquipoVista[]; conAcceso: string[] } | { estado: 'fallo' };

/**
 * Acciones al entrar en cada etapa del pipeline que se edita (de «Equipos y
 * acciones», `GET pipeline-asesoras/acciones`): al borrar una etapa se borran
 * con ella, y la confirmación lo dice. `ninguna`: aún no se pidieron.
 */
type AccionesModal =
  | { estado: 'ninguna' }
  | { estado: 'cargando' }
  | { estado: 'listo'; porEtapa: Readonly<Record<string, number>> }
  | { estado: 'fallo' };

/**
 * Tope de etapas por pipeline: el mismo de `backend/…/validar-pipeline.ts`
 * (`ETAPAS_MAX`, 20). Aquí solo esconde «Agrega una etapa»; el backend manda.
 */
const ETAPAS_MAX = 20;

/** Colores con los que nacen las etapas nuevas, por turno: así dos seguidas no salen iguales. */
const COLORES = ['#3b82f6', '#3fb9c9', '#9a6cf0', '#f0a93e', '#4fbf87', '#f26d8a'] as const;

function colorEnTurno(posicion: number): string {
  return COLORES[posicion % COLORES.length] ?? COLORES[0];
}

/**
 * el texto del backend (`exigirRn303`) cuando el área no admite el
 * tipo de persona, sin el código de la regla (no se muestran códigos
 * internos en pantalla); `null` si la combinación vale.
 */
export function avisoRn303(area: EquipoPipeline, tipo: TipoPersonaPipeline): string | null {
  if (areaAdmiteTipo(area, tipo)) return null;
  const trabaja = tipo === 'lead' ? 'clientes' : 'leads';
  const pipeline = tipo === 'lead' ? 'leads' : 'clientes';
  return `${NOMBRE_EQUIPO_PIPELINE[area]} trabaja ${trabaja}: no va con un pipeline de ${pipeline}.`;
}

/** Índice de la etapa a la que apunta un error 422 (`etapas[2].nombre` → 2); `null` si no apunta a una. */
function indiceEtapa(fallo: ErrorApi): number | null {
  for (const detalle of fallo.detalles) {
    const coincidencia = /^etapas\[(\d+)\]/.exec(detalle.campo);
    if (coincidencia) return Number(coincidencia[1]);
  }
  return null;
}

function valorDe(evento: Event): string {
  return (evento.target as HTMLInputElement).value;
}

/**
 * Crear o editar un pipeline de las asesoras en un modal.
 *
 * - **Crear**: nombre, descripción, equipo, tipo de persona y la lista de
 * etapas (nombre, color, «provisional»), que se agregan, se arrastran
 *   para ordenar y se quitan antes de guardar. Todo va en una sola llamada
 *   (`POST pipelines` con `etapas`); si una etapa falla, el backend no crea
 *   nada y el error se pinta junto a esa etapa.
 * - **Editar**: cada cambio se guarda al momento con su endpoint (`PATCH
 *   pipelines/:id`, `POST …/etapas`, `PATCH etapas/:id`, `PUT
 *   …/orden-etapas`, `DELETE etapas/:id`). El tipo de persona se ve pero no se
 *   edita (el backend lo prohíbe). Borrar una etapa con personas exige elegir
 *   a qué etapa pasan, como en el panel anterior. La confirmación dice cuántas
 *   acciones al entrar en la etapa se borran con ella; una etapa que usa el
 *   pipeline automático no se borra (409 del backend, junto a la etapa).
 *   Renombrar una etapa avisa de lo que aún la busca por su nombre (decisión 7
 * del plan de leads y pipeline), sin impedirlo.
 *
 * **Quién lo ve** (al editar): los equipos que ven el
 *   pipeline, con casillas y «Guardar quién lo ve» (`PUT pipelines/:id/equipos`).
 *   Sin equipos, lo ve todo el que puede leer el pipeline.
 * - **Desde el tablero** (`foco`): el menú de una columna abre el modal en su
 *   etapa (resaltada), en la confirmación de borrarla o en una etapa nueva.
 *
 * El modo editar solo lo abre quien tiene `pipeline:administrar` (la página
 * lo comprueba), el mismo permiso que piden las acciones de etapa.
 *
 * (contact center, leads; recepción y aplicaciones, clientes;
 * marketing, los dos): al crear se avisa y «Crear» se deshabilita; al editar,
 * los equipos que no admiten el tipo no se pueden elegir. El backend manda.
 *
 * Accesible: `MatDialog` cierra con Esc y deja el foco dentro; el arrastre
 * tiene alternativa de teclado (flechas subir y bajar de cada etapa).
 */
@Component({
  selector: 'app-modal-pipeline',
  standalone: true,
  imports: [SELECTOR_CRM, CdkDrag, CdkDragHandle, CdkDropList, MatButtonModule, MatDialogModule, MatTooltipModule, RouterLink, IconoComponent],
  templateUrl: './modal-pipeline.component.html',
  styleUrl: './modal-pipeline.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ModalPipelineComponent {
  private servicio = inject(PipelineAsesorasService);
  private equiposServicio = inject(EquiposPipelineService);
  private disparadoresServicio = inject(DisparadoresService);
  private referencia = inject<MatDialogRef<ModalPipelineComponent, PipelineVista>>(MatDialogRef);
  private injector = inject(Injector);
  readonly datos = inject<DatosModalPipeline>(MAT_DIALOG_DATA);

  readonly esEdicion = this.datos.pipeline !== null;
  readonly equipos = EQUIPOS_PIPELINE;
  readonly nombreEquipo = NOMBRE_EQUIPO_PIPELINE;
  readonly opcionesResultado = OPCIONES_RESULTADO;
  readonly tiposPersona = TIPOS_PERSONA_PIPELINE;
  readonly etapasMax = ETAPAS_MAX;

  /** Al editar: el pipeline tal como lo devolvió el backend la última vez. */
  readonly vista = signal<PipelineVista | null>(this.datos.pipeline);

  readonly nombre = signal(this.datos.pipeline?.nombre ?? '');
  readonly descripcion = signal(this.datos.pipeline?.descripcion ?? '');
  readonly equipo = signal<EquipoPipeline>(this.datos.pipeline?.equipo ?? 'contact_center');
  readonly tipo = signal<TipoPersonaPipeline>(this.datos.pipeline?.tipoPersona ?? 'lead');

  /** Al crear: las etapas que se van a crear, en su orden. Nace con una vacía. */
  private siguienteClave = 0;
  readonly borradores = signal<FilaEtapa[]>(this.esEdicion ? [] : [this.borradorNuevo(0)]);

  readonly guardando = signal(false);
  readonly errorGeneral = signal('');
  readonly errorNombre = signal('');
  /** Errores por etapa, por su `clave` (y `nueva` para la etapa que se está agregando al editar). */
  readonly erroresEtapa = signal<Readonly<Record<string, string>>>({});
  /** Lo que se anuncia al guardar en modo editar («Guardando…», «Cambios guardados.»). */
  readonly estado = signal('');

  /** Editar: agregando una etapa (fila nueva abierta). */
  readonly agregando = signal(false);
  /** Editar: la etapa cuyo borrado se está confirmando. */
  readonly borrando = signal<string | null>(null);
  /** Editar: personas por etapa (del tablero); `null` mientras no se sabe. */
  readonly personas = signal<Readonly<Record<string, number>> | null>(null);
  readonly acceso = signal<AccesoModal>({ estado: 'cargando' });
  /** Editar: acciones por etapa; se piden al abrir la confirmación de borrar. */
  readonly acciones = signal<AccionesModal>({ estado: 'ninguna' });
  /**
   * Las reglas «cuándo → entonces» que usan cada etapa, para avisar al borrarla: `borradas`, las que se borran con
   * ella (miran a quien está en ella, o su primera acción lleva a ella); `afectadas`, las que la nombran en otra parte
   * (dejan de hacer esa parte).
   */
  readonly reglasPorEtapa = signal<Readonly<Record<string, { borradas: number; afectadas: number }>> | null>(null);
  /** Editar: la etapa recién renombrada, para el aviso de lo que depende de su nombre. */
  readonly renombrada = signal<string | null>(null);
  /** Editar: la etapa desde cuya columna del tablero se abrió el modal (va resaltada). */
  readonly resaltada = signal<string | null>(null);
  /** Editar: guardando quién lo ve, y el error si no se pudo. */
  readonly guardandoAcceso = signal(false);
  readonly errorAcceso = signal('');

  readonly filas = computed<FilaEtapa[]>(() => {
    if (!this.esEdicion) return this.borradores();
    return (this.vista()?.etapas ?? []).map(e => ({ clave: e.id, nombre: e.nombre, color: e.color, provisional: e.provisional, resultado: e.resultado ?? null }));
  });

  readonly avisoTipo = computed(() => (this.esEdicion ? null : avisoRn303(this.equipo(), this.tipo())));

  /** Por qué «Crear» está deshabilitado; vacío si se puede crear. */
  readonly motivoSinCrear = computed(() => {
    if (this.nombre().trim() === '') return 'Escribe el nombre del pipeline.';
    const etapas = this.borradores();
    if (etapas.length === 0) return 'Agrega al menos una etapa.';
    if (etapas.some(e => e.nombre.trim() === '')) return 'Ponle nombre a cada etapa o quita las que sobran.';
    return this.avisoTipo() ?? '';
  });

  readonly puedeCrear = computed(() => !this.guardando() && this.motivoSinCrear() === '');

  constructor() {
    const pipeline = this.datos.pipeline;
    if (pipeline) {
      this.cargarPersonas(pipeline.id);
      this.cargarAcceso(pipeline.id);
      this.irAlFoco(this.datos.foco);
    }
  }

  /** Desde el menú de una columna del tablero: su etapa, borrarla o una nueva. */
  private irAlFoco(foco: FocoModalPipeline | undefined): void {
    if (!foco) return;
    if (foco === 'agregar') return this.agregar();
    const fila = this.filas().find(f => f.clave === foco.etapa);
    if (!fila) return;
    this.resaltada.set(fila.clave);
    if (foco.borrar) this.quitar(fila);
    else this.enfocar(`mp-etapa-${fila.clave}`);
  }

  //**** Datos del pipeline ****//

  escribirNombre(evento: Event): void {
    this.nombre.set(valorDe(evento));
    this.errorNombre.set('');
  }

  escribirDescripcion(evento: Event): void {
    this.descripcion.set(valorDe(evento));
  }

  /** Editar: el nombre se guarda al salir del campo o con Enter. */
  guardarNombre(): void {
    const actual = this.vista();
    if (!this.esEdicion || !actual) return;
    const nombre = this.nombre().trim();
    if (!nombre) return this.errorNombre.set('Escribe el nombre del pipeline.');
    if (nombre === actual.nombre) return;
    this.guardarPipeline({ nombre });
  }

  guardarDescripcion(): void {
    const actual = this.vista();
    if (!this.esEdicion || !actual) return;
    const descripcion = this.descripcion().trim() || null;
    if (descripcion === actual.descripcion) return;
    this.guardarPipeline({ descripcion });
  }

  elegirEquipo(valor: string): void {
    const equipo = valor as EquipoPipeline;
    this.equipo.set(equipo);
    const actual = this.vista();
    if (this.esEdicion && actual && equipo !== actual.equipo) this.guardarPipeline({ equipo });
  }

  elegirTipo(valor: string): void {
    this.tipo.set(valor as TipoPersonaPipeline);
  }

  /** Editar: el equipo solo puede ser uno que admita el tipo del pipeline. */
  admite(equipo: EquipoPipeline): boolean {
    return areaAdmiteTipo(equipo, this.tipo());
  }

  textoTipo(tipo: TipoPersonaPipeline): string {
    return tipo === 'lead' ? 'Leads' : 'Clientes';
  }

  private guardarPipeline(entrada: EditarPipelineEntrada): void {
    const actual = this.vista();
    if (!actual) return;
    this.errorGeneral.set('');
    this.errorNombre.set('');
    this.ejecutar(this.servicio.editarPipeline(actual.id, entrada), {
      alFallar: fallo => {
        if (esErrorApi(fallo) && fallo.detalles.some(d => d.campo === 'nombre')) this.errorNombre.set(fallo.mensaje);
        else this.errorGeneral.set(this.mensaje(fallo, 'No pudimos guardar el pipeline.'));
        // El equipo vuelve al que tiene guardado.
        if ('equipo' in entrada) this.equipo.set(actual.equipo);
      },
    });
  }

  //**** Quién lo ve ****//

  /** solo los equipos cuya área trabaja el tipo de persona del pipeline (el backend y la base lo exigen igual). */
  equiposPara(acceso: AccesoModal): EquipoVista[] {
    return acceso.estado === 'listo' ? acceso.equipos.filter(e => areaAdmiteTipo(e.area, this.tipo())) : [];
  }

  /** ¿Tiene equipos con acceso (guardados)? Sin ninguno, lo ve todo el que puede leer el pipeline. */
  hayAcceso(): boolean {
    const acceso = this.acceso();
    return acceso.estado === 'listo' && acceso.conAcceso.length > 0;
  }

  tieneAcceso(acceso: AccesoModal, equipoId: string): boolean {
    return acceso.estado === 'listo' && acceso.conAcceso.includes(equipoId);
  }

  /** Manda la lista completa de equipos marcados (`PUT pipelines/:id/equipos`); vacía, lo ve todo el que lee el pipeline. */
  guardarAcceso(evento: SubmitEvent): void {
    evento.preventDefault();
    const actual = this.vista();
    const acceso = this.acceso();
    if (!actual || acceso.estado !== 'listo' || this.guardandoAcceso()) return;
    const equipos = new FormData(evento.target as HTMLFormElement).getAll('equipo').filter((v): v is string => typeof v === 'string');
    this.guardandoAcceso.set(true);
    this.errorAcceso.set('');
    this.estado.set('Guardando…');
    this.equiposServicio.fijarAcceso(actual.id, equipos).subscribe({
      next: vista => {
        this.guardandoAcceso.set(false);
        this.acceso.set({ ...acceso, conAcceso: vista.equipos });
        this.estado.set(vista.equipos.length === 0 ? 'Lo ve todo el que puede leer el pipeline.' : 'Guardado quién lo ve.');
      },
      error: (fallo: unknown) => {
        this.guardandoAcceso.set(false);
        this.estado.set('');
        this.errorAcceso.set(this.mensaje(fallo, 'No pudimos guardar quién lo ve.'));
      },
    });
  }

  //**** Etapas: escribir ****//

  escribirEtapa(fila: FilaEtapa, evento: Event): void {
    this.limpiarErrorEtapa(fila.clave);
    if (!this.esEdicion) this.editarBorrador(fila.clave, { nombre: valorDe(evento) });
  }

  /** Editar: el nombre de una etapa se guarda al salir del campo o con Enter. */
  guardarNombreEtapa(fila: FilaEtapa, evento: Event): void {
    if (!this.esEdicion) return;
    const nombre = valorDe(evento).trim();
    if (!nombre) return this.ponerErrorEtapa(fila.clave, 'Escribe el nombre de la etapa.');
    if (nombre === fila.nombre) return;
    this.guardarEtapa(fila.clave, { nombre });
  }

  cambiarColor(fila: FilaEtapa, evento: Event): void {
    const color = valorDe(evento).toLowerCase();
    if (color === fila.color) return;
    if (this.esEdicion) this.guardarEtapa(fila.clave, { color });
    else this.editarBorrador(fila.clave, { color });
  }

  cambiarProvisional(fila: FilaEtapa, evento: Event): void {
    const provisional = (evento.target as HTMLInputElement).checked;
    if (this.esEdicion) this.guardarEtapa(fila.clave, { provisional });
    else this.editarBorrador(fila.clave, { provisional });
  }

  /** si la etapa cierra el lead. */
  cambiarResultado(fila: FilaEtapa, elegido: string): void {
    const resultado = resultadoDe(elegido);
    if (resultado === fila.resultado) return;
    if (this.esEdicion) this.guardarEtapa(fila.clave, { resultado });
    else this.editarBorrador(fila.clave, { resultado });
  }

  private guardarEtapa(etapaId: string, entrada: { nombre?: string; color?: string; provisional?: boolean; resultado?: ResultadoEtapa | null }): void {
    this.limpiarErrorEtapa(etapaId);
    this.ejecutar(this.servicio.editarEtapa(etapaId, entrada), {
      // Decisión 7: renombrar se guarda igual; solo se avisa de lo que busca la etapa por su nombre.
      alGuardar: () => {
        if (entrada.nombre !== undefined) this.renombrada.set(etapaId);
      },
      alFallar: fallo => this.ponerErrorEtapa(etapaId, this.mensaje(fallo, 'No pudimos guardar la etapa.')),
    });
  }

  //**** Etapas: agregar ****//

  /** Crear: una fila más al final. Editar: abre la fila de la etapa nueva. */
  agregar(): void {
    if (this.filas().length >= ETAPAS_MAX) return;
    if (this.esEdicion) {
      this.agregando.set(true);
      this.limpiarErrorEtapa('nueva');
      this.enfocar('mp-nueva-nombre');
      return;
    }
    const nueva = this.borradorNuevo(this.borradores().length);
    this.borradores.update(lista => [...lista, nueva]);
    this.enfocar(`mp-etapa-${nueva.clave}`);
  }

  /** Color para la siguiente etapa nueva, por turno. */
  colorNuevo(): string {
    return colorEnTurno(this.filas().length);
  }

  /** Editar: crea la etapa al final del pipeline (`POST pipelines/:id/etapas`). */
  agregarEtapa(evento: SubmitEvent): void {
    evento.preventDefault();
    const actual = this.vista();
    if (!actual) return;
    const datos = new FormData(evento.target as HTMLFormElement);
    const nombre = String(datos.get('nombre') ?? '').trim();
    if (!nombre) return this.ponerErrorEtapa('nueva', 'Escribe el nombre de la etapa.');
    this.limpiarErrorEtapa('nueva');
    this.ejecutar(
      this.servicio.crearEtapa(actual.id, {
        nombre,
        color: String(datos.get('color') ?? COLORES[0]).toLowerCase(),
        provisional: datos.get('provisional') !== null,
        resultado: resultadoDe(String(datos.get('resultado') ?? '')),
      }),
      {
        alGuardar: () => {
          this.agregando.set(false);
          this.enfocar('mp-agregar');
        },
        alFallar: fallo => this.ponerErrorEtapa('nueva', this.mensaje(fallo, 'No pudimos agregar la etapa.')),
      },
    );
  }

  cancelarAgregar(): void {
    this.agregando.set(false);
    this.limpiarErrorEtapa('nueva');
    this.enfocar('mp-agregar');
  }

  //**** Etapas: ordenar ****//

  soltar(evento: CdkDragDrop<unknown>): void {
    if (evento.previousIndex === evento.currentIndex) return;
    this.reordenar(evento.previousIndex, evento.currentIndex);
  }

  /** Alternativa de teclado al arrastre: sube (`-1`) o baja (`+1`) una etapa un puesto. */
  mover(indice: number, paso: -1 | 1): void {
    const destino = indice + paso;
    const filas = this.filas();
    if (destino < 0 || destino >= filas.length) return;
    const clave = filas[indice]?.clave;
    this.reordenar(indice, destino);
    // Si el botón pulsado queda deshabilitado (primera o última), el foco pasa a la otra flecha.
    if (clave && (destino === 0 || destino === filas.length - 1)) {
      this.enfocar(`mp-${destino === 0 ? 'bajar' : 'subir'}-${clave}`);
    }
  }

  private reordenar(desde: number, hasta: number): void {
    if (!this.esEdicion) {
      this.borradores.update(lista => {
        const copia = [...lista];
        moveItemInArray(copia, desde, hasta);
        return copia;
      });
      return;
    }
    const antes = this.vista();
    if (!antes || this.guardando()) return;
    const etapas = [...antes.etapas];
    moveItemInArray(etapas, desde, hasta);
    // Se ve el orden nuevo al soltar; si el backend lo rechaza, vuelve el de antes.
    this.vista.set({ ...antes, etapas });
    this.errorGeneral.set('');
    this.ejecutar(
      this.servicio.ordenarEtapas(
        antes.id,
        etapas.map(e => e.id),
      ),
      {
        alFallar: fallo => {
          this.vista.set(antes);
          this.errorGeneral.set(this.mensaje(fallo, 'No pudimos guardar el orden.'));
        },
      },
    );
  }

  //**** Etapas: quitar y borrar ****//

  /** Crear: la quita de la lista. Editar: pide confirmar (y destino si tiene personas). */
  quitar(fila: FilaEtapa): void {
    if (this.esEdicion) {
      this.borrando.set(fila.clave);
      this.limpiarErrorEtapa(fila.clave);
      const actual = this.vista();
      if (actual) this.cargarAcciones(actual.id);
      this.enfocar(`mp-confirmar-${fila.clave}`);
      return;
    }
    this.borradores.update(lista => lista.filter(e => e.clave !== fila.clave));
    this.limpiarErrorEtapa(fila.clave);
    this.enfocar('mp-agregar');
  }

  cancelarBorrar(fila: FilaEtapa): void {
    this.borrando.set(null);
    this.enfocar(`mp-quitar-${fila.clave}`);
  }

  /** Personas en la etapa; `null` si no se pudo saber (entonces el destino es opcional y decide el backend). */
  personasEn(clave: string): number | null {
    return this.personas()?.[clave] ?? null;
  }

  otrasEtapas(clave: string): FilaEtapa[] {
    return this.filas().filter(f => f.clave !== clave);
  }

  /** Acciones al entrar en la etapa, que se borran con ella; `null` mientras no se sabe. */
  reglasEn(clave: string): { borradas: number; afectadas: number } {
    return this.reglasPorEtapa()?.[clave] ?? { borradas: 0, afectadas: 0 };
  }

  accionesEn(clave: string): number | null {
    const acciones = this.acciones();
    return acciones.estado === 'listo' ? (acciones.porEtapa[clave] ?? 0) : null;
  }

  /**
   * Borra la etapa (`DELETE etapas/:id?destino=`). Con personas exige elegir
   * a qué etapa pasan (el backend también: 422). Nunca se pierde a nadie.
   * Si la usa el pipeline automático, el backend responde 409: se cierra la
   * confirmación y su mensaje queda junto a la etapa.
   */
  confirmarBorrar(fila: FilaEtapa, evento: SubmitEvent): void {
    evento.preventDefault();
    const datos = new FormData(evento.target as HTMLFormElement);
    const destino = String(datos.get('destino') ?? '') || null;
    const personas = this.personasEn(fila.clave) ?? 0;
    if (personas > 0 && !destino) {
      return this.ponerErrorEtapa(
        fila.clave,
        `«${fila.nombre}» tiene ${personas} ${personas === 1 ? 'persona' : 'personas'}: elige a qué etapa pasan.`,
      );
    }
    const actual = this.vista();
    this.ejecutar(this.servicio.borrarEtapa(fila.clave, destino), {
      alGuardar: () => {
        this.borrando.set(null);
        if (this.renombrada() === fila.clave) this.renombrada.set(null);
        if (actual) this.cargarPersonas(actual.id);
        this.enfocar('mp-agregar');
      },
      alFallar: fallo => {
        this.ponerErrorEtapa(fila.clave, this.mensaje(fallo, 'No pudimos borrar la etapa.'));
        // 409: no se puede borrar (la usa el pipeline automático); confirmar otra vez no cambia nada.
        if (esErrorApi(fallo) && fallo.estado === 409) {
          this.borrando.set(null);
          this.enfocar(`mp-quitar-${fila.clave}`);
        }
      },
    });
  }

  //**** Crear y cerrar ****//

  /** Una sola llamada con el pipeline y todas sus etapas, en el orden de la lista. */
  crear(): void {
    if (this.esEdicion || !this.puedeCrear()) return;
    const borradores = this.borradores();
    const entrada: CrearPipelineEntrada = {
      nombre: this.nombre().trim(),
      descripcion: this.descripcion().trim() || null,
      equipo: this.equipo(),
      tipoPersona: this.tipo(),
      etapas: borradores.map(e => ({ nombre: e.nombre.trim(), color: e.color, provisional: e.provisional, resultado: e.resultado })),
    };
    this.guardando.set(true);
    this.errorGeneral.set('');
    this.errorNombre.set('');
    this.erroresEtapa.set({});
    this.servicio.crearPipeline(entrada).subscribe({
      next: creado => {
        this.guardando.set(false);
        this.referencia.close(creado);
      },
      error: (fallo: unknown) => {
        this.guardando.set(false);
        if (!esErrorApi(fallo)) return this.errorGeneral.set('No pudimos crear el pipeline.');
        const indice = indiceEtapa(fallo);
        const clave = indice === null ? undefined : borradores[indice]?.clave;
        if (clave !== undefined) return this.ponerErrorEtapa(clave, fallo.mensaje);
        if (fallo.detalles.some(d => d.campo === 'nombre')) return this.errorNombre.set(fallo.mensaje);
        this.errorGeneral.set(fallo.mensaje);
      },
    });
  }

  /** Al editar devuelve el pipeline como quedó; al crear sin crear, nada. */
  cerrar(): void {
    this.referencia.close(this.esEdicion ? (this.vista() ?? undefined) : undefined);
  }

  //**** Apoyo ****//

  /**
   * Editar: una petición que devuelve el pipeline. Mientras va, se bloquean
   * el arrastre y las flechas; al volver, se pinta lo que dijo el backend.
   */
  private ejecutar(
    peticion: Observable<PipelineVista>,
    { alGuardar, alFallar }: { alGuardar?: (vista: PipelineVista) => void; alFallar: (fallo: unknown) => void },
  ): void {
    this.guardando.set(true);
    this.estado.set('Guardando…');
    peticion.subscribe({
      next: vista => {
        this.vista.set(vista);
        this.nombre.set(vista.nombre);
        this.descripcion.set(vista.descripcion ?? '');
        this.equipo.set(vista.equipo);
        this.guardando.set(false);
        this.estado.set('Cambios guardados.');
        alGuardar?.(vista);
      },
      error: (fallo: unknown) => {
        this.guardando.set(false);
        this.estado.set('');
        alFallar(fallo);
      },
    });
  }

  /** Etapa vacía para la lista de crear; `posicion` elige su color. */
  private borradorNuevo(posicion: number): FilaEtapa {
    return { clave: `nueva-${this.siguienteClave++}`, nombre: '', color: colorEnTurno(posicion), provisional: false, resultado: null };
  }

  private editarBorrador(clave: string, cambio: Partial<Omit<FilaEtapa, 'clave'>>): void {
    this.borradores.update(lista => lista.map(e => (e.clave === clave ? { ...e, ...cambio } : e)));
  }

  private ponerErrorEtapa(clave: string, mensaje: string): void {
    this.erroresEtapa.update(actual => ({ ...actual, [clave]: mensaje }));
  }

  private limpiarErrorEtapa(clave: string): void {
    if (!(clave in this.erroresEtapa())) return;
    this.erroresEtapa.update(actual => {
      const resto = { ...actual };
      delete resto[clave];
      return resto;
    });
  }

  private mensaje(fallo: unknown, respaldo: string): string {
    return esErrorApi(fallo) ? fallo.mensaje : respaldo;
  }

  /** Personas por etapa, para pedir destino al borrar (el tablero ya las cuenta; basta una tarjeta por columna). */
  private cargarPersonas(pipelineId: string): void {
    this.servicio.tablero(pipelineId, 1).subscribe({
      next: tablero => this.personas.set(Object.fromEntries(tablero.columnas.map(c => [c.etapa.id, c.total]))),
      error: () => this.personas.set(null),
    });
  }

  /** Disparadores (acciones al entrar) por etapa del pipeline, contados por etapa. */
  private cargarAcciones(pipelineId: string): void {
    this.acciones.set({ estado: 'cargando' });
    this.equiposServicio.acciones(pipelineId).subscribe({
      next: lista => {
        const porEtapa: Record<string, number> = {};
        for (const accion of lista) porEtapa[accion.etapaId] = (porEtapa[accion.etapaId] ?? 0) + 1;
        this.acciones.set({ estado: 'listo', porEtapa });
      },
      error: () => this.acciones.set({ estado: 'fallo' }),
    });
    this.disparadoresServicio.listar().subscribe({
      next: reglas => {
        const porEtapa: Record<string, { borradas: number; afectadas: number }> = {};
        const sumar = (etapaId: string, clave: 'borradas' | 'afectadas') => {
          porEtapa[etapaId] ??= { borradas: 0, afectadas: 0 };
          porEtapa[etapaId][clave] += 1;
        };
        for (const r of reglas) {
          const borran = new Set([r.etapaCondicionId, r.acciones[0]?.tipo === 'mover_etapa' ? r.acciones[0].etapaId : null].filter((e): e is string => !!e));
          for (const e of borran) sumar(e, 'borradas');
          const nombran = new Set(
            [...r.acciones, ...r.accionesSiNo].map(a => a.etapaId).concat(r.condiciones.map(c => c.etapaId)).filter((e): e is string => !!e && !borran.has(e)),
          );
          for (const e of nombran) sumar(e, 'afectadas');
        }
        this.reglasPorEtapa.set(porEtapa);
      },
      error: () => this.reglasPorEtapa.set(null),
    });
  }

  /** Qué equipos lo ven y cuáles se pueden elegir (los equipos se crean en la vista «Equipos» del Pipeline). */
  private cargarAcceso(pipelineId: string): void {
    forkJoin({ acceso: this.equiposServicio.acceso(), equipos: this.equiposServicio.equipos() }).subscribe({
      next: ({ acceso, equipos }) => {
        const conAcceso = acceso.find(a => a.pipelineId === pipelineId)?.equipos ?? [];
        this.acceso.set({ estado: 'listo', equipos, conAcceso });
      },
      error: () => this.acceso.set({ estado: 'fallo' }),
    });
  }

  /** Lleva el foco a un control cuando ya está pintado (fila nueva, confirmación, flecha). */
  private enfocar(id: string): void {
    afterNextRender(() => document.getElementById(id)?.focus(), { injector: this.injector });
  }
}
