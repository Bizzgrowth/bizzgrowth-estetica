import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { rolDeCuentaDe, type RolDeCuenta, type UsuarioVista } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { UsuariosService } from '../../../core/shared/services/usuarios.service';
import { rolOtorgable, rolesQuePuedeDar, sesionDeUnNegocio } from './roles-negocio';
import { SelectorRolCuentaComponent } from './selector-rol-cuenta.component';

/**
 * Cambiar el rol de una persona del equipo.
 *
 * Una cuenta, un rol: se elige
 * uno de la lista y sustituye al que tenía; cada opción dice qué módulos y
 * acciones trae. No hay casillas para sumar o quitar permisos ni roles. Se
 * guarda con `POST /api/roles/usuario/:id` (`{ roles: [codigo] }`), que va con
 * el permiso de Usuarios.
 *
 * Solo se ofrecen los roles del equipo que esta sesión puede dar. Si la
 * persona tiene un rol que esta sesión no puede quitar (Gestión del negocio,
 * Supervisión o Auditoría para Administración), se muestra ese rol y no se
 * puede cambiar: el servidor lo rechazaría (`casos-roles.ts`). Gestión de la
 * negocio da y quita cualquier rol del negocio a su equipo.
 *
 * Mismo aspecto que el grupo «Rol de la cuenta» de «Nuevo usuario».
 */
@Component({
  selector: 'app-roles-negocio-usuario',
  standalone: true,
  imports: [MatDialogModule, MatButtonModule, MatProgressSpinnerModule, TranslateModule, IconoComponent, SelectorRolCuentaComponent],
  template: `
    <header class="cabecera">
      <h2 class="cabecera__titulo" mat-dialog-title>
        {{ 'USUARIOS.ROL_CUENTA.TITULO' | translate: { nombre: datos.usuario.nombreCompleto } }}
      </h2>
      <p class="cabecera__ayuda">{{ 'USUARIOS.ROL_CUENTA.AYUDA' | translate }}</p>
    </header>

    <mat-dialog-content class="crm-scroll">
      <div class="contenido">
        @if (cargando()) {
          <span class="crm-skeleton esqueleto"></span>
        } @else if (fallo()) {
          <p class="aviso aviso--error" role="alert">
            <app-icono nombre="alerta" [tamanoIcono]="18" />
            <span>{{ 'USUARIOS.ROL_CUENTA.ERROR_CARGAR' | translate }}</span>
          </p>
        } @else {
          @if (bloqueado()) {
            <p class="aviso" role="note" data-solo-direccion>
              <app-icono nombre="informacion" [tamanoIcono]="18" />
              <span>{{ 'USUARIOS.ROL_CUENTA.SOLO_DIRECCION_CAMBIA' | translate }}</span>
            </p>
          }
          <app-selector-rol-cuenta
            [roles]="opciones()"
            [elegido]="elegido()"
            [bloqueado]="bloqueado()"
            [etiqueta]="'USUARIOS.ROL_CUENTA.ETIQUETA' | translate"
            (elegir)="elegido.set($event)"
          />
        }
      </div>
    </mat-dialog-content>

    <mat-dialog-actions class="acciones">
      <button matButton type="button" (click)="cerrar()">{{ 'APP.CANCELAR' | translate }}</button>
      <!-- Envoltura «boton»: la ruedita de «guardando» queda centrada con el
           texto (Material mete el contenido en su propia etiqueta). -->
      <button
        matButton="filled"
        type="button"
        data-guardar
        [disabled]="!puedeGuardar()"
        (click)="guardar()"
      >
        <span class="boton">
          @if (guardando()) {
            <mat-spinner diameter="18" />
          }
          {{ 'APP.GUARDAR' | translate }}
        </span>
      </button>
    </mat-dialog-actions>
  `,
  styles: [
    `
      /* Misma cabecera que «Nuevo usuario»: título con su ayuda debajo. El
         título de Material trae relleno y una línea fantasma (::before) que
         aquí sobran. */
      .cabecera { padding: var(--crm-e5) var(--crm-e5) var(--crm-e4); }
      .cabecera .cabecera__titulo { margin: 0; padding: 0; font-size: 1.25rem; font-weight: 700; line-height: 1.3; color: var(--crm-texto-titulo); }
      .cabecera .cabecera__titulo::before { display: none; }
      .cabecera__ayuda { margin: var(--crm-e1) 0 0; font-size: 0.8125rem; line-height: 1.5; color: var(--crm-texto-suave); }

      .contenido { padding: var(--crm-e1) 0 var(--crm-e3); }
      .esqueleto { display: block; height: 8rem; }

      .aviso { display: flex; align-items: flex-start; gap: var(--crm-e2); margin: 0 0 var(--crm-e4); padding: var(--crm-e3); font-size: 0.8125rem; line-height: 1.45; color: var(--crm-info); background: var(--crm-info-fondo); border-radius: var(--crm-radio-m); }
      .aviso--error { color: var(--crm-aviso-error-texto); background: var(--crm-aviso-error-fondo); border: 1px solid var(--crm-aviso-error-borde); }
      .aviso app-icono { flex: none; margin-top: 1px; }

      .acciones { justify-content: flex-end; gap: var(--crm-e2); }
      .boton { display: inline-flex; align-items: center; justify-content: center; gap: var(--crm-e2); line-height: 1.25; white-space: nowrap; }
      .boton mat-spinner { display: inline-flex; flex: none; }
      /* En el celular, botones a lo ancho y «Guardar» arriba. */
      @media (max-width: 30rem) {
        .acciones { flex-direction: column-reverse; align-items: stretch; }
        .acciones button { width: 100%; margin: 0; }
      }
    `,
  ],
})
export class RolesNegocioUsuarioComponent implements OnInit {
  private usuarios = inject(UsuariosService);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private traductor = inject(TranslateService);
  private referencia = inject(MatDialogRef<RolesNegocioUsuarioComponent>);
  readonly datos = inject<{ usuario: UsuarioVista }>(MAT_DIALOG_DATA);

  private readonly puede = (permiso: Parameters<SesionService['puede']>[0]) => this.sesion.puede(permiso);
  /** la sesión es del negocio (Gestión del negocio da cualquier rol del negocio a su equipo). */
  private readonly deUnNegocio = sesionDeUnNegocio(this.sesion);
  /** Los roles del equipo que esta sesión puede dar. */
  private readonly ofrecidos = rolesQuePuedeDar(this.puede, true, this.deUnNegocio);

  /** El rol que tiene hoy (o `null` si no tiene uno de la lista). */
  readonly actual = signal<RolDeCuenta | null>(null);
  readonly elegido = signal<string | null>(null);
  readonly cargando = signal(true);
  readonly fallo = signal(false);
  readonly guardando = signal(false);

  /** Tiene un rol que esta sesión no puede quitar: se ve, pero no se cambia. */
  readonly bloqueado = computed(() => {
    const actual = this.actual();
    return actual !== null && !rolOtorgable(actual, this.puede, this.deUnNegocio);
  });

  /** Bloqueado, solo su rol; si no, los que esta sesión puede dar. */
  readonly opciones = computed<RolDeCuenta[]>(() => {
    const actual = this.actual();
    return this.bloqueado() && actual ? [actual] : this.ofrecidos;
  });

  readonly puedeGuardar = computed(
    () =>
      !this.cargando() &&
      !this.fallo() &&
      !this.guardando() &&
      !this.bloqueado() &&
      this.elegido() !== null &&
      this.elegido() !== this.actual()?.codigo,
  );

  ngOnInit(): void {
    this.usuarios.rolesDe(this.datos.usuario.id).subscribe({
      next: respuesta => {
        const actual = rolDeCuentaDe(this.datos.usuario.rol, respuesta.roles);
        this.actual.set(actual);
        this.elegido.set(actual?.codigo ?? null);
        this.cargando.set(false);
      },
      error: () => {
        this.cargando.set(false);
        this.fallo.set(true);
      },
    });
  }

  guardar(): void {
    const codigo = this.elegido();
    if (!codigo || !this.puedeGuardar()) return;
    this.guardando.set(true);
    this.usuarios.asignarRol(this.datos.usuario.id, codigo).subscribe({
      next: resultado => {
        this.guardando.set(false);
        this.notificador.exito(this.txt('USUARIOS.ROL_CUENTA.GUARDADO'));
        this.referencia.close(resultado.roles);
      },
      error: (error: unknown) => {
        this.guardando.set(false);
        this.notificador.error(error);
      },
    });
  }

  cerrar(): void {
    this.referencia.close();
  }

  private txt(clave: string): string {
    return String(this.traductor.instant(clave));
  }
}
