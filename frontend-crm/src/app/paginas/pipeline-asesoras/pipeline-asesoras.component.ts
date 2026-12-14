import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, OnInit, afterRenderEffect, computed, inject, signal, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatMenuModule } from '@angular/material/menu';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ActivatedRoute, RouterLink } from '@angular/router';
import {
  NOMBRE_EQUIPO_PIPELINE,
  PERMISO_PIPELINE,
  TARJETAS_POR_COLUMNA_PANEL,
  type AccionEtapaVista,
  type DisparadorVista,
  type EtapaPipelineVista,
  type PipelineVista,
  type ResultadoEtapa,
  type TableroPipeline,
  type TarjetaPipeline,
  type TipoPersonaPipeline,
} from '@bizzgrowth-crm/contratos';
import { BadgeEstadoComponent, type TonoBadge } from '../../core/shared/components/badge-estado/badge-estado.component';
import { CabeceraPaginaComponent } from '../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { CargandoMarcaComponent } from '../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent, type NombreIcono } from '../../core/shared/components/icono/icono.component';
import { LineasWhatsappComponent } from '../../core/shared/components/lineas-whatsapp/lineas-whatsapp.component';
import { esErrorApi } from '../../core/shared/services/api.service';
import { NotificadorService } from '../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../core/shared/services/sesion.service';
import { AutomatizacionesComponent } from './configuracion/automatizaciones.component';
import { EquiposComponent } from './configuracion/equipos.component';
import { EquiposPipelineService } from './configuracion/equipos.service';
import { DisparadoresService } from './configuracion/disparadores.service';
import { reglaLlevaA, reglaMiraEtapa } from './frase-regla';
import { GestionPipelinesService } from './gestion-pipelines.service';
import type { FocoModalPipeline } from './modal-pipeline/modal-pipeline.component';
import { PipelineAsesorasService } from './pipeline-asesoras.service';
import { SELECTOR_CRM } from '../../core/shared/components/selector';

const ETIQUETA_TEMPERATURA: Record<string, string> = { frio: 'Frío', tibio: 'Tibio', caliente: 'Caliente' };
const TONO_TEMPERATURA: Record<string, TonoBadge> = { frio: 'info', tibio: 'aviso', caliente: 'error' };
const TEXTO_RESULTADO: Record<ResultadoEtapa, string> = { ganado: 'Cierra: venta lograda', perdido: 'Cierra: venta perdida' };

/**
 * Las vistas del Pipeline, por `?vista=`. «Equipos» y
 * «Automatizaciones» eran la página aparte «Configuración del pipeline»
 * (`/panel/equipos`, que ahora lleva aquí) y solo las ve quien la configura.
 */
export const VISTAS_PIPELINE = [
  { valor: 'tablero', texto: 'Tablero', icono: 'pipeline' },
  { valor: 'equipos', texto: 'Equipos', icono: 'usuarios' },
  { valor: 'automatizaciones', texto: 'Automatizaciones', icono: 'escalar' },
] as const satisfies readonly { valor: string; texto: string; icono: NombreIcono }[];
export type VistaPipeline = (typeof VISTAS_PIPELINE)[number]['valor'];

/**
 * «Pipeline»: un solo módulo para ver, mover y configurar (pedido del
 * responsable: «no veo la razón de irme a otro módulo
 * para crear un pipeline»). La ruta no cambia: la usan Chatwoot y
 * `public/chatwoot/pipeline.js`..
 *
 * - **Tablero** (todos con `pipeline:leer`): arriba, el selector del pipeline
 *   con su equipo, tipo de persona, número de etapas y si el equipo lo ve.
 *   Debajo, una columna por etapa con sus personas (nombre, temperatura si es
 *   lead, días en la etapa). Mover es elegir la etapa en «Mover a» y pulsar
 *   «Mover» (teclado y lector de pantalla, sin arrastrar); «Mover a» ofrece
 *   también los otros pipelines activos del mismo tipo (v-07: una persona en
 * un solo pipeline). Un rol de solo lectura no mueve.
 * - **Configurar** (`pipeline:administrar` y que pueda escribir): «Nuevo
 *   pipeline»; el menú «⋯» del pipeline (editar nombre, descripción, equipo,
 * quién lo ve y sus etapas; ocultar o mostrar; eliminar con); el menú
 *   de cada columna (editar la etapa, sus disparadores, moverla a la izquierda
 *   o a la derecha, borrarla con destino para sus personas) y «Agregar
 *   etapa» al final. Todo con los diálogos de siempre
 *   (`GestionPipelinesService`) y los mismos endpoints; el servidor exige el
 *   permiso igual.
 * - **Equipos** y **Automatizaciones** (`?vista=`, mismo permiso):
 *   `EquiposComponent` y `AutomatizacionesComponent`.
 *
 * Los textos van literales y no en `es.json`, que editan varios frentes.
 */
@Component({
  selector: 'app-pipeline-asesoras',
  standalone: true,
  imports: [SELECTOR_CRM,
    MatButtonModule,
    MatMenuModule,
    MatTooltipModule,
    AutomatizacionesComponent,
    BadgeEstadoComponent,
    CabeceraPaginaComponent,
    CargandoMarcaComponent,
    EquiposComponent,
    EstadoVacioComponent,
    IconoComponent,
    LineasWhatsappComponent,
    RouterLink,
  ],
  templateUrl: './pipeline-asesoras.component.html',
  styleUrl: './pipeline-asesoras.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PipelineAsesorasComponent implements OnInit {
  private servicio = inject(PipelineAsesorasService);
  private equiposServicio = inject(EquiposPipelineService);
  private gestion = inject(GestionPipelinesService);
  private disparadoresServicio = inject(DisparadoresService);
  private notificador = inject(NotificadorService);
  private ruta = inject(ActivatedRoute);
  private sesion = inject(SesionService);
  /** Mover escribe: un rol de solo lectura ve el tablero sin «Mover a…»; la API ya lo rechazaba con 403. */
  readonly puedeMover = puedeEscribir(this.sesion, PERMISO_PIPELINE.leer);
  /** Crear, editar, ocultar y eliminar pipelines, etapas y disparadores; y las vistas «Equipos» y «Automatizaciones». */
  readonly puedeConfigurar = puedeEscribir(this.sesion, PERMISO_PIPELINE.administrar);

  readonly nombreEquipo = NOMBRE_EQUIPO_PIPELINE;
  readonly vistas = VISTAS_PIPELINE;

  private readonly consulta = toSignal(this.ruta.queryParamMap, { initialValue: this.ruta.snapshot.queryParamMap });
  /** La vista de `?vista=`; si no existe o la sesión no configura, el tablero. */
  readonly vista = computed<VistaPipeline>(() => {
    if (!this.puedeConfigurar) return 'tablero';
    const pedida = this.consulta().get('vista');
    return this.vistas.find(v => v.valor === pedida)?.valor ?? 'tablero';
  });

  readonly pipelines = signal<PipelineVista[]>([]);
  readonly seleccionado = signal<string | null>(null);
  readonly tablero = signal<TableroPipeline | null>(null);

  /** El tablero no cabe a lo ancho: se enseña el botón para recorrerlo («Más etapas», o «Volver al inicio» al final). */
  readonly hayMasEtapas = signal(false);
  /** Ya se ve la última columna. */
  readonly alFinalDelTablero = signal(false);
  private readonly tableroEl = viewChild<ElementRef<HTMLElement>>('tableroEl');
  private observador: ResizeObserver | null = null;
  private observado: HTMLElement | null = null;

  constructor() {
    // Tras cada pintado del tablero (y al cambiar su ancho), se mide si quedan etapas a la derecha.
    afterRenderEffect(() => {
      this.tablero();
      const el = this.tableroEl()?.nativeElement;
      if (!el) return;
      this.medirTablero();
      if (typeof ResizeObserver === 'undefined' || this.observado === el) return;
      this.observador?.disconnect();
      this.observador = new ResizeObserver(() => this.medirTablero());
      this.observador.observe(el);
      this.observado = el;
    });
    inject(DestroyRef).onDestroy(() => this.observador?.disconnect());
  }

  /** ¿El tablero no cabe a lo ancho, y ya se ve la última columna? El botón no aparece y desaparece: no mueve el tablero. */
  medirTablero(): void {
    const el = this.tableroEl()?.nativeElement;
    this.hayMasEtapas.set(!!el && el.scrollWidth - el.clientWidth > 4);
    this.alFinalDelTablero.set(!!el && el.scrollWidth - el.clientWidth - el.scrollLeft <= 4);
  }

  /** «Más etapas»: desplaza el tablero casi una pantalla a la derecha; al final, vuelve al inicio. */
  desplazarTablero(): void {
    const el = this.tableroEl()?.nativeElement;
    if (!el) return;
    if (this.alFinalDelTablero()) el.scrollTo?.({ left: 0, behavior: 'smooth' });
    else el.scrollBy?.({ left: el.clientWidth * 0.8, behavior: 'smooth' });
  }
  readonly cargando = signal(true);
  readonly fallo = signal<string | null>(null);
  /** Persona que se está moviendo (bloquea su botón mientras tanto). */
  readonly moviendo = signal<string | null>(null);
  /** Etapa elegida en «Mover a», por persona. */
  readonly destinos = signal<Readonly<Record<string, string>>>({});
  /** Configurar: los disparadores del pipeline del tablero (para contarlos por columna). */
  readonly acciones = signal<AccionEtapaVista[]>([]);
  /** Configurar: las reglas «cuándo → entonces» (para contar las de cada etapa). */
  readonly reglas = signal<DisparadorVista[]>([]);
  /** Configurar: por qué no se pudo ocultar o mostrar (p. ej. 409 del pipeline automático); queda a la vista. */
  readonly aviso = signal<string | null>(null);
  /** Configurar: guardando el orden de las etapas (bloquea mover otra). */
  readonly ordenando = signal(false);
  /** la etapa cuyo «Ver más» está cargando. */
  readonly cargandoMas = signal<string | null>(null);
  /**
   * «Línea»: solo quien escribió por esa línea de WhatsApp (id de la bandeja; vacío, todas). Lo filtra el
   * servidor, con los totales de cada columna: una línea con pocas personas no queda detrás de las 20 más antiguas.
   */
  readonly filtroLinea = signal<string>('');
  /** Las líneas que lee el CRM (las manda el tablero). */
  readonly lineas = computed(() => this.tablero()?.lineas ?? []);

  readonly pipelineActual = computed(() => this.pipelines().find(p => p.id === this.seleccionado()) ?? null);

  ngOnInit(): void {
    this.cargar(this.ruta.snapshot.queryParamMap.get('pipeline'));
  }

  /** Lista los pipelines y abre el pedido (por `?pipeline=`), el que estaba o el primero activo. */
  cargar(preferido: string | null = this.seleccionado()): void {
    this.cargando.set(true);
    this.fallo.set(null);
    this.servicio.listar().subscribe({
      next: lista => {
        this.pipelines.set(lista);
        const elegido = lista.find(p => p.id === preferido) ?? lista.find(p => p.activo) ?? lista[0] ?? null;
        this.seleccionado.set(elegido?.id ?? null);
        if (elegido) this.cargarTablero();
        else {
          this.tablero.set(null);
          this.acciones.set([]);
          this.cargando.set(false);
        }
      },
      error: (error: unknown) => {
        this.fallo.set(this.textoError(error, 'No pudimos cargar los pipelines.'));
        this.cargando.set(false);
      },
    });
  }

  /** «Línea»: vuelve a pedir el tablero con ese filtro (y «Ver más» lo respeta). */
  elegirLinea(linea: string): void {
    if ((linea ?? '') === this.filtroLinea()) return;
    this.filtroLinea.set(linea ?? '');
    this.destinos.set({});
    this.cargarTablero();
  }

  /** El selector de arriba: muestra en el tablero el pipeline elegido. */
  elegirPipeline(elegido: string): void {
    this.verEnTablero(elegido);
  }

  verEnTablero(pipelineId: string): void {
    if (!pipelineId || pipelineId === this.seleccionado()) return;
    this.seleccionado.set(pipelineId);
    this.destinos.set({});
    this.aviso.set(null);
    this.cargarTablero();
  }

  cargarTablero(): void {
    const id = this.seleccionado();
    if (!id) return;
    this.cargando.set(true);
    this.fallo.set(null);
    // 20 por columna (antes 50: 600 tarjetas con su selector en un pipeline de 12 etapas); el resto, «Ver más».
    const linea = this.filtroLinea();
    const pedido = linea ? this.servicio.tablero(id, TARJETAS_POR_COLUMNA_PANEL, linea) : this.servicio.tablero(id, TARJETAS_POR_COLUMNA_PANEL);
    pedido.subscribe({
      next: tablero => {
        this.tablero.set(tablero);
        this.cargando.set(false);
      },
      error: (error: unknown) => {
        this.fallo.set(this.textoError(error, 'No pudimos cargar el tablero.'));
        this.cargando.set(false);
      },
    });
    this.cargarAcciones(id);
  }

  /** Solo quien configura: cuántos disparadores tiene cada etapa. Si no se pueden leer, las columnas no los cuentan. */
  private cargarAcciones(pipelineId: string): void {
    if (!this.puedeConfigurar) return;
    this.equiposServicio.acciones(pipelineId).subscribe({
      next: lista => this.acciones.set(lista),
      error: () => this.acciones.set([]),
    });
    this.disparadoresServicio.listar().subscribe({
      next: lista => this.reglas.set(lista),
      error: () => this.reglas.set([]),
    });
  }

  /**
   * «Ver más» de una columna: las siguientes {@link TARJETAS_POR_COLUMNA_PANEL} de la etapa, al final de la
   * columna. Si alguien se movió entretanto, la que ya está no se repite.
   */
  verMas(etapaId: string): void {
    const tablero = this.tablero();
    const columna = tablero?.columnas.find(c => c.etapa.id === etapaId);
    if (!tablero || !columna || this.cargandoMas()) return;
    this.cargandoMas.set(etapaId);
    const linea = this.filtroLinea();
    const pedido = linea
      ? this.servicio.columna(tablero.pipeline.id, etapaId, columna.personas.length, TARJETAS_POR_COLUMNA_PANEL, linea)
      : this.servicio.columna(tablero.pipeline.id, etapaId, columna.personas.length, TARJETAS_POR_COLUMNA_PANEL);
    pedido.subscribe({
      next: pagina => {
        this.cargandoMas.set(null);
        this.tablero.update(actual => {
          if (actual?.pipeline.id !== tablero.pipeline.id) return actual;
          return {
            ...actual,
            columnas: actual.columnas.map(c => {
              if (c.etapa.id !== etapaId) return c;
              const vistas = new Set(c.personas.map(p => p.id));
              return { ...c, total: pagina.total, personas: [...c.personas, ...pagina.personas.filter(p => !vistas.has(p.id))] };
            }),
          };
        });
      },
      error: (error: unknown) => {
        this.cargandoMas.set(null);
        this.notificador.error(error, 'No pudimos traer más personas de esta etapa.');
      },
    });
  }

  //**** Configurar (pipeline:administrar) ****//

  nuevoPipeline(): void {
    this.gestion.crear().subscribe(creado => this.cargar(creado.id));
  }

  editarPipeline(foco?: FocoModalPipeline): void {
    const pipeline = this.pipelineActual();
    if (!pipeline) return;
    this.gestion.editar(pipeline, foco).subscribe(() => this.cargar());
  }

  alternarActivo(): void {
    const pipeline = this.pipelineActual();
    if (!pipeline) return;
    this.aviso.set(null);
    this.gestion.alternarActivo(pipeline).subscribe(resultado => {
      if (resultado.cambio) this.cargar();
      else this.aviso.set(resultado.aviso);
    });
  }

  eliminarPipeline(): void {
    const pipeline = this.pipelineActual();
    if (!pipeline) return;
    this.aviso.set(null);
    // Eliminado: se abre el primero que quede (o el destino de sus personas).
    this.gestion.eliminar(pipeline).subscribe(hecho => this.cargar(hecho.destino?.pipelineId ?? null));
  }

  editarEtapa(etapa: EtapaPipelineVista): void {
    this.editarPipeline({ etapa: etapa.id });
  }

  borrarEtapa(etapa: EtapaPipelineVista): void {
    this.editarPipeline({ etapa: etapa.id, borrar: true });
  }

  agregarEtapa(): void {
    this.editarPipeline('agregar');
  }

  /** El detalle de la etapa: cómo llega alguien aquí y qué pasa cuando llega, con sus reglas. */
  verDisparadores(etapa: EtapaPipelineVista): void {
    const pipeline = this.pipelineActual();
    if (!pipeline) return;
    const columna = this.tablero()?.columnas.find(c => c.etapa.id === etapa.id);
    this.gestion
      .detalleEtapa({ pipeline, pipelines: this.pipelines(), etapa, personas: columna ? columna.total : null })
      .subscribe(() => this.cargarAcciones(pipeline.id));
  }

  /** Mueve la etapa un puesto a la izquierda (`-1`) o a la derecha (`+1`): `PUT orden-etapas` con todos los ids. */
  moverEtapa(etapa: EtapaPipelineVista, paso: -1 | 1): void {
    const pipeline = this.tablero()?.pipeline;
    if (!pipeline || this.ordenando()) return;
    const ids = pipeline.etapas.map(e => e.id);
    const desde = ids.indexOf(etapa.id);
    const hasta = desde + paso;
    if (desde < 0 || hasta < 0 || hasta >= ids.length) return;
    [ids[desde], ids[hasta]] = [ids[hasta], ids[desde]];
    this.ordenando.set(true);
    this.servicio.ordenarEtapas(pipeline.id, ids).subscribe({
      next: () => {
        this.ordenando.set(false);
        this.notificador.exito(`«${etapa.nombre}» se movió a la ${paso < 0 ? 'izquierda' : 'derecha'}.`);
        this.cargar();
      },
      error: (error: unknown) => {
        this.ordenando.set(false);
        this.notificador.error(error, 'No pudimos guardar el orden.');
      },
    });
  }

  /** Automatizaciones de una etapa (lo que pasa al llegar y las reglas que llevan a ella o miran a quien está): total y activas. */
  disparadoresEn(etapaId: string): { total: number; activos: number } {
    const acciones = this.acciones().filter(a => a.etapaId === etapaId);
    const reglas = this.reglas().filter(r => reglaLlevaA(r, etapaId) || reglaMiraEtapa(r, etapaId));
    return { total: acciones.length + reglas.length, activos: acciones.filter(a => a.activa).length + reglas.filter(r => r.activo).length };
  }

  textoDisparadores(etapaId: string): string {
    const { total, activos } = this.disparadoresEn(etapaId);
    if (total === 0) return 'Sin reglas';
    const base = `${total} ${total === 1 ? 'regla' : 'reglas'}`;
    return activos === total ? base : `${base} (${activos} ${activos === 1 ? 'activa' : 'activas'})`;
  }

  //**** Mover ****//

  /** Las etapas a las que se puede mover a alguien que está en `etapaId`. */
  otrasEtapas(etapaId: string): EtapaPipelineVista[] {
    return (this.tablero()?.pipeline.etapas ?? []).filter(e => e.id !== etapaId);
  }

  /** Los otros pipelines activos del mismo tipo de persona, con etapas: llevarla allí la traslada (v-07). */
  readonly otrosPipelines = computed(() => {
    const actual = this.tablero()?.pipeline;
    if (!actual) return [];
    return this.pipelines().filter(p => p.id !== actual.id && p.activo && p.tipoPersona === actual.tipoPersona && p.etapas.length > 0);
  });

  /** ¿Hay a dónde moverla, en este pipeline o en otro? */
  puedeIrA(etapaId: string): boolean {
    if (!this.puedeMover) return false;
    return this.otrasEtapas(etapaId).length > 0 || this.otrosPipelines().length > 0;
  }

  elegirDestino(personaId: string, etapaId: string): void {
    this.destinos.update(actual => ({ ...actual, [personaId]: etapaId }));
  }

  /** QA #13: elegir una etapa en «Mover a…» ya la mueve (antes hacía falta un botón «Mover» aparte). */
  moverA(persona: TarjetaPipeline, desdeEtapaId: string, etapaId: string): void {
    if (!etapaId) return;
    this.elegirDestino(persona.id, etapaId);
    this.mover(persona, desdeEtapaId);
  }

  mover(persona: TarjetaPipeline, desdeEtapaId: string): void {
    const actual = this.tablero()?.pipeline;
    const etapaId = this.destinos()[persona.id];
    // El pipeline destino es el de la etapa elegida: este, u otro (traslado).
    const destino = [actual, ...this.otrosPipelines()].find(p => p?.etapas.some(e => e.id === etapaId));
    if (!actual || !destino || !etapaId || this.moviendo()) return;
    this.moviendo.set(persona.id);
    this.servicio.mover(destino.id, { persona: { tipo: persona.tipo, id: persona.id }, etapaId, desdeEtapaId }).subscribe({
      next: () => {
        const etapa = destino.etapas.find(e => e.id === etapaId);
        const otro = destino.id !== actual.id ? ` en ${destino.nombre}; salió de ${actual.nombre}` : '';
        this.notificador.exito(`${persona.nombre || 'La persona'} pasó a «${etapa?.nombre ?? 'otra etapa'}»${otro}.`);
        this.terminarMovimiento(persona.id);
      },
      error: (error: unknown) => {
        this.notificador.error(error, 'No pudimos moverla.');
        this.terminarMovimiento(persona.id);
      },
    });
  }

  private terminarMovimiento(personaId: string): void {
    this.moviendo.set(null);
    this.destinos.update(actual => {
      const resto = { ...actual };
      delete resto[personaId];
      return resto;
    });
    this.cargarTablero();
  }

  //**** Presentación ****//

  etiquetaTemperatura(nivel: string): string {
    return ETIQUETA_TEMPERATURA[nivel] ?? nivel;
  }

  tonoTemperatura(nivel: string): TonoBadge {
    return TONO_TEMPERATURA[nivel] ?? 'info';
  }

  textoResultado(resultado: ResultadoEtapa): string {
    return TEXTO_RESULTADO[resultado];
  }

  dias(n: number): string {
    if (n <= 0) return 'Hoy';
    return n === 1 ? '1 día' : `${n} días`;
  }

  tipoPersona(tipo: TipoPersonaPipeline): string {
    return tipo === 'lead' ? 'Leads' : 'Clientes';
  }

  private textoError(error: unknown, respaldo: string): string {
    if (esErrorApi(error) && error.estado === 403) return 'Tu usuario no tiene permiso para ver el pipeline. Pídelo a administración.';
    return esErrorApi(error) ? error.mensaje : respaldo;
  }
}
