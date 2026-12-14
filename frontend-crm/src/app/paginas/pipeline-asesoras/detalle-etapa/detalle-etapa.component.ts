import { LowerCasePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { forkJoin } from 'rxjs';
import {
  NOMBRE_TIPO_ACCION,
  type AccionEtapaVista,
  type ColocacionEtapaVista,
  type DisparadorVista,
  type EntradaDisparador,
  type EtapaPipelineVista,
  type InterruptorAutomatizacionVista,
  type OpcionesDisparadoresVista,
  type PipelineVista,
  type ReglaEtiquetaVista,
} from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { AutomatizacionesService } from '../automatizaciones.service';
import { AccionesEtiquetaService } from '../configuracion/acciones-etiqueta.service';
import { DisparadoresService } from '../configuracion/disparadores.service';
import { EquiposPipelineService } from '../configuracion/equipos.service';
import { DisparadoresEtapaComponent, type DatosDisparadoresEtapa } from '../disparadores-etapa/disparadores-etapa.component';
import { abrirEditorRegla } from '../editor-regla/editor-regla.component';
import { fraseDeRegla, fraseDeReglaEtiqueta, reglaLlevaA, reglaMiraEtapa } from '../frase-regla';

export interface DatosDetalleEtapa {
  pipeline: PipelineVista;
  /** Todos los pipelines (las reglas pueden llevar a otro). */
  pipelines: PipelineVista[];
  etapa: EtapaPipelineVista;
  /** Cuántas personas hay en la etapa (del tablero). */
  personas: number | null;
}

const ETIQUETA = /^[a-z0-9][a-z0-9_-]{0,49}$/;

/**
 * El detalle de una etapa: «Cómo llega alguien aquí» y «Qué pasa cuando llega», en frases, con lo que ya existe:
 * la colocación automática de la etapa, las reglas que llevan aquí, las reglas por etiqueta de Chatwoot, lo que se hace
 * al llegar (acciones de etapa) y las reglas que actúan sobre quien está aquí. Desde cada bloque se añade o se cambia
 * una regla (el editor de reglas), una regla por etiqueta o una acción al llegar. Todo con `pipeline:administrar`.
 */
@Component({
  selector: 'app-detalle-etapa',
  standalone: true,
  imports: [LowerCasePipe, MatButtonModule, MatDialogModule, IconoComponent],
  templateUrl: './detalle-etapa.component.html',
  styleUrls: ['../configuracion/configuracion.scss', './detalle-etapa.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DetalleEtapaComponent {
  private dialogo = inject(MatDialog);
  private referencia = inject<MatDialogRef<DetalleEtapaComponent>>(MatDialogRef);
  private disparadores = inject(DisparadoresService);
  private etiquetas = inject(AccionesEtiquetaService);
  private equipos = inject(EquiposPipelineService);
  private automatizaciones = inject(AutomatizacionesService);
  private notificador = inject(NotificadorService);
  readonly datos = inject<DatosDetalleEtapa>(MAT_DIALOG_DATA);
  readonly nombreTipo = NOMBRE_TIPO_ACCION;

  readonly cargando = signal(true);
  readonly fallo = signal<string | null>(null);
  readonly reglas = signal<DisparadorVista[]>([]);
  readonly reglasEtiqueta = signal<ReglaEtiquetaVista[]>([]);
  readonly acciones = signal<AccionEtapaVista[]>([]);
  readonly colocacion = signal<ColocacionEtapaVista[]>([]);
  readonly interruptores = signal<InterruptorAutomatizacionVista[]>([]);
  private opciones: OpcionesDisparadoresVista = { lineas: [], equipos: [], aviso: null };
  /** Formulario corto «al poner una etiqueta en Chatwoot, pasa aquí». */
  readonly etiquetaAbierta = signal(false);
  readonly etiquetaNueva = signal('');
  readonly guardandoEtiqueta = signal(false);

  private readonly etapaId = this.datos.etapa.id;

  readonly llegan = computed(() => this.reglas().filter(r => reglaLlevaA(r, this.etapaId)));
  readonly llegaPorEtiqueta = computed(() => this.reglasEtiqueta().filter(r => r.tipo === 'mover_etapa' && r.etapaId === this.etapaId));
  readonly alLlegar = computed(() => this.acciones().filter(a => a.etapaId === this.etapaId));
  readonly mientrasEsta = computed(() => this.reglas().filter(r => reglaMiraEtapa(r, this.etapaId)));
  readonly reglaAutomatica = computed(() => {
    const r = this.colocacion().find(c => c.etapaId === this.etapaId);
    return r && r.regla !== 'manual' ? r : null;
  });
  /** ¿Ese interruptor está apagado? (Si no se pudo leer, no se avisa.) */
  apagado(clave: InterruptorAutomatizacionVista['clave']): boolean {
    return this.interruptores().find(i => i.clave === clave)?.encendido === false;
  }

  constructor() {
    this.cargar();
  }

  cargar(): void {
    this.cargando.set(true);
    this.fallo.set(null);
    forkJoin({
      reglas: this.disparadores.listar(),
      etiquetas: this.etiquetas.reglas(),
      acciones: this.equipos.acciones(this.datos.pipeline.id),
      colocacion: this.automatizaciones.colocacion(this.datos.pipeline.id),
      interruptores: this.automatizaciones.interruptores(),
      opciones: this.disparadores.opciones(),
    }).subscribe({
      next: d => {
        this.reglas.set(d.reglas);
        this.reglasEtiqueta.set(d.etiquetas);
        this.acciones.set(d.acciones);
        this.colocacion.set(d.colocacion);
        this.interruptores.set(d.interruptores);
        this.opciones = d.opciones;
        this.cargando.set(false);
      },
      error: (error: unknown) => {
        this.fallo.set(esErrorApi(error) ? error.mensaje : 'No pudimos cargar las reglas de esta etapa.');
        this.cargando.set(false);
      },
    });
  }

  frase(r: DisparadorVista): string {
    return fraseDeRegla(r);
  }

  fraseEtiqueta(r: ReglaEtiquetaVista): string {
    return fraseDeReglaEtiqueta(r);
  }

  /** Abre el editor: una regla que existe, o una nueva ya llena para esta etapa. */
  editar(regla: DisparadorVista | null, borrador: EntradaDisparador | null = null): void {
    abrirEditorRegla(this.dialogo, {
      pipelines: this.datos.pipelines,
      lineas: this.opciones.lineas,
      equipos: this.opciones.equipos,
      personas: this.opciones.personas,
      equiposCrm: this.opciones.equiposCrm,
      regla,
      borrador,
      etapaSugerida: this.etapaId,
    }).subscribe(guardada => {
      if (guardada) this.cargar();
    });
  }

  /** «Añadir regla» en «Cómo llega»: cuando escribe ciertas palabras, pasa aquí (se cambia en el editor). */
  nuevaQueLlega(): void {
    this.editar(null, {
      nombre: `Pasar a ${this.datos.etapa.nombre}`,
      condicion: 'mensaje',
      palabras: [],
      acciones: [{ tipo: 'mover_etapa', etapaId: this.etapaId }],
    });
  }

  /** «Añadir regla» en «Qué pasa»: si lleva un tiempo aquí, … */
  nuevaMientrasEsta(): void {
    this.editar(null, {
      nombre: `Si lleva 3 días en ${this.datos.etapa.nombre}`,
      condicion: 'en_etapa',
      etapaCondicionId: this.etapaId,
      horas: 72,
      acciones: [{ tipo: 'nota', nota: '' }],
    });
  }

  /** Lo que se hace al llegar (acciones de etapa): el diálogo de siempre. */
  accionesAlLlegar(): void {
    this.dialogo
      .open<DisparadoresEtapaComponent, DatosDisparadoresEtapa>(DisparadoresEtapaComponent, {
        data: { pipeline: this.datos.pipeline, etapa: this.datos.etapa },
        width: '40rem',
        maxWidth: 'calc(100vw - 2rem)',
        autoFocus: false,
      })
      .afterClosed()
      .subscribe(() => this.cargar());
  }

  /** Cuando el equipo pone la etiqueta X en Chatwoot, pasa aquí (regla por etiqueta). */
  guardarEtiqueta(evento: Event): void {
    evento.preventDefault();
    const etiqueta = this.etiquetaNueva().trim().toLowerCase();
    if (!ETIQUETA.test(etiqueta)) return this.notificador.aviso('La etiqueta: minúsculas y sin espacios, por ejemplo «abono-pagado».');
    this.guardandoEtiqueta.set(true);
    this.etiquetas.crearRegla({ etiqueta, tipo: 'mover_etapa', nombre: `«${etiqueta}» pasa a ${this.datos.etapa.nombre}`.slice(0, 80), etapaId: this.etapaId }).subscribe({
      next: () => {
        this.guardandoEtiqueta.set(false);
        this.etiquetaAbierta.set(false);
        this.etiquetaNueva.set('');
        this.notificador.exito(`Listo: quien reciba la etiqueta «${etiqueta}» pasa a «${this.datos.etapa.nombre}».`);
        this.cargar();
      },
      error: (error: unknown) => {
        this.guardandoEtiqueta.set(false);
        this.notificador.error(error, 'No pudimos guardar la regla.');
      },
    });
  }

  valor(evento: Event): string {
    return (evento.target as HTMLInputElement).value;
  }

  cerrar(): void {
    this.referencia.close();
  }
}
