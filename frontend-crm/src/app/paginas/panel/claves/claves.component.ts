import { ChangeDetectionStrategy, Component } from '@angular/core';
import { CabeceraPaginaComponent } from '../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { ServiciosClavesComponent } from './servicios-claves.component';

/**
 * «Proveedores y claves»: desde es una
 * sección de «Inteligencia artificial» (`/panel/ia/proveedores-y-claves`, grupo «Canal y
 * datos»); antes era «Servicios y claves» en `/panel/claves`, que ahora lleva
 * aquí. Solo con `ia:gestionar` (la guarda de la sección y la API exigen
 * lo mismo). Sale siempre en el menú: el estado, el saldo y su aviso se ven con
 * el permiso; probar o cambiar una clave pide además el código de seguridad
 * activo, y la pantalla lleva a activarlo. nginx no la deja enmarcar
 * (`X-Frame-Options: DENY`); dentro de Chatwoot está `/chatwoot-claves`.
 */
@Component({
  selector: 'app-claves',
  standalone: true,
  imports: [CabeceraPaginaComponent, ServiciosClavesComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-cabecera-pagina
      titulo="Proveedores y claves"
      descripcion="Los servicios externos que la IA usa para escribir, escuchar y hablar, y cómo cambiar sus claves. Las claves se guardan cifradas: solo se ven sus 4 últimos caracteres."
    />
    <app-servicios-claves />
  `,
})
export class ClavesComponent {}
