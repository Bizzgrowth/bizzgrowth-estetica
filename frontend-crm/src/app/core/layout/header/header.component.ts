import { ChangeDetectionStrategy, Component, Input, computed, inject } from '@angular/core';
import { RouterModule } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { IconoComponent } from '../../shared/components/icono/icono.component';
import { recurso } from '../../shared/datos/recurso';
import { SesionService } from '../../shared/services/sesion.service';
import { SupervisionService } from '../../shared/services/supervision.service';

/** Un paso de la miga de pan. Rótulo por clave de i18n o literal, como el menú. */
export interface Miga {
  clave?: string;
  texto?: string;
  /** Solo los pasos que llevan a una pantalla. Un grupo del menú no es pantalla. */
  ruta?: string;
}

/** El saludo del Inicio: «Hola, Ana» y la línea de debajo (fecha, negocio y producto). */
export interface SaludoCabecera {
  nombre: string;
  linea: string;
}

/**
 * Topbar del panel: la miga de pan (en el Inicio, el saludo) y, a la derecha, el estado del agente de IA.
 *
 * Antes mostraba el nombre de la cuenta y el usuario. El usuario bajó al pie
 * del sidebar y la cuenta a su menú (ver `MenuUsuarioComponent`); aquí queda
 * dónde está la persona: Dashboard › grupo del menú › sección. Las migas las arma
 * el layout desde la misma lista del sidebar, así que el rótulo de la miga y
 * el del menú no pueden diferir. Con más de un negocio activa, a la derecha
 * va el nombre del negocio con la que se trabaja.
 */
@Component({
  selector: 'app-header',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterModule, TranslateModule, IconoComponent],
  templateUrl: './header.component.html',
  styleUrl: './header.component.scss',
})
export class HeaderComponent {
  @Input() migas: readonly Miga[] = [];
  /** Negocio con la que se trabaja; solo llega cuando hay más de una activa. */
  @Input() negocio: string | null = null;
  /** Solo en el Inicio: el saludo ocupa el lugar de la miga (que ahí sería solo «Inicio»). */
  @Input() saludo: SaludoCabecera | null = null;

  private readonly sesion = inject(SesionService);
  private readonly supervision = inject(SupervisionService);

  /** El estado del agente es del módulo «Inteligencia artificial» (`GET /api/agente/estado`, `ia:gestionar`). */
  readonly verAgente = computed(() => this.sesion.puede('ia:gestionar'));
  private readonly agente = recurso('cabecera:agente-estado', () => this.supervision.estadoAgente(), {
    cuando: this.verAgente,
  });

  /** «Agente IA activo» o «en pausa», leído del interruptor real del agente; null mientras no hay dato. */
  readonly estadoAgente = computed<'activo' | 'pausa' | null>(() => {
    const estado = this.agente.datos();
    if (!estado) return null;
    const pausado = estado.botPausadoGlobal || estado.cortesActivos.length > 0;
    return pausado ? 'pausa' : 'activo';
  });

  /**
   * QA (6): en el celular la miga entera no cabe y cortaba «Inteligencia artificial» en «Intelig…». Allí solo se
   * ve un enlace para volver a la pantalla de arriba («‹ Inteligencia artificial»): el paso con enlace más cercano antes
   * de la pantalla actual, sin contar «Dashboard». Sin ninguno (-1), se ve la casita y la pantalla actual.
   */
  get padre(): number {
    for (let i = this.migas.length - 2; i >= 1; i--) if (this.migas[i]!.ruta) return i;
    return -1;
  }
}
