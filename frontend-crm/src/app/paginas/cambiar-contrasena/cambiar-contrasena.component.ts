import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Router } from '@angular/router';
import { IconoComponent } from '../../core/shared/components/icono/icono.component';
import { LogotipoComponent } from '../../core/shared/components/logotipo/logotipo.component';
import { esErrorApi } from '../../core/shared/services/api.service';
import { PerfilService } from '../../core/shared/services/perfil.service';
import { esDesafioMfa, SesionService } from '../../core/shared/services/sesion.service';

/** Lo mismo que exige la API al cambiarla (`casos-perfil.ts`): de 12 a 200 caracteres. */
export const LARGO_CONTRASENA = { min: 12, max: 200 } as const;

/**
 * Cambiar la contraseña que puso otra persona, antes de cualquier otra pantalla.
 *
 * Gestión del negocio crea la cuenta con una contraseña inicial y se la pasa a la persona por cualquier canal: esa
 * contraseña sirve solo para entrar y cambiarla. Aquí llega quien entra con ella (la guarda de sesión y el interceptor
 * lo traen; la API responde 403 `contrasena_por_cambiar` a todo lo demás). Fuera del panel y sin menú, como «Activar el
 * código de seguridad». Al cambiarla, el CRM cierra las sesiones abiertas: la pantalla vuelve a entrar con la nueva y
 * lleva al panel (o al login, si la cuenta pide además el código de seguridad).
 */
@Component({
  selector: 'app-cambiar-contrasena',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, MatButtonModule, IconoComponent, LogotipoComponent],
  template: `
    <main class="cambiar">
      <section class="tarjeta" aria-labelledby="cambiar-titulo">
        <header class="cabecera">
          <span class="marca"><app-logotipo [tamano]="34" /></span>
          <h1 class="titulo" id="cambiar-titulo">Crea tu contraseña</h1>
          <p class="texto">
            La contraseña con la que entraste te la dio otra persona. Antes de seguir, cámbiala por una que solo sepas tú.
          </p>
        </header>

        <form class="formulario" [formGroup]="formulario" (ngSubmit)="guardar()" novalidate data-cambiar-contrasena>
          @if (error()) {
            <p class="formulario__error" role="alert" data-error>
              <app-icono nombre="alerta" [tamanoIcono]="18" />
              <span>{{ error() }}</span>
            </p>
          }

          <div class="campo">
            <label class="campo__etiqueta" for="clave-actual">Contraseña que te dieron</label>
            <input
              id="clave-actual"
              class="campo__control"
              [type]="ver() ? 'text' : 'password'"
              formControlName="actual"
              autocomplete="current-password"
              [attr.maxlength]="largo.max"
            />
          </div>

          <div class="campo">
            <label class="campo__etiqueta" for="clave-nueva">Contraseña nueva</label>
            <input
              id="clave-nueva"
              class="campo__control"
              [type]="ver() ? 'text' : 'password'"
              formControlName="nueva"
              autocomplete="new-password"
              [attr.maxlength]="largo.max"
              aria-describedby="clave-nueva-pista"
            />
            <small class="campo__pista" id="clave-nueva-pista">Mínimo {{ largo.min }} caracteres. Distinta de la que te dieron.</small>
          </div>

          <div class="campo">
            <label class="campo__etiqueta" for="clave-repetir">Repite la contraseña nueva</label>
            <input
              id="clave-repetir"
              class="campo__control"
              [type]="ver() ? 'text' : 'password'"
              formControlName="repetir"
              autocomplete="new-password"
              [attr.maxlength]="largo.max"
            />
          </div>

          <label class="ver">
            <input type="checkbox" [checked]="ver()" (change)="ver.set(!ver())" data-ver />
            Ver las contraseñas
          </label>

          <footer class="acciones">
            <button matButton type="button" data-salir (click)="salir()">Salir</button>
            <button matButton="filled" type="submit" [disabled]="guardando()" data-guardar>
              {{ guardando() ? 'Guardando…' : 'Guardar y entrar' }}
            </button>
          </footer>
        </form>
      </section>
    </main>
  `,
  styles: `
    /* Pantalla propia, como el login: ocupa la ventana y se desplaza por dentro. */
    .cambiar {
      display: grid;
      place-items: start center;
      height: 100dvh;
      overflow-y: auto;
      padding: var(--crm-e4);
      background-color: var(--crm-fondo);
    }
    .tarjeta {
      display: flex;
      flex-direction: column;
      gap: var(--crm-e5);
      width: 100%;
      max-width: 28rem;
      min-width: 0;
      margin-block: var(--crm-e6);
      padding: var(--crm-e6);
      border-radius: var(--crm-radio-l);
      background: var(--crm-superficie);
      border: 0.0625rem solid var(--crm-borde);
      box-shadow: var(--crm-sombra-m);
    }
    .cabecera {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: var(--crm-e2);
      text-align: center;
    }
    .marca { color: var(--crm-acento); margin-bottom: var(--crm-e2); }
    .titulo { margin: 0; font-size: 1.25rem; font-weight: 700; color: var(--crm-texto); }
    .texto { margin: 0; font-size: 0.9375rem; line-height: 1.5; color: var(--crm-texto-suave); overflow-wrap: anywhere; }
    .formulario { display: flex; flex-direction: column; gap: var(--crm-e4); min-width: 0; }
    .formulario__error {
      display: flex;
      align-items: flex-start;
      gap: var(--crm-e2);
      margin: 0;
      padding: var(--crm-e3);
      border-radius: var(--crm-radio-m);
      background: var(--crm-error-fondo);
      color: var(--crm-error);
      font-size: 0.875rem;
      line-height: 1.45;
    }
    .campo { display: flex; flex-direction: column; gap: var(--crm-e1); min-width: 0; }
    .campo__etiqueta { font-size: 0.875rem; font-weight: 600; color: var(--crm-texto); }
    .campo__control {
      width: 100%;
      min-width: 0;
      box-sizing: border-box;
      padding: 0.625rem 0.75rem;
      border: 0.0625rem solid var(--crm-borde);
      border-radius: var(--crm-radio-m);
      background: var(--crm-superficie);
      color: var(--crm-texto);
      font: inherit;
      font-size: 1rem;
    }
    .campo__control:focus-visible { outline: 0.125rem solid var(--crm-acento); outline-offset: 0.0625rem; }
    .campo__pista { font-size: 0.8125rem; color: var(--crm-texto-suave); }
    .ver { display: inline-flex; align-items: center; gap: var(--crm-e2); font-size: 0.875rem; color: var(--crm-texto-suave); }
    .acciones {
      display: flex;
      flex-wrap: wrap;
      justify-content: flex-end;
      gap: var(--crm-e2);
      padding-top: var(--crm-e4);
      border-top: 0.0625rem solid var(--crm-borde);
    }
    @media (max-width: 30rem) {
      .cambiar { padding: var(--crm-e2); }
      .tarjeta { padding: var(--crm-e4); margin-block: var(--crm-e2); }
      .acciones > * { flex: 1 1 100%; }
    }
  `,
})
export class CambiarContrasenaComponent {
  private readonly fb = inject(FormBuilder);
  private readonly perfil = inject(PerfilService);
  private readonly sesion = inject(SesionService);
  private readonly router = inject(Router);

  readonly largo = LARGO_CONTRASENA;
  readonly ver = signal(false);
  readonly guardando = signal(false);
  readonly error = signal<string | null>(null);

  readonly formulario = this.fb.nonNullable.group({
    actual: ['', [Validators.required]],
    nueva: ['', [Validators.required, Validators.minLength(LARGO_CONTRASENA.min), Validators.maxLength(LARGO_CONTRASENA.max)]],
    repetir: ['', [Validators.required]],
  });

  /** Lo que falta antes de enviar, en una frase; `null` si está todo. */
  problema(): string | null {
    const { actual, nueva, repetir } = this.formulario.getRawValue();
    if (!actual) return 'Escribe la contraseña que te dieron.';
    if (nueva.length < LARGO_CONTRASENA.min) return `La contraseña nueva necesita al menos ${LARGO_CONTRASENA.min} caracteres.`;
    if (nueva === actual) return 'La contraseña nueva tiene que ser distinta de la que te dieron.';
    if (nueva !== repetir) return 'Las dos contraseñas nuevas no coinciden.';
    return null;
  }

  guardar(): void {
    if (this.guardando()) return;
    const falta = this.problema();
    this.error.set(falta);
    if (falta) return;
    const { actual, nueva } = this.formulario.getRawValue();
    const correo = this.sesion.usuario()?.email ?? null;
    this.guardando.set(true);
    this.perfil.cambiarContrasena(actual, nueva).subscribe({
      // El CRM cerró las sesiones abiertas (también esta): se vuelve a entrar con la contraseña nueva.
      next: () => this.entrarDeNuevo(correo, nueva),
      error: (e: unknown) => {
        this.guardando.set(false);
        this.error.set(esErrorApi(e) ? (e.detalles[0]?.mensaje ?? e.mensaje) : 'No pudimos cambiar la contraseña. Intenta de nuevo.');
      },
    });
  }

  salir(): void {
    const cierre = this.sesion.salir();
    const ir = () => void this.router.navigate(['/entrar']);
    if (cierre) cierre.subscribe({ next: ir, error: ir });
    else ir();
  }

  private entrarDeNuevo(correo: string | null, nueva: string): void {
    const alLogin = () => {
      this.sesion.limpiar();
      void this.router.navigate(['/entrar']);
    };
    if (!correo) return alLogin();
    this.sesion.entrar(correo, nueva).subscribe({
      next: respuesta => {
        // Con el código de seguridad activo, el login pide el código: se entra desde la pantalla de siempre.
        if (esDesafioMfa(respuesta)) return alLogin();
        void this.router.navigate(['/panel']);
      },
      error: alLogin,
    });
  }
}
