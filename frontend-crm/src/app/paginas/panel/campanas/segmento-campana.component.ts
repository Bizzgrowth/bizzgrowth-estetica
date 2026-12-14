import { Component, OnInit, computed, inject, signal, type WritableSignal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import type {
  DefinicionSegmento,
  FiltrosSegmento,
  LeadElegible,
  ModoSegmento,
  NivelLead,
  OpcionesSegmentacion,
  SegmentoCampanaVista,
  VistaPreviaSegmento,
} from '@bizzgrowth-crm/contratos';
import { NOMBRE_MODO_SEGMENTO } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SegmentacionCampanasService } from './segmentacion-campanas.service';
import { MOTIVO_CORTO, NOMBRE_ORIGEN, NOMBRE_TEMPERATURA } from './textos-campanas';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

/**
 * Armar un segmento: por filtros, por pipeline y etapa, o eligiendo
 * leads a mano. Antes de guardar se ve el conteo y una muestra (solo primer
 * nombre, temperatura y etapa), con las exclusiones de siempre y las de
 * aplicadas encima y contadas aparte.
 */
@Component({
  selector: 'app-segmento-campana',
  standalone: true,
  imports: [SELECTOR_CRM, MatButtonModule, MatDialogModule, IconoComponent],
  templateUrl: './segmento-campana.component.html',
  styleUrl: './segmento-campana.component.scss',
})
export class SegmentoCampanaComponent implements OnInit {
  private servicio = inject(SegmentacionCampanasService);
  private notificador = inject(NotificadorService);
  private referencia = inject(MatDialogRef<SegmentoCampanaComponent, SegmentoCampanaVista | undefined>);

  readonly modos: ModoSegmento[] = ['filtros', 'pipeline', 'manual'];
  readonly nombreModo = NOMBRE_MODO_SEGMENTO;
  readonly nombreTemperatura = NOMBRE_TEMPERATURA;
  readonly nombreOrigen = NOMBRE_ORIGEN;
  readonly motivoCorto = MOTIVO_CORTO;

  readonly opciones = signal<OpcionesSegmentacion | null>(null);
  readonly leads = signal<LeadElegible[]>([]);
  readonly vista = signal<VistaPreviaSegmento | null>(null);
  readonly ocupado = signal(false);
  readonly error = signal<string | null>(null);

  readonly nombre = signal('');
  readonly descripcion = signal('');
  readonly modo = signal<ModoSegmento>('filtros');
  readonly temperaturas = signal<NivelLead[]>([]);
  readonly etiquetas = signal<string[]>([]);
  readonly categorias = signal<string[]>([]);
  readonly servicios = signal<string[]>([]);
  readonly origenes = signal<string[]>([]);
  readonly creadoDesde = signal('');
  readonly creadoHasta = signal('');
  readonly contactoDesde = signal('');
  readonly contactoHasta = signal('');
  readonly pipelineId = signal('');
  readonly etapaIds = signal<string[]>([]);
  readonly leadIds = signal<string[]>([]);
  readonly buscar = signal('');

  readonly pipelineElegido = computed(() => this.opciones()?.pipelines.find(p => p.id === this.pipelineId()) ?? null);
  readonly leadsVisibles = computed(() => {
    const texto = normalizar(this.buscar());
    return texto ? this.leads().filter(l => normalizar(l.nombre).includes(texto)) : this.leads();
  });
  readonly puedeGuardar = computed(() => this.nombre().trim().length >= 3 && this.definicion() !== null && !this.ocupado());

  ngOnInit(): void {
    this.servicio.opciones().subscribe({
      next: opciones => this.opciones.set(opciones),
      error: (error: unknown) => this.notificador.error(error),
    });
    this.servicio.leads().subscribe({
      next: lista => this.leads.set(lista.items),
      error: (error: unknown) => this.notificador.error(error),
    });
  }

  /** La definición que se manda; `null` si aún falta algo obligatorio. */
  definicion(): DefinicionSegmento | null {
    if (this.modo() === 'manual') return this.leadIds().length > 0 ? { modo: 'manual', leadIds: this.leadIds() } : null;
    if (this.modo() === 'pipeline') {
      if (!this.pipelineId()) return null;
      return { modo: 'pipeline', pipeline: { pipelineId: this.pipelineId(), ...(this.etapaIds().length ? { etapaIds: this.etapaIds() } : {}) } };
    }
    const filtros: FiltrosSegmento = {};
    if (this.temperaturas().length) filtros.temperaturas = this.temperaturas();
    if (this.etiquetas().length) filtros.etiquetas = this.etiquetas();
    if (this.categorias().length) filtros.categoriasInteres = this.categorias();
    if (this.servicios().length) filtros.servicioIds = this.servicios();
    if (this.origenes().length) filtros.origenes = this.origenes();
    if (this.creadoDesde()) filtros.creadoDesde = this.creadoDesde();
    if (this.creadoHasta()) filtros.creadoHasta = this.creadoHasta();
    if (this.contactoDesde()) filtros.ultimoContactoDesde = this.contactoDesde();
    if (this.contactoHasta()) filtros.ultimoContactoHasta = this.contactoHasta();
    return Object.keys(filtros).length > 0 ? { modo: 'filtros', filtros } : null;
  }

  elegirModo(modo: ModoSegmento): void {
    this.modo.set(modo);
    this.vista.set(null);
  }

  alternar<T>(lista: WritableSignal<T[]>, valor: T): void {
    const actual = lista();
    lista.set(actual.includes(valor) ? actual.filter(x => x !== valor) : [...actual, valor]);
    this.vista.set(null);
  }

  texto(senal: WritableSignal<string>, evento: Event): void {
    senal.set((evento.target as HTMLInputElement).value);
    this.vista.set(null);
  }

  elegirPipeline(elegido: string): void {
    this.pipelineId.set(elegido);
    this.etapaIds.set([]);
    this.vista.set(null);
  }

  verMuestra(): void {
    const definicion = this.definicion();
    if (!definicion) return;
    this.ocupado.set(true);
    this.error.set(null);
    this.servicio.vistaPrevia({ definicion }).subscribe({
      next: vista => {
        this.vista.set(vista);
        this.ocupado.set(false);
      },
      error: (error: unknown) => {
        this.ocupado.set(false);
        this.error.set(mensajeDe(error));
      },
    });
  }

  guardar(): void {
    const definicion = this.definicion();
    if (!definicion || !this.puedeGuardar()) return;
    this.ocupado.set(true);
    this.servicio
      .guardarSegmento({ nombre: this.nombre().trim(), descripcion: this.descripcion().trim() || null, definicion })
      .subscribe({
        next: segmento => {
          this.ocupado.set(false);
          this.referencia.close(segmento);
        },
        error: (error: unknown) => {
          this.ocupado.set(false);
          this.notificador.error(error);
        },
      });
  }

  cancelar(): void {
    this.referencia.close(undefined);
  }
}

function normalizar(texto: string): string {
  return texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

function mensajeDe(error: unknown): string {
  return typeof error === 'object' && error !== null && 'mensaje' in error ? String(error.mensaje) : 'No pudimos calcular la muestra. Vuelve a intentarlo en un momento.';
}
