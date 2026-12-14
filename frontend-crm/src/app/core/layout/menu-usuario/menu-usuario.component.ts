import { ChangeDetectionStrategy, Component, ElementRef, Input, computed, inject, viewChild } from '@angular/core';
import { MatMenuModule } from '@angular/material/menu';
import { MatTooltipModule } from '@angular/material/tooltip';
import { RouterLink } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { rolDeCuentaPorCodigo } from '@bizzgrowth-crm/contratos';
import { AvatarComponent } from '../../shared/components/avatar/avatar.component';
import { IconoComponent } from '../../shared/components/icono/icono.component';
import { SesionService } from '../../shared/services/sesion.service';

/**
 * Etiqueta legible de cada rol, la misma de la lista de usuarios
 * (`formato.ts`). La usa también «Mi cuenta», para que los sitios digan lo
 * mismo.
 */
export { ETIQUETA_ROL } from '../../shared/utilidades/formato';
import { ETIQUETA_ROL } from '../../shared/utilidades/formato';

/**
 * Quién está trabajando, al pie del sidebar.
 *
 * Antes vivía en la esquina del topbar. Bajarlo al sidebar deja el topbar
 * libre para la miga de pan y junta en la columna azul todo lo que es «la
 * aplicación»: marca, secciones y sesión. El menú se abre hacia arriba porque
 * el botón está pegado al borde inferior de la pantalla.
 *
 * La cuenta activa ya no se muestra en el menú (pedido del usuario,
 * ): con una sola negocio solo era ruido.
 *
 * «Mi cuenta» (`/panel/ajustes`) se abre desde aquí: el encabezado del menú,
 * con la persona, es el enlace (salió del sidebar). El avatar
 * muestra la foto que subió en «Mi cuenta» si la hay (066).
 */
@Component({
  selector: 'app-menu-usuario',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatMenuModule, MatTooltipModule, RouterLink, TranslateModule, AvatarComponent, IconoComponent],
  templateUrl: './menu-usuario.component.html',
  styleUrl: './menu-usuario.component.scss',
})
export class MenuUsuarioComponent {
  private sesion = inject(SesionService);

  /** Con la barra plegada solo queda el avatar; el nombre va en el tooltip. */
  @Input() plegada = false;

  readonly usuario = computed(() => this.sesion.usuario());

  private readonly disparador = viewChild<ElementRef<HTMLButtonElement>>('disparador');

  /**
   * El menú mide lo mismo que el botón del avatar (pedido del usuario,
   * ), así se lee como su continuación. Con la barra plegada el
   * botón es solo el avatar y el menú conserva su ancho mínimo.
   */
  igualarAncho(): void {
    if (this.plegada) return;
    const ancho = this.disparador()?.nativeElement.getBoundingClientRect().width;
    const panel = document.querySelector<HTMLElement>('.menu-usuario-panel');
    if (!ancho || !panel) return;
    panel.style.width = `${ancho}px`;
    panel.style.maxWidth = 'none';
  }

  /** «Dirección de plataforma», «Administración de plataforma» o, en el equipo, el nombre de su rol («Profesional»). */
  readonly etiquetaRol = computed(() => {
    const usuario = this.usuario();
    if (!usuario?.rol) return '';
    if (usuario.rol === 'user' && usuario.rolNegocio) return rolDeCuentaPorCodigo(usuario.rolNegocio)?.nombre ?? ETIQUETA_ROL['user']!;
    return ETIQUETA_ROL[usuario.rol] ?? usuario.rol;
  });

  /**
   * Cierra la sesión mostrando la despedida.
   *
   * La revocación en el backend arranca de inmediato: la animación no puede
   * retrasar el cierre real, solo acompañarlo. Si algo fallara en la petición,
   * la sesión local ya está limpia y la navegación ocurre igual.
   */
  salir(): void {
    this.sesion.salir()?.subscribe({ error: () => undefined });
    this.sesion.marcarSalida();
  }
}
