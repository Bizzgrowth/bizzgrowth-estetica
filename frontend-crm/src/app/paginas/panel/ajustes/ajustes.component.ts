import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { FormBuilder, ReactiveFormsModule, Validators, type AbstractControl } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { ETIQUETA_ROL } from '../../../core/layout/menu-usuario/menu-usuario.component';
import { AvatarComponent } from '../../../core/shared/components/avatar/avatar.component';
import { CabeceraPaginaComponent } from '../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { confirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { PerfilService, type Perfil } from '../../../core/shared/services/perfil.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { fechaHoraNegocio } from '../../../core/shared/utilidades/formato';
import { SeguridadMfaComponent } from './seguridad-mfa.component';
import { ErrorFoto, TIPOS_FOTO_ACEPTADOS, abrirFoto, soltarFoto, type FotoAbierta } from './foto-perfil';
import { RecortarFotoComponent, type DatosRecortarFoto } from './recortar-foto.component';

/**
 * Mi cuenta: la cuenta de la persona que está usando el CRM.
 *
 * Antes esta pantalla mezclaba tres cosas sin relación: cómo habla el agente
 * de IA, reglas de la operación del negocio y el segundo factor de quien
 * entraba. Lo del agente se fue a su propio módulo —que es donde lo busca
 * quien quiere cambiarlo— y aquí queda lo que es de cada uno: su foto, sus
 * datos, su contraseña, su segundo factor.
 *
 * Rediseño: se abre desde el avatar del pie del sidebar, va
 * por secciones (perfil, tus datos, seguridad) con el campo
 * estándar del CRM y permite cambiar el avatar generado por una foto propia
 * (066), que se encuadra en el círculo antes de guardarla
 * (`RecortarFotoComponent`). Todo lo que se ve sale de
 * `GET /api/perfil`.
 *
 * Aquí solo vive lo propio de la cuenta: nada del asistente virtual, que se
 * configura entero en el módulo «Inteligencia artificial». El teléfono salió
 * de «Tus datos» (pedido del usuario); «Exportar datos» es su
 * propio módulo.
 */
@Component({
  selector: 'app-ajustes',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatProgressSpinnerModule,
    TranslateModule,
    AvatarComponent,
    CabeceraPaginaComponent,
    EstadoVacioComponent,
    IconoComponent,
    SeguridadMfaComponent,
  ],
  templateUrl: './ajustes.component.html',
  styleUrl: './ajustes.component.scss',
})
export class AjustesComponent implements OnInit {
  private traductor = inject(TranslateService);
  private fb = inject(FormBuilder);
  private perfilServicio = inject(PerfilService);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private router = inject(Router);
  private dialogo = inject(MatDialog);

  readonly perfil = signal<Perfil | null>(null);
  readonly cargando = signal(true);
  readonly guardando = signal(false);
  readonly cambiandoClave = signal(false);
  readonly fallo = signal(false);

  /** Foto: se está preparando o subiendo, y el último problema para enseñar. */
  readonly subiendoFoto = signal(false);
  readonly errorFoto = signal<string | null>(null);
  readonly tiposFoto = TIPOS_FOTO_ACEPTADOS.join(',');
  /** Hay un diálogo de encuadre abierto: no se abre otro encima. */
  private encuadrando = false;

  /**
   * Se intentó guardar: desde ahí un campo obligatorio vacío ya es error.
   * Antes no, porque un campo vacío no es un error hasta intentar enviar
   * (estándar de campo del CRM).
   */
  readonly intentoPerfil = signal(false);
  readonly intentoClave = signal(false);

  /** Ojo de cada contraseña. */
  readonly verClave = signal({ actual: false, nueva: false, repetir: false });


  readonly etiquetaRol = computed(() => {
    const rol = this.perfil()?.rol;
    return rol ? (ETIQUETA_ROL[rol] ?? rol) : '';
  });

  readonly formulario = this.fb.nonNullable.group({
    nombreCompleto: [
      '',
      [
        Validators.required.bind(Validators),
        Validators.minLength.bind(Validators)(3),
        Validators.maxLength.bind(Validators)(200),
      ],
    ],
    nombreCorto: ['', [Validators.maxLength.bind(Validators)(60)]],
    cargo: ['', [Validators.maxLength.bind(Validators)(80)]],
  });

  readonly formularioClave = this.fb.nonNullable.group({
    contrasenaActual: ['', [Validators.required.bind(Validators)]],
    contrasenaNueva: [
      '',
      [Validators.required.bind(Validators), Validators.minLength.bind(Validators)(12)],
    ],
    repetir: ['', [Validators.required.bind(Validators)]],
  });

  ngOnInit(): void {
    this.cargar();
  }

  cargar(): void {
    this.cargando.set(true);
    this.fallo.set(false);
    this.perfilServicio.obtener().subscribe({
      next: perfil => {
        this.perfil.set(perfil);
        this.formulario.patchValue({
          nombreCompleto: perfil.nombreCompleto,
          nombreCorto: perfil.nombreCorto ?? '',
          cargo: perfil.cargo ?? '',
        });
        this.cargando.set(false);
        // Con `#seguridad` (el botón «Activar el código» de otras pantallas), baja hasta la sección de seguridad.
        if (this.router.parseUrl(this.router.url).fragment === 'seguridad') {
          setTimeout(() => globalThis.document?.getElementById('seguridad')?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }));
        }
      },
      error: () => {
        this.cargando.set(false);
        this.fallo.set(true);
      },
    });
  }

  guardar(): void {
    this.intentoPerfil.set(true);
    if (this.formulario.invalid) {
      this.formulario.markAllAsTouched();
      return;
    }
    this.guardando.set(true);
    const valores = this.formulario.getRawValue();
    this.perfilServicio
      .actualizar({
        nombreCompleto: valores.nombreCompleto.trim(),
        // Vacío significa «quítalo», no «no lo toques»: por eso se manda
        // `null` en vez de omitir el campo.
        nombreCorto: valores.nombreCorto.trim() || null,
        cargo: valores.cargo.trim() || null,
        // El teléfono ya no se edita aquí: no se manda, y el servidor deja el
        // que hubiera (un campo ausente no se toca).
      })
      .subscribe({
        next: perfil => {
          this.perfil.set(perfil);
          this.guardando.set(false);
          this.intentoPerfil.set(false);
          // El nombre del pie del sidebar cambia al instante, sin recargar.
          this.sesion.actualizarUsuario({ nombreCompleto: perfil.nombreCompleto, nombreCorto: perfil.nombreCorto });
          this.notificador.exito(this.txt('AJUSTES.PERFIL_GUARDADO'));
        },
        error: (error: unknown) => {
          this.guardando.set(false);
          this.notificador.error(error);
        },
      });
  }

  /**
   * Foto elegida en el selector: se abre, la persona la encuadra en el
   * círculo y, si la guarda, se sube recortada y reducida.
   *
   * Lo que no cumple (tipo, más de 5 MB) se rechaza aquí, antes de abrirlo,
   * con un mensaje debajo de la foto. «Cancelar» en el encuadre no cambia
   * nada. Al volver bien, la sesión se actualiza para que el avatar del
   * sidebar cambie sin recargar.
   */
  async elegirFoto(evento: Event): Promise<void> {
    const entrada = evento.target as HTMLInputElement | null;
    const archivo = entrada?.files?.[0];
    // Se vacía para que elegir otra vez el mismo archivo vuelva a disparar `change`.
    if (entrada) entrada.value = '';
    if (!archivo || this.subiendoFoto() || this.encuadrando) return;

    this.errorFoto.set(null);
    this.subiendoFoto.set(true);
    let foto: FotoAbierta;
    try {
      foto = await abrirFoto(archivo);
    } catch (error) {
      this.subiendoFoto.set(false);
      this.errorFoto.set(error instanceof ErrorFoto ? error.message : 'No pudimos preparar esa foto. Prueba con otra.');
      return;
    }
    this.subiendoFoto.set(false);

    this.encuadrando = true;
    this.dialogo
      .open<RecortarFotoComponent, DatosRecortarFoto, string>(RecortarFotoComponent, {
        data: { foto },
        width: '28rem',
        maxWidth: '94vw',
        // El foco va al recuadro para poder encuadrar con el teclado de entrada.
        autoFocus: '[data-escenario]',
      })
      .afterClosed()
      .subscribe(recortada => {
        this.encuadrando = false;
        soltarFoto(foto);
        if (recortada) this.subirFoto(recortada);
      });
  }

  /** Sube la foto ya recortada y reducida (data URL). */
  private subirFoto(foto: string): void {
    this.subiendoFoto.set(true);
    this.perfilServicio.cambiarFoto(foto).subscribe({
      next: perfil => this.fotoGuardada(perfil, 'Foto actualizada.'),
      error: (error: unknown) => this.fotoFallida(error),
    });
  }

  quitarFoto(): void {
    if (this.subiendoFoto()) return;
    confirmar(this.dialogo, {
      titulo: 'Quitar tu foto',
      mensaje: 'Tu foto se borra y en su lugar aparece tu avatar con tus iniciales. Puedes subir otra cuando quieras.',
      textoConfirmar: 'Quitar foto',
      destructivo: true,
    }).subscribe(si => {
      if (si) this.quitarFotoYa();
    });
  }

  private quitarFotoYa(): void {
    this.errorFoto.set(null);
    this.subiendoFoto.set(true);
    this.perfilServicio.quitarFoto().subscribe({
      next: perfil => this.fotoGuardada(perfil, 'Foto quitada. Vuelves a tener tu avatar.'),
      error: (error: unknown) => this.fotoFallida(error),
    });
  }

  private fotoGuardada(perfil: Perfil, mensaje: string): void {
    this.subiendoFoto.set(false);
    this.perfil.set(perfil);
    this.sesion.actualizarUsuario({ foto: perfil.foto });
    this.notificador.exito(mensaje);
  }

  private fotoFallida(error: unknown): void {
    this.subiendoFoto.set(false);
    // El 422 de la foto trae el motivo en el campo `foto`: se enseña ahí, bajo la foto.
    const detalle = esErrorApi(error) ? error.detalles.find(d => d.campo === 'foto')?.mensaje : undefined;
    if (detalle) this.errorFoto.set(detalle);
    else this.notificador.error(error);
  }

  /**
   * Cambia la contraseña.
   *
   * Al volver correcta, el backend cierra todas las sesiones —incluida esta—,
   * así que se avisa y se lleva a la pantalla de entrada. Sin ese aviso, el
   * siguiente clic devolvería un 401 y parecería un fallo.
   */
  cambiarClave(): void {
    this.intentoClave.set(true);
    if (this.formularioClave.invalid) {
      this.formularioClave.markAllAsTouched();
      return;
    }
    const valores = this.formularioClave.getRawValue();
    if (valores.contrasenaNueva !== valores.repetir) {
      this.notificador.aviso(this.txt('AJUSTES.CLAVES_NO_COINCIDEN'));
      return;
    }
    this.cambiandoClave.set(true);
    this.perfilServicio
      .cambiarContrasena(valores.contrasenaActual, valores.contrasenaNueva)
      .subscribe({
        next: () => {
          this.cambiandoClave.set(false);
          this.formularioClave.reset();
          this.intentoClave.set(false);
          this.notificador.exito(this.txt('AJUSTES.CLAVE_CAMBIADA'));
          // Se da un momento para que se lea el aviso antes de salir. El
          // backend ya invalidó esta sesión, así que quedarse en el panel solo
          // llevaría a un 401 en el siguiente clic.
          setTimeout(() => {
            this.sesion.salir()?.subscribe({ error: () => undefined });
            void this.router.navigate(['/entrar']);
          }, 1800);
        },
        error: (error: unknown) => {
          this.cambiandoClave.set(false);
          this.notificador.error(error);
        },
      });
  }

  alternarVerClave(campo: 'actual' | 'nueva' | 'repetir'): void {
    this.verClave.update(estado => ({ ...estado, [campo]: !estado[campo] }));
  }

  invalido(campo: string): boolean {
    return this.conError(this.formulario.get(campo), this.intentoPerfil());
  }

  invalidoClave(campo: string): boolean {
    return this.conError(this.formularioClave.get(campo), this.intentoClave());
  }

  /** «Repite la nueva» escrita y distinta de la nueva, al salir del campo. */
  clavesDistintas(): boolean {
    const repetir = this.formularioClave.controls.repetir;
    const { contrasenaNueva, repetir: valor } = this.formularioClave.getRawValue();
    return (repetir.touched || this.intentoClave()) && valor.length > 0 && valor !== contrasenaNueva;
  }

  /** Cuándo se cambió la contraseña por última vez, en hora del negocio. */
  claveCambiada(): string {
    const fecha = this.perfil()?.contrasenaCambiadaEn;
    return fecha ? fechaHoraNegocio(fecha) : this.txt('AJUSTES.CLAVE_NUNCA');
  }

  /** Último acceso registrado por el servidor, en hora del negocio. */
  ultimoAcceso(): string | null {
    const fecha = this.perfil()?.ultimoLogin;
    return fecha ? fechaHoraNegocio(fecha) : null;
  }

  /**
   * Estándar de campo: un valor mal escrito es error al salir del campo; un
   * campo vacío, solo después de intentar enviar.
   */
  private conError(control: AbstractControl | null, intento: boolean): boolean {
    if (!control || control.valid) return false;
    const vacio = String(control.value ?? '').trim().length === 0;
    return intento || (control.touched && !vacio);
  }

  private txt(clave: string, params?: Record<string, unknown>): string {
    return String(this.traductor.instant(clave, params));
  }
}
