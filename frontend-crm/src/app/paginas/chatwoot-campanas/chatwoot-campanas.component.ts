import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import type { Subscription } from 'rxjs';
import { IconoComponent } from '../../core/shared/components/icono/icono.component';
import { DeslizableDirective } from '../../core/shared/components/deslizable/deslizable.directive';
import { esErrorApi } from '../../core/shared/services/api.service';
import { SesionService } from '../../core/shared/services/sesion.service';
import { SinSesion } from '../../core/shared/utilidades/paginas-chatwoot';
import { CampanasComponent } from '../panel/campanas/campanas.component';
import { PlantillasWhatsappComponent } from '../panel/campanas/plantillas-whatsapp.component';
import {
  LEYENDA_PLANTILLAS,
  NOTA_CATEGORIA,
  PESTANAS,
  RUTA_CAMPANAS_PANEL,
  estadoDeUsuario,
  type PestanaCampanas,
} from './campanas-chatwoot';
import { ChatwootCampanasService } from './chatwoot-campanas.service';
import { SegmentosGuardadosComponent } from './segmentos-guardados.component';

type Estado = 'cargando' | 'sin_sesion' | 'sin_permiso' | 'sin_cuenta' | 'error' | 'lista';

/**
 * «Campañas» dentro de Chatwoot (F-CW-CAMP): la
 * Dashboard App que registra `ops/compose/prod/chatwoot/registrar-campanas.sh`
 * (apagada hasta `MEJORAS_CAMPANAS=1`). Las asesoras «no se mueven» de
 * Chatwoot [ENT l.707–708].
 *
 * Es el módulo de campañas del CRM, no las campañas propias de Chatwoot (que
 * siguen apagadas; VAL). Tres pestañas, con las pantallas del panel tal
 * cual y las rutas del CRM de siempre:
 * - «Campañas»: la lista, el alcance, la aprobación (quien escribe no aprueba),
 *   su estado y el del envío, que sigue detrás de `CRM_ENVIO_CAMPANAS`
 *   (`CampanasComponent`, sin su barra de pestañas: aquí la da esta página);
 * - «Segmentos»: los guardados, su alcance de hoy y «Nuevo segmento»;
 * - «Plantillas»: las de WhatsApp con su categoría y su estado en Meta, y
 *   crearlas (`PlantillasWhatsappComponent`); lo que va a Meta sigue detrás de
 *   `MEJORAS_PLANTILLAS_META` y, si falta, la pantalla dice qué.
 *
 * Mismo patrón que «Servicios y claves» y «Respuestas de la IA»: sin
 * `authGuard` dentro del iframe, la sesión del CRM en `localStorage`
 * y, sin sesión, «inicia sesión» en una pestaña aparte, que se recarga sola al
 * volver. Antes de pintar nada se carga el usuario con sus permisos: las
 * pantallas del panel deciden con ellos qué botones enseñan. Chatwoot enseña la
 * pestaña a todas las personas de la cuenta: sin `campana:leer` se dice que no
 * hay permiso y no se pide nada más.
 */
@Component({
  selector: 'app-chatwoot-campanas',
  standalone: true,
  imports: [DeslizableDirective, IconoComponent, CampanasComponent, PlantillasWhatsappComponent, SegmentosGuardadosComponent],
  templateUrl: './chatwoot-campanas.component.html',
  styleUrl: './chatwoot-campanas.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChatwootCampanasComponent implements OnInit, OnDestroy {
  private servicio = inject(ChatwootCampanasService);
  private sesion = inject(SesionService);

  readonly estado = signal<Estado>('cargando');
  readonly pestana = signal<PestanaCampanas>('campanas');
  readonly mensajeError = signal('');

  readonly pestanas = PESTANAS;
  readonly rutaPanel = RUTA_CAMPANAS_PANEL;
  readonly leyenda = LEYENDA_PLANTILLAS;
  readonly notaCategoria = NOTA_CATEGORIA;

  private peticion: Subscription | null = null;

  ngOnInit(): void {
    globalThis.addEventListener('storage', this.alCambiarSesion);
    this.cargar();
  }

  ngOnDestroy(): void {
    globalThis.removeEventListener('storage', this.alCambiarSesion);
    this.peticion?.unsubscribe();
  }

  cargar(): void {
    this.peticion?.unsubscribe();
    this.estado.set('cargando');
    this.peticion = this.servicio.usuario().subscribe({
      next: usuario => this.estado.set(estadoDeUsuario(usuario, this.sesion.cuentaId())),
      error: (error: unknown) => {
        if (error instanceof SinSesion || (esErrorApi(error) && error.estado === 401)) {
          this.estado.set('sin_sesion');
          return;
        }
        this.mensajeError.set(esErrorApi(error) ? error.mensaje : 'No pudimos comprobar tu sesión del CRM. Vuelve a intentarlo.');
        this.estado.set('error');
      },
    });
  }

  elegir(pestana: PestanaCampanas): void {
    this.pestana.set(pestana);
  }

  /** Flechas izquierda y derecha entre pestañas (patrón de pestañas de WAI-ARIA). */
  moverPestana(evento: KeyboardEvent): void {
    if (evento.key !== 'ArrowRight' && evento.key !== 'ArrowLeft') return;
    evento.preventDefault();
    const indice = this.pestanas.findIndex(p => p.id === this.pestana());
    const paso = evento.key === 'ArrowRight' ? 1 : -1;
    const siguiente = this.pestanas[(indice + paso + this.pestanas.length) % this.pestanas.length];
    this.pestana.set(siguiente.id);
    const lista = (evento.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>(`[data-pestana="${siguiente.id}"]`);
    lista?.focus();
  }

  entrar(): void {
    globalThis.open('/entrar', '_blank', 'noopener');
  }

  private readonly alCambiarSesion = (evento: StorageEvent): void => {
    if (evento.key === 'crm.accessToken' && evento.newValue && this.estado() === 'sin_sesion') this.cargar();
  };
}
