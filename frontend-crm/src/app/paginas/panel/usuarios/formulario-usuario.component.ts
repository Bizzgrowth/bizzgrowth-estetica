import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { rolDeCuentaPorCodigo } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { UsuariosService } from '../../../core/shared/services/usuarios.service';
import { AyudaComponent } from '../../../core/shared/components/ayuda/ayuda.component';
import { generarContrasenaTemporal } from './generar-contrasena';
import { rolesQuePuedeDar, sesionDeUnNegocio } from './roles-negocio';
import { SelectorRolCuentaComponent } from './selector-rol-cuenta.component';

/**
 * Alta de usuario.
 *
 * Una cuenta, un rol: se elige
 * un solo rol de la lista y cada opción dice qué módulos y acciones trae. No
 * hay casillas para sumar o quitar permisos ni roles. Solo se ofrecen los roles
 * que esta sesión puede dar: el backend rechaza lo demás, y presentar opciones
 * que van a fallar es una trampa. Persona y rol se guardan en una sola llamada
 * (`POST /api/usuarios` con `roles: [codigo]`).
 *
 * La contraseña temporal la genera el CRM (16 caracteres, aleatoria) y la persona la cambia al entrar.
 *
 * Rediseño: grupos con el campo estándar del CRM
 * (`leads/_campo.scss`), etiqueta visible arriba y dos columnas donde caben.
 */
@Component({
  selector: 'app-formulario-usuario',
  standalone: true,
  imports: [ReactiveFormsModule, MatDialogModule, MatButtonModule, MatProgressSpinnerModule, TranslateModule, IconoComponent, AyudaComponent, SelectorRolCuentaComponent],
  template: `
    <header class="cabecera">
      <h2 class="cabecera__titulo" mat-dialog-title>{{ 'USUARIOS.FORM.TITULO' | translate }}</h2>
      <p class="cabecera__ayuda">Entra con su correo y una contraseña temporal que se genera sola.</p>
    </header>

    <mat-dialog-content class="crm-scroll">
      <form id="formulario-usuario" [formGroup]="formulario" class="formulario" novalidate (ngSubmit)="guardar()">
        @if (errorGeneral()) {
          <p class="formulario__error" role="alert">
            <app-icono nombre="alerta" [tamanoIcono]="18" />
            <span>{{ errorGeneral() }}</span>
          </p>
        }

        <fieldset class="grupo">
          <legend class="grupo__titulo">Datos de la persona</legend>
          <div class="grupo__rejilla crm-form-rejilla">
            <div class="campo" [class.campo--error]="invalido('nombreCompleto')">
              <label class="campo__etiqueta" for="usuario-nombre">{{ 'USUARIOS.FORM.NOMBRE_COMPLETO' | translate }}</label>
              <div class="campo__caja">
                <app-icono class="campo__icono" nombre="persona" [tamanoIcono]="18" />
                <input
                  id="usuario-nombre"
                  class="campo__control"
                  formControlName="nombreCompleto"
                  autocomplete="off"
                  placeholder="Nombre y apellido"
                  [attr.aria-invalid]="invalido('nombreCompleto')"
                  [attr.aria-describedby]="invalido('nombreCompleto') ? 'usuario-nombre-error' : null"
                />
              </div>
              @if (invalido('nombreCompleto')) {
                <p class="campo__error" id="usuario-nombre-error">
                  {{ mensajeServidor('nombreCompleto') || ('USUARIOS.FORM.NOMBRE_INVALIDO' | translate) }}
                </p>
              }
            </div>

            <div class="campo" [class.campo--error]="invalido('email')">
              <label class="campo__etiqueta" for="usuario-correo">{{ 'COMUN.CORREO' | translate }}</label>
              <div class="campo__caja">
                <app-icono class="campo__icono" nombre="correo" [tamanoIcono]="18" />
                <input
                  id="usuario-correo"
                  class="campo__control"
                  type="email"
                  formControlName="email"
                  autocomplete="off"
                  placeholder="nombre@correo.com"
                  [attr.aria-invalid]="invalido('email')"
                  [attr.aria-describedby]="invalido('email') ? 'usuario-correo-error' : null"
                />
              </div>
              @if (invalido('email')) {
                <p class="campo__error" id="usuario-correo-error">
                  {{ mensajeServidor('email') || ('CLIENTES.FORM.CORREO_INVALIDO' | translate) }}
                </p>
              }
            </div>
          </div>
        </fieldset>

        <fieldset class="grupo">
          <legend class="grupo__titulo">Acceso al CRM</legend>
          <div class="campo">
            <label class="campo__etiqueta" for="usuario-contrasena">{{ 'USUARIOS.FORM.CONTRASENA' | translate }}</label>
            <!-- QA #17: la contraseña sale oculta (se muestra con el ojo) y «Generar otra» y «Copiar» van en la
                 misma fila que el campo; en el celular bajan debajo, juntos. -->
            <div class="clave">
              <div class="campo__caja campo__caja--con-accion clave__caja">
                <app-icono class="campo__icono" nombre="candado" [tamanoIcono]="18" />
                <input
                  id="usuario-contrasena"
                  class="campo__control campo__control--clave"
                  readonly
                  formControlName="contrasena"
                  autocomplete="off"
                  aria-describedby="usuario-contrasena-pista"
                  [type]="verClave() ? 'text' : 'password'"
                />
                <button
                  type="button"
                  class="campo__accion"
                  data-ver-clave
                  [attr.aria-pressed]="verClave()"
                  [attr.aria-label]="verClave() ? 'Ocultar la contraseña' : 'Mostrar la contraseña'"
                  [title]="verClave() ? 'Ocultar' : 'Mostrar'"
                  (click)="verClave.set(!verClave())"
                >
                  <app-icono [nombre]="verClave() ? 'ojo-cerrado' : 'ojo'" [tamanoIcono]="18" />
                </button>
              </div>
              <div class="clave__acciones">
                <button matButton="outlined" type="button" data-generar (click)="generarOtra()">
                  <span class="boton"><app-icono nombre="refrescar" [tamanoIcono]="18" />Generar otra</span>
                </button>
                <button matButton="outlined" type="button" data-copiar (click)="copiar()">
                  <span class="boton"><app-icono [nombre]="copiada() ? 'exito' : 'copiar'" [tamanoIcono]="18" />{{ copiada() ? 'Copiada' : 'Copiar' }}</span>
                </button>
              </div>
            </div>
            <p class="campo__pista" id="usuario-contrasena-pista">Se genera sola. Entrégasela a la persona: la cambia al entrar.</p>
          </div>
        </fieldset>

        <fieldset class="grupo" data-grupo-rol>
          <legend class="grupo__titulo">{{ 'USUARIOS.ROL_CUENTA.ETIQUETA' | translate }}</legend>
          <!-- la (?) va al lado del texto, no dentro de la leyenda (el lector la sumaría al nombre del grupo). -->
          <div class="grupo__ayuda-fila">
            <p class="grupo__ayuda" id="usuario-rol-ayuda">{{ 'USUARIOS.ROL_CUENTA.AYUDA' | translate }}</p>
            <app-ayuda data-ayuda-rol tema="qué rol elegir" [texto]="'USUARIOS.ROL_CUENTA.AYUDA_ELEGIR' | translate" />
          </div>
          <app-selector-rol-cuenta
            [roles]="roles"
            [elegido]="formulario.controls.rolCuenta.value || null"
            [invalido]="invalido('rolCuenta')"
            [etiqueta]="'USUARIOS.ROL_CUENTA.ETIQUETA' | translate"
            (elegir)="elegirRol($event)"
          />
          @if (invalido('rolCuenta')) {
            <p class="grupo__error" role="alert" data-rol-error>
              {{ mensajeServidor('rolCuenta') || ('USUARIOS.ROL_CUENTA.FALTA' | translate) }}
            </p>
          }
          @if (deUnNegocio) {
            <p class="grupo__ayuda grupo__ayuda--pie" data-solo-negocio>{{ 'USUARIOS.ROL_CUENTA.SOLO_NEGOCIO' | translate }}</p>
          } @else if (hayOcultos) {
            <p class="grupo__ayuda grupo__ayuda--pie" data-solo-direccion>{{ 'USUARIOS.ROL_CUENTA.SOLO_DIRECCION' | translate }}</p>
          }
        </fieldset>
      </form>
    </mat-dialog-content>

    <mat-dialog-actions class="acciones">
      <button matButton type="button" (click)="cancelar()">{{ 'APP.CANCELAR' | translate }}</button>
      <!-- La envoltura «boton» centra el icono (o la ruedita) con el texto:
           Material mete el contenido en su propia etiqueta, donde el icono en
           línea quedaba apoyado en la línea base, más arriba que el texto. -->
      <button matButton="filled" type="submit" form="formulario-usuario" data-crear [disabled]="guardando()">
        <span class="boton">
          @if (guardando()) {
            <mat-spinner diameter="18" />
          } @else {
            <app-icono nombre="mas" [tamanoIcono]="18" />
          }
          Crear usuario
        </span>
      </button>
    </mat-dialog-actions>
  `,
  styleUrl: './formulario-usuario.component.scss',
})
export class FormularioUsuarioComponent {
  private traductor = inject(TranslateService);
  private fb = inject(FormBuilder);
  private usuarios = inject(UsuariosService);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private referencia = inject(MatDialogRef<FormularioUsuarioComponent>);

  readonly guardando = signal(false);
  readonly errorGeneral = signal('');
  readonly copiada = signal(false);
  /** QA #17: la contraseña temporal se ve solo si se pide (puede haber alguien mirando la pantalla). */
  readonly verClave = signal(false);
  /**
   * Ya se intentó crear. Un campo vacío no es error hasta entonces (estándar
   * de campo); un valor mal escrito sí, al salir del campo.
   */
  private readonly intentoEnviar = signal(false);
  /**
   * la sesión es del negocio (Gestión del negocio). Solo se ofrecen los roles del negocio, todos: crea a
   * las personas de su equipo, nunca Dirección ni Administración.
   */
  readonly deUnNegocio = sesionDeUnNegocio(this.sesion);
  /** Los roles que esta sesión puede dar, en el orden de la lista. */
  readonly roles = rolesQuePuedeDar(permiso => this.sesion.puede(permiso), this.deUnNegocio, this.deUnNegocio);
  /** Hay roles que solo da Dirección y no se ofrecen aquí: se dice para que nadie los busque. */
  readonly hayOcultos = this.roles.length < rolesQuePuedeDar(() => true).length;

  readonly formulario = this.fb.nonNullable.group({
    nombreCompleto: [
      '',
      [Validators.required.bind(Validators), Validators.minLength.bind(Validators)(3)],
    ],
    email: ['', [Validators.required.bind(Validators), Validators.email.bind(Validators)]],
    // Sin rol por defecto: quien crea la cuenta lo elige a conciencia.
    rolCuenta: ['', [Validators.required.bind(Validators)]],
    // Temporal: la genera el CRM, no se escribe (la persona la cambia al entrar).
    contrasena: [generarContrasenaTemporal(), [Validators.required.bind(Validators)]],
  });

  generarOtra(): void {
    this.formulario.controls.contrasena.setValue(generarContrasenaTemporal());
    this.copiada.set(false);
  }

  copiar(): void {
    const clave = this.formulario.controls.contrasena.value;
    const portapapeles = globalThis.navigator?.clipboard;
    const fallo = () => this.notificador.error(null, 'No se pudo copiar: selecciónala y cópiala a mano.');
    if (!portapapeles) return fallo();
    portapapeles.writeText(clave).then(() => this.copiada.set(true), fallo);
  }

  elegirRol(codigo: string): void {
    const control = this.formulario.controls.rolCuenta;
    control.setValue(codigo);
    control.markAsTouched();
  }

  invalido(campo: keyof typeof this.formulario.controls): boolean {
    const control = this.formulario.controls[campo];
    if (!control.invalid) return false;
    if (this.intentoEnviar()) return true;
    return control.touched && !control.hasError('required');
  }

  mensajeServidor(campo: keyof typeof this.formulario.controls): string {
    const errores = this.formulario.controls[campo].errors;
    return typeof errores?.servidor === 'string' ? errores.servidor : '';
  }

  guardar(): void {
    this.intentoEnviar.set(true);
    if (this.formulario.invalid || this.guardando()) {
      this.formulario.markAllAsTouched();
      return;
    }
    const crudo = this.formulario.getRawValue();
    const rol = rolDeCuentaPorCodigo(crudo.rolCuenta);
    if (!rol) return;
    this.errorGeneral.set('');
    this.guardando.set(true);

    this.usuarios
      .crear({
        nombreCompleto: crudo.nombreCompleto.trim(),
        email: crudo.email.trim().toLowerCase(),
        contrasena: crudo.contrasena,
        rol: rol.plataforma,
        // Un `user` pertenece a la cuenta activa; owner y admin no tienen una.
        cuentaId: rol.plataforma === 'user' ? this.sesion.cuentaId() : null,
        // Su único rol de negocio, en la misma llamada.
        roles: rol.negocio ? [rol.negocio] : [],
      })
      .subscribe({
        next: usuario => {
          this.guardando.set(false);
          this.notificador.exito(this.txt('USUARIOS.CREADO'));
          this.referencia.close(usuario);
        },
        error: (fallo: unknown) => {
          this.guardando.set(false);
          if (!esErrorApi(fallo)) {
            this.errorGeneral.set(this.txt('USUARIOS.FORM.ERROR_CREAR'));
            return;
          }
          for (const detalle of fallo.detalles) {
            // El servidor llama `roles` a lo que aquí es el rol de la cuenta.
            const control = this.formulario.get(detalle.campo === 'roles' || detalle.campo === 'rol' ? 'rolCuenta' : detalle.campo);
            if (control) control.setErrors({ servidor: detalle.mensaje });
          }
          this.errorGeneral.set(fallo.mensaje);
        },
      });
  }

  cancelar(): void {
    this.referencia.close();
  }

  /** Texto traducido, para los mensajes que no salen de una plantilla. */
  private txt(clave: string, params?: Record<string, unknown>): string {
    return String(this.traductor.instant(clave, params));
  }
}
