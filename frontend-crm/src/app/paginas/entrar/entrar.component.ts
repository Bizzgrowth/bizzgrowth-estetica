import { Component, OnInit, inject, signal } from '@angular/core';
import { AbstractControl, FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { IconoComponent } from '../../core/shared/components/icono/icono.component';
import { LogotipoComponent } from '../../core/shared/components/logotipo/logotipo.component';
import { esErrorApi } from '../../core/shared/services/api.service';
import { RUTA_ENROLAR_MFA } from '../../core/guards/mfa-obligatoria';
import { EntradaService, SIN_NEGOCIO_ACTIVA } from '../../core/shared/services/entrada.service';
import { NotificadorService } from '../../core/shared/services/notificador.service';
import { SesionService, esDesafioMfa } from '../../core/shared/services/sesion.service';

/**
 * Cuándo un campo del login se marca en error (borde rojo y mensaje).
 *
 * Antes se marcaba en cuanto el campo perdía el foco, aunque estuviera vacío:
 * con solo pasar por «Correo» aparecía «Escribe un correo válido» sin haber
 * escrito nada. Aquí un campo vacío no es error hasta que se intenta enviar;
 * un valor mal escrito sí lo es al salir del campo.
 */
class ErrorTrasIntento {
  /** Se intentó enviar el formulario de este paso. */
  intento = false;

  isErrorState(control: AbstractControl | null): boolean {
    if (!control?.invalid) return false;
    const escrito = control.value !== '' && control.value !== null && control.value !== undefined;
    return this.intento || (control.touched && escrito);
  }
}

/**
 * Entrada al CRM.
 *
 * Un `user` entra directo con la cuenta que le resuelve el backend. Owner y
 * admin no traen cuenta en el token: entran con la última negocio que usaron
 * si sigue activa o, si no, con la primera activa (ver `entrarConCuenta`), sin
 * pantalla para elegir.
 */
@Component({
  selector: 'app-entrar',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatProgressSpinnerModule,
    TranslateModule,
    IconoComponent,
    LogotipoComponent,
  ],
  templateUrl: './entrar.component.html',
  styleUrl: './entrar.component.scss',
})
export class EntrarComponent implements OnInit {
  private fb = inject(FormBuilder);
  private sesion = inject(SesionService);
  private entrada = inject(EntradaService);
  private router = inject(Router);
  private ruta = inject(ActivatedRoute);
  private notificador = inject(NotificadorService);

  /**
   * Se llega aquí porque el panel cerró la sesión por inactividad
   * (`/entrar?motivo=inactividad`, ver `inactivity.service.ts`). Se explica
   * arriba del formulario para que no parezca un fallo ni que alguien cerró
   * la sesión de otro.
   */
  readonly cerradaPorInactividad = this.ruta.snapshot.queryParamMap.get('motivo') === 'inactividad';

  readonly error = signal('');
  readonly enviando = signal(false);
  readonly paso = signal<'credenciales' | 'mfa'>('credenciales');

  /** Muestra la contraseña en claro (botón del ojo). */
  readonly verContrasena = signal(false);

  /** Criterio de error de cada paso (ver {@link ErrorTrasIntento}). */
  readonly errorCredenciales = new ErrorTrasIntento();
  readonly errorMfa = new ErrorTrasIntento();

  /** Ticket del segundo factor, emitido tras validar la contraseña. */
  private ticketMfa = '';

  /**
   * (como el proyecto Inmobiliaria): el segundo paso pide el código de la
   * aplicación; con «Usar un código de recuperación» pide uno de los de papel.
   */
  readonly usarRecuperacion = signal(false);
  /** «Recordar este equipo durante 30 días» (no vuelve a pedir el código aquí). */
  readonly recordarEquipo = signal(false);

  readonly formulario = this.fb.nonNullable.group({
    email: ['', [Validators.required.bind(Validators), Validators.email.bind(Validators)]],
    contrasena: [
      '',
      [Validators.required.bind(Validators), Validators.minLength.bind(Validators)(8)],
    ],
  });

  /** Código del segundo factor: 6 dígitos de la app, o uno de recuperación. */
  readonly formularioMfa = this.fb.nonNullable.group({
    codigo: ['', [Validators.required.bind(Validators), Validators.minLength.bind(Validators)(6)]],
  });

  ngOnInit(): void {
    // Si ya hay sesión viva, no se pide entrar de nuevo.
    if (this.sesion.token() && this.sesion.autenticado()) {
      // Volver con la sesión ya viva no es entrar: no se saluda otra vez.
      void this.router.navigate(['/panel']);
    }
  }

  get emailInvalido(): boolean {
    return this.errorCredenciales.isErrorState(this.formulario.controls.email);
  }

  get contrasenaInvalida(): boolean {
    return this.errorCredenciales.isErrorState(this.formulario.controls.contrasena);
  }

  get codigoInvalido(): boolean {
    return this.errorMfa.isErrorState(this.formularioMfa.controls.codigo);
  }

  enviar(): void {
    if (this.formulario.invalid || this.enviando()) {
      this.errorCredenciales.intento = true;
      this.formulario.markAllAsTouched();
      return;
    }
    const { email, contrasena } = this.formulario.getRawValue();
    this.error.set('');
    this.enviando.set(true);

    this.sesion.entrar(email, contrasena).subscribe({
      next: emitida => {
        this.enviando.set(false);
        // Con segundo factor activo el backend no emite sesión todavía: manda
        // un ticket que se canjea con el código.
        if (esDesafioMfa(emitida)) {
          this.ticketMfa = emitida.ticket;
          this.errorMfa.intento = false;
          this.usarRecuperacion.set(false);
          this.paso.set('mfa');
          return;
        }
        // El código de seguridad ya se le exige y no lo tiene: primero lo activa (QR, código y códigos de respaldo) y
        // desde esa pantalla entra al CRM. Así no pasa por pantallas que la API le negaría.
        if (emitida.mfaPorActivar) {
          void this.router.navigateByUrl(RUTA_ENROLAR_MFA);
          return;
        }
        // El `user` ya trae su cuenta resuelta por el backend.
        if (emitida.cuentaActiva) {
          this.entrada.irAlPanel();
          return;
        }
        this.entrarConCuenta();
      },
      error: (fallo: unknown) => {
        this.enviando.set(false);
        this.error.set(
          esErrorApi(fallo) ? fallo.mensaje : 'Correo o contraseña incorrectos.',
        );
      },
    });
  }

  /**
   * Owner/admin: su token no trae cuenta (`cuentaActiva: null`) y el backend
   * exige `X-Cuenta-Id`. Se entra directo, sin pantalla para elegir (decisión
   * del usuario), con la última negocio usada en este navegador
   * si sigue activa y, si no, con la primera activa. Con varias activas, la
   * cabecera del panel dice con cuál se está trabajando y se cambia desde
   * «Negocios» con «Usar». Mientras carga, el botón del paso en curso sigue
   * girando.
   */
  private entrarConCuenta(): void {
    this.enviando.set(true);
    this.entrada.conNegocio().subscribe({
      error: (fallo: unknown) => {
        // Se le exige el código y no lo tiene: la sesión sirve para activarlo, no se cierra.
        if (esErrorApi(fallo) && fallo.codigo === 'mfa_requerida') {
          this.enviando.set(false);
          void this.router.navigateByUrl(RUTA_ENROLAR_MFA);
          return;
        }
        if (fallo instanceof Error && fallo.message === SIN_NEGOCIO_ACTIVA) {
          this.fallarEntrada(SIN_NEGOCIO_ACTIVA);
          return;
        }
        this.fallarEntrada(esErrorApi(fallo) ? fallo.mensaje : 'No pudimos cargar los negocios.');
      },
    });
  }

  /**
   * Sin negocio con la que trabajar no hay entrada: se cierra la sesión recién
   * abierta (`salir()` revoca también el token de refresco) y se explica.
   */
  private fallarEntrada(mensaje: string): void {
    this.enviando.set(false);
    this.sesion.salir()?.subscribe({ error: () => undefined });
    this.ticketMfa = '';
    this.paso.set('credenciales');
    this.error.set(mensaje);
  }

  /** Segundo paso del login: canjea el ticket y el código por la sesión. */
  verificarMfa(): void {
    if (this.formularioMfa.invalid || this.enviando()) {
      this.errorMfa.intento = true;
      this.formularioMfa.markAllAsTouched();
      return;
    }
    this.error.set('');
    this.enviando.set(true);
    const codigo = this.formularioMfa.controls.codigo.value.trim();

    this.sesion.verificarMfa(this.ticketMfa, codigo, this.recordarEquipo()).subscribe({
      next: emitida => {
        this.enviando.set(false);
        // Entró con un código de papel: se le dice cuántos le quedan y dónde sacar nuevos.
        const quedan = emitida.codigosRecuperacionRestantes;
        if (quedan !== undefined) {
          this.notificador.aviso(
            quedan === 0
              ? 'Usaste tu último código de recuperación. Genera códigos nuevos en «Mi cuenta».'
              : `Te ${quedan === 1 ? 'queda 1 código' : `quedan ${quedan} códigos`} de recuperación. Puedes generar nuevos en «Mi cuenta».`,
          );
        }
        if (emitida.cuentaActiva) {
          this.entrada.irAlPanel();
          return;
        }
        this.entrarConCuenta();
      },
      error: (fallo: unknown) => {
        this.enviando.set(false);
        // El campo queda vacío para el nuevo código: el aviso de arriba ya
        // explica el fallo, así que no se pinta además en rojo.
        this.errorMfa.intento = false;
        this.formularioMfa.controls.codigo.reset('');
        this.error.set(esErrorApi(fallo) ? fallo.mensaje : 'El código no es válido. Revísalo y vuelve a escribirlo.');
      },
    });
  }

  /** Cambia entre el código de la aplicación y uno de recuperación (el campo se vacía). */
  alternarRecuperacion(): void {
    this.usarRecuperacion.update(valor => !valor);
    this.error.set('');
    this.errorMfa.intento = false;
    this.formularioMfa.reset({ codigo: '' });
  }

  /** Con el código de la aplicación, solo dígitos (pegar «123 456» también vale). */
  limpiarCodigo(): void {
    if (this.usarRecuperacion()) return;
    const control = this.formularioMfa.controls.codigo;
    const limpio = control.value.replace(/\D/gu, '').slice(0, 6);
    if (limpio !== control.value) control.setValue(limpio);
  }

  volverACredenciales(): void {
    this.sesion.limpiar();
    this.paso.set('credenciales');
    this.error.set('');
    // El ticket del segundo factor no sobrevive a un cambio de usuario.
    this.ticketMfa = '';
    this.errorCredenciales.intento = false;
    this.verContrasena.set(false);
    this.formularioMfa.reset({ codigo: '' });
    this.formulario.controls.contrasena.reset('');
  }
}
