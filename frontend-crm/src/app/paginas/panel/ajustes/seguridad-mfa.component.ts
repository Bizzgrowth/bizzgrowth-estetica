import { ChangeDetectionStrategy, Component, ElementRef, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { AyudaComponent } from '../../../core/shared/components/ayuda/ayuda.component';
import { confirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { MfaService, type EstadoMfa } from '../../../core/shared/services/mfa.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { qrComoSvg } from '../../../core/shared/utilidades/qr';

/** Desde cuántos códigos de recuperación sin usar se avisa de que quedan pocos. */
const POCOS_CODIGOS = 3;

/** La clave manual en grupos de 4, como la muestra Inmobiliaria: se copia a mano sin perderse. */
export function claveEnGrupos(secreto: string): string {
  return secreto.replace(/(.{4})/gu, '$1 ').trim();
}

/** El archivo de los códigos de recuperación: quién, para qué y los diez códigos. */
export function textoCodigos(codigos: readonly string[], correo: string): string {
  const cabecera = ['Bizzgrowth CRM · códigos de recuperación'];
  if (correo) cabecera.push(`Cuenta: ${correo}`);
  cabecera.push('Cada código sirve una sola vez. Úsalos si no tienes tu celular a mano.');
  return [...cabecera, '', ...codigos, ''].join('\n');
}

/**
 * Segundo factor del propio usuario (ADR-009), con la experiencia del
 * proyecto Inmobiliaria.
 *
 * Tres estados visibles: inactivo (se ofrece activarlo), en activación (pasos
 * para el celular, QR, clave en grupos de 4 para copiar y el primer código) y
 * activo (códigos que quedan, códigos nuevos, equipos recordados y, si el rol
 * no la exige, desactivar). Con la MFA obligatoria encendida en la API y sin
 * activar, avisa de que el resto del CRM está bloqueado. Los códigos de
 * recuperación se muestran una sola vez, para copiar o descargar, porque en el
 * servidor solo queda su hash.
 */
@Component({
  selector: 'app-seguridad-mfa',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, MatButtonModule, MatProgressSpinnerModule, TranslateModule, AyudaComponent, IconoComponent],
  templateUrl: './seguridad-mfa.component.html',
  styleUrl: './seguridad-mfa.component.scss',
})
export class SeguridadMfaComponent implements OnInit {
  private fb = inject(FormBuilder);
  private mfa = inject(MfaService);
  private notificador = inject(NotificadorService);
  private sanitizador = inject(DomSanitizer);
  private traductor = inject(TranslateService);
  private sesion = inject(SesionService);
  private elemento = inject<ElementRef<HTMLElement>>(ElementRef);
  private dialogo = inject(MatDialog);

  readonly cargando = signal(true);
  readonly estado = signal<EstadoMfa | null>(null);
  readonly ocupado = signal(false);
  readonly error = signal('');

  /** Datos de la activación en curso: QR y secreto para copiar a mano. */
  readonly qr = signal<SafeHtml | null>(null);
  readonly secreto = signal('');
  readonly claveAgrupada = computed(() => claveEnGrupos(this.secreto()));
  /** Códigos de recuperación recién emitidos; se muestran una única vez. */
  readonly codigos = signal<string[]>([]);

  /** Quedan pocos códigos de papel: se avisa y se sugiere generar nuevos. */
  readonly pocosCodigos = computed(() => {
    const e = this.estado();
    return e?.estado === 'activo' && e.codigosDisponibles <= POCOS_CODIGOS;
  });

  /**
   * la persona dijo «Ya los guardé» tras ver sus códigos de recuperación. La pantalla guiada de activación
   * (`/activar-codigo`) lo usa para ofrecer «Ir al CRM»; en «Mi cuenta» no hace nada.
   */
  readonly listo = output<void>();

  /**
   * En la pantalla guiada de activación: su cabecera ya dice por qué se pide; aquí no se repiten los avisos de «tu rol
   * lo exige».
   */
  readonly guiada = input(false);

  /** Se intentó enviar el código: desde ahí, vacío ya es error. */
  readonly intento = signal(false);

  readonly formulario = this.fb.nonNullable.group({
    codigo: ['', [Validators.required.bind(Validators), Validators.pattern.bind(Validators)(/^\d{6}$/u)]],
  });

  ngOnInit(): void {
    this.cargar();
  }

  cargar(): void {
    this.cargando.set(true);
    this.mfa.estado().subscribe({
      next: estado => {
        this.estado.set(estado);
        this.cargando.set(false);
        // CONTRATO quien llega aquí desde otra pantalla
        // bloqueada ve primero lo único que puede hacer.
        if (estado.accesoRestringido) {
          this.elemento.nativeElement.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
        }
      },
      error: () => this.cargando.set(false),
    });
  }

  /** Paso 1: pide el secreto y pinta el QR. */
  iniciar(): void {
    this.error.set('');
    this.ocupado.set(true);
    this.mfa.iniciar().subscribe({
      next: inicio => {
        this.ocupado.set(false);
        this.secreto.set(inicio.secreto);
        // El SVG lo genera el propio panel a partir del URI que devuelve la
        // API: el secreto no viaja a ningún servicio de terceros para dibujarlo.
        this.qr.set(this.sanitizador.bypassSecurityTrustHtml(qrComoSvg(inicio.uri)));
      },
      error: (fallo: unknown) => {
        this.ocupado.set(false);
        this.notificador.error(fallo);
      },
    });
  }

  /** Paso 2: confirma con un código y recibe los códigos de recuperación. */
  confirmar(): void {
    if (!this.codigoListo()) return;
    this.ocupado.set(true);
    this.mfa.confirmar(this.formulario.controls.codigo.value).subscribe({
      next: respuesta => {
        this.ocupado.set(false);
        this.codigos.set(respuesta.codigosRecuperacion);
        this.qr.set(null);
        this.secreto.set('');
        this.limpiarCampo();
        this.notificador.exito(this.txt('AJUSTES.MFA.ACTIVADO'));
        this.cargar();
      },
      error: (fallo: unknown) => this.fallar(fallo),
    });
  }

  /** códigos de recuperación nuevos, con el código de la aplicación. Los anteriores dejan de servir. */
  regenerarCodigos(): void {
    if (!this.codigoListo()) return;
    this.ocupado.set(true);
    this.mfa.regenerarCodigos(this.formulario.controls.codigo.value).subscribe({
      next: respuesta => {
        this.ocupado.set(false);
        this.codigos.set(respuesta.codigosRecuperacion);
        this.limpiarCampo();
        this.notificador.exito(this.txt('AJUSTES.MFA.CODIGOS_NUEVOS_LISTOS'));
        this.cargar();
      },
      error: (fallo: unknown) => this.fallar(fallo),
    });
  }

  desactivar(): void {
    if (!this.codigoListo()) return;
    confirmar(this.dialogo, {
      titulo: 'Desactivar el código de seguridad',
      mensaje:
        'Para entrar solo te pediremos la contraseña: si alguien la conoce, podrá entrar a tu usuario. Se borran tus códigos de recuperación y los computadores recordados. Para volver a activarlo, escaneas un código nuevo con la aplicación.',
      textoConfirmar: 'Desactivar',
      destructivo: true,
    }).subscribe(si => {
      if (si) this.desactivarYa();
    });
  }

  private desactivarYa(): void {
    this.ocupado.set(true);
    this.mfa.desactivar(this.formulario.controls.codigo.value).subscribe({
      next: () => {
        this.ocupado.set(false);
        this.limpiarCampo();
        this.notificador.exito(this.txt('AJUSTES.MFA.DESACTIVADO'));
        this.cargar();
      },
      error: (fallo: unknown) => this.fallar(fallo),
    });
  }

  /** en todos los equipos recordados vuelve a pedirse el código al entrar. No pide código: solo quita acceso. */
  olvidarEquipos(): void {
    if (this.ocupado()) return;
    confirmar(this.dialogo, {
      titulo: 'Olvidar los computadores recordados',
      mensaje:
        'En todos los computadores donde marcaste «Recordar este equipo» te volveremos a pedir el código al entrar. Tu contraseña, tu código de seguridad y tus códigos de recuperación no cambian.',
      textoConfirmar: 'Olvidar computadores',
    }).subscribe(si => {
      if (si) this.olvidarEquiposYa();
    });
  }

  private olvidarEquiposYa(): void {
    this.ocupado.set(true);
    this.mfa.olvidarEquipos().subscribe({
      next: () => {
        this.ocupado.set(false);
        this.notificador.exito(this.txt('AJUSTES.MFA.EQUIPOS_OLVIDADOS'));
        this.cargar();
      },
      error: (fallo: unknown) => {
        this.ocupado.set(false);
        this.notificador.error(fallo);
      },
    });
  }

  cancelarActivacion(): void {
    this.qr.set(null);
    this.secreto.set('');
    this.error.set('');
    this.limpiarCampo();
  }

  /** Con el código de la aplicación, solo dígitos (pegar «123 456» también vale). */
  limpiarCodigo(): void {
    const control = this.formulario.controls.codigo;
    const limpio = control.value.replace(/\D/gu, '').slice(0, 6);
    if (limpio !== control.value) control.setValue(limpio);
  }

  /**
   * Estándar de campo del CRM: un código mal escrito es error al salir del
   * campo; vacío, solo tras intentar enviar.
   */
  codigoInvalido(): boolean {
    const control = this.formulario.controls.codigo;
    if (control.valid) return false;
    return this.intento() || (control.touched && control.value.trim().length > 0);
  }

  /** Los códigos ya se guardaron: se ocultan para no dejarlos en pantalla. */
  ocultarCodigos(): void {
    this.codigos.set([]);
    this.listo.emit();
  }

  copiarCodigos(): void {
    this.copiar(this.codigos().join('\n'), 'AJUSTES.MFA.COPIADOS');
  }

  copiarClave(): void {
    this.copiar(this.secreto(), 'AJUSTES.MFA.CLAVE_COPIADA');
  }

  /** los códigos en un archivo de texto, para guardarlo o imprimirlo. */
  descargarCodigos(): void {
    const texto = textoCodigos(this.codigos(), this.sesion.usuario()?.email ?? '');
    const url = URL.createObjectURL(new Blob([texto], { type: 'text/plain;charset=utf-8' }));
    const enlace = document.createElement('a');
    enlace.href = url;
    enlace.download = 'codigos-recuperacion-crm.txt';
    enlace.click();
    URL.revokeObjectURL(url);
  }

  private copiar(texto: string, exito: string): void {
    void navigator.clipboard.writeText(texto).then(
      () => this.notificador.exito(this.txt(exito)),
      () => this.notificador.aviso(this.txt('AJUSTES.MFA.NO_COPIADOS')),
    );
  }

  /** Valida el campo antes de enviar; marca el intento para enseñar el error del campo. */
  private codigoListo(): boolean {
    this.intento.set(true);
    if (this.formulario.invalid || this.ocupado()) {
      this.formulario.markAllAsTouched();
      return false;
    }
    this.error.set('');
    return true;
  }

  private limpiarCampo(): void {
    this.formulario.reset({ codigo: '' });
    this.intento.set(false);
  }

  private fallar(fallo: unknown): void {
    this.ocupado.set(false);
    this.formulario.controls.codigo.reset('');
    // El código vacío tras el rechazo no es un error del campo: el motivo ya
    // está en el aviso de arriba.
    this.intento.set(false);
    this.error.set(esErrorApi(fallo) ? fallo.mensaje : this.txt('AJUSTES.MFA.ERROR_CODIGO'));
  }

  private txt(clave: string, params?: Record<string, unknown>): string {
    return String(this.traductor.instant(clave, params));
  }
}
