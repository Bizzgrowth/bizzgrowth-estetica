import { ChangeDetectionStrategy, Component, HostBinding, Input, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { origenDeTitulo } from '../panel/ia/transparencia/origen-crm';
import type { Subscription } from 'rxjs';
import { CargandoMarcaComponent } from '../../core/shared/components/cargando-marca/cargando-marca.component';
import { AparecerDirective } from '../../core/shared/components/cargando-marca/aparecer.directive';
import { IconoComponent } from '../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../core/shared/services/api.service';
import { SinSesion } from '../../core/shared/utilidades/paginas-chatwoot';
import { refrescoAutomatico } from '../chatwoot-pipeline/refresco-automatico';
import { ChatwootPromptIaService } from './chatwoot-prompt-ia.service';
import {
  ESTADOS_CEREBRO,
  GRUPOS_CEREBRO,
  NOMBRE_GRUPO,
  NOMBRE_MODO,
  NOMBRE_ORIGEN_BLOQUE,
  NOMBRE_TONO,
  horaNegocioCorta,
  pesos,
  type PromptIaVista,
} from './prompt-ia';

type Estado = 'cargando' | 'sin_sesion' | 'lista' | 'error';

/**
 * «Instrucciones de la IA»: las instrucciones con que está respondiendo la IA,
 * de solo lectura. Es la Dashboard App que registra
 * `ops/compose/prod/chatwoot/registrar-prompt-ia.sh` (`/chatwoot-prompt-ia`) y
 * la misma página dentro del panel (`/panel/prompt-ia`, con `data.enPanel`).
 *
 * Enseña las instrucciones por secciones, lo que cambia en cada mensaje, las
 * reglas fijas que mandan sobre el modelo y el cerebro. No tiene ni un control
 * para cambiar nada: lo editable se cambia en el módulo de IA del CRM.
 *
 * Mismo patrón que las otras pestañas de Chatwoot: sin `authGuard` dentro del
 * iframe (no se puede mandar a `/entrar` ahí), la sesión del CRM en
 * `localStorage` y la pantalla «inicia sesión» que abre el login en otra
 * pestaña y se recarga sola al volver la sesión. El permiso lo exige la API
 * (`ia:gestionar`).
 *
 * Sin botón «Recargar» (decisión del usuario): se refresca sola
 * cada 60 s con la pestaña visible (`refrescoAutomatico`, porque dentro de
 * Chatwoot no hay usuario cargado y la caché de `recurso()` no aplica). Si un
 * refresco falla, lo que había se queda a la vista con la hora de consulta.
 */
@Component({
  selector: 'app-chatwoot-prompt-ia',
  standalone: true,
  imports: [IconoComponent, CargandoMarcaComponent, AparecerDirective, NgTemplateOutlet, RouterLink],
  templateUrl: './chatwoot-prompt-ia.component.html',
  styleUrl: './chatwoot-prompt-ia.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChatwootPromptIaComponent implements OnInit, OnDestroy {
  private servicio = inject(ChatwootPromptIaService);
  private ruta = inject(ActivatedRoute, { optional: true });

  /**
   * Dentro del panel no ocupa toda la ventana (en Chatwoot, sí). Vive en
   * «Inteligencia artificial › Qué ve la IA», que la
   * monta con `[enPanel]="true"`; `data.enPanel` de la ruta sigue valiendo.
   */
  @HostBinding('class.en-panel') @Input() enPanel = this.ruta?.snapshot?.data?.enPanel === true;

  readonly estado = signal<Estado>('cargando');
  readonly vista = signal<PromptIaVista | null>(null);
  readonly mensajeError = signal('');
  readonly faltaCuenta = signal(false);
  /** Falló un refresco con el prompt a la vista: se deja y se dice de cuándo es. */
  readonly sinActualizar = signal(false);

  readonly estados = ESTADOS_CEREBRO;
  readonly grupos = GRUPOS_CEREBRO;
  readonly nombreGrupo = NOMBRE_GRUPO;
  readonly hora = horaNegocioCorta;
  readonly pesos = pesos;
  /** Cómo se escriben los marcadores del prompt (no se puede poner tal cual en la plantilla). */
  readonly llaves = '{{ … }}';

  private peticion: Subscription | null = null;
  private readonly refresco = refrescoAutomatico(() => this.cargar(true));

  ngOnInit(): void {
    globalThis.addEventListener('storage', this.alCambiarSesion);
    this.cargar();
  }

  ngOnDestroy(): void {
    globalThis.removeEventListener('storage', this.alCambiarSesion);
    this.peticion?.unsubscribe();
  }

  recargar(): void {
    this.cargar();
  }

  entrar(): void {
    globalThis.open('/entrar', '_blank', 'noopener');
  }

  /**
   * De dónde sale un bloque, en palabras, y en qué sección de «Inteligencia
   * artificial» se cambia si viene del CRM (o es su valor por defecto). Sin
   * `origen`, no se dice nada: el panel no adivina.
   */
  origenDe(seccion: PromptIaVista['prompt']['secciones'][number]): { texto: string; ruta: string | null; titulo: string | null } {
    if (!seccion.origen) return { texto: '', ruta: null, titulo: null };
    const texto = NOMBRE_ORIGEN_BLOQUE[seccion.origen] ?? '';
    if (seccion.origen === 'codigo') return { texto, ruta: null, titulo: null };
    const o = origenDeTitulo(seccion.titulo);
    return { texto, ruta: o.ruta, titulo: o.titulo };
  }

  /** «Copiar las instrucciones completas»: en el celular, seleccionar un texto largo es incómodo. */
  readonly copiado = signal(false);

  copiar(texto: string): void {
    const portapapeles = globalThis.navigator?.clipboard;
    if (!portapapeles) return;
    void portapapeles.writeText(texto).then(
      () => {
        this.copiado.set(true);
        setTimeout(() => this.copiado.set(false), 2500);
      },
      () => undefined,
    );
  }

  nombreModo(modo: string): string {
    return NOMBRE_MODO[modo] ?? modo;
  }

  nombreTono(tono: string): string {
    return NOMBRE_TONO[tono] ?? tono;
  }

  private readonly alCambiarSesion = (evento: StorageEvent): void => {
    if (evento.key === 'crm.accessToken' && evento.newValue && this.estado() === 'sin_sesion') this.cargar();
  };

  /** `enFondo`: el refresco automático, sin el velo global de carga. */
  private cargar(enFondo = false): void {
    this.peticion?.unsubscribe();
    this.refresco.empezo();
    if (this.vista() === null) this.estado.set('cargando');
    this.faltaCuenta.set(false);
    this.peticion = (enFondo ? this.servicio.vista(true) : this.servicio.vista()).subscribe({
      next: vista => {
        this.vista.set(vista);
        this.sinActualizar.set(false);
        this.estado.set('lista');
        this.refresco.termino(true);
      },
      error: (error: unknown) => {
        if (error instanceof SinSesion || (esErrorApi(error) && error.estado === 401)) {
          this.vista.set(null);
          this.estado.set('sin_sesion');
          // Sin sesión no hay nada que refrescar: la vuelve a pedir el evento `storage`.
          this.refresco.detener();
          return;
        }
        this.refresco.termino(false);
        // Un refresco que falla por la red o el servidor no borra lo que se ve:
        // queda con su hora de consulta. Sin permiso o sin cuenta, sí (ya no es suyo).
        const sinAcceso = esErrorApi(error) && (error.estado === 403 || error.detalles.some(d => d.campo === 'cuenta'));
        if (this.vista() !== null && !sinAcceso) {
          this.sinActualizar.set(true);
          return;
        }
        this.sinActualizar.set(false);
        this.vista.set(null);
        this.faltaCuenta.set(esErrorApi(error) && error.detalles.some(d => d.campo === 'cuenta'));
        this.mensajeError.set(this.textoError(error));
        this.estado.set('error');
      },
    });
  }

  private textoError(error: unknown): string {
    if (!esErrorApi(error)) return 'No pudimos cargar las instrucciones de la IA. Vuelve a intentarlo.';
    if (error.estado === 403) {
      return 'Tu usuario del CRM no tiene permiso para ver las instrucciones de la IA. Lo ve quien gestiona el módulo «Inteligencia artificial».';
    }
    if (error.detalles.some(d => d.campo === 'cuenta')) return 'Elige en el CRM el negocio con la que trabajas y vuelve a intentarlo.';
    return error.mensaje;
  }
}
