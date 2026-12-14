import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import type { Subscription } from 'rxjs';
import {
  CATEGORIAS_CORRECCION_IA,
  LARGO_COMENTARIO_CORRECCION_MAX,
  LARGO_COMENTARIO_CORRECCION_MIN,
  NOMBRE_CATEGORIA_CORRECCION_IA,
  type RespuestaIaVista,
} from '@bizzgrowth-crm/contratos';
import { AparecerDirective } from '../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../core/shared/components/cargando-marca/cargando-marca.component';
import { IconoComponent } from '../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../core/shared/services/api.service';
import { PEDIR_CONTEXTO, SinSesion, conversacionDelMensaje } from '../../core/shared/utilidades/paginas-chatwoot';
import { refrescoAutomatico } from '../chatwoot-pipeline/refresco-automatico';
import { horaNegocio } from '../panel/respuestas-ia/hora-negocio';
import { ChatwootRespuestasIaService, ENTORNO_CHATWOOT_RESPUESTAS_IA } from './chatwoot-respuestas-ia.service';
import {
  RUTA_RESPUESTAS_IA_PANEL,
  errorMarca,
  esCategoriaCorreccion,
  respuestasDe,
  type RespuestasIaChatwoot,
} from './respuestas-ia-chatwoot';
import { SELECTOR_CRM } from '../../core/shared/components/selector';

type Estado = 'esperando' | 'fuera_de_chatwoot' | 'sin_sesion' | 'cargando' | 'lista' | 'error';

/** Espera a que Chatwoot conteste antes de volver a pedir el contexto, y antes de rendirse. */
const ESPERA_CONTEXTO_MS = 1_500;

/** Texto de un campo de un formulario enviado; vacío si no está. */
function campo(datos: FormData, nombre: string): string {
  const valor = datos.get(nombre);
  return typeof valor === 'string' ? valor.trim() : '';
}

/**
 * «Respuestas de la IA» dentro de una conversación de Chatwoot:
 * la Dashboard App que registra `ops/compose/prod/chatwoot/registrar-respuestas-ia.sh`.
 *
 * Es donde trabajan las asesoras: «ellas no se mueven de ahí… todo lo
 * que integremos con la IA se trabaja ahí» ([ENT l.700–712]). Enseña
 * lo que respondió el agente en ESA conversación, con la pregunta de la
 * cliente, y deja marcar una respuesta para corregir (qué pasó y qué debía
 * decir) a quien el servidor diga que puede (`puedeMarcar`: desde
 * es atención, con el permiso de atender conversaciones). La marca es la misma del panel: va a la
 * misma cola de correcciones.
 *
 * Mismo patrón que el pipeline (`/chatwoot-pipeline`): sin `authGuard`, la sesión del CRM en
 * `localStorage`, y del `postMessage` de Chatwoot solo el número de la
 * conversación, con el origen exacto de la bandeja y la ventana padre como
 * fuente (`conversacionDelMensaje`). Ese número lo comprueba el servidor
 * contra Chatwoot y la cuenta antes de enseñar o marcar nada.
 *
 * Se refresca sola cada 60 s con la pestaña visible (decisión del usuario,
 * ), salvo con el formulario de marca abierto: así no se mueve lo
 * que la asesora está escribiendo. Va con `refrescoAutomatico` y no con
 * `recurso()` porque dentro de Chatwoot no hay usuario cargado y la caché no
 * guarda nada sin él.
 */
@Component({
  selector: 'app-chatwoot-respuestas-ia',
  standalone: true,
  imports: [SELECTOR_CRM, IconoComponent, CargandoMarcaComponent, AparecerDirective],
  templateUrl: './chatwoot-respuestas-ia.component.html',
  styleUrl: './chatwoot-respuestas-ia.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChatwootRespuestasIaComponent implements OnInit, OnDestroy {
  private servicio = inject(ChatwootRespuestasIaService);
  private entorno = inject(ENTORNO_CHATWOOT_RESPUESTAS_IA);

  readonly estado = signal<Estado>('esperando');
  readonly vista = signal<RespuestasIaChatwoot | null>(null);
  /** Las respuestas que se enseñan: solo las de la conversación abierta, la más reciente primero. */
  readonly respuestas = signal<RespuestaIaVista[]>([]);
  readonly mensajeError = signal('');
  readonly faltaCuenta = signal(false);
  /** Respuesta con el formulario de marca abierto. */
  readonly marcando = signal<number | null>(null);
  readonly guardando = signal(false);
  readonly errorFormulario = signal('');
  readonly avisoMarca = signal('');
  /** Hora (ISO) de las respuestas a la vista si el último refresco falló; vacío si están al día. */
  readonly sinActualizarDesde = signal('');

  readonly categorias = CATEGORIAS_CORRECCION_IA;
  readonly nombreCategoria = NOMBRE_CATEGORIA_CORRECCION_IA;
  readonly largoMin = LARGO_COMENTARIO_CORRECCION_MIN;
  readonly largoMax = LARGO_COMENTARIO_CORRECCION_MAX;
  readonly rutaPanel = RUTA_RESPUESTAS_IA_PANEL;
  readonly hora = horaNegocio;

  private conversacion: number | null = null;
  private peticion: Subscription | null = null;
  private temporizadores: ReturnType<typeof setTimeout>[] = [];
  /** Cuándo llegó la última vista buena, para el aviso de refresco fallido. */
  private recibidaEn = '';
  private readonly refresco = refrescoAutomatico(() => this.cargar(true), {
    pausar: () => this.marcando() !== null || this.guardando(),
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

  /** El número de la conversación abierta en Chatwoot (para la cabecera). */
  numeroConversacion(): number | null {
    return this.conversacion;
  }

  recargar(): void {
    if (this.conversacion !== null) this.cargar();
  }

  entrar(): void {
    globalThis.open('/entrar', '_blank', 'noopener');
  }

  //**** Marcar ****//

  abrirMarca(item: RespuestaIaVista): void {
    this.errorFormulario.set('');
    this.marcando.set(this.marcando() === item.mensajeId ? null : item.mensajeId);
  }

  /**
   * Marca la respuesta para corregir, o sustituye su marca. Solo viajan la
   * conversación abierta en Chatwoot, el número de la respuesta, la categoría y
   * qué debía decir.
   */
  guardarMarca(evento: Event, item: RespuestaIaVista): void {
    evento.preventDefault();
    const conversacion = this.conversacion;
    if (this.guardando() || conversacion === null || item.conversacion !== conversacion || !this.vista()?.puedeMarcar) return;
    const datos = new FormData(evento.target as HTMLFormElement);
    const categoria = campo(datos, 'categoria');
    const comentario = campo(datos, 'comentario');
    const motivo = errorMarca(categoria, comentario);
    if (motivo !== null || !esCategoriaCorreccion(categoria)) {
      this.errorFormulario.set(motivo ?? 'Elige qué pasó.');
      return;
    }
    this.guardando.set(true);
    this.errorFormulario.set('');
    const yaMarcada = item.marca !== null;
    this.servicio
      .marcar(item.mensajeId, { conversacion, categoria, comentario })
      .subscribe({
        next: marca => {
          this.guardando.set(false);
          // Si mientras tanto Chatwoot cambió de conversación, la marca quedó guardada pero no se pinta aquí.
          if (this.conversacion !== conversacion) return;
          this.respuestas.update(lista => lista.map(r => (r.mensajeId === item.mensajeId ? { ...r, marca } : r)));
          this.marcando.set(null);
          this.avisoMarca.set(
            yaMarcada ? 'Marca cambiada: vuelve a la cola de correcciones.' : 'Marcada para corregir: quedó en la cola de correcciones.',
          );
        },
        error: (error: unknown) => {
          this.guardando.set(false);
          if (error instanceof SinSesion || (esErrorApi(error) && error.estado === 401)) {
            this.estado.set('sin_sesion');
            return;
          }
          if (esErrorApi(error) && error.estado === 403) {
            this.errorFormulario.set('Tu usuario del CRM no tiene permiso para marcar respuestas de la IA. Pídelo a administración.');
            return;
          }
          this.errorFormulario.set(esErrorApi(error) ? error.mensaje : 'No pudimos guardar la marca. Vuelve a intentarlo.');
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

  /** Otra conversación: nada de la anterior queda a la vista mientras carga la nueva. */
  private abrir(conversacion: number): void {
    this.conversacion = conversacion;
    this.vista.set(null);
    this.respuestas.set([]);
    this.marcando.set(null);
    this.errorFormulario.set('');
    this.avisoMarca.set('');
    this.sinActualizarDesde.set('');
    this.cargar();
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
        if (this.conversacion !== conversacion) return;
        this.refresco.termino(true);
        if (vista.conversacion !== conversacion) {
          // No debería pasar (el servidor responde por la que se pidió): mejor nada que otra conversación.
          this.vista.set(null);
          this.respuestas.set([]);
          this.mensajeError.set('Lo que llegó del CRM no es de esta conversación. Vuelve a intentarlo.');
          this.estado.set('error');
          return;
        }
        this.vista.set(vista);
        this.respuestas.set(respuestasDe(vista, conversacion));
        this.recibidaEn = new Date().toISOString();
        this.sinActualizarDesde.set('');
        this.estado.set('lista');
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
        if (this.vista() !== null && !sinAcceso) {
          this.sinActualizarDesde.set(this.recibidaEn);
          return;
        }
        this.sinActualizarDesde.set('');
        this.vista.set(null);
        this.respuestas.set([]);
        this.faltaCuenta.set(esErrorApi(error) && error.detalles.some(d => d.campo === 'cuenta'));
        this.mensajeError.set(this.textoError(error));
        this.estado.set('error');
      },
    });
  }

  private textoError(error: unknown): string {
    if (!esErrorApi(error)) return 'No pudimos cargar las respuestas de la IA. Vuelve a intentarlo.';
    if (error.estado === 403) return 'Tu usuario del CRM no tiene permiso para ver las respuestas de la IA. Pídelo a administración.';
    if (error.detalles.some(d => d.campo === 'cuenta')) return 'Elige en el CRM el negocio con la que trabajas y vuelve a intentarlo.';
    return error.mensaje;
  }

  private programar(trabajo: () => void): void {
    this.temporizadores.push(setTimeout(trabajo, ESPERA_CONTEXTO_MS));
  }
}
