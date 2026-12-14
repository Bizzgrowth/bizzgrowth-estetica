import { ChangeDetectionStrategy, Component, ElementRef, OnDestroy, OnInit, inject, signal } from '@angular/core';
import type { Subscription } from 'rxjs';
import {
  NOMBRE_EQUIPO_PIPELINE,
  type EtapaPipelineVista,
  type PipelineChatwootVista,
  type PipelineVista,
  type PosicionActual,
} from '@bizzgrowth-crm/contratos';
import { AparecerDirective } from '../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../core/shared/components/cargando-marca/cargando-marca.component';
import { IconoComponent } from '../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../core/shared/services/api.service';
import { fechaHoraNegocio } from '../../core/shared/utilidades/formato';
import { PEDIR_CONTEXTO, SinSesion, conversacionDelMensaje } from '../../core/shared/utilidades/paginas-chatwoot';
import { ChatwootPipelineService, ENTORNO_CHATWOOT_PIPELINE } from './chatwoot-pipeline.service';
import { refrescoAutomatico } from './refresco-automatico';
import { SELECTOR_CRM } from '../../core/shared/components/selector';

type Estado = 'esperando' | 'fuera_de_chatwoot' | 'sin_sesion' | 'cargando' | 'lista' | 'error';

/** Espera a que Chatwoot conteste antes de volver a pedir el contexto, y antes de rendirse. */
const ESPERA_CONTEXTO_MS = 1_500;

/** Ruta del tablero completo en el panel. */
export const RUTA_TABLERO = '/panel/pipeline-asesoras';

/**
 * Pipeline de las asesoras dentro de una conversación de Chatwoot (
 * opción 1): la Dashboard App «Pipeline asesoras» que registra.
 *
 * Mismo patrón que tenía la Ficha CRM (quitada): sin `authGuard`, la
 * sesión del CRM en `localStorage`, y del `postMessage` de Chatwoot solo el
 * número de la conversación, con el origen exacto de la bandeja y la ventana
 * padre como fuente (`conversacionDelMensaje`). La persona la resuelve el
 * backend; esta página nunca manda un id de persona.
 *
 * Enseña el único pipeline en el que está la persona, o «sin pipeline»
 * (v-07: una persona está en un solo pipeline a la vez), deja llevarla a una
 * etapa de cualquier pipeline activo de su tipo si el backend dice que quien
 * mira puede (`puedeMover`) y enlaza al tablero completo. Llevarla a otro
 * pipeline la saca del actual: lo hace el backend, en una transacción.
 *
 * Se refresca sola cada 60 s con la pestaña visible (decisión del usuario,
 * ): otra asesora puede moverla, o el agente abrirle el lead a un
 * contacto que aún no estaba en el CRM. No refresca mientras se elige una
 * etapa ni mientras se mueve. Va con `refrescoAutomatico` y no con `recurso()`
 * porque dentro de Chatwoot no hay usuario cargado y la caché no guarda nada
 * sin él.
 */
@Component({
  selector: 'app-chatwoot-pipeline',
  standalone: true,
  imports: [SELECTOR_CRM, IconoComponent, CargandoMarcaComponent, AparecerDirective],
  templateUrl: './chatwoot-pipeline.component.html',
  styleUrl: './chatwoot-pipeline.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChatwootPipelineComponent implements OnInit, OnDestroy {
  private servicio = inject(ChatwootPipelineService);
  private entorno = inject(ENTORNO_CHATWOOT_PIPELINE);

  readonly estado = signal<Estado>('esperando');
  readonly vista = signal<PipelineChatwootVista | null>(null);
  readonly mensajeError = signal('');
  readonly faltaCuenta = signal(false);
  /** Mientras se mueve a la persona (bloquea el botón). */
  readonly moviendo = signal(false);
  readonly avisoMovimiento = signal('');
  /** Hora (ISO) de lo que se ve si el último refresco falló; vacío si está al día. */
  readonly sinActualizarDesde = signal('');

  readonly nombreEquipo = NOMBRE_EQUIPO_PIPELINE;
  readonly rutaTablero = RUTA_TABLERO;

  private conversacion: number | null = null;
  private peticion: Subscription | null = null;
  private temporizadores: ReturnType<typeof setTimeout>[] = [];
  private recibidaEn = '';
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly refresco = refrescoAutomatico(() => this.cargar(true), {
    pausar: () => this.moviendo() || this.eligiendoEtapa(),
  });

  ngOnInit(): void {
    globalThis.addEventListener('message', this.alMensaje);
    globalThis.addEventListener('storage', this.alCambiarSesion);

    if (!this.entorno.padre) {
      if (this.entorno.conversacionDirecta !== null) this.abrir(this.entorno.conversacionDirecta);
      else this.estado.set('fuera_de_chatwoot');
      return;
    }
    this.pedirContexto();
    this.programar(() => {
      if (this.conversacion !== null) return;
      this.pedirContexto();
      this.programar(() => {
        if (this.conversacion === null) this.estado.set('fuera_de_chatwoot');
      });
    });
  }

  ngOnDestroy(): void {
    globalThis.removeEventListener('message', this.alMensaje);
    globalThis.removeEventListener('storage', this.alCambiarSesion);
    this.temporizadores.forEach(clearTimeout);
    this.peticion?.unsubscribe();
  }

  recargar(): void {
    if (this.conversacion !== null) this.cargar();
  }

  entrar(): void {
    globalThis.open('/entrar', '_blank', 'noopener');
  }

  //**** Presentación ****//

  etapaActual(actual: PosicionActual): EtapaPipelineVista | null {
    return actual.pipeline.etapas.find(e => e.id === actual.etapaId) ?? null;
  }

  /**
   * A dónde se la puede llevar: cada pipeline activo de su tipo con sus etapas,
   * menos la etapa en la que ya está. Los pipelines sin etapas no salen.
   */
  destinos(vista: PipelineChatwootVista): { pipeline: PipelineVista; etapas: EtapaPipelineVista[] }[] {
    return vista.pipelines
      .map(pipeline => ({ pipeline, etapas: pipeline.etapas.filter(e => e.id !== vista.actual?.etapaId) }))
      .filter(destino => destino.etapas.length > 0);
  }

  /** ¿Hay destinos en otro pipeline? Entonces se avisa de que moverla allí la saca del actual. */
  hayOtrosPipelines(vista: PipelineChatwootVista): boolean {
    return vista.actual !== null && this.destinos(vista).some(d => d.pipeline.id !== vista.actual?.pipeline.id);
  }

  fecha(iso: string): string {
    return fechaHoraNegocio(iso);
  }

  /** ¿Algún pipeline que se ve tiene etapas provisionales? Para la nota al pie. */
  hayProvisionales(vista: PipelineChatwootVista): boolean {
    return [vista.actual?.pipeline, ...vista.pipelines].some(p => p?.etapas.some(e => e.provisional) ?? false);
  }

  enlaceTablero(pipelineId: string): string {
    return `${RUTA_TABLERO}?pipeline=${encodeURIComponent(pipelineId)}`;
  }

  //**** Mover ****//

  /**
   * Lleva a la persona a la etapa elegida. El pipeline es el de esa etapa: si
   * no es el actual, el backend la traslada. Solo viajan la conversación, el
   * pipeline y las etapas, nunca un id de persona.
   */
  mover(vista: PipelineChatwootVista, evento: SubmitEvent): void {
    evento.preventDefault();
    const conversacion = this.conversacion;
    const valor = new FormData(evento.target as HTMLFormElement).get('etapa');
    const etapaId = typeof valor === 'string' ? valor : '';
    const destino = vista.pipelines.find(p => p.etapas.some(e => e.id === etapaId));
    if (conversacion === null || !etapaId || !destino || this.moviendo()) return;
    const anterior = vista.actual?.pipeline ?? null;
    this.moviendo.set(true);
    this.avisoMovimiento.set('');
    this.servicio
      .mover({ conversacion, pipelineId: destino.id, etapaId, desdeEtapaId: vista.actual?.etapaId ?? null })
      .subscribe({
        next: () => {
          const etapa = destino.etapas.find(e => e.id === etapaId);
          const salio = anterior && anterior.id !== destino.id ? ` Salió de ${anterior.nombre}.` : '';
          this.avisoMovimiento.set(`Movida a «${etapa?.nombre ?? 'otra etapa'}» en ${destino.nombre}.${salio}`);
          this.moviendo.set(false);
          this.cargar();
        },
        error: (error: unknown) => {
          this.moviendo.set(false);
          if (error instanceof SinSesion || (esErrorApi(error) && error.estado === 401)) {
            this.estado.set('sin_sesion');
            return;
          }
          this.avisoMovimiento.set(esErrorApi(error) ? error.mensaje : 'No pudimos moverla. Vuelve a intentarlo.');
          this.cargar();
        },
      });
  }

  //**** Contexto y carga ****//

  private readonly alMensaje = (evento: MessageEvent): void => {
    const id = conversacionDelMensaje(evento, this.entorno.origen, this.entorno.padre);
    if (id !== null && id !== this.conversacion) this.abrir(id);
  };

  private readonly alCambiarSesion = (evento: StorageEvent): void => {
    if (evento.key === 'crm.accessToken' && evento.newValue && this.estado() === 'sin_sesion') this.recargar();
  };

  private pedirContexto(): void {
    // Con el origen exacto: si el padre no es Chatwoot, el navegador no entrega nada.
    if (this.entorno.origen && this.entorno.padre) this.entorno.padre.postMessage(PEDIR_CONTEXTO, this.entorno.origen);
  }

  private abrir(conversacion: number): void {
    this.conversacion = conversacion;
    this.avisoMovimiento.set('');
    this.sinActualizarDesde.set('');
    this.cargar();
  }

  /** Hay una etapa elegida en «Mover a» sin enviar: refrescar podría cambiarle la lista. */
  private eligiendoEtapa(): boolean {
    const selector = this.host.nativeElement.querySelector<HTMLInputElement>('form[data-prueba="mover"] input[name="etapa"]');
    return !!selector?.value;
  }

  /** `enFondo`: el refresco automático, sin el velo global de carga. */
  private cargar(enFondo = false): void {
    const conversacion = this.conversacion;
    if (conversacion === null) return;
    this.peticion?.unsubscribe();
    this.refresco.empezo();
    if (this.vista() === null) this.estado.set('cargando');
    this.faltaCuenta.set(false);
    this.peticion = (enFondo ? this.servicio.vista(conversacion, true) : this.servicio.vista(conversacion)).subscribe({
      next: vista => {
        this.vista.set(vista);
        this.recibidaEn = new Date().toISOString();
        this.sinActualizarDesde.set('');
        this.estado.set('lista');
        this.refresco.termino(true);
      },
      error: (error: unknown) => {
        if (error instanceof SinSesion || (esErrorApi(error) && error.estado === 401)) {
          this.estado.set('sin_sesion');
          // Sin sesión no hay nada que refrescar: la vuelve a pedir el evento `storage`.
          this.refresco.detener();
          return;
        }
        this.refresco.termino(false);
        // Un refresco que falla por la red o el servidor no borra lo que se ve:
        // queda, y se dice de cuándo es. Sin permiso o sin cuenta, sí se quita.
        const sinAcceso = esErrorApi(error) && (error.estado === 403 || error.detalles.some(d => d.campo === 'cuenta'));
        if (this.estado() === 'lista' && this.vista() !== null && !sinAcceso) {
          this.sinActualizarDesde.set(this.recibidaEn);
          return;
        }
        this.sinActualizarDesde.set('');
        this.faltaCuenta.set(esErrorApi(error) && error.detalles.some(d => d.campo === 'cuenta'));
        this.mensajeError.set(this.textoError(error));
        this.estado.set('error');
      },
    });
  }

  private textoError(error: unknown): string {
    if (!esErrorApi(error)) return 'No pudimos cargar el pipeline. Vuelve a intentarlo.';
    if (error.estado === 403) return 'Tu usuario del CRM no tiene permiso para ver el Pipeline. Pídelo a administración.';
    if (error.detalles.some(d => d.campo === 'cuenta')) return 'Elige en el CRM el negocio con la que trabajas y vuelve a intentarlo.';
    return error.mensaje;
  }

  private programar(trabajo: () => void): void {
    this.temporizadores.push(setTimeout(trabajo, ESPERA_CONTEXTO_MS));
  }
}
