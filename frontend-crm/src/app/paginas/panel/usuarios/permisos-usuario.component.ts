import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { TranslateModule } from '@ngx-translate/core';
import type { UsuarioVista } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { UsuariosService } from '../../../core/shared/services/usuarios.service';
import { MODULOS_PANEL } from '../../../core/shared/utilidades/modulos-panel';
import { nombreRolDeCuenta } from './roles-negocio';

/**
 * Qué módulos ve una persona: un permiso por módulo (079). Si no tiene el
 * permiso de un módulo, el módulo no existe para ella, ni en el panel ni en la
 * API.
 *
 * El distintivo dice el rol de la cuenta. Para el equipo los módulos
 * salen de su rol de negocio, así que se piden sus
 * permisos efectivos al servidor (`GET /api/roles/usuario/:id`, la misma regla
 * de la guardia). Administración y Dirección los traen en la fila de la lista.
 */
@Component({
  selector: 'app-permisos-usuario',
  standalone: true,
  imports: [MatDialogModule, MatButtonModule, TranslateModule, IconoComponent],
  template: `
    <h2 mat-dialog-title class="titulo">Módulos de {{ datos.usuario.nombreCompleto }}</h2>

    <mat-dialog-content>
      <p class="resumen">
        <span class="crm-badge crm-badge--info">{{ etiquetaRol }}</span>
        @if (permisos()) {
          <span class="resumen__texto">
            <span class="crm-cifra">{{ cuantos() }}</span> de <span class="crm-cifra">{{ total }}</span> módulos
          </span>
        }
      </p>

      @if (fallo()) {
        <p class="resumen__texto" role="alert">No pudimos cargar sus módulos. Cierra y vuelve a abrir.</p>
      } @else if (permisos()) {
        <ul class="lista">
          @for (modulo of modulos(); track modulo.nombre) {
            <li class="permiso" [class.permiso--sin]="!modulo.tiene" [attr.data-modulo]="modulo.nombre">
              <app-icono [nombre]="modulo.tiene ? 'exito' : 'cerrar'" [tamanoIcono]="16" />
              <span>{{ modulo.nombre }}</span>
            </li>
          }
        </ul>
      }
    </mat-dialog-content>

    <mat-dialog-actions align="end">
      <button matButton="filled" mat-dialog-close>{{ 'APP.CERRAR' | translate }}</button>
    </mat-dialog-actions>
  `,
  styleUrl: './permisos-usuario.component.scss',
})
export class PermisosUsuarioComponent implements OnInit {
  private usuarios = inject(UsuariosService);
  readonly datos = inject<{ usuario: UsuarioVista }>(MAT_DIALOG_DATA);

  readonly total = MODULOS_PANEL.length;
  /** Permisos efectivos; `null` mientras cargan. */
  readonly permisos = signal<readonly string[] | null>(null);
  readonly fallo = signal(false);

  get etiquetaRol(): string {
    return nombreRolDeCuenta(this.datos.usuario);
  }

  readonly modulos = computed(() => {
    const tiene = new Set(this.permisos() ?? []);
    return MODULOS_PANEL.map(modulo => ({ nombre: modulo.nombre, tiene: tiene.has(modulo.permiso) }));
  });

  readonly cuantos = computed(() => this.modulos().filter(modulo => modulo.tiene).length);

  ngOnInit(): void {
    if (this.datos.usuario.rol !== 'user') {
      this.permisos.set(this.datos.usuario.permisos);
      return;
    }
    this.usuarios.rolesDe(this.datos.usuario.id).subscribe({
      next: respuesta => this.permisos.set(respuesta.permisos ?? []),
      error: () => this.fallo.set(true),
    });
  }
}
