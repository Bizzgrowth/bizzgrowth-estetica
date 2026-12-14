import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import type { ClaveInterruptorAutomatizacion, EntradaLeadsVista, InterruptorAutomatizacionVista } from '@bizzgrowth-crm/contratos';
import { ConfirmarDialogComponent, type DatosConfirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { fechaHoraNegocio } from '../../../core/shared/utilidades/formato';
import { AutomatizacionesService } from '../automatizaciones.service';

/**
 * «Encendido»: las tres automatizaciones del pipeline que el negocio enciende y apaga sola (reglas, acciones al llegar a
 * una etapa y colocación automática). Si el servidor tiene puesto el freno de emergencia, el interruptor se ve apagado,
 * sin poder cambiarlo, y dice por qué. Cada cambio queda con quién y cuándo.
 *
 * Debajo de la colocación automática, «Dónde entran los leads nuevos»: el pipeline y la etapa que reciben a cada lead
 * nuevo y desde donde el CRM lo sigue moviendo. Si la colocación está encendida pero no hay dónde, la fila lo dice en
 * llano y aquí mismo se arregla. Elegir otro pipeline le quita la colocación automática al anterior: se confirma
 * diciendo qué deja de pasar y qué se conserva.
 */
@Component({
  selector: 'app-interruptores-automatizacion',
  standalone: true,
  imports: [MatButtonModule, MatSlideToggleModule, IconoComponent, SELECTOR_CRM],
  template: `
    <section class="crm-tarjeta eq-seccion" aria-labelledby="ia-titulo" data-prueba="interruptores">
      <header class="eq-seccion__cabecera">
        <div class="eq-seccion__texto">
          <h2 class="eq-seccion__titulo" id="ia-titulo">Qué está encendido</h2>
          <p class="eq-seccion__ayuda">Apagadas, las automatizaciones se pueden preparar y probar, pero no hacen nada. El cambio se nota en menos de un minuto.</p>
        </div>
      </header>
      @if (fallo(); as mensaje) {
        <p class="eq-aviso eq-aviso--error" role="alert" data-prueba="fallo-interruptores">
          <app-icono nombre="alerta" [tamanoIcono]="18" />
          <span>{{ mensaje }}</span>
          <button matButton type="button" class="eq-aviso__accion" (click)="cargar()">Reintentar</button>
        </p>
      } @else if (interruptores().length === 0) {
        <p class="eq-seccion__ayuda" role="status">Cargando…</p>
      } @else {
        <ul class="ia-lista">
          @for (i of interruptores(); track i.clave) {
            <li class="ia-fila" data-prueba="interruptor" [attr.data-clave]="i.clave">
              <div class="ia-fila__texto">
                <span class="ia-fila__titulo" [id]="'ia-' + i.clave">{{ i.titulo }}</span>
                <span class="ia-fila__ayuda">{{ i.ayuda }}</span>
                @if (i.motivo) {
                  <span class="ia-fila__motivo" data-prueba="motivo">{{ i.motivo }}</span>
                } @else if (i.cambiadoPor || i.cambiadoEn) {
                  <span class="ia-fila__quien">Último cambio: {{ i.cambiadoPor ?? 'alguien del equipo' }}{{ i.cambiadoEn ? ', ' + fecha(i.cambiadoEn) : '.' }}</span>
                }
              </div>
              <mat-slide-toggle
                class="ia-fila__control"
                data-prueba="conmutador"
                [checked]="i.encendido"
                [disabled]="!i.editable || guardando() === i.clave"
                [attr.aria-labelledby]="'ia-' + i.clave"
                (change)="cambiar(i.clave, $event.checked, $event.source)"
              >
                {{ i.encendido ? 'Encendida' : 'Apagada' }}
              </mat-slide-toggle>
              @if (i.aviso) {
                <p class="eq-aviso ia-fila__aviso" role="alert" data-prueba="aviso">
                  <app-icono nombre="alerta" [tamanoIcono]="18" />
                  <span>{{ i.aviso }}</span>
                </p>
              }
              @if (i.clave === 'pipeline_auto') {
                <div class="ia-entrada" role="group" aria-labelledby="ia-entrada-titulo" data-prueba="entrada-leads">
                  <span class="ia-entrada__titulo" id="ia-entrada-titulo">Dónde entran los leads nuevos</span>
                  @if (falloEntrada(); as mensaje) {
                    <p class="eq-aviso eq-aviso--error" role="alert">
                      <app-icono nombre="alerta" [tamanoIcono]="18" />
                      <span>{{ mensaje }}</span>
                      <button matButton type="button" class="eq-aviso__accion" (click)="cargarEntrada()">Reintentar</button>
                    </p>
                  } @else if (entrada(); as e) {
                    <span class="ia-fila__ayuda" data-prueba="entrada-actual">
                      @if (e.actual) {
                        Hoy entran a «{{ e.actual.pipelineNombre }}», etapa «{{ e.actual.etapaNombre }}».
                      } @else {
                        {{ e.problema }}
                      }
                    </span>
                    @if (e.opciones.length === 0) {
                      <span class="ia-fila__ayuda">Primero crea un pipeline de leads en Pipeline, con al menos una etapa.</span>
                    } @else {
                      <div class="ia-entrada__campos">
                        <div class="campo">
                          <label class="campo__etiqueta" for="ia-entrada-pipeline">Pipeline</label>
                          <div class="campo__caja">
                            <app-selector
                              id="ia-entrada-pipeline"
                              class="campo__control campo__control--select"
                              data-prueba="entrada-pipeline"
                              placeholder="Elige el pipeline"
                              [valor]="pipelineElegido() ?? ''"
                              (cambio)="elegirPipeline($event)"
                            >
                              @for (o of e.opciones; track o.id) {
                                <app-opcion [value]="o.id">{{ o.nombre }}</app-opcion>
                              }
                            </app-selector>
                          </div>
                        </div>
                        <div class="campo">
                          <label class="campo__etiqueta" for="ia-entrada-etapa">Etapa</label>
                          <div class="campo__caja">
                            <app-selector
                              id="ia-entrada-etapa"
                              class="campo__control campo__control--select"
                              data-prueba="entrada-etapa"
                              placeholder="Elige la etapa"
                              [disabled]="etapasElegibles().length === 0"
                              [valor]="etapaElegida() ?? ''"
                              (cambio)="elegirEtapa($event)"
                            >
                              @for (et of etapasElegibles(); track et.id) {
                                <app-opcion [value]="et.id">{{ et.nombre }}</app-opcion>
                              }
                            </app-selector>
                          </div>
                        </div>
                        <button matButton="filled" type="button" class="ia-entrada__guardar" data-prueba="entrada-guardar" [disabled]="!puedeGuardar()" (click)="guardarEntrada()">
                          Guardar
                        </button>
                      </div>
                      @if (vistaPrevia(); as previa) {
                        <span class="ia-fila__ayuda ia-entrada__previa" data-prueba="entrada-previa">{{ previa }}</span>
                      }
                    }
                  } @else {
                    <span class="ia-fila__ayuda" role="status">Cargando…</span>
                  }
                </div>
              }
            </li>
          }
        </ul>
      }
    </section>
  `,
  styles: `
    .ia-lista {
      display: flex;
      flex-direction: column;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .ia-fila {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: var(--crm-e2) var(--crm-e4);
      padding: var(--crm-e3) 0;
      border-top: 1px solid var(--crm-borde-suave);
    }
    .ia-fila:first-child {
      border-top: 0;
    }
    .ia-fila__texto {
      display: flex;
      flex: 1 1 18rem;
      flex-direction: column;
      gap: var(--crm-e1);
      min-width: 0;
    }
    .ia-fila__titulo {
      font-weight: 700;
      color: var(--crm-texto-titulo);
    }
    .ia-fila__ayuda,
    .ia-fila__quien {
      font-size: 0.875rem;
      color: var(--crm-texto-suave);
    }
    .ia-fila__motivo {
      font-size: 0.875rem;
      color: var(--crm-aviso);
    }
    .ia-fila__control {
      flex: none;
      min-height: var(--crm-control-alto-tactil);
    }
    .ia-fila__aviso,
    .ia-entrada {
      flex: 1 1 100%;
      min-width: 0;
    }
    .ia-entrada {
      display: flex;
      flex-direction: column;
      gap: var(--crm-e2);
      padding: var(--crm-e3) var(--crm-e4);
      background-color: var(--crm-neutro-fondo);
      border-radius: var(--crm-radio-m);
    }
    .ia-entrada__titulo {
      font-weight: 700;
      font-size: 0.9375rem;
      color: var(--crm-texto-titulo);
    }
    .ia-entrada__campos {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      gap: var(--crm-e3);
    }
    .ia-entrada__campos > .campo {
      flex: 1 1 14rem;
      min-width: 0;
    }
    .ia-entrada__guardar {
      flex: none;
      min-height: var(--crm-control-alto-tactil);
    }
    .ia-entrada__previa {
      color: var(--crm-texto);
    }
  `,
  styleUrl: './configuracion.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class InterruptoresAutomatizacionComponent implements OnInit {
  private servicio = inject(AutomatizacionesService);
  private notificador = inject(NotificadorService);
  private dialogo = inject(MatDialog);

  readonly interruptores = signal<InterruptorAutomatizacionVista[]>([]);
  readonly fallo = signal<string | null>(null);
  readonly guardando = signal<ClaveInterruptorAutomatizacion | null>(null);

  readonly entrada = signal<EntradaLeadsVista | null>(null);
  readonly falloEntrada = signal<string | null>(null);
  readonly pipelineElegido = signal<string | null>(null);
  readonly etapaElegida = signal<string | null>(null);
  readonly guardandoEntrada = signal(false);

  readonly etapasElegibles = computed(() => this.entrada()?.opciones.find(o => o.id === this.pipelineElegido())?.etapas ?? []);
  private readonly pipelineNombre = computed(() => this.entrada()?.opciones.find(o => o.id === this.pipelineElegido())?.nombre ?? '');
  private readonly etapaNombre = computed(() => this.etapasElegibles().find(e => e.id === this.etapaElegida())?.nombre ?? '');
  /** Los pipelines que hoy tienen colocación automática y la perderían con lo elegido. */
  readonly pierden = computed(() => (this.entrada()?.opciones ?? []).filter(o => o.automatico && o.id !== this.pipelineElegido()).map(o => o.nombre));
  private readonly esLaActual = computed(() => {
    const actual = this.entrada()?.actual;
    return !!actual && actual.pipelineId === this.pipelineElegido() && actual.etapaId === this.etapaElegida();
  });
  readonly puedeGuardar = computed(() => !!this.pipelineNombre() && !!this.etapaNombre() && !this.esLaActual() && !this.guardandoEntrada());
  /** Lo que va a pasar, en palabras, antes de guardar. */
  readonly vistaPrevia = computed(() => {
    if (!this.pipelineNombre() || !this.etapaNombre() || this.esLaActual()) return null;
    const base = `Cuando escriba alguien nuevo, entra a «${this.pipelineNombre()}», etapa «${this.etapaNombre()}», y desde ahí el CRM lo mueve solo (con la colocación automática encendida).`;
    const pierden = this.pierden();
    return pierden.length ? `${base} ${this.lista(pierden)} deja de colocar a nadie solo.` : base;
  });

  ngOnInit(): void {
    this.cargar();
    this.cargarEntrada();
  }

  cargar(): void {
    this.fallo.set(null);
    this.servicio.interruptores().subscribe({
      next: lista => this.interruptores.set(lista),
      error: (error: unknown) => this.fallo.set(esErrorApi(error) ? error.mensaje : 'No pudimos leer si las automatizaciones están encendidas.'),
    });
  }

  cargarEntrada(): void {
    this.falloEntrada.set(null);
    this.servicio.entradaLeads().subscribe({
      next: vista => this.ponerEntrada(vista),
      error: (error: unknown) => this.falloEntrada.set(esErrorApi(error) ? error.mensaje : 'No pudimos leer dónde entran los leads nuevos.'),
    });
  }

  elegirPipeline(id: string): void {
    this.pipelineElegido.set(id || null);
    // La primera etapa del pipeline, que suele ser la de entrada; se puede cambiar.
    this.etapaElegida.set(this.etapasElegibles()[0]?.id ?? null);
  }

  elegirEtapa(id: string): void {
    this.etapaElegida.set(id || null);
  }

  /** Quitarle la colocación automática a otro pipeline se confirma diciendo qué deja de pasar y qué se conserva. */
  guardarEntrada(): void {
    const pierden = this.pierden();
    if (pierden.length === 0) return this.fijarEntrada();
    const datos: DatosConfirmar = {
      titulo: 'Cambiar dónde entran los leads nuevos',
      mensaje:
        `Deja de pasar: ${this.lista(pierden)} ya no recibe leads nuevos y el CRM no mueve solo a nadie por sus etapas. ` +
        `Se conserva: todas las personas siguen en la etapa donde están, y el cambio queda en Auditoría. ` +
        `Desde ahora entran a «${this.pipelineNombre()}», etapa «${this.etapaNombre()}».`,
      textoConfirmar: 'Cambiar',
      destructivo: true,
    };
    this.dialogo
      .open<ConfirmarDialogComponent, DatosConfirmar, boolean>(ConfirmarDialogComponent, { data: datos, width: '28rem', maxWidth: 'calc(100vw - 2rem)' })
      .afterClosed()
      .subscribe(si => {
        if (si) this.fijarEntrada();
      });
  }

  private fijarEntrada(): void {
    const pipelineId = this.pipelineElegido();
    const etapaId = this.etapaElegida();
    if (!pipelineId || !etapaId) return;
    this.guardandoEntrada.set(true);
    this.servicio.fijarEntradaLeads(pipelineId, etapaId).subscribe({
      next: vista => {
        this.guardandoEntrada.set(false);
        this.ponerEntrada(vista);
        this.notificador.exito(`Los leads nuevos entran a «${vista.actual?.pipelineNombre ?? ''}», etapa «${vista.actual?.etapaNombre ?? ''}».`);
        // El aviso de la colocación automática se recalcula.
        this.cargar();
      },
      error: (error: unknown) => {
        this.guardandoEntrada.set(false);
        this.notificador.error(error, 'No pudimos guardarlo.');
      },
    });
  }

  private ponerEntrada(vista: EntradaLeadsVista): void {
    this.entrada.set(vista);
    const pipeline = vista.actual?.pipelineId ?? (vista.opciones.length === 1 ? vista.opciones[0]!.id : null);
    this.pipelineElegido.set(pipeline);
    this.etapaElegida.set(vista.actual?.etapaId ?? vista.opciones.find(o => o.id === pipeline)?.etapas[0]?.id ?? null);
  }

  private lista(nombres: string[]): string {
    const citados = nombres.map(n => `«${n}»`);
    return citados.length === 1 ? citados[0]! : `${citados.slice(0, -1).join(', ')} y ${citados.at(-1)}`;
  }

  /** Apagar desconecta lo que hace sola la automatización: se confirma diciendo qué se detiene y qué se conserva. */
  cambiar(clave: ClaveInterruptorAutomatizacion, encendido: boolean, conmutador?: { checked: boolean }): void {
    if (encendido) return this.guardar(clave, true);
    const titulo = this.interruptores().find(i => i.clave === clave)?.titulo ?? 'La automatización';
    const datos: DatosConfirmar = {
      titulo: `Apagar «${titulo}»`,
      mensaje:
        'Se detiene: deja de actuar sola y lo que tenía pendiente no se hace. Se conserva: las reglas, las acciones y su registro, y nadie cambia de etapa. Puedes volver a encenderla cuando quieras.',
      textoConfirmar: 'Apagar',
      destructivo: true,
    };
    this.dialogo
      .open<ConfirmarDialogComponent, DatosConfirmar, boolean>(ConfirmarDialogComponent, { data: datos, width: '28rem', maxWidth: 'calc(100vw - 2rem)' })
      .afterClosed()
      .subscribe(si => {
        if (si) this.guardar(clave, false);
        // Cancelado: el conmutador vuelve a su estado real.
        else if (conmutador) conmutador.checked = true;
      });
  }

  private guardar(clave: ClaveInterruptorAutomatizacion, encendido: boolean): void {
    this.guardando.set(clave);
    this.servicio.cambiarInterruptor(clave, encendido).subscribe({
      next: lista => {
        this.guardando.set(null);
        this.interruptores.set(lista);
        const titulo = lista.find(i => i.clave === clave)?.titulo ?? 'La automatización';
        this.notificador.exito(`${titulo}: ${encendido ? 'encendida' : 'apagada'}.`);
      },
      error: (error: unknown) => {
        this.guardando.set(null);
        this.notificador.error(error, 'No pudimos cambiarla.');
        // Vuelve a pintar el estado real (el conmutador se movió en pantalla).
        this.interruptores.update(l => [...l]);
        this.cargar();
      },
    });
  }

  fecha(iso: string): string {
    return fechaHoraNegocio(iso);
  }
}
